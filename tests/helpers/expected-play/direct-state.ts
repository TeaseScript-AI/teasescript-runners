import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import type { GeneratedState } from "../../../src/runtime/chain/chain.js";
import {
  freshGeneratedState,
  type GeneratedStateView,
  generatedSessionState,
} from "../../../src/runtime/chain/session.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import { runtimeLibrary } from "../../../src/runtime/entries/library.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import { nativeSpeakers } from "../../../src/runtime/native/operations/speakers.js";
import { fromCanonical } from "../../../src/runtime/native/values/codec.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { copyPlainData } from "../../../src/runtime/values/plain-data.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { withHooks } from "../generated-waiting/waiting-side.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";
import type { GeneratedTable } from "../../../src/plan/generated-table.js";

/**
 * The library over the production session's state of `plan`, for direct calls: fresh, or a copy of `adopt` (a
 * session's inspected state); `globals` added. Places: `built` as given, else a place per instruction (place 0 is
 * main's first); the entries run in main's root region. A place must be the table's, a say's constant its
 * plan's say's.
 */
export function directState(
  plan: InstructionPlan,
  options: {
    readonly built?: GeneratedTable;
    readonly fresh?: FreshRuntimeOptions;
    readonly adopt?: GeneratedStateView;
    readonly globals?: Readonly<Record<string, SerializableRuntimeValue>>;
    readonly builtins?: RuntimeCapabilities["builtins"];
  } = {},
) {
  const table = new ProgramTable(plan, validatedPlanSha256(plan));
  plan.instructions.forEach((_, index) => table.place(index));
  const build = loadBuild(plan, options.built ?? table.table(planAnalyses(plan)), () => ({
    files: [],
    functions: {},
  }));
  const { snapshot, globals, speakers } = startOf(build, options.fresh, options.adopt);
  for (const [name, value] of Object.entries(options.globals ?? {}))
    globals.set(name, fromCanonical(value));
  const state = generatedSessionState(
    build,
    snapshot,
    globals,
    speakers,
    ...withHooks(build, speakers),
    options.builtins,
  );
  return { rt: runtimeLibrary(state), state, table };
}

/** A fresh state of `build`'s plan with `fresh`, or a copy of `adopt`, and its globals' and speakers' native owners. */
function startOf(
  build: Parameters<typeof freshGeneratedState>[0],
  fresh: FreshRuntimeOptions = { seed: 7 },
  adopt?: GeneratedStateView,
) {
  if (adopt === undefined) {
    const { state, globals, speakers } = freshGeneratedState(build, fresh);
    return { snapshot: state, globals, speakers };
  }
  const { speakers, ...fields } = copyPlainData(adopt.state, "fork");
  // The globals' list stays empty: their owner is the map.
  const snapshot: GeneratedState = { ...fields, globals: [] };
  return {
    snapshot,
    globals: new Map(adopt.globals.map(({ name, value }) => [name, fromCanonical(value)])),
    speakers: nativeSpeakers(speakers),
  };
}
