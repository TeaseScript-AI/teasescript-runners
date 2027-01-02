import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { ProjectDiagnostic } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { DICT_METHODS, dictMethod } from "../../../src/dict-operations.js";
import { LIST_METHODS, listMethod } from "../../../src/list-methods.js";
import {
  CandidateOutsideSlice,
  CORE_BACKEND,
  coreOutcome,
} from "../../../src/type-inference/core/backend.js";
import { heard, playGenerated } from "../../helpers/generated-play/generated-play.js";
import type { PlayPolicy } from "../../helpers/generated-play/play.js";
import { MODES, inMode, publishedRoute, routeGates } from "../../helpers/type-core-oracles.js";

// A list's clear(), shuffle() and reverse() on the candidate route (#4298), sort() the control: the representative cut
// of #4298's generated family, each row's V30 answer, runs and clause items (`CLAUSES`) stated before any compiler runs.
// Every row is judged in one mode; rows marked `modes` in all four; rows marked `played` as generated code, resumed at
// each stop. The full sweep, every row in every mode and played, is #4298's evidence run, which its pull request names.

type Method = "clear" | "shuffle" | "reverse" | "sort";
const METHODS: readonly Method[] = ["clear", "shuffle", "reverse", "sort"];
/** V30's answer: `proved-error` a compile error where the compiler proves it, else the runtime's error at the read (V30 §13). */
type Answer = "error" | "proved-error" | "runtime" | "warning" | "plan";
/** A run's end: a failure `CODE@line`, or what it said (`null`: a run to its end whose words are not stated). */
type Outcome = string | readonly string[] | null;

/**
 * The construction's clauses (#4298's plan, section 1, and addendum 1), each with its own publication item and the
 * count of rows carrying that item (0: none counted, C6's plays and V30's answers). A failure names the clause whose
 * item it misses, so a mutant's run names each clause whose item it changes on a row of the cut.
 */
const CLAUSES = {
  C1: ["the screen refuses no call that changes its receiver", 10 + 808],
  C2a: ["an unknown receiver is warned at the call", 87],
  C2b: ["a kind lacking the method keeps today's error with its fix, past the gates", 109],
  C2c: ["a statement's change of a value no variable holds is lost: TSV067 at the receiver", 4],
  C2d: ["the runtime checks the receiver at the call", 29],
  C3: [
    "an element of a certainly empty list: gated at a read whose value is used, planned as a say's whole value (#3748)",
    72,
  ],
  C4: ["a reorder drops a check on a path through the list: warned at the use", 9],
  C5: [
    "the hold at a clear after which the analysis would know its list's kind less, and nowhere else",
    206,
  ],
  C6: ["runs: each play as stated; the draws decide a shuffle's order", 0],
  V30: ["each row's answer as V30 states, or as its issue states", 0],
} as const;
type Clause = keyof typeof CLAUSES;
/** An exact source span: start and end offsets. */
type Span = readonly [number, number];
/** A publication item a clause owns, at its span. */
type Item =
  | {
      readonly clause: Clause;
      /** In the route's publication, or in the route's forced past its gates (`coreOutcome` "past"). */
      readonly in: "route" | "forced";
      readonly severity: "warning" | "error";
      readonly code: string;
      readonly begins?: string;
      readonly holds?: readonly string[];
      readonly at: Span;
    }
  | {
      readonly clause: Clause;
      readonly in: "gates";
      readonly what: string;
      readonly present: boolean;
      readonly at: Span;
    }
  /** The spans of every hold among the route's gates, the whole list: the clear's, or none. */
  | { readonly clause: "C5"; readonly in: "holds"; readonly at: readonly Span[] }
  /** The syntax screen's refusal ("this call expression") as the route's first: at `at`, or (`null`) anywhere. */
  | {
      readonly clause: "C1";
      readonly in: "screen";
      readonly present: boolean;
      readonly at: Span | null;
    }
  /** The play's one failure, its code at `at`. */
  | { readonly clause: "C2d"; readonly in: "play"; readonly code: string; readonly at: Span };

const SCREEN = "this call expression";
const READ = "this member or element read";
/** The hold's words (`outsideAnswers`). */
const HOLD = "a clear after which the analysis would know its list's kind less";
/** The route's first refusal: its words, its site, and the clause a failure to meet it is named by. */
interface Refusal {
  readonly what: string;
  readonly at: Span;
  readonly clause: Clause;
}
const spanOf = (source: string, text: string): Span => {
  const at = source.lastIndexOf(text);
  assert.ok(at >= 0, `${text} in ${source}`);
  return [at, at + text.length];
};

interface Row {
  readonly name: string;
  readonly source: string;
  readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
  /** V30's answer; none for a row that witnesses the screen alone. */
  readonly v30?: Answer;
  readonly items: readonly Item[];
  /** The route's first refusal, from the row's inputs, or none: the route's must be it exactly. */
  readonly first: Refusal | null;
  /** Per play policy (`first` answers an ask Yes, V30 §20's first button; `last` No), the outcomes V30 admits. */
  readonly runs?: Readonly<Partial<Record<"first" | "last", readonly Outcome[]>>>;
  /** Refused by the route (the clear's hold, #4304, among its gates: an item). */
  readonly held?: true;
  /** Compiled in all four modes, else in the first. */
  readonly modes?: true;
  /** Played; a row that plans states its runs either way. */
  readonly played?: true;
  /** The route's answer where it differs from V30's under an issue, the run then its own check's. */
  readonly differs?: { readonly route: Answer; readonly issue: string };
}

