// A script played on its generated code at zero reading time, for the runtime's tests (#1695): once to its first stop
// on the compiler side's shared build (`firstStop`, #5179), or across its waits, restored and forked at each stop.
import assert from "node:assert/strict";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { ProjectImageFile } from "../../../src/image-catalog.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { loadBuild, type ProgramFunction } from "../../../src/runtime/chain/build.js";
import type { GeneratedSessionView } from "../../../src/runtime/chain/host-operations.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { runtimeTimedWork } from "../../../src/runtime/operations/timed-work.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { compileValidPlan } from "../compile-valid-plan.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { loadPlay } from "../expected-play/trace.js";
import type { ImmediatePacingRuntimeOptions } from "../immediate-pacing-runtime.js";
import { firstStop, saidTexts } from "../type-core/emitted-build.js";

/**
 * How a play starts: the fresh session's options (host globals too), the host's builtins, the package's images, the
 * source's warnings.
 */
export interface PlayOptions extends ImmediatePacingRuntimeOptions {
  readonly builtins?: Parameters<typeof firstStop>[3];
  readonly images?: readonly ProjectImageFile[];
  /** The codes of the warnings the source gives, in compiler order; it gives no other diagnostic. */
  readonly warnings?: readonly string[];
}

/** A script: one source, or a project's files, `main.tease` among them. */
export type Script = string | readonly { readonly path: string; readonly source: string }[];

/** `script`'s plan, compiled knowing the host's globals and builtins and the package's images the play gives it. */
function compiled(script: Script, { builtins, globals, images, warnings = [] }: PlayOptions) {
  const options = {
    ...(builtins === undefined ? {} : { builtins: Object.keys(builtins) }),
    ...(globals === undefined ? {} : { globals: Object.keys(globals) }),
    ...(images === undefined ? {} : { images }),
  };
  if (typeof script === "string") return compileValidPlan(script, options, warnings);
  const result = compileProject(script, options);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
    warnings.map((code) => `warning ${code}`),
  );
  assert.notEqual(result.plan, null);
  return result.plan!;
}

/**
 * `script`, which compiles with no diagnostic but its `warnings`, run on its generated code to its first stop (its end,
 * a failure or a wait): the session's status and failure then, the run's events, what they say, and the session, to
 * read its state.
 */
export function playValid(script: Script, options: PlayOptions = {}) {
  const { builtins, images: _images, warnings: _warnings, ...fresh } = options;
  const { status, events, session } = firstStop(
    compiled(script, options),
    fresh,
    undefined,
    builtins,
  );
  return { status, failure: session.view().failure, events, said: saidTexts(events), session };
}

/** How a play across waits ends: as the test expects it, `halted` unless it says `failed`. */
export interface ContinuedOptions extends PlayOptions {
  readonly ending?: "halted" | "failed";
  /** Names the play in a failed assertion; by default the source's first line, or `main.tease` for a project. */
  readonly scenarioName?: string;
  /** How long each media the script loads plays; a script whose media is never loaded needs none. */
  readonly mediaDurationMs?: number;
  /** The permanent button a host presses at a stop, given the session and the play's events so far, or `null`. */
  readonly press?: (
    session: GeneratedRuntimeSession,
    events: readonly GeneratedEvent[],
  ) => number | null;
}

/**
 * The build `playContinued` plays in place of the compiled plan's own, for a form no script gives (`withLevels`).
 * `playToEnd` has no such option: its first play is the compiled plan's.
 */
interface BuiltOption {
  /** The script's plan, where the test compiled it itself. */
  readonly plan?: InstructionPlan;
  readonly built?: (compiled: InstructionPlan) => {
    readonly plan: InstructionPlan;
    readonly module: string;
    readonly table: object;
  };
}

/**
 * `script` played to its end, a host serving each stop (`hostStep`): plainly, and restored or forked after each
 * operation that leaves a stop or an end. The plays must agree operation by operation, each host operation accepted,
 * a continued session saving as its source, and events in sequence order. A play that never waits is refused. A save
 * leaves out how often the flow broke (`FlowBreaks`), so only a fork is held to that.
 */
