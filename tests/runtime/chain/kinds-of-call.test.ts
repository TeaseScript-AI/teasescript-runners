import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { GenerationRefused } from "../../../src/compiler/javascript/refusal.js";
import type { TypePlan } from "../../../src/plan/model.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { type KindsOfCall, markedLine, planByCall } from "../../helpers/kinds-of-call.js";
import { withLevels } from "../../helpers/runtime/block-levels.js";
import { emittedSession, saidTexts } from "../../helpers/type-core/emitted-build.js";
import {
  type ContinuedOptions,
  playContinued,
  type Script,
} from "../../helpers/runtime/emitted-play.js";
import { rewrittenSave } from "../../helpers/runtime/rewritten-save.js";

// Checks and JSON reads chosen by the kind of the call a function runs for (`CompiledFunctionDefinition.callKinds`).

const INTEGER: TypePlan = { kind: "integer" };
const STRING: TypePlan = { kind: "string" };
const LIST: TypePlan = { kind: "list", element: INTEGER };

const listOf = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const saidBy = (events: readonly GeneratedEvent[]): number =>
  events.filter(({ kind }) => kind === "say").length;

type Globals = Readonly<Record<string, SerializableRuntimeValue>>;
/** The host's globals, what the play says, and, where a value stops it, the code and the line with that value marked. */
type Play = readonly [globals: Globals, said: readonly string[], stop?: readonly [string, string]];
interface Row extends KindsOfCall {
  readonly script: Script;
  readonly options?: ContinuedOptions;
  readonly plays: readonly Play[];
}

/** The plays of `rows` that say or stop at something else, in both forms, each also restored and forked at every stop. */
async function wrongPlays(rows: Readonly<Record<string, Row>>): Promise<unknown[]> {
  const wrong: unknown[] = [];
  for (const [name, { script, options, plays, ...given }] of Object.entries(rows))
    for (const [globals, said, stop] of plays) {
      const plan = planByCall(script, given, Object.keys(globals));
      for (const form of ["release", "debug"] as const) {
        const played = await playContinued(script, {
          ...options,
          globals,
          scenarioName: name,
          ending: stop === undefined ? "halted" : "failed",
          plan,
          built: (compiled) => withLevels(script, compiled, form),
        });
        const { failure } = played;
        const source =
          typeof script === "string"
            ? script
            : script.find(({ path }) => path === failure?.path)?.source;
        const stopped =
          failure === null ? undefined : [failure.code, markedLine(source!, failure.span)];
        try {
          assert.deepEqual([played.said, stopped], [said, stop]);
        } catch {
          wrong.push([name, form, played.said, stopped]);
        }
      }
    }
  return wrong;
}

