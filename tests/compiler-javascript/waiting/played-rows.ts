import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type {
  RuntimeCaptureActionSnapshot,
  RuntimeForegroundActionSnapshot,
  RuntimeInteractionActionSnapshot,
  RuntimeLockActionSnapshot,
} from "../../../src/runtime/actions/model.js";
import { type MediaCore, mediaTerminalProgressMs } from "../../../src/runtime/background/media.js";
import type { MediaProgressReport } from "../../../src/runtime/operations/observe-time.js";
import { nextXorShift32, type XorShift32State } from "../../../src/runtime/random/random.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  type Continuation,
  loadPlay,
  type OperationTrace,
  type PlayOperation,
  type PlayProgram,
  type PlayStep,
  playTrace,
} from "../../helpers/expected-play/trace.js";
import { PlayHost } from "../../helpers/generated-play/fixtures.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { type Expected, type Files, type Stores, wrongLines } from "../played.js";

// A waiting row of `played.ts` played on generated code in each way its row names, every way's lines compared whole with
// the one list it states (#3778).

/** How a play continues at each stop: plainly, restored, on a fork of the restored session, forked. */
export type Way = "-" | "R" | "RF" | "A";
const CONTINUED: Readonly<Record<Way, Continuation | undefined>> = {
  "-": undefined,
  R: { restoreAtStops: true },
  RF: { restoreAtStops: true, forkRestored: true },
  A: { forkAtStops: true },
};

/** A press of `buttonId` at the play's first stop once scene time reaches `atMs`: a row's own schedule of host input. */
export interface Press {
  readonly atMs: number;
  readonly buttonId: number;
}

/** A row: its program, its fresh inputs and host, its steps, the lines of its play and its stores at its end. */
export interface Row {
  /** `main.tease`'s source, or each file's by path. */
  readonly files: string | Files;
  /** The files' plan, where it is not `planOf`'s: a waiting fixture's. */
  readonly plan?: InstructionPlan;
  /** The program played, where the row gives it: else the stage's module of the plan. */
  readonly program?: PlayProgram;
  readonly fresh?: FreshRuntimeOptions;
  /** The host globals the files are compiled with, where they are not all of `fresh`'s: a host global they do not declare. */
  readonly declared?: readonly string[];
  readonly host?: Parameters<typeof playTrace>[0]["host"];
  /** The steps, `served` after them; a first `run` by default. */
  readonly operations?: readonly PlayStep[];
  /** The answers to its file stores and locks, `held`'s where it gives none. */
  readonly answer?: Answer;
  /** The presses it makes, in order, each its line `press` (`served`); none by default. */
  readonly presses?: readonly Press[];
  readonly lines: readonly Expected[];
  /** The stores at the end beside the globals, the host's by default, and the storage, empty by default. */
  readonly stores?: Stores;
  /** How many draws of the session's generator the play takes, none by default (V30 §4: one generator). */
  readonly draws?: number;
  readonly ways: readonly Way[];
  /** The forms of the stage's module it plays, each in every way: the release form by default. */
  readonly forms?: readonly ("release" | "debug")[];
}

/** The seed every row's session draws from. */
const FRESH: FreshRuntimeOptions = { seed: 7 };

/** `files` as a row's files by path. */
const filesOf = (files: string | Files): Files =>
  typeof files === "string" ? { "main.tease": files } : files;

/** The plan of `files`, compiled with the host's globals `declared`, which has no error. */
function planOf(files: Files, declared: readonly string[] = []): InstructionPlan {
  const result = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { globals: [...declared] },
  );
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

/**
 * A file store, a lock or a capture waited for: the fields of it a host's answer reads (`held`, `PlayHost.lockAnswer`).
 */
export type Answered =
  | Pick<
      Extract<RuntimeForegroundActionSnapshot, { readonly kind: "fileStore" }>,
      "kind" | "operation" | "files" | "references"
    >
  | Pick<
      RuntimeLockActionSnapshot,
      "kind" | "call" | "phase" | "value" | "password" | "dialogActionId" | "key"
    >
  | Pick<RuntimeCaptureActionSnapshot, "kind" | "capture" | "tags">;

/** A host's answer to a file store, a lock or a capture by its index among the answers given; `undefined`, `held`'s. */
export type Answer = (
  action: Answered,
  index: number,
) => Readonly<Record<string, unknown>> | undefined;