const LIST = [3, 1, 2];
type Around = ((body: readonly string[]) => string[]) | "function" | null;
const inside = (head: string, body: readonly string[], tail: readonly string[] = []): string[] => [
  head,
  ...[...body, ...tail].map((line) => `  ${line}`),
  "}",
];
// A receiver form: [lines before, the receiver as written, the list read after the call (null: none), what is around
// the call, V30's kind of the receiver, host globals].
const RECEIVERS: Record<
  string,
  readonly [string[], string, string | null, Around, string, Row["globals"]]
> = {
  literal: [["let xs = [3, 1, 2]"], "xs", "xs", null, "list", {}],
  "empty literal": [["let xs = []"], "xs", "xs", null, "empty list", {}],
  "written empty": [["let xs: list[integer] = []"], "xs", "xs", null, "empty list", {}],
  "nested element": [["let xss = [[3, 1, 2]]"], "xss[0]", "xss[0]", null, "list", {}],
  "object property": [["let o = {items: [3, 1, 2]}"], "o.items", "o.items", null, "list", {}],
  parenthesized: [["let xs = [3, 1, 2]"], "(xs)", "xs", null, "list", {}],
  parameter: [
    [],
    "xs",
    "xs",
    (b) => [...inside("function f(xs) {", b, ["return 0"]), "let r = f([3, 1, 2])"],
    "list",
    {},
  ],
  "written parameter": [
    [],
    "xs",
    "xs",
    (b) => [...inside("function f(xs: list[integer]) {", b, ["return 0"]), "let r = f([3, 1, 2])"],
    "list",
    {},
  ],
  "loop variable": [[], "x", "x", (b) => inside("for x in [[3, 1, 2]] {", b), "list", {}],
  "global in a function": [["global xs = [3, 1, 2]"], "xs", "xs", "function", "list", {}],
  "in a branch": [
    ["let xs = [3, 1, 2]"],
    "xs",
    "xs",
    (b) => [...inside('if askChoice "c?" {', [b[0]!]), ...b.slice(1)],
    "maybe list",
    {},
  ],
  "narrowed element": [
    ["let xs: list[integer?] = [1, null]"],
    "xs",
    "xs",
    (b) => inside("if xs[0] != null {", b),
    "narrowed list",
    {},
  ],
  "saved element": [
    ["let xs: list[integer?] = [1, null]", "let y = xs[0]"],
    "xs",
    "xs",
    (b) => inside("if y != null {", b, ["say y + 1"]),
    "saved list",
    {},
  ],
  "nullable written": [["let xs: list[integer]? = [3, 1, 2]"], "xs", "xs", null, "list", {}],
  "outside data": [
    ["let xs = hostValue"],
    "xs",
    "xs",
    null,
    "unknown",
    { hostValue: { kind: "list", items: LIST } },
  ],
  "tested outside set": [
    ["let xs = hostValue", "if xs is not set {", "  exit", "}"],
    "xs",
    "xs",
    null,
    "set",
    { hostValue: { kind: "set", items: LIST } },
  ],
  "tested outside dict": [
    ["let xs = hostValue", "if xs is not dict {", "  exit", "}"],
    "xs",
    "xs",
    null,
    "dict",
    { hostValue: { kind: "dict", entries: [{ key: "a", value: 1 }] } },
  ],
  "dict literal": [["let xs = dict{a: 1}"], "xs", "xs", null, "dict", {}],
  "no variable": [[], "[3, 1, 2]", null, null, "copy", {}],
  text: [['let xs = "abc"'], "xs", null, null, "string", {}],
  integer: [["let xs = 3"], "xs", null, null, "integer", {}],
  object: [["let xs = {a: 1}"], "xs", null, null, "object", {}],
  range: [["let xs = 1..3"], "xs", null, null, "range", {}],
  null: [["let xs = null"], "xs", null, null, "null", {}],
};
/** What follows the call, `R` the list read after it. */
const FOLLOWS: Record<string, string | null> = {
  nothing: null,
  length: "say R.length",
  first: "say R.first",
  last: "say R.last",
  random: "say R.random()",
  index: "say R[0]",
  join: "say R.join()",
  loop: "for v in R {\n  say v\n}",
  "element arithmetic": "say R.first + 1",
  "indexed arithmetic": "say R[0] + 1",
};
/** V30 §16 (sets have no sort, shuffle or reverse), V30 §8 (text's reverse), V30 §40 (a dict's clear). */
const HAS: Record<string, ReadonlySet<Method>> = {
  list: new Set(METHODS),
  "narrowed list": new Set(METHODS),
  "saved list": new Set(METHODS),
  "empty list": new Set(METHODS),
  "maybe list": new Set(METHODS),
  set: new Set(["clear"]),
  dict: new Set(["clear"]),
  string: new Set(["reverse"]),
};
/** The runtime's error at a read of an element a list lacks (TSR018 too few elements, TSR019 a random of none, TSR025 an index beyond the end). */
const FAILS: Record<string, string> = {
  first: "TSR018",
  last: "TSR018",
  "element arithmetic": "TSR018",
  random: "TSR019",
  index: "TSR025",
  "indexed arithmetic": "TSR025",
};

