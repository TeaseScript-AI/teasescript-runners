import {
  BRIDGE_VERSION,
  type BridgeError,
  type BridgeReply,
  type BridgeSave,
  type BuildIdentity,
  readWorkerMessage,
  sameBuild,
} from "./protocol.js";
import type { ClockTicket } from "../runtime/clock-ticket.js";
import type {
  HaltArgs,
  HaltResult,
  OpArgs,
  OpName,
  OpResult,
  RequestOp,
  WorkerOp,
} from "./op-catalogue.js";
import { decodeMessage, encodeMessage } from "./transport.js";
import { PARKED_OPS } from "./parked-ops.js";

/** How the Playroom side reaches its engine Worker, whatever runs it: a browser Worker, a Node worker or a test port. */
export interface ClientPort {
  post(message: unknown): void;
  listen(listener: (data: unknown) => void): void;
  /** Calls `listener` when the Worker reports an uncaught error or a message it could not deserialize. */
  onFailure(listener: (reason: unknown) => void): void;
  terminate(): void;
}

/** A successful reply's data: `R`, the result its op's definition gives (`OpResult`), the same build's, unchecked. */
export interface BridgeResult<R = unknown> {
  readonly session: string | null;
  readonly revision: number | null;
  readonly eventsThrough: number | null;
  readonly result: R;
  readonly view: unknown;
  /** Debug's recording's receipt of the reply (`WireJournal.received`), which the publications it brings carry. */
  readonly receipt?: WireReceipt | null;
}

/** A reply's receipt in Debug's recording, which only the recording that gave it reads. */
export interface WireReceipt {
  readonly recorded: true;
}

/**
 * What Debug's recording hears of the wire (#3040): each request as it is admitted to the port, encoded, with whether it
 * was posted (`null` for one whose arguments could not be encoded), and each reply that settles a posted request, once
 * decoded, which it answers with its receipt. A throw is reported, never thrown into the request or its reply.
 */
export interface WireJournal {
  requested(id: number, message: unknown, posted: boolean): void;
  received(reply: BridgeReply): WireReceipt | null;
  /** Whether a request posted now goes to a recording that keeps the Worker's saves (`BridgeRequest.saves`). */
  saves?(): boolean;
  /** A session's save that follows the reply it last received (`BridgeSave`); a journal that keeps none has none. */
  saved?(save: BridgeSave): void;
}

/** A request the Worker refused or whose op threw; `name` is the class the op's error had. */
export class BridgeRequestError extends Error {
  readonly kind: BridgeError["kind"];
  readonly code: string | null;
  readonly info: unknown;
  /** Whether the session ended, so no later op may use it. */
  readonly ended: boolean;
  constructor(error: BridgeError) {
    super(error.message);
    this.name = error.class;
    this.kind = error.kind;
    this.code = error.code;
    this.info = error.info;
    this.ended = error.ended;
  }
}

/** What a request a parking refuses is rejected with (`BridgeClient.park`): it was not sent, and changed nothing. */
function parkedError(op: string): BridgeRequestError {
  return new BridgeRequestError({
    kind: "bridge",
    class: "BridgeRefusal",
    code: "parked",
    message: `Debug's rewind holds the session; ${op} was not sent.`,
    ended: false,
  });
}

/** The Worker could not start: its module did not load, it threw, or it belongs to another build. */
export class BridgeStartupError extends Error {
  override readonly name = "BridgeStartupError";
}

/**
 * What the client still knew when its Worker was lost, as `Date.now()` times: the oldest request without a reply and
 * since when it was the oldest, the last reply of any kind, and the last reply that published a session.
 */
export interface WorkerLossFacts {
  readonly at: number;
  readonly unanswered: { readonly op: string; readonly since: number } | null;
  readonly lastAnswer: number | null;
  readonly lastPublication: {
    readonly session: string;
    readonly revision: number;
    readonly at: number;
  } | null;
}

/** The Worker was lost or terminated; its sessions are gone, and no request was repeated. */
export class BridgeLostError extends Error {
  override readonly name = "BridgeLostError";
  constructor(
    message: string,
    /** What the client knew at the loss; `null` for a Worker that never started. */
    readonly facts: WorkerLossFacts | null = null,
  ) {
    super(message);
  }
}

/**
 * Called with a successful reply as it arrives, before the request's promise settles, so a session's store applies the
 * reply's publication in arrival order, also when a transport delivers replies early (the tests' in-process backend). A throw rejects
 * the request instead.
 */
