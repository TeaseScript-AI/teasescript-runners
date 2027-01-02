/**
 * #4440's generated product: sources over a proof's producers and the rows they admit, each with its V30 answer and its
 * runs stated by its own model before any compile. The model covers the numeric forms only. A dead edge admitted as a
 * live way only adds its kinds to a join's union (`NarrowingProofs.#prove`): it can weaken a proof, never strengthen one.
 */
import type { CompilationResult } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

type Form = "integer" | "number";
type Scope = "E" | "C" | "O";
/** What the compiler knows of the read's value: a whole number, a number, a stored fraction, or nothing. */
type Known = "int" | "num" | "frac" | "unknown";
type Producer =
  | "if"
  | "if by pick"
  | "switch"
  | "switch by pick"
  | "if without else"
  | "switch of three"
  | "switch without default"
  | "nested if";

type Stmt =
  | { readonly kind: "test"; readonly scope: Scope; readonly form: Form }
  | { readonly kind: "store"; readonly value: 2 | 2.5; readonly sibling: boolean }
  | {
      readonly kind: "join";
      readonly producer: Producer;
      readonly ways: readonly (readonly Stmt[])[];
    }
  | {
      readonly kind: "while";
      readonly scope: Scope;
      readonly form: Form;
      readonly body: readonly Stmt[];
      readonly condition: "plain" | "not" | "or";
    }
  | { readonly kind: "leave" | "break" | "read" | "copy" };

interface Location {
  readonly setup?: string;
  /** The read's place, and where a store writes it where that differs (a selection's element). */
  readonly p: string;
  readonly store?: string;
  readonly param?: string;
  /** The read's place, and each collection around it with its type, `FORM` what the read's place holds. */
  readonly scopes: {
    readonly E: string;
    readonly C?: readonly [string, string];
    readonly O?: readonly [string, string];
  };
  readonly sibling?: string;
  /** The read's value at the start where it is no host value, and what the compiler knows of it. */
  readonly value?: number;
  readonly known?: Known;
}

/** One run's input and what it says, or that it stops at the read. */
export interface StatedRun {
  readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
  readonly said: readonly string[];
  readonly fails: boolean;
}

export type V30Answer = "plays" | "checked" | "error";

/** A generated source, its V30 answer (`base`: a row a ruling holds at the base's answer, `held`) and its runs. */
export interface ProductCase {
  readonly name: string;
  readonly family: string;
  readonly source: string;
  readonly expected: {
    readonly kind: V30Answer | "base";
    readonly v30: V30Answer;
    readonly held: string | null;
    /** Whether any run reaches the read: where none does, the case shows the compile's answer alone. */
    readonly reaches: boolean;
    readonly runs: readonly StatedRun[];
  };
}

const LOCATIONS: Readonly<Record<string, Location>> = {
  binding: { setup: "let n = hostValue\n", p: "n", scopes: { E: "n" } },
  parameter: { p: "n", param: "n: number", scopes: { E: "n" } },
  property: { setup: "let box = { n: hostValue }\n", p: "box.n", scopes: { E: "box.n" } },
  element: {
    setup: "let xs = [hostValue, 3]\n",
    p: "xs[0]",
    scopes: { E: "xs[0]", C: ["xs", "list[FORM]"] },
    sibling: "xs[1]",
  },
  "variable index": {
    setup: "let xs = [hostValue, 3]\nlet i: integer = 0\n",
    p: "xs[i]",
    scopes: { E: "xs[i]", C: ["xs", "list[FORM]"] },
  },
  "dict key": {
    setup: "let d = dict{ a: hostValue, b: 3 }\n",
    p: 'd["a"]',
    scopes: { E: 'd["a"]', C: ["d", "dict[string, FORM]"] },
    sibling: 'd["b"]',
  },
  "variable key": {
    setup: 'let d = dict{ a: hostValue, b: 3 }\nlet k: string = "a"\n',
    p: "d[k]",
    scopes: { E: "d[k]", C: ["d", "dict[string, FORM]"] },
  },
  nested: {
    setup: "let xs = [[hostValue, 3], [4]]\n",
    p: "xs[0][0]",
    scopes: { E: "xs[0][0]", C: ["xs[0]", "list[FORM]"], O: ["xs", "list[list[FORM]]"] },
  },
  selection: {
    setup: "let xs = [hostValue, 3]\n",
    p: "xs.first",
    store: "xs[0]",
    scopes: { E: "xs.first", C: ["xs", "list[FORM]"] },
    sibling: "xs[1]",
  },
};
/** A literal list whose elements the compiler knows are numbers, the read's element whole. */
const LITERAL: Location = {
  setup: "let xs = [2, 2.5]\n",
  p: "xs[0]",
  value: 2,
  known: "num",
  scopes: { E: "xs[0]", C: ["xs", "list[FORM]"] },
};