/** Each way a call's kind reaches the code that runs for it. */
const REACHES: Readonly<Record<string, Row>> = {
  "a call, and a parameter's default that calls on": {
    script: `function slow(v, w) {
  wait 1 s
  let y = w
  return v
}
function f(p, w, d = slow(p, w)) {
  wait 1 s
  let z = w
  say "\${d}", instant
}
f(0, a)
f("x", b)
exit`,
    counts: { slow: 2, f: 2 },
    kinds: { "slow(p, w)": [1, 0], "f(0, a)": 0, 'f("x", b)': 1 },
    checks: { "let y = «w»": [STRING, INTEGER], "let z = «w»": [INTEGER, STRING] },
    plays: [
      [{ a: 4, b: "ok" }, ["0", "x"]],
      [{ a: "no", b: "ok" }, [], ["TSR058", "let y = «w»"]],
      [{ a: 4, b: 5 }, ["0"], ["TSR058", "let y = «w»"]],
    ],
  },
  "a timer's block that calls on once its function returned, others queued behind it": {
    script: `function g(v) {
  wait 1 s
  let y = v
  say "g \${y}", instant
}
function f(w) {
  timer async hidden 1 s {
    g(w)
    say "after", instant
  }
}
f(a)
f(b)
f(c)
wait 9 s
exit`,
    counts: { g: 2, f: 3 },
    kinds: { "g(w)": [0, 1, 0], "f(a)": 0, "f(b)": 1, "f(c)": 2 },
    checks: { "let y = «v»": [INTEGER, STRING] },
    plays: [
      [{ a: 4, b: "ok", c: 3 }, ["g 4", "after", "g ok", "after", "g 3", "after"]],
      [{ a: 4, b: "ok", c: "no" }, ["g 4", "after", "g ok", "after"], ["TSR058", "let y = «v»"]],
    ],
  },
  "a repeating timer's rounds, saved while a round's block waits": {
    script: `function f(w) {
  let n = 0
  timer(duration: 3 s, async: true, repeat: true) {
    n += 1
    wait 1 s
    if n < 3 {
      let y = w
      say "\${n} \${y}", instant
    }
  }
}
f(a)
f(b)
wait 9 s
exit`,
    counts: { f: 2 },
    kinds: { "f(a)": 0, "f(b)": 1 },
    checks: { "let y = «w»": [INTEGER, STRING] },
    plays: [[{ a: 4, b: "ok" }, ["1 4", "1 ok", "2 4", "2 ok"]]],
  },
  "a button's presses": {
    script: `function f(w) {
  showPermanentButton "Say" {
    let y = w
    say "\${y}", instant
  }
}
f(a)
f(b)
wait 9 s
exit`,
    counts: { f: 2 },
    kinds: { "f(a)": 0, "f(b)": 1 },
    checks: { "let y = «w»": [INTEGER, STRING] },
    options: { press: (_session, events) => [1, 2, 1][saidBy(events)] ?? null },
    plays: [
      [{ a: 4, b: "ok" }, ["4", "ok", "4"]],
      [{ a: 4, b: 5 }, ["4"], ["TSR058", "let y = «w»"]],
    ],
  },
  "a play's cue, a timer it starts, and the play's end": {
    script: `function f(w) {
  playAudio async "a.mp3" {
    at 1 s {
      let x = w
      say "cue \${x}", instant
      timer async hidden 1 s {
        let y = w
        say "timer \${y}", instant
      }
    }
    finish {
      let z = w
      say "end \${z}", instant
    }
  }
}
f(a)
wait 9 s
exit`,
    counts: { f: 2 },
    kinds: { "f(a)": 1 },
    checks: {
      "let x = «w»": [INTEGER, STRING],
      "let y = «w»": [INTEGER, STRING],
      "let z = «w»": [INTEGER, STRING],
    },
    options: { mediaDurationMs: 4_000 },
    plays: [
      [{ a: "ok" }, ["cue ok", "timer ok", "end ok"]],
      [{ a: 4 }, [], ["TSR058", "let x = «w»"]],
    ],
  },
  "a cue's block over a basic one, saved once its play ended": {
    script: `function f(w) {
  let low = w
  let high = w
  timer async hidden 1 s {
    wait 6 s
    let y = low
    say "low \${y}", instant
  }
  playAudio async "a.mp3" {
    at 2 s { // higher
      wait 3 s
      let z = high
      say "high \${z}", instant
    }
  }
}
f(a)
wait 9 s
exit`,
    counts: { f: 2 },
    kinds: { "f(a)": 1 },
    checks: { "let y = «low»": [INTEGER, STRING], "let z = «high»": [INTEGER, STRING] },
    options: { mediaDurationMs: 3_000 },
    plays: [[{ a: "ok" }, ["high ok", "low ok"]]],
  },
};

test("a check chosen by the call is that call's own wherever it runs", async () => {
  assert.deepEqual(await wrongPlays(REACHES), []);
});

