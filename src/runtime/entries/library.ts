import { stateKey } from "../debug/debug-trace.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { RandomControl } from "../random/random-control.js";
import type { EntryTrace } from "../chain/trace-hooks.js";
import type { StartValueOwner } from "../../start-value-rules.js";
import type { InterpreterEventOf } from "../events.js";
import type { RuntimeBuiltinFunction } from "../values/builtin-calls.js";
import type { NamesThere } from "../values/access-rules.js";
import type { KeptContents } from "../native/operations/kept-contents.js";
import type { PendingReference } from "../native/operations/prepared-references.js";
import type { NativeSpeaker } from "../native/operations/speakers.js";
import type { NativeValue } from "../native/values/native-value.js";
import type {
  EntryState,
  RequestOwnerOf,
  SettlementOwnerOf,
} from "../operations/catch-up-state.js";
import type { MediaHooks } from "../operations/media-lifecycle.js";
import type { DelayPositions } from "../operations/observe-time.js";
import type { TimerActionIn, TimerHooks } from "../operations/timer-lifecycle.js";
import type { GeneratedState } from "../chain/chain.js";
import type { ResumePlace } from "../../plan/instruction-places.js";
import type { FamilyEntries } from "../chain/waiting-kinds.js";
import type { AwaitEntries } from "./await.js";
import { callEntries, type CallEntries } from "./calls.js";
import { checkEntries, type CheckEntries } from "./checks.js";
import { globalEntries, type GlobalEntries } from "./globals.js";
import { loopEntries, type LoopEntries } from "./loops.js";
import { methodEntries, type MethodEntries } from "./methods.js";
import { playerProfileEntries, type PlayerProfileEntries } from "./player-profile.js";
import { sayEntries, type SayEntries } from "./say.js";
import { speakerEntries, type SpeakerEntries } from "./speakers.js";
import { stageImageEntries, type StageImageEntries } from "./stage-images.js";
import { storeEntries, type StoreEntries } from "./stores.js";
import { atPlace } from "./support.js";
import type { TimerEntries } from "./timers.js";
import type { ButtonEntries } from "./buttons.js";
import type { TransferEntries } from "./transfers.js";
import type { UnadmittedEntries } from "./unadmitted.js";
import { valueEntries, type ValueEntries } from "./values.js";
import type { HeldNameLists } from "../expression-rules/held-name-lists.js";

// The entries' interface level, in a file of its own so that the generator reads it without loading the entries.
export { RUNTIME_ABI } from "./abi.js";

/** An index into the generated table's places: one instruction's file and one span in it. */
export type PlaceId = number;

/** An event of a session of state `S`, its requests and settlements carrying the owners `S`'s actions carry. */
export type SessionEvent<S> = InterpreterEventOf<RequestOwnerOf<S>, SettlementOwnerOf<S>>;

/**
 * What one session of state `S` gives the library, a `GeneratedState` by default. Generated code reaches the
 * session's state only through the library's entries, and the session reads of its plan only what it took when it was
 * built.
 */
export interface SessionState<S extends EntryState<S> = GeneratedState> {
  /**
   * The entries' state, the session's; while a `say` or a `declareSpeaker` evaluates its callbacks, its stage's, which
   * an entry that runs then reads and writes.
   */
  snapshot: S;
  /**
   * The session's globals, the one owner of their values: read and changed natively, written to the snapshot's canonical
   * globals only when the session gives its state.
   */
  readonly globals: Map<string, NativeValue>;
  /**
   * The session's speakers, the one owner of their properties' values, in declaration order: read and changed natively,
   * written as the state's canonical speakers only when the session gives its state. A failing stage puts back their
   * contents; the list itself is never replaced.
   */
  readonly speakers: NativeSpeaker[];
  /** The lists reads resolved as a speaker's own name list, which a change in place checks (`checkAddedToNativeList`). */
  readonly heldNameLists: HeldNameLists<NativeValue[]>;
  /**
   * Whose start value runs, a global's or a speaker's, while one runs, else `null`: a draw then fails
   * (`TSR067`). The entries that begin and end a start value set and clear it.
   */
  startValue: StartValueOwner | null;
  /** The contents `keepingContents` keeps for `stage`'s caller code; else `null`. */
  kept: KeptContents | null;
  /**
   * The session's pending prepared references, through stops and calls: the ones a store's freezing looks at.
   */
  readonly references: PendingReference[];
  /** Whether a Debug trace explains the run, which a join in place gives way to (`appendField`). */
  traced: boolean;
  /** The running operation's value trace (#3027 step 7), or `null`: the effects an entry records, never the store. */
  trace: EntryTrace | null;
  /**
   * Told, in a play in Debug, that a test or a read with a default at `place` asked for `name` where only the names
   * `there` were, if any can look like it (`keepMissingName`), and, where a walk of `place`'s path did, how many of its
   * steps come `after` the one that asked (`stepPlace`); `null` in any other play.
   */
  missing: ((place: PlaceId, name: string, there?: NamesThere, after?: number) => void) | null;
  /**
   * The events of the operation that is running; while a `say` or a `declareSpeaker` evaluates its callbacks, its
   * stage's, which an entry that runs then reads and writes. The session sets a new list for each operation.
   */
  events: SessionEvent<S>[];
  /** The plan's images and files, which tag queries search, taken when the session is built. */
  readonly catalogs: Pick<ProgramFacts, "images" | "files">;
  /** The functions the session's host gives, by name, as the session admitted them; absent when it gives none. */
  readonly builtins?: Readonly<Record<string, RuntimeBuiltinFunction>>;
  /** The span a place names. */
  span(place: PlaceId): PlanSourceLocation;
  /** The span of the instruction a place belongs to, which a failure no check foresaw is given. */
  instructionSpan(place: PlaceId): PlanSourceLocation;
  /** The plan instruction a place belongs to, whose registered draws a controlled draw there must be one of. */
  placeInstruction(place: PlaceId): number;
  /**
   * The random control of the operation that is running, while it runs and the host gave one; else `null`, and every
   * draw is natural.
   */
  randomControl: RandomControl | null;
  /** Throws, a defect of generated code, unless `place` is a place of the running frame's region (none runs: no place). */
  here(place: PlaceId): void;
  /** Throws, a defect of generated code, unless `resume` is `2i + 1` of `place`'s instruction `i`, an await of the plan. */
  ownAwait(place: PlaceId, resume: ResumePlace): void;
  /**
   * Whether the plan's say a place belongs to stages selectively (`sayStagesSelectively`), taken once per place when
   * the build is loaded (`loadBuild`, `../chain/build.ts`). `undefined` for a place of another instruction.
   */
  saySelective(place: PlaceId): boolean | undefined;
  /**
   * A copy of the state for a `say` to stage on, in which every part a `say` can write on the stage before `commit` is
   * copied, `rng` included, so those writes reach the session only through `commit`; parts it only reads may be shared.
   * With `selective` it copies only the parts a selective `say` can change in place on the stage. The owners `globals`
   * and `speakers` are not in it. An entry running caller code on a whole stage keeps through `keepingContents`.
   */
  stage(selective: boolean): S;
  /** Makes the session's state the staged one `stage` gave. */
  commit(staged: S): void;
  /** `exit` at `span`: the session ends, its exit event appended to the events of the operation that is running. */
  halt(span: PlanSourceLocation): void;
  /**
   * Where the session's delays and reading times stand, each answer that reads the state reading the one it is handed,
   * so a stage answers for itself.
   */
  readonly execution: DelayPositions<S>;
  /**
   * Who owns a settled media wait, and the release of a media wait a running block parked: what its media's lifecycle
   * does that depends on the session (`../operations/media-lifecycle.ts`).
   */
  readonly mediaWaits: Pick<MediaHooks<S>, "waitOwner" | "releaseParked">;
  /** What its timers' lifecycle does that depends on the session (`../operations/timer-lifecycle.ts`). */
  readonly timers: TimerHooks<S, TimerActionIn<S>>;
}

