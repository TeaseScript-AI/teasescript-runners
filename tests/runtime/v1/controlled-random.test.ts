import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  listRandomSites,
  type PausableRandomControlOptions,
  RandomDecisionError,
  type RandomDecision,
  type RandomOutcome,
} from "../../../src/runtime/random/random-control.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { RuntimeBuiltinFunction } from "../../../src/runtime/values/builtin-calls.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { saidTexts } from "../../helpers/type-core/emitted-build.js";
import { debugBuild } from "../../helpers/value-trace/trace-parity.js";
import { RuntimeDebugContext } from "../../../src/runtime/debug/debug-trace.js";
import { RuntimeSessionError } from "../../../src/runtime/errors.js";
import { skipping } from "../../helpers/core-refusals.js";
import { factsOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// A host's random control at a session of generated code (docs/runtime/DEBUGGING.md#controlled-randomness): the sites
// it lists, and how a decision it gives is read. Choices, receipts, filters and pauses at each place are
// `tests/runtime/chain/chosen-outcomes*` and `paused-*`'s; a session not yet started, `unstarted-pause`'s.

const IMMEDIATE = { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 } as const;

/**
 * A fresh session of `source`'s build under `randomControl`: the debug form, whose author's draws may pause, when
 * `pausing`, else the release form. Its builtins are `builtins`, also declared to the compiler.
 */
async function controlled(
  source: string,
  randomControl: PausableRandomControlOptions,
  {
    builtins = {},
    pausing = false,
    warnings = [],
  }: {
    builtins?: Record<string, RuntimeBuiltinFunction>;
    pausing?: boolean;
    warnings?: readonly string[];
  } = {},
) {
  const plan = compileValidPlan(source, { builtins: Object.keys(builtins) }, warnings);
  const build = pausing ? await debugBuild(plan) : await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, IMMEDIATE, builtins, {
    randomControl: pausing ? { mayPause: true, ...randomControl } : randomControl,
  });
  return { plan, build, session };
}

/** A decision that gives `outcome`, whatever the draw. */
const choose = (outcome: RandomOutcome) => () => ({ kind: "choose", outcome }) as const;

test("every paused draw names a site that listRandomSites lists, counted from 1", async () => {
  const source = "let x = randomInteger(1..=6) + randomInteger(1..=6)\nexit";
  const { plan, session } = await controlled(source, {}, { pausing: true });
  const sites = listRandomSites(factsOf(plan));
  assert.deepEqual(
    sites.map((site) => site.id),
    ["main.tease:1:9", "main.tease:1:32"],
    "two draws on one line are two sites",
  );
  const paused: string[] = [];
  session.run();
  for (let draw = session.view().randomDraw; draw !== null; draw = session.view().randomDraw) {
    const site = sites.find((each) => each.id === draw!.site);
    assert.ok(site?.kinds.includes(draw.kind) === true, `${draw.site} lists ${draw.kind}`);
    paused.push(draw.site);
    session.resumeRandomDraw({ drawId: draw.drawId, outcome: "natural" });
    session.run();
  }
  assert.deepEqual(paused, ["main.tease:1:9", "main.tease:1:32"]);
});

test("a site ends where its draw's source ends, so a host can mark the draw", () => {
  const source =
    "let items = [1, 2]\nlet x = randomInteger(1..=6) + items.random\nlet y = chance(\n  25\n)\nexit";
  const lines = source.split("\n");
  const marked = listRandomSites(factsOf(compileValidPlan(source))).map((site) =>
    site.line === site.endLine
      ? lines[site.line - 1]!.slice(site.column - 1, site.endColumn - 1)
      : `${lines[site.line - 1]!.slice(site.column - 1)}…${lines[site.endLine - 1]!.slice(0, site.endColumn - 1)}`,
  );
  assert.deepEqual(marked, ["randomInteger(1..=6)", "items.random", "chance(…)"]);
});

test("a written place lists the draws that reach it, but writing a field named random is no draw", async () => {
  // Reading `rows.random` to reach the element draws; writing `o.random` reads no list. (Deliberate change on #990: the
  // write was listed as a site that never draws.)
  const { plan, session } = await controlled(
    "let o = { random: 0 }\no.random = 5\nlet rows = [[1, 2]]\nrows.random[0] = 3\nexit",
    {},
    { pausing: true },
  );
  assert.deepEqual(
    listRandomSites(factsOf(plan)).map((site) => `${site.id} ${site.kinds.join("+")}`),
    ["main.tease:4:1 collectionRandom"],
  );
  session.run();
  assert.equal(session.view().randomDraw?.site, "main.tease:4:1");
});