/** Each value whose check the generator writes in a way of its own. */
const WRITTEN: Readonly<Record<string, Row>> = {
  "an operand that shares its operator's block": {
    script: `function f(v) {
  wait 1 s
  let y = (v otherwise a) otherwise 1
  say "\${y}", instant
}
f(null)
exit`,
    counts: { f: 2 },
    kinds: { "f(null)": 0 },
    checks: { "let y = («v otherwise a»)": [INTEGER, STRING] },
    plays: [
      [{ a: 4 }, ["4"]],
      [{ a: "no" }, [], ["TSR058", "let y = («v otherwise a») otherwise 1"]],
    ],
  },
  "a literal among a list's, a call's and a query's": {
    script: `function f(way) {
  wait 1 s
  if way == 0 {
    let l = [1, "two"]
  }
  if way == 1 {
    let n = max(2, 3)
  }
  let found = findScripts(where: "part" > 4)
}
f(a)
exit`,
    counts: { f: 2 },
    kinds: { "f(a)": 1 },
    checks: {
      'let l = [1, «"two"»]': [STRING, INTEGER],
      "max(2, «3»)": [INTEGER, STRING],
      'findScripts(where: "part" > «4»)': [INTEGER, STRING],
    },
    plays: [
      [{ a: 0 }, [], ["TSR058", 'let l = [1, «"two"»]']],
      [{ a: 1 }, [], ["TSR058", "let n = max(2, «3»)"]],
      [{ a: 2 }, [], ["TSR058", 'let found = findScripts(where: "part" > «4»)']],
    ],
  },
  "a list joined with one that a call makes: the read before it, and the sum": {
    script: `function more(v) {
  wait 1 s
  return [v]
}
function left(l) {
  wait 1 s
  l = l + more(5)
  say toJson(l), instant
}
function joined(l, v) {
  l = l + more(v)
  say toJson(l), instant
}
left(a)
joined(a, b)
exit`,
    counts: { left: 2, joined: 2 },
    kinds: { "left(a)": 0, "joined(a, b)": 0 },
    checks: { "l = «l» + more(5)": [LIST, STRING], "l = «l + more(v)»": [LIST, STRING] },
    plays: [
      [{ a: listOf(4), b: 6 }, ["[4,5]", "[4,6]"]],
      [{ a: listOf("no"), b: 6 }, [], ["TSR058", "l = «l» + more(5)"]],
      [{ a: listOf(4), b: "no" }, ["[4,5]"], ["TSR058", "l = «l + more(v)»"]],
    ],
  },
};

test("a check chosen by the call runs on its value in each form the generator writes", async () => {
  assert.deepEqual(await wrongPlays(WRITTEN), []);
});

const SET: TypePlan = { kind: "set", element: INTEGER };
const objectOf = (name: string, type: TypePlan): TypePlan => ({
  kind: "object",
  properties: [{ name, type }],
});
const REC = objectOf("n", INTEGER);

/**
 * What a property, an index, a method and a store go on from, and what a `+=` or a `-=` reads, each checked: the
 * statement, what stands before it, the type, and what it says of a value of the type; `after` says the place's value
 * once the statement ran.
 */
const OBJECTS: readonly (readonly [
  line: string,
  before: string,
  type: TypePlan,
  said: string,
  after?: string,
])[] = [
  ["say toJson(«v».n)", "", REC, "7"],
  ["say toJson(«v»[0])", "", LIST, "7"],
  ["say toJson((«v otherwise w»).n)", "let w = null", REC, "7"],
  ["say toJson(«v»[pick()])", "", LIST, "7"],
  ["say toJson(«v»[pick() + 0])", "", LIST, "7"],
  ["say toJson(«o.l»[i.removeAt(0)])", "let i = [0]\nlet o = {l: v}", LIST, "7"],
  ["say toJson(«v».union(more()))", "", SET, "[7,2]"],
  ["say toJson(«o.s».union(more()))", "let o = {s: v}", SET, "[7,2]"],
  ["say toJson(«l[0]».union(more()))", "let l = [v]", SET, "[7,2]"],
  ["say toJson(«o».s.union(more()))", "let o = v", objectOf("s", SET), "[7,2]"],
  [
    "say toJson((«v otherwise w»).l[i.removeAt(0)])",
    "let i = [0]\nlet w = null",
    objectOf("l", LIST),
    "7",
  ],
  ["«o.l».add(2)", "let o = {l: v}", LIST, "[7,2]", "o.l"],
  ["«o».l.add(2)", "let o = v", objectOf("l", LIST), "[7,2]", "o.l"],
  ["«o».add(pick())", "let o = v", LIST, "[7,0]", "o"],
  ["«o».n = 5", "let o = v", REC, "5", "o.n"],
  ["«o».n = pick()", "let o = v", REC, "0", "o.n"],
  ["«o».n += pick()", "let o = v", REC, "7", "o.n"],
  ["«o.p».n = 5", "let o = {p: v}", REC, "5", "o.p.n"],
  ["«o».p.n = 5", "let o = v", objectOf("p", REC), "5", "o.p.n"],
  ["«o»[0] = 5", "let o = v", LIST, "[5]", "o"],
  ["«o.n» += 5", "let o = {n: v}", INTEGER, "12", "o.n"],
  ["«o.n» -= pick()", "let o = {n: v}", INTEGER, "7", "o.n"],
  ["«o» += [5]", "let o = v", LIST, "[7,5]", "o"],
];

