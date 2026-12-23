import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedProgram } from "../../../src/compiler/javascript/model.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import { runtimeTimedWork } from "../../../src/runtime/operations/timed-work.js";
import { CHILD_BOUND_MS } from "../../helpers/child-bound.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";

// The media tests' session of generated code, and edits of its saves.

/** No reading times. */
const IMMEDIATE = { seed: 0x1234_5678, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

async function generated(
  source: string,
  builtins: readonly string[],
  warnings: readonly string[] = [],
  made: (program: GeneratedProgram) => GeneratedProgram = (program) => program,
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const plan = compileValidPlan(source, { builtins: [...builtins] }, warnings);
  return loadPlay(plan, made(generateJavaScript(plan)));
}

/**
 * A session of generated code that runs when made and after every host input; after every step its save is read back
 * and must write the same text again. With reading times only if `pacing`.
 */
export class Session {
  readonly events: GeneratedEvent[] = [];
  /** The save after each step, in order. */
  readonly saves: string[] = [];
  #session: GeneratedRuntimeSession;

  private constructor(
    readonly build: GeneratedBuild<GeneratedLibrary>,
    pacing: boolean,
    readonly builtins: RuntimeCapabilities["builtins"],
    readonly restoring: boolean,
  ) {
    this.#session = createFreshGeneratedSession(
      build,
      pacing ? { seed: IMMEDIATE.seed } : IMMEDIATE,
      builtins,
    );
    this.#run();
  }

  static async of(
    source: string,
    options: {
      readonly pacing?: boolean;
      readonly builtins?: RuntimeCapabilities["builtins"];
      /** Continue each step from the session read back from its save, not from the live one. */
      readonly restoring?: boolean;
      /** The warnings its compile gives, by code in compiler order (`compileValidPlan`). */
      readonly warnings?: readonly string[];
      /** The module to play in place of the generator's, as an earlier generator made it. */
      readonly made?: (program: GeneratedProgram) => GeneratedProgram;
    } = {},
  ): Promise<Session> {
    const build = await generated(
      source,
      Object.keys(options.builtins ?? {}),
      options.warnings,
      options.made,
    );
    return new Session(
      build,
      options.pacing === true,
      options.builtins,
      options.restoring === true,
    );
  }

  get session(): GeneratedRuntimeSession {
    return this.#session;
  }

  /** Reports `mediaId` loaded, which the session accepts. */
  load(mediaId: number, durationMs: number): this {
    return this.#accepted(this.#session.reportMediaLoad(mediaId, { kind: "loaded", durationMs }));
  }

  /** Reports `mediaId` failed, which the session accepts. */
  fail(mediaId: number): this {
    return this.#accepted(this.#session.reportMediaLoad(mediaId, { kind: "failed" }));
  }

  /** Observes `nowMs` with progress `[mediaId, progressMs]` reports in each media's current segment. */
  at(nowMs: number, ...reports: readonly (readonly [number, number])[]): this {
    return this.#apply(this.#session.observeTime(nowMs, this.#reports(reports)));
  }

  /** Observes as `at` does, and runs nothing: the session stays at that host stop. */
  observe(nowMs: number, ...reports: readonly (readonly [number, number])[]): this {
    this.events.push(...this.#session.observeTime(nowMs, this.#reports(reports)).events);
    this.#restore();
    return this;
  }

  /** The session read back from its save. */
  restored(): GeneratedRuntimeSession {
    return restoreGeneratedSession(this.build, this.#session.exportSave(), this.builtins);
  }

  skip(): this {
    const gate = this.state().foregroundAction;
    assert.equal(gate?.kind, "chatPacingGate");
    return this.#apply(
      this.#session.completeAction({
        actionId: gate.actionId,
        actionKind: "chatPacingGate",
        payload: { kind: "skip" },
      }),
    );
  }

  state() {
    return this.#session.inspectState().state;
  }

  said(): string[] {
    return this.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  }

  warnings(): string[] {
    return this.events.flatMap((event) =>
      event.kind === "developerWarning" ? [`${event.code} ${event.message}`] : [],
    );
  }

  /** How a media settled, from its `actionCompleted` event; settled media that nothing reaches keep no record. */
  mediaSettlement(mediaId: number) {
    for (const event of this.events)
      if (
        event.kind === "actionCompleted" &&
        event.settlement.actionKind === "media" &&
        event.settlement.mediaId === mediaId
      )
        return event.settlement;
    return undefined;
  }

  media(mediaId: number) {
    return (
      this.activeMedia(mediaId) ??
      this.state().settledMedia.find((media) => media.mediaId === mediaId)
    );
  }

  activeMedia(mediaId: number) {
    for (const action of this.state().backgroundActions)
      if (action.kind === "media" && action.media.mediaId === mediaId) return action.media;
    return undefined;
  }

  #accepted(result: ReturnType<GeneratedRuntimeSession["reportMediaLoad"]>): this {
    assert.equal(result.outcome.kind, "accepted");
    return this.#apply(result);
  }

  #apply(result: { readonly events: readonly GeneratedEvent[] }): this {
    this.events.push(...result.events);
    this.#restore();
    this.#run();
    return this;
  }

  #run(): void {
    this.events.push(...this.#session.run().events);
    this.#restore();
  }

  #restore(): void {
    const save = this.#session.exportSave();
    this.saves.push(save);
    const restored = restoreGeneratedSession(this.build, save, this.builtins);
    assert.equal(restored.exportSave(), save, "a save reads back to itself");
    if (this.restoring) this.#session = restored;
  }

  #reports(reports: readonly (readonly [number, number])[]) {
    return reports.map(([mediaId, progressMs]) => ({
      mediaId,
      segment: this.activeMedia(mediaId)?.segment ?? 0,
      progressMs,
    }));
  }
}