export async function playContinued(script: Script, options: ContinuedOptions & BuiltOption = {}) {
  const {
    builtins,
    images: _images,
    warnings: _warnings,
    ending = "halted",
    scenarioName,
    mediaDurationMs,
    press,
    plan: own,
    built = (plan) => ({ plan, ...generateJavaScript(plan) }),
    ...fresh
  } = options;
  const name =
    scenarioName ?? (typeof script === "string" ? script.split("\n", 1)[0]! : "main.tease");
  const { plan, ...program } = built(own ?? compiled(script, options));
  const build = await loadPlay(plan, program);
  const play = (at: (session: GeneratedRuntimeSession) => GeneratedRuntimeSession) => {
    let session = createFreshGeneratedSession(
      build,
      { ...fresh, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 },
      builtins,
    );
    const operations: {
      outcome: string | null;
      events: readonly GeneratedEvent[];
      view: GeneratedSessionView;
      state: unknown;
    }[] = [];
    // One operation's result as the host sees it, then the session it continues on.
    const operated = (events: readonly GeneratedEvent[], outcome: string | null = null) => {
      operations.push({ outcome, events, view: session.view(), state: session.inspectState() });
      if (session.view().status !== "ready") {
        const before = session.exportSave();
        session = at(session);
        assert.equal(
          session.exportSave(),
          before,
          `${name}: a continued session saves as its save`,
        );
      }
    };
    operated(session.run().events);
    let waits = 0;
    for (let view = session.view(); view.status === "waiting"; view = session.view()) {
      waits += 1;
      assert.ok(waits <= STOP_LIMIT, `${name}: more than ${STOP_LIMIT} waits`);
      const events = operations.flatMap((operation) => operation.events);
      const step = hostStep(session, press?.(session, events) ?? null, mediaDurationMs, name);
      const [accepted, served] =
        "press" in step
          ? ["pressed", session.pressPermanentButton(step.press)]
          : "load" in step
            ? [
                "accepted",
                session.reportMediaLoad(step.load, { kind: "loaded", durationMs: step.durationMs }),
              ]
            : ["observed", session.observeTime(step.nowMs, step.reports)];
      assert.equal(served.outcome.kind, accepted, `${name}: the host's operation is ${accepted}`);
      operated(served.events, served.outcome.kind);
      operated(session.run().events);
    }
    return { operations, waits, session };
  };
  const plain = play((session) => session);
  assert.ok(plain.waits > 0, `${name}: never waits, so nothing is restored or forked`);
  const saved = ({ operations }: typeof plain) =>
    operations.map((operation) => ({ ...operation, view: { ...operation.view, flowBreaks: 0 } }));
  const restored = play((session) =>
    restoreGeneratedSession(build, session.exportSave(), builtins),
  );
  assert.deepEqual(saved(restored), saved(plain), `${name}: restored after every stop`);
  const forked = play((session) => session.fork());
  assert.deepEqual(forked.operations, plain.operations, `${name}: forked after every stop`);
  const view = plain.session.view();
  assert.equal(view.status, ending, `${name}: ends ${ending}`);
  const events = plain.operations.flatMap((operation) => operation.events);
  for (let index = 1; index < events.length; index += 1)
    assert.ok(
      events[index]!.sequence > events[index - 1]!.sequence,
      `${name}: events in sequence order`,
    );
  return { events, said: saidTexts(events), failure: view.failure, session: plain.session };
}

/** The most waits a play across waits makes: a test's script waits a handful of times. */
const STOP_LIMIT = 1_000;

/**
 * `script` played to its end: as `playContinued` plays it where its first stop is a wait, else to that first stop, which
 * must be the ending the test expects, `halted` unless it says `failed`. A script that waits plays to its first stop
 * once more than `playContinued` alone plays it.
 */
export async function playToEnd(script: Script, options: ContinuedOptions = {}) {
  const {
    ending = "halted",
    scenarioName,
    mediaDurationMs: _media,
    press: _press,
    ...start
  } = options;
  const first = playValid(script, start);
  if (first.status === "waiting") return playContinued(script, options);
  const name =
    scenarioName ?? (typeof script === "string" ? script.split("\n", 1)[0]! : "main.tease");
  assert.equal(first.status, ending, `${name}: ends ${ending}`);
  return first;
}

