// The generated families of a direct use of a parameter without a written type (#2686), each row with V30's answer
// stated from the language text, before any run (V30 §§4, 8, 11–13, 16, 18; ADR 0021 rules 1.5, 1.8, 1.9). The rows are
// the evidence of #2686's first pull request (its plan, section 4), ported unchanged.

import { operatorRow } from "../../../src/type-inference/core/operator-table.js";
import { VALUE_KIND_NAMES, type ValueKind } from "../../../src/values/value-kinds.js";

/** A value outside data brings to a run (`hostValue`). */
type Scalar = boolean | number | string | null;
export type Host = Scalar | { readonly name: string };

/**
 * One run as V30 says it goes: the lines said, and whether it fails (with the runtime's code, where stated); the label
 * each input it requests of the player, in order, where it requests one (`text`, a button as `button <label>`).
 */
export interface Run {
  readonly said: readonly string[];
  readonly failed: boolean;
  readonly code: string | null;
  readonly inputs?: readonly string[];
}

export type V30 =
  | { readonly outcome: "errors" }
  | {
      readonly outcome: "plan";
      /**
       * The use's warning: `required` where a call of an unknown actual reaches it, then naming `unknownLines` at one
       * of `reads`; `optional` where only a call after `exit` has one; `none`: no warning at `reads`.
       */
      readonly warning: "none" | "required" | "optional";
      readonly reads: readonly (readonly [number, number])[];
      /** The file of `reads`, where it is not `main.tease`. */
      readonly file?: string;
      /** Each named call: its line, or its line and file where that is not the warning's. */
      readonly unknownLines: readonly (number | string)[];
      /** Each further use's warning, at its read, naming its own calls as `unknownLines` does. */
      readonly others?: readonly {
        readonly read: readonly [number, number];
        readonly unknownLines: readonly (number | string)[];
      }[];
      /** Each run's outcome, in `Row.hosts`' order; absent where V30's run depends on more than the row states. */
      readonly runs?: readonly Run[];
    };

export interface Row {
  readonly name: string;
  readonly files: readonly { readonly path: string; readonly source: string }[];
  /** The value of `hostValue` in each run. */
  readonly hosts: readonly Host[];
  readonly v30: V30;
  /** Where the route refuses the row, the refused construct's offsets in its first file, where a row states them. */
  readonly refusedAt?: readonly [number, number];
}

const main = (source: string): Row["files"] => [{ path: "main.tease", source }];
const kindOf = (v: Host): string =>
  typeof v === "boolean"
    ? "boolean"
    : typeof v === "number"
      ? Number.isInteger(v)
        ? "integer"
        : "number"
      : v === null
        ? "null"
        : typeof v === "string"
          ? "string"
          : "object";
/** A value as `say` shows it (V30 §8). */
const show = (v: Scalar): string => String(v);
/** A number's value; `NaN` for any other, which no row computes with. */
const num = (v: Scalar): number => (typeof v === "number" ? v : Number.NaN);
const lineOf = (source: string, at: number): number => source.slice(0, at).split("\n").length;
const plan = (said: readonly string[], failed = false, code: string | null = null): V30 => ({
  outcome: "plan",
  warning: "none",
  reads: [],
  unknownLines: [],
  runs: [{ said, failed, code }],
});
const ERRORS: V30 = { outcome: "errors" };

// The direct family: owner × the parameter's shape × binding × default × the two calls' actuals × the second call live
// or after `exit`.

interface Owner {
  readonly use: string;
  readonly kinds: readonly string[];
  /** The runtime's failure code at the use. */
  readonly code: string;
  readonly result: boolean;
  /** The text ending in the use's read of `p`. */
  readonly read: string;
  readonly fit: string;
  readonly bad: string;
  /** A fitting and a violating value of outside data. */
  readonly fitHost: Scalar;
  readonly badHost: Scalar;
}

const OWNERS: Readonly<Record<string, Owner>> = {
  condition: {
    use: 'if p {\n    say "y"\n  }',
    kinds: ["boolean"],
    code: "TSR026",
    result: false,
    read: "if p",
    fit: "true",
    bad: "3",
    fitHost: true,
    badHost: 3,
  },
  count: {
    use: 'repeat p {\n    say "y"\n  }',
    kinds: ["integer"],
    code: "TSR043",
    result: false,
    read: "repeat p",
    fit: "2",
    bad: '"s"',
    fitHost: 2,
    badHost: "s",
  },
  subtract: {
    use: "say p - 1",
    kinds: ["integer", "number"],
    code: "TSR027",
    result: false,
    read: "say p",
    fit: "3",
    bad: '"s"',
    fitHost: 3,
    badHost: "s",
  },
  "written-local": {
    use: "let x: integer = p\n  say x",
    kinds: ["integer"],
    code: "TSR058",
    result: false,
    read: "= p",
    fit: "3",
    bad: '"s"',
    fitHost: 3,
    badHost: "s",
  },
  "written-result": {
    use: "return p",
    kinds: ["integer"],
    code: "TSR058",
    result: true,
    read: "return p",
    fit: "3",
    bad: '"s"',
    fitHost: 3,
    badHost: "s",
  },
};
const SHAPES = ["alone", "other-before", "other-after"] as const;
const BINDINGS = ["positional", "named", "named-reversed"] as const;
export const DEFAULTS = ["none", "fit", "bad", "number"] as const;
export const ACTUALS = ["fit", "bad", "null", "number", "unknown", "omitted"] as const;
const LIVENESS = ["live", "dead"] as const;

