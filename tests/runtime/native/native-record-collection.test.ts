import assert from "node:assert/strict";
import test from "node:test";

import { NativeSet } from "../../../src/runtime/native/values/native-set.js";
import {
  NativeDict,
  NativeObject,
  type NativeValue,
} from "../../../src/runtime/native/values/native-value.js";
import {
  dropUnreachableRecordsFrom,
  type CollectedRecords,
} from "../../../src/runtime/snapshot/record-collection.js";
import { withValidationTestStatistics } from "../../../src/validation-testing.js";
import { freshPlay } from "../../helpers/runtime/emitted-play.js";

// Collection over the roots a session gives, which may hold native values (a generated session's globals and slots):
// a record that a handle inside a native list, object, dict or set reaches is kept, as one inside a canonical value is.

/** A generated session's records at its wait: one live message, one settled medium and one settled timer. */
async function stage(): Promise<CollectedRecords> {
  const source = [
    'let line = say "kept", instant',
    "let clock = timer async 5 s",
    "clock.stop()",
    'let track = playAudio async "a.mp3"',
    "track.stop()",
    "wait 1000 s",
    "exit",
  ].join("\n");
  const { session } = await freshPlay(source, { seed: 5 });
  session.run();
  if (session.view().backgroundActions.some((action) => action.kind === "media")) {
    session.reportMediaLoad(1, { kind: "loaded", durationMs: 1_000 });
    session.run();
  }
  session.observeTime(1, []);
  session.run();
  const { liveMessages, settledMedia, settledTimers } = session.inspectState().state;
  assert.deepEqual(
    [liveMessages.length, settledMedia.length, settledTimers.length],
    [1, 1, 1],
    "the fixture keeps one record of each kind",
  );
  return { liveMessages, settledMedia, settledTimers };
}

const staged = await stage();

/** A copy of the staged records, which each row may change. */
function records(): CollectedRecords {
  return structuredClone(staged);
}

const MESSAGE = Object.freeze({ kind: "messageHandle", messageId: 1 } as const);
const MEDIA = Object.freeze({ kind: "mediaHandle", mediaId: 1 } as const);
const TIMER = Object.freeze({ kind: "timerHandle", timerId: 1 } as const);

function kept(roots: Iterable<unknown>): string[] {
  const state = records();
  dropUnreachableRecordsFrom(state, roots);
  return kinds(state);
}

function kinds(state: CollectedRecords): string[] {
  return [
    ...(state.liveMessages.length > 0 ? ["message"] : []),
    ...(state.settledMedia.length > 0 ? ["media"] : []),
    ...(state.settledTimers.length > 0 ? ["timer"] : []),
  ];
}

test("the given roots decide what is kept", () => {
  assert.deepEqual(kept([]), []);
  assert.deepEqual(kept([MESSAGE]), ["message"]);
  assert.deepEqual(kept([1, "text", null, TIMER, MEDIA]), ["media", "timer"]);
});

test("a handle inside each kind of native value keeps its record", () => {
  const object = (value: NativeValue) =>
    new NativeObject(
      new Map([
        ["x", 1],
        ["held", value],
      ]),
    );
  const dict = (value: NativeValue) =>
    new NativeDict(
      new Map([
        ["a", "b"],
        ["held", value],
      ]),
    );
  const set = (value: NativeValue) => NativeSet.of([2, value]);
  const list = (value: NativeValue): NativeValue => [0, value];
  for (const [name, wrap] of Object.entries({ list, object, dict, set })) {
    assert.deepEqual(kept([wrap(MESSAGE)]), ["message"], name);
    assert.deepEqual(kept([wrap(3)]), [], `${name} without a handle`);
  }
  // Nested in one another, and beside empty containers.
  const nested = list(object(dict(set([new NativeObject(), new NativeDict(), [], TIMER]))));
  assert.deepEqual(kept([[], nested, NativeSet.of([])]), ["timer"]);
  // Canonical values keep their records as before.
  assert.deepEqual(kept([{ kind: "list", items: [{ kind: "list", items: [MEDIA] }] }]), ["media"]);
});

test("the walk stops once every record is reached, whatever native values follow", () => {
  const visits = (width: number) => {
    const state = records();
    const wide: NativeValue = Array.from({ length: width }, (_, index) => index);
    const after = new NativeDict(new Map([["wide", wide]]));
    return withValidationTestStatistics((statistics) => {
      dropUnreachableRecordsFrom(state, [[MESSAGE, MEDIA, TIMER, wide], after]);
      return statistics().counts.recordReachVisits ?? 0;
    });
  };
  const narrow = visits(4);
  assert.ok(narrow > 0);
  assert.equal(visits(2_000), narrow);
});
