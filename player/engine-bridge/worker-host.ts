import {
  BRIDGE_VERSION,
  type BridgeEvidence,
  type BridgeError,
  type BridgeReply,
  type BridgeRequest,
  type BuildIdentity,
  type DebugLoadNote,
  readRequest,
  refusal,
} from "./protocol.js";
import { type Delivery, type DeliveryOwner, deliveryOwner, OwnedMap } from "./delivery.js";
import { decodeMessage, encodeMessage } from "./transport.js";
import { isWorkerPartFailure } from "./worker-part.js";
import type { SaveCapture, SaveSpacing } from "./save-spacing.js";
import { saveDigest } from "./save-digest.js";

/** How the Worker side sends and receives messages, whatever runs it: a browser Worker, a Node worker or a test port. */
export interface HostPort {
  post(message: unknown): void;
  listen(listener: (data: unknown) => void): void;
}

/** A session the Worker holds for a client. */
export interface HostSession {
  /** Whether an op made from the session's revision `basis` may run (`null`: the op read no revision). */
  accepts(basis: number | null): boolean;
  /** The session's revision now. */
  readonly revision: number;
  /** What `halt`'s acknowledgement carries for the session, when its kind of session gives anything. */
  atStop?(args: unknown): StopPayload;
  /** Whether a halt's non-null arguments are this session's stop arguments; a halt without arguments is a plain stop. */
  checkStop?(args: unknown): boolean;
  /**
   * A halt with arguments `args` arrived for the session, before the work running at it settled: whether the session
   * admits it. A refused stop changed nothing, and the halt is refused before it halts the session.
   */
  stopRequested?(args: unknown): boolean;
  /** The session left the host, however it left (released, deleted, or undone with its delivery). */
  retired?(): void;
  /**
   * The session's save for Debug's recording, at its latest publication, or `null` where it gives none now: a kind of
   * session without saves, or one whose state reaches past what its replies settled (`SaveSpacing`).
   */
  capture?(): SaveCapture | null;
}

/** What a session's stop acknowledgement carries: its kind of session defines it, and that kind's client reads it. */
export type StopPayload = OpOutcome["result"];

/** What an op returns: its result, and for a session op the session's revision and view after it. */
export interface OpOutcome<R = unknown> {
  readonly result: R;
  /** The session an op on the Worker created, which the reply names. */
  readonly session?: string;
  readonly eventsThrough?: number | null;
  readonly view?: unknown;
  /** How many steps a catch-up's step took, which its reply carries (`BridgeReply`'s `progress`). */
  readonly progress?: number;
  /** Where that step returned, which Debug's recording keeps (`BridgeEvidence`). */
  readonly boundary?: BridgeEvidence["boundary"];
}

export interface HostSessions {
  get(id: string): HostSession | undefined;
  /** Keeps `session` under a new ID, which it returns, owned by the open delivery until it is posted (`delivery.ts`). */
  add(session: HostSession): string;
  delete(id: string): void;
  clear(): void;
}

/**
 * One op: whether it works on a session (and then reads a basis), how its arguments are checked, and what it does. A
 * session op receives its session; an op on the Worker itself receives `null`. `checkArguments` admits `A`, which `run`
 * receives, and `run` gives `R`. `Sent`, `A` by default, is what a caller sends: narrower where the engine validates
 * what the check admits only in shape, never wider, as `Sent extends A` is checked where an op names it.
 */
export interface BridgeOp<
  A = unknown,
  R = unknown,
  S extends "none" | "existing" = "none" | "existing",
  Sent extends A = A,
