import {
  decodeGranted,
  decodePrepared,
  decodeRequest,
  type Entry,
  isFrameDebug,
  isFrameExit,
  isFrameReady,
  type Mutation,
  type Operation,
  PARENT_CLOSED,
  PARENT_BEGIN,
  PARENT_GRANT,
  PARENT_MAGNIFIED,
  PARENT_WELCOME,
  type Payload,
  type RoomPrepared,
  type Receipt,
  type Reply,
  type Request,
  requestIdOf,
  type Result,
  type TransferView,
} from "./contract.js";
import {
  type BuildAuthority,
  continuable,
  digestOf,
  keepCandidate,
  Refused,
  type SaveAdmission,
  stageCandidate,
  valueCandidate,
} from "./candidate.js";
import {
  type ClearReviewed,
  type Lifetime,
  type PlayerData,
  type Scope,
  SelectionMoved,
} from "./database.js";
import { type Claims, claims, PendingWrites } from "./write-order.js";
import {
  admitWrite,
  afterCommit,
  authorityOf,
  type SelectionAuthority,
  type SelectionWrite,
} from "./selection-gate.js";
import { randomUuid } from "../../media/captured-media.js";

/**
 * What a port's handlers act for: the scope the host's launch bound, the build authority for a keep's identity, the
 * frame lifetime with its tab's epoch, and its admission, which refuses (`aborted`) once the lifetime retired.
 */
interface Bound {
  readonly scope: Scope;
  readonly lifetime: Lifetime;
  readonly build: BuildAuthority & SaveAdmission;
  readonly data: PlayerData;
  readonly admit: () => void;
  readonly page: ParentPage;
  /** Whether the parent let the room begin (`FramePort.begin`): its selection writes, Clear and transfer count from there. */
  readonly begun: () => boolean;
  /** What the lifetime may write of the selection (`selection-gate.ts`), from its choice and the revision offered. */
  readonly authority: { value: SelectionAuthority };
  /** The frame's theme, as it last told it (`page.theme`); light until then. */
  readonly theme: { dark: boolean };
  /**
   * The page reserved for each Clear this lifetime began (`saved.revision`), by the Clear's id, until it is sent or
   * dropped; `null` while the reservation is decided. `clearIds` keeps each id the lifetime began a Clear with, one per
   * Clear pressed, so that none begins twice.
   */
  readonly clears: Map<string, Reservation | null>;
  readonly clearIds: Set<string>;
}

/** What the parent's own page shows the player over the frame (#5456): one request's dialog at a time. */
export interface ParentPage {
  /**
   * Reserves the page for one request of the lifetime `port`, as the request arrives and before anything it waits for,
   * where that lifetime may take it: the frame takes no input until it is released, and the lifetime's end cancels it.
   * Resolves `null` where it may not, as where another request holds the page.
   */
  reserve(port: FramePort): Promise<Reservation | null>;
  /** A request of `port` that would have held the page was refused before it reserved it: its hold ends as at a release. */
  declined(port: FramePort): void;
}

/** One request's hold of the parent's page (`ParentPage.reserve`). */
export interface Reservation {
  /** Whether it still holds the page: neither released nor cancelled. */
  current(): boolean;
  /**
   * Asks to confirm Clear, or Debug on's overwrite of the debug session, in the frame's theme; resolves whether the
   * player confirmed while it held the page.
   */
  confirm(asked: {
    readonly kind: "clear" | "overwrite";
    readonly dark: boolean;
  }): Promise<boolean>;
  /** Opens the export or import dialog; resolves whether it opened. Closed, or not opened, it releases the page. */
  openTransfer(asked: TransferAsked): Promise<boolean>;
  /** Lets the page go, and the frame's input with it, where it still holds it. */
  release(): void;
}

