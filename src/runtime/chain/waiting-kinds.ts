import { copySpan } from "../../plan/source-location.js";
import type { RuntimeForegroundActionSnapshot } from "../actions/model.js";
import type { CapturedMediaAdmission } from "../actions/capture.js";
import type { ChainCalls } from "../entries/await.js";
import { CAPTURE } from "../entries/captures.js";
import { interactionEntries, type InteractionEntries } from "../entries/interaction.js";
import type { SessionState } from "../entries/library.js";
import { FILE_STORE } from "../entries/file-store.js";
import { LOCK } from "../entries/locks.js";
import { MEDIA_PLAYBACK } from "../entries/media.js";
import { STORAGE_WRITE } from "../entries/storage.js";
import { waitEntries, type WaitEntries } from "../entries/wait.js";
import {
  type Answerable,
  completeAnswer,
  completeReadingTime,
  type InteractionOwnership,
  timeOutInteraction,
} from "../operations/complete-action.js";
import type { Completed } from "../operations/model.js";
import type { CompletionSink } from "../operations/catch-up-state.js";
import { type NativeSpeaker, playerView } from "../native/operations/speakers.js";
import type { CatchUpExecution } from "../operations/observe-time.js";
import type { EntryTrace } from "./trace-hooks.js";
import type { OtherDueWork } from "../operations/timed-work.js";
import type { ParkedActions } from "../operations/support.js";
import type { AwaitPlace, GeneratedBuild } from "./build.js";
import type { GeneratedState, PlaceOwner } from "./chain.js";
import type { ResumePlace } from "../../plan/instruction-places.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { Creators } from "./creators.js";

// The kinds of foreground wait a session of generated code knows, one row each: what `await` admits, where an answer
// goes, which entries the library gains, and which session fields and handoffs its records make a save hold. Each
// reader selects a row at its own fixed point; only the library's composition and a refusal's list of names go
// through the rows, in the table's order.

/** A kind of foreground action: each has its row in `WAITING_KINDS`. */
export type WaitingKind = RuntimeForegroundActionSnapshot["kind"];

/** The kinds an answer is routed to (`completionTarget`): a row of one of these completes it, any other has none. */
type RoutedKind = Answerable<PlaceOwner>["kind"];

/** A session field a save holds empty until an admitted family lists it. */
export type FamilyField = "capturedImages" | "storedFiles" | "scriptStorage";

/** What a family's entries are made from: the session's state, its build, its chain's calls and its blocks' creators. */
export interface FamilySession {
  readonly state: SessionState<GeneratedState>;
  readonly build: Omit<GeneratedBuild<unknown>, "program">;
  readonly calls: ChainCalls;
  readonly creators: Creators;
}

/**
 * What a family's completion is given besides its action and the request: the session's state, its speakers and
 * catch-up.
 */
export interface FamilyCompletion {
  readonly state: GeneratedState;
  readonly speakers: readonly NativeSpeaker[];
  readonly facts: ProgramFacts;
  readonly awaits: ReadonlyMap<ResumePlace, AwaitPlace>;
  /** The plan's re-entries, `2i + 1` of a file store or a lock, with their instruction and its span. */
  readonly reentries: ReadonlyMap<ResumePlace, AwaitPlace>;
  readonly execution: CatchUpExecution<GeneratedState>;
  /** The actions the running blocks parked, which the completion's event sequence leaves room for. */
  readonly parked: ParkedActions;
  /** What the host vouches for of the media an answer names, which `completeAction`'s options gave; `undefined`: none. */
  readonly capturedMedia: CapturedMediaAdmission | undefined;
  /** The operation's trace, which records the answer; `null` when it is not traced. */
  readonly trace: EntryTrace | null;
}

/**
 * A kind of foreground wait a session of generated code admits: a row of `WAITING_KINDS`, which a family's own file may
 * define and export (`Entries`: the entries it adds to the library).
 */
export interface WaitingFamily<
  K extends WaitingKind,
  Entries extends object | null = object | null,
