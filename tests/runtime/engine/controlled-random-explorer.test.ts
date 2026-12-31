import assert from "node:assert/strict";
import baseTest from "node:test";

import { randomDrawAlternatives } from "../../../src/runtime/random/random-alternatives.js";
import {
  replayRandomChoices,
  type RandomChoiceReceipt,
  type RandomDrawKind,
  type RandomDrawView,
  type RandomControlOptions,
  type RandomOutcome,
} from "../../../src/runtime/random/random-control.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession as RuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { debugBuild } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * An explorer of random branches through a session of the debug form's generated code
 * (docs/runtime/DEBUGGING.md#controlled-randomness): it pauses at the draws it branches on (`mayPause`), tries the natural result and every alternative on a fork each, and keeps each
 * path as the outcomes it chose, which replay with replayRandomChoices.
 */

const builds = new Map<string, ReturnType<typeof debugBuild>>();

/** A fresh session of `source`'s debug build, built once, under `control`, which may pause at a draw. */
async function controlled(
  source: string,
  control: RandomControlOptions,
  fresh: FreshRuntimeOptions = {},
): Promise<RuntimeSession> {
  if (!builds.has(source)) builds.set(source, debugBuild(source));
  return createFreshGeneratedSession(await builds.get(source)!, fresh, undefined, {
    randomControl: { mayPause: true, ...control },
  });
}

const BRANCHES = [
  'let items = ["a", "b", "c"]',
  "if chance(25) {",
  '  say "hit"',
  "}",
  "let roll = randomInteger(1..=3)",
  'say "roll ${roll}"',
  'say "pick ${items.random()}"',
  "items.shuffle()",
  'say items.join(" ")',
  "exit",
].join("\n");

interface Path {
  readonly said: readonly string[];
  readonly choices: readonly RandomChoiceReceipt[];
}

function advance(session: RuntimeSession, said: string[], choices: RandomChoiceReceipt[]): void {
  for (let rounds = 0; rounds < 100; rounds += 1) {
    const ran = session.run();
    said.push(...ran.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])));
    choices.push(...(ran.randomChoices ?? []));
    if (session.view().randomDraw !== null) return;
    if (session.view().status !== "waiting") return;
    const observed = session.observeTime(session.view().currentSessionTimeMs + 60_000);
    said.push(...observed.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])));
  }
}

/** Every path through the draws the filter selects: natural first, then each alternative, on forks. */
function explore(root: RuntimeSession): Path[] {
  const paths: Path[] = [];
  const pending: { session: RuntimeSession; said: string[]; choices: RandomChoiceReceipt[] }[] = [
    { session: root, said: [], choices: [] },
  ];
  while (pending.length > 0) {
    const { session, said, choices } = pending.pop()!;
    advance(session, said, choices);
    const draw = session.view().randomDraw;
    if (draw === null) {
      paths.push({ said, choices });
      continue;
    }
    const { alternatives, complete } = randomDrawAlternatives(draw);
    assert.ok(complete, `${draw.kind} is finite here`);
    for (const outcome of ["natural" as const, ...alternatives]) {
      const branch = session.fork();
      const resumed = branch.resumeRandomDraw({ drawId: draw.drawId, outcome });
      assert.equal(resumed.outcome.kind, "resolved");
      const branchSaid = [
        ...said,
        ...resumed.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      ];
      pending.push({
        session: branch,
        said: branchSaid,
        choices: [...choices, ...(resumed.randomChoices ?? [])],
      });
    }
  }
  return paths;
}

test("forks at paused draws reach every combination of outcomes, and each path replays from its choices", async () => {
  const paths = explore(await controlled(BRANCHES, {}, { seed: 5 }));
  // chance: 2, randomInteger: 3, items.random(): 3, shuffle of 3: 6.
  assert.equal(paths.length, 2 * 3 * 3 * 6);
  const endings = new Set(paths.map((path) => path.said.join(" | ")));
  assert.equal(endings.size, paths.length, "every path says something different");
  assert.ok(paths.some((path) => path.said.includes("hit")));
  assert.ok(paths.some((path) => !path.said.includes("hit")));
  for (const roll of [1, 2, 3]) assert.ok(paths.some((path) => path.said.includes(`roll ${roll}`)));
  // A path is its chosen outcomes: replaying them with the same seed says the same.
  for (const path of paths.slice(0, 12)) {
    const replayed = await controlled(BRANCHES, replayRandomChoices(path.choices), { seed: 5 });
    const said: string[] = [];
    const chosen: RandomChoiceReceipt[] = [];
    advance(replayed, said, chosen);
    assert.deepEqual(said, path.said);
    assert.deepEqual(chosen, path.choices);
  }
});