/**
 * The answer of a host that holds every file and locks and opens what it is asked to (`PlayHost`): a store's files each
 * a fresh reference, a read's bytes and a hash's SHA-256 of each reference, a lock's step as the host locks or opens, a
 * capture's image a fresh reference.
 */
function held(action: Answered, host: PlayHost) {
  if (action.kind === "capture")
    return { kind: "captured", media: { kind: "image", reference: host.freshReference("photo") } };
  if (action.kind === "lock") {
    // EVIDENCE: invariant: `lockAnswer` reads only the call, phase, value, password, dialog and key of its action.
    const answer = host.lockAnswer(action as RuntimeLockActionSnapshot);
    assert.ok(answer !== null, `no answer for ${action.call}`);
    return answer;
  }
  if (action.operation === "store")
    return { kind: "stored", references: action.files.map(() => host.freshReference("file")) };
  return action.operation === "read"
    ? { kind: "read", files: action.references.map((reference) => host.fileBytes(reference)) }
    : { kind: "hashed", hashes: action.references.map((reference) => host.fileHash(reference)) };
}

/** The text, number and dates a host that answers each ask by its control gives (`asked`). */
const TEXT = "test";
const TEMPORAL = { date: "2026-07-13", time: "09:30", datetime: "2026-07-13T09:30" } as const;

/**
 * The step of a host that answers each ask by its control, as the comparison's play did (`first`): a choice's first
 * option; a text `test`, a number `1`, a date, time or both `TEMPORAL`'s; a password `test`'s SHA-256; an image a fresh
 * reference; a form each of its fields' first option, one edit each in `edited`, then its submit; a link opened, an
 * export closed, an import given `test`, a button or a popup activated.
 */
function asked(
  action: RuntimeInteractionActionSnapshot,
  host: PlayHost,
  edited: Map<number, number>,
): PlayOperation {
  const base = {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: action.interactionKind,
  };
  const complete = (payload: Readonly<Record<string, unknown>>): PlayOperation => ({
    kind: "completeAction",
    request: { ...base, payload },
  });
  const ui = action.ui;
  switch (ui.kind) {
    case "form": {
      const done = edited.get(action.actionId) ?? 0;
      const field = ui.fields[done];
      if (field === undefined) return complete({ kind: "submit" });
      if (field.kind !== "boolean" && field.kind !== "cycle")
        throw new Error(`a form's ${field.kind} field: give its edits`);
      edited.set(action.actionId, done + 1);
      return {
        kind: "updateInteraction",
        request: { ...base, update: { kind: "select", fieldId: field.id, optionIndex: 0 } },
      };
    }
    case "choice":
      return complete({ kind: "selectedOption", optionIndex: 0 });
    case "text":
      return complete({ kind: "submittedText", submittedText: TEXT });
    case "number":
      return complete({ kind: "submittedText", submittedText: "1" });
    case "temporal":
      return complete({ kind: "submittedText", submittedText: TEMPORAL[ui.temporalKind] });
    case "image":
      return complete({ kind: "image", reference: host.freshReference("image") });
    default:
      break;
  }
  switch (action.interactionKind) {
    case "password":
      return complete({
        kind: "submittedPassword",
        hash: createHash("sha256").update(TEXT, "utf8").digest("hex"),
      });
    case "url":
      return complete({ kind: "opened" });
    case "export":
      return complete({ kind: "close" });
    case "import":
      return complete({ kind: "import", text: TEXT });
    default:
      // A button or a popup.
      return complete({ kind: "activate" });
  }
}

/**
 * After the steps: a run first and after any step but an edit, a refused press, one leaving a suspended action and a load
 * leaving a wait; stopped, the next of `presses` once scene time reaches its `atMs`, ended too; else, unended, a medium
 * reported loaded (10 s) once; else a delay or a media wait observed (`ended`, `progressed`), an ask answered
 * (`asked`), a write stored, a file store, lock or capture completed; else none.
 */