/** V30's answer, from its text; a clear keeps its receiver's kind (V30 §16, V30 §40), and a missing element fails at its read, before arithmetic on it. */
function v30(method: Method, kind: string, follow: string): Answer {
  if (kind === "copy") return "error"; // V30 §16 copies: a change of a value no variable holds
  if (kind === "unknown") return method === "clear" && follow in FAILS ? "proved-error" : "warning"; // V30 §13
  if (!HAS[kind]?.has(method)) return "error";
  // V30 §16: sort() of elements whose type shows null among them
  if (method === "sort" && (kind === "narrowed list" || kind === "saved list")) return "error";
  if (kind === "string" || follow === "nothing") return "plan";
  if (kind === "dict" && follow !== "length" && follow !== "loop") return "error"; // V30 §40
  if (kind === "set" && ["index", "join", "indexed arithmetic"].includes(follow)) return "error"; // no positions, no join
  if (["length", "join", "loop"].includes(follow)) return "plan";
  const empty =
    kind === "empty list" ||
    (method === "clear" && ["list", "set", "narrowed list", "saved list"].includes(kind));
  if (empty) return "proved-error";
  // V30 §13 narrowing: a change of the list drops the check on xs[0]; a use of what may be null without one is an error
  if ((kind === "narrowed list" || kind === "saved list") && follow.endsWith("arithmetic"))
    return "error";
  return method === "clear" && kind === "maybe list" ? "runtime" : "plan";
}

const show = (value: number | null): string | null => (value === null ? null : String(value));

/** The lists V30 admits after the call (V30 §16): `shuffle` any order, the session RNG's draw not being V30's to state. */
function orders(method: Method, items: readonly (number | null)[]): (number | null)[][] {
  if (method === "clear") return [[]];
  if (method === "reverse") return [[...items].reverse()];
  if (method === "sort") return [[...items].sort((a, b) => a! - b!)];
  const all: (number | null)[][] = [];
  const permute = (left: (number | null)[], made: (number | null)[]): void => {
    if (left.length === 0) all.push(made);
    left.forEach((v, i) => permute([...left.slice(0, i), ...left.slice(i + 1)], [...made, v]));
  };
  permute([...items], []);
  return all;
}

/** A follow's outcomes over one list; arithmetic on a null element fails at the route's check of the use (TSR027). */
function read(follow: string, items: readonly (number | null)[], line: number): Outcome[] {
  const nulls = items.includes(null);
  if (follow === "nothing") return [[]];
  if (follow === "length") return [[String(items.length)]];
  if (follow === "join") return [nulls ? null : [items.join(", ")]];
  if (follow === "loop") return [nulls ? null : items.map(String)];
  if (items.length === 0) return [`${FAILS[follow]}@${line}`];
  const said = (v: number | null): Outcome => (v === null ? null : [show(v)!]);
  if (follow === "random") return items.map(said);
  const v = follow === "last" ? items.at(-1)! : items[0]!;
  if (follow.endsWith("arithmetic")) return [v === null ? `TSR027@${line}` : [String(v + 1)]];
  return [said(v)];
}

const CONTENT: Record<string, readonly (number | null)[]> = {
  "empty literal": [],
  "written empty": [],
  "narrowed element": [1, null],
  "saved element": [1, null],
  "tested outside dict": [0],
  "dict literal": [0],
};

function runsOf(
  method: Method,
  receiver: string,
  follow: string,
  source: string,
  line: number,
  policy: string,
): Outcome[] {
  const items = CONTENT[receiver] ?? LIST;
  if (method === "sort" && items.includes(null)) {
    // the route's check of the elements when sort() runs (V30 §16; #4326)
    const call = source.split("\n").findIndex((l) => l.trim().endsWith(".sort()")) + 1;
    return [`TSV043@${call}`];
  }
  const after =
    receiver === "in a branch" && policy === "last" ? [[...items]] : orders(method, items);
  const asked = receiver === "in a branch" ? ["c?", "[input]"] : []; // the ask shows its question and takes an answer
  const out: Outcome[] = [];
  for (const each of after)
    for (let o of read(follow, each, line)) {
      if (Array.isArray(o)) o = [...asked, ...o, ...(receiver === "saved element" ? ["2"] : [])];
      // (a fault's outcome names what the play gave before it, where it gave anything: `c? | [input] | TSR025@5`)
      else if (typeof o === "string" && asked.length > 0) o = [...asked, o].join(" | ");
      if (!out.some((seen) => isDeepStrictEqual(seen, o))) out.push(o);
    }
  return out;
}