test("a restore without the builtins resumes a draw after a builtin's recorded call and refuses a new one", async () => {
  // The counter() before the draw returns its recorded result; the one after it is a new call, which a session
  // without the builtin refuses. The counter ran once, before the draw.
  let calls = 0;
  const { build, session } = await controlled(
    'say "${counter() + randomInteger(1..=6) + counter()}", instant\nexit',
    {},
    // The host function's answers come from outside the script, so `+` checks them when it runs.
    {
      builtins: { counter: () => ((calls += 1), 10) },
      pausing: true,
      warnings: ["TSV043", "TSV043"],
    },
  );
  session.run();
  const paused = session.view().randomDraw!;
  const restored = restoreGeneratedSession(build, session.exportSave());
  const resumed = restored.resumeRandomDraw({
    drawId: paused.drawId,
    outcome: { kind: "number", value: 6 },
  });
  assert.deepEqual(resumed.outcome, { kind: "resolved", forced: true });
  restored.run();
  assert.equal(restored.view().failure?.code, "TSR011");
  assert.equal(calls, 1);
});

test("a callback's invalid outcome is refused, and its exception ends the session", async () => {
  const source = "let a = randomInteger(1..=6)\nexit";
  const refused = await controlled(
    source,
    { decide: choose({ kind: "number", value: 7 }) },
    { pausing: true },
  );
  const result = refused.session.run();
  const paused = refused.session.view().randomDraw!;
  assert.equal(result.randomRefusal?.drawId, paused.drawId);
  assert.match(result.randomRefusal!.message, /1 through 6/);
  const thrown = new Error("explorer bug");
  const { session: failing } = await controlled(source, {
    decide: () => {
      throw thrown;
    },
  });
  assert.throws(
    () => failing.run(),
    (error: unknown) => error instanceof RandomDecisionError && error.cause === thrown,
  );
  assert.throws(() => failing.view(), RuntimeSessionError);
});

test("Debug's trace records a glob's chosen draw as forced, previewing the chosen file", async () => {
  const { plan, diagnostics } = compileProject([
    { path: "main.tease", source: 'call "rooms/*.tease"\nexit' },
    { path: "rooms/a.tease", source: 'say "a", instant\nend' },
    { path: "rooms/b.tease", source: 'say "b", instant\nend' },
  ]);
  assert.deepEqual(diagnostics, []);
  const build = await debugBuild(plan!);
  // The glob's random records, each as its preview and whether it was forced, under `decision`.
  const globs = (decision: RandomDecision) => {
    const debugTrace = new RuntimeDebugContext();
    const session = createFreshGeneratedSession(build, { seed: 1, ...IMMEDIATE }, undefined, {
      randomControl: { decide: () => decision },
    });
    session.run({ debugTrace });
    assert.equal(session.view().status, "halted");
    const { firstRecord, lastRecord } = debugTrace.status();
    const records: [string | null, boolean][] = [];
    for (let id = firstRecord!; id <= lastRecord!; id += 1) {
      const detail = debugTrace.record(id)?.detail;
      if (detail?.kind === "random" && detail.operation === "glob")
        records.push([debugTrace.record(id)!.preview, detail.forced]);
    }
    return records;
  };
  assert.deepEqual(globs({ kind: "natural" }), [['"rooms/a.tease"', false]]);
  assert.deepEqual(globs({ kind: "choose", outcome: { kind: "index", index: 1 } }), [
    ['"rooms/b.tease"', true],
  ]);
});

test("a list change before a paused draw in its unit warns once and changes the list once, live, restored or forked", async () => {
  const { build, session } = await controlled(
    `let items = [1, 2, 3]
let pair = [items.removeFirst(), randomInteger(1..=6), items.remove(99), items.random]
say "\${items.length}", instant
exit`,
    { filter: { kinds: ["collectionRandom"] } },
    { pausing: true },
  );
  const held = session.run();
  const draw = session.view().randomDraw!;
  assert.equal(draw.kind, "collectionRandom");
  for (const [route, resuming] of [
    ["restored", restoreGeneratedSession(build, session.exportSave())],
    ["forked", session.fork()],
    ["live", session],
  ] as const) {
    const resumed = resuming.resumeRandomDraw({ drawId: draw.drawId, outcome: "natural" });
    const events = [...held.events, ...resumed.events, ...resuming.run().events];
    assert.deepEqual(
      events.flatMap((event) => (event.kind === "developerWarning" ? [event.code] : [])),
      ["TSW002"],
      route,
    );
    assert.deepEqual(saidTexts(events), ["2"], route);
  }
});