function served(
  answer: Answer = () => undefined,
  presses: readonly Press[] = [],
): (before: readonly OperationTrace[]) => PlayOperation | null {
  const host = new PlayHost();
  let index = 0;
  let pressed = 0;
  const reported = new Set<number>();
  const edited = new Map<number, number>();
  // When the host first saw each medium's segment playing, loaded, by its id and segment (`progressed`).
  const starts = new Map<string, number>();
  return (before) => {
    const last = before.at(-1);
    if (last === undefined) return { kind: "run" };
    // EVIDENCE: invariant: `projectRecord` projects a press's outcome with its kind.
    const outcome = last.outcome as { readonly kind: string } | null;
    // EVIDENCE: invariant: `projectRecord` projects an operation's interrupt with its suspended action, or `null`.
    const interrupt = last.interrupt as { readonly action: unknown };
    // EVIDENCE: invariant: `projectRecord` projects the state with its status, scene time and foreground action.
    const state = last.state as {
      readonly status: string;
      readonly currentSessionTimeMs: number;
      readonly foregroundAction: RuntimeForegroundActionSnapshot | null;
      readonly backgroundActions: { readonly [field: string]: PlainData }[];
    };
    const stopped =
      last.operation.kind === "run" ||
      last.operation.kind === "updateInteraction" ||
      (last.operation.kind === "pressPermanentButton" &&
        (outcome?.kind !== "pressed" || interrupt.action !== null)) ||
      (last.operation.kind === "reportMediaLoad" && state.foregroundAction !== null);
    const press = presses[pressed];
    if (stopped && press !== undefined && state.currentSessionTimeMs >= press.atMs) {
      pressed += 1;
      return { kind: "pressPermanentButton", buttonId: press.buttonId };
    }
    if (!stopped) return { kind: "run" };
    if (state.status === "halted" || state.status === "failed") return null;
    const media = playing(state.backgroundActions);
    for (const medium of media) {
      const segment = `${medium.mediaId}/${medium.segment}`;
      if (medium.state === "running" && medium.loaded && !starts.has(segment))
        starts.set(segment, state.currentSessionTimeMs);
      if (!medium.loaded && !reported.has(medium.mediaId)) {
        reported.add(medium.mediaId);
        return {
          kind: "reportMediaLoad",
          mediaId: medium.mediaId,
          report: { kind: "loaded", durationMs: 10_000 },
        };
      }
    }
    const action = state.foregroundAction;
    if (state.status !== "waiting" || action === null) return null;
    const observed = (nowMs: number): PlayOperation => ({
      kind: "observeTime",
      nowMs,
      reports: progressed(media, starts, nowMs),
    });
    if (action.kind === "delay" || action.kind === "chatPacingGate")
      return observed(action.deadlineMs);
    if (action.kind === "mediaPlayback") return observed(ended(media, starts, action.mediaId));
    if (action.kind === "interaction") return asked(action, host, edited);
    if (action.kind === "storageWrite")
      return {
        kind: "completeAction",
        request: {
          actionId: action.actionId,
          actionKind: action.kind,
          payload: { kind: "stored" },
        },
      };
    if (action.kind !== "fileStore" && action.kind !== "lock" && action.kind !== "capture")
      return null;
    const payload = answer(action, index) ?? held(action, host);
    index += 1;
    return {
      kind: "completeAction",
      request: { actionId: action.actionId, actionKind: action.kind, payload },
    };
  };
}

/**
 * An active medium as the Playroom's projection gives it (`mediaPlaybackProjection`, `docs/runtime/TIME-AND-MEDIA.md`):
 * its id, segment, state and load, and the segment progress at which its playback ends, if known.
 */
interface Projected {
  readonly mediaId: number;
  readonly segment: number;
  readonly state: string;
  readonly loaded: boolean;
  readonly terminalProgressMs: number | null;
}

/**
 * Whether `value` is a medium's record, which `projectRecord` copies whole from the session's (`MediaCore`): its id,
 * segment, state and load are checked; the fields `mediaTerminalProgressMs` reads besides are the session's.
 */
function isMedium(value: unknown): value is MediaCore {
  if (typeof value !== "object" || value === null) return false;
  // EVIDENCE: invariant: a non-null object; its fields are read as `unknown` and checked below.
  const { mediaId, segment, state, loaded } = value as Readonly<Record<string, unknown>>;
  return (
    typeof mediaId === "number" &&
    typeof segment === "number" &&
    typeof state === "string" &&
    typeof loaded === "boolean"
  );
}

