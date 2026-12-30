import type {
  BinaryExpression,
  Expression,
  LoadExpression,
  Program,
  SaveStatement,
  Statement,
} from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import { dictMethod } from "../dict-operations.js";
import { testedPathSteps, unwrap } from "../expression-children.js";
import { looksMisspelled, NameIndex } from "../nearest-name.js";
import { syntaxNodes } from "../parser/syntax-nodes.js";
import { messageText } from "../runtime/values/text-length.js";
import { quotedText } from "../runtime/values/value-text.js";
import type { SourceSpan } from "../source.js";
import { placeKey } from "../way-facts.js";
import type { HeldNames, TypeCheckResult } from "./backend.js";

// The names a script asks for that no line fills in (ADR 0021 rule 4.6, #9434): a key of a dict, a property of a loaded
// object, and a name in the save. An error where the line surely stops, a warning where it goes on, and a hint where the
// name may still be there and looks like one that a line fills in.

const MISSING_NAME = "TSV081";

/** Whether each form that asks a dict for a key tests it, so that the line goes on without the key, or uses it. */
const ASKS = {
  is: "tests",
  "==": "uses",
  "!=": "uses",
  switch: "uses",
} as const satisfies Readonly<Record<string, "tests" | "uses">>;

/** How many of a dict's keys a message names. */
const SHOWN_KEYS = 10;

/** A file of the project, as the check reads it. */
interface NamedFile {
  readonly path: string;
  readonly program: Program;
}

/** A use of a dict's key that no line adds: the error, which is a warning where the use cannot run (rule 1.11). */
export interface MissingUse {
  readonly file: number;
  readonly error: Diagnostic;
}

export interface MissingNames {
  /** Each file's warnings and hints. */
  readonly diagnostics: readonly (readonly Diagnostic[])[];
  /** The type check's own warnings at a name that looks like one a line gives, each with that name in its message. */
  readonly spelled: ReadonlyMap<Diagnostic, Diagnostic>;
  readonly uses: readonly MissingUse[];
  /** The right sides of `and`, `or` and `otherwise`, each with its operator's place, in the files that have a use. */
  readonly lazy: readonly { readonly file: number; readonly expression: BinaryExpression }[];
}

/** One place that asks a value for a name. */
interface Ask {
  readonly file: number;
  readonly at: Expression;
  readonly receiver: Expression;
  readonly name: string;
  readonly held: HeldNames;
  readonly tests: boolean;
}

/** A storage key as the source writes it: its text, or the fixed parts around the values in it (`null`: any key). */
type StorageKey = { readonly text: string } | { readonly parts: readonly string[] | null };

interface StorageUse<Node> {
  readonly file: number;
  readonly node: Node;
  readonly key: StorageKey;
}

type Types = Pick<TypeCheckResult, "diagnostics" | "names" | "known">;

/** The project's names that no line fills in. */
export function missingNames(files: readonly NamedFile[], types: Types): MissingNames {
  const asks: Ask[] = [];
  const saves: StorageUse<SaveStatement>[] = [];
  const loads: StorageUse<LoadExpression>[] = [];
  const lazy: MissingNames["lazy"][number][] = [];
  files.forEach(({ program }, file) => {
    for (const ask of asksOf(program, file, types)) asks.push(ask);
    for (const node of syntaxNodes(program)) {
      // EVIDENCE: invariant: no other record of the parser's tree has the kind of a statement or an expression.
      const code = node as Expression | Statement;
      if (code.kind === "saveStatement") {
        // (saving `null` removes the name, V30 §25)
        if (types.known(code.value) !== null)
          saves.push({ file, node: code, key: storageKey(code.key, types) });
      } else if (code.kind === "loadExpression")
        loads.push({ file, node: code, key: storageKey(code.key, types) });
      else if (
        code.kind === "binaryExpression" &&
        (code.operator === "and" || code.operator === "or" || code.operator === "otherwise")
      )
        lazy.push({ file, expression: code });
    }
  });
  const diagnostics = files.map((): Diagnostic[] => []);
  const { uses, spelled } = askedNames(asks, types, diagnostics);
  unsavedLoads(files, saves, loads, diagnostics);
  const used = new Set(uses.map(({ file }) => file));
  return { diagnostics, spelled, uses, lazy: lazy.filter(({ file }) => used.has(file)) };
}

/**
 * The diagnostics of the uses, by file: an error where the use can run, by the statements that never run (`dead`, by
 * file) and the right sides that `skips` says never run, else its warning (`parked`).
 */