const LITERALS: Readonly<Record<string, Scalar>> = {
  true: true,
  "2": 2,
  "3": 3,
  '"s"': "s",
  null: null,
  "2.5": 2.5,
};

/** What one invocation's use does with a value (V30's runtime): the lines said, and whether it fails. */
function behave(owner: Owner, name: string, value: Scalar): { said: string[]; failed: boolean } {
  if (!owner.kinds.includes(kindOf(value))) return { said: [], failed: true };
  if (name === "condition") return { said: value === true ? ["y"] : [], failed: false };
  if (name === "count") return { said: Array<string>(num(value)).fill("y"), failed: false };
  if (name === "subtract") return { said: [show(num(value) - 1)], failed: false };
  return { said: [show(value)], failed: false };
}

interface DirectAxes {
  readonly owner: string;
  readonly shape: (typeof SHAPES)[number];
  readonly binding: (typeof BINDINGS)[number];
  readonly default: (typeof DEFAULTS)[number];
  readonly first: (typeof ACTUALS)[number];
  readonly second: (typeof ACTUALS)[number];
  readonly live: (typeof LIVENESS)[number];
}

/** The row of these axes, or `null` where V30 has no such program (an omitted argument without a default, …). */
function directRow(axes: DirectAxes): Row | null {
  const { shape, binding, live } = axes;
  const owner = OWNERS[axes.owner]!;
  if (axes.default === "none" && (axes.first === "omitted" || axes.second === "omitted"))
    return null;
  // (a required parameter after a defaulted one is invalid, V30 §11)
  if (axes.default !== "none" && shape === "other-after") return null;
  if (binding === "named-reversed" && shape === "alone") return null;
  // (both calls omit `p`: reversing the named arguments changes no call)
  if (binding === "named-reversed" && axes.first === "omitted" && axes.second === "omitted")
    return null;
  const dtext = { none: null, fit: owner.fit, bad: owner.bad, number: "2.5" }[axes.default];
  const p = dtext === null ? "p" : `p = ${dtext}`;
  const params = { alone: [p], "other-before": ["q", p], "other-after": [p, "q"] }[shape];
  let source =
    `function f(${params.join(", ")})${owner.result ? ": integer" : ""} {\n  say "in"\n` +
    (shape === "alone" ? "" : "  say q\n") +
    `  ${owner.use}\n}\n`;
  const literal = (mode: string): string | null =>
    mode === "omitted"
      ? null
      : mode === "unknown"
        ? "hostValue"
        : mode === "fit"
          ? owner.fit
          : mode === "bad"
            ? owner.bad
            : mode === "null"
              ? "null"
              : "2.5";
  const call = (mode: string): string => {
    const value = literal(mode);
    let parts: [string, string | null][] =
      shape === "other-before"
        ? [
            ["q", "1"],
            ["p", value],
          ]
        : shape === "other-after"
          ? [
              ["p", value],
              ["q", "1"],
            ]
          : [["p", value]];
    parts = parts.filter(([, v]) => v !== null);
    if (binding === "named-reversed") parts.reverse();
    const named = binding !== "positional";
    return `${owner.result ? "say f(" : "f("}${parts.map(([n, v]) => (named ? `${n}: ${v}` : v)).join(", ")})`;
  };
  const read = source.indexOf(owner.read) + owner.read.length - 1;
  const lines: number[] = [];
  for (const [i, mode] of [axes.first, axes.second].entries()) {
    if (i === 1 && live === "dead") source += "exit\n";
    lines.push(source.split("\n").length);
    source += `${call(mode)}\n`;
  }
  if (live === "live") source += "exit\n";

  // V30's answer
  const kinds = owner.kinds;
  const actuals = [axes.first, axes.second];
  // (V30 §11: a non-whole argument or default makes `p` a number in every call, which a whole-number use refuses)
  const widened =
    (actuals.includes("number") || axes.default === "number") &&
    kinds.includes("integer") &&
    !kinds.includes("number");
  const violates = (text: string): boolean => !kinds.includes(kindOf(LITERALS[text]!));
  const error =
    widened ||
    (dtext !== null && violates(dtext) && !(widened && dtext === "2.5")) ||
    actuals.some(
      (mode) =>
        mode !== "omitted" &&
        mode !== "unknown" &&
        violates(literal(mode)!) &&
        !(widened && mode === "number"),
    );
  const name = [
    axes.owner,
    shape,
    binding,
    `default-${axes.default}`,
    axes.first,
    axes.second,
    live,
  ].join("/");
  if (error) return { name, files: main(source), hosts: [null], v30: ERRORS };
  const unknown = actuals.flatMap((mode, i) => (mode === "unknown" ? [i] : []));
  const unknownLive = unknown.filter((i) => i === 0 || live === "live");
  const hosts: Scalar[] = unknown.length > 0 ? [owner.fitHost, owner.badHost, 2.5] : [null];
  const runs = hosts.map((host): Run => {
    const said: string[] = [];
    let failed = false;
    for (const [i, mode] of actuals.entries()) {
      if (i === 1 && live === "dead") break;
      said.push("in");
      if (shape !== "alone") said.push("1");
      const value =
        mode === "unknown" ? host : LITERALS[mode === "omitted" ? dtext! : literal(mode)!]!;
      const done = behave(owner, axes.owner, value);
      said.push(...done.said);
      failed = done.failed;
      if (failed) break;
    }
    return { said, failed, code: failed ? owner.code : null };
  });
  return {
    name,
    files: main(source),
    hosts,
    v30: {
      outcome: "plan",
      warning: unknownLive.length > 0 ? "required" : unknown.length > 0 ? "optional" : "none",
      reads: [[read, read + 1]],
      unknownLines: unknown.map((i) => lines[i]!),
      runs,
    },
  };
}