test("a decision callback leaves cosmetic draws natural and branches only at the sites it targets", async () => {
  const source = [
    'let mood = ["calm", "bright", "dark"].random()',
    "let roll = randomInteger(1..=6)",
    "if chance(10) {",
    '  say "rare"',
    "} else {",
    '  say "common"',
    "}",
    "exit",
  ].join("\n");
  let decided = 0;
  const session = await controlled(
    source,
    {
      filter: { kinds: ["chance"] },
      decide: () => {
        decided += 1;
        return { kind: "suspend" };
      },
    },
    { seed: 9 },
  );
  const paths = explore(session);
  assert.deepEqual(paths.map((path) => path.said).sort(), [["common"], ["rare"]]);
  assert.equal(decided, 1, "only the targeted draw reached the callback");
});

/** A session of `source` paused at its first draw of `kind`, and that draw. */
async function pausedAt(source: string, kind: RandomDrawKind) {
  const session = await controlled(source, { filter: { kinds: [kind] } });
  session.run();
  const draw = session.view().randomDraw;
  assert.ok(draw !== null && draw.kind === kind);
  return { session, draw };
}

async function pausedDraw(source: string, kind: RandomDrawKind): Promise<RandomDrawView> {
  return (await pausedAt(source, kind)).draw;
}

/** A fork of the paused session resumes its draw with `outcome`. */
function assertAdmitted(
  paused: Awaited<ReturnType<typeof pausedAt>>,
  outcome: RandomOutcome,
): void {
  assert.equal(
    paused.session.fork().resumeRandomDraw({ drawId: paused.draw.drawId, outcome }).outcome.kind,
    "resolved",
    JSON.stringify(outcome),
  );
}

test("alternatives are outcomes the draw admits, complete only for a finite support", async () => {
  const cases: [string, RandomDrawKind, boolean][] = [
    ["let x = random()\nexit", "random", false],
    ["let x = chance(0)\nexit", "chance", true],
    ["let x = chance(40)\nexit", "chance", true],
    ["let x = randomInteger(1..=4)\nexit", "randomInteger", true],
    ["let x = randomInteger(1..=1000)\nexit", "randomInteger", false],
    ['let x = randomWeighted(dict{ "a": 1, "b": 0, "c": 2 })\nexit', "randomWeighted", true],
    ["let x = randomNormal(5, 0)\nexit", "randomNormal", true],
    ["let x = randomNormal(5, 2)\nexit", "randomNormal", false],
    ["let x = randomBeta(2, 3)\nexit", "randomBeta", false],
    ["let x = randomPert(1, 1, 1)\nexit", "randomPert", true],
    ["let x = randomPert(1, 2, 4)\nexit", "randomPert", false],
    ["let xs = [1, 2, 3, 4]\nxs.shuffle()\nexit", "shuffle", false],
    ["let xs = [1, 2, 3]\nxs.shuffle()\nexit", "shuffle", true],
  ];
  const draws = new Map<string, RandomDrawView>();
  for (const [source, kind, complete] of cases) {
    const paused = await pausedAt(source, kind);
    const { draw } = paused;
    draws.set(source, draw);
    const found = randomDrawAlternatives(draw);
    assert.equal(found.complete, complete, source);
    const keys = found.alternatives.map((outcome) => JSON.stringify(outcome));
    assert.equal(new Set(keys).size, keys.length, `${source}: distinct`);
    assert.ok(!keys.includes(JSON.stringify(draw.natural)), `${source}: natural left out`);
    for (const outcome of found.alternatives) assertAdmitted(paused, outcome);
  }
  const weighted = randomDrawAlternatives(
    draws.get('let x = randomWeighted(dict{ "a": 1, "b": 0, "c": 2 })\nexit')!,
  );
  assert.ok(
    weighted.alternatives.every((outcome) => outcome.kind === "index" && outcome.index !== 1),
    "weight 0 is never an alternative",
  );
  assert.equal(
    randomDrawAlternatives(draws.get("let xs = [1, 2, 3, 4]\nxs.shuffle()\nexit")!, 100).complete,
    true,
  );
  assert.throws(() => randomDrawAlternatives(draws.get("let x = random()\nexit")!, -1), RangeError);
});

test("alternatives respect a limit of 0 and list a narrow interval completely", async () => {
  const chance = randomDrawAlternatives(await pausedDraw("let x = chance(40)\nexit", "chance"), 0);
  assert.deepEqual(chance, { alternatives: [], complete: false });
  // 1 and the next representable number are the whole support of this PERT.
  const narrow = await pausedAt("let x = randomPert(1, 1, 1.0000000000000002)\nexit", "randomPert");
  const found = randomDrawAlternatives(narrow.draw);
  assert.equal(found.complete, true);
  assert.equal(found.alternatives.length, 1);
  for (const outcome of found.alternatives) assertAdmitted(narrow, outcome);
  const subnormal = randomDrawAlternatives(
    await pausedDraw("let x = randomPert(0, 0, 5e-324)\nexit", "randomPert"),
  );
  assert.equal(subnormal.complete, true);
});
