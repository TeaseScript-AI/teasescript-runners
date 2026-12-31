import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";

import type { ProjectImageFile } from "../../../src/image-catalog.js";
import {
  type GenerationOptions,
  generateJavaScript,
} from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type AwaitPlace,
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import type { PlaceOwner } from "../../../src/runtime/chain/chain.js";
import { creatorHooks } from "../../../src/runtime/chain/creators.js";
import { type GeneratedExecution, generatedExecution } from "../../../src/runtime/chain/driver.js";
import type { NativeSpeaker } from "../../../src/runtime/native/operations/speakers.js";
import {
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  type GeneratedStateView,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedSessionView } from "../../../src/runtime/chain/host-operations.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type {
  ActionOwnerField,
  PendingActionOf,
  RuntimeActionSettlementSnapshot,
  RuntimeDelayActionSnapshot,
  RuntimeForegroundActionSnapshot,
  RuntimePendingActionSnapshot,
  SettlementOf,
} from "../../../src/runtime/actions/model.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { HandoffOf } from "../../../src/runtime/operations/catch-up-state.js";
import type {
  FreshRuntimeOptions,
  RuntimeInteractionResultHandoffSnapshot,
  RuntimeSnapshot,
} from "../../../src/runtime/snapshot/state.js";
import { compileProject, compileSource, compileSourceWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { compileValidPlan } from "../compile-valid-plan.js";
import type { ComparedSession } from "../generated-play/generated-side.js";
import type { PlayedSession } from "../generated-play/play.js";
import { PLACED_KINDS, placedKind } from "../generated-play/placed-kinds.js";
import type { SideRecord } from "../generated-play/record.js";
import type { GeneratedTable } from "../../../src/plan/generated-table.js";

// A session of generated code (`src/runtime/chain/`) as a play drives it, its records in today's shape, over the
// fixtures in `modules/`: each a `.tease`, or the folder of a project's `.tease` files, played from the generator's
// output.

// Flat on purpose: every fixture is one kind, a `.tease` or project folder, loaded by its name, and most names begin
// with their family (ask-…, block-…, speaker-…). Folders by family would move every file and change every list that
// names a fixture, and make no fixture easier to find.
const MODULES = "tests/helpers/generated-waiting/modules";

/** What every fixture's `.tease` is compiled with: the host function `host.tease` and the computed transfers call. */
export const FIXTURE_COMPILE_OPTIONS = { builtins: ["hostThing"] };

/** The package images the fixtures that query tagged images are compiled with, by fixture. */
const FIXTURE_IMAGES: Readonly<Record<string, readonly ProjectImageFile[]>> = Object.fromEntries(
  ["stage-images", "tag-query-faults"].map((name) => [
    name,
    [
      { path: "images/hall.jpg", keywords: ["hall"] },
      { path: "images/bedroom-soft.jpg", keywords: ["bedroom", "punishment: 1"] },
      { path: "images/bedroom-strict.jpg", keywords: ["bedroom", "punishment: 4"] },
      { path: "images/garden.jpg", keywords: ["bedroom", "outdoor", "punishment: 5"] },
    ],
  ]),
);

/** A build with its plan, which gives a record in today's shape its destination; a play reads the table's facts alone. */
export type PlannedBuild = GeneratedBuild<GeneratedLibrary> & { readonly plan: InstructionPlan };

/** The build `loadBuild` gives, with `plan`, which its table was made of. */
export function loadPlanned(
  plan: InstructionPlan,
  ...of: Parameters<typeof loadBuild<GeneratedLibrary>>
): PlannedBuild {
  return Object.assign(loadBuild(...of), { plan });
}

/** A fixture: its plan, the table and the program of one build of it. */
export interface WaitingFixture {
  readonly plan: InstructionPlan;
  readonly table: GeneratedTable;
  readonly program: ProgramFunction<GeneratedLibrary>;
}

/**
 * Fixture `name`'s source compiled as the fixtures are, with `warnings` (`waitingPlan`), and the module and table the
 * generator emits for it.
 */
export function waitingFixture(
  name: string,
  warnings?: readonly string[],
): Promise<WaitingFixture> {
  return generatedFixture(waitingPlan(name, warnings));
}

/** `plan`, as a compiler gave it, and the module and table the generator emits for it with `options`. */
export async function generatedFixture(
  plan: InstructionPlan,
  options?: GenerationOptions,
): Promise<WaitingFixture> {
  const { module, table } = generateJavaScript(plan, options);
  const loaded: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    !("default" in loaded) ||
    typeof loaded.default !== "function"
  )
    throw new TypeError("A generated module exports its program.");
  // EVIDENCE: validation: the default export is checked a function above, the `program(rt)` `PROGRAM_HEAD` writes.
  const program = loaded.default as ProgramFunction<GeneratedLibrary>;
  return { plan, table, program };
}