// The pair rule: two parameters of one operation, each call's pair judged as that call binds it (V30 §§4, 11).

const HOST = Symbol("hostValue");
type JointValue = Scalar | typeof HOST;
const JOINT_KINDS: readonly [string, JointValue][] = [
  ["1", 1],
  ['"x"', "x"],
  ["2.5", 2.5],
  ["null", null],
  ["hostValue", HOST],
];
const JOINT_SECOND: readonly [string, string][] = [
  ["2", "3"],
  ['"x"', '"y"'],
  ["1", '"y"'],
  ["hostValue", "2"],
];
const JOINT_VALUES: ReadonlyMap<string, JointValue> = new Map([
  ...JOINT_KINDS,
  ["2", 2],
  ["3", 3],
  ['"y"', "y"],
]);

/** V30 §4: `+` adds numbers or joins two texts, `-` subtracts numbers; `null` where the pair has no row. */
function jointApply(op: string, x: Scalar, y: Scalar): string | null {
  const numeric = (v: Scalar) => typeof v === "number";
  if (numeric(x) && numeric(y)) return show(op === "+" ? num(x) + num(y) : num(x) - num(y));
  if (op === "+" && typeof x === "string" && typeof y === "string") return x + y;
  return null;
}

export function jointRows(): Row[] {
  const rows: Row[] = [];
  for (const op of ["+", "-"])
    for (const [a1] of JOINT_KINDS)
      for (const [b1] of JOINT_KINDS)
        for (const [a2, b2] of JOINT_SECOND)
          for (const live of LIVENESS) {
            let source = `function f(a, b) {\n  say "in"\n  say a ${op} b\n}\n`;
            const at = source.indexOf(`a ${op}`);
            const calls: [string, string][] = [
              [a1, b1],
              [a2, b2],
            ];
            const lines: number[] = [];
            for (const [i, [x, y]] of calls.entries()) {
              if (i === 1 && live === "dead") source += "exit\n";
              lines.push(source.split("\n").length);
              source += `f(${x}, ${y})\n`;
            }
            if (live === "live") source += "exit\n";
            const values = calls.map(([x, y]): [JointValue, JointValue] => [
              JOINT_VALUES.get(x)!,
              JOINT_VALUES.get(y)!,
            ]);
            const unknown = values.flatMap(([x, y], i) => (x === HOST || y === HOST ? [i] : []));
            const error = values.some(
              ([x, y]) => x !== HOST && y !== HOST && jointApply(op, x, y) === null,
            );
            const name = ["joint", op, `${a1},${b1}`, `${a2},${b2}`, live].join("/");
            if (error) {
              rows.push({ name, files: main(source), hosts: [null], v30: ERRORS });
              continue;
            }
            const hosts: Scalar[] = unknown.length > 0 ? [1, "x"] : [null];
            const runs = hosts.map((host): Run => {
              const said: string[] = [];
              for (const [i, [x, y]] of values.entries()) {
                if (i === 1 && live === "dead") break;
                said.push("in");
                const shown = jointApply(op, x === HOST ? host : x, y === HOST ? host : y);
                if (shown === null) return { said, failed: true, code: null };
                said.push(shown);
              }
              return { said, failed: false, code: null };
            });
            const unknownLive = unknown.filter((i) => i === 0 || live === "live");
            rows.push({
              name,
              files: main(source),
              hosts,
              v30: {
                outcome: "plan",
                warning:
                  unknownLive.length > 0 ? "required" : unknown.length > 0 ? "optional" : "none",
                reads: [
                  [at, at + 1],
                  [at + 4, at + 5],
                  [at, at + 5],
                ],
                unknownLines: unknown.map((i) => lines[i]!),
                runs,
              },
            });
          }
  return rows;
}

// A subtraction under a guard (V30 §§11, 13): a type or null test of the parameter narrows it in each call; any other
// condition or a loop does not, and a known wrong call is an error there whether or not the branch runs.