/** A transfer dialog the frame asked for, with the Tease and database the parent bound the frame to. */
export interface TransferAsked {
  readonly kind: "export" | "import";
  readonly view: TransferView;
  /** Whether the frame shows its dark theme, which the dialog takes. */
  readonly dark: boolean;
  readonly scope: Scope;
  /** The epoch of the frame lifetime that asked, under which an import of the Tease it plays commits. */
  readonly epoch: number;
  readonly data: PlayerData;
}

/** A page that shows nothing: it declines Clear and opens no dialog. */
const NO_PAGE: ParentPage = {
  reserve: async () => ({
    current: () => true,
    confirm: async () => false,
    openTransfer: async () => false,
    release: () => {},
  }),
  declined: () => {},
};

/**
 * A write as it arrived: its claims, what its transaction needs prepared (a stage's bytes, a keep's save check, which
 * may read the debug table), the transaction, and what ends with its answer.
 */
interface Prepared {
  readonly claims: Claims;
  readonly ready: Promise<unknown>;
  write(): Promise<Receipt>;
  readonly answered?: () => void;
}

/** The kept revision a selection `write` of `bound` must find (`admitWrite`), decided as its transaction is next. */
function admitted(bound: Bound, write: SelectionWrite): number {
  const decided = admitWrite(bound.begun(), bound.authority.value, write);
  if (typeof decided !== "number") throw new Refused(decided);
  return decided;
}

/** Each write's claims and preparation, at once from its request; throws `Refused` for one the parent refuses. */
const WRITES: { readonly [M in Mutation]: (bound: Bound, payload: Payload<M>) => Prepared } = {
  keep: (bound, payload) => {
    const { scope, lifetime, build, data, authority } = bound;
    const candidate = keepCandidate(payload, build);
    return {
      claims: claims(payload.operationId, {
        session: true,
        selects: [...candidate.required, ...candidate.named],
      }),
      ready: candidate.checked,
      async write() {
        const expected = admitted(bound, payload.kind);
        // An append names the revision it follows, which must be the one the lifetime owns.
        if (payload.kind === "append" && payload.base !== expected) throw new Refused("stale");
        const receipt = await data.keep(scope, lifetime, payload.operationId, build.identity, {
          ...candidate,
          base: expected,
        });
        authority.value = afterCommit(authority.value, receipt.keptRevision);
        return receipt;
      },
    };
  },
  "session.discard": (bound, { operationId }) => ({
    claims: claims(operationId, { session: true }),
    ready: Promise.resolve(),
    async write() {
      const { scope, lifetime, data, authority } = bound;
      const expected = admitted(bound, "discard");
      const receipt = await data.discard(
        scope,
        lifetime,
        operationId,
        digestOf(["session.discard"]),
        expected,
      );
      authority.value = afterCommit(authority.value, receipt.keptRevision);
      return receipt;
    },
  }),
  "values.write": ({ scope, lifetime, data }, payload) => {
    const candidate = valueCandidate(payload);
    return {
      claims: claims(payload.operationId, {
        // (a room writes a key under its slot alone, so `others` are no other write's)
        valueKey: payload.key,
        selects: [...candidate.required, ...candidate.named],
      }),
      ready: Promise.resolve(),
      write: () => data.writeValue(scope, lifetime, payload.operationId, candidate),
    };
  },
  "values.move": ({ scope, lifetime, data }, { operationId, moves }) => ({
    claims: claims(operationId, { values: true }),
    ready: Promise.resolve(),
    write: () => data.moveValues(scope, lifetime, operationId, moves),
  }),
  "media.stage": ({ scope, lifetime, data }, payload) => {
    const candidate = stageCandidate(payload);
    // Awaited by the transaction's caller; one refused before it is not.
    candidate.catch(() => {});
    return {
      claims: claims(payload.operationId, { file: payload.record.reference }),
      ready: candidate,
      write: async () => data.stage(scope, lifetime, payload.operationId, await candidate),
    };
  },
  "media.release": ({ scope, lifetime, data }, { operationId, reference }) => ({
    claims: claims(operationId, { file: reference }),
    ready: Promise.resolve(),
    write: () =>
      data.release(scope, lifetime, operationId, reference, digestOf(["media.release", reference])),
  }),
  // Every saved value: the player confirms on the page `saved.revision` reserved (one the lifetime's end withdrew is
  // declined unasked); the transaction compares the frame's saved revision and Clear's eligibility
  // (`clearReview`), judged again where only the kept selection moved, and marks the recordings it owes. A parent in
  // page memory would lose that mark on close: it refuses a Clear that owes any.
  "saved.clear": ({ scope, lifetime, data, build, theme, clears }, payload) => {
    const { operationId, savedRevision, recordings, listDigest } = payload;
    // The reservation of the Clear its id names (`saved.revision`).
    const held = clears.get(operationId);
    clears.delete(operationId);
    if (held == null || !held.current()) throw new Refused("declined");
    if (recordings > 0 && !data.durable) {
      held.release();
      throw new Refused("unavailable");
    }
    const digest = digestOf(["saved.clear", savedRevision, recordings, listDigest]);
    const reviewed = (async () => {
      const read = await clearReview(data, scope, build);
      if (!(await held.confirm({ kind: "clear", dark: theme.dark }))) throw new Refused("declined");
      return { ...read, savedRevision };
    })();
    reviewed.catch(() => {});
    return {
      claims: claims(operationId, { session: true, values: true }),
      ready: reviewed,
      write: async () => {
        const review = await reviewed;
        return clearConfirmed(
          data,
          scope,
          lifetime,
          build,
          operationId,
          digest,
          review,
          recordings > 0,
          () => held.current(),
        );
      },
      answered: () => held.release(),
    };
  },
  "deletion.done": ({ scope, lifetime, data }, { operationId, clearId, revision }) => ({
    claims: claims(operationId, {}),
    ready: Promise.resolve(),
    write: () =>
      data.deletionDone(
        scope,
        lifetime,
        operationId,
        digestOf(["deletion.done", clearId, revision]),
        clearId,
        revision,
      ),
  }),
};

