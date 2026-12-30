import type {
  Expression,
  Identifier,
  LoadExpression,
  Program,
  SaveStatement,
  Statement,
  TypeAnnotation,
} from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import { dictMethod } from "../dict-operations.js";
import { testedPathSteps, unwrap } from "../expression-children.js";
import { looksMisspelled, NameIndex } from "../nearest-name.js";
import { syntaxNodes, type SyntaxNode } from "../parser/syntax-nodes.js";
import { staticChoiceValue } from "../static-evaluation.js";
import { placeKey } from "../way-facts.js";
import type { HeldNames, TypeCheckResult } from "./backend.js";

// The names a script asks for that no line fills in (ADR 0021 rule 4.6, #9434): a key of a dict, a property of a loaded
// object, and a name in the save. An error where the line surely stops, a warning where it goes on, and a hint where the
// name may still be there and looks like one that a line fills in.

const MISSING_NAME = "TSV081";

/** A file of the project, as the check reads it. */
interface NamedFile {
  readonly path: string;
  readonly program: Program;
}

export interface MissingNames {
  /** Each file's diagnostics, in source order. */
  readonly diagnostics: readonly (readonly Diagnostic[])[];
  /** What each test of a name that no line fills in always answers: an `is`, or a dict's `contains`. */
  readonly answers: ReadonlyMap<Expression, boolean>;
}

/** One place that asks a variable's dict or object for a name. */
interface Ask {
  readonly file: number;
  readonly at: Expression;
  readonly receiver: Identifier;
  readonly name: string;
  readonly held: HeldNames;
  /** Whether the line goes on where the name is missing, rather than stops. */
  readonly goesOn: boolean;
}

/** A storage key as the source writes it: its text, or the fixed parts around the values in it (`null`: any key). */
type StorageKey = { readonly text: string } | { readonly parts: readonly string[] | null };

interface StorageUse<Node> {
  readonly file: number;
  readonly node: Node;
  readonly key: StorageKey;
}

/** What the project's files ask for and fill in, from one walk of each. */
interface Uses {
  readonly asks: Ask[];
  readonly saves: StorageUse<SaveStatement>[];
  readonly loads: StorageUse<LoadExpression>[];
  /** What the test around a tested step, or a `contains`, answers where its name is missing. */
  readonly answers: Map<Expression, readonly [test: Expression, answer: boolean]>;
}

type Types = Pick<TypeCheckResult, "diagnostics" | "heldNames" | "known" | "ways">;

/** The project's names that no line fills in, asked once every name and type is right. */
export function missingNames(files: readonly NamedFile[], types: Types): MissingNames {
  const uses: Uses = { asks: [], saves: [], loads: [], answers: new Map() };
  files.forEach(({ program }, file) => collect(program, file, types, uses));
  const diagnostics: Diagnostic[][] = files.map(() => []);
  const answers = missingKeys(uses, types, diagnostics);
  unsavedLoads(files, uses, diagnostics);
  for (const list of diagnostics) list.sort((a, b) => a.span.start.offset - b.span.start.offset);
  return { diagnostics, answers };
}

