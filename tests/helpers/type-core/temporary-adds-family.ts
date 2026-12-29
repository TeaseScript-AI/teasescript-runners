// An `add` or `addAll` on a value no name holds (#4142), each source with V30's answer written first: a change of a value
// no variable holds is a compile error, TSV067 at the receiver (V30 §16), and a method its receiver does not have is the
// method's TSV043 at the call; an error inside the argument is the argument's own. Only a list's and a set's contract has
// an add's method (`LIST_METHODS`), and a set has no `addAll` (V30 §12).
import type { Expression } from "../../../src/ast.js";

export interface Owed {
  readonly code: string;
  readonly at: string;
}

interface TemporaryAddRow {
  /** Its shape, kind, method and argument, by their names here. */
  readonly axes: readonly [string, Kind, Method, Argument];
  readonly source: string;
  readonly errors: readonly Owed[];
  /** Another gate's refusal the route may give before the add is reached: its sentence and the text it marks. */
  readonly before?: { readonly what: string; readonly at: string };
}

type Kind =
  "list" | "set" | "outside" | "outside or list" | "outside or text" | "text" | "object" | "null";
type Method = "add" | "addAll";
type Argument = "fits" | "error";

/** The collections, outside data alone and beside another kind, null, and two kinds without the method. */
const VALUES: readonly (readonly [Kind, string])[] = [
  ["list", "[1]"],
  ["set", "set[1]"],
  ["outside", "hostValue"],
  ["outside or list", "hostValue otherwise [1]"],
  ["outside or text", 'hostValue otherwise "abc"'],
  ["text", '"abc"'],
  ["object", "{ b: 1 }"],
  ["null", "null"],
];

/** Each shape's receiver around a value no name holds, and the lines it needs before the add. */
const SHAPES: readonly (readonly [
  string,
  (value: string) => { receiver: string; before: string },
])[] = [
  ["element", (value) => ({ receiver: `[${value}][0]`, before: "" })],
  ["member", (value) => ({ receiver: `{ a: ${value} }.a`, before: "" })],
  ["result", (value) => ({ receiver: "pick()", before: `function pick { return ${value} }\n` })],
];

const METHODS: readonly Method[] = ["add", "addAll"];

const ARGUMENTS: readonly (readonly [Argument, Readonly<Record<Method, string>>])[] = [
  ["fits", { add: "2", addAll: "[2]" }],
  ["error", { add: '1 * "wrong"', addAll: '[1 * "wrong"]' }],
];

/** The receiver's own error: TSV067 where the method changes a copy, else the method's TSV043 at the call. */
function receiverError(kind: Kind, method: Method, receiver: string, call: string): Owed {
  const changes = kind === "set" ? method === "add" : kind === "list" || kind.startsWith("outside");
  return changes ? { code: "TSV067", at: receiver } : { code: "TSV043", at: call };
}

/** Every shape, kind, method and argument, crossed. */
export function temporaryAddRows(): TemporaryAddRow[] {
  const rows: TemporaryAddRow[] = [];
  for (const [shape, around] of SHAPES)
    for (const [kind, value] of VALUES)
      for (const method of METHODS)
        for (const [argument, arguments_] of ARGUMENTS) {
          const { receiver, before } = around(value);
          const written = arguments_[method];
          const call = `${receiver}.${method}(${written})`;
          const errors = [receiverError(kind, method, receiver, call)];
          if (argument === "error") errors.push({ code: "TSV043", at: '"wrong"' });
          rows.push({
            axes: [shape, kind, method, argument],
            source: `${before}${call}\nexit\n`,
            errors,
            // (a function's result of no written type that a fallback with outside data gives: the function places'
            // gate, `tools/screen-census.mjs`)
            ...(shape === "result" && kind === "outside or list"
              ? { before: { what: FUNCTION_PLACE, at: value } }
              : {}),
          });
        }
  return rows;
}

const FUNCTION_PLACE =
  "a check or a diagnostic at a function's parameter or result without a written type";

/** An add on a `get`'s result, a value no variable holds: TSV067 at the receiver (V30 §16). */
export const GET_RESULT_ROW = {
  source: "hostValue.get(0, default: []).add(9)",
  errors: [{ code: "TSV067", at: "hostValue.get(0, default: [])" }],
} as const;

/**
 * One source per expression kind as an add's receiver root, by the kind's name: `null` for a name and for the links the
 * root is found through. Typed over every kind, so a new kind fails the build until it has a row. `refused` names a
 * root the screen refuses by its own row, or the import's add, which has no error of its own as its direct value warns
 * (#6681): its sentence and the text it marks. A handle's member error is its kind's own code (`HANDLE_MEMBERS`).
 */