const GUARDS: readonly [string, string, ((v: Scalar) => boolean) | null][] = [
  ["type test", "if p is integer {\n    say p - 1\n  }", (v) => kindOf(v) === "integer"],
  [
    "type test else",
    "if p is string {\n    say p\n  } else {\n    say p - 1\n  }",
    (v) => kindOf(v) !== "string",
  ],
  ["null test", "if p != null {\n    say p - 1\n  }", (v) => v !== null],
  ["other condition", "if hostValue == 7 {\n    say p - 1\n  }", null],
  ["loop", "repeat 2 {\n    say p - 1\n  }", null],
];
const GUARD_ACTUALS: readonly [string, Scalar][] = [
  ["3", 3],
  ['"s"', "s"],
  ["null", null],
  ["2.5", 2.5],
];

export function guardRows(): Row[] {
  const rows: Row[] = [];
  for (const [guard, use, narrows] of GUARDS)
    for (const [a1, v1] of GUARD_ACTUALS)
      for (const [a2, v2] of GUARD_ACTUALS)
        for (const live of LIVENESS) {
          let source = `function f(p) {\n  say "in"\n  ${use}\n}\n`;
          for (const [i, a] of [a1, a2].entries()) {
            if (i === 1 && live === "dead") source += "exit\n";
            source += `f(${a})\n`;
          }
          if (live === "live") source += "exit\n";
          const values = [v1, v2];
          const name = ["guard", guard, a1, a2, live].join("/");
          const error = values.some(
            (v) => (narrows === null || narrows(v)) && !["integer", "number"].includes(kindOf(v)),
          );
          if (error) {
            rows.push({ name, files: main(source), hosts: [null], v30: ERRORS });
            continue;
          }
          const hosts: Scalar[] = guard === "other condition" ? [7, 0] : [null];
          const runs = hosts.map((host): Run => {
            const said: string[] = [];
            for (const [i, v] of values.entries()) {
              if (i === 1 && live === "dead") break;
              said.push("in");
              if (guard === "type test else" && kindOf(v) === "string") said.push(show(v));
              else if (guard === "loop") said.push(show(num(v) - 1), show(num(v) - 1));
              else if (guard === "other condition") {
                if (host === 7) said.push(show(num(v) - 1));
              } else if (narrows!(v)) said.push(show(num(v) - 1));
            }
            return { said, failed: false, code: null };
          });
          rows.push({
            name,
            files: main(source),
            hosts,
            v30: { outcome: "plan", warning: "none", reads: [], unknownLines: [], runs },
          });
        }
  return rows;
}

// The store family: the closed list's rows, each with one call that fits, and a store into the formal (V30 §12: a
// variable keeps its inferred type; a non-whole number widens the parameter in every call).

const STORE_ROWS: readonly [
  string,
  string,
  Scalar,
  string,
  (v: Scalar) => string[],
  readonly string[],
][] = [
  ["operator", "3", 3, "say p - 1", (v) => [show(num(v) - 1)], ["integer", "number"]],
  [
    "condition",
    "true",
    true,
    'if p {\n    say "y"\n  }',
    (v) => (v === true ? ["y"] : []),
    ["boolean"],
  ],
  [
    "count",
    "2",
    2,
    'repeat p {\n    say "r"\n  }',
    (v) => Array<string>(num(v)).fill("r"),
    ["integer"],
  ],
  ["written-store", "3", 3, "let n: integer = p\n  say n", (v) => [show(v)], ["integer"]],
  ["written-return", "3", 3, "return p", (v) => [show(v)], ["integer"]],
];
/** A store's text and the value it leaves, `null` where it stores another kind; absent where it does not apply. */
const STORES: readonly [
  string,
  (row: string) => [string, ((v: Scalar) => Scalar) | null] | undefined,
][] = [
  [
    "assignment, same kind",
    (row) =>
      row === "condition"
        ? ["p = false", () => false]
        : row === "count"
          ? ["p = 1", () => 1]
          : ["p = 5", () => 5],
  ],
  [
    "assignment, another kind",
    (row) => (row === "condition" ? ["p = 1", null] : ['p = "x"', null]),
  ],
  ["compound, whole", (row) => (row === "condition" ? undefined : ["p += 1", (v) => num(v) + 1])],
  [
    "compound, non-whole",
    (row) => (row === "condition" ? undefined : ["p += 0.5", (v) => num(v) + 0.5]),
  ],
  ["compound, minus", (row) => (row === "condition" ? undefined : ["p -= 1", (v) => num(v) - 1])],
];
const PLACES = ["before the use", "after the use", "after the use in a two-round repeat"] as const;

export function storeRows(): Row[] {
  const rows: Row[] = [];
  for (const [row, actual, value, use, says, kinds] of STORE_ROWS)
    for (const [storeName, make] of STORES) {
      const made = make(row);
      if (made === undefined) continue;
      const [store, after] = made;
      for (const place of PLACES) {
        // (a `return` in a loop would leave the written result's function without one on the path after it)
        if (row === "written-return" && place.endsWith("repeat")) continue;
        const body =
          place === "before the use"
            ? `  ${store}\n  ${use}`
            : place === "after the use"
              ? `  ${use}\n  ${store}`
              : `  repeat 2 {\n    ${use.replaceAll("\n", "\n  ")}\n    ${store}\n  }`;
        const header = row === "written-return" ? "function f(p): integer {" : "function f(p) {";
        const source =
          `${header}\n${body}\n}\n` +
          (row === "written-return" ? `say f(${actual})\nexit\n` : `f(${actual})\nexit\n`);
        const name = `stores/${row}/${storeName}/${place}`;
        // (a store after a `return` cannot run, so its own fault is a warning, ADR 0021 rule 1.11)
        const parked = row === "written-return" && place === "after the use";
        // (another kind stored, or a non-whole number where the use needs a whole one: a compile error)
        if (
          (after === null && !parked) ||
          (storeName === "compound, non-whole" && !kinds.includes("number"))
        ) {
          rows.push({ name, files: main(source), hosts: [0], v30: ERRORS });
          continue;
        }
        let said: string[];
        if (place === "before the use") said = says(after!(value));
        else if (place === "after the use") said = says(value);
        else said = [...says(value), ...says(after!(value))];
        rows.push({ name, files: main(source), hosts: [0], v30: plan(said) });
      }
    }
  return rows;
}

