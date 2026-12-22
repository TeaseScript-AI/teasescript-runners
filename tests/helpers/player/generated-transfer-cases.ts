import assert from "node:assert/strict";

import { loadBuildSource } from "../../../player/engine-bridge/build-source.js";
import type { HeldBuild } from "../../../player/runtime/generated-runner.js";
import {
  createGeneratedPlayerSession,
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  playerRuntimeKeptStateJson,
  type PlayerRuntimeSession,
} from "../../../player/runtime/runtime-adapter.js";
import {
  sessionTransferText,
  type SessionTransfer,
} from "../../../player/persistence/session-transfer.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { serializeValidatedRuntimeJson } from "../../../src/runtime/snapshot/checkpoint-json.js";
import { SAVE_VERSION } from "../../../src/runtime/snapshot/snapshot-format.js";
import { waitingPlan } from "../generated-waiting/waiting-side.js";
import { rewrittenSave } from "../runtime/rewritten-save.js";

/*
 * The import cases of a session of generated code (`wait-say`), with the stage that refuses each and the refusal. The
 * Worker's transfer table checks each answer (`tests/bridge/player-bridge-transfer.test.ts`); the reader's own test
 * counts the program factory's runs.
 */

/** A refusal as the import's page receives it: its name and words, and a checkpoint error's code and path. */
export interface Refusal {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly path?: string;
}

export interface GeneratedTransferCase {
  readonly name: string;
  readonly stage: "read" | "review";
  readonly text: string;
  readonly expected: Refusal;
}

export const FIXTURE = "wait-say";
export const SCOPE = "development-package:story";

const OTHER_VERSION: Refusal = {
  name: "StorageTransferError",
  message:
    "This session comes from another version of this Tease or of the Playroom, so it can't continue here. Continue it where it was exported.",
};
/** Damage, whose reader's words `_cause` stay the refusal's cause: the page gets the sentence alone (84933). */
const damaged = (_cause: string): Refusal => ({
  name: "StorageTransferError",
  message:
    "This session is damaged, so it can't continue. Export it again in the browser where it was played.",
});
// A refusal outside the session reader's closed list (`playerRefusal`).
const UNREADABLE: Refusal = {
  name: "StorageTransferError",
  message:
    "This session could not be read. Export it again, then try importing the new file or text.",
};

/**
 * The fixture's generated build, its module's text through `edit`, a waiting session of it as exported with the save its
 * kept session holds, the build's plan and table texts, as the parent's page reads keeps against them, and the cases of
 * its import.
 */
