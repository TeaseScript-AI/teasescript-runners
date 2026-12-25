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
    plays: [[{ a: 4, b: "ok" }, ["4", "ok", "4"]]],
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
    plays: [[{ a: "ok" }, ["cue ok", "timer ok", "end ok"]]],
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

/** What `script` says in one play, then the code and the marked line it stops at. */
function playedOnce(
  script: string,
  given: KindsOfCall,
  globals: Globals = {},
  form: "release" | "debug" = "release",
): readonly string[] {
  const plan = planByCall(script, given, Object.keys(globals));
  const session = emittedSession(plan, form, { globals });
  const texts = saidTexts(session.run().events);
  const { failure } = session.view();
  return failure === null ? texts : [...texts, failure.code, markedLine(script, failure.span)];
}

/** Each value whose check the generator writes in a way of its own. */
const WRITTEN: readonly (KindsOfCall & {
  readonly script: string;
  readonly plays: readonly (readonly [globals: Globals, played: readonly string[]])[];
})[] = [
  // (an operand whose value, once found, would leave its operator's block)
  {
    script: `function f(v) {
  let y = (v otherwise 2) otherwise 1
  say "\${y}", instant
}
f(a)
exit`,
    counts: { f: 2 },
    kinds: { "f(a)": 0 },
    checks: { "let y = («v otherwise 2»)": [INTEGER, STRING] },
    plays: [
      [{ a: 4 }, ["4"]],
      [{ a: "no" }, ["TSR058", "let y = («v otherwise 2») otherwise 1"]],
    ],
  },
  // (a literal among a list's, a call's and a query's)
  {
    script: `function f(way) {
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
      [{ a: 0 }, ["TSR058", 'let l = [1, «"two"»]']],
      [{ a: 1 }, ["TSR058", "let n = max(2, «3»)"]],
      [{ a: 2 }, ["TSR058", 'let found = findScripts(where: "part" > «4»)']],
    ],
  },
  // (a list joined with one that a call makes: the read before it, and the sum)
  {
    script: `function more(v) {
  return [v]
}
function left(l) {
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
      [{ a: listOf("no"), b: 6 }, ["TSR058", "l = «l» + more(5)"]],
      [{ a: listOf(4), b: "no" }, ["[4,5]", "TSR058", "l = «l + more(v)»"]],
    ],
  },
];

test("a check chosen by the call runs on its value in each form the generator writes", () => {
  for (const { script, plays, ...given } of WRITTEN)
    for (const [globals, played] of plays)
      for (const form of ["release", "debug"] as const)
        assert.deepEqual(playedOnce(script, given, globals, form), played);
});

const listsOf = (element: TypePlan): TypePlan => ({ kind: "list", element });
const objectOf = (name: string, type: TypePlan): TypePlan => ({
  kind: "object",
  properties: [{ name, type }],
});
/** A script's one function `f`, with one kind of call, which checks the value marked in `line`. */
const checking = (line: string, type: TypePlan): KindsOfCall => ({
  counts: { f: 1 },
  kinds: { "f()": 0 },
  checks: { [line]: [type] },
});

/**
 * What an index, a method and a store go on from, and what a `+=` reads: the statement, `a` before it, the type, and `a`
 * after it. `ONE` is 7, or a text, which the type refuses.
 */
const OBJECTS: readonly (readonly [line: string, before: string, type: TypePlan, after: string])[] =
  [
    ["a = «a»[pick() + 0]", "[ONE]", LIST, "7"],
    ["a = «a.b»[i.removeAt(0)]", "{b: [ONE]}", LIST, "7"],
    ["«a.b».add(2)", "{b: [ONE]}", LIST, '{"b":[7,2]}'],
    ["«a».n = pick()", "{n: ONE}", objectOf("n", INTEGER), '{"n":0}'],
    ["«a.n» += 5", "{n: ONE}", INTEGER, '{"n":12}'],
  ];

test("a check on what a step, a method or a store goes on from, or adds to, runs on it", () => {
  for (const [line, before, type, after] of OBJECTS)
    for (const form of ["release", "debug"] as const) {
      const play = (one: string) => {
        const script = `let i = [0]
let a = ${before.replace("ONE", one)}
function pick { return 0 }
function f {
  ${line.replace(/[«»]/gu, "")}
  say toJson(a), instant
}
f()
exit`;
        return playedOnce(script, checking(line, type), {}, form);
      };
      assert.deepEqual([play("7"), play('"x"')], [[after], ["TSR058", line]]);
    }
});