const isWhole = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v);
const passes = (v: unknown, form: Form): boolean =>
  form === "integer" ? isWhole(v) : typeof v === "number";

/** What the compiler knows past a passed test: the test's form narrows whatever was known before. */
function meet(known: Known, form: Form): Known {
  if (form === "integer" || known === "int") return "int";
  return known === "unknown" ? "num" : known;
}
/** Whether a value the compiler knows as `known` can pass a test of `form` when the script runs. */
const canPass = (known: Known, form: Form): boolean => !(known === "frac" && form === "integer");

// ---- Writing a statement list as source.
function write(stmts: readonly Stmt[], at: Location, leave: string): string {
  let out = "";
  for (const s of stmts) {
    if (s.kind === "test") out += `if ${spell(at, s.scope, s.form)} { ${leave} }\n`;
    else if (s.kind === "store")
      out += `${s.sibling ? at.sibling : (at.store ?? at.p)} = ${s.value}\n`;
    else if (s.kind === "leave") out += `${leave}\n`;
    else if (s.kind === "join") out += writeJoin(s, at, leave);
    else if (s.kind === "while") {
      const test = spell(at, s.scope, s.form);
      const condition =
        s.condition === "or"
          ? `${test} or pick`
          : s.condition === "not"
            ? `not (${spell(at, s.scope, s.form, true)})`
            : test;
      out += `while ${condition} {\n${write(s.body, at, leave)}}\n`;
    } else if (s.kind === "break") out += "if flag { break }\n";
    else if (s.kind === "read") out += `let answer: integer = ${at.p}\nsay answer\n`;
  }
  return out;
}
/** A leaving test's condition: its scope `is not` the form (`positive`: `is`). */
function spell(at: Location, scope: Scope, form: Form, positive = false): string {
  const word = positive ? "is" : "is not";
  if (scope === "E") return `${at.scopes.E} ${word} ${form}`;
  const [place, type] = at.scopes[scope]!;
  return `${place} ${word} ${type.replace("FORM", form)}`;
}
function writeJoin(s: Extract<Stmt, { kind: "join" }>, at: Location, leave: string): string {
  const [a, b, c] = s.ways.map((w) => write(w, at, leave));
  switch (s.producer) {
    case "if":
      return `if flag {\n${a}} else {\n${b}}\n`;
    case "if by pick":
      return `if pick {\n${a}} else {\n${b}}\n`;
    case "if without else":
      return `if flag {\n${a}}\n`;
    case "switch":
      return `switch flag {\ncase true {\n${a}}\ndefault {\n${b}}\n}\n`;
    case "switch by pick":
      return `switch pick {\ncase true {\n${a}}\ndefault {\n${b}}\n}\n`;
    case "switch of three":
      return `switch way {\ncase 0 {\n${a}}\ncase 1 {\n${b}}\ndefault {\n${c}}\n}\n`;
    case "switch without default":
      return `switch way {\ncase 0 {\n${a}}\ncase 1 {\n${b}}\n}\n`;
    case "nested if":
      return `if flag {\nif pick {\n${a}} else {\n${b}}\n} else {\n${c}}\n`;
  }
}
/** The ways a join's statement gives (an implicit way past the cases, or past an `if`). */
const waysOf = (s: Extract<Stmt, { kind: "join" }>): readonly (readonly Stmt[])[] =>
  s.producer === "if without else" || s.producer === "switch without default"
    ? [...s.ways, []]
    : s.ways;

