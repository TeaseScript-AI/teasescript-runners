import assert from "node:assert/strict";
import test from "node:test";
import { memoryBackend } from "../../player/persistence/player-data/backend.js";
import { buildAuthority } from "../../player/persistence/player-data/build-authority.js";
import {
  keepCandidate,
  Refused,
  stageCandidate,
  valueCandidate,
} from "../../player/persistence/player-data/candidate.js";
import type { Payload, Receipt } from "../../player/persistence/player-data/contract.js";
import {
  type Lifetime,
  PlayerData,
  type Scope,
  STORES,
} from "../../player/persistence/player-data/database.js";
import type { GeneratedPlayerRunner } from "../../player/runtime/generated-runner.js";
import { generatedBuildOf, heldBuildOf, saveOf } from "../helpers/player/generated-builds.js";

/*
 * One run kept whole under the Tease's ownership (#5456, design v3 "Ownership"; #5448's two-tab witnesses): the
 * epoch a tab claims and the base revision of its appends are compared in each write's own transaction. Each case's
 * expected answer is in `cases.md` of the build's evidence, written before the prototype ran.
 */

const STEPS = 3;
const SCRIPT = `${Array.from({ length: STEPS }, (_, step) => `let a${step} = askChoice "Left", "Right"`).join("\n")}\nexit\n`;
const NO_MARKS = { editedWhileDebugging: null, rewoundWhileDebugging: null };
const SCOPE: Scope = { player: "local", tease: "tease", room: "normal" };
const REFERENCE = "captured-media:12345678-1234-4234-8234-123456789abc:1";

/** A run's point after each answer: its save and every event so far, as text. */
interface Point {
  readonly save: string;
  readonly events: readonly string[];
}

/** The events of answering the ask `runner` waits at with `option`, and of running on to the next. */
function answer(runner: GeneratedPlayerRunner, option: number): readonly unknown[] {
  const action = runner.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  const { events } = runner.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: action.interactionKind,
    payload: { kind: "selectedOption", optionIndex: option },
  });
  return [...events, ...runner.run().events];
}

/** The build's authority and two runs that answer differently: point `n` is a run after `n` answers. */
async function runs() {
  const build = generatedBuildOf(SCRIPT);
  const held = await heldBuildOf(build);
  const authority = buildAuthority(build.plan, build.table, async () => null);
  const run = (option: number): readonly Point[] => {
    const runner = held.fresh({});
    const events = runner.run().events.map((event) => JSON.stringify(event));
    const points: Point[] = [{ save: saveOf(runner), events: [...events] }];
    for (let step = 0; step < STEPS - 1; step += 1) {
      events.push(...answer(runner, option).map((event) => JSON.stringify(event)));
      points.push({ save: saveOf(runner), events: [...events] });
    }
    return points;
  };
  return { authority, a: run(0), b: run(1) };
}

async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Refused) return error.refusal;
    throw error;
  }
  return "committed";
}

/** A tab's frame lifetime over `data`: it claims the Tease, then starts, continues and appends as the frame does. */
function tabOf(data: PlayerData, authority: Awaited<ReturnType<typeof runs>>["authority"]) {
  let lifetime: Lifetime = { id: "unclaimed", epoch: 0 };
  let base: number | null = null;
  let kept = 0;
  let next = 0;
  // The saved values are not this file's matter: its keeps change none.
  const keep = async (payload: Omit<Payload<"keep">, "operationId" | "changed">) => {
    const operationId = `op-${(next += 1)}-${lifetime.id}`;
    const candidate = keepCandidate({ ...payload, operationId, changed: [] }, authority);
    await candidate.checked;
    return () =>
      data.keep(SCOPE, lifetime, operationId, authority.identity, candidate).then((receipt) => {
        base = receipt.keptRevision;
        kept = payload.from + payload.events.length;
        return receipt;
      });
  };
  return {
    get lifetime() {
      return lifetime;
    },
    async claim(id: string) {
      lifetime = { id, epoch: await data.claim(SCOPE) };
    },
    /** Reads the kept session as Continue does. */
    async continue() {
      const read = await data.readSession(SCOPE);
      base = read.keptRevision;
      kept = read.selection?.events.length ?? 0;
    },
    /** A prepared Start keep of `point`, committed when called. */
    start: (point: Point) =>
      keep({
        kind: "start",
        from: 0,
        base: null,
        identity: authority.identity,
        save: point.save,
        events: point.events,
        marks: NO_MARKS,
        recording: null,
        files: [],
      }),
    /** A prepared append of `point`'s events past the kept ones, on this lifetime's base. */
    append: (point: Point, events = point.events.slice(kept)) =>
      keep({
        kind: "append",
        from: kept,
        base,
        identity: null,
        save: point.save,
        events,
        marks: NO_MARKS,
        recording: null,
        files: [],
      }),
  };
}