/** What generated code returns, from any of its functions, when `exit` ran: one object, compared by identity. */
export type Exit = typeof EXIT;

export const EXIT: { readonly exit: true } = Object.freeze({ exit: true });

/**
 * The entries generated code calls, as `rt.<entry>(K, P, values…)`: `K` is the entry's constant from the module's pool,
 * `P` the place it may fail at, the values native ones (`../native/values/`).
 */
export interface RuntimeLibrary
  extends
    ValueEntries,
    SayEntries,
    SpeakerEntries,
    PlayerProfileEntries,
    GlobalEntries,
    CheckEntries,
    LoopEntries,
    CallEntries,
    StoreEntries,
    MethodEntries,
    StageImageEntries {
  readonly EXIT: Exit;
  /**
   * `exit` at `P`, its defects an absent or foreign `P` (`atPlace`): `state.halt` at `P`'s span, then `rt.EXIT`, which
   * generated code returns. Where `halt` throws (`haltSession`), it gives nothing.
   */
  exit(constant: null, place: PlaceId): Exit;
  /**
   * `debugMode` (V30 §38): the session's flag now, `true` while the host runs it in Debug. Without a constant and a
   * place: it reads nothing else and cannot fail.
   */
  debugMode(): boolean;
  /**
   * `lastVersion` (V30 §41): the version of the player's save as text, fixed when the session started. Without a
   * constant and a place, as `debugMode`.
   */
  lastVersion(): string;
}

/**
 * The library a session of generated code that waits gives its program (`../chain/session.ts`): this library's
 * entries, the waiting ones, the waiting families' (`../chain/waiting-kinds.ts`), the transfers, the timers and the
 * buttons, and `unadmitted` for a table that says so, which only a test asks for.
 */
export type GeneratedLibrary = RuntimeLibrary &
  AwaitEntries &
  FamilyEntries &
  TransferEntries &
  TimerEntries &
  ButtonEntries &
  Partial<UnadmittedEntries>;

/** The library for the session `state` is: one per session, so two sessions share no state. */
export function runtimeLibrary<S extends EntryState<S>>(state: SessionState<S>): RuntimeLibrary {
  return {
    EXIT,
    ...valueEntries(state),
    ...sayEntries(state),
    ...speakerEntries(state),
    ...playerProfileEntries(state),
    exit: (_constant, place) =>
      atPlace(state, place, () => {
        state.halt(state.span(place));
        return EXIT;
      }),
    debugMode: () => {
      // The host sets it, so a read has no recorded origin (#3027 step 7).
      state.trace?.hostStateRead(stateKey("debugMode"), "debugMode", state.snapshot.debugMode);
      return state.snapshot.debugMode;
    },
    lastVersion: () => {
      // Fixed before the first instruction ran, so a read has no recorded origin (#3027 step 7).
      state.trace?.hostStateRead(
        stateKey("lastVersion"),
        "lastVersion",
        state.snapshot.lastVersion,
      );
      return state.snapshot.lastVersion;
    },
    ...globalEntries(state),
    ...checkEntries(state),
    ...loopEntries(state),
    ...callEntries(state),
    ...storeEntries(state),
    // A getter, read where generated code compares it: it builds nothing.
    get pending() {
      return state.references.length;
    },
    ...methodEntries(state),
    ...stageImageEntries(state),
  };
}
