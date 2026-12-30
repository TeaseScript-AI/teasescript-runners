import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";
import { testPlace } from "../../helpers/resume-place.js";
import { compileSource } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
  type Region,
} from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";

// A chain of author functions as deep as a test asks, run by a session of generated code: `f1` calls `f2`, and so on
// to the last function, which waits; main calls `f1`, stores its result and waits. Its program is made from the plan, in the waiting
// form, as a generated module's would be. It imports nothing of Node, so that a Worker of Node and of Chromium runs it.

/** The source of a chain of `depth` functions. */
export function deepChainSource(depth: number): string {
  const lines: string[] = [];
  for (let k = 1; k < depth; k += 1) lines.push(`function f${k} {`, `  return f${k + 1}()`, "}");
  lines.push(`function f${depth} {`, "  wait 1 s", `  return ${depth}`, "}");
  lines.push("let x = f1()", "wait 1 s", "exit", "");
  return lines.join("\n");
}

/** The plan of a chain of `depth` functions. */
export function deepChainPlan(depth: number): InstructionPlan {
  const compiled = compileSource(deepChainSource(depth));
  if (compiled.plan === null || compiled.diagnostics.length > 0)
    throw new Error(`The chain does not compile: ${compiled.diagnostics[0]?.message}`);
  return compiled.plan;
}

/** The first instruction of `kind` from `start` up to `end`. */
function first(plan: InstructionPlan, kind: string, start: number, end: number): number {
  for (let index = start; index < end; index += 1)
    if (plan.instructions[index]!.kind === kind) return index;
  throw new Error(`No ${kind} from instruction ${start}.`);
}

/** A slot's value as the region returns it: a slot the call's completion set holds a native value. */
function value(slot: unknown): NativeValue {
  if (slot === undefined) throw new Error("The call's destination is unset.");
  // EVIDENCE: invariant: the driver wrote the callee's returned value, a native value, to this slot.
  return slot as NativeValue;
}

/** The build of `plan`, a chain's: its table's places, and a program in the waiting form made from the plan. */
export function deepChainBuild(plan: InstructionPlan): GeneratedBuild<GeneratedLibrary> {
  const table = new ProgramTable(plan, validatedPlanSha256(plan));
  const root = plan.files[0]!;
  const call = first(plan, "callFunction", root.startInstruction, root.rootEndInstruction);
  const rootWait = first(plan, "wait", root.startInstruction, root.rootEndInstruction);
  const places = {
    call: table.place(call),
    declare: table.place(call + 1),
    wait: table.place(rootWait),
    exit: table.place(first(plan, "exit", root.startInstruction, root.rootEndInstruction)),
  };
  const regions = plan.functions.map((definition) => {
    const entry = 2 * definition.entryInstruction;
    const end = definition.endInstruction;
    const deeper = plan.instructions
      .slice(definition.entryInstruction, end)
      .findIndex((instruction) => instruction.kind === "callFunction");
    if (deeper !== -1) {
      const index = definition.entryInstruction + deeper;
      return {
        kind: "call" as const,
        id: definition.id,
        entry,
        place: 2 * index,
        at: table.place(index),
      };
    }
    const wait = first(plan, "wait", definition.entryInstruction, end);
    return {
      kind: "wait" as const,
      id: definition.id,
      entry,
      resume: testPlace(2 * wait + 1),
      at: table.place(wait),
    };
  });
  const program: ProgramFunction<GeneratedLibrary> = (rt) => {
    const second = { milliseconds: 1000 };
    const functions: Record<number, Region> = {};
    for (const region of regions)
      functions[region.id] =
        region.kind === "call"
          ? (frame) => {
              const slots = rt.load(frame);
              if (frame.place === region.entry) {
                rt.save(frame, region.place, [slots[0]]);
                return rt.call(region.at, []);
              }
              if (frame.place === region.place + 2) return value(slots[0]);
              throw new Error(`No resume place ${frame.place}.`);
            }
          : (frame) => {
              if (frame.place === region.entry)
                rt.wait(
                  { unit: null, duration: region.at, resume: region.resume },
                  region.at,
                  rt.duration(second, region.at),
                );
              if (rt.await(region.resume)) {
                rt.save(frame, region.resume, []);
                return rt.YIELD;
              }
              return plan.functions.length;
            };
    const resume = testPlace(2 * rootWait + 1);
    const file: Region = (frame) => {
      const slots = rt.load(frame);
      if (frame.place === 2 * call) {
        rt.save(frame, 2 * call, [slots[0]]);
        return rt.call(places.call, []);
      }
      if (frame.place === 2 * (call + 1)) {
        rt.declare({ name: "x" }, places.declare);
        frame.activation.bindings.set("x", value(slots[0]));
        slots[0] = undefined;
        rt.wait(
          { unit: null, duration: places.wait, resume },
          places.wait,
          rt.duration(second, places.wait),
        );
      }
      if (rt.await(resume)) {
        rt.save(frame, resume, [slots[0]]);
        return rt.YIELD;
      }
      return rt.exit(null, places.exit);
    };
    return { files: [file], functions };
  };
  return loadBuild(plan, table.table(planAnalyses(plan)), program);
}

/** What a chain's run gives: the frames standing while its deepest function waits, and main's `x` after. */
export interface DeepChainResult {
  readonly framesAtWait: number;
  readonly x: unknown;
}

/** Runs a chain of `plan`'s functions at `maxCallDepth`: to the deepest wait, then on to main's. */
export function runDeepChain(plan: InstructionPlan, maxCallDepth: number): DeepChainResult {
  const session = createFreshGeneratedSession(deepChainBuild(plan), { seed: 1, maxCallDepth });
  session.run();
  const framesAtWait = session.inspectState().chain.length;
  session.observeTime(1000);
  session.run();
  const x = session.inspectState().chain[0]?.bindings.find((binding) => binding.name === "x");
  return { framesAtWait, x: x?.value };
}