/**
 * The plan of fixture `name`: its `.tease`, or the project in its folder, compiled as the fixtures are, with no
 * diagnostics but `warnings` (a `.tease`'s by default its `FIXTURE_WARNINGS`), by code in compiler order
 * (`compileValidPlan`), and a project's `FIXTURE_WARNINGS`.
 */
export function waitingPlan(name: string, warnings?: readonly string[]): InstructionPlan {
  const folder = `${MODULES}/${name}`;
  return existsSync(folder)
    ? compileValidProject(folder, warnings ?? [])
    : compileValidPlan(
        readFileSync(`${folder}.tease`, "utf8"),
        fixtureOptions(name),
        warnings ?? FIXTURE_WARNINGS[name] ?? [],
      );
}

/** The plan of fixture `name`, compiled as the fixtures are, whatever the compiler warns of; `null` where it refuses it. */
export function fixturePlan(name: string): InstructionPlan | null {
  const folder = `${MODULES}/${name}`;
  return (
    existsSync(folder)
      ? compiledProject(folder)
      : compileSource(readFileSync(`${folder}.tease`, "utf8"), fixtureOptions(name))
  ).plan;
}

/** What the `.tease` of fixture `name` is compiled with. */
function fixtureOptions(name: string): Parameters<typeof compileSource>[1] {
  const images = FIXTURE_IMAGES[name];
  return { ...FIXTURE_COMPILE_OPTIONS, ...(images === undefined ? {} : { images }) };
}

/**
 * Fixture `name`'s `.tease` compiled with the candidate type core, which gives the repairs and typed reads the checker
 * does not give yet.
 */
export function waitingCorePlan(name: string): InstructionPlan {
  const result = compileSourceWithBackend(
    readFileSync(`${MODULES}/${name}.tease`, "utf8"),
    FIXTURE_COMPILE_OPTIONS,
    CORE_BACKEND,
  );
  assert.deepEqual(result.diagnostics, []);
  assert.notEqual(result.plan, null);
  return result.plan!;
}

/**
 * A listed fixture's warnings: a project's codes, each allowed any number of times; a `.tease`'s, exactly, in compiler
 * order. A computed `goto` or `call` may name a file that runs nothing or the running file (TSV074, TSV073); V30 §13
 * checks a value when the script runs at a handle's or speaker's property (opaque, accepted record F19a, but for the
 * reads r4-529 and r4-554 type and the stores r4-549 judges), at outside data and at an untyped function's value.
 */
const FIXTURE_WARNINGS: Readonly<Record<string, readonly string[]>> = {
  "goto-computed": ["TSV074"],
  "call-computed": ["TSV073"],
  "reference-call-file": ["TSV073"],
  "block-call-file": ["TSV073"],
  "reference-fault-root": ["TSV043"],
  "reference-fault-callee": ["TSV043"],
  "storage-function": ["TSV078"],
  "stage-image-value": ["TSV078"],
  "tag-query-faults": ["TSV078", "TSV078", "TSV042", "TSV078"],
  "ask-computed-order": Array<string>(4).fill("TSV078"),
  "media-start": ["TSV043", "TSV043"],
  "media-controls": ["TSV043"],
  "media-stop": [],
  "media-transfer": ["TSV042", "TSV043"],
};

/** The project in `folder`, its `.tease` files, `main.tease` first, compiled as a fixture's `.tease` is. */
function compiledProject(folder: string): ReturnType<typeof compileProject> {
  const names = readdirSync(folder)
    .filter((file) => file.endsWith(".tease"))
    .sort((left, right) =>
      left === "main.tease" ? -1 : right === "main.tease" ? 1 : left.localeCompare(right),
    );
  return compileProject(
    names.map((path) => ({ path, source: readFileSync(`${folder}/${path}`, "utf8") })),
    FIXTURE_COMPILE_OPTIONS,
  );
}