// The repair family: an operator's fixed peer (V30 §4's table, the runtime's), an actual's form (V30 §§8, 11–12, 16,
// 18), the composition's cache, and a string interpolating outside data.

const OPERATORS = ["+", "-", "*", "/", "%", "<", "<=", ">", ">="] as const;
const PEERS: readonly [ValueKind, string][] = [
  ["integer", "1"],
  ["number", "1.5"],
  ["string", '"x"'],
  ["boolean", "true"],
  ["null", "null"],
  ["duration", "2 s"],
  ["calendarDuration", "2 calendar days"],
  ["angle", "90 deg"],
  ["list", "[1]"],
];

/** A peer V30 §4 has no row for beside any operand kind, in that order: the operation is a compile error. */
const noRow = (op: (typeof OPERATORS)[number], peer: ValueKind, right: boolean): boolean =>
  VALUE_KIND_NAMES.every((tag) => operatorRow(op, right ? [tag, peer] : [peer, tag]) === undefined);

const COUNT = 'function f(p) {\n  repeat p {\n    say "r"\n  }\n}\n';
/** (name, the lines before the function, the second call's lines, V30's outcome) */
const REPAIR_ACTUALS: readonly [string, string, string, "plan" | "errors"][] = [
  ["literal whole", "", "f(3)", "plan"],
  ["literal non-whole", "", "f(2.5)", "errors"],
  ["operation of literals, whole", "", "f(1 + 1)", "plan"],
  ["operation of literals, non-whole", "", "f(1 + 0.5)", "errors"],
  ["let, unwritten, whole", "let v = 3\n", "f(v)", "plan"],
  ["let, unwritten, widened later", "let v = 3\n", "f(v)\nv = 2.5", "errors"],
  ["let, unwritten, widened after exit", "let v = 3\n", "f(v)\nexit\nv = 2.5", "errors"],
  ["let, written integer", "let v: integer = hostValue\n", "f(v)", "plan"],
  ["let, written integer?", "let v: integer? = hostValue\n", "f(v)", "errors"],
  ["let, written number", "let v: number = 2\n", "f(v)", "errors"],
  ["let, written string", "let v: string = hostValue\n", "f(v)", "errors"],
  ["global, whole", "global g = 3\n", "f(g)", "plan"],
  ["global, widened later", "global g = 3\n", "f(g)\ng = 2.5", "errors"],
  ["loop variable, whole", "", "for x in [1, 2] {\n  f(x)\n}", "plan"],
  ["loop variable, non-whole", "", "for x in [1, 2.5] {\n  f(x)\n}", "errors"],
  ["parameter of the caller", "function h(n) {\n  f(n)\n}\n", "h(3)", "plan"],
  ["element read", "let xs = [3]\n", "f(xs[0])", "plan"],
  ["author function's result", "function three {\n  return 3\n}\n", "f(three())", "plan"],
  ["outside data", "", "f(hostValue)", "plan"],
  ["typed load", "", 'f(load("k", default: 3))', "plan"],
  ["built-in's result", "", "f(toInteger(hostValue, default: 3))", "plan"],
  ["operation reading a variable", "let v = 3\n", "f(v + 1)", "plan"],
  ["operation reading a variable widened later", "let v = 3\n", "f(v + 1)\nv = 2.5", "errors"],
  [
    "author function's result reading a widened global",
    "global g = 3\nfunction get {\n  return g\n}\n",
    "f(get())\ng = 2.5",
    "errors",
  ],
  [
    "parameter of the caller, written integer, beside an outside call",
    "function h(n: integer) {\n  f(n)\n}\n",
    "h(3)\nf(hostValue)",
    "plan",
  ],
  [
    "author function's result, beside an outside call",
    "function three {\n  return 3\n}\n",
    "f(three())\nf(hostValue)",
    "plan",
  ],
  // (a compound whose answer at its own point is narrower than its type: `get` with `default: null` is optional)
  ["list get, default null", "", "f([2].get(0, default: null))", "errors"],
  ["list get, default whole", "", "f([2].get(0, default: 1))", "plan"],
  [
    "parameter of the caller, a call with a non-whole number",
    "function h(n) {\n  f(n)\n}\n",
    "h(3)\nh(2.5)",
    "errors",
  ],
];
/** Two uses, so that an entry the composition makes for the first is read for the second: each a V30 error. */
const MEMO: readonly [string, string][] = [
  ["operator key", 'function f(p) {\n  say p + "x"\n  say p - "x"\n}\nf(hostValue)\nexit\n'],
  ["walk key", `let v = 3\n${COUNT}f(1 + 1)\nf(v + 1)\nv = 2.5\nexit\n`],
  [
    "operator key, two functions, + first",
    'function f(p) {\n  say p + "x"\n}\nfunction g(q) {\n  say q - "x"\n}\nf(hostValue)\ng(hostValue)\nexit\n',
  ],
  [
    "operator key, two functions, - first",
    'function g(q) {\n  say q - "x"\n}\nfunction f(p) {\n  say p + "x"\n}\nf(hostValue)\ng(hostValue)\nexit\n',
  ],
  // (each domain of a formal judged on its own, its calls walked once: a text fits the first use and not the count)
  [
    "fit per domain",
    'function f(p) {\n  repeat p {\n    say "r"\n  }\n  say p + "x"\n}\nf("a")\nexit\n',
  ],
];
/** A plan that must warn at the use, its runs not stated (they depend on the outside value). */
const warned = (read: number, unknownLines: number[]): V30 => ({
  outcome: "plan",
  warning: "required",
  reads: [[read, read + 1]],
  unknownLines,
});

