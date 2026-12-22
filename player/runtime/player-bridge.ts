import {
  BridgeLostError,
  BridgeRequestError,
  sendDebugView,
  type BridgeClient,
  type BridgeResult,
  type ReplyHook,
  type SectionSend,
  type WireReceipt,
} from "../engine-bridge/client.js";
import type { DebugView, DebugViewRequest } from "../debug/debug-view.js";
import type { OpArgs, OpResult, SessionOp } from "../engine-bridge/op-catalogue.js";
import type { AnswerOp } from "./answers.js";
import type { PlayerEvent } from "./runtime-adapter.js";
import type { ClockTicket } from "./clock-ticket.js";
import type { StartOptions, StartRandom } from "../engine-bridge/ops/session.js";
import type {
  Introduction,
  Publication,
  ReadOp,
  ReadCall,
  ReadOps,
  ExportCaptureReply,
  ExportIdentity,
  PreparedExport,
} from "../engine-bridge/session-protocol.js";
import type { RunBegin, StopArguments } from "../engine-bridge/recording/export-observation.js";
import type { PlayerSession } from "./runtime-view.js";
import type { HistoryMarks } from "../debug/debug-history-marks.js";
import { SessionStore } from "../persistence/session-store.js";

/** How a request's publication reaches the UI: in place of the store's listener, in the same tick (see `apply`). */
type PublishHook = (next: PlayerSession) => void;

/** What a reply to a request whose session the Playroom stopped is rejected with: nothing after the stop shows. */
function haltedError(): BridgeRequestError {
  return new BridgeRequestError({
    kind: "bridge",
    class: "BridgeRefusal",
    code: "halted",
    message: "The Playroom stopped this session.",
    ended: false,
  });
}

/**
 * The code of a refusal by the host, which changed nothing (`basis`, `session`, `halted`, ...), or `null` for any other
 * error, such as what an op threw.
 */
export function refusalCode(error: unknown): string | null {
  return error instanceof BridgeRequestError && error.kind === "bridge" ? error.code : null;
}

/**
 * Whether a request ended because its session or its Worker can take nothing more: refused as stopped (`halted`) or
 * while Debug's rewind holds it (`parked`), or lost with the Worker. Its caller then ends quietly: the stop, the rewind
 * or `bridgeLost` accounts for it, and the caller's own cleanup still runs.
 */
export function endsQuietly(error: unknown): boolean {
  const code = refusalCode(error);
  return error instanceof BridgeLostError || code === "halted" || code === "parked";
}

/**
 * What a bridge throws when it is given a session handle of another bridge: session IDs restart per connection, so the
 * handle's ID would select one of this bridge's sessions instead. A string ID is always this connection's own.
 */
export class ForeignSessionError extends Error {
  constructor() {
    super("This Playroom session belongs to another engine bridge.");
    this.name = "ForeignSessionError";
  }
}

/**
 * A kept session at a statement stop, an event hold or an author's draw whose required debug form is unavailable or
 * fails to load (#3027, #4740): its keep stays stored. The sentence is the owner's (comment 51757 on #4740); the load's
 * reason follows as Details.
 */
export class DebugFormUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(
      `Debug isn't available for this Tease right now, so this session can't continue yet. Try again later, or choose Start to start over (this replaces the kept session). Details: ${reason}`,
    );
    this.name = "DebugFormUnavailableError";
  }
}

/**
 * Who a session request comes from: the player's own act, or the Playroom's or the script's work. Only the player's
 * can be an answer that renews the session's save (#5955).
 */
export type RequestOrigin = "player" | "automatic";

/**
 * What a service's chain gets in its section of the published session (`section` of the service hosts): the section's
 * requests. The clock observes before the chain runs (its `service` row), and the chain receives that observation.
 */
export interface ServiceSection {
  /**
   * One op of the section's session from `basis` and `origin`; resolves with its result once its publication is applied
   * to the session's store. It shows only while this session owns the UI (`publishOwned`), so recheck that after the
   * await.
   */
  send<O extends SessionOp>(
    ...call: O extends unknown
      ? [op: O, args: OpArgs<O>, basis: number, origin: RequestOrigin]
      : never
  ): Promise<OpResult<O>>;
}

/** What a session op's request takes besides its op and arguments: its basis, and how its publication shows. */
export interface SessionRequestOptions {
  readonly basis?: number;
  readonly publish?: PublishHook;
}

/**
 * A section of one session: requests that other requests of the session wait behind (`BridgeClient.section`). It sends
 * no op that can be the player's answer (`AnswerOp`): only a section that counts each answer widens it
 * (`AnsweringSection`).
 */