/** `compiledProject`'s plan, with no diagnostics but its `FIXTURE_WARNINGS` and `warnings`, by code in compiler order. */
function compileValidProject(folder: string, warnings: readonly string[]): InstructionPlan {
  const result = compiledProject(folder);
  const allowed = FIXTURE_WARNINGS[basename(folder)] ?? [];
  const others = result.diagnostics.filter((diagnostic) => !allowed.includes(diagnostic.code));
  if (warnings.length === 0) assert.deepEqual(others, []);
  else
    assert.deepEqual(
      others.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
      warnings.map((code) => `warning ${code}`),
    );
  assert.notEqual(result.plan, null);
  return result.plan!;
}

/**
 * `session` as a play drives it, its events and state in today's shape. A delay or reading time names its await's place
 * where today's names its instruction and frame, so the side gives it today's owner from the build's await places (a
 * place that is no await of the plan throws): the instruction the place belongs to, which the projection keeps, and the
 * frame's fields and the interpreter's position at a fresh session's values, which the projection drops.
 */
export function waitingSide(
  first: GeneratedRuntimeSession,
  build: PlannedBuild,
  options: {
    readonly restoreAtStops?: boolean;
    /** With `restoreAtStops`, continue on a fork of the restored session, which must write the same text too. */
    readonly forkRestored?: boolean;
    /** Continue on a fork of the session at each stop, before any restore, which must write the same text too. */
    readonly forkAtStops?: boolean;
    /** The host's functions a restored session is given, as the first one was. */
    readonly builtins?: RuntimeCapabilities["builtins"];
  } = {},
): ComparedSession & PlayedSession {
  const owners = new InstructionOwners(build.awaits, build.plan);
  let session = first;
  // With `restoreAtStops`, a session at a stop or ended is saved after each operation and continued from its save,
  // which must write the same text again.
  const stop = <R>(done: R): R => {
    if (session.view().status === "ready") return done;
    if (options.forkAtStops === true) {
      const text = session.exportSave();
      session = session.fork();
      if (session.exportSave() !== text)
        throw new Error("A fork saves otherwise than the session it was made from.");
    }
    if (options.restoreAtStops !== true) return done;
    const text = session.exportSave();
    const restored = restoreGeneratedSession(build, text, options.builtins);
    if (restored.exportSave() !== text)
      throw new Error("A restored session's save differs from the save it was restored from.");
    session = restored;
    if (options.forkRestored === true) {
      session = restored.fork();
      if (session.exportSave() !== text)
        throw new Error(
          "A restored session's fork saves otherwise than the save it was restored from.",
        );
    }
    return done;
  };
  return {
    run: () => {
      const { events, unadmitted } = session.run();
      const done = { events: events.map((event) => owners.event(event)), outcome: null };
      // A session ended at an unadmitted form has no save: every later operation throws, naming the form.
      return unadmitted === undefined ? stop(done) : { ...done, unadmitted };
    },
    observeTime: (nowMs, reports) => {
      const done = session.observeTime(nowMs, reports);
      return stop({
        events: done.events.map((event) => owners.event(event)),
        outcome: done.outcome,
      });
    },
    completeAction: (request, completion) => {
      const done = session.completeAction(request, completion);
      const outcome = done.outcome;
      return stop({
        events: done.events.map((event) => owners.event(event)),
        outcome:
          outcome.kind === "completed" || outcome.kind === "alreadySettled"
            ? { ...outcome, settlement: owners.settlement(outcome.settlement) }
            : outcome,
      });
    },
    updateInteraction: (request) => {
      const done = session.updateInteraction(request);
      return stop({
        events: done.events.map((event) => owners.event(event)),
        outcome: done.outcome,
      });
    },
    reportMediaLoad: (mediaId, report) => {
      const done = session.reportMediaLoad(mediaId, report);
      return stop({
        events: done.events.map((event) => owners.event(event)),
        outcome: done.outcome,
      });
    },
    pressPermanentButton: (buttonId) => {
      const done = session.pressPermanentButton(buttonId);
      return stop({
        events: done.events.map((event) => owners.event(event)),
        outcome: done.outcome,
      });
    },
    state: () => {
      const { state, globals } = session.inspectState();
      return instructionState(owners, { state, globals, view: session.view() });
    },
    calls: () => session.callStack(),
    view: () => session.view(),
    mediaPlaybackProjection: () => session.mediaPlaybackProjection(),
    permanentButtonProjection: () => session.permanentButtonProjection(),
  };
}

/**
 * One observation of a generated session (`inspectState()`'s state and globals, `view()`'s suspension) in today's
 * shape, as a side's record holds it: owners mapped by `owners`.
 */
