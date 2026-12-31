import type { Expression, LoadExpression, Program, SaveStatement, Statement } from "../ast.js";
import { createDiagnostic, DiagnosticSeverity, type Diagnostic } from "../diagnostics.js";
import { dictMethod } from "../dict-operations.js";
import { testedPathSteps, unwrap } from "../expression-children.js";
import { looksMisspelled, NameIndex } from "../nearest-name.js";
import { syntaxNodes } from "../parser/syntax-nodes.js";
import { messageText } from "../runtime/values/text-length.js";
import { quotedText } from "../runtime/values/value-text.js";
import type { KnownValue } from "../static-evaluation.js";
import { placeKey } from "../way-facts.js";
import type { HeldNames } from "./backend.js";

// The names a script asks for that no line fills in (ADR 0021 rule 4.6, #9434): a key of a dict, a property of a loaded
// object, and a name in the save. A warning where the name is surely missing, and a hint where it may still be there and
// looks like one that a line fills in. Whether the line runs is not asked: the new checker knows that (#7927).

const MISSING_NAME = "TSV081";

/**
 * Whether each comparing form tests a dict's key, so that the Tease goes on without the key, or uses it. A method's own
 * contract says so (`dictMethod`), and every other form uses it.
 */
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

interface MissingNames {
  /** Each file's diagnostics with those of its missing names. */
  readonly diagnostics: readonly (readonly Diagnostic[])[];
  /** The tests whose `TSV081` says that they never find their key. */
  readonly tests: readonly Expression[];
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

type Known = (expression: Expression) => KnownValue | undefined;

/** What the check knows of an expression. A name or a value that it does not know supports no message. */
interface NameReader {
  readonly known: Known;
  /** Whether the types prove that the value is not `null` where it is read. */
  readonly nonNull: (expression: Expression) => boolean;
}

interface Inventory {
  readonly asks: Ask[];
  /** Each save but one of `null`, which removes its name (V30 §25); `stores`: whether its value is surely not `null`. */
  readonly saves: (StorageUse<SaveStatement> & { readonly stores: boolean })[];
  readonly loads: StorageUse<LoadExpression>[];
}

/**
 * The project's names that no line fills in, told beside the type check's own `diagnostics`. `held` is what each read of
 * a variable, and each value from outside with names in its default, can hold (`placeKey`).
 */
export function missingNames(
  files: readonly NamedFile[],
  held: ReadonlyMap<string, HeldNames>,
  reader: NameReader,
  diagnostics: readonly (readonly Diagnostic[])[],
): MissingNames {
  const names: Inventory = { asks: [], saves: [], loads: [] };
  files.forEach(({ program }, file) => namesIn(program, file, held, reader, names));
  const told = diagnostics.map((list) => [...list]);
  askedNames(names.asks, told);
  unsavedLoads(files, names, told);
  for (const list of told)
    list.sort((left, right) => left.span.start.offset - right.span.start.offset);
  return {
    diagnostics: told,
    tests: names.asks.flatMap(({ at, held, tests }) => (held.closed && tests ? [at] : [])),
  };
}

/** Adds each place of a file that asks a dict or an object of `held` for a name it lacks, and its saves and loads. */
function namesIn(
  program: Program,
  file: number,
  held: ReadonlyMap<string, HeldNames>,
  { known, nonNull }: NameReader,
  { asks, saves, loads }: Inventory,
): void {
  const tested = new Set<Expression>();
  const test = (form: keyof typeof ASKS, operand: Expression): void => {
    if (ASKS[form] === "tests") for (const step of testedPathSteps(operand)) tested.add(step);
  };
  const ask = (
    of: HeldNames["of"],
    at: Expression,
    object: Expression,
    name: () => string | undefined,
    tests: boolean,
  ): void => {
    const receiver = unwrap(object);
    const names = held.get(placeKey(file, receiver.span));
    if (names?.of !== of) return;
    const asked = name();
    if (asked !== undefined && !names.names.has(asked))
      asks.push({ file, at, receiver, name: asked, held: names, tests });
  };
  for (const node of syntaxNodes(program)) {
    // EVIDENCE: invariant: no other record of the parser's tree has the kind of a statement or an expression.
    const code = node as Expression | Statement;
    switch (code.kind) {
      case "saveStatement": {
        const value = known(code.value);
        if (value === null) break;
        const stores = value !== undefined || nonNull(code.value);
        saves.push({ file, node: code, key: storageKey(code.key, known), stores });
        break;
      }
      case "loadExpression":
        loads.push({ file, node: code, key: storageKey(code.key, known) });
        break;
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
      case "callExpression": {
        const callee = unwrap(code.callee);
        const key = code.arguments[0];
        if (callee.kind !== "propertyAccessExpression" || key?.kind !== "positionalArgument") break;
        const missing = dictMethod(callee.property.name)?.missing;
        if (missing !== undefined)
          ask("dict", code, callee.object, () => textOf(key.value, known), missing !== "fails");
        break;
      }
      case "indexExpression":
        // (`=` adds the key it names, so only `+=` and `-=` ask for a missing one)
        ask("dict", code, code.object, () => textOf(code.index, known), tested.has(code));
        break;
      case "propertyAccessExpression":
        ask("object", code, code.object, () => code.property.name, tested.has(code));
        break;
      default:
    }
  }
}

function textOf(expression: Expression, known: Known): string | undefined {
  const value = known(expression);
  return typeof value === "string" ? value : undefined;
}

/** Tells each of `asks` in its file's `diagnostics`, a hint in the type check's own warning where one stands there. */
function askedNames(asks: readonly Ask[], diagnostics: readonly Diagnostic[][]): void {
  const near = new Map<HeldNames, NameIndex>();
  /** Where the type check's own diagnostic stands in its file's list, by its place: an error's before a warning's. */
  const own = new Map<string, number>();
  if (asks.some(({ held }) => !held.closed))
    diagnostics.forEach((list, file) => {
      list.forEach(({ severity, span }, index) => {
        const key = placeKey(file, span);
        if (severity === DiagnosticSeverity.Error || !own.has(key)) own.set(key, index);
      });
    });
  for (const each of asks) {
    const { file, at, name, held } = each;
    const list = diagnostics[file]!;
    let names = near.get(held);
    if (names === undefined) near.set(held, (names = new NameIndex(held.names)));
    const meant = lookalike(names, name);
    if (!held.closed) {
      if (meant === null) continue;
      const index = own.get(placeKey(file, at.span));
      if (index === undefined) {
        list.push(hint(`${thereIs(held, meant)} Is ${quoted(name)} the right one?`, at));
        continue;
      }
      const said = list[index]!;
      // (an error for a name that no value there has says itself which one was meant)
      if (said.severity === DiagnosticSeverity.Warning)
        list[index] = { ...said, message: `${said.message} ${thereIs(held, meant)}` };
      continue;
    }
    const none = `${ownerOf(each)} has no key ${quoted(name)}, and no line adds it`;
    const others = meant === null ? keysOf(held) : thereIs(held, meant);
    const [code, message] = each.tests
      ? ([MISSING_NAME, `${none}, so this line never finds it. ${others}`] as const)
      : ([
          "TSV043",
          `${none}. If the Tease reaches this use, it will stop with an error. ${others}`,
        ] as const);
    list.push(createDiagnostic(DiagnosticSeverity.Warning, code, message, at.span));
  }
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

/**
 * The loads of a name that no line saves and that looks like one a line does save: a warning where no line loads that
 * one either, so that the two halves miss each other, else a hint, since the name may be of an older version, or one
 * that a line saves by a computed key.
 */
function unsavedLoads(
  files: readonly NamedFile[],
  { saves, loads }: Inventory,
  diagnostics: readonly Diagnostic[][],
): void {
  /** The names that a line may save, which no message says that no line saves, and those that a line surely saves. */
  const filled = new Set<string>();
  const saved = new Map<string, StorageUse<SaveStatement>>();
  for (const save of saves) {
    if (!("text" in save.key)) continue;
    filled.add(save.key.text);
    if (save.stores && !saved.has(save.key.text)) saved.set(save.key.text, save);
  }
  if (saved.size === 0) return;
  const index = new NameIndex(saved.keys());
  const loaded = new Set(loads.flatMap(({ key }) => ("text" in key ? [key.text] : [])));
  const [savedParts, loadedParts] = [computedKeys(saves), computedKeys(loads)];
  for (const { file, node, key } of loads) {
    if (!("text" in key) || filled.has(key.text)) continue;
    const meant = lookalike(index, key.text);
    if (meant === null) continue;
    const save = saved.get(meant)!;
    const line = `line ${save.node.span.start.line + 1}${save.file === file ? "" : ` of ${files[save.file]!.path}`}`;
    const name = quoted(key.text);
    const other = `There is a ${quoted(meant)}, saved on ${line}`;
    if (savedParts.some((parts) => fits(parts, key.text))) {
      diagnostics[file]!.push(hint(`${other}. Is ${name} the right one?`, node.key));
      continue;
    }
    const apart = !loaded.has(meant) && !loadedParts.some((parts) => fits(parts, meant));
    diagnostics[file]!.push(
      apart
        ? createDiagnostic(
            DiagnosticSeverity.Warning,
            MISSING_NAME,
            `No line saves ${name}, so this gives the default unless an older version of the script saved it. ${other}, and no line loads it.`,
            node.key.span,
          )
        : hint(
            `No line saves ${name}. ${other}. Is ${name} from an older version of the script?`,
            node.key,
          ),
    );
  }
}

function storageKey(key: Expression, known: Known): StorageKey {
  const text = textOf(key, known);
  if (text !== undefined) return { text };
  const written = unwrap(key);
  if (written.kind !== "stringLiteral") return { parts: null };
  const parts = [""];
  for (const part of written.parts) {
    const fixed = part.kind === "stringText" ? part.value : textOf(part.expression, known);
    if (fixed === undefined) parts.push("");
    else parts[parts.length - 1] += fixed;
  }
  return parts.length === 1 ? { text: parts[0]! } : { parts };
}

/** The parts of each key with values in it. */
function computedKeys(
  uses: readonly { readonly key: StorageKey }[],
): readonly (readonly string[] | null)[] {
  return uses.flatMap(({ key }) => ("parts" in key ? [key.parts] : []));
}

/** Whether a key with values between its fixed `parts`, two at least, can be `name`. */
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
