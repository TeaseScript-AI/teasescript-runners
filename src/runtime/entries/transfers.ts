import { beforePlace } from "../../plan/instruction-places.js";
import type { PlanDestination } from "../../plan/model.js";
import type { ProgramFacts, SiteOf } from "../../plan/program-facts.js";
import type { GeneratedBuild } from "../chain/build.js";
import { type Creators, leaveActivations } from "../chain/creators.js";
import type { GeneratedState } from "../chain/chain.js";
import { toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import { callTooDeep } from "../operations/support.js";
import {
  fileAlreadyRunning,
  missingEnding,
  missingScene,
  noFileCaller,
  pickedIndex,
  resolveDestination,
} from "../operations/transfers.js";
import { CALL, type Call, type ChainCalls } from "./await.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace, faultsAt, sameSpan } from "./support.js";
import { runsNothing } from "../scopes/activation-validation.js";
import type { ActivationRecord } from "../snapshot/save-records.js";

/**
 * What a region returns to the driver once a transfer's entry recorded it (`gotoFile`, `end`, `gotoLabel`): one frozen
 * object, compared by identity.
 */
export type Goto = typeof GOTO;

export const GOTO: { readonly goto: true } = Object.freeze({ goto: true });

/**
 * The transfers of a region in the waiting form (`../operations/transfers.ts`), which a session of
 * generated code composes with the library's, each called from a root, a function or a block frame, with no slot to
 * unset nor loop to end before a `goto` or an `end`. Each takes its transfer from the play's facts at its `P`,
 * that instruction's own place with no operand path, the same `P` for every entry of one transfer; `K` is `null`.
 */
export interface TransferEntries {
  readonly GOTO: Goto;
  /**
   * `return rt.gotoFile(null, P);`, or with `v` for a computed destination: it checks an absent or foreign `P`
   * (`state.here`), a constant, a `P` no file `goto`'s own (`transferAt`) and a pending request, then a missing or
   * unexpected `v` and the destination (`destinationOf`); it leaves the innermost activation (`leaveInnermost`, at
   * `P`'s span) and gives `rt.GOTO` for `replaceInnermostRoot`.
   */
  gotoFile(constant: null, place: PlaceId, value?: NativeValue): Goto;
  /**
   * Before a computed file `call`'s destination: `rt.beginCallFile(null, P);`, then the destination expression into
   * `v`, then `SAVE(2i); return rt.callFile(null, P, v);`. Its defects a constant, a `P` no file `call`'s own
   * (`transferAt`), one whose destination is not computed, and a foreign `P` (`atPlace`); then the call depth,
   * checked before the destination is evaluated (`checkCallDepth`, at `P`).
   */
  beginCallFile(constant: null, place: PlaceId): void;
  /**
   * `SAVE(2i); return rt.callFile(null, P);`, or with `v` (`beginCallFile`): it checks a constant, a `P` no file
   * `call`'s own (`transferAt`), a foreign `P` (`atPlace`), a frame not saved at `P`'s `2i`, a pending request; then,
   * at `P`, the depth in every form (`checkCallDepth`), a missing or unexpected `v` and the destination by `call`'s
   * rules (`destinationOf`), the running file refused (`fileAlreadyRunning`); it gives `rt.CALL` for `pushFile`.
   */
  callFile(constant: null, place: PlaceId, value?: NativeValue): Call;
  /**
   * `return rt.end(null, P);`: its defects an absent or foreign `P`, a constant, a `P` no `end`'s own and a pending
   * request. The `end` that closes a file's root is `TSR072` at `P` unless a file call waits and the file runs nothing;
   * a written one with no file call waiting is `TSR066`. It leaves the innermost activation, for `endActivation`.
   */
  end(constant: null, place: PlaceId): Goto;
  /**
   * A `goto` of a label, `return rt.gotoLabel(null, P);`: its defects an absent or foreign `P` (`state.here`), a
   * constant, a `P` no label `goto`'s own, then a pending request. It leaves the activation it continues,
   * its frame's, and every activation above it, or, where the chain left it, it and the innermost one
   * (`leaveActivations`, at `P`'s span); it gives `rt.GOTO` for `resetToLabel`.
   */
  gotoLabel(constant: null, place: PlaceId): Goto;
}

/** What the transfer entries read of a session's state. */
type TransferState = Pick<
  SessionState<GeneratedState>,
  | "snapshot"
  | "events"
  | "timers"
  | "span"
  | "instructionSpan"
  | "here"
  | "randomControl"
  | "placeInstruction"
  | "trace"
>;

/**
 * The transfer entries of the session `state` is: `build` gives its facts and its table's places, `calls` is its chain's
 * request field, which the driver takes with the region's result, and `creators` who started each of its timers.
 */
export function transferEntries(
  state: TransferState,
  build: Pick<GeneratedBuild<unknown>, "facts" | "places">,
  calls: ChainCalls,
  creators: Creators,
): TransferEntries {
  // The activations in `left` are left at `P`, which its entry checked: their non-persistent timers stop and their
  // non-persistent buttons go. It answers whether that cleanup committed an event: only a completion grows the list.
  const leave = (place: PlaceId, left: ReadonlySet<ActivationRecord>): boolean => {
    const before = state.events.length;
    faultsAt(state, place, () =>
      leaveActivations(
        state.snapshot,
        creators,
        left,
        state.span(place),
        state.events,
        state.timers,
        calls.chain,
      ),
    );
    return state.events.length > before;
  };
  // The innermost activation is left, which the calls above it share, a block above it running in its creator's.
  const leaveInnermost = (place: PlaceId): boolean => {
    const root = calls.chain.findLast((frame) => frame.kind === "root");
    if (root === undefined) throw new Error("A transfer ran on a chain with no root frame.");
    return leave(place, new Set([root.activation]));
  };
  return {
    GOTO,
    gotoFile: (constant, place, value) => {
      state.here(place);
      if (constant !== null)
        throw new Error("gotoFile takes no constant: its destination is the plan's at its place.");
      const instruction = transferAt(build, place, "goto");
      if (calls.request !== null)
        throw new Error("A region transferred before it returned for its earlier request.");
      // The destination's faults come before anything is removed.
      const destination = destinationOf(state, build.facts, instruction, place, value);
      calls.request = { goto: destination, cleanupCommitted: leaveInnermost(place) };
      return GOTO;
    },
    beginCallFile: (constant, place) => {
      if (constant !== null) throw new Error("beginCallFile takes no constant.");
      if (transferAt(build, place, "call").destination.kind !== "computed")
        throw new Error(`The place ${place} is no computed call of a file's own place.`);
      atPlace(state, place, () => checkCallDepth(state, calls, place));
    },
    callFile: (constant, place, value) => {
      if (constant !== null)
        throw new Error("callFile takes no constant: its destination is the plan's at its place.");
      const instruction = transferAt(build, place, "call");
      return atPlace(state, place, () => {
        if (calls.chain.at(-1)!.place !== beforePlace(build.places[place]!.instruction))
          throw new Error(`A region called the file at place ${place} without saving at its call.`);
        if (calls.request !== null)
          throw new Error("A region called a file before it returned for its earlier request.");
        checkCallDepth(state, calls, place);
        const destination = destinationOf(state, build.facts, instruction, place, value);
        const root = calls.chain.findLast((frame) => frame.kind === "root");
        if (destination.file === root?.activation.file)
          throw fileAlreadyRunning(build.facts.files[destination.file]!.path, state.span(place));
        calls.request = { callFile: destination };
        return CALL;
      });
    },
    end: (constant, place) => {
      state.here(place);
      if (constant !== null) throw new Error("end takes no constant.");
      const at = build.places[place];
      const instruction = build.facts.sites[at?.instruction ?? -1];
      if (instruction?.kind !== "end" || !sameSpan(at!.span, instruction.span))
        throw new Error(`The place ${place} is no end's own place.`);
      // The chain's bottom is always a root frame: a root above it is a called file's.
      const root = calls.chain.findLastIndex((frame) => frame.kind === "root");
      const called = root > 0;
      const file = calls.chain[root]!.activation.file;
      const { path, rootEndInstruction } = build.facts.files[file]!;
      if (at!.instruction === rootEndInstruction - 1 && !(called && runsNothing(build.facts, file)))
        throw missingEnding(path, called, at!.span).at(place);
      if (!called) throw noFileCaller(state.span(place)).at(place);
      if (calls.request !== null)
        throw new Error("A region ended before it returned for its earlier request.");
      calls.request = { end: true, cleanupCommitted: leaveInnermost(place) };
      return GOTO;
    },
    gotoLabel: (constant, place) => {
      state.here(place);
      if (constant !== null)
        throw new Error("gotoLabel takes no constant: its label is the plan's at its place.");
      const at = build.places[place];
      const instruction = build.facts.sites[at?.instruction ?? -1];
      if (instruction?.kind !== "goto" || !sameSpan(at!.span, instruction.span))
        throw new Error(`The place ${place} is no goto of a label's own place.`);
      if (calls.request !== null)
        throw new Error("A region went to a label before it returned for its earlier request.");
      // It leaves the activation it continues and every one above it; a block's creator the chain left
      // comes back in place of the innermost activation, which it leaves too.
      const { chain } = calls;
      const { activation } = chain.at(-1)!;
      const continued = chain.findIndex(
        (frame) => frame.kind === "root" && frame.activation === activation,
      );
      const left =
        continued < 0
          ? new Set([activation, chain.findLast((frame) => frame.kind === "root")!.activation])
          : new Set(
              chain
                .slice(continued)
                .filter((frame) => frame.kind === "root")
                .map((frame) => frame.activation),
            );
      calls.request = { label: instruction.target, cleanupCommitted: leave(place, left) };
      return GOTO;
    },
  };
}

/** The file transfer of `mode` whose own place `place` is: its instruction's span, never one of its operands'. */
function transferAt(
  build: Pick<GeneratedBuild<unknown>, "facts" | "places">,
  place: PlaceId,
  mode: SiteOf<"transfer">["mode"],
): SiteOf<"transfer"> {
  const at = build.places[place];
  const instruction = build.facts.sites[at?.instruction ?? -1];
  if (
    instruction?.kind !== "transfer" ||
    instruction.mode !== mode ||
    !sameSpan(at!.span, instruction.span)
  )
    throw new Error(`The place ${place} is no ${mode} of a file's own place.`);
  return instruction;
}

/** The depth check of a file call, `TSR047` "Calls …": the frames above the chain's bottom, called files' too. */
function checkCallDepth(state: TransferState, calls: ChainCalls, place: PlaceId): void {
  const tooDeep = callTooDeep(
    calls.chain.length - 1,
    state.snapshot.maxCallDepth,
    "Calls",
    state.span(place),
  );
  if (tooDeep !== null) throw tooDeep;
}

/**
 * The file the `goto` or `call` at `place` goes to: a plain destination as the facts name it, a pick by one draw from
 * the session's generator, a computed one by `resolveDestination` of `value`, its faults at `place`; a missing scene is
 * such a fault. The facts at `place`, not the argument count, tells a computed transfer from another: a `value` given at
 * another place, or none at a computed one, is a defect by name.
 */
function destinationOf(
  state: TransferState,
  facts: ProgramFacts,
  { mode, destination }: Pick<SiteOf<"transfer">, "mode" | "destination">,
  place: PlaceId,
  value: NativeValue | undefined,
): PlanDestination {
  if (destination.kind === "computed") {
    if (value === undefined)
      throw new Error(`The computed ${mode} at place ${place} was given no destination.`);
    return faultsAt(state, place, () =>
      resolveDestination(facts, toCanonical(value), mode, state.span(place)),
    );
  }
  if (value !== undefined)
    throw new Error(`The ${mode} at place ${place} names its file; it takes no destination value.`);
  if (destination.kind === "missing") throw missingScene(destination, state.span(place)).at(place);
  const entered = (file: number) => ({ file, target: facts.files[file]!.entryInstruction });
  if (destination.kind === "file") return entered(destination.file);
  // One draw, its site the transfer's instruction, recorded by its sampler.
  // A pending request (both callers) is refused before it: such a transfer has not drawn.
  const pick = destination.files;
  const control = state.randomControl;
  const controlled =
    control === null
      ? null
      : { control, instruction: state.placeInstruction(place), span: state.instructionSpan(place) };
  controlled?.control.checkOrigin(controlled.instruction, controlled.span, "glob");
  const index = pickedIndex(
    state.snapshot.rng,
    controlled,
    pick.length,
    (candidate) => facts.files[pick[candidate]!]!.path,
    state.trace?.draws() ?? null,
  );
  return entered(pick[index]!);
}