function collect(program: Program, file: number, types: Types, uses: Uses): void {
  const tested = new Set<Expression>();
  const targets = new Set<Expression>();
  const textOf = (expression: Expression): string | undefined => {
    const value = staticChoiceValue(expression)?.value ?? types.known(expression);
    return typeof value === "string" ? value : undefined;
  };
  const test = (operand: Expression, around?: readonly [Expression, boolean]): void => {
    for (const step of testedPathSteps(operand)) {
      tested.add(step);
      if (around !== undefined) uses.answers.set(step, around);
    }
  };
  const ask = (at: Expression, object: Expression, name: string, goesOn: boolean): void => {
    const receiver = unwrap(object);
    if (receiver.kind !== "identifier" || types.heldNames.size === 0) return;
    const held = types.heldNames.get(placeKey(file, receiver.span));
    if (held === undefined || (at.kind === "propertyAccessExpression") !== (held.of === "object"))
      return;
    uses.asks.push({ file, at, receiver, name, held, goesOn });
  };
  const save = (statement: SaveStatement): void => {
    // (saving `null` removes the name, V30 §25)
    if (unwrap(statement.value).kind !== "nullLiteral")
      uses.saves.push({ file, node: statement, key: storageKey(statement.key, textOf) });
  };
  const runs = (node: SyntaxNode): boolean => {
    if (types.ways.cannotRun.size === 0) return true;
    const { span } = codeOf(node);
    return span === undefined || !types.ways.cannotRun.has(placeKey(file, span));
  };
  for (const node of syntaxNodes(program, runs)) {
    if (!runs(node)) {
      // (a save that this version never reaches still says that the name is right)
      for (const inner of syntaxNodes(node)) {
        const code = codeOf(inner);
        if (code.kind === "saveStatement") save(code);
      }
      continue;
    }
    const code = codeOf(node);
    switch (code.kind) {
      case "typeTestExpression":
        test(code.value, [code, admitsNull(code.type) !== code.negated]);
        break;
      case "binaryExpression":
        if (code.operator !== "==" && code.operator !== "!=") break;
        test(code.left);
        test(code.right);
        break;
      case "switchStatement":
        test(code.subject);
        break;
      case "assignmentStatement":
        // (`+=` and `-=` read their target first)
        if (code.operator === "=") targets.add(code.target);
        break;
      case "saveStatement":
        save(code);
        break;
      case "loadExpression":
        uses.loads.push({ file, node: code, key: storageKey(code.key, textOf) });
        break;
      case "callExpression": {
        const callee = unwrap(code.callee);
        const key = code.arguments[0];
        if (callee.kind !== "propertyAccessExpression" || key?.kind !== "positionalArgument") break;
        const missing = dictMethod(callee.property.name)?.missing;
        const name = missing === undefined ? undefined : textOf(key.value);
        if (name === undefined) break;
        if (missing === "false") uses.answers.set(code, [code, false]);
        ask(code, callee.object, name, missing !== "fails");
        break;
      }
      case "indexExpression": {
        const name = targets.has(code) ? undefined : textOf(code.index);
        if (name !== undefined) ask(code, code.object, name, tested.has(code));
        break;
      }
      case "propertyAccessExpression":
        if (!targets.has(code)) ask(code, code.object, code.property.name, tested.has(code));
        break;
      default:
    }
  }
}

/** A record of the tree as the statement or expression it may be; its `kind` tells. */
function codeOf(node: SyntaxNode): Expression | Statement {
  // EVIDENCE: invariant: no other record of the parser's tree has the kind of a statement or an expression.
  return node as Expression | Statement;
}

/**
 * The names asked of a variable's dict or object that no line gives it, into `diagnostics`; what the tests of a key that
 * is surely missing answer.
 */
function missingKeys(
  { asks, answers }: Uses,
  types: Types,
  diagnostics: readonly Diagnostic[][],
): ReadonlyMap<Expression, boolean> {
  // (a script that asks whether a name is there may well keep the line that uses it from running)
  const asked = new Map<HeldNames, Set<string>>();
  const near = new Map<HeldNames, NameIndex>();
  for (const { held, name, goesOn } of asks) {
    if (!near.has(held)) {
      near.set(held, new NameIndex(held.names));
      asked.set(held, new Set());
    }
    if (goesOn) asked.get(held)!.add(name);
  }
  const spoken = types.diagnostics.map((list) => new Set(list.map(({ span }) => spanKey(span))));
  const answered = new Map<Expression, boolean>();
  for (const each of asks) {
    const { file, at, name, held } = each;
    if (held.names.has(name)) continue;
    const meant = lookalike(near.get(held)!, name);
    if (held.closed) {
      const around = answers.get(at);
      if (around !== undefined) answered.set(...around);
      diagnostics[file]!.push(neverAdded(each, meant, asked.get(held)!.has(name)));
    } else if (meant !== null && !spoken[file]!.has(spanKey(at.span)))
      diagnostics[file]!.push(hint(perhapsMeant(each, meant), at));
  }
  return answered;
}

function hint(message: string, at: Expression): Diagnostic {
  return createDiagnostic(DiagnosticSeverity.Info, MISSING_NAME, message, at.span);
}

/** The one name that a line fills in and that `name` looks like, or `null`. */
function lookalike(filled: NameIndex, name: string): string | null {
  return filled.nearest(name, (other) => looksMisspelled(name, other)) ?? null;
}

/** A key that no line gives the dict: an error where its line stops, unless the script `asks` for the key too. */
function neverAdded(
  { at, receiver, name, held }: Ask,
  meant: string | null,
  asks: boolean,
): Diagnostic {
  const none = `'${receiver.name}' has no key ${JSON.stringify(name)}, and no line adds it`;
  const others = meant === null ? keysOf(held) : `There is a key ${JSON.stringify(meant)}.`;
  return asks
    ? createDiagnostic(
        DiagnosticSeverity.Warning,
        MISSING_NAME,
        `${none}, so this line never finds it. ${others}`,
        at.span,
      )
    : createDiagnostic(
        DiagnosticSeverity.Error,
        "TSV043",
        `${none}, so the Tease would stop with an error at this line. ${others}`,
        at.span,
      );
}