export function missingUses(
  { uses, lazy }: Pick<MissingNames, "uses" | "lazy">,
  files: number,
  dead: () => readonly (readonly SourceSpan[])[],
  skips: (file: number, span: SourceSpan) => boolean,
  parked: (error: Diagnostic) => Diagnostic,
): Diagnostic[][] {
  const found = Array.from({ length: files }, (): Diagnostic[] => []);
  if (uses.length === 0) return found;
  const unrun = dead().map((spans) => [...spans]);
  for (const { file, expression } of lazy)
    if (skips(file, expression.span)) unrun[file]!.push(expression.right.span);
  for (const spans of unrun) spans.sort((left, right) => left.start.offset - right.start.offset);
  const next = unrun.map(() => 0);
  /** Where the last of the spans that start before the use ends: past the use, one of them holds it. */
  const ends = unrun.map(() => 0);
  for (const { file, error } of uses.toSorted(
    (left, right) => left.error.span.start.offset - right.error.span.start.offset,
  )) {
    const at = error.span.start.offset;
    const spans = unrun[file]!;
    for (; next[file]! < spans.length && spans[next[file]!]!.start.offset <= at; next[file]! += 1)
      ends[file] = Math.max(ends[file]!, spans[next[file]!]!.end.offset);
    found[file]!.push(at < ends[file]! ? parked(error) : error);
  }
  return found;
}

/** Each place of a file that asks a dict or an object for a name, where the check knows names it can hold. */
function* asksOf(program: Program, file: number, types: Types): Generator<Ask, void, undefined> {
  if (types.names.held.size === 0) return;
  const tested = new Set<Expression>();
  const targets = new Set<Expression>();
  const test = (form: keyof typeof ASKS, operand: Expression): void => {
    if (ASKS[form] === "tests") for (const step of testedPathSteps(operand)) tested.add(step);
  };
  const ask = (
    of: HeldNames["of"],
    at: Expression,
    object: Expression,
    name: string | undefined,
    tests: boolean,
  ): Ask | null => {
    const receiver = unwrap(object);
    const held = types.names.held.get(placeKey(file, receiver.span));
    return name === undefined || held === undefined || held.of !== of || held.names.has(name)
      ? null
      : { file, at, receiver, name, held, tests };
  };
  for (const node of syntaxNodes(program)) {
    // EVIDENCE: invariant: no other record of the parser's tree has the kind of a statement or an expression.
    const code = node as Expression | Statement;
    let asked: Ask | null = null;
    switch (code.kind) {
      case "typeTestExpression":
        test("is", code.value);
        break;
      case "binaryExpression":
        if (code.operator !== "==" && code.operator !== "!=") break;
        test(code.operator, code.left);
        test(code.operator, code.right);
        break;
      case "switchStatement":
        test("switch", code.subject);
        break;
      case "assignmentStatement":
        // (`+=` and `-=` read their target first)
        if (code.operator === "=") targets.add(code.target);
        break;
      case "callExpression": {
        const callee = unwrap(code.callee);
        const key = code.arguments[0];
        if (callee.kind !== "propertyAccessExpression" || key?.kind !== "positionalArgument") break;
        const missing = dictMethod(callee.property.name)?.missing;
        if (missing !== undefined)
          asked = ask("dict", code, callee.object, textOf(key.value, types), missing !== "fails");
        break;
      }
      case "indexExpression":
        if (!targets.has(code))
          asked = ask("dict", code, code.object, textOf(code.index, types), tested.has(code));
        break;
      case "propertyAccessExpression":
        if (!targets.has(code))
          asked = ask("object", code, code.object, code.property.name, tested.has(code));
        break;
      default:
    }
    if (asked !== null) yield asked;
  }
}

function textOf(expression: Expression, types: Types): string | undefined {
  const value = types.known(expression);
  return typeof value === "string" ? value : undefined;
}

function askedNames(
  asks: readonly Ask[],
  types: Types,
  diagnostics: readonly Diagnostic[][],
): Pick<MissingNames, "uses" | "spelled"> {
  const near = new Map<HeldNames, NameIndex>();
  const uses: MissingUse[] = [];
  const spelled = new Map<Diagnostic, Diagnostic>();
  const own = new Map<string, Diagnostic>();
  if (asks.some(({ held }) => !held.closed))
    types.diagnostics.forEach((list, file) => {
      for (const each of list)
        if (own.get(placeKey(file, each.span))?.severity !== DiagnosticSeverity.Error)
          own.set(placeKey(file, each.span), each);
    });
  for (const each of asks) {
    const { file, at, name, held } = each;
    let names = near.get(held);
    if (names === undefined) near.set(held, (names = new NameIndex(held.names)));
    const meant = lookalike(names, name);
    if (!held.closed) {
      if (meant === null) continue;
      const said = own.get(placeKey(file, at.span));
      if (said === undefined) diagnostics[file]!.push(hint(perhapsMeant(each, meant), at));
      // (an error for a name that no value there has says itself which one was meant)
      else if (said.severity === DiagnosticSeverity.Warning)
        spelled.set(said, { ...said, message: `${said.message} ${thereIs(held, meant)}` });
      continue;
    }
    const none = `${ownerOf(each)} has no key ${quoted(name)}, and no line adds it`;
    const others = meant === null ? keysOf(held) : thereIs(held, meant);
    if (each.tests)
      diagnostics[file]!.push(
        createDiagnostic(
          DiagnosticSeverity.Warning,
          MISSING_NAME,
          `${none}, so this line never finds it. ${others}`,
          at.span,
        ),
      );
    else
      uses.push({
        file,
        error: createDiagnostic(
          DiagnosticSeverity.Error,
          "TSV043",
          `${none}, so the Tease would stop with an error at this line. ${others}`,
          at.span,
        ),
      });
  }
  return { uses, spelled };
}