export type ReplyHook<R = unknown> = (result: BridgeResult<R>) => void;

/** What a client section sends: a request for the section's session, without waiting for other requests. */
export type SectionSend = <O extends OpName>(
  ...call: O extends unknown
    ? [op: O, args: OpArgs<O>, basis: number | null, onReply?: ReplyHook<OpResult<O>>]
    : never
) => Promise<BridgeResult<OpResult<O>>>;

/** Whether `post` posted its request: then its reply, else why it did not, decided before `post` returns. */
export type PostDisposition<R = unknown> =
  | { readonly posted: true; readonly reply: Promise<BridgeResult<R>> }
  | { readonly posted: false; readonly error: Error };

/** The oldest request posted to the Worker that has no reply yet: its op and the session it names (`null`: none). */
export interface UnansweredRequest {
  readonly op: string;
  readonly session: string | null;
}

/** A request's options (`BridgeClient.request`), its hook given its op's result. */
export interface RequestOptions<R = unknown> {
  readonly session?: string | null;
  readonly basis?: number | null;
  readonly onReply?: ReplyHook<R>;
  readonly after?: string;
}

/**
 * One parking of the client (`BridgeClient.park`): `close` refuses from then on every op but `release` and a halt, and
 * settles once no request posted lacks its reply or the Worker ended; `release` ends this parking, not a later one.
 */
export interface Parking {
  close(): Promise<void>;
  release(): void;
}

/**
 * How requests reach the host. Requests of no session reach it in the order the page made them: each is posted when it
 * is made. A session's requests (its own ops, and the reads of it sent `after` it) each wait for that session's earlier
 * replies. Not promised: any order between a session's queued request and a connection request made later.
 */
export interface BridgeClient {
  /**
   * Sends one request. Of a session, or of none `after` a session: once that session's earlier requests have their
   * replies, holding its turn (a read of the session follows what was posted before it). Of no session otherwise: at
   * once (`post`).
   */
  request<O extends RequestOp>(
    ...call: O extends unknown
      ? [op: O, args: OpArgs<O>, options?: RequestOptions<OpResult<O>>]
      : never
  ): Promise<BridgeResult<OpResult<O>>>;
  /**
   * Runs `body` in the session's exclusive request queue, keeping other queued work out of its observation, page checks
   * and effects, and final op. A halt signals past that queue. `ticket` is the scene clock's (`ClockTicket`, whose
   * comment says what its type decides).
   */
  section<T>(
    session: string,
    ticket: ClockTicket,
    body: (send: SectionSend) => Promise<T>,
  ): Promise<T>;
  /**
   * Posts op `op` of no session now, behind no earlier request's reply, as `request` sends it, and says before it
   * returns whether it was posted: not on a lost client, nor with arguments that cannot cross. The host runs it in
   * arrival order, after every request posted before it and before every ordinary one posted after it (a `halt` is
   * dispatched on receipt, ahead of work the host still awaits).
   */
  post<O extends WorkerOp>(
    ...call: O extends unknown ? [op: O, args: OpArgs<O>] : never
  ): PostDisposition<OpResult<O>>;
  /**
   * Sends one request at once, ahead of the requests waiting for its session, as `halt` must be: the host handles it on
   * receipt too.
   */
  signal(
    op: "halt",
    args: HaltArgs,
    session: string,
    onReply?: ReplyHook<HaltResult>,
  ): Promise<BridgeResult<HaltResult>>;
  /** Ends the Worker: pending requests fail with `BridgeLostError`. An intentional end is no loss: no `onLoss` call. */
  terminate(): void;
  /** Calls `listener` once if the Worker is lost: it failed or sent what no host sends, not `terminate()`. */
  onLoss(listener: (error: BridgeLostError) => void): void;
  /**
   * Parks the client for Debug's rewind: until its `release`, an op `PARKED_OPS` refuses is refused (`parked`), unsent,
   * when a request or section asks for it and again as it would be posted; a halt is not. What was posted before
   * settles as usual. A later parking replaces an earlier one.
   */
  park(): Parking;
  /** Whether nothing waits: no request posted without its reply, and none a session's turn still holds back. */
  idle(): boolean;
  /**
   * Calls `listener` with the oldest posted request without a reply, now and whenever it changes, or with `null` while
   * every posted request has its reply or once the Worker ended. Each request is its own object. A request a session's
   * turn still holds back is not posted yet. Returns the function that stops the calls.
   */
  watchUnanswered(listener: (oldest: UnansweredRequest | null) => void): () => void;
}