> {
  readonly session: S;
  /** Whether a session op acts on what its caller saw, and so needs a basis the session accepts; yes by default. */
  readonly readsBasis?: boolean;
  readonly checkArguments: (args: unknown) => args is A;
  /**
   * A method, so that an op of any arguments is also a `BridgeOp` of unknown ones, as the host's table holds it
   * (`BridgeOps`): the host passes it only arguments its `checkArguments` admitted.
   */
  run(
    args: A,
    sessions: HostSessions,
    session: { readonly id: string; readonly value: HostSession } | null,
  ): OpOutcome<R> | Promise<OpOutcome<R>>;
  /** Whether an error the op threw ends its session, which the host then deletes; never by default. */
  readonly ends?: (error: unknown) => boolean;
  /**
   * Whether an error the op threw left its session's runner ended, reported in the error's `ended` without deleting the
   * session, which can still recover; `ends` decides by default.
   */
  readonly ended?: (error: unknown, session: HostSession | null) => boolean;
  /**
   * What the op keeps of a failed run once its own error reply crossed, as a step the host takes then; `null`, or no
   * member, keeps nothing. Its delivery's allocations are undone first, as for every failed op.
   */
  readonly keptOnError?: (error: unknown) => (() => void) | null;
  /** Type only, never set: what a caller sends (`Sent`), which `op-catalogue.ts` reads. */
  readonly sends?: Sent;
}

/** Ops by name, as the host's table holds them: each of its own arguments, which its `checkArguments` admits. */
export type BridgeOps = Readonly<Record<string, BridgeOp>>;

/**
 * What Debug's replay installs in a host before its first message (#3040 design round 10), outside any request: the
 * last request ID and the serial the recorded host had reached at the save it replays from, and the sessions it held
 * then, under their recorded IDs.
 */
export interface HostSeed {
  readonly lastId: number;
  readonly serial: number;
  readonly sessions: readonly (readonly [string, HostSession])[];
}

/** A reply's fields after its envelope: a success with its data, or an error. */
type ReplyBody =
  | Omit<Extract<BridgeReply, { ok: true }>, "v" | "kind" | "id" | "session">
  | Omit<Extract<BridgeReply, { ok: false }>, "v" | "kind" | "id" | "session">;

/** What a reply answers: a request, or only the ID and session read from a message that is none. */
interface Answered {
  readonly id: number;
  readonly session: string | null;
  readonly op?: string;
  readonly saves?: true;
}

/**
 * What an op threw, as data: the class name, and the code and details it had, whether it holds them itself (as a
 * `RuntimeDataError`'s `code`) or in its `info` (as a `CheckpointError`'s diagnostic). A name that is not a string
 * gives the class `Error`, and a message that is not a string its text (#4984): the reply takes strings only. Each is
 * read once, as a getter may answer otherwise the second time.
 */
function thrownError(error: unknown, ended: boolean): BridgeError {
  if (!(error instanceof Error))
    return { kind: "engine", class: "Error", code: null, message: text(error), ended };
  const name: unknown = error.name;
  const message: unknown = error.message;
  const info =
    "info" in error && typeof error.info === "object" && error.info !== null ? error.info : null;
  const code =
    "code" in error && typeof error.code === "string"
      ? error.code
      : info !== null && "code" in info && typeof info.code === "string"
        ? info.code
        : null;
  const path = "path" in error && typeof error.path === "string" ? error.path : undefined;
  const details = info ?? (path === undefined ? undefined : { path });
  return {
    kind: "engine",
    class: typeof name === "string" ? name : "Error",
    code,
    message: text(message),
    ...(details === undefined ? {} : { info: details }),
    ended,
  };
}

/** `value` as text, or "" where its conversion throws (such as an object without `toString`). */
function text(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return String(value);
  } catch {
    return "";
  }
}

/** A failed request's error: a part of the Worker that is not available (`worker`), else what the op threw (`engine`). */
function errorReply(error: unknown, ended: boolean): BridgeError {
  if (isWorkerPartFailure(error)) return partError(error.cause, ended);
  return thrownError(error, ended);
}

/** A connection's debug form load notes, for its recorded replies' evidence (`DebugLoads`). */
export interface LoadNotes {
  /** A request is dispatched: its op's asks are noted where it is `recorded`, and earlier ones go. */
  dispatched(recorded: boolean): void;
  /** The notes of the recorded request settling now. */
  take(): readonly DebugLoadNote[];
}

/**
 * The reply of a Worker part that is not available, made of strings read in one guard and without `info` or `code`, so
 * that no read of `cause` can throw past it and no field can fail to cross (#4984): it is always a `worker` error.
 */