export async function generatedTransferCases(
  edit = (module: string): string => module,
): Promise<{
  readonly build: HeldBuild;
  readonly planText: string;
  readonly tableText: string;
  readonly text: string;
  readonly kept: string;
  readonly cases: readonly GeneratedTransferCase[];
}> {
  const plan = waitingPlan(FIXTURE);
  const { table, module } = generateJavaScript(plan);
  const tableText = JSON.stringify(table);
  const build = await loadBuildSource(plan, tableText, edit(module));
  const session = createGeneratedPlayerSession(build.fresh({ wallClockMs: 0 }));
  const transferOf = (at: PlayerRuntimeSession): SessionTransfer => ({
    scope: SCOPE,
    release: null,
    name: null,
    session: createPlayerRuntimeRestorePoint(at),
    entries: [],
    media: [],
  });
  const text = await sessionTransferText(transferOf(session), false);
  const kept = playerRuntimeKeptStateJson(session);
  // EVIDENCE: fixture: the writer's text is a session transfer's JSON object.
  const exported = JSON.parse(text) as Record<string, Record<string, unknown>>;
  const save = exported.checkpoint!;
  assert.equal(save.format, "teasescript-save", "the cases' session is a generated build's");
  // EVIDENCE: fixture: a save's `code` is an object with its engine interface.
  const code = save.code as Record<string, unknown> & { readonly runtimeAbi: number };
  // EVIDENCE: fixture: a save's `state` is an object with its chain of frames.
  const state = save.state as Record<string, unknown> & { readonly chain: readonly object[] };
  const withSave = (change: Record<string, unknown>) =>
    JSON.stringify({ ...exported, checkpoint: { ...save, ...change } });
  const inPlace = (checkpoint: unknown) => JSON.stringify({ ...exported, checkpoint });
  const ended = observePlayerRuntimeTime(session, 20_500).session;
  const changedText = (from: string, find: string, replace: string) => {
    const changed = from.replace(find, replace);
    assert.notEqual(changed, from, find);
    return changed;
  };
  const at = (
    name: string,
    stage: GeneratedTransferCase["stage"],
    text: string,
    expected: Refusal,
  ): GeneratedTransferCase => ({ name, stage, text, expected });
  return {
    build,
    planText: serializeValidatedRuntimeJson(plan),
    tableText,
    text,
    kept,
    cases: [
      at(
        "another plan",
        "review",
        withSave({ code: { ...code, plan: `sha256:${"0".repeat(64)}` } }),
        OTHER_VERSION,
      ),
      at(
        "another engine interface",
        "review",
        withSave({ code: { ...code, runtimeAbi: code.runtimeAbi + 1 } }),
        OTHER_VERSION,
      ),
      at("another save version", "review", withSave({ version: SAVE_VERSION + 1 }), OTHER_VERSION),
      at(
        "an event today's check refuses",
        "read",
        JSON.stringify({ ...exported, events: [{ kind: "say" }] }),
        UNREADABLE,
      ),
      at(
        "that event in a save whose code's fields are out of order",
        "read",
        JSON.stringify({
          ...exported,
          checkpoint: {
            ...save,
            code: { runtimeAbi: code.runtimeAbi, plan: code.plan, generator: code.generator },
          },
          events: [{ kind: "say" }],
        }),
        damaged(
          "$.code must be an object of exactly plan, generator, runtimeAbi, in this order, each a plain value.",
        ),
      ),
      at(
        "a checkpoint of another format, as a Playroom before the switch exported one",
        "review",
        inPlace({ format: "teasescript-checkpoint", version: 132, plan: {}, snapshot: {} }),
        OTHER_VERSION,
      ),
      at(
        "a save whose format is no text",
        "review",
        withSave({ format: 1 }),
        damaged("The save is not of the format teasescript-save."),
      ),
      at(
        "a save version that is no whole number, whatever engine interface it names",
        "review",
        withSave({ version: 1.5, code: { ...code, runtimeAbi: code.runtimeAbi + 1 } }),
        damaged(`The save's version is not ${SAVE_VERSION}, the one this runtime reads.`),
      ),
      at(
        "a code with another field, whatever engine interface it names",
        "review",
        withSave({ code: { ...code, runtimeAbi: code.runtimeAbi + 1, extra: 1 } }),
        damaged(
          "$.code must be an object of exactly plan, generator, runtimeAbi, in this order, each a plain value.",
        ),
      ),
      at(
        "an engine interface that is none",
        "review",
        withSave({ code: { ...code, runtimeAbi: null } }),
        damaged(
          "The save names no engine interface: its runtimeAbi is not a positive whole number.",
        ),
      ),
      at(
        "a plan hash that is none",
        "review",
        withSave({ code: { ...code, plan: null } }),
        damaged("The save belongs to other code."),
      ),
      at(
        "a generator that is none",
        "review",
        withSave({ code: { ...code, generator: 0 } }),
        damaged("The save belongs to other code."),
      ),
      at(
        "a damaged state",
        "review",
        withSave({ state: { ...state, chain: [{ ...state.chain[0], place: 999_999 }] } }),
        damaged("The save is not the text the runtime wrote: its checksum does not match."),
      ),
      // A file a player edited, its checksum made again: refused at review, before an import replaces anything.
      at(
        "a state its build cannot decode, its checksum made again",
        "review",
        inPlace(
          JSON.parse(
            rewrittenSave(JSON.stringify(save), (edited) => {
              edited.activations = null;
            }),
          ),
        ),
        damaged("Cannot read properties of null"),
      ),
      at("a save of the first revision", "review", withSave({ version: 1 }), OTHER_VERSION),
      at(
        "a number JSON cannot hold",
        "review",
        changedText(
          text,
          '"state":{"status":"waiting","failure":null',
          '"state":{"status":"waiting","failure":1e309',
        ),
        damaged("The save is not the text the runtime wrote: its checksum does not match."),
      ),
      at("an ended session", "review", await sessionTransferText(transferOf(ended), false), {
        name: "StorageTransferError",
        message: "This session has ended, so there is nothing to continue.",
      }),
    ],
  };
}