export function repairRows(): Row[] {
  const rows: Row[] = [];
  for (const op of OPERATORS)
    for (const right of [true, false])
      for (const [kind, literal] of PEERS) {
        const expression = right ? `p ${op} ${literal}` : `${literal} ${op} p`;
        const source = `function f(p) {\n  say ${expression}\n}\nf(hostValue)\nexit\n`;
        const at = source.indexOf(expression);
        rows.push({
          name: `peer/${op}/${right ? "right" : "left"}/${kind}`,
          files: main(source),
          hosts: [0],
          v30: noRow(op, kind, right)
            ? ERRORS
            : warned(right ? at : at + expression.length - 1, [4]),
        });
      }
  for (const [name, before, call, outcome] of REPAIR_ACTUALS) {
    const source = `${before}${COUNT}f(2)\n${call}\n${call.includes("exit") ? "" : "exit\n"}`;
    const read = source.indexOf("repeat p") + 7;
    const outside = source.indexOf("f(hostValue)");
    // (outside data as the actual itself warns at the use; read inside another actual, the warning is that actual's)
    rows.push({
      name: `actual/${name}`,
      files: main(source),
      hosts: [3],
      v30:
        outcome === "errors"
          ? ERRORS
          : outside >= 0
            ? warned(read, [lineOf(source, outside)])
            : {
                outcome: "plan",
                warning: call.includes("hostValue") ? "optional" : "none",
                reads: [[read, read + 1]],
                unknownLines: [],
              },
    });
  }
  for (const [name, source] of MEMO)
    rows.push({ name: `memo/${name}`, files: main(source), hosts: [3], v30: ERRORS });
  // (a string argument interpolating a member of outside data: the warning inside it is the argument's own, never the
  // store's; the use `p + "!"` takes every call)
  const interpolating = 'function f(p) {\n  say p + "!"\n}\nf("a")\nf("${hostValue.name}")\nexit\n';
  rows.push({
    name: "actual/string interpolating a member of outside data",
    files: main(interpolating),
    hosts: [{ name: "b" }, 3],
    v30: { outcome: "plan", warning: "optional", reads: [], unknownLines: [] },
  });
  rows.push({
    name: "peer/compound/list get, default null",
    files: main("function f(p) {\n  say p + [2].get(0, default: null)\n}\nf(hostValue)\nexit\n"),
    hosts: [0],
    v30: ERRORS,
  });
  return rows;
}

// The flow set: a use around or after each control form, every row with a call that violates some use (V30 §§4, 7, 11,
// 13; ADR 0021 rules 1.5, 1.8, 1.9), and the notes of the plan's first round.

const fn = (params: string, lines: readonly string[]): string =>
  `function f(${params}) {\n${lines.map((line) => `  ${line}\n`).join("")}}\n`;