export interface SessionSection {
  /**
   * Sends `op` from `basis`, the store's revision by default; resolves with its result once its publication applied.
   */
  send<O extends Exclude<SessionOp, AnswerOp>>(
    ...call: O extends unknown ? [op: O, args: OpArgs<O>, options?: SessionRequestOptions] : never
  ): Promise<OpResult<O>>;
  /** The session's latest publication in its store. */
  readonly session: PlayerSession;
}

/** A section that also sends the player's answers: the Playroom's input and service sections, which count them. */
export interface AnsweringSection extends Omit<SessionSection, "send"> {
  send<O extends SessionOp>(
    ...call: O extends unknown ? [op: O, args: OpArgs<O>, options?: SessionRequestOptions] : never
  ): Promise<OpResult<O>>;
}

/** Whether `view`, the store's view of a session, is the publication `identity` names, with its stop identity. */
function matches(view: PlayerSession | null, identity: ExportIdentity): boolean {
  return (
    view !== null &&
    view.revision === identity.revision &&
    view.events.length === identity.eventsThrough &&
    view.diagnostic.run === identity.run &&
    view.diagnostic.stop === identity.stop
  );
}

/** A Debug view with the lineage of the session it was read from, which issued its group keys. */
export type IssuedDebugView = DebugView & { readonly issuer: PlayerSession["lineage"] };

/**
 * `request` as `session`'s Debug view may read it: its page counts of groups but `globals` only where `issuer` is
 * `session`'s lineage, as a count kept from another session, restore or Worker names a key this session may give another
 * owner.
 */
export function admittedDebugView(
  session: PlayerSession,
  request: DebugViewRequest,
  issuer: PlayerSession["lineage"] | null,
): DebugViewRequest {
  const { variables } = request;
  return variables === null || issuer === session.lineage
    ? request
    : {
        ...request,
        variables: {
          ...variables,
          pages: Object.hasOwn(variables.pages, "globals")
            ? { globals: variables.pages["globals"]! }
            : {},
        },
      };
}

/**
 * The Playroom's side of the engine bridge: the sessions it holds, each with its store, and the requests that operate
 * them. Every reply's publication goes to its session's store as it arrives (`ReplyHook`), so the store applies
 * publications in the host's order also when a transport delivers some early (the tests' in-process backend).
 */
export class PlayerBridge {
  readonly #client: BridgeClient;
  /**
   * The sessions' stores, held weakly: every publication of a session refers to its store (`lineage`), so a store goes
   * once the Playroom keeps no publication of its session, and the host then releases the session.
   */
  readonly #stores = new Map<string, WeakRef<SessionStore>>();
  #tracingIntents = 0;

  /**
   * The next serial of a tracing change on this connection (`TracingIntent`), which the tracing requests carry. The
   * connection owns the count, so it rises across the Playrooms that use the connection, one after another.
   */
  nextTracingIntent(): number {
    this.#tracingIntents += 1;
    return this.#tracingIntents;
  }
  #randomIntents = 0;
  /**
   * The next serial of a random control change on this connection (`RandomIntent`), counted as tracing changes are
   * (`nextTracingIntent`).
   */
  nextRandomIntent(): number {
    this.#randomIntents += 1;
    return this.#randomIntents;
  }
  #historyIntents = 0;
  /** The next serial of a rewind history on this connection (`historyRenew`), counted as tracing changes are. */
  nextHistoryIntent(): number {
    this.#historyIntents += 1;
    return this.#historyIntents;
  }
  #player: symbol | null = null;
  #owners = 0;
  #owner = 0;

