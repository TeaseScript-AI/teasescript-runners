import assert from "node:assert/strict";
import baseTest from "node:test";

import type { ProjectDiagnostic } from "../../../src/compiler.js";
import { LIST_PROPERTIES } from "../../../src/list-methods.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { skipping } from "../../helpers/core-refusals.js";
import { heard, playGenerated } from "../../helpers/generated-play/generated-play.js";
import type { PlayPolicy } from "../../helpers/generated-play/play.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

const test = skipping(baseTest, import.meta.url);

// A read of a list's or a dict's element on the candidate route (#3748): V30 §16 and §40's compile error where the
// shared known-value fold proves the read fails (`element-read-checks.ts`), at the read; else a plan, with the
// runtime's error at the read, and no warning that an element may be missing (#4145). Each row's
// answer comes from its inputs; the route is compiled in the four modes and played as generated code.

/** The selections, the members that give an element (V30 §16). */
const SELECTIONS = ["first", "last", "random"] as const;
type Selection = (typeof SELECTIONS)[number];
/** The runtime's error at a read of an element the value lacks. */
const FAILS: Readonly<Record<Selection | "index" | "key", string>> = {
  first: "TSR018",
  last: "TSR018",
  random: "TSR019",
  index: "TSR025",
  key: "TSR061",
};
const READ = "this member or element read";
const IDENTITY = "function id(v) {\n  return v\n}";

type Content = readonly number[];
/** A receiver form: its lines before the read, the receiver as read, host globals and saved data. */
interface Receiver {
  readonly before: readonly string[];
  readonly read: string;
  /** The fold proves it holds the content (`KnownValues`: an initializer kept, through the identity view). */
  readonly known: boolean;
  /** A `let`'s, which the fold knows in its own block, not in a function that reads it (one may run after a store). */
  readonly local?: true;
  /** An identity function's call, which the removed checker did not see through. */
  readonly identity?: true;
  /** Its elements are integers even where it holds none: written so, or kept through a clear or a store (V30 §16). */
  readonly integers?: true;
  /** The screen refuses it (#4514: a target checked after its right side). */
  readonly screened?: true;
  readonly globals?: Readonly<Record<string, SerializableRuntimeValue>>;
  readonly storage?: readonly { readonly key: string; readonly value: SerializableRuntimeValue }[];
}
const written = (content: Content) => `[${content.join(", ")}]`;
const listValue = (content: Content): SerializableRuntimeValue => ({
  kind: "list",
  items: [...content],
});
const LIST_RECEIVERS: Readonly<Record<string, (content: Content) => Receiver | null>> = {
  "in place": (c) => ({
    before: [],
    read: written(c),
    known: true,
    ...(c.length > 0 ? { screened: true as const } : {}),
  }),
  parenthesized: (c) => ({
    before: [],
    read: `(${written(c)})`,
    known: true,
    ...(c.length > 0 ? { screened: true as const } : {}),
  }),
  kept: (c) => ({ before: [`let xs = ${written(c)}`], read: "xs", known: true, local: true }),
  "written type": (c) => ({
    before: [`let xs: integer[] = ${written(c)}`],
    read: "xs",
    known: true,
    local: true,
    integers: true,
  }),
  global: (c) => ({ before: [`global xs = ${written(c)}`], read: "xs", known: true }),
  identity: (c) => ({ before: [IDENTITY], read: `id(${written(c)})`, known: true, identity: true }),
  "kept identity": (c) => ({
    before: [IDENTITY, `let xs = id(${written(c)})`],
    read: "xs",
    known: true,
    local: true,
    identity: true,
  }),
  // (what ran before the read proves nothing here: a proof from it is #3748's later part)
  cleared: (c) =>
    c.length > 0
      ? null
      : { before: ["let xs = [9]", "xs.clear()"], read: "xs", known: false, integers: true },
  "stored over": (c) => ({
    before: ["let xs = [9]", `xs = ${written(c)}`],
    read: "xs",
    known: false,
    integers: true,
  }),
  saved: (c) => ({
    before: ['let xs = load("k", default: [0])'],
    read: "xs",
    known: false,
    storage: [{ key: "k", value: listValue(c) }],
  }),
  host: (c) => ({
    before: ["let xs = hostValue"],
    read: "xs",
    known: false,
    globals: { hostValue: listValue(c) },
  }),
};
const CONTENTS: readonly Content[] = [[], [4, 5]];
/** A use of the read `R`: its lines, and what it says of the element `v` (`typed`: none, V30 §13's compile error). */
const USES: Readonly<Record<string, readonly [string, (v: number) => string]>> = {
  say: ["say R", String],
  "say in parentheses": ["say (R)", String],
  "let then say": ["let y = R\nsay y", String],
  arithmetic: ["say R + 1", (v) => String(v + 1)],
  typed: ["let y: string = R\nsay y", String],
};
/** Where the use stands: the script's entry, or code that never runs. */
const PLACES: Readonly<Record<string, (lines: string) => string>> = {
  entry: (lines) => lines,
  "if false": (lines) => `if false {\n${indent(lines)}\n}`,
  "uncalled function": (lines) => `function never {\n${indent(lines)}\n}`,
};
const indent = (lines: string) => lines.replace(/^/gmu, "  ");