function hint(message: string, at: Expression): Diagnostic {
  return createDiagnostic(DiagnosticSeverity.Info, MISSING_NAME, message, at.span);
}

function quoted(text: string): string {
  return quotedText(messageText(text));
}

/** The one name that a line fills in and that `name` looks like, or `null`. */
function lookalike(filled: NameIndex, name: string): string | null {
  return filled.nearest(name, (other) => looksMisspelled(name, other)) ?? null;
}

function ownerOf({ receiver }: Ask): string {
  return receiver.kind === "identifier" ? `'${receiver.name}'` : "this value";
}

function thereIs({ of }: HeldNames, meant: string): string {
  return `There is a ${of === "dict" ? "key" : "property"} ${quoted(meant)}.`;
}

function keysOf({ names }: HeldNames): string {
  if (names.size === 0) return "No line adds any key.";
  const shown: string[] = [];
  for (const name of names) {
    if (shown.length === SHOWN_KEYS) break;
    shown.push(quoted(name));
  }
  const more = names.size - shown.length;
  if (more > 0) shown.push(`and ${more} more`);
  return `${names.size === 1 ? "Its only key is" : "Its keys are"} ${shown.join(", ")}.`;
}

/** The hint at a name that may come from outside the script, beside one that a line fills in. */
function perhapsMeant(ask: Ask, meant: string): string {
  const [owner, name] = [ownerOf(ask), quoted(ask.name)];
  const none =
    ask.held.of === "dict"
      ? `No line adds the key ${name} to ${owner} by that name.`
      : `No line gives ${owner} a property ${name}.`;
  return `${none} ${thereIs(ask.held, meant)} Is ${name} the right one?`;
}

/**
 * The loads of a name that no line saves and that looks like one a line does save: a warning where no line loads that
 * one either, so that the two halves miss each other, else a hint, since the name may be of an older version.
 */
function unsavedLoads(
  files: readonly NamedFile[],
  saves: readonly StorageUse<SaveStatement>[],
  loads: readonly StorageUse<LoadExpression>[],
  diagnostics: readonly Diagnostic[][],
): void {
  const saved = new Map<string, StorageUse<SaveStatement>>();
  for (const save of saves)
    if ("text" in save.key && !saved.has(save.key.text)) saved.set(save.key.text, save);
  if (saved.size === 0) return;
  const index = new NameIndex(saved.keys());
  const loaded = new Set(loads.flatMap(({ key }) => ("text" in key ? [key.text] : [])));
  const [savedParts, loadedParts] = [computedKeys(saves), computedKeys(loads)];
  for (const { file, node, key } of loads) {
    if (!("text" in key) || saved.has(key.text)) continue;
    const meant = lookalike(index, key.text);
    if (meant === null) continue;
    const save = saved.get(meant)!;
    const line = `line ${save.node.span.start.line + 1}${save.file === file ? "" : ` of ${files[save.file]!.path}`}`;
    const name = quoted(key.text);
    const other = `There is a ${quoted(meant)}, saved on ${line}`;
    const apart =
      !savedParts.some((parts) => fits(parts, key.text)) &&
      !loaded.has(meant) &&
      !loadedParts.some((parts) => fits(parts, meant));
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

function storageKey(key: Expression, types: Types): StorageKey {
  const text = textOf(key, types);
  if (text !== undefined) return { text };
  const written = unwrap(key);
  if (written.kind !== "stringLiteral") return { parts: null };
  const parts = [""];
  for (const part of written.parts) {
    const fixed = part.kind === "stringText" ? part.value : textOf(part.expression, types);
    if (fixed === undefined) parts.push("");
    else parts[parts.length - 1] += fixed;
  }
  return { parts };
}

/** The parts of each key with values in it. */
function computedKeys(
  uses: readonly { readonly key: StorageKey }[],
): readonly (readonly string[] | null)[] {
  return uses.flatMap(({ key }) => ("parts" in key ? [key.parts] : []));
}

/** Whether a key with values between its fixed `parts` can be `name`. */
function fits(parts: readonly string[] | null, name: string): boolean {
  if (parts === null) return true;
  const first = parts[0]!;
  const last = parts.at(-1)!;
  if (name.length < first.length + last.length) return false;
  if (!name.startsWith(first) || !name.endsWith(last)) return false;
  let from = first.length;
  for (const part of parts.slice(1, -1)) {
    const at = name.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return from <= name.length - last.length;
}
