import assert from "node:assert/strict";
import test from "node:test";

import {
  INITIAL_LIFECYCLE,
  advanceLifecycle,
  type LifecycleAction,
  type LifecycleEvent,
  type LifecycleOutcome,
  type LifecycleState,
} from "../../player/debug/rewind-lifecycle.js";

/*
 * Debug's rewind's deciding function (`player/debug/rewind-lifecycle.ts`) over every schedule of its events to a depth,
 * each settlement arriving only after the action that awaits it, judged by an oracle written from #3040 comment 64190's
 * "Reservation and Return", ruling 83880 and decision 84435: what the Playroom does with the actions, not how the state
 * is kept.
 */

type Decide = (state: LifecycleState, event: LifecycleEvent) => LifecycleOutcome;

/** What the Playroom saw of the actions so far: each hold and seek, and what awaits a settlement. */
interface World {
  readonly state: LifecycleState;
  /**
   * Per hold: released, whether a seek's state shows, and, once its release began, whether it says a refusal and
   * whether the live session resumes after it.
   */
  readonly holds: ReadonlyMap<
    number,
    {
      readonly released: boolean;
      readonly showing: number | null;
      readonly retiring: { readonly refuse: boolean; readonly resume: boolean } | null;
    }
  >;
  /** Seeks started and not yet settled, with their hold. */
  readonly seeks: ReadonlyMap<number, number>;
  /** Holds whose release waits (`retired` awaited). */
  readonly retires: readonly number[];
  readonly sealed: boolean;
}

const START: World = {
  state: INITIAL_LIFECYCLE,
  holds: new Map(),
  seeks: new Map(),
  retires: [],
  sealed: false,
};

/** The events that can come now: the creator's, the Playroom's, and each awaited settlement. */
function events(world: World): LifecycleEvent[] {
  const all: LifecycleEvent[] = [
    { kind: "debugOn" },
    { kind: "debugOff" },
    { kind: "disposal" },
    { kind: "back", point: 0, ready: true },
    { kind: "back", point: 1, ready: false },
    { kind: "return" },
    { kind: "revoked", by: "activation" },
    { kind: "lost" },
  ];
  for (const hold of new Set(world.retires))
    for (const owns of [true, false]) all.push({ kind: "retired", hold, owns });
  for (const seek of world.seeks.keys())
    for (const [outcome, owns] of [
      ["shown", true],
      ["failed", true],
      ["gone", true],
      ["shown", false],
    ] as const)
      all.push({ kind: "sought", seek, outcome, owns });
  return all;
}

