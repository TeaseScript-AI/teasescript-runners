// Which chain of calls led to the function that runs, in every session of a script: a helper called from two lines has
// its variables twice, and may hold a number in the one and a text in the other.
import { beforePlace, completedCallPlace } from "../src/plan/instruction-places.js";
import type { ChainFrame } from "../src/runtime/chain/chain.js";
import type { NativeValue } from "../src/runtime/native/values/native-value.js";

/** Calls inside calls that are told apart. A function that calls itself has no end to them. */
const DEEPEST = 12;
/** The frames, and the blocks, of one session that are remembered; of more it forgets the oldest. */
const MOST = 200;

/** The chains met so far, each by a number: 0 is a file's own code. */
export class CallChains {
  /** The places of the calls that each came through, the outermost first, and the chains one call longer by theirs. */
  readonly #chains: { readonly calls: readonly number[]; readonly next: Map<number, number> }[] = [
    { calls: [], next: new Map() },
  ];

  /** The chain of the call at `place` in code that `chain` led to, or `null` where it is too deep to tell apart. */
  after(chain: number, place: number): number | null {
    const { calls, next } = this.#chains[chain]!;
    if (calls.length === DEEPEST) return null;
    let known = next.get(place);
    if (known === undefined) {
      known = this.#chains.length;
      next.set(place, known);
      this.#chains.push({ calls: [...calls, place], next: new Map() });
    }
    return known;
  }

  callsOf(chain: number): readonly number[] {
    return this.#chains[chain]!.calls;
  }
}

/** So much further a function goes on than where it called another, once that has returned. */
const PAST_CALL = completedCallPlace(beforePlace(0));

interface Standing {
  /** `null` until it starts, and in a copy of a session until it runs on: the copy has frames of its own. */
  frame: ChainFrame | null;
  /** The place where it goes on, or where it called a function; `null` until it is saved. */
  place: number | null;
  readonly chain: number | null;
}

/** Whether it is a called function that has not started: a timer's block can run before that. */
const isCalled = ({ frame, place }: Standing): boolean => frame === null && place === null;

/** The code that stands in one session: files, functions and blocks, as its program saves and loads their frames. */
export class SessionCalls {
  /** The chain that led to the code that runs, or `null` where that is not known. */
  running: number | null = 0;
  readonly #chains: CallChains;
  /** Outermost first. */
  readonly #standing: Standing[];
  /** The chain that led to the line that started each timer, button, sound or video, whose variables its blocks share. */
  readonly #blocks: Map<string, number | null>;

  /** With `from`, those of a copy of that session; what was never saved there had ended. */
  constructor(chains: CallChains, from: SessionCalls | null) {
    this.#chains = chains;
    this.#standing = (from === null ? [] : from.#standing)
      .filter((each) => each.place !== null || isCalled(each))
      .map((each) => ({ ...each, frame: null }));
    this.#blocks = new Map(from === null ? [] : from.#blocks);
  }

  load(frame: ChainFrame): void {
    this.#enter(frame);
  }

  /** The chain that led to the code that stands at `place`, or `null` where that is not known. */
  at(place: number): number | null {
    return this.#standing.findLast((each) => each.place === place)?.chain ?? null;
  }

  save(frame: ChainFrame, place: number): void {
    this.#enter(frame).place = place;
  }

  call(place: number): void {
    const chain = this.running === null ? null : this.#chains.after(this.running, place);
    this.#standing.push({ frame: null, place: null, chain });
  }

  /** The code that runs started what `handle` names. */
  starts(handle: NativeValue): void {
    if (typeof handle !== "object" || handle === null || Array.isArray(handle)) return;
    if (!("timerId" in handle || "buttonId" in handle || "mediaId" in handle)) return;
    this.#blocks.set(ownerIn(handle), this.running);
    if (this.#blocks.size > MOST) this.#blocks.delete(this.#blocks.keys().next().value!);
  }

  /** The chain that led to the line that started `owner`, or `null` where that is not known. */
  startedBy(owner: Owner): number | null {
    return this.#blocks.get(ownerIn(owner)) ?? null;
  }

  #enter(frame: ChainFrame): Standing {
    const standing = this.#standing;
    // Nearly always it is the one that ran last.
    let at = standing.length - 1;
    if (standing[at]?.frame !== frame) at = standing.findLastIndex((each) => each.frame === frame);
    if (at < 0)
      at = standing.findLastIndex(
        (each) =>
          each.frame === null &&
          each.place !== null &&
          (each.place === frame.place || each.place + PAST_CALL === frame.place),
      );
    if (at < 0 && frame.kind === "function") at = standing.findLastIndex(isCalled);
    if (at < 0) at = standing.push({ frame, place: null, chain: this.#chainOf(frame) }) - 1;
    // What stood above it has returned.
    standing.length = at + 1;
    const entered = standing[at]!;
    entered.frame = frame;
    if (standing.length > MOST) standing.shift();
    this.running = entered.chain;
    return entered;
  }

  /** The chain that led to code that no call here started: a file's own, or a block's. */
  #chainOf(frame: ChainFrame): number | null {
    if (frame.kind === "root") return 0;
    return frame.kind === "block" ? this.startedBy(frame.interruption) : null;
  }
}

type Owner =
  { readonly timerId: number } | { readonly buttonId: number } | { readonly mediaId: number };

/** The timer, button, sound or video that a handle or a block's interruption names. */
function ownerIn(owner: Owner): string {
  if ("timerId" in owner) return `timer ${owner.timerId}`;
  return "buttonId" in owner ? `button ${owner.buttonId}` : `media ${owner.mediaId}`;
}