async function setUp() {
  const { authority, a, b } = await runs();
  const data = new PlayerData(memoryBackend(STORES));
  const [tabA, tabB] = [tabOf(data, authority), tabOf(data, authority)];
  await tabA.claim("A");
  return { data, a, b, tabA, tabB };
}

/** The kept session's events and kept revision. */
async function kept(data: PlayerData) {
  const read = await data.readSession(SCOPE);
  return { events: read.selection?.events ?? null, revision: read.keptRevision };
}

const run = async (prepared: Promise<() => Promise<Receipt>>) => outcome((await prepared)());

test("a keep whose transaction began before the claim commits, the new tab continues from it, and the old tab's next keep is fenced", async () => {
  const { data, a, tabA, tabB } = await setUp();
  assert.equal(await run(tabA.start(a[0]!)), "committed");
  const draining = (await tabA.append(a[1]!))();
  await tabB.claim("B");
  assert.equal(await outcome(draining), "committed");
  await tabB.continue();
  assert.deepEqual((await kept(data)).events, a[1]!.events);
  assert.equal(await run(tabB.append(a[2]!)), "committed");
  assert.equal(await run(tabA.append(a[2]!)), "superseded");
  assert.deepEqual((await kept(data)).events, a[2]!.events);
});

test("every write of the retired epoch is fenced and changes nothing, one prepared before the claim and one on the same save included; reads are answered", async () => {
  const { data, a, b, tabA, tabB } = await setUp();
  assert.equal(await run(tabA.start(a[1]!)), "committed");
  // Prepared before the claim and tried after it, while its base is still the selected revision.
  const inFlight = await tabA.append(a[2]!);
  await tabB.claim("B");
  assert.equal(await outcome(inFlight()), "superseded");
  // One state reached by different answers: the new tab's events stay (#5448's witness).
  assert.equal(await run(tabB.start({ save: a[1]!.save, events: b[1]!.events })), "committed");
  const before = await kept(data);
  const values = await data.readValues(SCOPE, "A");
  const old: Lifetime = tabA.lifetime;
  const record = {
    reference: REFERENCE,
    kind: "image" as const,
    mimeType: "image/png",
    size: 3,
    data: new Blob(["png"], { type: "image/png" }),
  };
  const writes: [string, () => Promise<Receipt>][] = [
    ["the same save, no new event", await tabA.append(a[1]!, [])],
    ["late keep", await tabA.append(a[2]!)],
    [
      "discard",
      async () =>
        data.discard(SCOPE, old, "discard", "d", (await data.revisions(SCOPE)).keptRevision),
    ],
    [
      "value",
      async () =>
        data.editValue(
          SCOPE,
          old,
          "value",
          valueCandidate({
            operationId: "value",
            key: "k",
            value: '{"v":1,"value":1}',
            expected: null,
            files: [],
          }),
        ),
    ],
    [
      "stage",
      async () =>
        data.stage(SCOPE, old, "stage", await stageCandidate({ operationId: "stage", record })),
    ],
    ["release", () => data.release(SCOPE, old, "release", REFERENCE, "d")],
  ];
  for (const [label, write] of writes) assert.equal(await outcome(write()), "superseded", label);
  assert.deepEqual(await kept(data), before);
  assert.deepEqual(before.events, b[1]!.events);
  assert.deepEqual(await data.readValues(SCOPE, "A"), values);
  assert.equal(await data.readFile(SCOPE, "A", REFERENCE), null);
});
