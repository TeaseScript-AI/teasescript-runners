import type { InstructionPlan, PlayMediaInstruction } from "../../plan/model.js";
import { type ChainFrame, type GeneratedState, runningBlock } from "./chain.js";
import { mediaPlays, owedCues } from "./creators.js";

// What a play's record keeps in a save while a block of it is outstanding (`README.md`, "A save"): a settled play's
// record names its `playMedia` instruction while a block of it is queued or runs, and a play's record, active or
// settled, how many crossings of each cue it still owes while a cue of it is queued. The reader holds each queued and
// running block of the play to them.

type Queue = GeneratedState["pendingTimerHandlers"];

/** The blocks of media `mediaId` queued in `queue` or running on `chain`: each function with its path in a save. */
function outstanding(mediaId: number, queue: Queue, chain: readonly ChainFrame[]) {
  const blocks = queue.flatMap((entry, index) =>
    "mediaId" in entry && entry.mediaId === mediaId
      ? [
          {
            functionId: entry.handlerFunctionId,
            path: `$.state.pendingTimerHandlers[${index}].handlerFunctionId`,
          },
        ]
      : [],
  );
  const running = runningBlock(chain);
  if (running !== undefined && "mediaId" in running.interruption)
    if (running.interruption.mediaId === mediaId)
      blocks.push({
        functionId: running.functionId,
        path: `$.state.chain[${chain.indexOf(running)}].functionId`,
      });
  return blocks;
}

/**
 * `state`'s settled media as a save holds it: a play with a block outstanding with, after its ID, the instruction its
 * blocks are of, which plan validation gives each block function, and what it owes (`owedCues`) where a cue is queued.
 */
export function savedSettledMedia(
  plan: InstructionPlan,
  state: Pick<GeneratedState, "settledMedia" | "pendingTimerHandlers">,
  chain: readonly ChainFrame[],
): readonly object[] {
  return state.settledMedia.map((media) => {
    const block = outstanding(media.mediaId, state.pendingTimerHandlers, chain)[0];
    if (block === undefined) return media;
    const instruction = mediaPlays(plan).get(block.functionId)!;
    // EVIDENCE: invariant: `mediaPlays` indexes only the plan's `playMedia` instructions.
    const play = plan.instructions[instruction] as PlayMediaInstruction;
    const owed = owedCues(play.cues, media.mediaId, state.pendingTimerHandlers);
    const { mediaId, ...rest } = media;
    return {
      mediaId,
      owningInstruction: instruction,
      ...(owed === null ? {} : { cuesOwed: owed }),
      ...rest,
    };
  });
}