// ---- V30: every way into the read, with what the compiler knows there; joined, the answer. Apart from what the
// compiler knows, whether a run can take the way: a way past a test no value there passes (a stored fraction past
// `is integer`) is one the compiler still answers for, which no run takes.
interface State {
  readonly known: Known;
  readonly done: boolean;
  readonly reachable: boolean;
}
interface Paths {
  readonly states: State[];
  readonly reads: State[];
  readonly breaks: State[];
}
function paths(stmts: readonly Stmt[], starts: readonly State[]): Paths {
  let states = [...starts];
  const reads: State[] = [];
  const breaks: State[] = [];
  for (const s of stmts) {
    const next: State[] = [];
    for (const state of states) {
      if (state.done) {
        next.push(state);
        continue;
      }
      if (s.kind === "test")
        next.push({
          known: meet(state.known, s.form),
          done: false,
          reachable: state.reachable && canPass(state.known, s.form),
        });
      else if (s.kind === "break") {
        breaks.push(state);
        next.push(state);
      } else if (s.kind === "store")
        next.push({ ...state, known: s.sibling ? state.known : s.value === 2 ? "int" : "frac" });
      else if (s.kind === "leave") next.push({ ...state, done: true });
      else if (s.kind === "read") {
        reads.push(state);
        next.push(state);
      } else if (s.kind === "join")
        for (const way of waysOf(s)) {
          const inner = paths(way, [state]);
          reads.push(...inner.reads);
          breaks.push(...inner.breaks);
          next.push(...inner.states);
        }
      else if (s.kind === "while") next.push(...exits(s, state, reads));
      else next.push(state);
    }
    states = next;
  }
  return { states, reads, breaks };
}
const keyOf = (state: State): string => `${state.known} ${state.reachable}`;
/**
 * The ways out of a `while` from a head: the body from each head, round after round to a fixed point, a run taking it
 * only where the condition can hold there; the way out past the false condition from each head, with the test's
 * falsity (each operand of an `or` false, `not`'s operand true), a run taking it only where the condition can fail
 * there; a `break` leaves with what holds where it stands.
 */
function exits(s: Extract<Stmt, { kind: "while" }>, entry: State, reads: State[]): State[] {
  const canHold = (k: Known): boolean =>
    s.condition === "or" || !(k === "int" || (k === "frac" && s.form === "number"));
  const heads = new Map<string, State>([[keyOf(entry), entry]]);
  const left = new Map<string, State>();
  for (let grown = true; grown;) {
    grown = false;
    for (const head of heads.values()) {
      const body = paths(s.body, [{ ...head, reachable: head.reachable && canHold(head.known) }]);
      reads.push(...body.reads);
      for (const b of body.breaks) left.set(keyOf(b), b);
      for (const end of body.states)
        if (!end.done && !heads.has(keyOf(end))) {
          heads.set(keyOf(end), end);
          grown = true;
        }
    }
  }
  const out: State[] = [];
  for (const head of heads.values())
    out.push({
      known: meet(head.known, s.form),
      done: false,
      reachable: head.reachable && canPass(head.known, s.form),
    });
  for (const b of left.values()) out.push(b);
  return out;
}
/**
 * The V30 answer at the read, at each round of a loop around the statements, from what the compiler knows on every way
 * into it: every way whole, plays; any way unknown, a check; else (every way a number, one not whole) an error. With
 * it, whether any run reaches the read.
 */
function v30(
  stmts: readonly Stmt[],
  at: Location,
  wrapLoop: boolean,
): { readonly answer: V30Answer; readonly reaches: boolean } {
  const start: Known = at.param !== undefined ? "num" : (at.known ?? "unknown");
  const first = paths(stmts, [{ known: start, done: false, reachable: true }]);
  const reads = [...first.reads];
  if (wrapLoop)
    reads.push(
      ...paths(
        stmts,
        first.states.filter((s) => !s.done),
      ).reads,
    );
  const reaches = reads.some((r) => r.reachable);
  if (reads.length > 0 && reads.every((r) => r.known === "int"))
    return { answer: "plays", reaches };
  if (reads.some((r) => r.known === "unknown")) return { answer: "checked", reaches };
  return { answer: "error", reaches };
}