/**
 * A row's answer from its inputs: a compile error at the read, or a plan whose run says `said` or fails at the read,
 * with the proof's `warning` where the read cannot run (ADR 0021 rule 1.11).
 */
type Expect =
  | { readonly kind: "error"; readonly at: readonly [number, number] }
  /** An integer element stored into a `string` place: TSV041 at the read (V30 §13). */
  | { readonly kind: "wrong type"; readonly at: readonly [number, number] }
  | {
      readonly kind: "run";
      /** Each line V30 admits the run to say, or the error at the read (`fault`). */
      readonly said?: readonly (readonly string[])[];
      readonly fault?: { readonly code: string; readonly at: readonly [number, number] };
      readonly warning?: readonly [number, number];
    };
interface Row {
  readonly name: string;
  readonly source: string;
  readonly receiver: Receiver;
  readonly expect: Expect;
  /** The route may refuse it by the read's sentence: a read it has no element for and no proof, outside a `say`'s whole value. */
  readonly refusable: boolean;
}

const spanOf = (source: string, text: string): readonly [number, number] => {
  const at = source.lastIndexOf(text);
  assert.ok(at >= 0, `${text} in ${source}`);
  return [at, at + text.length];
};

function judged(
  name: string,
  receiver: Receiver,
  read: string,
  site: string,
  fails: string,
  /** Where the run's error stands: at an index read's index (`[0]`), else at the read. */
  faultAt: "read" | "index",
  value: (content: Content) => number[] | undefined,
  content: Content,
  use: string,
  place: string,
  empty: boolean,
): Row | null {
  const [lines, say] = USES[use]!;
  const body = PLACES[place]!(lines.replaceAll("R", read));
  const source = [...receiver.before, body, "exit", ""].join("\n");
  const runs = value(content);
  const proved = empty && receiver.known && !(receiver.local && place === "uncalled function");
  const [start, end] = spanOf(source, read);
  const fault = faultAt === "read" ? ([start, end] as const) : ([end - 2, end - 1] as const);
  const typed = use === "typed" && !proved;
  // (data from outside the script is checked when the run stores it, not here; an index of an empty list stored into a
  // string place plans at the base without an error or check where the route knows its elements' type: #4337)
  if (typed && (receiver.globals ?? receiver.storage) !== undefined) return null;
  if (
    typed &&
    runs === undefined &&
    faultAt === "index" &&
    (receiver.integers ?? receiver.identity)
  )
    return null;
  const expect: Expect = proved
    ? place === "entry"
      ? { kind: "error", at: spanOf(source, site) }
      : { kind: "run", said: [[]], warning: spanOf(source, site) }
    : typed && (runs !== undefined || receiver.integers === true)
      ? { kind: "wrong type", at: [start, end] }
      : place !== "entry"
        ? { kind: "run", said: [[]] }
        : runs === undefined
          ? { kind: "run", fault: { code: fails, at: fault } }
          : { kind: "run", said: runs.map((v) => [say(v)]) };
  const said = use === "say" || use === "say in parentheses";
  // (a row the fold proves fails is never refused here: its diagnostic stands at each use these rows play)
  const refusable = receiver.screened === true || (!said && !proved);
  return { name, source, receiver, expect, refusable };
}