> {
  readonly kind: K;
  readonly admitted: true;
  /** How a refusal names the family: "delays", "a delay". */
  readonly names: { readonly plural: string; readonly singular: string };
  /** Its entries, composed into the library in the table's order; `null`: the library's own serve it. */
  readonly entries: ((session: FamilySession) => Entries) | null;
  /** Settles its action for an answer `completionTarget` routed to it; `null` for a kind it never routes. */
  readonly complete: K extends RoutedKind
    ? (
        active: Extract<Answerable<PlaceOwner>, { readonly kind: K }>,
        request: Record<string, unknown>,
        session: FamilyCompletion,
      ) => Completed<PlaceOwner>
    : null;
  /** The session fields its records make a save hold, which the reader then admits; another family may list one too. */
  readonly fields: readonly FamilyField[];
  /** Whether a running session stopped at its settlement may hold a handoff of its result. */
  readonly handoff: boolean;
}

/** A kind of foreground wait a session of generated code does not admit yet. */
export interface UnadmittedKind<K extends WaitingKind> {
  readonly kind: K;
  readonly admitted: false;
}

/** One row per kind of foreground action, under its kind. */
type WaitingKinds = { readonly [K in WaitingKind]: WaitingFamily<K> | UnadmittedKind<K> };

const DELAY: WaitingFamily<"delay", WaitEntries> = {
  kind: "delay",
  admitted: true,
  names: { plural: "delays", singular: "a delay" },
  entries: ({ state }) => waitEntries(state),
  complete: null,
  fields: [],
  handoff: false,
};

const READING_TIME: WaitingFamily<"chatPacingGate", null> = {
  kind: "chatPacingGate",
  admitted: true,
  names: { plural: "reading times", singular: "a reading time" },
  entries: null,
  complete: (active, request, { state, execution, parked }) =>
    completeReadingTime(
      state,
      active,
      request,
      { owner: execution.settlementOwner(active), span: execution.spanOf(active), parked },
      () => undefined,
    ),
  fields: [],
  handoff: false,
};
const ASK: WaitingFamily<"interaction", InteractionEntries> = {
  kind: "interaction",
  admitted: true,
  names: { plural: "interactions", singular: "an interaction" },
  entries: ({ state, build, calls }) => interactionEntries(state, build, calls),
  complete: (active, request, { state, speakers, awaits, parked, capturedMedia, trace }) =>
    completeAnswer(
      state,
      active,
      request,
      capturedMedia,
      generatedInteractions(awaits, parked, speakers, trace),
    ),
  // An image answer is kept as a stored file.
  fields: ["storedFiles"],
  handoff: true,
};

/** The table, in the order the library composes the families' entries and a refusal names them. */
const WAITING_KINDS = {
  delay: DELAY,
  chatPacingGate: READING_TIME,
  interaction: ASK,
  mediaPlayback: MEDIA_PLAYBACK,
  storageWrite: STORAGE_WRITE,
  capture: CAPTURE,
  fileStore: FILE_STORE,
  lock: LOCK,
} as const satisfies WaitingKinds;

/** The entries a row adds to the library; nothing for a row without entries. */
type EntriesOf<K extends WaitingKind> =
  (typeof WAITING_KINDS)[K] extends WaitingFamily<K, infer Entries>
    ? Entries extends object
      ? Entries
      : unknown
    : unknown;

/** The entries the admitted families add to the library, one term per kind. */
export type FamilyEntries = EntriesOf<"delay"> &
  EntriesOf<"chatPacingGate"> &
  EntriesOf<"interaction"> &
  EntriesOf<"mediaPlayback"> &
  EntriesOf<"storageWrite"> &
  EntriesOf<"capture"> &
  EntriesOf<"fileStore"> &
  EntriesOf<"lock">;

/** The admitted families, in the table's order. */
const FAMILIES: readonly WaitingFamily<WaitingKind>[] = Object.values<
  WaitingFamily<WaitingKind> | UnadmittedKind<WaitingKind>
>(WAITING_KINDS).filter((row): row is WaitingFamily<WaitingKind> => row.admitted);

/** The admitted families' kinds, in the table's order. */
export const ADMITTED_KINDS: readonly WaitingKind[] = FAMILIES.map((family) => family.kind);

/**
 * The kinds of foreground action a block of generated code parks, of which `interruptibleAction` decides the step: a
 * lock only at its `ask`. A block started over any other, or a save holding another parked, is a defect.
 */
export const PARKED_KINDS: readonly WaitingKind[] = [
  "delay",
  "chatPacingGate",
  "interaction",
  "mediaPlayback",
  "lock",
];

/** The admitted family of `kind`, or `null` for a kind without one: unadmitted, or no kind at all. */
export function admittedFamily(kind: unknown): WaitingFamily<WaitingKind> | null {
  return FAMILIES.find((family) => family.kind === kind) ?? null;
}