export const ROOT_ROWS: {
  readonly [K in Expression["kind"]]: {
    readonly source: string;
    readonly errors: readonly Owed[];
    readonly refused?: { readonly what: string; readonly at: string };
  } | null;
} = {
  identifier: null,
  parenthesizedExpression: null,
  propertyAccessExpression: null,
  indexExpression: null,
  booleanLiteral: { source: "(true).add(1)", errors: [{ code: "TSV043", at: "(true).add(1)" }] },
  nullLiteral: { source: "(null).add(1)", errors: [{ code: "TSV043", at: "(null).add(1)" }] },
  numberLiteral: { source: "(5).add(1)", errors: [{ code: "TSV043", at: "(5).add(1)" }] },
  durationLiteral: { source: "(5 s).add(1)", errors: [{ code: "TSV043", at: "(5 s).add(1)" }] },
  unitExpression: {
    source: "let n = 2\n(n s).add(1)",
    errors: [{ code: "TSV043", at: "(n s).add(1)" }],
  },
  angleExpression: {
    source: "(90 deg).add(1)",
    errors: [{ code: "TSV043", at: "(90 deg).add(1)" }],
  },
  stringLiteral: { source: '"abc".add(2)', errors: [{ code: "TSV043", at: '"abc".add(2)' }] },
  regexLiteral: { source: "(/a/).add(1)", errors: [{ code: "TSV043", at: "(/a/).add(1)" }] },
  listLiteral: { source: "[1].add(2)", errors: [{ code: "TSV067", at: "[1]" }] },
  objectLiteral: { source: "{ a: 1 }.add(2)", errors: [{ code: "TSV043", at: "{ a: 1 }.add(2)" }] },
  setLiteral: { source: "set[1].add(2)", errors: [{ code: "TSV067", at: "set[1]" }] },
  dictLiteral: {
    source: "dict{ a: 1 }.add(2)",
    errors: [{ code: "TSV043", at: "dict{ a: 1 }.add(2)" }],
  },
  callExpression: {
    source: "function pick { return [1] }\npick().add(2)",
    errors: [{ code: "TSV067", at: "pick()" }],
  },
  unaryExpression: { source: "(-5).add(1)", errors: [{ code: "TSV043", at: "(-5).add(1)" }] },
  binaryExpression: {
    source: "let xs = [1]\n(xs otherwise [2]).add(3)",
    errors: [{ code: "TSV067", at: "(xs otherwise [2])" }],
  },
  rangeExpression: { source: "(1..3).add(4)", errors: [{ code: "TSV043", at: "(1..3).add(4)" }] },
  interactionExpression: {
    source: '(askText "x").add(1)',
    errors: [{ code: "TSV043", at: '(askText "x").add(1)' }],
  },
  sayExpression: {
    source: '(say "hi").add(1)',
    errors: [{ code: "TSV043", at: '(say "hi").add(1)' }],
    refused: { what: "this use of a message handle", at: 'say "hi"' },
  },
  showButtonExpression: {
    source: '(showButton "x").add(1)',
    errors: [{ code: "TSV043", at: '(showButton "x").add(1)' }],
  },
  showPopupExpression: {
    source: '(showPopup "x").add(1)',
    errors: [{ code: "TSV043", at: '(showPopup "x").add(1)' }],
  },
  importTextExpression: {
    source: '(importText(title: "x")).add(1)',
    errors: [{ code: "TSV043", at: '(importText(title: "x")).add(1)' }],
    refused: { what: "this add to a value no name holds", at: '(importText(title: "x")).add(1)' },
  },
  timerExpression: {
    source: '(timer async 5 s { say "x" }).add(1)',
    errors: [{ code: "TSV034", at: '(timer async 5 s { say "x" }).add(1)' }],
  },
  playMediaExpression: {
    source: '(playAudio async "a.mp3").add(1)',
    errors: [{ code: "TSV037", at: '(playAudio async "a.mp3").add(1)' }],
  },
  showCameraExpression: {
    source: "(showCamera).add(1)",
    errors: [{ code: "TSV059", at: "(showCamera).add(1)" }],
  },
  showPermanentButtonExpression: {
    source: '(showPermanentButton "x" { say "x" }).add(1)',
    errors: [{ code: "TSV043", at: '(showPermanentButton "x" { say "x" }).add(1)' }],
  },
  loadExpression: {
    source: '(load "k", default: [1]).add(2)',
    errors: [{ code: "TSV067", at: '(load "k", default: [1])' }],
  },
  tagQueryExpression: {
    source: '(findImages()).add("a.jpg")',
    errors: [{ code: "TSV067", at: "(findImages())" }],
  },
  typeTestExpression: {
    source: "(hostValue is integer).add(1)",
    errors: [{ code: "TSV043", at: "(hostValue is integer).add(1)" }],
  },
};
