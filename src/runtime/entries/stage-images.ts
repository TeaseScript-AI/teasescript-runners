import type { TagQueryExpressionPlan } from "../../plan/model.js";
import { matchTagQuery } from "../expression-rules/draws.js";
import { NULL_STAGE_IMAGE, stageImageOf } from "../statement-rules/media.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import { warn } from "./calls.js";
import { stopVideoForStage } from "./media.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace, sessionDraws } from "./support.js";

/**
 * The entries that show and hide the Stage image and query the catalogs of tagged images and scripts (`stageImageOf`,
 * `matchTagQuery`). None suspends or ends the run; a trace records the image they set and a query's draws; a fault
 * changes nothing. Each reads its operands as canonical copies; `tagQuery` builds per call its spans, draw context and
 * result, the caller's own. A save holds the Stage image (`stageImage`) and the tagged photos (`capturedImages`).
 */
export interface StageImageEntries {
  /**
   * `showImage <image>`, `P` its instruction's own place: `image` text or `null`, else `TSR050` at `P`'s span; for
   * `null`, `TSW011` numbered as `warn`'s (its `TSR101`) before anything changes; then `stopVideoForStage`, and the
   * Stage image is `image`.
   */
  showImage(constant: null, place: PlaceId, image: NativeValue): void;
  /**
   * `hideImage`, `P` its instruction's own place: `stopVideoForStage`, then the Stage image is `null`. It does not
   * fail.
   */
  hideImage(constant: null, place: PlaceId): void;
  /**
   * A tag query, `P` its span's place: `operands`, a new array evaluated in written order, checked in turn before any
   * match (a bound's `TSR080`, a tag list's `TSR081`, at its `K.operands` span), then `catalogs` and `capturedImages`:
   * `"list"` gives a new list of the matches' paths or script references, drawing nothing; `"random"` fails `TSR082` at
   * `P`'s span if none matches, else draws one from the session's generator (`TSR067` there in a start value).
   */
  tagQuery(
    constant: TagQueryConstant,
    place: PlaceId,
    operands: readonly NativeValue[],
  ): NativeValue;
}

/** A tag query's constant: the plan's query, with the place of each operand's span, in order, for its operands. */
export type TagQueryConstant = Pick<
  TagQueryExpressionPlan,
  "catalog" | "from" | "select" | "steps"
> & { readonly operands: readonly PlaceId[] };

/** The Stage image entries for the session `state` is. */
export function stageImageEntries<S extends EntryState<S>>(
  state: SessionState<S>,
): StageImageEntries {
  return {
    showImage: (_constant, place, image) =>
      atPlace(state, place, () => {
        const span = state.span(place);
        const shown = stageImageOf(toCanonical(image), span);
        // Numbered before the image is set, so that a fault there leaves the Stage as it was.
        if (shown === null) warn(state, "TSW011", NULL_STAGE_IMAGE, span);
        stopVideoForStage(state, place);
        state.snapshot.stageImage = shown;
        state.trace?.image(shown);
      }),
    hideImage: (_constant, place) =>
      atPlace(state, place, () => {
        stopVideoForStage(state, place);
        state.snapshot.stageImage = null;
        state.trace?.image(null);
      }),
    tagQuery: (constant, place, operands) =>
      atPlace(state, place, () => {
        const draws = sessionDraws(state, place);
        const query = {
          catalog: constant.catalog,
          from: constant.from,
          select: constant.select,
          steps: constant.steps,
          span: state.span(place),
          operands: constant.operands.map((operand) => ({ span: state.span(operand) })),
        };
        return fromCanonical(
          matchTagQuery(
            draws,
            state.catalogs,
            state.snapshot.capturedImages,
            query,
            operands.map((operand) => toCanonical(operand)),
          ),
        );
      }),
  };
}