// ---- Runs: each input evaluated through the statements, what the read says, or that it stops there.
interface Env {
  readonly flag: boolean;
  readonly pick: boolean;
  readonly way: number;
}
interface RunState {
  v: unknown;
  sibling: unknown;
  left: boolean;
  said: string[];
  failed: boolean;
}
/** A test's or a condition's value: its place's, and for a collection's scope its sibling's too. */
const scopePasses = (state: RunState, scope: Scope, form: Form): boolean =>
  passes(state.v, form) && (scope === "E" || passes(state.sibling, form));
function evaluate(stmts: readonly Stmt[], env: Env, state: RunState): void {
  for (const s of stmts) {
    if (state.left) return;
    if (s.kind === "test") {
      if (!scopePasses(state, s.scope, s.form)) state.left = true;
    } else if (s.kind === "store") {
      if (s.sibling) state.sibling = s.value;
      else state.v = s.value;
    } else if (s.kind === "leave") state.left = true;
    else if (s.kind === "read") {
      if (isWhole(state.v)) state.said.push(String(state.v));
      else {
        state.failed = true;
        state.left = true;
      }
    } else if (s.kind === "join") {
      const ways = waysOf(s);
      const index =
        s.producer === "nested if"
          ? env.flag
            ? env.pick
              ? 0
              : 1
            : 2
          : s.producer === "if by pick" || s.producer === "switch by pick"
            ? env.pick
              ? 0
              : 1
            : s.producer === "switch of three" || s.producer === "switch without default"
              ? env.way
              : env.flag
                ? 0
                : 1;
      evaluate(ways[index] ?? [], env, state);
    } else if (s.kind === "while")
      for (let round = 0; ; round += 1) {
        const holds = !scopePasses(state, s.scope, s.form) || (s.condition === "or" && env.pick);
        if (!holds) break;
        if (round >= 9) throw new Error("A generated loop does not end.");
        let broke = false;
        for (const b of s.body) {
          if (state.left) break;
          if (b.kind === "break") {
            if (env.flag) {
              broke = true;
              break;
            }
          } else evaluate([b], env, state);
        }
        if (broke || state.left) break;
      }
  }
}

const HOSTS: readonly SerializableRuntimeValue[] = [2, 2.5, "text", null];
/** The says of a source per input: host value × flag × pick; a parameter runs 2 then 2.5. */
function runsOf(stmts: readonly Stmt[], at: Location, wrapLoop: boolean): StatedRun[] {
  const runs: StatedRun[] = [];
  for (const hostValue of HOSTS)
    for (const flag of [true, false])
      for (const pick of [true, false]) {
        const env = { flag, pick, way: flag ? 0 : pick ? 1 : 2 };
        const starts =
          at.param !== undefined ? [2, 2.5] : at.value !== undefined ? [at.value] : [hostValue];
        const said: string[] = [];
        let fails = false;
        for (const v of starts) {
          // (a sibling's value: 3 in each setup that has one)
          const state: RunState = { v, sibling: 3, left: false, said: [], failed: false };
          for (let round = 0; round < (wrapLoop ? 2 : 1) && !state.left; round += 1)
            evaluate(stmts, env, state);
          said.push(...state.said);
          if (state.failed) {
            fails = true;
            break;
          }
        }
        runs.push({ globals: { raw: flag, rawPick: pick, hostValue }, said, fails });
      }
  return runs;
}

/** The whole source: the header, the location's setup, the statements, the loop around them, a function's call. */
function sourceOf(stmts: readonly Stmt[], at: Location, wrapLoop: boolean): string {
  const header =
    "let flag: boolean = raw\nlet pick: boolean = rawPick\nlet way: integer = 2\nif flag { way = 0 } else { if pick { way = 1 } }\n";
  const leave = at.param !== undefined ? "return" : "exit";
  let body = write(stmts, at, leave);
  if (wrapLoop) body = `let tick: integer = 0\nwhile tick < 2 {\n${body}tick = tick + 1\n}\n`;
  if (at.param !== undefined)
    return `${header}function run(${at.param}) {\n${body}}\nrun(2)\nrun(2.5)\nexit\n`;
  return `${header}${at.setup ?? ""}${body}exit\n`;
}