export function instructionState(
  owners: InstructionOwners,
  observed: {
    readonly state: GeneratedStateView["state"];
    readonly globals: GeneratedStateView["globals"];
    readonly view: Pick<GeneratedSessionView, "interruptions">;
  },
): Pick<SideRecord, "snapshot" | "interrupt"> {
  const { state, globals, view } = observed;
  const foreground = state.foregroundAction;
  const snapshot: RuntimeSnapshot = {
    ...state,
    foregroundAction: foreground === null ? null : asForeground(owners.action(foreground)),
    backgroundActions: state.backgroundActions.map((action) => owners.action(action)),
    // EVIDENCE: invariant: a generated queued block names no creator; the projection drops today's creator fields.
    pendingTimerHandlers: state.pendingTimerHandlers as RuntimeSnapshot["pendingTimerHandlers"],
    lastSettlement: state.lastSettlement === null ? null : owners.settlement(state.lastSettlement),
    interactionResultHandoff:
      state.interactionResultHandoff === null
        ? null
        : owners.handoff(state.interactionResultHandoff),
    globals: globals.map(({ name, value }) => ({ name, value })),
  };
  const { suspendedAction, startedAtMs } = view.interruptions.at(-1) ?? {
    suspendedAction: null,
    startedAtMs: null,
  };
  return {
    snapshot,
    interrupt: {
      action: suspendedAction === null ? null : asForeground(owners.action(suspendedAction)),
      atMs: startedAtMs,
    },
  };
}

/** `action` as a foreground action: every action a generated session's foreground holds is one. */
function asForeground(action: RuntimePendingActionSnapshot): RuntimeForegroundActionSnapshot {
  if (action.kind === "timer" || action.kind === "media" || action.kind === "permanentButton")
    throw new Error(`A ${action.kind} is no foreground action.`);
  return action;
}

/**
 * The instruction owners, as the interpreter named them, of a generated session's records of `PLACED_KINDS`, their
 * settlements and an answer's handoff, from the build's await places and its plan.
 */
export class InstructionOwners {
  readonly #awaits: ReadonlyMap<number, AwaitPlace>;
  readonly #plan: InstructionPlan;

  public constructor(awaits: ReadonlyMap<number, AwaitPlace>, plan: InstructionPlan) {
    this.#awaits = awaits;
    this.#plan = plan;
  }

  public event(event: GeneratedEvent): InterpreterEvent {
    if (event.kind === "actionRequested") return { ...event, action: this.action(event.action) };
    if (event.kind === "actionCompleted")
      return {
        ...event,
        settlement:
          "place" in event.settlement ? this.settlement(event.settlement) : event.settlement,
      };
    return event;
  }

  /** `action` with today's owner in its place, in today's key order; an action owned by no place as it is. */
  public action(action: PendingActionOf<PlaceOwner>): RuntimePendingActionSnapshot {
    if (action.kind === "timer" || action.kind === "permanentButton") {
      // EVIDENCE: invariant: a generated timer's or button's record has no creator fields, which the projection drops.
      return action as RuntimePendingActionSnapshot;
    }
    // A generated media record has no creator fields; today's shape gets them empty, which the projection drops anyway.
    if (action.kind === "media") {
      const { mediaId, ...rest } = action.media;
      return { ...action, media: { mediaId, handlerRootScopeId: null, captures: [], ...rest } };
    }
    if (!("place" in action)) return action;
    return this.#placed<RuntimePendingActionSnapshot>(action, action.kind, false);
  }

  /** `settlement` with today's owner in its place, in today's key order; one owned by no place as it is. */
  public settlement(settlement: SettlementOf<PlaceOwner>): RuntimeActionSettlementSnapshot {
    if (!("place" in settlement)) return settlement;
    return this.#placed<RuntimeActionSettlementSnapshot>(settlement, settlement.actionKind, true);
  }