/**
 * What a method or a store is used on, or a `+=` reads, while `g`, which an argument, a key or the right side calls,
 * replaces a value of its path: the statement, `a` before it, what `g` does and gives, the type, `a` after it, and which
 * of the two values the check is of. `IT` is `[1]` before `g` runs and `[5]` after, or holds a text in one of the two.
 */
const REPLACED: readonly (readonly [
  line: string,
  before: string,
  change: string,
  given: string,
  type: TypePlan,
  after: string,
  looks: "before" | "after" | "both",
])[] = [
  ["«a.b».add(g())", "{b: IT}", "a.b = IT", "2", LIST, '{"b":[5,2]}', "after"],
  ["«a».add(g())", "IT", "a = IT", "2", LIST, "[5,2]", "after"],
  ["«a[0]».add(g())", "[IT]", "a[0] = IT", "2", LIST, "[[5,2]]", "after"],
  ["a.b = «a.b».union(g())", "{b: IT}", "a.b = IT", "[2]", LIST, '{"b":[5,2]}', "after"],
  ["«a.b» += g()", "{b: IT}", "a.b = IT", "[2]", LIST, '{"b":[1,2]}', "before"],
  ["«a»[0][0].add(g())", "[[IT]]", "a = [[IT]]", "2", listsOf(listsOf(LIST)), "[[[5,2]]]", "both"],
  ["«a»[0][g()].add(2)", "[[IT]]", "a = [[IT]]", "0", listsOf(listsOf(LIST)), "[[[5,2]]]", "both"],
  ["«a».b[0] = g()", "{b: IT}", "a = {b: IT}", "2", objectOf("b", LIST), '{"b":[2]}', "both"],
  ["«a».b += g()", "{b: IT}", "a = {b: IT}", "[2]", objectOf("b", LIST), '{"b":[1,2]}', "both"],
  ["a.b = [«a».b[g()]]", "{b: IT}", "a = {b: IT}", "0", objectOf("b", LIST), '{"b":[5]}', "both"],
];

test("a check is of the value that is used, also where what runs in between replaces it", () => {
  for (const [line, before, change, given, type, after, looks] of REPLACED) {
    const play = (first: string, last: string) => {
      const script = `let a = ${before.replace("IT", first)}
function g {
  ${change.replace("IT", last)}
  say "g", instant
  return ${given}
}
function f {
  ${line.replace(/[«»]/gu, "")}
  say toJson(a), instant
}
f()
exit`;
      return playedOnce(script, checking(line, type));
    };
    assert.deepEqual(
      [play("[1]", "[5]"), play('["x"]', "[5]"), play("[1]", '["x"]')],
      [
        ["g", after],
        looks === "after" ? ["g", after] : ["TSR058", line],
        looks === "before" ? ["g", after] : ["g", "TSR058", line],
      ],
    );
  }
});

test("a check runs again after an argument or a key that changes the path in place, not on what the path has left", () => {
  const f = (line: string, says: string) =>
    `function f {\n  ${line.replace(/[«»]/gu, "")}\n  say toJson(${says}), instant\n}\nf()\nexit`;
  for (const [text, type, after] of [
    ["«a».b.add(a.b.add(IT) otherwise 2)", objectOf("b", LIST), '{"b":[1,3,2]}'],
    ["«a.b».add(a.b.add(IT) otherwise 2)", LIST, '{"b":[1,3,2]}'],
    ["a = «a».b[a.b.add(IT) otherwise 0]", objectOf("b", LIST), "1"],
  ] as const) {
    const play = (added: string) => {
      const line = text.replace("IT", added);
      return playedOnce(`let a = {b: [1]}\n${f(line, "a")}`, checking(line, type))[0];
    };
    assert.deepEqual([play("3"), play('"x"')], [after, "TSR058"]);
  }
  // (the path goes on from the speaker it reached, whatever `a` holds by then)
  const line = "«a».who.tags.add(g())";
  const script = `speaker vera { tags: [1] }
let a = {who: vera}
function g {
  a = 5
  return 2
}
${f(line, "vera.tags")}`;
  const object: TypePlan = { kind: "object", properties: [] };
  assert.deepEqual(playedOnce(script, checking(line, object)), ["[1,2]"]);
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
  // (a part that fits its call's type is read, and one that does not is that call's default's)
  plays: [[{ a: '{ "v": 5, "w": 3 }' }, ["5 3", "none 3"]]],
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
  const endings = [undefined, "1", 3].map((callKind) => {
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