function keysOf({ names }: HeldNames): string {
  if (names.size === 0) return "No line adds any key.";
  const shown = [...names].slice(0, 10).map((name) => JSON.stringify(name));
  const more = names.size - shown.length;
  if (more > 0) shown.push(`and ${more} more`);
  return `${names.size === 1 ? "Its only key is" : "Its keys are"} ${shown.join(", ")}.`;
}

/** The hint at a name that may come from outside the script, beside one that a line fills in. */
function perhapsMeant({ receiver, name, held }: Ask, meant: string): string {
  if (held.of === "object")
    return `The default of '${receiver.name}' has no property '${name}'. It has '${meant}'. Is '${name}' from an older save?`;
  return `No line adds the key ${JSON.stringify(name)} to '${receiver.name}' by that name. There is a key ${JSON.stringify(meant)}. Is ${JSON.stringify(name)} the right one?`;
}

/**
 * The loads of a name that no line saves and that looks like one a line does save: a warning where no line loads that
 * one either, so that the two halves miss each other, else a hint, since the name may be of an older version.
 */
function unsavedLoads(
  files: readonly NamedFile[],
  { saves, loads }: Uses,
  diagnostics: readonly Diagnostic[][],
): void {
  const saved = new Map<string, StorageUse<SaveStatement>>();
  for (const save of saves)
    if ("text" in save.key && !saved.has(save.key.text)) saved.set(save.key.text, save);
  const index = new NameIndex(saved.keys());
  const loaded = new Set(loads.flatMap(({ key }) => ("text" in key ? [key.text] : [])));
  for (const { file, node, key } of loads) {
    if (!("text" in key) || saved.has(key.text)) continue;
    const meant = lookalike(index, key.text);
    if (meant === null) continue;
    const save = saved.get(meant)!;
    const line = `line ${save.node.span.start.line + 1}${save.file === file ? "" : ` of ${files[save.file]!.path}`}`;
    const name = JSON.stringify(key.text);
    const other = `There is a ${JSON.stringify(meant)}, saved on ${line}`;
    const apart =
      !saves.some((each) => mayBe(each.key, key.text)) &&
      !loaded.has(meant) &&
      !loads.some((each) => mayBe(each.key, meant));
    diagnostics[file]!.push(
      apart
        ? createDiagnostic(
            DiagnosticSeverity.Warning,
            MISSING_NAME,
            `No line saves ${name}, so this gives the default unless an older version of the script saved it. ${other}, and no line loads it.`,
            node.key.span,
          )
        : hint(
            `No line saves ${name} by that name. ${other}. Is ${name} from an older version of the script?`,
            node.key,
          ),
    );
  }
}

function storageKey(
  key: Expression,
  textOf: (expression: Expression) => string | undefined,
): StorageKey {
  const text = textOf(key);
  if (text !== undefined) return { text };
  const written = unwrap(key);
  if (written.kind !== "stringLiteral") return { parts: null };
  const parts = [""];
  for (const part of written.parts) {
    const fixed = part.kind === "stringText" ? part.value : textOf(part.expression);
    if (fixed === undefined) parts.push("");
    else parts[parts.length - 1] += fixed;
  }
  return { parts };
}

/** Whether a key with values in it can be `name`. */
function mayBe(key: StorageKey, name: string): boolean {
  if ("text" in key) return false;
  if (key.parts === null) return true;
  const first = key.parts[0]!;
  const last = key.parts.at(-1)!;
  if (name.length < first.length + last.length) return false;
  if (!name.startsWith(first) || !name.endsWith(last)) return false;
  let from = first.length;
  for (const part of key.parts.slice(1, -1)) {
    const at = name.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return from <= name.length - last.length;
}

/** Whether `is` with this type is true of something missing, which counts as `null` (ADR 0021 rule 4.6). */
function admitsNull(type: TypeAnnotation): boolean {
  if (type.kind === "optionalType") return true;
  if (type.kind === "namedType") return type.name === "null";
  return type.kind === "unionType" && type.members.some(admitsNull);
}

function spanKey({ start, end }: Expression["span"]): string {
  return `${start.offset}:${end.offset}`;
}
