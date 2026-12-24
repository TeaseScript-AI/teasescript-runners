import assert from "node:assert/strict";
import type { ResumePlace } from "../../../src/plan/instruction-places.js";
import { runtimeLibrary, type SessionState } from "../../../src/runtime/entries/library.js";
import type { SayConstant } from "../../../src/runtime/entries/say.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import { canonicalSpeaker } from "../../../src/runtime/native/operations/speakers.js";
import { fromCanonical, toCanonical } from "../../../src/runtime/native/values/codec.js";
import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";
import type { EntryState } from "../../../src/runtime/operations/catch-up-state.js";
import { owedCompletionEvents } from "../../../src/runtime/operations/support.js";

/** The fields of a session's state a `say` writes; it also appends its events to the operation's. */
const SAY_WRITES: readonly string[] = [
  "contextualSpeaker",
  "rng",
  "nextEventSequence",
  "nextActionId",
  "foregroundAction",
  "status",
];

const FACTS = { place: 0, label: null, name: null, literal: false };

/**
 * The stage and commit contract every session state owes a `say`, on states `make` gives, staged selectively and not:
 * a say whose text draws and then faults, and a paced one whose pacing faults after its text drew, leave the state, its
 * generator, the event list, and the entries' rebound state and events as they were. One that succeeds changes only
 * the fields a say writes and appends its events: an instant one its event, and one that requests a reading time at
 * `resume`, an await place of the plan `make`'s states run, every write a request makes, its foreground action the one
 * its request event carries. With `parked`, a state whose running block interrupted an action, the say's event number
 * must leave room for that action's completion too, and failing for it changes nothing either.
 */
export function checkSayStaging<S extends EntryState<S>>(
  make: () => SessionState<S>,
  resume: ResumePlace,
  parked?: () => SessionState<S>,
): void {
  for (const selective of [true, false]) {
    const say: SayConstant = {
      selective,
      pacing: "instant",
      skipPolicy: null,
      literal: false,
      text: 0,
      speaker: null,
      prepared: false,
      presentation: false,
      preparedText: false,
    };
    const failing = planned(make(), selective);
    const rt = runtimeLibrary(failing);
    const session = failing.snapshot;
    const events = failing.events;
    const before = JSON.stringify(session);
    const list = fromCanonical({ kind: "list", items: [1, 2, 3] });
    assert.throws(
      () =>
        rt.say(say, 0, () => {
          rt.property({ name: "random", object: FACTS }, 0, list);
          return rt.notBoolean({ rule: "condition", label: null }, 0, 1);
        }),
      RuntimeFault,
    );
    // A paced say whose text draws and whose pacing then faults stages alike.
    assert.throws(
      () =>
        rt.say(
          { ...say, pacing: "value", resume },
          0,
          () => rt.property({ name: "random", object: FACTS }, 0, list),
          () => "three",
        ),
      (error) => error instanceof RuntimeFault && error.code === "TSR050",
    );
    assert.equal(failing.snapshot, session, "the entries' state is the session's again");
    assert.equal(failing.events, events, "the entries' events are the operation's again");
    assert.equal(
      JSON.stringify(session),
      before,
      `a failed say changes nothing (selective: ${selective})`,
    );
    assert.deepEqual(events, []);

    const instant = succeed(make, say, list);
    assert.ok(instant.includes("rng") && instant.includes("nextEventSequence"));
    assert.equal(instant.includes("foregroundAction"), false, "an instant say requests nothing");

    const passing = make();
    const { nextActionId, nextEventSequence } = passing.snapshot;
    const paced = succeed(() => passing, { ...say, pacing: "smart", resume }, list);
    const requested = ["rng", "nextEventSequence", "nextActionId", "foregroundAction", "status"];
    assert.deepEqual(
      requested.filter((key) => !paced.includes(key)),
      [],
      `a requesting say writes every field a request does (selective: ${selective})`,
    );
    const action = passing.snapshot.foregroundAction;
    const [shownEvent, request] = passing.events;
    assert.ok(action?.kind === "chatPacingGate" && action.actionId === nextActionId);
    assert.equal(passing.snapshot.nextActionId, nextActionId + 1);
    assert.equal(passing.snapshot.nextEventSequence, nextEventSequence + 2);
    assert.equal(passing.snapshot.status, "waiting");
    assert.ok(shownEvent?.kind === "say" && request?.kind === "actionRequested");
    assert.deepEqual(
      request.action,
      action,
      "the foreground action is the one its request carries",
    );
    assert.equal(request.sequence, action.requestEventSequence);
  }
  if (parked === undefined) return;
  const state = planned(parked(), true);
  const action = state.execution.parkedAction(state.snapshot);
  assert.ok(action !== null, "the state has a parked action");
  const owed = owedCompletionEvents(state.snapshot, action);
  assert.ok(owed > owedCompletionEvents(state.snapshot, null));
  // Room for every reserved completion but not the say's event as well: counting the parked action's completion fails
  // it, and one number more lets it through.
  const ping: SayConstant = {
    selective: true,
    pacing: "instant",
    skipPolicy: null,
    literal: true,
    text: 0,
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  };
  state.snapshot.nextEventSequence = Number.MAX_SAFE_INTEGER - owed;
  const before = JSON.stringify(state.snapshot);
  const rt = runtimeLibrary(state);
  assert.throws(
    () => rt.say(ping, 0, () => "Ping"),
    /cannot satisfy the pending action atomically/u,
  );
  assert.equal(JSON.stringify(state.snapshot), before);
  assert.equal(state.events.length, 0);
  state.snapshot.nextEventSequence -= 1;
  rt.say(ping, 0, () => "Ping");
  assert.deepEqual(
    state.events.map((event) => event.kind),
    ["say"],
  );
}