// ---- The product's families.
const T = (scope: Scope, form: Form): Stmt => ({ kind: "test", scope, form });
const J = (producer: Producer, ...ways: (readonly Stmt[])[]): Stmt => ({
  kind: "join",
  producer,
  ways,
});
const READ: Stmt = { kind: "read" };
const LEAVE: Stmt = { kind: "leave" };
const BREAK: Stmt = { kind: "break" };
const W = (
  scope: Scope,
  form: Form,
  body: readonly Stmt[],
  condition: "plain" | "not" | "or" = "plain",
): Stmt => ({ kind: "while", scope, form, body, condition });
const store = (value: 2 | 2.5, sibling = false): Stmt => ({ kind: "store", value, sibling });
type Named = readonly [string, readonly Stmt[]];
const scopesOf = (at: Location): Scope[] =>
  (["E", "C", "O"] as const).filter((scope) => at.scopes[scope] !== undefined);

/** A way's proofs: none, one, two at one scope or at two (the collection's and the element's, both orders), leaving. */
function wayChoices(at: Location): Named[] {
  const scopes = scopesOf(at);
  const out: Named[] = [
    ["untested", []],
    ["leaves", [LEAVE]],
  ];
  for (const s of scopes)
    for (const f of ["integer", "number"] as const) out.push([`${s} ${f}`, [T(s, f)]]);
  out.push(["E number then E integer", [T("E", "number"), T("E", "integer")]]);
  out.push(["E integer then E number", [T("E", "integer"), T("E", "number")]]);
  for (const s of scopes.filter((x) => x !== "E"))
    for (const [f1, f2] of [
      ["integer", "number"],
      ["number", "integer"],
    ] as const) {
      out.push([`E ${f1} then ${s} ${f2}`, [T("E", f1), T(s, f2)]]);
      out.push([`${s} ${f2} then E ${f1}`, [T(s, f2), T("E", f1)]]);
    }
  return out;
}

const C_COPY_PROOFS: readonly Named[] = [
  ["a conjunction", [T("E", "integer"), T("C", "number")]],
  [
    "a join of the collection's and the element's",
    [J("if", [T("C", "integer")], [T("E", "integer")])],
  ],
];

/** A copy into an untyped local, then the copy as a repeat count: each way a proof arises, and two that prove none. */
function copyProofs(hasC: boolean): Named[] {
  return [
    ["a direct test", [T("E", "integer")]],
    ["a join", [J("if", [T("E", "integer")], [T("E", "integer")])]],
    ["a loop's false exit", [W("E", "integer", [LEAVE])]],
    ["a join, one way untested", [J("if", [T("E", "integer")], [])]],
    ["a join of weaker tests", [J("if", [T("E", "number")], [T("E", "number")])]],
    ...(hasC ? C_COPY_PROOFS : []),
  ];
}

const AFTER: readonly Named[] = [
  ["nothing after", []],
  ["E number after", [T("E", "number")]],
];
const NO_THIRD: readonly Named[] = [["-", []]];
const C_INTEGER: Named = ["C integer", [T("C", "integer")]];
const C_FIRSTS: readonly Named[] = [
  ["direct C integer", [T("C", "integer")]],
  ["join C and E integer", [J("if", [T("C", "integer")], [T("E", "integer")])]],
  ["loop exit C integer", [W("C", "integer", [LEAVE])]],
];
const C_SECONDS: readonly Named[] = [
  ["direct C number", [T("C", "number")]],
  ["join C number", [J("switch by pick", [T("C", "number")], [T("C", "number")])]],
];
const BEFORE: readonly Named[] = [
  ["E integer before", [T("E", "integer")]],
  ["nothing before", []],
];
const BODIES: readonly Named[] = [
  ["leaves", [LEAVE]],
  ["a whole store", [store(2)]],
  ["a whole store, then a break on flag", [store(2), BREAK]],
  ["a break on flag, then a whole store", [BREAK, store(2)]],
];