/** C3's receivers: those a `clear` or an empty literal names itself, a list's (addendum 1). */
const C3_FORMS: ReadonlySet<string> = new Set([
  "literal",
  "empty literal",
  "written empty",
  "object property",
  "parenthesized",
  "parameter",
  "written parameter",
  "loop variable",
  "narrowed element",
  "saved element",
  "nullable written",
  "outside data",
]);
const ELEMENT_READS: Readonly<Record<string, string>> = {
  first: "first",
  last: "last",
  random: "random()",
  "element arithmetic": "first",
};
/** The follows whose element read is a say's whole value, which the route plans with the runtime's check (#3748). */
const SAID: ReadonlySet<string> = new Set(["first", "last", "random"]);
/** C4's rows: a follow using an element that may be null after a reorder, and the use. */
const C4_ROWS: Readonly<Record<string, string>> = {
  "narrowed element / element arithmetic": "xs.first",
  "narrowed element / indexed arithmetic": "xs[0]",
  "saved element / indexed arithmetic": "xs[0]",
};

/** Each clause's item on a row of the family, from its inputs (addendum 1's table). */
function familyItems(
  method: Method,
  receiver: string,
  follow: string,
  kind: string,
  written: string,
  after: string | null,
  source: string,
): Item[] {
  const call = spanOf(source, `${written}.${method}()`);
  const items: Item[] = [{ clause: "C1", in: "screen", present: false, at: null }];
  if (kind === "unknown" && !(method === "clear" && follow in ELEMENT_READS && !SAID.has(follow)))
    items.push({
      clause: "C2a",
      in: "route",
      severity: "warning",
      code: "TSV043",
      begins: `'${written}' may not have method '${method}' here`,
      at: call,
    });
  if (kind !== "unknown" && kind !== "copy" && !HAS[kind]?.has(method))
    items.push({
      clause: "C2b",
      in: "forced",
      severity: "error",
      code: "TSV043",
      holds:
        kind === "null"
          ? [`is null here, so it has no method '${method}'`]
          : kind === "set"
            ? [`has no method '${method}'`, "Copy 'xs' into a list with the toList method first."]
            : [`has no method '${method}'`],
      at: call,
    });
  if (kind === "copy")
    items.push({
      clause: "C2c",
      in: "route",
      severity: "error",
      code: "TSV067",
      begins: "This changes a copy that no variable holds",
      at: spanOf(source, written),
    });
  const member = ELEMENT_READS[follow];
  if (
    member !== undefined &&
    C3_FORMS.has(receiver) &&
    (method === "clear" || receiver === "empty literal" || receiver === "written empty")
  )
    items.push({
      clause: "C3",
      in: "gates",
      what: READ,
      present: !SAID.has(follow),
      at: spanOf(source, `${after}.${member}`),
    });
  const use = C4_ROWS[`${receiver} / ${follow}`];
  if (use !== undefined && method !== "clear")
    items.push({
      clause: "C4",
      in: "route",
      severity: "warning",
      code: "TSV043",
      holds: [`'${use}' may be null here`],
      at: spanOf(source, use),
    });
  if (method === "clear")
    items.push({
      clause: "C5",
      in: "holds",
      at: receiver.startsWith("tested outside") ? [call] : [],
    });
  return items;
}

/**
 * A family row's first refusal, from its inputs: an element or member read of a list a `clear` or an empty literal
 * empties (`c3`), or of a tested receiver a `clear` holds, is gated at the read, but a say's whole value of a held
 * receiver (#3748); else such a clear is held at itself (#4304); nothing else is refused (a dict's read and integer
 * index pass their gates beside the checker's own diagnostic there, ruling 81957 on #5691).
 */
function familyFirst(
  method: Method,
  receiver: string,
  follow: string,
  after: string | null,
  source: string,
  call: Span,
  c3: boolean,
): Refusal | null {
  const member = ELEMENT_READS[follow];
  const held = method === "clear" && receiver.startsWith("tested outside");
  if (member !== undefined && (c3 || held) && !(held && SAID.has(follow)))
    return { what: READ, at: spanOf(source, `${after}.${member}`), clause: c3 ? "C3" : "V30" };
  if (held) return { what: HOLD, at: call, clause: "C5" };
  return null;
}

/** The receiver forms whose rows are played: each failure code, both answers of an ask, the draws, a null element. */
const PLAYED: ReadonlySet<string> = new Set([
  "literal",
  "empty literal",
  "outside data",
  "in a branch",
  "narrowed element",
  "saved element",
]);