  /**
   * Takes the bridge for the live Playroom that `player` names (`PlayerSessionOptions.bridge`): one live Playroom per
   * bridge. Returns the Playroom's generation on this bridge, which its random control carries as its owner
   * (`RandomIntent.owner`). Throws while another Playroom holds it.
   */
  claim(player: symbol): number {
    if (this.#player === player) return this.#owner;
    if (this.#player !== null)
      throw new Error(
        "One live Playroom per engine bridge: this bridge already serves a Playroom. Reuse it after the previous Playroom scope is disposed.",
      );
    this.#player = player;
    this.#owners += 1;
    this.#owner = this.#owners;
    return this.#owner;
  }
  /** Gives the bridge up for the next Playroom, when `player` holds it. */
  unclaim(player: symbol): void {
    if (this.#player === player) this.#player = null;
  }
  readonly #collected = new FinalizationRegistry<string>((id) => {
    if (this.#stores.get(id)?.deref() !== undefined) return;
    this.#stores.delete(id);
    void this.#client.request("release", null, { session: id }).catch(() => {});
  });

  constructor(client: BridgeClient) {
    this.#client = client;
  }

  get client(): BridgeClient {
    return this.#client;
  }

  /** Keeps the session `introduction` brings under `id`, which the host gave it, and returns its first publication. */
  open(id: string, introduction: Introduction, receipt: WireReceipt | null = null): PlayerSession {
    const store = new SessionStore(id, this, introduction, receipt);
    this.#stores.set(id, new WeakRef(store));
    this.#collected.register(store, id, store);
    return store.session;
  }

  /**
   * `session`, when it is this bridge's; throws `ForeignSessionError` for another bridge's. Every method that takes a
   * `PlayerSession` checks it here first.
   */
  #own(session: PlayerSession): PlayerSession {
    if (session.connection !== this) throw new ForeignSessionError();
    return session;
  }

  /** The store of `session`, or `null` once it was released. A string is an ID on this connection. */
  store(session: PlayerSession | string): SessionStore | null {
    const id = typeof session === "string" ? session : this.#own(session).id;
    return this.#stores.get(id)?.deref() ?? null;
  }

  /** The store's latest publication of `session`, or `null` once it was released. */
  latest(session: PlayerSession): PlayerSession | null {
    return this.store(this.#own(session))?.session ?? null;
  }

  /**
   * Starts a session of the held plan `plan` in run `run`, with `debug` a Debug Start (#3027); resolves with its first
   * publication.
   */
  async start(
    plan: string,
    options: StartOptions,
    recording: boolean,
    random?: StartRandom,
    run?: RunBegin,
    debug?: { readonly step: true },
  ): Promise<PlayerSession> {
    const reply = await this.#client.request("start", {
      plan,
      options,
      recording,
      ...(random === undefined ? {} : { random }),
      ...(run === undefined ? {} : { run }),
      ...(debug === undefined ? {} : { debug }),
    });
    // EVIDENCE: validation: `start` replies from the same build with the new session and its introduction.
    return this.open(reply.session!, reply.view as Introduction, reply.receipt);
  }

  /**
   * Reads `session` in the host with the op `op` on the Worker itself, which names the session in its arguments, after
   * the session's earlier requests (`ops/persistence.ts`). It changes no publication, so its reply applies nothing. Not
   * `debugView`, which `debugView` reads.
   */
  async read<O extends Exclude<ReadOp, "debugView">>(
    session: PlayerSession,
    ...call: ReadCall<O>
  ): Promise<ReadOps[O]["result"]> {
    this.#own(session);
    return (await this.readRecorded(session, ...call)).result;
  }