/** A host value of `type`, one of `OBJECTS`', whose one innermost value is `inner`. */
function valueOf(type: TypePlan, inner: SerializableRuntimeValue): SerializableRuntimeValue {
  if (type.kind === "list") return listOf(inner);
  if (type.kind === "set") return { kind: "set", items: [inner] };
  if (type.kind !== "object") return inner;
  const { name, type: part } = type.properties[0]!;
  return { kind: "object", properties: [{ name, value: valueOf(part, inner) }] };
}

test("a check on what a step, a method or a store goes on from, or adds to, runs on it", () => {
  const wrong = OBJECTS.flatMap(([line, before, type, said, after]) => {
    const bare = line.replace(/[«»]/gu, "");
    const script = `function pick { return 0 }
function more { return set[2] }
function f(v) {
${before}
${bare}
${after === undefined ? "" : `say toJson(${after})`}
}
f(a)
exit`;
    const plan = planByCall(
      script,
      { counts: { f: 2 }, kinds: { "f(a)": 1 }, checks: { [line]: [STRING, type] } },
      ["a"],
    );
    return (["release", "debug"] as const).flatMap((form) => {
      const play = (a: SerializableRuntimeValue) => {
        const session = emittedSession(plan, form, { globals: { a } });
        const texts = saidTexts(session.run().events);
        const { failure } = session.view();
        return failure === null
          ? texts
          : [...texts, failure.code, markedLine(script, failure.span)];
      };
      const played = [play(valueOf(type, 7)), play(valueOf(type, "x"))];
      const right = [[said], ["TSR058", line]];
      return JSON.stringify(played) === JSON.stringify(right) ? [] : [[line, form, played]];
    });
  });
  assert.deepEqual(wrong, []);
});

/** A method's receiver and what a `+=` reads, whose place `g` replaces: the statement, `a` around it, what `g` gives. */
const REPLACED: readonly (readonly [line: string, around: string, given: string])[] = [
  ["«a.b».add(g())", "{b: IT}", "2"],
  ["«a».add(g())", "IT", "2"],
  ["«a[0]».add(g())", "[IT]", "2"],
  ["a.b = «a.b».union(g())", "{b: IT}", "[2]"],
  ["«a.b» += g()", "{b: IT}", "[2]"],
  ["«a» += g()", "IT", "[2]"],
  ["«a[0]» += g()", "[IT]", "[2]"],
];

test("a check is of the value a method uses once its arguments ran, and of the one a += reads before", () => {
  const played = REPLACED.map(([line, around, given]) => {
    const place = /«(.*)»/u.exec(line)![1]!;
    return [
      ["[1]", "[5]"],
      ['["x"]', "[5]"],
      ["[1]", '["x"]'],
    ].map(([first, last]) => {
      const script = `let a = ${around.replace("IT", first!)}
function g {
  ${place} = ${last}
  say "g", instant
  return ${given}
}
function f {
  ${line.replace(/[«»]/gu, "")}
  say toJson(${place}), instant
}
f()
exit`;
      const session = emittedSession(
        planByCall(script, { counts: { f: 1 }, kinds: { "f()": 0 }, checks: { [line]: [LIST] } }),
      );
      const texts = saidTexts(session.run().events);
      const { failure } = session.view();
      return failure === null ? texts : [...texts, failure.code, markedLine(script, failure.span)];
    });
  });
  assert.deepEqual(
    played,
    REPLACED.map(([line]) =>
      line.includes("+=")
        ? [
            ["g", "[1,2]"],
            ["TSR058", line],
            ["g", "[1,2]"],
          ]
        : [
            ["g", "[5,2]"],
            ["g", "[5,2]"],
            ["g", "TSR058", line],
          ],
    ),
  );
});

test("a plan with a check that no code of its instruction runs is refused by name", () => {
  const plan = planByCall("function f(a) {\n  say max(a, 2)\n}\nf(1)\nexit", {
    counts: { f: 1 },
    kinds: { "f(1)": 0 },
    // (a called name is no value, so nothing reads it past a check)
    checks: { "«max»(a, 2)": [INTEGER] },
  });
  assert.throws(
    () => generateJavaScript(plan),
    (error) => error instanceof GenerationRefused && error.form === "instruction:say:check",
  );
});

