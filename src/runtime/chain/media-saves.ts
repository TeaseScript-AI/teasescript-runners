import { playsMedia } from "../../plan/instruction-roles.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import { type ChainFrame, type GeneratedState, runningBlocks } from "./chain.js";
import { owedCues } from "./creators.js";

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
  for (const running of runningBlocks(chain))
    if ("mediaId" in running.interruption && running.interruption.mediaId === mediaId)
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
  facts: ProgramFacts,
  state: Pick<GeneratedState, "settledMedia" | "pendingTimerHandlers">,
  chain: readonly ChainFrame[],
): readonly object[] {
  return state.settledMedia.map((media) => {
    const block = outstanding(media.mediaId, state.pendingTimerHandlers, chain)[0];
    if (block === undefined) return media;
    const instruction = facts.functions[block.functionId - 1]!.creator!;
    const play = facts.sites[instruction];
    if (!playsMedia(play))
      throw new Error(`The block ${block.functionId} of media ${media.mediaId} is of no play.`);
    const cues = play.cues.map(({ block }) => ({ functionId: block }));
    const owed = owedCues(cues, media.mediaId, state.pendingTimerHandlers);
    const { mediaId, ...rest } = media;
    return {
      mediaId,
      owningInstruction: instruction,
      ...(owed === null ? {} : { cuesOwed: owed }),
      ...rest,
    };
  });
}