function familyRows(): Row[] {
  const rows: Row[] = [];
  for (const method of METHODS)
    for (const [receiver, [before, written, after, around, kind, globals]] of Object.entries(
      RECEIVERS,
    ))
      for (const [follow, text] of Object.entries(FOLLOWS)) {
        if (after === null && follow !== "nothing") continue;
        const body = [
          `${written}.${method}()`,
          ...(text === null ? [] : text.replaceAll("R", after!).split("\n")),
        ];
        const lines =
          around === "function"
            ? [...before, ...inside("function g {", [body[0]!]), "g()", ...body.slice(1)]
            : [...before, ...(around === null ? body : around(body))];
        const source = [...lines, "exit", ""].join("\n");
        const first = text === null ? null : text.split("\n")[0]!.replaceAll("R", after!);
        const line = first === null ? 0 : lines.map((l) => l.trim()).lastIndexOf(first) + 1;
        const answer = v30(method, kind, follow);
        const narrowed = kind === "narrowed list" || kind === "saved list";
        const differs: Row["differs"] =
          method === "sort" && narrowed
            ? { route: "warning", issue: "#4326" }
            : narrowed && answer === "error"
              ? { route: "warning", issue: "#4324" }
              : undefined;
        const policies =
          receiver === "in a branch" ? (["first", "last"] as const) : (["first"] as const);
        const played = PLAYED.has(receiver);
        const items = familyItems(method, receiver, follow, kind, written, after, source);
        rows.push({
          name: `${method} / ${receiver} / ${follow}`,
          source,
          globals,
          v30: answer,
          ...(answer !== "error" || differs
            ? {
                runs: Object.fromEntries(
                  policies.map((p) => [p, runsOf(method, receiver, follow, source, line, p)]),
                ),
              }
            : {}),
          items,
          first: familyFirst(
            method,
            receiver,
            follow,
            after,
            source,
            spanOf(source, `${written}.${method}()`),
            items.some((item) => item.clause === "C3" && item.in === "gates" && item.present),
          ),
          ...(receiver.startsWith("tested outside") && method === "clear"
            ? { held: true as const }
            : {}),
          ...(differs ? { differs } : {}),
          ...(follow === "nothing" ? { modes: true as const } : {}),
          ...(played ? { played: true as const } : {}),
        });
      }
  const product = Object.values(RECEIVERS).reduce(
    (n, r) => n + (r[2] === null ? 1 : Object.keys(FOLLOWS).length),
    0,
  );
  assert.equal(rows.length, product * METHODS.length, "every combination the axes admit, once");
  return rows;
}

// An unknown receiver holding, when the script runs, a value of each kind: warned and checked (V30 §13, ADR 0021 rules
// 1.2 and 1.7); the run goes on where the kind has the method, else it stops at the call.
const HOSTS: Record<string, readonly [SerializableRuntimeValue, ReadonlySet<Method>]> = {
  list: [{ kind: "list", items: LIST }, new Set(METHODS)],
  "empty list": [{ kind: "list", items: [] }, new Set(METHODS)],
  set: [{ kind: "set", items: LIST }, HAS.set!],
  dict: [{ kind: "dict", entries: [{ key: "a", value: 1 }] }, HAS.dict!],
  text: ["abc", HAS.string!],
  integer: [3, new Set()],
  number: [2.5, new Set()],
  boolean: [true, new Set()],
  null: [null, new Set()],
  object: [{ kind: "object", properties: [{ name: "a", value: 1 }] }, new Set()],
};
const doneOrStop = (has: boolean): NonNullable<Row["runs"]> => ({
  first: [has ? ["done"] : "TSR016@2"],
});

function outsideRows(): Row[] {
  return METHODS.flatMap((method) => [
    ...Object.entries(HOSTS).map(([kind, [value, has]]): Row => {
      const source = `let xs = hostValue\nxs.${method}()\nsay "done"\nexit\n`;
      const call = spanOf(source, `xs.${method}()`);
      return {
        name: `${method} / outside value at run: ${kind}`,
        source,
        globals: { hostValue: value },
        v30: "warning",
        runs: doneOrStop(has.has(method)),
        items: [
          { clause: "C1", in: "screen", present: false, at: null },
          {
            clause: "C2a",
            in: "route",
            severity: "warning",
            code: "TSV043",
            begins: `'xs' may not have method '${method}' here`,
            at: call,
          },
          ...(has.has(method)
            ? []
            : [{ clause: "C2d", in: "play", code: "TSR016", at: call } as const]),
          ...(method === "clear" ? [{ clause: "C5", in: "holds", at: [] } as const] : []),
        ],
        first: null,
        played: true,
        ...(kind === "list" ? { modes: true as const } : {}),
      };
    }),
    // a property of a literal holding outside data: as above (#4323)
    ...(["list", "integer"] as const).map((kind): Row => {
      const source = `let o = {items: hostValue}\no.items.${method}()\nsay "done"\nexit\n`;
      const call = spanOf(source, `o.items.${method}()`);
      return {
        name: `${method} / property of a literal holding outside data: ${kind}`,
        source,
        globals: { hostValue: HOSTS[kind]![0] },
        v30: "warning",
        runs: doneOrStop(HOSTS[kind]![1].has(method)),
        items: [
          { clause: "C1", in: "screen", present: false, at: null },
          {
            clause: "C2a",
            in: "route",
            severity: "warning",
            code: "TSV043",
            begins: `'o.items' may not have method '${method}' here`,
            at: call,
          },
          ...(method === "clear" ? [{ clause: "C5", in: "holds", at: [] } as const] : []),
        ],
        first: null,
        modes: true,
        played: true,
      };
    }),
  ]);
}

// A test making a place's kind certain where its definition holds it possible: the kind stays through a clear
// (V30 §16, V30 §40), so the wrong use after it is today's compile error; the route holds the clear (#4304).
const CERTAIN: Record<string, readonly [string, string, readonly string[]]> = {
  "written nullable list": ["let xs: list[integer]? = [1]", "list", ["say xs + 1"]],
  "reassigned outside list": ["let xs = hostValue\nxs = [1]", "list", ["say xs + 1"]],
  "written nullable dict": [
    "let xs: dict[string, integer]? = dict{a: 1}",
    "dict",
    ["xs.reverse()", "xs.shuffle()", "say xs.join()"],
  ],
  "reassigned outside dict": [
    "let xs = hostValue\nxs = dict{a: 1}",
    "dict",
    ["xs.reverse()", "xs.shuffle()", "say xs.join()"],
  ],
};