/** How many times one confirmed Clear judges the kept selection before it refuses it as changed. */
const CLEAR_JUDGED = 3;

/**
 * Commits Clear on its confirmed `review` (`PlayerData.clear`). Where only the kept selection moved since, as another
 * tab kept, it judges the selection again (`clearReview`) within the same confirmation, a few times at most, then
 * refuses it as changed (`stale`); a saved revision moved refuses it at once. Each attempt begins only while the
 * confirmation is `current` (its page still reserved), else it is refused (`aborted`).
 */
export async function clearConfirmed(
  data: PlayerData,
  scope: Scope,
  lifetime: Lifetime,
  build: BuildAuthority & SaveAdmission,
  operationId: string,
  digest: string,
  review: ClearReviewed,
  owes: boolean,
  current: () => boolean,
): Promise<Receipt> {
  let judged = review;
  for (let times = 1; ; times += 1)
    try {
      if (!current()) throw new Refused("aborted");
      return await data.clear(scope, lifetime, operationId, digest, judged, owes);
    } catch (error) {
      if (!(error instanceof SelectionMoved)) throw error;
      if (times === CLEAR_JUDGED) throw new Refused("stale");
      judged = { ...(await clearReview(data, scope, build)), savedRevision: review.savedRevision };
    }
}

/**
 * Clear's review of `scope` (78852 on #5800): its revisions, and whether the Playroom offers Continue for the session
 * selected now, as it decides it on `build`: one of this build, not ended by its events, whose save `build` admits as
 * a restore and whose session did not end there.
 */
export async function clearReview(
  data: PlayerData,
  scope: Scope,
  build: BuildAuthority & SaveAdmission,
): Promise<ClearReviewed> {
  const { reviewed, session } = await data.selectedForClear(scope);
  return { ...reviewed, continueOffered: await continuable(build, session) };
}