/**
 * Runs `say`, whose text draws from `list`, on a state of `make`, and gives the fields of the state it changed, after
 * checking that they are a say's and that its events are a say's, then a request's when it asked for a reading time.
 */
function succeed<S extends EntryState<S>>(
  make: () => SessionState<S>,
  say: SayConstant,
  list: NativeValue,
): string[] {
  const state = planned(make(), say.selective);
  const rt = runtimeLibrary(state);
  const start: Record<string, unknown> = JSON.parse(JSON.stringify(state.snapshot));
  rt.say(say, 0, () => rt.property({ name: "random", object: FACTS }, 0, list));
  const end: Record<string, unknown> = JSON.parse(JSON.stringify(state.snapshot));
  const changed = Object.keys(end).filter(
    (key) => JSON.stringify(end[key]) !== JSON.stringify(start[key]),
  );
  assert.deepEqual(
    changed.filter((key) => !SAY_WRITES.includes(key)),
    [],
    `a say writes only its fields (selective: ${say.selective}, pacing: ${say.pacing})`,
  );
  assert.deepEqual(
    state.events.map((event) => event.kind),
    say.pacing === "instant" ? ["say"] : ["say", "actionRequested"],
  );
  return changed;
}

/**
 * The speakers' stage and commit contract on a state `make` gives: a failed declaration, or a failed say of the default
 * speaker, staged selectively or whole, leaves the state, the globals, the speakers (a list its text changed included)
 * and the events as they were; one that succeeds keeps its speaker and global, its warning and its change.
 */
export function checkSpeakerStaging<S extends EntryState<S>>(make: () => SessionState<S>): void {
  const state = make();
  const rt = runtimeLibrary(state);
  const before = JSON.stringify(state.snapshot);
  const speakers = () => JSON.stringify(state.speakers.map(canonicalSpeaker));
  const speakersBefore = speakers();
  const globals = [...state.globals.keys()];
  const faulting = () => rt.notBoolean({ rule: "condition", label: null }, 0, 1);
  assert.throws(
    () =>
      rt.declareSpeaker({ name: "dom", properties: [{ name: "title", place: 0 }] }, 0, [faulting]),
    RuntimeFault,
  );
  assert.equal(JSON.stringify(state.snapshot), before, "a failed declaration changes nothing");
  assert.equal(speakers(), speakersBefore);
  assert.deepEqual([...state.globals.keys()], globals);
  assert.equal(state.events.length, 0);
  rt.declareSpeaker({ name: "dom", properties: [{ name: "names", place: 0 }] }, 0, [() => ["a"]]);
  assert.deepEqual(
    state.speakers.map((speaker) => speaker.identifier),
    ["dom"],
  );
  const dom = state.globals.get("dom")!;
  // The value `property` gives is the speaker's own list: a change of it in place is the speaker's.
  const object = { place: 0, label: "dom", name: "dom", literal: false };
  const names = () => rt.property({ name: "names", object }, 0, dom);
  assert.deepEqual([...state.globals.keys()], [...globals, "dom"]);
  assert.equal(state.snapshot.contextualSpeaker, null);
  rt.setDefaultSpeaker({ name: "dom" }, 0);
  const say: SayConstant = {
    selective: true,
    pacing: "instant",
    skipPolicy: null,
    literal: true,
    text: 0,
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  };
  for (const selective of [true, false]) {
    planned(state, selective);
    const kept = JSON.stringify(state.snapshot);
    assert.throws(() => rt.say({ ...say, selective }, 0, faulting), RuntimeFault);
    assert.equal(
      JSON.stringify(state.snapshot),
      kept,
      `a failed say keeps no warning (selective: ${selective})`,
    );
    assert.equal(state.events.length, 0);
  }
  planned(state, false);
  const declared = speakers();
  /** Adds `b` to the speaker's list, the value `property` gives. */
  const add = () => {
    const list = names();
    assert.ok(Array.isArray(list));
    list.push("b");
  };
  const changing = () => {
    add();
    return faulting();
  };
  assert.throws(() => rt.say({ ...say, selective: false }, 0, changing), RuntimeFault);
  assert.equal(speakers(), declared, "a failed say puts the speaker's list back");
  planned(state, false);
  rt.say({ ...say, selective: false }, 0, () => {
    add();
    return "a";
  });
  assert.deepEqual(
    state.events.map((event) => event.kind),
    ["developerWarning", "say"],
  );
  assert.deepEqual(toCanonical(names()), { kind: "list", items: ["a", "b"] });
  assert.deepEqual(state.snapshot.warnedSpeakerIds, [state.speakers[0]!.id]);
  assert.equal(state.snapshot.contextualSpeaker, null);
}

/**
 * `state`, its says at every place staging as `selective` says: the contract checks a say's staging both ways on one
 * state, whatever the plan behind its factory says.
 */
function planned<S extends EntryState<S>>(
  state: SessionState<S>,
  selective: boolean,
): SessionState<S> {
  state.saySelective = () => selective;
  return state;
}