function rows(): Row[] {
  const out: Row[] = [];
  const add = (row: Row | null) => {
    if (row !== null) out.push(row);
  };
  for (const [form, made] of Object.entries(LIST_RECEIVERS))
    for (const content of CONTENTS) {
      const receiver = made(content);
      if (receiver === null) continue;
      for (const [use] of Object.entries(USES))
        for (const place of Object.keys(PLACES)) {
          if (use !== "say" && place !== "entry") continue;
          const at = `${form} / ${written(content)} / ${use} / ${place}`;
          for (const member of SELECTIONS) {
            const read = `${receiver.read}.${member}`;
            const value = (c: Content) =>
              c.length === 0
                ? undefined
                : member === "first"
                  ? [c[0]!]
                  : member === "last"
                    ? [c.at(-1)!]
                    : [...c];
            const name = `${member} / ${at}`;
            const empty = content.length === 0;
            add(
              judged(
                name,
                receiver,
                read,
                read,
                FAILS[member],
                "read",
                value,
                content,
                use,
                place,
                empty,
              ),
            );
          }
          // (an index is no selection: never proved, V30 §16's error at the read)
          const read = `${receiver.read}[0]`;
          const value = (c: Content) => (c.length === 0 ? undefined : [c[0]!]);
          add(
            judged(
              `index / ${at}`,
              receiver,
              read,
              read,
              FAILS.index,
              "index",
              value,
              content,
              use,
              place,
              false,
            ),
          );
        }
    }
  // a dict literal's key: proved missing where the dict is written in place (V30 §40; a kept one is #4108's)
  const DICTS: Readonly<Record<string, (dict: string) => Receiver>> = {
    "in place": (d) => ({ before: [], read: d, known: true }),
    parenthesized: (d) => ({ before: [], read: `(${d})`, known: true }),
    identity: (d) => ({ before: [IDENTITY], read: `id(${d})`, known: true, identity: true }),
    // (a store of a key that the compiler does not know, so that a line may add "c", #9434)
    kept: (d) => ({ before: [`let d = ${d}`, 'd[["a"].random] = 4'], read: "d", known: false }),
  };
  for (const [form, made] of Object.entries(DICTS))
    for (const [dict, keys] of [["dict{a: 4, b: 5}", ["a", "b"]]] as const)
      for (const key of ["a", "c"])
        for (const use of ["say", "arithmetic"])
          for (const place of Object.keys(PLACES)) {
            if (use !== "say" && place !== "entry") continue;
            const receiver = made(dict);
            const read = `${receiver.read}["${key}"]`;
            const has = keys.some((written) => written === key);
            const value = () => (has ? [4] : undefined);
            const name = `key ${key} / ${form} / ${dict} / ${use} / ${place}`;
            add(
              judged(
                name,
                receiver,
                read,
                `"${key}"`,
                FAILS.key,
                "read",
                value,
                [],
                use,
                place,
                !has,
              ),
            );
          }
  return out;
}