/** Every case of the product, in a fixed order. */
export function productCases(): ProductCase[] {
  const cases: ProductCase[] = [];
  const add = (
    family: string,
    axes: Readonly<Record<string, string>>,
    stmts: readonly Stmt[],
    at: Location,
    wrapLoop = false,
    held: string | null = null,
  ): void => {
    const { answer, reaches } = v30(stmts, at, wrapLoop);
    const runs = runsOf(stmts, at, wrapLoop);
    // (a valid source never stops at the read; a run of an invalid one may)
    if (answer === "plays" && runs.some((r) => r.fails))
      throw new Error(`${family} ${JSON.stringify(axes)}: a valid source stops`);
    let source = sourceOf(stmts, at, wrapLoop);
    let stated = runs;
    // (a copy then a count: `let copy = <place>` and `repeat copy { say "hit" }`, a hit per unit; a copy: the copy read)
    if (family === "copy then count") {
      source = source.replace(
        /let answer: integer = (.+)\nsay answer\n/u,
        'let copy = $1\nrepeat copy {\nsay "hit"\n}\n',
      );
      stated = runs.map((run) => ({
        ...run,
        said: run.said.flatMap((text) => Array<string>(Number(text)).fill("hit")),
      }));
    } else if (family === "copies")
      source = source.replace(
        /let answer: integer = (.+)\nsay answer\n/u,
        "let copy = $1\nlet answer: integer = copy\nsay answer\n",
      );
    cases.push({
      name: `${family} | ${Object.values(axes).join(" | ")}`,
      family,
      source,
      expected: { kind: held === null ? answer : "base", v30: answer, held, reaches, runs: stated },
    });
  };

  for (const [location, at] of Object.entries(LOCATIONS)) {
    const ways = wayChoices(at);
    const hasC = at.scopes.C !== undefined;
    // one join, every ordered pair of ways, both producers
    for (const producer of ["if", "switch"] as const)
      for (const [n1, w1] of ways)
        for (const [n2, w2] of ways)
          add(
            "overlap at a join",
            { location, producer, first: n1, second: n2 },
            [J(producer, w1, w2), READ],
            at,
          );
    // two producers in a row: a direct test, a join, a `while`'s false exit, each strong or weak; the second's join
    // chooses by its own selector
    const firsts: Named[] = [
      ["direct E integer", [T("E", "integer")]],
      ["direct E number", [T("E", "number")]],
      ["join E integer", [J("if", [T("E", "integer")], [T("E", "integer")])]],
      ["join E number", [J("if", [T("E", "number")], [T("E", "number")])]],
      ["loop exit E integer", [W("E", "integer", [store(2)])]],
      ...(hasC ? C_FIRSTS : []),
    ];
    const seconds: Named[] = [
      ["direct E number", [T("E", "number")]],
      ["direct E integer", [T("E", "integer")]],
      ["join E number", [J("switch by pick", [T("E", "number")], [T("E", "number")])]],
      ["loop exit E number, leaving", [W("E", "number", [LEAVE])]],
      [
        "loop exit E number, a breaking store then leaving",
        [W("E", "number", [store(2.5), LEAVE])],
      ],
      ["loop exit E integer, a whole store", [W("E", "integer", [store(2)])]],
      ["nothing", []],
      ...(hasC ? C_SECONDS : []),
    ];
    for (const [n1, s1] of firsts)
      for (const [n2, s2] of seconds)
        for (const wrapLoop of [false, true])
          add(
            "two producers in a row",
            { location, first: n1, second: n2, loop: wrapLoop ? "in a loop" : "straight" },
            [...s1, ...s2, READ],
            at,
            wrapLoop,
          );
    // nested joins, the inner on the first way by its own selector, something after it there
    const small: Named[] = [
      ["E integer", [T("E", "integer")]],
      ["E number", [T("E", "number")]],
      ["untested", []],
      ...(hasC ? [C_INTEGER] : []),
    ];
    for (const [a, wa] of small)
      for (const [b, wb] of small)
        for (const [c, wc] of small)
          for (const [post, ps] of AFTER)
            add(
              "nested joins",
              { location, inner: `${a} / ${b}`, outer: c, post },
              [J("if", [J("if by pick", wa, wb), ...ps], wc), READ],
              at,
            );
    // what holds between: stores before, on a way and after, preserving and breaking, a sibling's, in a loop or not
    const proofs: (readonly [string, readonly Stmt[], readonly Stmt[]])[] = [
      ["E integer on both", [T("E", "integer")], [T("E", "integer")]],
      ...(hasC
        ? ([["C integer and E integer", [T("C", "integer")], [T("E", "integer")]]] as const)
        : []),
    ];
    for (const [p, w1, w2] of proofs)
      for (const wrapLoop of [false, true]) {
        const loop = wrapLoop ? "in a loop" : "straight";
        const at4 = (name: string, stmts: readonly Stmt[], held: string | null = null): void =>
          add("stores", { location, proofs: p, store: name, loop }, stmts, at, wrapLoop, held);
        at4("none", [J("if", w1, w2), READ]);
        at4("a breaking store after the join", [J("if", w1, w2), store(2.5), READ]);
        at4("a whole store after the join", [J("if", w1, w2), store(2), READ]);
        at4("a breaking store on the first way after its test", [
          J("if", [...w1, store(2.5)], w2),
          READ,
        ]);
        at4("a whole store on the first way after its test", [
          J("if", [...w1, store(2)], w2),
          READ,
        ]);
        at4("a breaking store before the join", [store(2.5), J("if", w1, w2), READ]);
        if (at.sibling !== undefined)
          at4(
            "a sibling's breaking store after the join",
            [J("if", w1, w2), store(2.5, true), READ],
            // (in a loop, a store into another fixed list index leaves the read's cell as it was, #4251)
            p.startsWith("C") && !(wrapLoop && location === "element")
              ? "a fixed sibling store after a collection proof (ruling 43773)"
              : null,
          );
      }
    // three ways, a way past every case, a way that leaves, an `if` without `else`
    const three: Named[] = [
      ["E integer", [T("E", "integer")]],
      ["untested", []],
      ["leaves", [LEAVE]],
      ...(hasC ? [C_INTEGER] : []),
    ];
    for (const producer of ["switch of three", "switch without default", "nested if"] as const)
      for (const [a, wa] of three)
        for (const [b, wb] of three)
          for (const [c, wc] of producer === "switch without default" ? NO_THIRD : three)
            add(
              "ways",
              { location, producer, ways: `${a} / ${b} / ${c}` },
              [J(producer, wa, wb, ...(producer === "switch without default" ? [] : [wc])), READ],
              at,
            );
    for (const [before, bs] of BEFORE)
      for (const [a, wa] of three)
        add(
          "ways",
          { location, producer: "if without else", ways: `${before} / ${a}` },
          [...bs, J("if without else", wa), READ],
          at,
        );
    // a `while`'s false exit alone: conditions, bodies, a live break
    for (const scope of scopesOf(at))
      for (const condition of ["plain", "not", "or"] as const)
        for (const [body, bs] of BODIES) {
          if (condition === "or" && body !== "leaves") continue;
          if (scope !== "E" && body !== "leaves") continue;
          const stmts = [W(scope, "integer", bs, condition), READ];
          // (a whole value on a live `break`'s way as well: V30's answer, the route's held, #4236)
          const held =
            bs.some((b) => b.kind === "break") && v30(stmts, at, false).answer === "plays"
              ? "a loop exit a live break also reaches (#4236)"
              : null;
          add("loop exit", { location, scope, condition, body }, stmts, at, false, held);
        }
    // a copy of the read, then the copy used as a whole number
    for (const [p, w1, w2] of proofs)
      add("copies", { location, proofs: p }, [J("if", w1, w2), { kind: "copy" }, READ], at);
    for (const [p, ps] of copyProofs(hasC))
      add("copy then count", { location, proof: p }, [...ps, READ], at);
  }
  // a copy then a count on a literal list whose elements the compiler knows are numbers (`[2, 2.5]`, the read's
  // element whole), where the copy's contract holds a `number`; no collection test proves its elements whole there
  for (const [p, ps] of copyProofs(true).filter(([p]) => !p.startsWith("a join of the collection")))
    add("copy then count", { location: "literal element", proof: p }, [...ps, READ], LITERAL);
  return cases;
}