  /**
   * `record`, of a kind `PLACED_KINDS` holds, with today's owner fields where its `place` stands: its instruction and
   * where it continues; an action's frame fields at a fresh frame's values; and, where its row says, the call frame and
   * the plan's destination of its instruction. A place-owned kind the table lacks throws.
   */
  #placed<Shaped extends object>(
    record: { readonly place: number },
    kind: string,
    settlement: boolean,
  ): Shaped {
    if (!placedKind(kind))
      throw new Error(`A ${kind} record names a place, which PLACED_KINDS has no row for.`);
    const { owningInstruction, continuationInstruction, ownerCallFrameId, scopeDepth, loopDepth } =
      this.#owner(record.place, kind);
    const destination = PLACED_KINDS[kind]!.destination
      ? { destinationTemporary: this.#destination(record.place, kind) }
      : null;
    const owner = settlement
      ? {
          owningInstruction,
          continuationInstruction,
          ...(destination === null ? {} : { ownerCallFrameId, ...destination }),
        }
      : {
          owningInstruction,
          continuationInstruction,
          ownerCallFrameId,
          scopeDepth,
          loopDepth,
          ...destination,
        };
    const shaped: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record))
      if (key === "place") Object.assign(shaped, owner);
      else shaped[key] = value;
    // EVIDENCE: invariant: a placed kind's record in today's shape is its own, its owner fields where `place` stands.
    return shaped as Shaped;
  }

  /** An answer's handoff with today's owner in its place, in today's key order. */
  public handoff(handoff: HandoffOf<PlaceOwner>): RuntimeInteractionResultHandoffSnapshot {
    const { owningInstruction, continuationInstruction } = this.#owner(
      handoff.place,
      handoff.actionKind,
    );
    const destination = this.#destination(handoff.place, handoff.actionKind);
    if (destination === null) throw new Error(`The ask at ${handoff.place} gives no result.`);
    return {
      actionKind: handoff.actionKind,
      actionId: handoff.actionId,
      owningInstruction,
      continuationInstruction,
      ownerCallFrameId: null,
      destinationTemporary: destination,
      result: handoff.result,
    };
  }

  /**
   * Today's owner of a record of `kind` at `place`: its instruction, where it continues, and a fresh frame's fields. A
   * kind that `PLACED_KINDS` says runs again at its re-entry continues at its own instruction, `place`'s of the plan,
   * which must be one of that kind; any other at the next, `place` an await.
   */
  #owner(place: number, kind: string): Pick<RuntimeDelayActionSnapshot, ActionOwnerField> {
    if (PLACED_KINDS[kind]?.reentry === true) {
      const instruction = (place - 1) / 2;
      if (this.#plan.instructions[instruction]?.kind !== kind)
        throw new Error(`A ${kind} record names ${place}, no re-entry of a ${kind}.`);
      return {
        owningInstruction: instruction,
        continuationInstruction: instruction,
        ownerCallFrameId: null,
        scopeDepth: 0,
        loopDepth: 0,
      };
    }
    const known = this.#awaits.get(place);
    if (known === undefined) throw new Error(`A record names ${place}, no await place.`);
    return {
      owningInstruction: known.instruction,
      continuationInstruction: known.instruction + 1,
      ownerCallFrameId: null,
      scopeDepth: 0,
      loopDepth: 0,
    };
  }

  /** The destination temporary of the instruction of `kind` whose await is `place`. */
  #destination(place: number, kind: string): number | null {
    const instruction = this.#plan.instructions[this.#owner(place, kind).owningInstruction];
    if (instruction?.kind !== kind || !("destinationTemporary" in instruction))
      throw new Error(`The await at ${place} is no ${kind}'s with a destination.`);
    return instruction.destinationTemporary;
  }
}

/**
 * The waiting fixtures the shared plays run, not every module (one with plays of its own may be absent): each with the
 * answers its play gives before its bound and the options it runs with.
 */