/** How often a host reports a playing media's progress, in scene milliseconds. */
const MEDIA_STEP_MS = 250;

/**
 * What a host does at a stop: the press it chose; else the load of a media not yet loaded; else the observation of the
 * earliest due work (a delay, reading time, timer or button timeout) or of the next progress report of a playing
 * media, which plays at normal speed from its latest report.
 */
function hostStep(
  session: GeneratedRuntimeSession,
  pressed: number | null,
  mediaDurationMs: number | undefined,
  name: string,
) {
  if (pressed !== null) return { press: pressed };
  const view = session.view();
  const unloaded = view.backgroundActions.find(
    (action) => action.kind === "media" && !action.media.loaded,
  );
  if (unloaded?.kind === "media") {
    assert.ok(mediaDurationMs !== undefined, `${name}: a play with media needs mediaDurationMs`);
    return { load: unloaded.media.mediaId, durationMs: mediaDurationMs };
  }
  const playing = view.backgroundActions.flatMap((action) =>
    action.kind === "media" && action.media.state === "running" ? [action.media] : [],
  );
  const deadlines = runtimeTimedWork(view).flatMap((work) =>
    work.kind === "media" ? [] : [work.deadlineMs],
  );
  if (playing.length > 0) deadlines.push(view.observedSessionTimeMs + MEDIA_STEP_MS);
  assert.ok(deadlines.length > 0, `${name}: a stop this play cannot serve`);
  const nowMs = Math.min(...deadlines);
  const reports = playing.flatMap((media) => {
    const last = media.points.at(-1)!;
    return nowMs > last.atMs
      ? [
          {
            mediaId: media.mediaId,
            segment: media.segment,
            progressMs: last.progressMs + nowMs - last.atMs,
          },
        ]
      : [];
  });
  return { nowMs, reports };
}

/**
 * `source` run on its generated build to its first stop, which must be a wait, and its save then, as plain data: for a
 * test that edits a save and restores it (`restore`).
 */
export async function savedAtFirstStop(source: string, options: PlayOptions = {}) {
  const { session, restore } = await freshPlay(source, options);
  session.run();
  assert.equal(session.view().status, "waiting", "the save is taken at a wait");
  // EVIDENCE: validation: a save's text is a JSON object (`exportSave`), which a test edits as plain data.
  const save = JSON.parse(session.exportSave()) as SaveData;
  return {
    save,
    /** The session a save's data restores to, as a host's restore reads its text. */
    restore: (data: SaveData) => restore(JSON.stringify(data)),
  };
}

/**
 * A fresh session of `script`'s generated build, not yet run, and the restore of a save's text on that build: for a
 * test that changes the host between creating and running a session, or restores a save it made.
 */
export async function freshPlay(script: Script, options: PlayOptions = {}) {
  const { builtins, images: _images, warnings: _warnings, ...fresh } = options;
  const plan = compiled(script, options);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(
    build,
    { ...fresh, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 },
    builtins,
  );
  return { session, restore: (text: string) => restoreGeneratedSession(build, text, builtins) };
}

/** A generated save as plain data: its state holds each activation's named bindings. */
export interface SaveData {
  readonly state: {
    readonly activations: readonly {
      readonly bindings: { readonly name: string; value: SerializableRuntimeValue }[];
    }[];
  } & Record<string, unknown>;
}

/** The value of the binding `name` of the save's first activation, the script's root, as plain data to edit. */
export function savedBinding(save: SaveData, name: string): SerializableRuntimeValue {
  const binding = save.state.activations[0]?.bindings.find((entry) => entry.name === name);
  assert.ok(binding !== undefined, `the save holds no ${name}`);
  return binding.value;
}

/** The debug form's build of `source`, whose sessions stop before each statement (#3027). */
export async function debugBuild(source: string) {
  const plan = compileValidPlan(source);
  const { module, table } = generateJavaScript(plan, { form: "debug" });
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the generator writes `program(rt, d)` in the debug form as the default export.
  return loadBuild(plan, table, imported.default as ProgramFunction<GeneratedLibrary>);
}