test("an exception from reading a decision ends the operation as one from decide does", async () => {
  const thrown = new Error("explorer bug");
  const throwing = <T extends object>(value: T, field: string): T =>
    Object.defineProperty(value, field, {
      get() {
        throw thrown;
      },
    });
  // At a built-in draw and at a collection draw alike, from the decision or from its outcome.
  for (const source of ["let a = random()\nexit", "let a = [1, 2, 3].random\nexit"]) {
    for (const decide of [
      (): RandomDecision => throwing({ kind: "natural" }, "kind"),
      (): RandomDecision =>
        throwing({ kind: "choose", outcome: { kind: "index", index: 0 } }, "outcome"),
      (): RandomDecision => ({
        kind: "choose",
        outcome: throwing<RandomOutcome>({ kind: "index", index: 0 }, "kind"),
      }),
    ]) {
      const { session } = await controlled(source, { decide });
      assert.throws(
        () => session.run(),
        (error: unknown) => error instanceof RandomDecisionError && error.cause === thrown,
        source,
      );
    }
  }
});

/** `session`'s save restores on `build`. */
function restores(
  build: Parameters<typeof restoreGeneratedSession>[0],
  session: GeneratedRuntimeSession,
) {
  assert.doesNotThrow(() => restoreGeneratedSession(build, session.exportSave()));
}

test("a chosen outcome is read once, so the outcome the engine checks is the one it uses", async () => {
  let reads = 0;
  const outcome: RandomOutcome = { kind: "number", value: 0 };
  // A host object whose value changes once read: 0.5 passes the check, 7 would not.
  Object.defineProperty(outcome, "value", {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1 ? 0.5 : 7;
    },
  });
  const { build, session } = await controlled('let a = random()\nsay "${a}", instant\nexit', {
    decide: choose(outcome),
  });
  const result = session.run();
  assert.equal(reads, 1);
  assert.deepEqual(saidTexts(result.events), ["0.5"]);
  assert.deepEqual(
    result.randomChoices?.map((choice) => choice.outcome),
    [{ kind: "number", value: 0.5 }],
  );
  restores(build, session);
});

test("a chosen order is read item by item once, and only when its length fits the shuffle", async () => {
  const shuffle = "let items = [1, 2, 3]\nlet s = items.shuffle()\nexit";
  let reads = 0;
  const order = [2, 1, 0];
  // The first item reads 2 once; a later read would give 0, which would name an item twice.
  Object.defineProperty(order, 0, {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1 ? 2 : 0;
    },
  });
  const { build, session } = await controlled(shuffle, {
    decide: choose({ kind: "order", order }),
  });
  const result = session.run();
  assert.equal(reads, 1);
  assert.deepEqual(
    result.randomChoices?.map((choice) => choice.outcome),
    [{ kind: "order", order: [2, 1, 0] }],
  );
  restores(build, session);
  // An order of another length is refused on its length without reading its items, however long it claims to be.
  // The short order first: if the length rule broke, the long one would exhaust memory rather than fail here.
  for (const wrong of [[0, 1], new Array(2 ** 32 - 1)]) {
    let itemReads = 0;
    Object.defineProperty(wrong, 0, {
      enumerable: true,
      get() {
        itemReads += 1;
        return 0;
      },
    });
    const { session: refused } = await controlled(
      shuffle,
      { decide: choose({ kind: "order", order: wrong }) },
      { pausing: true },
    );
    assert.match(refused.run().randomRefusal?.message ?? "", /an order of all 3 items/);
    assert.equal(itemReads, 0);
  }
});

test("a chosen outcome's keys are counted only after the fields its kind holds pass", async () => {
  let keyLists = 0;
  const counted = (target: Record<string, unknown>) =>
    new Proxy<Record<string, unknown>>(target, {
      ownKeys(current) {
        keyLists += 1;
        return Reflect.ownKeys(current);
      },
    });
  // The refusal or the chosen outcome the session took for `chosen`.
  const decide = async (chosen: Record<string, unknown>) => {
    const { session } = await controlled(
      "let a = random()\nexit",
      { decide: choose(/* EVIDENCE: fixture: a host's outcome object. */ chosen as RandomOutcome) },
      { pausing: true },
    );
    const run = session.run();
    return run.randomRefusal?.message ?? run.randomChoices?.[0]?.outcome;
  };
  // An object whose key list could be as long as a typed array's; only its `kind` is read before it is refused.
  assert.match(String(await decide(counted({}))), /random\(\) takes a number/);
  assert.equal(keyLists, 0);
  // Once the fields pass, the keys are counted, once, and an extra key is refused.
  assert.deepEqual(await decide(counted({ kind: "number", value: 0.5 })), {
    kind: "number",
    value: 0.5,
  });
  assert.equal(keyLists, 1);
  assert.equal(
    await decide({ kind: "number", value: 0.5, extra: 1 }),
    "An outcome holds only its kind and its value, index, or order.",
  );
  // A kind the draw does not take is refused without reading the field it would hold.
  let valueReads = 0;
  const boolean = Object.defineProperty({ kind: "boolean" }, "value", {
    enumerable: true,
    get() {
      valueReads += 1;
      return true;
    },
  });
  assert.match(String(await decide(boolean)), /random\(\) takes a number/);
  assert.equal(valueReads, 0);
});