/** Applies `event` by `decide` to `world`: the next world, and each rule the outcome broke. */
function step(world: World, event: LifecycleEvent, decide: Decide) {
  const broken: string[] = [];
  const outcome = decide(world.state, event);
  const holds = new Map(world.holds);
  const seeks = new Map(world.seeks);
  let retires = [...world.retires];
  if (event.kind === "retired") retires = retires.filter((each) => each !== event.hold);
  if (event.kind === "sought") seeks.delete(event.seek);
  const kinds = outcome.actions.map((action) => action.kind);
  const settledSeek = event.kind === "sought" ? event.seek : null;
  let released: number | null = null;
  const current = () => [...holds].find(([, hold]) => !hold.released)?.[0] ?? null;
  // Return or Debug off during a release that began otherwise asks for the live session to resume after it.
  const asking = current();
  const retiring = asking === null ? null : holds.get(asking)!.retiring;
  if ((event.kind === "return" || event.kind === "debugOff") && retiring != null)
    holds.set(asking!, { ...holds.get(asking!)!, retiring: { ...retiring, resume: true } });
  for (const [index, action] of outcome.actions.entries()) {
    const later = kinds.slice(index + 1);
    if (world.sealed) broken.push("after the disposal, nothing acts");
    switch (action.kind) {
      case "hold":
        if (!world.state.debug) broken.push("a hold needs Debug on");
        if (current() !== null) broken.push("one hold at a time");
        if (event.kind !== "back" || !event.ready) broken.push("only a quiet session is held");
        if (!later.includes("seek")) broken.push("a hold seeks at once");
        holds.set(action.hold, { released: false, showing: null, retiring: null });
        break;
      case "seek": {
        const hold = holds.get(action.hold);
        if (hold === undefined || hold.released) broken.push("a seek only while its hold stands");
        else if (hold.retiring !== null) broken.push("no seek once the release began");
        if ([...seeks.values()].includes(action.hold)) broken.push("one seek at a time");
        seeks.set(action.seek, action.hold);
        break;
      }
      case "inspect": {
        const hold = current();
        if (action.seek !== settledSeek) broken.push("only a settled seek shows");
        if (hold === null) broken.push("a state shows only while its hold stands");
        else holds.set(hold, { ...holds.get(hold)!, showing: action.seek });
        break;
      }
      case "dispose":
        if (action.seek !== settledSeek) broken.push("only a settled seek is disposed");
        break;
      case "cancel":
        if (!seeks.has(action.seek) && !world.state.hold?.seek)
          broken.push("only a seek under way is cancelled");
        break;
      case "showPinned": {
        const hold = current();
        if (hold === null || holds.get(hold)!.showing === null)
          broken.push("the pinned publication shows again only where a seek's state showed");
        if (!later.includes("release"))
          broken.push("showing the pinned publication comes before the release");
        if (event.kind !== "lost") broken.push("only a stop shows the pinned publication itself");
        break;
      }
      case "retire": {
        const hold = holds.get(action.hold);
        if (hold === undefined || hold.released)
          broken.push("a release begins only while its hold stands");
        else if (hold.retiring !== null) broken.push("a hold's release begins once");
        else {
          // Return and Debug off resume; a failed first seek says why.
          const by =
            event.kind === "return" || event.kind === "debugOff"
              ? "resume"
              : event.kind === "sought" && event.owns && event.outcome !== "shown"
                ? "refuse"
                : null;
          if (by === null)
            broken.push("only Return, Debug off and a failed first seek release the live session");
          holds.set(action.hold, {
            ...hold,
            retiring: { refuse: by === "refuse", resume: by !== "refuse" },
          });
        }
        retires.push(action.hold);
        break;
      }
      case "release": {
        const hold = holds.get(action.hold);
        if (hold === undefined || hold.released) broken.push("each hold is released once");
        else holds.set(action.hold, { ...hold, released: true, showing: null });
        // The live session stays the page's only through the release's wait, where it still owns the page; a
        // revocation, a stop, a disposal or a page that moved on show nothing of the hold.
        const stays = event.kind === "retired" && event.owns;
        if (action.live !== stays)
          broken.push(
            "a release shows the live session's latest exactly where it stays the page's, after its wait",
          );
        released = action.hold;
        retires = retires.filter((each) => each !== action.hold);
        break;
      }
      case "resume": {
        if (released === null) broken.push("the live session resumes only after its release");
        else if (holds.get(released)?.retiring?.resume !== true)
          broken.push("only Return and Debug off resume");
        break;
      }
      case "refuse":
        if (event.kind === "back" && released !== null) broken.push("a refused Back holds nothing");
        if (event.kind === "retired" && world.holds.get(event.hold)?.retiring?.refuse !== true)
          broken.push("a release says a refusal only for the failed first seek it follows");
        break;
    }
  }
  // A release that keeps the live session says the failed first seek's refusal and resumes where Return or Debug off
  // asked for it, whichever began it.
  const live = outcome.actions.some((action) => action.kind === "release" && action.live);
  const asked = released === null ? null : holds.get(released)!.retiring;
  if (live && asked !== null) {
    if (asked.resume && !kinds.includes("resume"))
      broken.push("Return or Debug off during a release resumes the live session after it");
    if (asked.refuse && !kinds.includes("refuse"))
      broken.push("a failed first seek's release says why");
  }
  // A seek's settlement is answered: shown or disposed, or, for its hold, said or released.
  if (
    settledSeek !== null &&
    !kinds.some(
      (kind) => kind === "inspect" || kind === "dispose" || kind === "refuse" || kind === "retire",
    )
  )
    broken.push("a settled seek is shown, disposed, refused or released");
  // A failed later seek keeps the state shown.
  if (
    event.kind === "sought" &&
    event.owns &&
    event.outcome !== "shown" &&
    world.state.hold?.seek?.id === event.seek &&
    world.state.hold.inspected !== null &&
    (released !== null || kinds.includes("retire"))
  )
    broken.push("a failed later seek keeps the earlier state");
  // What stands matches what the Playroom holds.
  const standing = [...holds].filter(([, hold]) => !hold.released).map(([id]) => id);
  const held = outcome.state.hold?.id ?? null;
  if (standing.length !== (held === null ? 0 : 1) || (held !== null && standing[0] !== held))
    broken.push("every hold but the standing one is released");
  // Debug off releases: a hold stands with Debug off only while its release waits.
  if (outcome.state.hold !== null && !outcome.state.debug && outcome.state.hold.releasing === null)
    broken.push("no hold stands with Debug off");
  const next: World = {
    state: outcome.state,
    holds,
    seeks,
    retires,
    sealed: world.sealed || event.kind === "disposal",
  };
  return { next, broken, outcome };
}