const INSIDE: readonly [string, string[], string, string, string[]][] = [
  [
    "if-else type test",
    ["if q is integer {", "  say p - 1", "} else {", '  say p + "!"', "}"],
    "1",
    '"tag"',
    ["2", "x!"],
  ],
  [
    "if-else null test",
    ["if q != null {", "  say p - 1", "} else {", '  say p + "!"', "}"],
    "1",
    "null",
    ["2", "x!"],
  ],
  ["if without else", ["if q is integer {", "  say p - 1", "}"], "1", '"tag"', ["2"]],
  [
    "switch case and default",
    ["switch q {", "  case is integer { say p - 1 }", '  default { say p + "!" }', "}"],
    "1",
    '"tag"',
    ["2", "x!"],
  ],
  ["while body", ["while q is integer {", "  say p - 1", "  break", "}"], "1", '"tag"', ["2"]],
  ["repeat body", ["repeat q {", "  say p - 1", "}"], "1", "0", ["2"]],
  ["for body", ["for item in q {", "  say p - 1", "}"], "[1]", "[]", ["2"]],
  ["and right operand", ["if q is integer and p - 1 > 0 {", '  say "y"', "}"], "1", '"tag"', ["y"]],
  [
    "or right operand",
    ["if q is string or p - 1 > 0 {", '  say "y"', "}"],
    "1",
    '"tag"',
    ["y", "y"],
  ],
  ["otherwise right operand", ["say q otherwise (p - 1)"], "null", "5", ["2", "5"]],
  ["a call's default", ["say toInteger(q, default: p - 1)"], '"z"', "7", ["2", "7"]],
  [
    "continue before it",
    ["repeat 1 {", "  if q is string {", "    continue", "  }", "  say p - 1", "}"],
    "1",
    '"tag"',
    ["2"],
  ],
];
// (the plan's first round's guard witnesses that the `inside` rows do not already write)
const ROUND_1: readonly [string, string][] = [
  [
    "peer-while-guard",
    fn("p, q", [
      "while q is integer {",
      "  say p - 1",
      "  break",
      "}",
      'if q is string { say p + "!" }',
    ]) + 'f(3, 1)\nf("x", "tag")\nexit\n',
  ],
  [
    "peer-logical-guard",
    fn("p, q", [
      "if q is integer and q > 0 {",
      "  say p - 1",
      "}",
      'if q is string { say p + "!" }',
    ]) + 'f(3, 1)\nf("x", "tag")\nexit\n',
  ],
  [
    "peer-guard-default",
    fn("p, q = 1", ["if q is integer {", "  say p - 1", "} else {", '  say p + "!"', "}"]) +
      'f(3)\nf("x", "tag")\nexit\n',
  ],
];

