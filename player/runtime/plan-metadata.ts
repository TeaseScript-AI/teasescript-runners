import type { InstructionPlan } from "../../src/plan/model.js";
import { candidateTags, evaluateTagSteps } from "../../src/tag-query.js";
import type { PlayNeeds } from "./play-needs.js";

export function playNeeds(plan: InstructionPlan): PlayNeeds {
  return {
    stageImages: playerRuntimeStageImages(plan),
    ...planLockNeeds(plan),
    camera: planHasPhotoOrCameraViewInstruction(plan),
  };
}

/**
 * The Stage images a plan names before it runs, in plan order, for the Playroom to load ahead: the path of each
 * `showImage "<path>"`, and every package image a `showImage tagged …` can pick, whatever its comparisons and tag lists
 * read. An image path computed while the script runs is not among them.
 */
export function playerRuntimeStageImages(plan: InstructionPlan): readonly string[] {
  const paths = new Set<string>();
  for (const instruction of plan.instructions) {
    if (instruction.kind !== "showImage" || instruction.image === null) continue;
    const image = instruction.image;
    if (image.kind === "literal" && typeof image.value === "string") paths.add(image.value);
    if (image.kind !== "tagQuery" || image.catalog !== "images") continue;
    for (const candidate of plan.images) {
      const tags = candidateTags(candidate.tags);
      const picks = evaluateTagSteps(image.steps, (step) =>
        step.kind === "tag" ? tags.find(step) !== undefined : null,
      );
      if (picks !== false) paths.add(candidate.path);
    }
  }
  return [...paths];
}

/** Whether a plan locks or opens anything, and whether it encrypts, so the Playroom loads that code while it is online. */
function planLockNeeds(plan: InstructionPlan): {
  readonly locks: boolean;
  readonly encrypts: boolean;
} {
  const locks = plan.instructions.some((instruction) => instruction.kind === "lock");
  const encrypts = plan.instructions.some(
    (instruction) =>
      instruction.kind === "lock" &&
      (instruction.call === "encryptText" || instruction.call === "encryptFile"),
  );
  return { locks, encrypts };
}

/**
 * Whether a plan contains a photo-capture or camera-view instruction anywhere, also in a branch no run takes: every
 * file's root region, functions and block regions are among its instructions. `askImage` is neither.
 */
function planHasPhotoOrCameraViewInstruction(plan: InstructionPlan): boolean {
  return plan.instructions.some(
    (instruction) => instruction.kind === "capture" || instruction.kind === "showCamera",
  );
}