/** Every schedule from `world` to `depth` events: how many ran, and each broken rule with its first schedule. */
function explore(world: World, depth: number, decide: Decide = advanceLifecycle) {
  const broken = new Map<string, string>();
  let schedules = 0;
  const walk = (at: World, path: readonly string[]) => {
    // After the disposal every event is decided alike: nothing acts.
    if (path.length === depth || at.sealed) return void (schedules += 1);
    for (const event of events(at)) {
      const { next, broken: rules } = step(at, event, decide);
      const named = [...path, JSON.stringify(event)];
      for (const rule of rules) if (!broken.has(rule)) broken.set(rule, named.join(" → "));
      walk(next, named);
    }
  };
  walk(world, []);
  return { schedules, broken: Object.fromEntries(broken) };
}

/** Plays `script` from `world` by the real function, failing at a broken rule. */
function play(world: World, script: readonly LifecycleEvent[]) {
  let at = world;
  let actions: LifecycleAction[] = [];
  for (const event of script) {
    const { next, broken, outcome } = step(at, event, advanceLifecycle);
    assert.deepEqual(broken, [], JSON.stringify(event));
    actions = [...outcome.actions];
    at = next;
  }
  return { world: at, actions };
}

const ON = play(START, [{ kind: "debugOn" }]).world;
const LOADING = play(ON, [{ kind: "back", point: 0, ready: true }]).world;
const REVIEWING = play(LOADING, [{ kind: "sought", seek: 2, outcome: "shown", owns: true }]).world;

test("the deciding function keeps every rule over every schedule to its depth", () => {
  assert.equal(REVIEWING.state.hold?.inspected, 2);
  for (const [world, depth] of [
    [START, 5],
    [ON, 5],
    [REVIEWING, 4],
  ] as const) {
    const run = explore(world, depth);
    assert.deepEqual(run.broken, {});
    assert.ok(run.schedules > 1_000, `${run.schedules} schedules`);
  }
});

/** Defects the oracle must find, each a wrong function, the rule it breaks, and a schedule that shows it. */
const DEFECTS: Readonly<
  Record<string, readonly [Decide, string, World, readonly LifecycleEvent[]]>
> = {
  "a revocation that releases nothing": [
    (state, event) =>
      event.kind === "revoked"
        ? { state: { ...state, hold: null }, actions: [] }
        : advanceLifecycle(state, event),
    "every hold but the standing one is released",
    REVIEWING,
    [{ kind: "revoked", by: "activation" }],
  ],
  "a stale seek's state shown": [
    (state, event) => {
      const outcome = advanceLifecycle(state, event);
      return event.kind === "sought" && outcome.actions.some((action) => action.kind === "dispose")
        ? { ...outcome, actions: [{ kind: "inspect", seek: event.seek }] }
        : outcome;
    },
    "a state shows only while its hold stands",
    REVIEWING,
    [
      { kind: "back", point: 1, ready: true },
      { kind: "return" },
      { kind: "retired", hold: 1, owns: true },
      { kind: "sought", seek: 3, outcome: "shown", owns: true },
    ],
  ],
  "a Back held where the session is not quiet": [
    (state, event) =>
      event.kind === "back"
        ? advanceLifecycle(state, { ...event, ready: true })
        : advanceLifecycle(state, event),
    "only a quiet session is held",
    ON,
    [{ kind: "back", point: 0, ready: false }],
  ],
  "a stop that shows the pin after its release": [
    (state, event) => {
      const outcome = advanceLifecycle(state, event);
      if (event.kind !== "lost") return outcome;
      const show = outcome.actions.filter((action) => action.kind === "showPinned");
      return {
        ...outcome,
        actions: [...outcome.actions.filter((action) => action.kind !== "showPinned"), ...show],
      };
    },
    "showing the pinned publication comes before the release",
    REVIEWING,
    [{ kind: "lost" }],
  ],
  "a Return that releases before its wait": [
    (state, event) =>
      event.kind === "return" && state.hold !== null
        ? {
            state: { ...state, hold: null },
            actions: [{ kind: "release", hold: state.hold.id, live: true }, { kind: "resume" }],
          }
        : advanceLifecycle(state, event),
    "a release shows the live session's latest exactly where it stays the page's, after its wait",
    REVIEWING,
    [{ kind: "return" }],
  ],
  "a seek after the release began": [
    (state, event) =>
      event.kind === "back" && state.hold?.releasing != null
        ? advanceLifecycle({ ...state, hold: { ...state.hold, releasing: null } }, event)
        : advanceLifecycle(state, event),
    "no seek once the release began",
    REVIEWING,
    [{ kind: "return" }, { kind: "back", point: 1, ready: true }],
  ],
  "a failed later seek that gives the live session back": [
    (state, event) => {
      const outcome = advanceLifecycle(state, event);
      return event.kind === "sought" && event.outcome === "failed" && state.hold?.inspected != null
        ? advanceLifecycle(state, { kind: "return" })
        : outcome;
    },
    "a failed later seek keeps the earlier state",
    REVIEWING,
    [
      { kind: "back", point: 1, ready: true },
      { kind: "sought", seek: 3, outcome: "failed", owns: true },
    ],
  ],
  "a failed first seek whose release shows nothing": [
    (state, event) => {
      const outcome = advanceLifecycle(state, event);
      return {
        ...outcome,
        actions: outcome.actions.map((action) =>
          action.kind === "release" ? { ...action, live: false } : action,
        ),
      };
    },
    "a release shows the live session's latest exactly where it stays the page's, after its wait",
    LOADING,
    [
      { kind: "sought", seek: 2, outcome: "failed", owns: true },
      { kind: "retired", hold: 1, owns: true },
    ],
  ],
  "Debug off during a failed first seek's release that does not resume": [
    (state, event) =>
      event.kind === "debugOff" && state.hold?.releasing != null
        ? { state: { ...state, debug: false }, actions: [] }
        : advanceLifecycle(state, event),
    "Return or Debug off during a release resumes the live session after it",
    LOADING,
    [
      { kind: "sought", seek: 2, outcome: "failed", owns: true },
      { kind: "debugOff" },
      { kind: "retired", hold: 1, owns: true },
    ],
  ],
};