export interface FramePort {
  /** The Tease's epoch the lifetime was mounted under. */
  readonly epoch: number;
  /** Lets the welcomed room begin what the player chose (`PARENT_BEGIN`), after its `ready`. */
  begin(): void;
  /**
   * Grants the welcomed document input (`PARENT_GRANT`), `focus` saying whether its control takes the focus the parent
   * gave the frame; the grant names the last request received, so the frame ignores it where it asked again since, and
   * its own number (`handoff`), which the frame's acknowledgment names. Returns `false` before welcome or after
   * retirement.
   */
  grant(focus: boolean): boolean;
  /** Tells the welcomed document whether a pinch magnifies the parent's page (`PARENT_MAGNIFIED`). */
  magnified(magnified: boolean): void;
  /** Retires the lifetime: requests not yet begun are refused (`aborted`), and the port closes with its notice. */
  retire(): void;
  /** Signals once the lifetime retires, at once, before its writes drained. */
  readonly retired: AbortSignal;
  /** Settles once the lifetime retired and the writes under way then ended: those inside their transaction committed or aborted. */
  readonly settled: Promise<void>;
}

/** What the parent uses of the Playroom's frame: its window, to answer, and its loads. */
interface Frame {
  readonly contentWindow: {
    postMessage(message: unknown, targetOrigin: string, transfer: Transferable[]): void;
  } | null;
  addEventListener(type: "load", listener: () => void): void;
}

/** What a lifetime's parent decides and hears besides its operations. */
export interface FrameLifetime {
  /** Whether the frame may still be welcomed: asked at its ready message, which is refused when not. */
  readonly admits: () => boolean;
  /** What the player chose in the hallway, which the welcome tells the room. */
  readonly entry: Entry;
  /**
   * The kept revision the hallway offered that choice at, which the room's reads and writes are bound to
   * (`SelectionAuthority`).
   */
  readonly kept: number;
  /** The port went to the frame. */
  readonly welcomed?: () => void;
  /** The room's answer to its welcome (`FRAME_PREPARED`), its first only. */
  readonly prepared?: (outcome: RoomPrepared) => void;
  /** The frame asked to go back to the hallway (`FRAME_EXIT`), while its lifetime lasts. */
  readonly exit?: () => void;
  /**
   * The frame's Playroom asked to go on in the Debug room as a copy (`FRAME_DEBUG`), while its lifetime lasts; `dark`,
   * the frame's theme, which the question before it takes, as Clear's does. Given only where the launch offers Debug:
   * the welcome's `debug` says so.
   */
  readonly toDebugRoom?: (dark: boolean) => void;
  /** The frame acknowledged the port's last grant (`FRAME_GRANTED`): whether a control of it took focus. */
  readonly granted?: (focused: boolean) => void;
  /** The lifetime began to retire: no further write is admitted, and those under way still settle. */
  readonly retiring?: () => void;
  /** The lifetime retired and its port closed, once its writes settled. */
  readonly retired?: () => void;
}

/**
 * Answers the ready of `frame`'s document from `frameOrigin` once with a port bound to `scope`, `epoch`, `build` and
 * `data`, where `lifetime.admits()`; that document is the lifetime's, and a later ready, another's, retires it. A write
 * opens once the earlier writes it conflicts with ended (`PendingWrites`); a read follows the earlier writes of what it
 * reads; a status answers once its operation ended.
 */