/**
 * Connects to the Worker behind `port` once it is ready and of the same build. A Worker that fails before `ready`, or
 * says it is another build, is a startup failure; after `ready`, a reported failure or an unreadable message loses it.
 */
export async function connectBridge(
  port: ClientPort,
  build: BuildIdentity,
  journal?: WireJournal,
): Promise<BridgeClient> {
  const { client, ready } = openBridge(port, build, journal);
  await ready;
  return client;
}

/**
 * The mark `sendDebugView` puts on its options, without which the client refuses `debugView`. It tells that sender
 * from the client's plain forms, not where a request came from: code that sends the op with a mark it was not given
 * passes, which the page's sources are checked by name not to do (the bridge's generated Variables test).
 */
const ADMITTED = Symbol("debugView admitted");

/**
 * Sends `debugView` as `request` sends a request, with the client's mark. Its caller is the page's bridge, once it has
 * checked the request's page counts against the session that issued their keys (`PlayerBridge.debugView`).
 */
export function sendDebugView(
  client: BridgeClient,
  args: OpArgs<"debugView">,
  options: RequestOptions<OpResult<"debugView">>,
): Promise<BridgeResult<OpResult<"debugView">>> {
  return client.request("debugView", args, Object.assign({ [ADMITTED]: true }, options));
}

/** Why `debugView` sent without `sendDebugView`'s mark is refused, or `null` for another op or marked `options`. */
function rawDebugView(op: string, options?: RequestOptions): Error | null {
  return op === "debugView" && !(options !== undefined && ADMITTED in options)
    ? new Error(
        "'debugView' goes through the page's bridge, which checks its page counts (`PlayerBridge.debugView`).",
      )
    : null;
}

/**
 * The client of the Worker behind `port`, at once, and `ready`, which settles as `connectBridge` does. Its requests post
 * at once too; a port that delivers them only once its Worker runs, as a browser's does, keeps them until then.
 */