function partError(cause: unknown, ended: boolean): BridgeError {
  let name = "Error";
  let message = "";
  try {
    if (cause instanceof Error) {
      const read: unknown = cause.name;
      if (typeof read === "string") name = read;
      message = text(cause.message);
    } else message = text(cause);
  } catch {
    // What was read before the throw stays.
  }
  return { kind: "worker", class: name, code: null, message, ended };
}

/** The ops every host has: releasing a session the client no longer holds. */
const HOST_OPS = {
  release: {
    session: "existing",
    readsBasis: false,
    checkArguments: (args): args is null => args === null,
    run: (_args, sessions, session) => {
      sessions.delete(session!.id);
      return { result: null };
    },
  } satisfies BridgeOp<null, null, "existing">,
} satisfies BridgeOps;

/** The ops every host has, by name (`HOST_OPS`). */
export type HostOps = typeof HOST_OPS;

/** The control that halts a session's work, which the host handles as it receives it, outside its op table. */
const HALT = "halt";

/** Whether every host handles a request of op `op` itself, for any session: an op of `HOST_OPS`, or `halt`. */
export function isHostRequest(op: string): boolean {
  return op === HALT || Object.hasOwn(HOST_OPS, op);
}

/**
 * long-comment -- invariant: the host's order, refusal, error, delivery and halt contract, which the client relies on.
 * Serves `ops` on `port`: announces `ready`, then handles requests one at a time in arrival order. A synchronous op runs
 * and its reply is posted before the host returns from the message; an op that returns a promise is awaited, and the
 * requests after it wait, in arrival order. A request is refused, without effect, when its version, envelope, op,
 * arguments, order, session or basis is wrong. Every error an op throws becomes an `engine` error reply, but a part of
 * the Worker that failed to load a `worker` one; nothing is retried.
 *
 * Each op runs in a delivery of `owner` (`delivery.ts`), the connection's, which a Playroom host shares with its ops'
 * context: what the op allocates, a session it adds included, is undone when the op throws or its success reply cannot be
 * built, encoded or posted, before the error reply goes. Without its owner, a context's allocations are refused.
 *
 * Returns the host's sessions, which no product code reads.
 *
 * `halt` (a session request) is handled on receipt, ahead of the requests still waiting: from then on every request of
 * that session but `release` is refused as `halted`, so what a Playroom error stop left queued has no effect. Its reply
 * acknowledges the stop: it follows every reply to an op of the session that ran, as replies are posted in order and one
 * still awaited is answered first.
 *
 * A request the page records (`BridgeRequest.saves`) gets the host's evidence on its reply (`BridgeEvidence`): the
 * connection's serial, counted up at each request's dispatch and settlement and each halt's receipt and
 * acknowledgement, and the debug form loads its op made (`loads`), which only a recorded request's dispatch notes.
 *
 * A host Debug's replay starts begins from `seed` (`HostSeed`).
 */