const filesOf = (source: string) => [{ path: "main.tease", source }];
const errors = (diagnostics: readonly ProjectDiagnostic[]) =>
  diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.span.start.offset}:${d.span.end.offset} ${d.message}`);

/** A play of the generated code, saved and resumed at every stop: what it said and asked (`heard`), or its one failure. */
async function played(plan: InstructionPlan, receiver: Receiver, policy: PlayPolicy = "first") {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: { seed: 7, globals: receiver.globals ?? {}, scriptStorage: receiver.storage ?? [] },
    play: policy,
    restoreAtStops: true,
    events,
  });
  const faults = events.flatMap((e) => (e.kind === "runtimeFailure" ? [e] : []));
  const said = heard(events);
  if (ended === "failed" && faults.length === 1)
    return {
      code: faults[0]!.code,
      at: [faults[0]!.span.start.offset, faults[0]!.span.end.offset],
      events,
    };
  return { ended, said, faults: faults.map((e) => e.code), events };
}

/** The route in the four modes, one publication: its plan, diagnostics or refusal. */
function route(source: string, receiver: Receiver) {
  const globals = Object.keys(receiver.globals ?? {});
  const each = MODES.map((mode) => inMode(mode, () => publishedRoute(filesOf(source), globals)));
  assert.ok(
    each.every((one) => one.text === each[0]!.text),
    `the four modes publish apart: ${source}`,
  );
  return each[0]!;
}

test("the selections are the members V30 §16 gives an element", () => {
  const giving = Object.entries(LIST_PROPERTIES).flatMap(([name, property]) =>
    property.gives === "element" ? [name] : [],
  );
  assert.deepEqual(giving.sort(), [...SELECTIONS].sort());
});

test("an element read the shared fold proves fails gives a compile error, a warning where it cannot run, else a plan, which runs to V30's value or its error at the read", async () => {
  const failures: string[] = [];
  const all = rows();
  for (const row of all) {
    const fail = (message: string) => failures.push(`${row.name}: ${message}`);
    const mine = route(row.source, row.receiver);
    if (mine.plan === "outside") {
      if (!(row.refusable && mine.outside === READ)) fail(`refused: ${mine.outside}`);
      continue;
    }
    if (mine.diagnostics.some((d) => d.message.includes("may be empty here")))
      fail("a warning that an element may be missing (#4145)");
    const proof = (severity: "error" | "warning", [start, end]: readonly [number, number]) =>
      mine.diagnostics.filter(
        (d) =>
          d.severity === severity &&
          d.code === "TSV043" &&
          d.span.start.offset === start &&
          d.span.end.offset === end,
      ).length === 1;
    if (row.expect.kind === "error") {
      const [start, end] = row.expect.at;
      if (mine.plan !== null || !proof("error", row.expect.at))
        fail(`no TSV043 at ${start}:${end}: ${errors(mine.diagnostics).join(" | ")}`);
      continue;
    }
    if (row.expect.kind === "wrong type") {
      const [start, end] = row.expect.at;
      const sites = errors(mine.diagnostics).map((e) => e.split(" ").slice(0, 2).join(" "));
      if (mine.plan !== null) fail("an integer planned into a string place");
      else if (!sites.includes(`TSV041 ${start}:${end}`))
        fail(`no TSV041 at ${start}:${end}: ${errors(mine.diagnostics).join(" | ")}`);
      continue;
    }
    if (mine.plan === null) {
      fail(`no plan: ${errors(mine.diagnostics).join(" | ")}`);
      continue;
    }
    if (row.expect.warning !== undefined && !proof("warning", row.expect.warning))
      fail(`no TSV043 warning at ${row.expect.warning.join(":")}`);
    const run = await played(mine.plan, row.receiver);
    const { said, fault } = row.expect;
    if (fault !== undefined) {
      if (
        !("code" in run) ||
        run.code !== fault.code ||
        run.at[0] !== fault.at[0] ||
        run.at[1] !== fault.at[1] ||
        heard(run.events).length > 0
      )
        fail(
          `ran ${JSON.stringify({ ...run, events: undefined })}, stated ${fault.code} at ${fault.at.join(":")}`,
        );
    } else if (
      !("said" in run) ||
      run.ended !== "halted" ||
      !said!.some((s) => JSON.stringify(s) === JSON.stringify(run.said))
    )
      fail(`ran ${JSON.stringify({ ...run, events: undefined })}, stated ${JSON.stringify(said)}`);
  }
  assert.deepEqual(
    failures,
    [],
    `${failures.length} of ${all.length} rows:\n${failures.join("\n")}`,
  );
});

// The design round's witnesses of #3748 (`design-round-1.md`): a read a run never reaches empty, or one the analysis
// cannot prove it reaches, beside a stop of its own, and the run each gives under either answer, what it says and asks
// (`heard`) and the division's fault where it stops at one; each compiles without an error (V30 §13: no compile
// error for a path the compiler cannot prove runs). U01: a selection no run reaches, in a function nothing calls (#6048).
const WITNESSES: Readonly<Record<string, readonly [string, readonly string[], string?]>> = {
  R01: ["let xs = [1]\nif xs.length == 0 {\n  xs.clear()\n  say xs[0]\n}", ["ok"]],
  R02: ["let xs = [1]\nif xs.length == 0 {\n  xs.clear()\n  say xs.first\n}", ["ok"]],
  R03: ['let d = dict{ a: 1 }\nif d.contains("b") {\n  d.clear()\n  say d["a"]\n}', ["ok"]],
  R04: [
    'let c = askBoolean "Enter?"\nif c {\n  if not c {\n    let ys: integer[] = []\n    say ys[0]\n  }\n}',
    ["Enter?", "[input]", "ok"],
  ],
  R05: ["let xs = [1]\nxs.clear()\nwhile xs.length > 0 {\n  xs.clear()\n  say xs[0]\n}", ["ok"]],
  R06: ["let xs = [1]\nxs.clear()\nfor ignored in xs {\n  xs.clear()\n  say xs[0]\n}", ["ok"]],
  R07: ["let xs = [1]\nif xs.length == 1 {\n  exit\n}\nxs.clear()\nsay xs[0]", []],
  R25: ["let xs = [1]\nif 1 == 2 {\n  xs.clear()\n  say xs[0]\n}", ["ok"]],
  R26: ["let xs = [1]\nif xs.contains(2) {\n  let ys: integer[] = []\n  say ys[0]\n}", ["ok"]],
  R28: ["let xs = [1]\nif xs.length == 0 {\n  xs.clear()\n  say xs[0]\n}\nsay xs[0]", ["1", "ok"]],
  R32: [
    'let d = dict{ a: 1 }\nif not d.contains("a") {\n  d.clear()\n} else {\n  exit\n}\nsay d["a"]',
    [],
  ],
  R33: [
    "let o = { list: [1] }\nif o.list.length == 0 {\n  o.list.clear()\n  say o.list[0]\n}",
    ["ok"],
  ],
  R38: [
    'let c = askBoolean "Enter?"\nif c and not c {\n  let ys: integer[] = []\n  say ys[0]\n}',
    ["Enter?", "[input]", "ok"],
  ],
  R39: ["let go = false\nif go {\n  let ys: integer[] = []\n  say ys[0]\n}", ["ok"]],
  S08: [
    "let xs = [1]\nxs.clear()\nlet zero = askChoice 0\nsay 1 / zero\nsay xs[0]",
    ["[input]"],
    "TSR036",
  ],
  S09: [
    "let xs = [1]\nxs.clear()\nlet zero = randomInteger(0..=0)\nsay 1 / zero\nsay xs[0]",
    [],
    "TSR036",
  ],
  S10: ["let xs = [1]\nxs.clear()\nlet denom = [0]\nsay 1 / denom[0]\nsay xs[0]", [], "TSR036"],
  U01: ["function abandoned(rows) {\n  return rows.random\n}", ["ok"]],
};

test("each witness plans and runs as stated, never failing at a read", async () => {
  const failures: string[] = [];
  for (const [name, [lines, stated, fault]] of Object.entries(WITNESSES)) {
    // (R07 and R28 read where the run stops or goes on; the others end after the `if` or stop at the division)
    const source = `${lines}${name === "R07" ? "" : '\nsay "ok"'}\nexit\n`;
    const receiver: Receiver = { before: [], read: "", known: false };
    const mine = route(source, receiver);
    if (mine.plan === "outside" || mine.plan === null) {
      failures.push(`${name}: no plan (${mine.outside ?? errors(mine.diagnostics).join(" | ")})`);
      continue;
    }
    // (both answers where the witness asks, one play where nothing it does depends on the player)
    for (const policy of /\bask/u.test(source)
      ? (["first", "last"] as const)
      : (["first"] as const)) {
      const run = await played(mine.plan, receiver, policy);
      // (what it said and asked, apart from how it ended: its one fault's code, or `halted`)
      const ran = [
        heard(run.events),
        "code" in run ? run.code : run.faults.length === 0 ? run.ended : run.faults.join(" "),
      ];
      if (JSON.stringify(ran) !== JSON.stringify([stated, fault ?? "halted"]))
        failures.push(`${name} ${policy}: ran ${JSON.stringify(ran)}`);
    }
  }
  assert.deepEqual(failures, []);
});

// A selection of a list literal with elements is a store's target root, whose missing property V30 §5 checks before the
// right side runs; the route refuses it (#4514), and where it plans, the run stops before the question.
test("a list literal's selection as a store's target is refused, or stops at the missing property before the right side runs", async () => {
  // (the selection's element lacks `n`)
  const source = `let x = [{q: 1}, {n: 1}].first\nx.n = toInteger(askNumber "RHS?")\nsay "ok", instant\nexit\n`;
  const receiver: Receiver = { before: [], read: "", known: false };
  const mine = route(source, receiver);
  if (mine.plan === "outside") return assert.equal(mine.outside, READ);
  assert.ok(mine.plan !== null);
  const run = await played(mine.plan, receiver);
  assert.ok("code" in run && run.code === "TSR017", JSON.stringify({ ...run, events: undefined }));
  assert.ok(!run.events.some((e) => e.kind === "actionRequested"), "the question shown");
});

// A store through a selection of a list that may be empty: the read checks itself when it runs, so the plan owes the
// store no check of its own (#4145); the run stops at the read when the list is empty (V30 §16).
test("a store through a selection that may find no element plans and stops at the read", async () => {
  const receiver: Receiver = { before: [], read: "", known: false };
  for (const member of SELECTIONS)
    for (const [store, said] of [
      ["= 5", "5"],
      ["+= 3", "7"],
    ] as const) {
      const lines = `buckets.${member}.n ${store}`;
      const source = `let buckets = [{n: 4}]\nif askBoolean "Empty?" { buckets = [] }\n${lines}\nsay buckets.first.n\nexit\n`;
      const name = `${member} ${store}`;
      const mine = route(source, receiver);
      assert.ok(mine.plan !== "outside" && mine.plan !== null, name);
      const at = source.indexOf(`buckets.${member}`);
      const empty = await played(mine.plan, receiver, "first");
      assert.ok(
        "code" in empty &&
          empty.code === FAILS[member] &&
          empty.at[0] === at &&
          JSON.stringify(heard(empty.events)) === JSON.stringify(["Empty?", "[input]"]),
        `${name}: ${JSON.stringify({ ...empty, events: undefined })}`,
      );
      const kept = await played(mine.plan, receiver, "last");
      assert.ok(
        "said" in kept && JSON.stringify(kept.said) === JSON.stringify(["Empty?", "[input]", said]),
        `${name}: ${JSON.stringify(kept.said)}`,
      );
    }
});

// An unrelated length check can spend its fold allowance without preventing TSV043 at a proved selection (code round 1
// of #4516).
test("a read the fold proves fails keeps today's error beside a costly length check", () => {
  const costly = 'if false { say "later", ("".padEnd(9999995, "x").indexOf("x") otherwise 0) s }';
  const receiver: Receiver = { before: [], read: "", known: false };
  for (const [lines, read] of [
    ["let out: string = [[7]].get(1, default: []).last", "[[7]].get(1, default: []).last"],
    [
      "function f(n: integer = [[7]].get(1, default: []).first): integer { return n }\nsay f(8)",
      "[[7]].get(1, default: []).first",
    ],
  ] as const) {
    const source = `${lines}\n${costly}\nexit\n`;
    const mine = route(source, receiver);
    assert.ok(mine.plan === null, read);
    const [start, end] = spanOf(source, read);
    assert.ok(
      errors(mine.diagnostics).some((e) => e.startsWith(`TSV043 ${start}:${end} `)),
      `${read}: ${errors(mine.diagnostics).join(" | ")}`,
    );
  }
});

// A fold that stops at its work limit decides nothing (ruling 45082 on #4516): a costly constant above a read, here in a
// function nothing calls, leaves the read undecided, which keeps the read's refusal even as a `say`'s whole value; below
// it, the read is proved (TSV043). An unknown receiver is no stopped fold: its `say` plans.
test("a read whose fold stopped at its work limit is refused, the same read proved is today's error, and an unknown one's say plans", async () => {
  const unused =
    'function unused: integer { return [[2]].get(("".padEnd(9999993, "w").indexOf("w") otherwise 0) + 1, default: []).first }';
  const receiver: Receiver = { before: [], read: "", known: false };
  for (const member of SELECTIONS) {
    const read = `[[3]].get(4, default: []).${member}`;
    const above = `${unused}\nsay ${read}\nexit\n`;
    const stopped = route(above, receiver);
    assert.equal(stopped.plan, "outside", `${member} above`);
    assert.equal(stopped.outside, READ, `${member} above`);
    assert.deepEqual(
      stopped.at && [stopped.at.start, stopped.at.end],
      spanOf(above, read),
      `${member} above`,
    );
    const below = `say ${read}\n${unused}\nexit\n`;
    const proved = route(below, receiver);
    const [start, end] = spanOf(below, read);
    assert.ok(proved.plan === null, `${member} below`);
    assert.ok(
      errors(proved.diagnostics).some((e) => e.startsWith(`TSV043 ${start}:${end} `)),
      `${member} below`,
    );
    const host: Receiver = {
      before: [],
      read: "",
      known: false,
      globals: { hostValue: listValue([]) },
    };
    const unknown = route(`${unused}\nlet xs = hostValue\nsay xs.${member}\nexit\n`, host);
    assert.ok(unknown.plan !== "outside" && unknown.plan !== null, `${member} unknown`);
    const run = await played(unknown.plan, host);
    assert.ok(
      "code" in run && run.code === FAILS[member],
      `${member} unknown: ${JSON.stringify({ ...run, events: undefined })}`,
    );
  }
});