function siblingRows(): Row[] {
  const rows: Row[] = [];
  for (const [form, [before, kind, uses]] of Object.entries(CERTAIN))
    for (const use of uses)
      for (const change of ["xs.clear()\n", ""]) {
        const clear = change
          ? spanOf(`${before}\nif xs is ${kind} {\n${change}`, "xs.clear()")
          : null;
        rows.push({
          name: `${change ? "clear" : "control"} / tested ${form} / ${use}`,
          source: `${before}\nif xs is ${kind} {\n${change}${use}\n}\nexit\n`,
          globals: before.includes("hostValue") ? { hostValue: { kind: "list", items: [9] } } : {},
          v30: "error",
          items: [
            { clause: "C1", in: "screen", present: false, at: null },
            ...(clear ? [{ clause: "C5", in: "holds", at: [clear] } as const] : []),
          ],
          first: clear ? { what: HOLD, at: clear, clause: "C5" } : null,
          modes: true,
          ...(change ? { held: true as const } : {}),
        });
      }
  return rows;
}

/**
 * C1's own rows: each method whose contract changes its receiver, called on a list or a dict literal with an argument
 * per positional parameter by its kind, but an add (its own rows: `type-core-candidate-adds.test.ts`; a removal's:
 * `type-core-candidate-removals.test.ts`); the screen refuses none.
 */
function contractRows(): Row[] {
  const ARGUMENT: Readonly<Record<string, string>> = { value: "1", list: "[1]", index: "0" };
  const contracts = [
    ...Object.keys(LIST_METHODS).map((name) => {
      const m = listMethod(name)!;
      return [
        "list",
        "[3, 1, 2]",
        name,
        m.changes,
        m.parameters.map((p) => ARGUMENT[p.kind]!),
      ] as const;
    }),
    ...Object.keys(DICT_METHODS).map((name) => {
      const m = dictMethod(name)!;
      return ["dict", "dict{a: 1}", name, m.changes, m.parameters.map(() => '"a"')] as const;
    }),
  ];
  return contracts.flatMap(([holder, literal, name, changes, args]): Row[] => {
    if (changes === undefined || changes === "adds") return [];
    const source = `let xs = ${literal}\nxs.${name}(${args.join(", ")})\nexit\n`;
    const call = spanOf(source, `xs.${name}(${args.join(", ")})`);
    return [
      {
        name: `C1 ${holder} ${name}`,
        source,
        globals: {},
        items: [{ clause: "C1", in: "screen", present: false, at: call }],
        first: null,
      },
    ];
  });
}

interface Compiled {
  /** `held` refused by the route, `error` no plan, `warning` a plan with a warning, else `plan`. */
  readonly answer: "held" | "error" | "warning" | "plan";
  readonly plan: InstructionPlan | null;
  readonly diagnostics: readonly ProjectDiagnostic[];
  /** The route's refusal: its words and site. */
  readonly refused: { readonly what: string; readonly at: Span } | null;
}

const filesOf = (row: Row) => [{ path: "main.tease", source: row.source }];
const siteOf = (
  span:
    | { readonly start: { readonly offset: number }; readonly end: { readonly offset: number } }
    | undefined,
): Span | null => (span === undefined ? null : [span.start.offset, span.end.offset]);

function routeIn(row: Row): Compiled {
  let result;
  try {
    result = compileProjectWithBackend(
      filesOf(row),
      { globals: Object.keys(row.globals) },
      CORE_BACKEND,
    );
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    const refused = { what: error.what, at: [error.site.start, error.site.end] as const };
    return { answer: "held", plan: null, diagnostics: [], refused };
  }
  const { plan, diagnostics } = result;
  if (plan === null) return { answer: "error", plan, diagnostics, refused: null };
  const warned = diagnostics.some((d) => d.severity === "warning");
  return { answer: warned ? "warning" : "plan", plan, diagnostics, refused: null };
}

/** The route's answer in the first mode; for a row that asks it, its publication (`publishedRoute`) and refusal alike in all four. */
function route(row: Row, fail: (clause: Clause, message: string) => void): Compiled {
  const first = routeIn(row);
  if (row.modes) {
    const each = MODES.map((mode) =>
      inMode(
        mode,
        () =>
          `${publishedRoute(filesOf(row), Object.keys(row.globals)).text} ${JSON.stringify(routeIn(row).refused)}`,
      ),
    );
    if (each.some((text) => text !== each[0])) fail("V30", "the four modes publish apart");
  }
  return first;
}

/** Every gate of the route past its screen (`routeGates`), with its site. */
function gatesOf(row: Row): readonly { readonly what: string; readonly at: Span }[] {
  return routeGates(filesOf(row), Object.keys(row.globals));
}

/** The route's diagnostics forced past its gates (`coreOutcome` "past"): those a gate would mask too. */
function forcedOf(row: Row): readonly ProjectDiagnostic[] {
  try {
    return compileProjectWithBackend(
      filesOf(row),
      { globals: Object.keys(row.globals) },
      { name: "core", analyze: (request) => coreOutcome(request, "past") },
    ).diagnostics;
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return [];
    throw error;
  }
}

