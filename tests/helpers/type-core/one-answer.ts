// A row's one answer on the type checker's route (#6372): whether it plans and each diagnostic as `severity code@start`
// in the compiler's order, alike in each held mode, or the route's refusal as `what@start`.

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { shown, spanIn } from "../type-core-answer-pairs.js";
import { HELD_MODES } from "../type-core-held-host.js";
import { answered } from "./type-core-candidate-asks-setup.js";

export interface OneAnswer {
  readonly plan: boolean;
  readonly diagnostics: readonly string[];
}
export type Routed = OneAnswer | { readonly refused: string };

const OPTIONS = { globals: ["hostValue"] };

/** `source`, as `main.tease` with the host global `hostValue`, in each held mode: the answer they share, each one's plan. */
export function routed(source: string): {
  readonly answer: Routed;
  readonly plans: readonly InstructionPlan[];
} {
  const files = [{ path: "main.tease", source }];
  const plans: InstructionPlan[] = [];
  const answers = HELD_MODES.map((mode): Routed => {
    try {
      const { plan, diagnostics } = mode.run(() =>
        compileProjectWithBackend(files, OPTIONS, CORE_BACKEND),
      );
      if (plan !== null) plans.push(plan);
      return {
        plan: plan !== null,
        diagnostics: diagnostics.map(
          ({ severity, code, span }) => `${severity} ${code}@${span.start.offset}`,
        ),
      };
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      return { refused: `${error.what}@${error.site.start}` };
    }
  });
  for (const [index, answer] of answers.entries())
    assert.deepEqual(answer, answers[0], `${HELD_MODES[index]!.name}: ${source}`);
  return { answer: answers[0]!, plans };
}

/** Each stated diagnostic, `severity code site` with the site in `spanIn`'s form, as `severity code@start`. */
export function sitedIn(source: string, ...stated: readonly string[]): string[] {
  return stated.map((line) => {
    const [severity, code, ...site] = line.split(" ");
    return `${severity} ${code}@${spanIn(source, site.join(" ")).start}`;
  });
}

/** How `real` differs from `stated`: nothing where they are equal, the order of the diagnostics included. */
export function answerDifferences(stated: OneAnswer, real: Routed): string[] {
  return isDeepStrictEqual(stated, real) ? [] : [`${shown(real)}, stated ${shown(stated)}`];
}

/** `source` gives `stated` in each held mode, and `play` holds for each mode's plan. */
export function answers(
  source: string,
  stated: OneAnswer,
  play: (plan: InstructionPlan) => void = () => {},
): void {
  const { answer, plans } = routed(source);
  assert.deepEqual(answerDifferences(stated, answer), [], source);
  for (const plan of plans) play(plan);
}

/** How a run of `plan` ends, played as `answered` plays it: its status and the code it fails with, `-` for none. */
const ended = (plan: InstructionPlan, hostValue: SerializableRuntimeValue): string =>
  answered(plan, hostValue).replace(/@\S+/u, "").split(" after ")[0]!;

/** `answers`, with each host value's run in each mode as `played` states it (`ended`). */
export function answersWithRuns(
  source: string,
  stated: OneAnswer,
  played: readonly (readonly [SerializableRuntimeValue, string])[],
): void {
  answers(source, stated, (plan) =>
    assert.deepEqual(
      played.map(([hostValue]) => [hostValue, ended(plan, hostValue)]),
      played,
      source,
    ),
  );
}
