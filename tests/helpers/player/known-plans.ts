import assert from "node:assert/strict";

import type { PlayerRuntimeSession } from "../../../player/runtime/runtime-adapter.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validatedPlanSha256 } from "../../../src/plan/plan-hash.js";
import type { ProgramFacts } from "../../../src/plan/program-facts.js";

/*
 * The plans a test process made builds of, by their hash, for the oracles that read a plan where a session holds its
 * table's facts. On a `globalThis` symbol the bundled helper copies share.
 */

const PLANS = Symbol.for("teasescript.tests.knownPlans");
const found = new WeakMap<ProgramFacts, InstructionPlan>();

function plans(): Map<string, InstructionPlan> {
  // EVIDENCE: invariant: only this module sets the symbol's property, to a map of plans by the hash a save names.
  const holder = globalThis as { [PLANS]?: Map<string, InstructionPlan> };
  return (holder[PLANS] ??= new Map());
}

export function knownPlan(plan: InstructionPlan): void {
  plans().set(`sha256:${validatedPlanSha256(plan)}`, plan);
}

/** The plan `session`'s build was made of, by the hash its save names. */
export function planOf(session: PlayerRuntimeSession): InstructionPlan {
  let plan = found.get(session.programFacts);
  if (plan === undefined) {
    const { code }: { readonly code: { readonly plan: string } } = JSON.parse(
      session.engine.exportSave(session),
    );
    plan = plans().get(code.plan);
    assert.ok(plan !== undefined, `A test made a build of the plan ${code.plan}.`);
    found.set(session.programFacts, plan);
  }
  return plan;
}