/** The admitted family of `kind`, which the session holds a record of; a kind without one is a defect. */
export function heldFamily(kind: unknown): WaitingFamily<WaitingKind> {
  const family = admittedFamily(kind);
  if (family === null)
    throw new Error(`A session of generated code holds no ${String(kind)} action yet.`);
  return family;
}

/** Whether an admitted family lists `field` among the session fields its records make a save hold. */
export function familyField(field: FamilyField): boolean {
  return FAMILIES.some((family) => family.fields.includes(field));
}

/** The admitted families, or those whose result a handoff holds, as a refusal names them. */
export function familyNames(handoffs: boolean): {
  readonly plural: string;
  readonly singular: readonly string[];
} {
  const families = handoffs ? FAMILIES.filter((family) => family.handoff) : FAMILIES;
  return {
    plural: listed(
      families.map((family) => family.names.plural),
      "and",
    ),
    singular: families.map((family) => family.names.singular),
  };
}

/** `items` as a list in text: "a", "a and b", "a, b and c" with `conjunction` "and". */
export function listed(items: readonly string[], conjunction: string): string {
  return items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} ${conjunction} ${items.at(-1)!}`;
}

/** The entries of the admitted families for `session`, each family's made in the table's order. */
export function familyEntries(session: FamilySession): FamilyEntries {
  const entries = {};
  for (const family of FAMILIES)
    if (family.entries !== null) Object.assign(entries, family.entries(session));
  // EVIDENCE: invariant: each admitted row's factory added its entries, and `FamilyEntries` is theirs by row.
  return entries as FamilyEntries;
}

/** Settles `active` for an answer `completionTarget` routed to it, by its family's row. */
export function completeWaiting(
  active: Answerable<PlaceOwner>,
  request: Record<string, unknown>,
  session: FamilyCompletion,
): Completed<PlaceOwner> {
  const family = heldFamily(active.kind);
  // EVIDENCE: invariant: the row is `active.kind`'s, whose `complete` takes an action of that kind (`WaitingKinds`).
  const complete = family.complete as
    | ((
        action: Answerable<PlaceOwner>,
        request: Record<string, unknown>,
        session: FamilyCompletion,
      ) => Completed<PlaceOwner>)
    | null;
  if (complete === null)
    throw new Error(
      `A ${active.kind} action is not settled by an answer in a session of generated code.`,
    );
  return complete(active, request, session);
}

/**
 * Settles the foreground interaction whose time limit `due` is, in a session of generated code: scene time moved to its
 * deadline, then its timeout (`timeOutInteraction`), owned as `generatedInteractions` says; no code runs.
 */
export function timeOutWaiting(
  due: Extract<OtherDueWork<PlaceOwner>, { readonly kind: "interaction" }>,
  current: GeneratedState,
  events: CompletionSink<PlaceOwner>,
  session: Pick<FamilyCompletion, "awaits" | "parked" | "speakers" | "trace">,
): void {
  current.currentSessionTimeMs = Math.max(current.currentSessionTimeMs, due.deadlineMs);
  timeOutInteraction(
    current,
    due.action,
    events,
    generatedInteractions(session.awaits, session.parked, session.speakers, session.trace),
  );
}

/**
 * How a session of generated code owns an interaction it settles: its settlement and handoff name the await's place,
 * its events the await's instruction's span; it hands on a result when it gives one (`expectedResult` not `none`); the
 * result stays in the handoff for the ask's consumer, recorded as the await's input, and the frame stays at its await.
 */
function generatedInteractions(
  awaits: ReadonlyMap<ResumePlace, AwaitPlace>,
  parked: ParkedActions,
  speakers: readonly NativeSpeaker[],
  trace: EntryTrace | null,
): InteractionOwnership<PlaceOwner> {
  return {
    parked,
    span: (action) => {
      const known = awaits.get(action.place);
      if (known === undefined)
        throw new Error(`The place ${action.place} is no await of the plan.`);
      return copySpan(known.span);
    },
    owner: (action) => ({ place: action.place }),
    handsOn: (action) => action.expectedResult !== "none",
    deliver: (action, result, settlementKind) => {
      trace?.answered(
        action.place,
        result,
        Object.freeze({
          kind: "input",
          actionId: action.actionId,
          actionKind: "interaction",
          interactionKind: action.interactionKind,
          outcome: settlementKind,
        }),
      );
    },
    continueAfter: () => undefined,
    player: () => playerView(speakers),
  };
}