export function startBridgeHost(
  port: HostPort,
  ops: BridgeOps,
  build: BuildIdentity,
  owner: DeliveryOwner = deliveryOwner(),
  saves: SaveSpacing | null = null,
  loads: LoadNotes | null = null,
  seed: HostSeed | null = null,
): HostSessions {
  const table: BridgeOps = { ...ops, ...HOST_OPS };
  const halted = new Set<string>();
  // A session leaving, however it leaves, takes its stop with it, and tells itself.
  const held = new OwnedMap<string, HostSession>(owner, (session, id) => {
    halted.delete(id);
    saves?.retired(id);
    session.retired?.();
  });
  let nextSession = 1;
  const sessions: HostSessions = {
    get: (id) => held.get(id),
    add: (session) => {
      const id = `s${nextSession++}`;
      held.set(id, session);
      return id;
    },
    delete: (id) => {
      held.delete(id);
    },
    clear: () => {
      held.clear();
    },
  };
  let lastId = seed?.lastId ?? 0;
  /** The awaited op that later requests wait behind, or `null`. */
  let busy: Promise<void> | null = null;
  /** The session of the awaited op, whose reply `halt`'s acknowledgement must follow. */
  let busySession: string | null = null;
  const waiting: Waiting[] = [];
  let serial = seed?.serial ?? 0;
  if (seed !== null && seed.sessions.length > 0) {
    const delivery = owner.begin();
    for (const [id, session] of seed.sessions) {
      held.set(id, session);
      const number = /^s(\d+)$/u.exec(id);
      if (number !== null) nextSession = Math.max(nextSession, Number(number[1]) + 1);
    }
    owner.commit(delivery);
  }

  /**
   * The evidence of `request`'s reply, dispatched (or, for a halt, received) at serial `at`, settled now; with the loads
   * its op made and, for a catch-up's step, `boundary`. Every settlement takes a serial; the evidence is only for a
   * request the page records.
   */
  const evidenceOf = (
    request: Answered,
    at: number,
    boundary?: BridgeEvidence["boundary"],
  ): { readonly evidence?: BridgeEvidence } => {
    serial += 1;
    if (request.saves !== true) return {};
    const notes = request.op === HALT ? [] : (loads?.take() ?? []);
    return {
      evidence: {
        serials: [at, serial],
        ...(notes.length === 0 ? {} : { loads: notes }),
        ...(boundary === undefined ? {} : { boundary }),
      },
    };
  };

  /** Posts `body` as the reply to `request`; `false` when it could not cross and an error reply went in its place. */
  const post = (request: Answered, body: ReplyBody, at: number): boolean => {
    const envelope = {
      v: BRIDGE_VERSION,
      kind: "reply",
      id: request.id,
      session: request.session,
      ...evidenceOf(request, at),
    };
    try {
      port.post(encodeMessage({ ...envelope, ...body }));
      return true;
    } catch (error) {
      // A result that cannot cross (a DataCloneError) still answers the request.
      port.post(encodeMessage({ ...envelope, ok: false, error: errorReply(error, false) }));
      return false;
    }
  };
  const reply = (request: Answered, body: ReplyBody, at: number): void =>
    void post(request, body, at);
  const refuse = (request: Answered, error: BridgeError, at: number): void =>
    reply(request, { ok: false, error }, at);

  /** A message as received: `previous` is the ID it fails to follow, or `null` when it is in order. */
  interface Received {
    readonly data: unknown;
    readonly previous: number | null;
  }
  /** A message waiting behind the awaited op, or the acknowledgement of a halt of its session, in its place among them. */
  type Waiting = Received | { readonly acknowledge: () => void };

  function handle({ data, previous }: Received): void | Promise<void> {
    const request = readRequest(data);
    if (typeof request === "string") {
      // A reply needs the request's ID; a message without a readable one gets none.
      const raw: unknown = data;
      const rawId = typeof raw === "object" && raw !== null && "id" in raw ? raw.id : undefined;
      const rawSession =
        typeof raw === "object" && raw !== null && "session" in raw ? raw.session : undefined;
      const id =
        typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0 ? rawId : null;
      if (id !== null)
        refuse(
          { id, session: typeof rawSession === "string" ? rawSession : null },
          refusal(
            request,
            request === "version" ? `Bridge version ${BRIDGE_VERSION} only.` : "Malformed request.",
          ),
          0,
        );
      return;
    }
    serial += 1;
    const at = serial;
    // A load no earlier op settled with is none of this one's; one of an op not recorded is noted for none.
    loads?.dispatched(request.saves === true);
    if (previous !== null) {
      refuse(
        request,
        refusal("order", `Request ${request.id} does not follow request ${previous}.`),
        at,
      );
      return;
    }
    // Whatever goes wrong in dispatch, the request still gets its reply.
    const failed = (error: unknown) => refuse(request, errorReply(error, false), at);
    try {
      const pending = dispatch(request, at);
      if (pending !== undefined) return pending.catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  function dispatch(request: BridgeRequest, at: number): void | Promise<void> {
    const op = Object.hasOwn(table, request.op) ? table[request.op] : undefined;
    if (op === undefined)
      return refuse(request, refusal("unknownOp", `No op '${request.op}'.`), at);
    let session: { readonly id: string; readonly value: HostSession } | null = null;
    if (op.session === "existing") {
      const value = request.session === null ? undefined : held.get(request.session);
      if (value === undefined)
        return refuse(
          request,
          refusal("session", "The request names no session the Worker holds."),
          at,
        );
      if (halted.has(request.session!) && request.op !== "release")
        return refuse(request, refusal("halted", "The Playroom stopped this session."), at);
      if (op.readsBasis !== false && !value.accepts(request.basis))
        return refuse(
          request,
          refusal("basis", "The request was made from a revision the session no longer accepts."),
          at,
        );
      session = { id: request.session!, value };
    } else if (request.session !== null) {
      return refuse(request, refusal("session", `Op '${request.op}' works on no session.`), at);
    }
    let wellFormed: boolean;
    try {
      wellFormed = op.checkArguments(request.args);
    } catch {
      wellFormed = false;
    }
    if (!wellFormed)
      return refuse(request, refusal("arguments", `Malformed arguments for '${request.op}'.`), at);
    const delivery = owner.begin();
    const dispatched = saves?.now() ?? 0;
    const fail = (error: unknown): void => {
      const keep = op.keptOnError?.(error) ?? null;
      abort(delivery);
      const ends = op.ends?.(error) ?? false;
      if (ends && session !== null) held.delete(session.id);
      const crossed = post(
        request,
        { ok: false, error: errorReply(error, op.ended?.(error, session?.value ?? null) ?? ends) },
        at,
      );
      // Only once this error reply crossed, and while the connection stays open.
      if (crossed && keep !== null && !owner.closed) keep();
    };
    let outcome: OpOutcome | Promise<OpOutcome>;
    try {
      outcome = op.run(request.args, sessions, session);
    } catch (error) {
      return fail(error);
    }
    if (outcome instanceof Promise)
      return outcome.then(
        (settled) => answer(request, session, settled, delivery, dispatched, at),
        fail,
      );
    answer(request, session, outcome, delivery, dispatched, at);
  }

  /** Undoes `delivery`; an undo that fails is reported by the owner (`delivery.ts`), and the error reply still goes. */
  function abort(delivery: Delivery): void {
    owner.rollback(delivery);
  }

  /**
   * Posts the success reply of `outcome`, built, encoded and posted inside `delivery`: it commits once the post
   * returned. A fault on the way aborts it before the error reply, which names the request's own session, as an
   * allocated one is gone. Once committed, the session's save is taken where one is due (`SaveSpacing`); a fault taking
   * it changes nothing of the reply.
   */
  function answer(
    request: BridgeRequest,
    session: { readonly id: string; readonly value: HostSession } | null,
    outcome: OpOutcome,
    delivery: Delivery,
    dispatched: number,
    at: number,
  ): void {
    let named: string | null = null;
    let current: HostSession | undefined;
    let evidence: { readonly evidence?: BridgeEvidence } = {};
    try {
      named = outcome.session ?? session?.id ?? null;
      current = named === null ? undefined : held.get(named);
      evidence = evidenceOf(request, at, outcome.boundary);
      port.post(
        encodeMessage({
          v: BRIDGE_VERSION,
          kind: "reply",
          id: request.id,
          session: named,
          ...evidence,
          ok: true,
          revision: current?.revision ?? null,
          eventsThrough: outcome.eventsThrough ?? null,
          result: outcome.result,
          view: outcome.view ?? null,
          ...(outcome.progress === undefined ? {} : { progress: outcome.progress }),
        }),
      );
    } catch (error) {
      abort(delivery);
      // A result that cannot cross (a DataCloneError) still answers the request.
      return void port.post(
        encodeMessage({
          v: BRIDGE_VERSION,
          kind: "reply",
          id: request.id,
          session: request.session,
          ...evidence,
          ok: false,
          error: errorReply(error, false),
        }),
      );
    }
    // Closed while the op ran, the connection's cleanup already undid the delivery; there is nothing left to commit.
    if (owner.closed) return;
    owner.commit(delivery);
    // Only where the page keeps it; and a session halted on receipt meanwhile has its stop in effect beyond this reply.
    if (
      saves === null ||
      request.saves !== true ||
      named === null ||
      current === undefined ||
      halted.has(named)
    )
      return;
    try {
      const capture = saves.settled(named, current, dispatched, outcome.session !== undefined);
      if (capture !== null) postSave(request.id, named, capture, saves.work(named));
    } catch (error) {
      console.error("[engine] a save for Debug's recording could not be taken", error);
    }
  }

  /**
   * Sends session `session`'s save, right after the reply to request `id` that it follows (`BridgeSave`), with the
   * digest of its bytes and bindings (`saveDigest`).
   */
  function postSave(
    id: number,
    session: string,
    capture: SaveCapture,
    { work, closing }: { readonly work: number; readonly closing: number },
  ): void {
    const { revision, delivered, context, json: save } = capture;
    port.post(
      encodeMessage({
        v: BRIDGE_VERSION,
        kind: "save",
        id,
        session,
        revision,
        delivered,
        digest: saveDigest({ id, session, revision, delivered, context, save }),
        work,
        closing,
        save,
        context,
      }),
    );
  }

  /** Handles `first`, then each waiting message, until an op is awaited. */
  function drain(first: Waiting): void {
    for (let next: Waiting = first, more = true; more;) {
      let pending: void | Promise<void> = undefined;
      const request = "data" in next ? readRequest(next.data) : null;
      try {
        pending = "data" in next ? handle(next) : next.acknowledge();
      } catch {
        // `handle` answers every readable request itself, also when its op throws; a fault posting even the error
        // reply must not stop the requests after it.
      }
      if (pending !== undefined) {
        busySession = request === null || typeof request === "string" ? null : request.session;
        busy = pending
          .catch(() => {})
          .then(() => {
            busy = null;
            busySession = null;
            const after = waiting.shift();
            if (after !== undefined) drain(after);
          });
        return;
      }
      const after = waiting.shift();
      more = after !== undefined;
      if (after !== undefined) next = after;
    }
  }

  /**
   * What the stop of session `id` froze, read once its last op ran (the Playroom's: the stopped publication's call view).
   * A fault reading it still acknowledges the stop, without it.
   */
  function stopPayload(id: string, args: unknown): StopPayload {
    try {
      return held.get(id)?.atStop?.(args) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Halts the session on receipt: every request of it not yet dispatched is refused from now on. Behind an awaited op
   * of the session the acknowledgement waits in its place among the requests and reads what the stop froze when posted:
   * the client sends a session's requests one at a time, `halt` apart (`exclusive`, `client.ts`), so no `release` of it
   * waits ahead (#4240).
   */
  function halt(request: BridgeRequest, at: number): void {
    const acknowledge = () => {
      const result = stopPayload(request.session!, request.args);
      try {
        reply(request, { ok: true, revision: null, eventsThrough: null, result, view: null }, at);
      } catch {
        // As in `drain`: a fault posting the reply stops nothing.
      }
    };
    try {
      const value = request.session === null ? undefined : held.get(request.session);
      if (request.args !== null && !(value?.checkStop?.(request.args) ?? false))
        return refuse(request, refusal("arguments", "Malformed arguments for 'halt'."), at);
      if (value === undefined)
        return refuse(
          request,
          refusal("session", "The request names no session the Worker holds."),
          at,
        );
      if (request.args !== null && !(value.stopRequested?.(request.args) ?? true))
        return refuse(
          request,
          refusal("session", "The halt names a diagnostic run that ended."),
          at,
        );
      halted.add(request.session!);
    } catch {
      return;
    }
    if (busy !== null && busySession === request.session) waiting.push({ acknowledge });
    else acknowledge();
  }

  // Request IDs are admitted in receipt order, so a request waiting behind an awaited op keeps its place, and `halt`,
  // handled at once, follows the same order.
  port.listen((raw) => {
    const data = decodeMessage(raw);
    const request = readRequest(data);
    let previous: number | null = null;
    if (typeof request !== "string") {
      if (request.id <= lastId) previous = lastId;
      else lastId = request.id;
      if (request.op === HALT) {
        serial += 1;
        if (previous === null) return halt(request, serial);
        return refuse(
          request,
          refusal("order", `Request ${request.id} does not follow request ${previous}.`),
          serial,
        );
      }
    }
    const received = { data, previous };
    if (busy !== null) waiting.push(received);
    else drain(received);
  });
  port.post(encodeMessage({ v: BRIDGE_VERSION, kind: "ready", build }));
  return sessions;
}