export const WAITING_FIXTURES: readonly (readonly [string, number, FreshRuntimeOptions])[] = [
  ["wait", 2, { seed: 7 }],
  ["paced-say", 2, { seed: 7 }],
  ["repeat", 2, { seed: 7 }],
  ["call", 1, { seed: 7 }],
  ["callee-waits", 2, { seed: 7 }],
  ["nested", 2, { seed: 7 }],
  ["fib", 0, { seed: 7 }],
  ["loop", 0, { seed: 7 }],
  ["shared", 1, { seed: 7 }],
  ["walk", 2, { seed: 7 }],
  ["pairs", 2, { seed: 7 }],
  ["defaults", 2, { seed: 7 }],
  ["startup", 1, { seed: 7 }],
  ["startup", 1, { seed: 7, globals: { zeta: 1, alpha: 2 } }],
  ["startup-fault", 0, { seed: 7 }],
  ["arguments", 0, { seed: 7 }],
  ["void", 0, { seed: 7 }],
  ["exit-root", 5, { seed: 7 }],
  ["exit-callee", 5, { seed: 7 }],
  ["fault-root", 5, { seed: 7 }],
  ["fault-callee", 5, { seed: 7 }],
  ["fault-nested", 5, { seed: 7 }],
  ["depth", 5, { seed: 7, maxCallDepth: 1 }],
  ["speakers", 5, { seed: 7 }],
  ["speaker-calls", 5, { seed: 7 }],
  ["speaker-goto", 5, { seed: 7 }],
  ["call-file", 5, { seed: 7 }],
  ["speaker-nested", 5, { seed: 7 }],
  ["speaker-nested", 5, { seed: 7, maxCallDepth: 1 }],
  ["prepared-text", 5, { seed: 7 }],
  ["prepared-text-fault", 5, { seed: 7 }],
  ["reference-store", 5, { seed: 7 }],
  ["reference-fault-root", 5, { seed: 7 }],
  ["reference-fault-callee", 5, { seed: 7 }],
  ["reference-across-ask", 5, { seed: 7 }],
  ["reference-nested-calls", 5, { seed: 7 }],
  ["reference-frozen", 5, { seed: 7 }],
  ["reference-past-use", 5, { seed: 7 }],
  ["reference-goto", 5, { seed: 7 }],
  ["reference-call-file", 5, { seed: 7 }],
  ["goto-label", 5, { seed: 7 }],
  ["goto-label-called", 5, { seed: 7 }],
  ["ask", 10, { seed: 7 }],
  ["ask-function", 10, { seed: 7 }],
  ["ask-loop", 10, { seed: 7 }],
  ["ask-kinds", 10, { seed: 7 }],
  ["ask-computed-fields", 10, { seed: 7 }],
  ["ask-computed-choice", 10, { seed: 7 }],
  ["ask-computed-controls", 10, { seed: 7 }],
  ["ask-computed-target", 10, { seed: 7 }],
  ["ask-form-fields", 10, { seed: 7 }],
  ["ask-form-shapes", 10, { seed: 7 }],
  ["ask-form-limits", 10, { seed: 7 }],
  ["ask-form-checked", 10, { seed: 7 }],
  ["speaker-mutations", 5, { seed: 7 }],
  ["speaker-mutation-references", 5, { seed: 7 }],
  ["speaker-mutation-staging", 5, { seed: 7 }],
  [
    "player-profile",
    5,
    { seed: 7, playerProfile: { firstName: "Sam", gender: "female", petNames: ["pet", "toy"] } },
  ],
  ["message-text", 2, { seed: 7 }],
  ["message-paths", 2, { seed: 7 }],
  ["wait-family", 20, { seed: 7 }],
  ["timer-ordered", 5, { seed: 7 }],
  ["storage", 5, { seed: 7, persistentScriptStorage: true }],
  ["storage-default-waits", 10, { seed: 7 }],
  ["storage-function", 5, { seed: 7, persistentScriptStorage: true }],
  ["stage-images", 5, { seed: 7 }],
  ["stage-image-value", 5, { seed: 7 }],
  ["tag-query-faults", 5, { seed: 7 }],
  ["script-tags", 5, { seed: 7 }],
  ["capture", 5, { seed: 7 }],
  ["capture-function", 5, { seed: 7 }],
  ["camera-view", 5, { seed: 7 }],
  ["file-roundtrip", 10, { seed: 7 }],
  ["file-json-defaults", 10, { seed: 7 }],
  ["file-contexts", 10, { seed: 7 }],
  ["timer-async", 0, { seed: 7 }],
  ["timer-goto", 0, { seed: 7 }],
  ["media-start", 5, { seed: 7 }],
  ["media-controls", 5, { seed: 7 }],
  ["media-stop", 5, { seed: 7 }],
  ["media-fault", 5, { seed: 7 }],
  ["media-transfer", 5, { seed: 7 }],
];

/**
 * A generated session's catch-up answers for `build`'s awaits and `speakers` and its timers' hooks over a table of
 * creators of their own and no frames, and the entries running as main's root region's (`frameRegion`), the three
 * arguments `generatedSessionState` takes after the speakers; a due timer round is not settled.
 */
export function withHooks(
  build: Pick<GeneratedBuild<GeneratedLibrary>, "awaits" | "facts" | "higherBlocks">,
  speakers: readonly NativeSpeaker[],
): readonly [GeneratedExecution, ReturnType<typeof creatorHooks>, { readonly region: number }] {
  const execution = generatedExecution(
    build,
    speakers,
    [],
    () => null,
    () => {
      throw new Error("This state settles no timer round.");
    },
  );
  return [execution, creatorHooks(execution, []), { region: -1 }];
}