/** A play of the generated code, saved and resumed at every stop: its outcome, its one failure's code and span. */
async function played(
  row: Row,
  plan: InstructionPlan,
  policy: PlayPolicy,
  seed = 7,
): Promise<{
  readonly outcome: Outcome | string;
  readonly fault?: { readonly code: string; readonly at: Span };
}> {
  const events: InterpreterEvent[] = [];
  let ended;
  try {
    ({ ended } = await playGenerated({
      plan,
      fresh: { seed, globals: row.globals },
      play: policy,
      restoreAtStops: true,
      events,
    }));
  } catch (error) {
    return { outcome: `the play threw: ${String(error).slice(0, 200)}` };
  }
  const faults = events.flatMap((e) => (e.kind === "runtimeFailure" ? [e] : []));
  if (ended === "failed" && faults.length === 1) {
    const fault = faults[0]!;
    return {
      outcome: [...heard(events), `${fault.code}@${fault.span.start.line + 1}`].join(" | "),
      fault: { code: fault.code, at: [fault.span.start.offset, fault.span.end.offset] },
    };
  }
  if (ended === "halted" && faults.length === 0) return { outcome: heard(events) };
  return { outcome: `ended ${ended}, failed ${faults.map((e) => e.code).join(" ")}` };
}

const ACCEPTS: Record<Answer, ReadonlySet<Compiled["answer"]>> = {
  plan: new Set(["plan"]),
  error: new Set(["error", "held"]),
  "proved-error": new Set(["error", "held", "plan", "warning"]),
  runtime: new Set(["plan", "warning"]),
  warning: new Set(["warning"]), // admitted as `sort` is, warned and checked when the script runs (#4298)
};

const sameSpan = (a: Span | null, b: Span) => a !== null && a[0] === b[0] && a[1] === b[1];

/** A diagnostic of the item's code, severity and text at its exact span. */
function carries(
  diagnostics: readonly ProjectDiagnostic[],
  item: Extract<Item, { in: "route" | "forced" }>,
): boolean {
  return diagnostics.some(
    (d) =>
      d.code === item.code &&
      d.severity === item.severity &&
      sameSpan(siteOf(d.span), item.at) &&
      (item.begins === undefined || d.message.startsWith(item.begins)) &&
      (item.holds ?? []).every((text) => d.message.includes(text)),
  );
}

/**
 * The row judged: its first refusal exactly, each clause's item, its answer, plan and plays; each failure named by
 * the clause whose item or refusal it misses (`V30` for the answer, the plan and a refusal no clause owns) and the row.
 */
async function judged(row: Row, fail: (clause: Clause, message: string) => void): Promise<void> {
  const compiled = route(row, fail);
  const { answer, plan, diagnostics, refused } = compiled;
  if (
    !(refused === null
      ? row.first === null
      : row.first !== null && refused.what === row.first.what && sameSpan(refused.at, row.first.at))
  ) {
    const owner = (what: string | undefined): Clause =>
      what === SCREEN ? "C1" : what === HOLD ? "C5" : "V30";
    fail(
      row.first?.clause ?? owner(refused?.what),
      `the first refusal ${JSON.stringify(refused)}, stated ${JSON.stringify(row.first && { what: row.first.what, at: row.first.at })}`,
    );
  }
  if (row.v30 !== undefined) {
    const ok = row.held
      ? answer === "held"
      : ACCEPTS[row.v30].has(answer) || row.differs?.route === answer;
    if (!ok)
      fail(
        refused?.what === SCREEN ? "C1" : "V30",
        `V30 ${row.v30}${row.differs ? ` (${row.differs.issue}: ${row.differs.route})` : ""}, the route ${answer}${refused ? ` (${refused.what})` : ""}`,
      );
  }
  let gates: ReturnType<typeof gatesOf> | undefined;
  let forced: readonly ProjectDiagnostic[] | undefined;
  for (const item of row.items) {
    if (item.in === "screen") {
      const hit = refused?.what === SCREEN && (item.at === null || sameSpan(refused.at, item.at));
      if (hit !== item.present)
        fail(
          item.clause,
          `the screen's refusal ${item.present ? "missing" : "met"} at ${JSON.stringify(refused?.at ?? item.at)}`,
        );
    } else if (item.in === "gates") {
      gates ??= gatesOf(row);
      const hit = gates.some((g) => g.what === item.what && sameSpan(g.at, item.at));
      if (hit !== item.present)
        fail(
          item.clause,
          `"${item.what}" ${item.present ? "not among the gates" : "among the gates"} at ${JSON.stringify(item.at)}`,
        );
    } else if (item.in === "holds") {
      gates ??= gatesOf(row);
      const holds = gates.filter((g) => g.what === HOLD).map((g) => g.at);
      if (!isDeepStrictEqual(holds, item.at))
        fail(
          item.clause,
          `the holds at ${JSON.stringify(holds)}, stated ${JSON.stringify(item.at)}`,
        );
    } else if (item.in === "route" || item.in === "forced") {
      const published = item.in === "route" ? diagnostics : (forced ??= forcedOf(row));
      if (!carries(published, item))
        fail(
          item.clause,
          `no ${item.severity} ${item.code} "${item.begins ?? item.holds?.join(" … ")}" at ${JSON.stringify(item.at)} in the ${item.in} publication`,
        );
    }
  }
  // (a row that witnesses the screen alone states no answer and no run)
  if (plan === null || row.v30 === undefined) return;
  if (row.runs === undefined) return fail("V30", "planned, with no run stated");
  if (!row.played) return;
  const own = row.items.find((item) => item.in === "play");
  for (const policy of ["first", "last"] as const) {
    const outcomes = row.runs[policy];
    if (outcomes === undefined) continue;
    const { outcome, fault } = await played(row, plan, policy);
    const ok = outcomes.some(
      (o) => isDeepStrictEqual(o, outcome) || (o === null && Array.isArray(outcome)),
    );
    if (!ok)
      fail(
        own?.clause ?? "C6",
        `play ${policy}: ${JSON.stringify(outcome)}, stated ${JSON.stringify(outcomes)}`,
      );
    if (own?.in === "play" && !(fault?.code === own.code && sameSpan(fault.at, own.at)))
      fail(
        own.clause,
        `play ${policy}: ${own.code} not at ${JSON.stringify(own.at)} (${JSON.stringify(fault)})`,
      );
  }
}

