import assert from "node:assert/strict";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { ProjectImageFile } from "../../../src/image-catalog.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import type {
  GeneratedRunResult,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { RandomChoiceReceipt } from "../../../src/runtime/random/random-control.js";

// What the tests of a paused draw on generated code share (#3027 step 6): `paused-rounds.test.ts`, a round in catch-up,
// and `paused-statements.test.ts`, an author's draw at a statement stop.

export type Form = "release" | "debug";

export const SEED = 7;
/** The generator's states from the seed, by the published xorshift32 steps: the ID of each draw in order. */
export const STATES = ((): number[] => {
  const states = [SEED];
  for (let step = 0; step < 6; step++) {
    let state = states[step]!;
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    states.push(state >>> 0);
  }
  return states;
})();
export const NATURAL = { kind: "natural" } as const;

const builds = new Map<string, GeneratedBuild<GeneratedLibrary>>();
/**
 * The build of `files` (or of `main.tease` alone) in `form`, once per source, with the host builtins `builtins` and the
 * project's images `images`.
 */
export async function built(
  files: string | Readonly<Record<string, string>>,
  form: Form,
  builtins: readonly string[] = [],
  images: readonly ProjectImageFile[] = [],
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const sources = typeof files === "string" ? { "main.tease": files } : files;
  const key = `${form}\n${builtins.join(",")}\n${JSON.stringify(images)}\n${JSON.stringify(sources)}`;
  const known = builds.get(key);
  if (known !== undefined) return known;
  const { diagnostics, plan } = compileProject(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    builtins.length === 0 && images.length === 0
      ? undefined
      : { builtins: [...builtins], images: [...images] },
  );
  assert.deepEqual(
    diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    JSON.stringify(sources),
  );
  const { module, table } = generateJavaScript(plan!, form === "debug" ? { form } : {});
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: `PROGRAM_HEAD` writes `program(rt)` as the module's default export.
  const build = loadBuild(table, imported.default as ProgramFunction<GeneratedLibrary>);
  builds.set(key, build);
  return build;
}

export const receipts = (result: GeneratedRunResult): readonly RandomChoiceReceipt[] =>
  result.randomChoices ?? [];

/** What the session stands at: its whole state, its statement stop, and what Step is armed for. */
export function standing(session: GeneratedRuntimeSession) {
  return {
    view: session.inspectState(),
    stop: session.statementStop(),
    stepping: session.stepping(),
  };
}

/** The other form's build, and whether the paused session stands where only a debug build goes on. */
export interface Other {
  readonly build: GeneratedBuild<GeneratedLibrary>;
  readonly stepped: boolean;
}
type WhilePending =
  | readonly ["executes nothing", (s: GeneratedRuntimeSession) => GeneratedRunResult]
  | readonly [
      "refused",
      (s: GeneratedRuntimeSession) => GeneratedRunResult & { readonly outcome: unknown },
    ]
  | readonly ["changes nothing", (s: GeneratedRuntimeSession, other: Other) => void];
const nothing = (call: (s: GeneratedRuntimeSession) => GeneratedRunResult): WhilePending => [
  "executes nothing",
  call,
];
const refused = (
  call: (s: GeneratedRuntimeSession) => GeneratedRunResult & { readonly outcome: unknown },
): WhilePending => ["refused", call];
const unchanged = (call: (s: GeneratedRuntimeSession, other: Other) => void): WhilePending => [
  "changes nothing",
  call,
];
/**
 * Each public operation of a session while a draw is pending: one that runs code executes nothing, any other that
 * changes the session refuses as `randomDrawPending`, and a read, an export or a fork changes nothing. A member added
 * fails the type check until it is classed here.
 */
const WHILE_PENDING: { readonly [K in keyof GeneratedRuntimeSession]: WhilePending } = {
  run: nothing((s) => s.run()),
  runOn: nothing((s) => s.runOn()),
  step: nothing((s) => s.step()),
  stepToEvent: nothing((s) => s.stepToEvent()),
  observeTime: refused((s) => s.observeTime(9000)),
  reportMediaLoad: refused((s) => s.reportMediaLoad(1, { kind: "loaded", durationMs: 9000 })),
  completeAction: refused((s) => s.completeAction({ actionId: 2, kind: "delay" })),
  applyExternalStorageEdit: refused((s) => s.applyExternalStorageEdit({ key: "inside", value: 1 })),
  updateInteraction: refused((s) => s.updateInteraction({ actionId: 2 })),
  recordContinueCapture: refused((s) => s.recordContinueCapture({ nowMs: 1 })),
  pressPermanentButton: refused((s) => s.pressPermanentButton(1)),
  setDebugMode: refused((s) => s.setDebugMode(true)),
  // A request that does not fit the paused draw; one that fits is each case's resume.
  resumeRandomDraw: unchanged((s) => void s.resumeRandomDraw({ drawId: 1, outcome: "natural" })),
  view: unchanged((s) => void s.view()),
  statementStop: unchanged((s) => void s.statementStop()),
  eventStop: unchanged((s) => void s.eventStop()),
  stepping: unchanged((s) => void s.stepping()),
  standing: unchanged((s) => void s.standing()),
  missingNames: unchanged((s) => void s.missingNames()),
  ended: unchanged((s) => void s.ended()),
  callStack: unchanged((s) => void s.callStack()),
  temporalPresentation: unchanged((s) => void s.temporalPresentation()),
  answerPresentation: unchanged((s) => void s.answerPresentation()),
  stageProjection: unchanged((s) => void s.stageProjection()),
  mediaPlaybackProjection: unchanged((s) => void s.mediaPlaybackProjection()),
  permanentButtonProjection: unchanged((s) => void s.permanentButtonProjection()),
  inspectState: unchanged((s) => void s.inspectState()),
  variables: unchanged((s) => void s.variables()),
  exportSave: unchanged((s) => void s.exportSave()),
  savedValues: unchanged((s) => void s.savedValues()),
  fork: unchanged((s) => void s.fork().exportSave()),
  forkInto: unchanged((s, other) => {
    if (other.stepped && other.build.debug === null)
      assert.throws(() => s.forkInto(other.build), TypeError);
    else s.forkInto(other.build).exportSave();
  }),
};

/** Every operation while `drawId` is pending changes nothing of `session`, whose save is `saved`. */
export function holdsWhilePending(
  session: GeneratedRuntimeSession,
  release: boolean,
  drawId: number,
  saved: string,
  other: Other,
): void {
  for (const [name, entry] of Object.entries(WHILE_PENDING)) {
    if (release && (name === "step" || name === "stepToEvent")) continue;
    const stepping = session.stepping();
    if (entry[0] === "changes nothing") entry[1](session, other);
    else if (entry[0] === "executes nothing") assert.deepEqual(entry[1](session).events, [], name);
    else {
      const result = entry[1](session);
      assert.deepEqual(result.events, [], name);
      assert.deepEqual(result.outcome, { kind: "randomDrawPending", drawId }, name);
    }
    assert.equal(session.exportSave(), saved, `${name} changed the paused session`);
    assert.equal(session.stepping(), stepping, `${name} changed what Step is armed for`);
  }
  assert.equal(session.view().runnable, false);
}