  /**
   * Reads as `read` does, with the receipt of its reply in Debug's recording where it was recorded: a keep's cut there
   * (`PageRecorder.link`).
   */
  readRecorded<O extends Exclude<ReadOp, "debugView">>(
    session: PlayerSession,
    ...call: ReadCall<O>
  ): Promise<{ readonly result: ReadOps[O]["result"]; readonly receipt: WireReceipt | null }>;
  async readRecorded<O extends Exclude<ReadOp, "debugView">>(
    session: PlayerSession,
    op: O,
    ...[args]: [] | [ReadOps[O]["args"]]
  ): Promise<{ readonly result: ReadOps[O]["result"]; readonly receipt: WireReceipt | null }> {
    this.#own(session);
    const reply = await this.#client.request<ReadOp>(
      // EVIDENCE: invariant: an op of `ReadOps`, sent with its own arguments below.
      op as never,
      // EVIDENCE: invariant: `O`'s arguments, `args` with `session` inserted, which TypeScript does not pair with `O`.
      { ...args, session: session.id } as never,
      { after: session.id },
    );
    // EVIDENCE: validation: the result comes from the same build, whose `ReadOps` names this op's result.
    const result = reply.result as ReadOps[O]["result"];
    return { result, receipt: reply.receipt ?? null };
  }

  /**
   * Reads `session`'s Debug view as `read` reads, its reply naming `session.lineage` as the issuer of its group keys.
   * The request's page counts go to the host as `admittedDebugView` admits them.
   */
  async debugView(
    session: PlayerSession,
    request: DebugViewRequest,
    issuer: PlayerSession["lineage"] | null,
  ): Promise<IssuedDebugView> {
    this.#own(session);
    const reply = await sendDebugView(
      this.#client,
      { request: admittedDebugView(session, request, issuer), session: session.id },
      { after: session.id },
    );
    return { ...reply.result, issuer: session.lineage };
  }

  /**
   * Restores a kept session in the host against its held plan `plan`; resolves with its first publication, or why it
   * does not go on: another plan, or an ended session. The engine's refusal of the state rejects, with its details; a
   * statement stop or an event hold whose plan has no debug form now rejects as `DebugFormUnavailableError`, with why
   * (#3027).
   */
  async restoreKept(
    plan: string,
    planJson: string,
    snapshotJson: string,
    events: readonly PlayerEvent[],
    /** The marks the session was kept with; the host validates them, as the rest of the kept state. */
    marks: HistoryMarks,
  ): Promise<PlayerSession | "otherPlan" | "ended"> {
    const reply = await this.#client.request("restoreKept", {
      plan,
      planJson,
      snapshotJson,
      events,
      marks,
    });
    const outcome = reply.result;
    if (outcome.kind === "unavailable") throw new DebugFormUnavailableError(outcome.reason);
    if (outcome.kind !== "restored") return outcome.kind;
    // EVIDENCE: validation: a restored session's reply carries its id and introduction.
    return this.open(reply.session!, reply.view as Introduction, reply.receipt);
  }

  #runs = 0;
  /** The next number of a diagnostic run on this connection (`RunBegin`), counted as rewind histories are. */
  nextRun(): number {
    this.#runs += 1;
    return this.#runs;
  }

  /** Ends diagnostic run `run` (`retireRun`), as the Playroom that began it is disposed of. */
  async retireRun(run: number): Promise<void> {
    await this.#client.request("retireRun", { run });
  }

  /** Commits a Playroom error of a run that has no session to stop (`commitIncident`). */
  async commitIncident(stop: StopArguments): Promise<void> {
    await this.#client.request("commitIncident", stop);
  }

  /**
   * Asks for a debug export of `session`, or of none, with the recording `recording` selects (`captureExport`), after the
   * session's earlier requests; the host refuses every request by name, which this rejects with. A `captured` reply is
   * matched in the reply's hook against the store's view of the session (revision, event boundary, diagnostic identity):
   * one that does not match is refused (`identity`) and released, and `deliver` decides the candidate with that view.
   */
  async captureExport<T>(
    session: PlayerSession | null,
    recording: "current" | "none" | { readonly ticket: string },
    deliver: (reply: ExportCaptureReply, shown: PlayerSession | null) => T,
  ): Promise<T> {
    if (session !== null) this.#own(session);
    const delivered: { outcome?: { readonly value: T } } = {};
    await this.#client.request(
      "captureExport",
      { session: session?.id ?? null, recording },
      {
        ...(session === null ? {} : { after: session.id }),
        onReply: (result) => {
          const reply = result.result;
          const view = session === null ? null : this.latest(session);
          if (session !== null && reply.kind === "captured" && !matches(view, reply.identity)) {
            void this.releaseRecording(reply.ticket).catch(() => {});
            delivered.outcome = { value: deliver({ kind: "refused", reason: "identity" }, view) };
          } else delivered.outcome = { value: deliver(reply, view) };
        },
      },
    );
    if (delivered.outcome === undefined)
      throw new Error("The export capture's reply was not delivered.");
    return delivered.outcome.value;
  }

  /** Asks what export `ticket`'s file needs of the engine (`exportPrepare`); the host refuses every request by name. */
  async exportPrepare(ticket: string, replay: boolean): Promise<PreparedExport> {
    const reply = await this.#client.request("exportPrepare", { ticket, replay });
    return reply.result;
  }

  /** Asks the host to let go of the recording it holds under `ticket` (`releaseRecording`). */
  async releaseRecording(ticket: string): Promise<void> {
    await this.#client.request("releaseRecording", { ticket });
  }

  /**
   * Sends one op of `session` from its store's revision (or `basis`); resolves with its result once applied. It sends no
   * op that can be the player's answer (`AnswerOp`), which only a section that counts it sends (`AnsweringSection`).
   */
  request<O extends Exclude<SessionOp, AnswerOp>>(
    session: PlayerSession,
    ...call: O extends unknown ? [op: O, args: OpArgs<O>, options?: SessionRequestOptions] : never
  ): Promise<OpResult<O>>;
  async request(
    session: PlayerSession,
    op: SessionOp,
    args: unknown,
    options: SessionRequestOptions = {},
  ) {
    this.#own(session);
    return this.#send(
      session.id,
      (onReply) => {
        // EVIDENCE: invariant: the erased overload's body; the overload above pairs `op` with its arguments.
        return this.#client.request<SessionOp>(op as never, args as never, {
          session: session.id,
          basis: options.basis ?? this.latest(session)?.revision ?? session.revision,
          onReply,
        });
      },
      options.publish,
    );
  }

  /**
   * Starts (`on`) or ends the call view of `session`'s publications (`viewCalls`). Its reply, the host's latest
   * publication's call view, is merged into the store's publication of the same revision as the reply arrives, before any
   * later reply applies; resolves with that merged session, or `null` when the store holds another revision by then.
   */
  async viewCalls(session: PlayerSession, on: boolean): Promise<PlayerSession | null> {
    this.#own(session);
    let merged: PlayerSession | null = null;
    await this.#send(
      session.id,
      (onReply) =>
        this.#client.request(
          "viewCalls",
          { on },
          {
            session: session.id,
            basis: this.latest(session)?.revision ?? session.revision,
            onReply: (result) => {
              onReply(result);
              merged = this.store(session.id)?.mergeCallView(result.result) ?? null;
            },
          },
        ),
      undefined,
    );
    return merged;
  }

  /**
   * Runs `body` as one exclusive section of `session`, under the scene clock's `ticket`; see `SessionSection`, and
   * `ClockTicket` for what its type decides.
   */
  section<T>(
    session: PlayerSession,
    ticket: ClockTicket,
    body: (section: SessionSection) => Promise<T>,
  ): Promise<T> {
    this.#own(session);
    return this.#client.section(session.id, ticket, (send: SectionSend) => {
      const shown = () => this.latest(session) ?? session;
      // EVIDENCE: invariant: the section's send forwards each op with the arguments `SessionSection` paired with it.
      return body({
        send: (op: SessionOp, args: unknown, options: SessionRequestOptions = {}) =>
          this.#send(
            session.id,
            (onReply) =>
              send<SessionOp>(
                // EVIDENCE: invariant: `SessionSection` pairs each op with its arguments, sent on as they are.
                op as never,
                // EVIDENCE: invariant: the arguments `SessionSection` paired with `op`.
                args as never,
                options.basis ?? this.latest(session)?.revision ?? session.revision,
                onReply,
              ),
            options.publish,
          ),
        get session() {
          return shown();
        },
      } as SessionSection);
    });
  }

  /** Posts a session op by `post`, its reply's publication applied to the store on arrival; resolves with its result. */
  async #send<R>(
    id: string,
    post: (onReply: ReplyHook) => Promise<BridgeResult<R>>,
    publish: PublishHook | undefined,
  ): Promise<R> {
    let fenced = false;
    const reply = await post((result) => {
      const store = this.store(id);
      // A reply after the stop's acknowledgement is of nothing that ran before the stop: it never shows.
      fenced = store?.halted === true;
      // EVIDENCE: validation: a session op's view is its publication, from the same build, or null.
      store?.apply(result.view as Publication | null, publish, result.receipt);
    });
    if (fenced) throw haltedError();
    return reply.result;
  }

  /**
   * Stops `session` at a Playroom error, `stop` naming the error with its run and stop (`null` for a session that is only
   * superseded). The host refuses whatever the session has not run (`halt`); the store still applies the replies to ops
   * the host ran, which arrive before the host's acknowledgement, and freezes there, so what shows is what the host ran.
   * Resolves once frozen, a round trip later.
   */
  halt(session: PlayerSession, stop: StopArguments | null = null): Promise<void> {
    const store = this.store(this.#own(session));
    if (store === null || store.halted) return Promise.resolve();
    store.stopping();
    const acknowledged = this.#client
      .signal("halt", stop, session.id, (result) => store.freeze(result.result))
      .then(
        () => {},
        () => store.freeze(),
      );
    return acknowledged;
  }

  /** Whether `session`'s store froze at a stop. */
  frozen(session: PlayerSession): boolean {
    return this.store(this.#own(session))?.halted ?? true;
  }

  /** Forgets `session`'s local store now, and queues the host's release after the session's earlier work. */
  release(session: PlayerSession): void {
    const store = this.store(this.#own(session));
    if (store === null) return;
    this.#collected.unregister(store);
    this.#stores.delete(session.id);
    void this.#client.request("release", null, { session: session.id }).catch(() => {});
  }
}

/** The bridge a main-side session belongs to. */
export function bridgeOf(session: PlayerSession): PlayerBridge {
  return session.connection;
}