// ---- The judge: a case compiled on the candidate route and played on its stated inputs.

/** A compile and its plan's checks and runs, or the route's refusal by name. */
export interface Compiled {
  readonly result: CompilationResult | null;
  readonly refusal: string | null;
}
/** What a run gives: its end, what it says, and its failure's code and offset. */
export interface Ran {
  readonly halted: boolean;
  readonly said: readonly string[];
  readonly failure: string | null;
}
/** The route's answer to a case, in a few words, and whether it meets the stated one or lets a value through. */
export interface Verdict {
  readonly summary: string;
  readonly meets: boolean;
  readonly through: boolean;
}

/**
 * A case's verdict, its run halting or failing at the read as stated, having said what is stated, or failing at the
 * host value's entry where the compile warns there (a check the model does not know): `plays` with no integer check at
 * the read (a count's: TSV011), `checked` with it, `error` TSV041 or TSV011 there and no plan. A value is let through
 * where a run halts on an input the model stops at the read.
 */
export function judge(
  c: ProductCase,
  compiled: Compiled,
  checksAt: (plan: InstructionPlan, line: number) => readonly string[],
  play: (plan: InstructionPlan, globals: StatedRun["globals"]) => Ran,
): Verdict {
  const source = c.source;
  const at = /let answer: integer = |repeat copy /u.exec(source)!;
  const line = source.slice(0, at.index).split("\n").length;
  if (compiled.result === null)
    return { summary: `refused ${compiled.refusal}`, meets: false, through: false };
  const result = compiled.result;
  const diagnostics = result.diagnostics.map(
    (d) => `${d.severity[0]}${d.code}@${(d.span?.start.line ?? -2) + 1}`,
  );
  const atRead = diagnostics.filter((d) => d.endsWith(`@${line}`));
  const stated = c.expected;
  if (result.plan === null) {
    const summary = `error ${atRead.join(" ") || diagnostics.filter((d) => d.startsWith("e")).join(" ")}`;
    return {
      summary,
      meets: stated.kind === "error" && atRead.some((d) => /^eTSV0(41|11)@/u.test(d)),
      through: false,
    };
  }
  const plan = result.plan;
  const count = at[0].startsWith("repeat");
  const integerCheck = count
    ? atRead.some((d) => d.startsWith("wTSV011@"))
    : checksAt(plan, line).includes("integer");
  const read = { start: at.index, end: source.indexOf("\n", at.index) };
  // (the host value's own entry: the setup's statement that reads it, where the compile warns of its check)
  const entry = source.indexOf("hostValue");
  const ingressLine = source.slice(0, Math.max(0, entry)).split("\n").length;
  const ingress =
    entry >= 0 && diagnostics.includes(`wTSV041@${ingressLine}`)
      ? { start: source.lastIndexOf("\n", entry) + 1, end: source.indexOf("\n", entry) }
      : { start: -1, end: -1 };
  const within = (failure: string, span: { start: number; end: number }): boolean => {
    const offset = Number(/@(\d+)/u.exec(failure)?.[1] ?? -1);
    return offset >= span.start && offset < span.end;
  };
  let meetsRuns = true;
  let through = false;
  for (const want of stated.runs) {
    const ran = play(plan, want.globals);
    const said = JSON.stringify(ran.said) === JSON.stringify(want.said);
    const atIngress = ran.failure !== null && within(ran.failure, ingress);
    const atUse = ran.failure !== null && within(ran.failure, read);
    const ok = want.fails
      ? atIngress || (atUse && said)
      : atIngress || (ran.failure === null && ran.halted && said);
    if (!ok) meetsRuns = false;
    if (want.fails && ran.failure === null) through = true;
  }
  const errs = diagnostics.some((d) => d.startsWith("e"));
  const meets =
    !errs &&
    meetsRuns &&
    (stated.kind === "plays" ? !integerCheck : stated.kind === "checked" ? integerCheck : false);
  // (a held row's runs are judged too: its summary says where they are not the stated ones)
  const runs = meetsRuns ? "" : ", runs not as stated";
  return { summary: `plan ${integerCheck ? "checked" : "unchecked"}${runs}`, meets, through };
}