/** Restores a save of `source` in a child, observes `nowMs` and runs; prints the save and the said lines. */
const BOUNDED_CATCH_UP = `
import { generateJavaScript } from "./dist/src/compiler/javascript/generate.js";
import { compileSource } from "./dist/src/compiler.js";
import { loadBuild } from "./dist/src/runtime/chain/build.js";
import { restoreGeneratedSession } from "./dist/src/runtime/chain/session.js";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const { source, save, nowMs, reports } = JSON.parse(input);
const plan = compileSource(source).plan;
const { module, table } = generateJavaScript(plan);
const imported = await import("data:text/javascript;base64," + Buffer.from(module).toString("base64"));
const session = restoreGeneratedSession(loadBuild(plan, table, imported.default), save);
const observed = session.observeTime(nowMs, reports);
const ran = session.run();
const said = [...observed.events, ...ran.events].flatMap((event) => (event.kind === "say" ? [event.text] : []));
process.stdout.write(JSON.stringify({ outcome: observed.outcome.kind, said, save: session.exportSave() }));
`;

/**
 * `session`, a session of `source`, observed at `nowMs` with media 1's progress `progressMs` and run in a child from its
 * save, which must finish within `CHILD_BOUND_MS`: committing silent passes one at a time would take days, so the bound
 * is a regression bound, not a target. Gives the said lines and the save's state.
 */
export function boundedCatchUp(
  source: string,
  session: Session,
  nowMs: number,
  progressMs: number,
): { readonly said: readonly string[]; readonly state: Record<string, unknown> } {
  const child = spawnSync(process.execPath, ["--input-type=module", "--eval", BOUNDED_CATCH_UP], {
    cwd: fileURLToPath(new URL("../../../..", import.meta.url)),
    input: JSON.stringify({
      source,
      save: session.session.exportSave(),
      nowMs,
      reports: [{ mediaId: 1, segment: session.activeMedia(1)!.segment, progressMs }],
    }),
    encoding: "utf8",
    timeout: CHILD_BOUND_MS,
  });
  assert.equal(child.error, undefined, `catch-up to ${nowMs} ms must finish within the bound`);
  assert.equal(child.status, 0, child.stderr);
  // EVIDENCE: fixture: the child prints plain JSON data in this shape.
  const result = JSON.parse(child.stdout) as { outcome: string; said: string[]; save: string };
  assert.equal(result.outcome, "observed");
  // EVIDENCE: fixture: a generated save is plain JSON data.
  const saved = JSON.parse(result.save) as { state: Record<string, unknown> };
  return { said: result.said, state: saved.state };
}

/** Where a host play continues after each operation: the session, the one read back from its save, or a fork of either. */
export type HostWay = "plain" | "restored" | "forked" | "restored and forked";

/**
 * `source`'s generated session played to its end, scheduled as a host would: run while
 * runnable, else load the first unloaded media, else observe the next deadline or 250 ms on while media plays, progress
 * at normal speed from each latest sample. After each operation it continues as `way` says. Gives each operation and
 * the save after it.
 */
export async function hostPlay(source: string, way: HostWay, durationMs = 1_000) {
  const build = await generated(source, []);
  let session = createFreshGeneratedSession(build, IMMEDIATE);
  // Each operation's whole result, by its step.
  const operations: {
    readonly step: string;
    readonly result: { readonly events: readonly GeneratedEvent[] };
  }[] = [];
  const saves: string[] = [];
  for (let count = 0; ; count += 1) {
    assert.ok(count < 2_000, `${source}: the host play ends`);
    const view = session.view();
    if (view.runnable) operations.push({ step: "run", result: session.run() });
    else if (view.status !== "waiting") break;
    else {
      const unloaded = view.backgroundActions.find(
        (action) => action.kind === "media" && !action.media.loaded,
      );
      if (unloaded?.kind === "media") {
        const result = session.reportMediaLoad(unloaded.media.mediaId, {
          kind: "loaded",
          durationMs,
        });
        operations.push({ step: "load", result });
      } else {
        const playing = view.backgroundActions.flatMap((action) =>
          action.kind === "media" && action.media.state === "running" ? [action.media] : [],
        );
        const deadlines = runtimeTimedWork(view).flatMap((work) =>
          work.kind === "media" ? [] : [work.deadlineMs],
        );
        if (playing.length > 0) deadlines.push(view.observedSessionTimeMs + 250);
        assert.ok(deadlines.length > 0, `${source}: a waiting play has timed work`);
        const nowMs = Math.min(...deadlines);
        const reports = playing.flatMap((media) => {
          const last = media.points.at(-1)!;
          return nowMs > last.atMs
            ? [
                {
                  mediaId: media.mediaId,
                  segment: media.segment,
                  progressMs: last.progressMs + (nowMs - last.atMs),
                },
              ]
            : [];
        });
        const result = session.observeTime(nowMs, reports);
        operations.push({ step: `observe ${nowMs}`, result });
      }
    }
    const save = session.exportSave();
    saves.push(save);
    if (way === "restored" || way === "restored and forked")
      session = restoreGeneratedSession(build, save);
    if (way === "forked" || way === "restored and forked") session = session.fork();
    assert.equal(
      session.exportSave(),
      save,
      `${source}: the ${way} play continues from the stop's save`,
    );
  }
  const said = operations.flatMap(({ result: { events } }) =>
    events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
  );
  return { operations, saves, said, status: session.view().status };
}