export function admitFrame(
  frame: Frame,
  frameOrigin: string,
  scope: Scope,
  epoch: number,
  build: BuildAuthority & SaveAdmission,
  data: PlayerData,
  lifetime: FrameLifetime,
  page: ParentPage = NO_PAGE,
): FramePort {
  let port: MessagePort | null = null;
  let retired = false;
  const ended = new AbortController();
  // The writes not yet ended, and the outcome of each by its operation id.
  const pending = new PendingWrites();
  const outcomes = new Map<string, Promise<Receipt | null>>();
  // From the parent's begin, the room's selection writes, Clear and transfer count (`Bound.begun`).
  let begun = false;
  let settle = () => {};
  const settled = new Promise<void>((resolve) => (settle = resolve));
  let preparedOnce = false;
  // The last request id received, which a grant names; the grants numbered so far, and the hand-over whose
  // acknowledgment counts (the last grant's).
  let arrived = 0;
  let handoffs = 0;
  let granted: number | null = null;
  const listen = (event: MessageEvent) => {
    if (retired) return;
    if (
      event.source !== frame.contentWindow ||
      event.origin !== frameOrigin ||
      !isFrameReady(event.data)
    )
      return;
    // Each document sends its ready once: one after the welcome is another document's.
    if (port !== null) return handle.retire();
    if (!lifetime.admits()) return;
    const channel = new MessageChannel();
    port = channel.port1;
    const admit = () => {
      if (retired) throw new Refused("aborted");
    };
    const bound: Bound = {
      scope,
      lifetime: { id: randomUuid(), epoch },
      build,
      data,
      admit,
      page,
      theme: { dark: false },
      begun: () => begun,
      authority: { value: authorityOf(lifetime.entry, lifetime.kept) },
      clears: new Map(),
      clearIds: new Set(),
    };
    port.onmessage = (message) => {
      if (isFrameExit(message.data)) return void (retired || lifetime.exit?.());
      if (isFrameDebug(message.data))
        return void (
          retired ||
          scope.room !== "normal" ||
          lifetime.toDebugRoom?.(bound.theme.dark)
        );
      const prepared = decodePrepared(message.data);
      if (prepared !== null) {
        if (retired || preparedOnce) return;
        preparedOnce = true;
        return lifetime.prepared?.(prepared);
      }
      const taken = decodeGranted(message.data);
      if (taken !== null)
        return void (taken.handoff === granted && lifetime.granted?.(taken.focused));
      arrive(bound, message.data);
    };
    const welcome = {
      kind: PARENT_WELCOME,
      scope: scope.tease,
      build: build.identity,
      entry: lifetime.entry,
      debug: lifetime.toDebugRoom !== undefined,
    };
    frame.contentWindow!.postMessage(welcome, frameOrigin, [channel.port2]);
    lifetime.welcomed?.();
  };
  // A reply the browser refuses to send is lost as an unanswered one is: for a mutation the frame asks its status, for
  // a read its own deadline ends it; the parent's bookkeeping of the write it answers ends regardless.
  const post = (reply: Reply) => {
    try {
      port?.postMessage(reply);
    } catch {
      // The frame's own deadline settles it.
    }
  };
  const refused = (requestId: number, error: unknown): Reply => ({
    requestId,
    ok: false,
    refusal: refusalOf(error),
  });
  // Registers a request in its arrival order, before anything it waits for. Only a request that decodes moves the id a
  // grant names: one refused as malformed was not received as a request.
  const arrive = (bound: Bound, received: unknown) => {
    const request = decodeRequest(received);
    const requestId = request?.requestId ?? requestIdOf(received);
    if (requestId === null) return;
    if (retired) return post({ requestId, ok: false, refusal: "aborted" });
    if (request === null) return post({ requestId, ok: false, refusal: "malformed" });
    arrived = Math.max(arrived, requestId);
    if (isMutation(request)) return mutate(bound, request);
    void read(bound, request).then(post);
  };
  const mutate = (bound: Bound, { requestId, op, payload }: Request<Mutation>) => {
    let prepared: Prepared;
    try {
      // EVIDENCE: validation: `decodeRequest` decoded `payload` with `PAYLOADS[op]`, its op's.
      prepared = (WRITES[op] as (bound: Bound, payload: Payload<Mutation>) => Prepared)(
        bound,
        payload,
      );
    } catch (error) {
      outcomes.set(payload.operationId, Promise.resolve(null));
      return post(refused(requestId, error));
    }
    const before = pending.before(prepared.claims);
    const end = pending.add(prepared.claims);
    const outcome = (async (): Promise<Reply> => {
      try {
        await Promise.all([prepared.ready, before]);
        bound.admit();
        // The write creates its transaction before this task ends: the hallway's read after a leave relies on it.
        return { requestId, ok: true, result: await prepared.write() };
      } catch (error) {
        return refused(requestId, error);
      }
    })();
    const operationId = prepared.claims.operationId;
    // The reply goes out first; then the write's bookkeeping ends and its outcome settles, so that a status request
    // answers after it.
    // The outcome stays the lifetime's: a status answers this attempt's, never another's receipt under its id.
    const settled = outcome.then((reply) => {
      post(reply);
      end();
      prepared.answered?.();
      // EVIDENCE: validation: a mutation's result is its receipt (`Operations`).
      return reply.ok ? (reply.result as Receipt) : null;
    });
    outcomes.set(operationId, settled);
  };
  const read = async (bound: Bound, { requestId, op, payload }: Request): Promise<Reply> => {
    try {
      // EVIDENCE: validation: `decodeRequest` decoded `payload` with `PAYLOADS[op]`, its op's.
      const handler = READS[op as Exclude<Operation, Mutation>] as ReadHandler<Operation>;
      return { requestId, ok: true, result: await handler(bound, payload) };
    } catch (error) {
      return refused(requestId, error);
    }
  };
  type ReadHandler<O extends Operation> = (bound: Bound, payload: Payload<O>) => Promise<Result<O>>;
  const READS: { readonly [O in Exclude<Operation, Mutation>]: ReadHandler<O> } = {
    "session.read": async ({ scope, data, authority }) => {
      await pending.session();
      const read = await data.readSession(scope);
      // The room prepares only the selection its choice was offered at, or one it wrote since: else it moved.
      if (read.keptRevision !== authority.value.revision) throw new Refused("stale");
      return read;
    },
    "values.read": async ({ scope, lifetime, data }) => {
      await pending.visibility();
      return data.readValues(scope, lifetime.id);
    },
    "media.read": async ({ scope, lifetime, data }, { reference }) => {
      await pending.file(reference);
      return { record: await data.readFile(scope, lifetime.id, reference) };
    },
    // An operation that arrived on this port answers once it ended. Another lifetime's may still begin or commit, so
    // its absence here proves nothing: refused (`stale`).
    "operation.status": async (_bound, { operationId }) => {
      const outcome = outcomes.get(operationId);
      if (outcome === undefined) throw new Refused("stale");
      const receipt = await outcome;
      return receipt === null ? { status: "notCommitted" } : { status: "committed", receipt };
    },
    "deletion.owed": async ({ scope, data }) => ({ owed: await data.owedDeletions(scope) }),
    // A Clear's first request, which names it: the page reserved for it as it arrives; then, after every write the frame
    // issued before it, the saved revision the Clear is sent at. Its drop (`saved.clearDropped`) and its submission
    // (`saved.clear`) name it again; each ends that reservation alone.
    "saved.revision": async ({ scope, data, page, clears, clearIds, begun }, { clearId }) => {
      // A Clear is the begun room's, as its writes are.
      if (!begun()) throw new Refused("declined");
      if (clearIds.has(clearId)) throw new Refused("malformed");
      clearIds.add(clearId);
      // A request for the page ends the hand-over the last grant began: its late acknowledgment counts for nothing.
      granted = null;
      const before = pending.all();
      clears.set(clearId, null);
      const held = await page.reserve(handle);
      // Dropped while the page decided: it ends there.
      if (!clears.has(clearId)) {
        held?.release();
        throw new Refused("declined");
      }
      if (held === null) {
        clears.delete(clearId);
        page.declined(handle);
        throw new Refused("declined");
      }
      clears.set(clearId, held);
      try {
        await before;
        const { savedRevision } = await data.revisions(scope);
        if (clears.get(clearId) !== held || !held.current()) throw new Refused("declined");
        return { savedRevision };
      } catch (error) {
        // Dropped or withdrawn meanwhile, whatever the read answered: it is declined.
        const own = clears.get(clearId) === held && held.current();
        held.release();
        if (clears.get(clearId) === held) clears.delete(clearId);
        throw own ? error : new Refused("declined");
      }
    },
    "saved.clearDropped": async ({ clears }, { clearId }) => {
      const held = clears.get(clearId);
      clears.delete(clearId);
      held?.release();
      return {};
    },
    // The page reserved as it arrives; opened after every write the frame issued before it, which an export reads. A
    // lifetime retired meanwhile opens nothing.
    "transfer.open": async (
      { scope, lifetime, data, page, theme, admit, begun },
      { kind, view },
    ) => {
      if (!begun()) throw new Refused("declined");
      granted = null;
      const before = pending.all();
      const held = await page.reserve(handle);
      if (held === null) {
        page.declined(handle);
        return { opened: false };
      }
      try {
        await before;
        admit();
      } catch (error) {
        held.release();
        throw error;
      }
      return {
        opened: await held.openTransfer({
          kind,
          // A Debug room's dialogs are the Playroom's: an export takes the script's own saved data, and an import
          // replaces it and leaves the Debug session playing (DEBUGGER.md "Debug room").
          view: { ...view, debugRoom: scope.room === "debug" },
          dark: theme.dark,
          scope: { ...scope, room: "normal" },
          epoch: lifetime.epoch,
          data,
        }),
      };
    },
    "page.theme": async ({ theme }, { dark }) => {
      theme.dark = dark;
      return {};
    },
  };
  window.addEventListener("message", listen);
  // A document the frame loads after its first, its own navigation included, gets no port: the lifetime ends. One that
  // replaces a welcomed document before that document's own load says so by its ready, above; a page without one there
  // (a failed reload's error page) is not seen (#5866).
  let loads = 0;
  frame.addEventListener("load", () => {
    loads += 1;
    if (loads > 1) handle.retire();
  });
  const handle: FramePort = {
    epoch,
    begin() {
      if (port === null || retired) return;
      begun = true;
      try {
        port.postMessage({ kind: PARENT_BEGIN });
      } catch {
        // Not expected: a closed port drops a message silently. Nothing is retired here.
      }
    },
    grant(focus) {
      if (port === null || retired) return false;
      granted = handoffs += 1;
      port.postMessage({ kind: PARENT_GRANT, after: arrived, focus, handoff: granted });
      return true;
    },
    magnified(magnified) {
      if (!retired) port?.postMessage({ kind: PARENT_MAGNIFIED, magnified });
    },
    retired: ended.signal,
    settled,
    retire() {
      if (retired) return;
      retired = true;
      granted = null;
      ended.abort();
      window.removeEventListener("message", listen);
      lifetime.retiring?.();
      // Writes not yet in their transaction are refused as not begun; one inside it completes or aborts.
      void pending.all().then(() => {
        try {
          port?.postMessage({ kind: PARENT_CLOSED });
        } catch {
          // The frame learns of the close as its port's requests go unanswered.
        }
        port?.close();
        lifetime.retired?.();
        settle();
      });
    },
  };
  return handle;
}

const MUTATIONS: ReadonlySet<Operation> = new Set<Mutation>([
  "keep",
  "session.discard",
  "values.write",
  "values.move",
  "media.stage",
  "media.release",
  "saved.clear",
  "deletion.done",
]);

const isMutation = (request: Request): request is Request<Mutation> => MUTATIONS.has(request.op);

/** The refusal of a failed operation: its own, an aborted transaction's, or `unavailable` for storage that failed. */
function refusalOf(error: unknown) {
  if (error instanceof Refused) return error.refusal;
  return error instanceof DOMException && error.name === "AbortError" ? "aborted" : "unavailable";
}