/** The active media of `actions`, the background actions of a projected state, in their order. */
function playing(actions: readonly { readonly [field: string]: PlainData }[]): Projected[] {
  return actions.flatMap((action) => {
    const medium = action.media;
    if (action.kind !== "media") return [];
    if (!isMedium(medium)) throw new Error("a medium's action without its record");
    const { mediaId, segment, state, loaded } = medium;
    return [
      { mediaId, segment, state, loaded, terminalProgressMs: mediaTerminalProgressMs(medium) },
    ];
  });
}

/**
 * A host that plays each medium in scene time from when it first saw its segment playing, loaded (`starts`): at
 * `nowMs`, each such medium's progress since then, across its passes, up to where its playback ends.
 */
function progressed(
  media: readonly Projected[],
  starts: ReadonlyMap<string, number>,
  nowMs: number,
): MediaProgressReport[] {
  return media.flatMap(({ mediaId, segment, state, loaded, terminalProgressMs }) => {
    const start = starts.get(`${mediaId}/${segment}`);
    if (state !== "running" || !loaded || start === undefined) return [];
    const progressMs = Math.min(Math.max(0, nowMs - start), terminalProgressMs ?? Infinity);
    return [{ mediaId, segment, progressMs }];
  });
}

/** When a wait on medium `mediaId` ends for such a host: where its playback ends, which a row's medium has. */
function ended(
  media: readonly Projected[],
  starts: ReadonlyMap<string, number>,
  mediaId: number,
): number {
  const medium = media.find((each) => each.mediaId === mediaId);
  const start = medium === undefined ? undefined : starts.get(`${mediaId}/${medium.segment}`);
  if (medium?.state !== "running" || medium.terminalProgressMs === null || start === undefined)
    throw new Error(`a wait on medium ${String(mediaId)} with no known end: give its steps`);
  return start + medium.terminalProgressMs;
}

/** Where a play of `row` in one of its ways does not give its lines and stores, each such way's message; else `null`. */
export async function wrongRow(row: Row): Promise<string | null> {
  const files = filesOf(row.files);
  const fresh = row.fresh ?? FRESH;
  const plan = row.plan ?? planOf(files, row.declared ?? Object.keys(fresh.globals ?? {}));
  const stores: Stores = { globals: { ...fresh.globals }, storage: {}, ...row.stores };
  const wrong: string[] = [];
  for (const form of row.forms ?? ["release"]) {
    const build = await loadPlay(
      plan,
      row.program ?? generateJavaScript(plan, form === "debug" ? { form } : {}),
    );
    for (const way of row.ways) {
      const continued = CONTINUED[way];
      const trace = playTrace({
        build,
        fresh,
        operations: row.operations ?? [],
        more: served(row.answer, row.presses),
        ...(row.host === undefined ? {} : { host: row.host }),
        ...(continued === undefined ? {} : { continued }),
      });
      // A continued play has no root variables: a row states them for its plain way alone.
      const { variables: _variables, ...continuedStores } = stores;
      const at = form === "release" ? way : `${form} ${way}`;
      const message = wrongLines(trace, files, row.lines, way === "-" ? stores : continuedStores);
      if (message !== null) wrong.push(`${at}: ${message}`);
      const draws = drawn(trace.start, trace.operations.at(-1)?.state ?? trace.start);
      if (draws !== (row.draws ?? 0))
        wrong.push(`${at}: ${String(draws)} draws, not ${String(row.draws ?? 0)}`);
    }
  }
  return wrong.length === 0 ? null : wrong.join("; ");
}

/**
 * How many draws lead the session's generator from `start`'s state to `end`'s, stepped as the runtime steps it
 * (`nextXorShift32`), or `null` past 1,000: the count follows the runtime's generator, the value drawn its row's.
 */
function drawn(start: unknown, end: unknown): number | null {
  type Generated = { readonly rng: XorShift32State };
  // EVIDENCE: invariant: a play's start and each operation's state are the projected state, its `rng` a generator state.
  const [from, to] = [start, end] as readonly [Generated, Generated];
  const at = { ...from.rng };
  for (let count = 0; count <= 1000; count += 1) {
    if (at.state === to.rng.state) return count;
    nextXorShift32(at);
  }
  return null;
}