export function flowRows(): Row[] {
  const rows: Row[] = [];
  const add = (
    form: string,
    name: string,
    files: Row["files"],
    v30: V30,
    refusedAt?: readonly [number, number],
  ) =>
    rows.push({
      name: `flow/${form}/${name}`,
      files,
      hosts: [0],
      v30,
      ...(refusedAt === undefined ? {} : { refusedAt }),
    });
  // the use stands inside a form some invocation does not run: each call runs only its own branch
  for (const [name, lines, a, b, said] of INSIDE)
    add("inside", name, main(fn("p, q", lines) + `f(3, ${a})\nf("x", ${b})\nexit\n`), plan(said));
  for (const [name, declaration] of [
    ["a global's value", "global mode = 1\n"],
    ["a file variable's value", "let mode = 1\n"],
  ] as const)
    add(
      "inside",
      name,
      main(
        declaration +
          fn("p", ["if mode == 1 {", "  say p - 1", "} else {", '  say p + "!"', "}"]) +
          'f(3)\nmode = 2\nf("x")\nexit\n',
      ),
      plan(["2", "x!"]),
    );
  // the use follows a form that leaves the function for some invocations
  for (const [name, lines] of [
    ["return", ["if q is string {", "  return", "}"]],
    ["exit", ["if q is string {", "  exit", "}"]],
    ["a call that cannot return", ["if q is string {", "  stop()", "}"]],
  ] as const) {
    const before = name === "a call that cannot return" ? "function stop {\n  exit\n}\n" : "";
    add(
      "before",
      name,
      main(before + fn("p, q", [...lines, "say p - 1"]) + 'f(3, 1)\nf("x", "tag")\nexit\n'),
      plan(["2"]),
    );
  }
  add(
    "before",
    "end",
    [
      { path: "main.tease", source: 'call "e.tease"\nsay "back"\nexit\n' },
      {
        path: "e.tease",
        source:
          fn("p, q", ["if q is string {", "  end", "}", "say p - 1"]) +
          'f(3, 1)\nf("x", "tag")\nend\n',
      },
    ],
    plan(["2", "back"]),
  );
  add(
    "before",
    "goto",
    [
      {
        path: "main.tease",
        source:
          fn("p, q", ["if q is string {", '  goto "b.tease"', "}", "say p - 1"]) +
          'f(3, 1)\nf("x", "tag")\nexit\n',
      },
      { path: "b.tease", source: 'say "b"\nexit\n' },
    ],
    plan(["2", "b"]),
  );
  // every invocation that returns or ends executes the use: the text call is a compile error
  for (const [name, lines] of [
    ["unconditional", ["say p - 1"]],
    ["after an if that does not leave", ["if q is integer {", '  say "i"', "}", "say p - 1"]],
    [
      "after a loop left by break",
      ["repeat 2 {", "  if q is string {", "    break", "  }", "}", "say p - 1"],
    ],
    [
      "after a switch",
      ["switch q {", '  case is integer { say "i" }', '  default { say "o" }', "}", "say p - 1"],
    ],
    ["after a call that returns", ["g()", "say p - 1"]],
  ] as const) {
    const before = name === "after a call that returns" ? 'function g {\n  say "g"\n}\n' : "";
    add(
      "answered",
      name,
      main(before + fn("p, q", lines) + 'f(3, 1)\nf("x", "tag")\nexit\n'),
      ERRORS,
    );
  }
  add(
    "answered",
    "after a file call",
    [
      {
        path: "main.tease",
        source: fn("p", ['call "c.tease"', "say p - 1"]) + 'f(3)\nf("x")\nexit\n',
      },
      { path: "c.tease", source: 'say "c"\nend\n' },
    ],
    ERRORS,
  );
  const id = "function id(x) {\n  return x\n}\n";
  add(
    "notes",
    "identity actual",
    main(id + fn("p", ["say p - 1"]) + 'f(id("s"))\nf(2)\nexit\n'),
    ERRORS,
  );
  for (const [name, tail] of [
    ["identity widening", "f(id(2))\nsay id(2.5)\nexit\n"],
    ["identity widening after exit", "f(id(2))\nexit\nsay id(2.5)\n"],
  ] as const)
    add("notes", name, main(id + fn("p", ["repeat p {", '  say "round"', "}"]) + tail), ERRORS);
  add(
    "notes",
    "written optional actual",
    main(
      "let v: integer? = hostValue\n" +
        fn("p", ["repeat p {", '  say "round"', "}"]) +
        "f(v)\nexit\n",
    ),
    ERRORS,
  );
  // (a test of the formal itself narrows a use every invocation executes, after a loop it ends)
  add(
    "notes",
    "tested formal after its loop",
    main(
      fn("p", ["while p is integer {", '  say "w"', "}", "if p {", '  say "y"', "}"]) +
        "f(true)\nexit\nf(3)\n",
    ),
    plan(["y"]),
  );
  for (const [name, source] of ROUND_1) add("round-1", name, main(source), plan(["2", "x!"]));
  // (a parameter whose only use takes any value: its arguments, outside data among them, owe no check)
  add(
    "notes",
    "a use that takes any value",
    main(fn("v", ["say v"]) + "f(1)\nf(hostValue)\nexit\n"),
    plan(["1", "0"]),
  );
  // the calls a grouped warning names: each by its own line, its file where not the warning's, a line once
  const warned = (
    lines: readonly (number | string)[],
    read = 28,
    file?: string,
  ): Extract<V30, { outcome: "plan" }> => ({
    outcome: "plan",
    warning: "required",
    reads: [[read, read + 1]],
    unknownLines: lines,
    ...(file === undefined ? {} : { file }),
  });
  const subject = "function subject(p) {\n  say p - 1\n}\n";
  add(
    "calls",
    "a call over three lines",
    main(`${subject}subject(3)\nsubject(\n  p: (\n    hostValue\n  )\n)\nexit\n`),
    warned([5]),
  );
  add(
    "calls",
    "two calls on one line",
    main(
      "function first(p): integer {\n  let n: integer = p\n  return n\n}\n" +
        "say first(hostValue) + first(hostValue)\nexit\n",
    ),
    warned([5], 48),
  );
  add(
    "calls",
    "a call in another file",
    [
      { path: "main.tease", source: "subject(3)\nsubject(hostValue)\nexit\n" },
      { path: "b.tease", source: `global ${subject}` },
    ],
    warned(["line 2 of main.tease"], 35, "b.tease"),
  );
  const two =
    fn("a, b", ["say a - 1", "say b - 1", "say a + 1"]) +
    "f(b: 2, a: hostValue)\nf(b: hostValue, a: 2)\nexit\n";
  const at = (source: string, use: string): readonly [number, number] => {
    const start = source.indexOf(use) + "say ".length;
    return [start, start + 1];
  };
  add("calls", "two parameters, each use naming its own calls", main(two), {
    ...warned([6], at(two, "say a - 1")[0]),
    others: [
      { read: at(two, "say b - 1"), unknownLines: [7] },
      { read: at(two, "say a + 1"), unknownLines: [6] },
    ],
    runs: [{ said: ["-1", "1", "1", "1", "-1", "3"], failed: false, code: null }],
  });
  // (a value from the parameter's reads stored into another parameter: a use may then hold a value no call passed, so
  // the route refuses its first use by the transfer sentence (`B`), where V30 plans with the use's warning; #2768's)
  const stored = fn("a, c", ["say a - 1", "let v = a - 1", "c = v"]) + "f(hostValue, 1)\nexit\n";
  add(
    "parameter store",
    "a value of the reads stored into another parameter",
    main(stored),
    {
      ...warned([6], at(stored, "say a - 1")[0]),
      runs: [{ said: ["-1"], failed: false, code: null }],
    },
    at(stored, "say a - 1"),
  );
  // a joint pair whose row decides by value: whether two calendar durations order depends on their values; not taken
  add(
    "by value",
    "calendar durations under <",
    main(
      "let low = 1 calendar month\nlet high = 2 calendar months\n" +
        fn("a, b", ["say a < b"]) +
        "f(low, high)\nf(b: low, a: high)\nexit\n",
    ),
    plan(["true", "false"]),
  );
  return rows;
}

/** Every row of the direct family, in the order of its axes. */
export function directRows(): Row[] {
  const rows: Row[] = [];
  for (const owner of Object.keys(OWNERS))
    for (const shape of SHAPES)
      for (const binding of BINDINGS)
        for (const defaulted of DEFAULTS)
          for (const first of ACTUALS)
            for (const second of ACTUALS)
              for (const live of LIVENESS) {
                const row = directRow({
                  owner,
                  shape,
                  binding,
                  default: defaulted,
                  first,
                  second,
                  live,
                });
                if (row !== null) rows.push(row);
              }
  return rows;
}