export function openBridge(
  port: ClientPort,
  build: BuildIdentity,
  journal?: WireJournal,
): { readonly client: BridgeClient; readonly ready: Promise<void> } {
  let opened!: BridgeClient;
  const ready = new Promise<void>((resolveClient, rejectClient) => {
    let announced = false;
    let lost: BridgeLostError | null = null;
    let nextId = 1;
    const pending = new Map<
      number,
      {
        resolve: (result: BridgeResult) => void;
        reject: (error: Error) => void;
        onReply: ReplyHook | undefined;
        readonly unanswered: UnansweredRequest;
      }
    >();
    const lossListeners: ((error: BridgeLostError) => void)[] = [];
    // The oldest posted request without a reply is the first entry of `pending`, which keeps posting order.
    const unansweredListeners = new Set<(oldest: UnansweredRequest | null) => void>();
    let reportedOldest: UnansweredRequest | null = null;
    let reportedSince = 0;
    // The loss's facts (`WorkerLossFacts`).
    let lastAnswer: number | null = null;
    let lastPublication: WorkerLossFacts["lastPublication"] = null;
    const unansweredChanged = (): void => {
      const oldest = pending.values().next().value?.unanswered ?? null;
      if (oldest === reportedOldest) return;
      reportedOldest = oldest;
      reportedSince = Date.now();
      // An observer's fault is reported, never thrown into the reply's or the loss's delivery.
      for (const listener of unansweredListeners)
        try {
          listener(oldest);
        } catch (error) {
          console.error("[playroom] unanswered-request listener failed", error);
        }
    };
    const locks = new Map<string, Promise<void>>();
    // The recording's fault is reported, never thrown into play.
    const note = (write: (journal: WireJournal) => void): void => {
      if (journal === undefined) return;
      try {
        write(journal);
      } catch (error) {
        console.error("[playroom] the wire's journal failed", error);
      }
    };

    // Whether the Worker ended by `terminate()`, which rejects what is pending but reports no loss.
    let terminated = false;
    // Debug's rewind's parking, while it lasts (`park`), whether it is closed, and the waits for no posted request.
    let parked: Parking | null = null;
    let closed = false;
    const idleWaits: (() => void)[] = [];
    const idleNow = (): void => {
      if (pending.size === 0 || lost !== null) for (const wake of idleWaits.splice(0)) wake();
    };
    const refusedByParking = (op: string): Error | null => {
      if (parked === null || op === "halt") return null;
      if (closed) return op === "release" ? null : parkedError(op);
      // EVIDENCE: invariant: every op the page posts but `halt` is a `RequestOp`, as `BridgeClient`'s signatures pair them.
      return PARKED_OPS[op as RequestOp] === "posts" ? null : parkedError(op);
    };
    const lose = (message: string, intentional = false): void => {
      if (lost !== null) return;
      lost = new BridgeLostError(
        message,
        Object.freeze({
          at: Date.now(),
          unanswered:
            reportedOldest === null ? null : { op: reportedOldest.op, since: reportedSince },
          lastAnswer,
          lastPublication,
        }),
      );
      terminated = intentional;
      port.terminate();
      for (const entry of pending.values()) entry.reject(lost);
      pending.clear();
      unansweredChanged();
      idleNow();
      const listeners = lossListeners.splice(0);
      if (!intentional) for (const listener of listeners) listener(lost);
    };
    const fail = (message: string): void => {
      if (!announced) {
        announced = true;
        lost = new BridgeLostError(message);
        port.terminate();
        // Requests sent before `ready` (`openBridge`) fail with the startup failure too.
        const failure = new BridgeStartupError(message);
        for (const entry of pending.values()) entry.reject(failure);
        pending.clear();
        unansweredChanged();
        rejectClient(failure);
        return;
      }
      lose(message);
    };

    port.onFailure((reason) =>
      fail(
        `The engine Worker failed: ${reason instanceof Error ? reason.message : String(reason)}`,
      ),
    );
    port.listen((data) => {
      const message = readWorkerMessage(decodeMessage(data));
      if (message === null)
        return fail("The engine Worker sent a message the Playroom cannot read.");
      if (message.kind === "ready") {
        if (announced) return lose("The engine Worker announced itself twice.");
        if (!sameBuild(message.build, build))
          return fail("The engine Worker belongs to another build of the Playroom.");
        announced = true;
        resolveClient();
        return;
      }
      if (message.kind === "save") return note((wire) => wire.saved?.(message));
      settle(message);
    });

    function settle(reply: BridgeReply): void {
      const entry = pending.get(reply.id);
      if (entry === undefined) return;
      pending.delete(reply.id);
      let receipt: WireReceipt | null = null;
      note((wire) => void (receipt = wire.received(reply)));
      // A refusal is an answer too.
      lastAnswer = Date.now();
      unansweredChanged();
      if (!reply.ok) {
        entry.reject(new BridgeRequestError(reply.error));
        return idleNow();
      }
      if (reply.session !== null && reply.revision !== null)
        lastPublication = { session: reply.session, revision: reply.revision, at: lastAnswer };
      const result: BridgeResult = {
        session: reply.session,
        revision: reply.revision,
        eventsThrough: reply.eventsThrough,
        result: reply.result,
        view: reply.view,
        // Only a recorded reply carries one: a result outside a recording stays as it was.
        ...(receipt === null ? {} : { receipt }),
      };
      try {
        entry.onReply?.(result);
      } catch (error) {
        entry.reject(error instanceof Error ? error : new Error(String(error)));
        return idleNow();
      }
      entry.resolve(result);
      idleNow();
    }

    /** Encodes and posts request `id`, telling the journal; throws, unposted, what cannot be encoded or posted. */
    function admit(
      id: number,
      op: string,
      args: unknown,
      session: string | null,
      basis: number | null,
    ): void {
      let message: unknown = null;
      let saves = false;
      note((wire) => void (saves = wire.saves?.() === true));
      try {
        message = encodeMessage({
          v: BRIDGE_VERSION,
          kind: "request",
          id,
          session,
          basis,
          op,
          args,
          ...(saves ? { saves: true } : {}),
        });
        port.post(message);
      } catch (error) {
        note((wire) => wire.requested(id, message, false));
        throw error;
      }
      note((wire) => wire.requested(id, message, true));
    }

    function send(
      op: string,
      args: unknown,
      session: string | null,
      basis: number | null,
      onReply?: ReplyHook,
    ): Promise<BridgeResult> {
      if (lost !== null) return Promise.reject(lost);
      const refused = refusedByParking(op);
      if (refused !== null) return Promise.reject(refused);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, onReply, unanswered: { op, session } });
        try {
          admit(id, op, args, session, basis);
        } catch (error) {
          // Arguments that cannot cross never reach the Worker; the request fails here, without effect.
          pending.delete(id);
          unansweredChanged();
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        unansweredChanged();
      });
    }

    /** `BridgeClient.post`: the request of no session posted now, or why it was not. */
    function post(op: string, args: unknown, onReply?: ReplyHook): PostDisposition {
      if (lost !== null) return { posted: false, error: lost };
      const refused = refusedByParking(op);
      if (refused !== null) return { posted: false, error: refused };
      const id = nextId++;
      let entry!: { resolve: (result: BridgeResult) => void; reject: (error: Error) => void };
      const reply = new Promise<BridgeResult>((resolve, reject) => (entry = { resolve, reject }));
      pending.set(id, { ...entry, onReply, unanswered: { op, session: null } });
      try {
        admit(id, op, args, null, null);
      } catch (error) {
        // Arguments that cannot cross never reach the Worker; the request is not posted, without effect.
        pending.delete(id);
        return { posted: false, error: error instanceof Error ? error : new Error(String(error)) };
      }
      unansweredChanged();
      return { posted: true, reply };
    }

    /**
     * Runs `body` once every earlier holder of `key` is done, and holds `key` until `body` settles. With no holder,
     * `body` starts at once, so a request posts before `request` returns.
     */
    function exclusive<T>(key: string, body: () => Promise<T>): Promise<T> {
      const before = locks.get(key);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const chain = (before ?? Promise.resolve()).then(() => held);
      locks.set(key, chain);
      const run = async (): Promise<T> => {
        try {
          return await body();
        } finally {
          release();
          if (locks.get(key) === chain) locks.delete(key);
        }
      };
      return before === undefined ? run() : before.then(run);
    }

    const request = (op: string, args: unknown, options: RequestOptions = {}) => {
      const refused = refusedByParking(op);
      if (refused !== null) return Promise.reject(refused);
      const session = options.session ?? null;
      const turn = session ?? options.after;
      if (turn === undefined) {
        const sent = post(op, args, options.onReply);
        return sent.posted ? sent.reply : Promise.reject(sent.error);
      }
      return exclusive(turn, () => send(op, args, session, options.basis ?? null, options.onReply));
    };
    // The transport carries any op with any arguments, and the host checks them; callers see `BridgeClient`'s pairs of
    // each op with its arguments and result (`op-catalogue.ts`). EVIDENCE: invariant: the same functions under that type.
    const client = {
      request: (op: string, args: unknown, options: RequestOptions = {}) => {
        const refused = rawDebugView(op, options);
        return refused === null ? request(op, args, options) : Promise.reject(refused);
      },
      section: <T>(
        session: string,
        _ticket: ClockTicket,
        body: (
          send: (
            op: string,
            args: unknown,
            basis: number | null,
            onReply?: ReplyHook,
          ) => Promise<BridgeResult>,
        ) => Promise<T>,
      ) => {
        // A section is the session's own work: a parking refuses it as it is asked.
        if (parked !== null) return Promise.reject(parkedError("section"));
        return exclusive(session, () =>
          body((op, args, basis, onReply) => {
            const refused = rawDebugView(op);
            return refused === null
              ? send(op, args, session, basis, onReply)
              : Promise.reject(refused);
          }),
        );
      },
      post: (op: string, args: unknown): PostDisposition => {
        const refused = rawDebugView(op);
        return refused === null ? post(op, args) : { posted: false, error: refused };
      },
      signal: (op: string, args: unknown, session: string, onReply?: ReplyHook) => {
        const refused = rawDebugView(op);
        return refused === null ? send(op, args, session, null, onReply) : Promise.reject(refused);
      },
      terminate: () => lose("The engine Worker was terminated.", true),
      onLoss: (listener: (error: BridgeLostError) => void) => {
        if (lost === null) lossListeners.push(listener);
        else if (!terminated) listener(lost);
      },
      watchUnanswered: (listener: (oldest: UnansweredRequest | null) => void) => {
        unansweredListeners.add(listener);
        listener(reportedOldest);
        return () => void unansweredListeners.delete(listener);
      },
      park: (): Parking => {
        const parking: Parking = {
          close: () => {
            if (parked === parking) closed = true;
            return new Promise<void>((wake) => {
              idleWaits.push(wake);
              idleNow();
            });
          },
          release: () => {
            if (parked !== parking) return;
            parked = null;
            closed = false;
          },
        };
        parked = parking;
        closed = false;
        return parking;
      },
      idle: () => pending.size === 0 && locks.size === 0,
    } as BridgeClient;
    opened = client;
  });
  return { client: opened, ready };
}