const record = (v: TypePlan): TypePlan => ({
  kind: "object",
  properties: [
    { name: "v", type: v },
    { name: "w", type: INTEGER },
  ],
});
/** A `fromJson` whose first kind of call reads a whole number at `v` and whose second reads a text there. */
const reads = (read: string, body = `  let y = ${read}`): Row => ({
  script: `function slow(v) {
  wait 1 s
  return v
}
function f(text, d) {
${body}
  wait 1 s
  say "\${y.v} \${y.w}", instant
}
f(a, { v: 7, w: 1 })
f(a, { v: "none", w: 2 })
wait 9 s
exit`,
  counts: { f: 2 },
  kinds: { "f(a, { v: 7, w: 1 })": 0, 'f(a, { v: "none", w: 2 })': 1 },
  readers: { [read]: [record(INTEGER), record(STRING)] },
  // (a part that fits its call's type is read, and one that does not, or is not there, is that call's default's)
  plays: [
    [{ a: '{ "v": 5 }' }, ["5 1", "none 2"]],
    [{ a: '{ "v": "ok", "w": 3 }' }, ["7 3", "ok 3"]],
    [{ a: "[]" }, ["7 1", "none 2"]],
  ],
});
/** Each way a `fromJson` with a default runs: as one expression, its default after a wait, and with files. */
const READS: Readonly<Record<string, Row>> = {
  "in one expression": reads("fromJson(text, files: false, default: d)"),
  "with a default that waits": reads("fromJson(text, files: false, default: slow(d))"),
  "with files, in a block after the function returned": {
    ...reads("fromJson(text, default: d)"),
    script: `function f(text, d) {
  timer async hidden 1 s {
    let y = fromJson(text, default: d)
    wait 1 s
    say "\${y.v} \${y.w}", instant
  }
}
f(a, { v: 7, w: 1 })
f(a, { v: "none", w: 2 })
wait 9 s
exit`,
  },
};

test("a fromJson reads by its call's type and takes what misfits from its call's default", async () => {
  assert.deepEqual(await wrongPlays(READS), []);
});

/** A function whose block checks `w` for each kind of its call: the first a whole number, the others `others`. */
const GROUPS = (others: readonly (TypePlan | null)[]): Row => ({
  script: `function g(v) {
  let y = v
  say "\${y}", instant
}
function f(w) {
  timer async hidden 1 s {
    wait 1 s
    g(w)
    let z = fromJson("5", default: 0)
    say "\${z}", instant
  }
}
f(a)
wait 9 s
exit`,
  counts: { g: 3, f: 3 },
  kinds: { "g(w)": [0, 1, 2], "f(a)": 1 },
  checks: { "let y = «v»": [INTEGER, ...others] },
  readers: { 'fromJson("5", default: 0)': [INTEGER] },
  plays: [],
});

test("a kind of call that needs no check takes any value, and one that no group names stops there", async () => {
  const wrong = await wrongPlays({
    "no check": {
      ...GROUPS([null]),
      plays: [[{ a: "any" }, ["any"], ["TSR102", 'let z = «fromJson("5", default: 0)»']]],
    },
    "no group": { ...GROUPS([]), plays: [[{ a: 4 }, [], ["TSR102", "let y = «v»"]]] },
  });
  assert.deepEqual(wrong, []);
});

test("a save whose creator holds no kind of its call stops at the first check by it", async () => {
  const { script, ...given } = GROUPS([null, STRING]);
  const plan = planByCall(script, given, ["a"]);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, { seed: 7, globals: { a: "any" } });
  session.run();
  const save = session.exportSave();
  const endings = [undefined, null, "0", "1", 0.5, 3].map((callKind) => {
    const edited = rewrittenSave(save, (state) => {
      // EVIDENCE: test fixture: the script's one timer is the save's one background action.
      const [action] = state.backgroundActions as [{ timer: Record<string, unknown> }];
      assert.equal(action.timer.callKind, 1);
      action.timer.callKind = callKind;
    });
    const restored = restoreGeneratedSession(build, edited);
    for (const nowMs of [1_000, 2_000]) {
      restored.observeTime(nowMs, []);
      restored.run();
    }
    return restored.view().failure?.code;
  });
  assert.deepEqual(
    endings,
    endings.map(() => "TSR102"),
  );
});