const ROWS = [...familyRows(), ...outsideRows(), ...siblingRows(), ...contractRows()];
const BY_NAME = new Map(ROWS.map((row) => [row.name, row]));

test("the family's representative cut (its full sweep: #4298's evidence run): 818 rows, each clause's own item at its site, each answer as V30 or its issue states", async () => {
  assert.equal(ROWS.length, 818);
  assert.equal(BY_NAME.size, ROWS.length, "each row's name once");
  // each clause's item on as many rows as addendum 1 states
  for (const [clause, [, rows]] of Object.entries(CLAUSES))
    if (rows > 0)
      assert.equal(
        ROWS.filter((row) => row.items.some((item) => item.clause === clause)).length,
        rows,
        clause,
      );
  const failures: string[] = [];
  for (const row of ROWS)
    await judged(row, (clause, message) => failures.push(`[${clause}] ${row.name}: ${message}`));
  assert.deepEqual(failures, [], `${failures.length} failures:\n${failures.join("\n")}`);
});

// C6, the session's draws (V30 §16: a uniformly random order from the session's source; fewer than two elements draw
// nothing): a shuffle of three advances the source, one of one does not, and the drawn values decide the order. Each
// program, with and without the shuffle, must plan and play to its end as generated code, saying the lines stated
// (three picks of 1 to 20; one order), before two of them are compared.
test("a shuffle draws from the session's source, and its draws decide the order", async () => {
  const failures: string[] = [];
  /** What a program said at `seed`, when it planned and ended as `shape` states; else `null`, the failure listed. */
  const said = async (
    source: string,
    seed: number,
    shape: (line: string) => boolean,
    lines: number,
  ): Promise<string | null> => {
    const row: Row = { name: source, source, globals: {}, items: [], first: null };
    const { plan } = routeIn(row);
    const outcome = plan === null ? "no plan" : (await played(row, plan, "first", seed)).outcome;
    if (
      Array.isArray(outcome) &&
      outcome.length === lines &&
      outcome.every((line) => shape(String(line)))
    )
      return outcome.join("\n");
    failures.push(
      `[C6] seed ${seed}: ${JSON.stringify(source)} ${JSON.stringify(outcome)}, not ${lines} line(s) as stated`,
    );
    return null;
  };
  const pick = (line: string) => /^(?:[1-9]|1\d|20)$/.test(line);
  const picks = `let ys = [${Array.from({ length: 20 }, (_, i) => i + 1).join(", ")}]\n${"say ys.random()\n".repeat(3)}exit\n`;
  for (const seed of [7, 11]) {
    const kept = await said(`let xs = [3, 1, 2]\n${picks}`, seed, pick, 3);
    const shuffled = await said(`let xs = [3, 1, 2]\nxs.shuffle()\n${picks}`, seed, pick, 3);
    if (kept !== null && shuffled !== null && shuffled === kept)
      failures.push(`[C6] seed ${seed}: three elements shuffled drew nothing`);
    const one = await said(`let xs = [3]\nxs.shuffle()\n${picks}`, seed, pick, 3);
    const none = await said(`let xs = [3]\n${picks}`, seed, pick, 3);
    if (one !== null && none !== null && one !== none)
      failures.push(`[C6] seed ${seed}: one element shuffled drew`);
  }
  const permutation = (line: string) => line.split(", ").sort().join(", ") === "1, 2, 3, 4, 5";
  const orders = new Set<string>();
  for (let seed = 1; seed <= 8; seed += 1) {
    const order = await said(
      "let xs = [1, 2, 3, 4, 5]\nxs.shuffle()\nsay xs.join()\nexit\n",
      seed,
      permutation,
      1,
    );
    if (order !== null) orders.add(order);
  }
  if (orders.size < 2) failures.push("[C6] seeds 1 to 8: one order at all eight");
  assert.deepEqual(failures, [], failures.join("\n"));
});