test("the oracle finds each rule's defect (negative controls)", () => {
  for (const [name, [decide, rule, world, script]] of Object.entries(DEFECTS)) {
    const found: string[] = [];
    let at = world;
    for (const event of script) {
      const { next, broken } = step(at, event, decide);
      found.push(...broken);
      at = next;
    }
    assert.ok(found.includes(rule), `${name}: ${JSON.stringify(found)}`);
  }
});

test("an admitted Back holds the quiet session and seeks at once; one that is not quiet is refused as busy", () => {
  assert.deepEqual(play(ON, [{ kind: "back", point: 0, ready: true }]).actions, [
    { kind: "hold", hold: 1 },
    { kind: "seek", hold: 1, seek: 2, point: 0 },
  ]);
  assert.deepEqual(play(ON, [{ kind: "back", point: 0, ready: false }]).actions, [
    { kind: "refuse", reason: "busy" },
  ]);
});

test("Return waits for its release's settlement, and then the live session shows again and resumes", () => {
  const returning = play(LOADING, [{ kind: "return" }]);
  assert.deepEqual(returning.actions, [
    { kind: "cancel", seek: 2 },
    { kind: "retire", hold: 1 },
  ]);
  // The bar stays meanwhile: the hold stands.
  assert.notEqual(returning.world.state.hold, null);
  assert.deepEqual(play(returning.world, [{ kind: "retired", hold: 1, owns: true }]).actions, [
    { kind: "release", hold: 1, live: true },
    { kind: "resume" },
  ]);
});

test("Debug off begins the release, as Return does", () => {
  const { world, actions } = play(REVIEWING, [{ kind: "debugOff" }]);
  assert.deepEqual(actions, [{ kind: "retire", hold: 1 }]);
  assert.equal(world.state.debug, false);
});

test("a failed first seek gives the live session back once its release waited, and says why", () => {
  const failed = play(LOADING, [{ kind: "sought", seek: 2, outcome: "failed", owns: true }]);
  assert.deepEqual(failed.actions, [{ kind: "retire", hold: 1 }]);
  assert.deepEqual(play(failed.world, [{ kind: "retired", hold: 1, owns: true }]).actions, [
    { kind: "release", hold: 1, live: true },
    { kind: "refuse", reason: "failed" },
  ]);
  // Debug off while it waits: the live session then resumes too, with Debug off.
  assert.deepEqual(
    play(failed.world, [{ kind: "debugOff" }, { kind: "retired", hold: 1, owns: true }]).actions,
    [
      { kind: "release", hold: 1, live: true },
      { kind: "refuse", reason: "failed" },
      { kind: "resume" },
    ],
  );
});

test("a release whose wait finds the page no longer the hold's shows nothing of it", () => {
  const returning = play(REVIEWING, [{ kind: "return" }]).world;
  assert.deepEqual(play(returning, [{ kind: "retired", hold: 1, owns: false }]).actions, [
    { kind: "release", hold: 1, live: false },
  ]);
});

test("a loss while a point shows shows the pinned publication stopped before the hold ends", () => {
  assert.deepEqual(play(REVIEWING, [{ kind: "lost" }]).actions, [
    { kind: "showPinned" },
    { kind: "release", hold: 1, live: false },
  ]);
});
