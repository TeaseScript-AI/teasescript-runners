import {
  decodeGrant,
  decodeMagnified,
  decodeReply,
  decodeWelcome,
  type Entry,
  FRAME_DEBUG,
  FRAME_EXIT,
  FRAME_LEFT,
  FRAME_GRANTED,
  FRAME_PREPARED,
  FRAME_READY,
  isParentBegin,
  isParentLeave,
  type Mutation,
  type Operation,
  isParentClosed,
  type RoomPrepared,
  requestIdOf,
  type Payload,
  type Receipt,
  type Refusal,
  type Reply,
  type Result,
} from "./contract.js";
import { randomUuid } from "../../media/captured-media.js";

/** The parent refused an operation: nothing of it was written. */
class ParentRefused extends Error {
  override readonly name = "ParentRefused";
  constructor(readonly refusal: Refusal) {
    super(`The parent refused the operation: ${refusal}.`);
  }
}

/** The parent's refusal `error` carries, or `null` for another error. */
export const refusalOf = (error: unknown): Refusal | null =>
  error instanceof ParentRefused ? error.refusal : null;

/** A read the parent did not answer: its port closed, or the deadline passed. */
class ParentOutcomeUnknown extends Error {
  override readonly name = "ParentOutcomeUnknown";
}

/**
 * The frame's port to its parent: the build it bound, a read, and a mutation with its operation id, a new one unless the
 * caller prepared its own under it (a Clear's recordings, `owed-deletion.ts`).
 */
export interface ParentPort {
  /** The kept identity of the build the parent bound (`keptIdentityOf`): the frame plays only that build. */
  readonly build: string;
  /** What the player chose in the hallway, which the room begins with. */
  readonly entry: Entry;
  /** Whether the parent's launch offers Debug: only then does the room offer it (DEBUGGER.md "Debug room"). */
  readonly debug: boolean;
  read<O extends Exclude<Operation, Mutation | "operation.status">>(
    op: O,
    payload: Payload<O>,
  ): Promise<Result<O>>;
  mutate<O extends Mutation>(
    op: O,
    payload: Omit<Payload<O>, "operationId">,
    operationId?: string,
  ): Promise<Receipt>;
  /** Asks the parent to take the player back to the hallway (`FRAME_EXIT`): it removes the room. */
  exit(): void;
  /** Asks the parent to go on in the Debug room with a copy of the session (`FRAME_DEBUG`): the parent's leave follows. */
  toDebugRoom(): void;
  /** Tells the parent how the room prepared the player's choice (`FRAME_PREPARED`). */
  prepared(outcome: RoomPrepared): void;
  /** Sets what the parent's acceptance of `ready` does (`PARENT_BEGIN`); one that came before is given now. */
  onBegin(handler: () => void): void;
  /** Sets what the player's leave does (`PARENT_LEAVE`): the parent removes the room once it settles (`FRAME_LEFT`). */
  onLeave(handler: () => Promise<void>): void;
  /**
   * Sets what the parent's word on a pinch of its page does (`PARENT_MAGNIFIED`); one that came before is given now, and
   * until the first the page counts as not magnified.
   */
  onMagnified(handler: (magnified: boolean) => void): void;
  /**
   * Sets what a grant of input does (`PARENT_GRANT`), with its `after` and `focus`. A grant that came before is given
   * now; one that comes after the port closed is not given.
   */
  onGrant(handler: (after: number, focus: boolean) => void): void;
  /** Acknowledges the grant last given (`FRAME_GRANTED`, naming its `handoff`): whether a control took focus. */
  granted(focused: boolean): void;
  /** The id the next request takes: a grant whose `after` is lower was sent before the parent received it. */
  nextRequestId(): number;
}

/**
 * How long a read's answer may take, and a mutation's status read before it is asked again. Every mutation's status is
 * asked as it is posted (docs/DATA-AND-API.md "The parent's port").
 */
const ANSWER_MS = 30_000;

/** How long the frame waits for its parent's welcome before it gives up; the parent waits no longer for its ready. */
export const CONNECT_MS = 10_000;

/**
 * Sends the ready message to the parent at `parentOrigin`, and resolves with the port of its welcome from the parent's
 * own window and exact origin, which must be bound to `scope`. Rejects after `timeoutMs` without one, or when the
 * parent bound another scope: a hosted frame never falls back to storage of its own.
 */
export function connectParentPort(
  parentOrigin: string,
  scope: string,
  timeoutMs = CONNECT_MS,
): Promise<ParentPort> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", listen);
      reject(new Error("The parent page did not answer."));
    }, timeoutMs);
    function listen(event: MessageEvent) {
      if (event.source !== window.parent || event.origin !== parentOrigin) return;
      const welcome = decodeWelcome(event.data);
      const port = event.ports[0];
      if (welcome === null || port === undefined || event.ports.length !== 1) return;
      clearTimeout(timer);
      window.removeEventListener("message", listen);
      if (welcome.scope !== scope) reject(new Error("The parent bound another Tease."));
      else resolve(portOf(port, welcome));
    }
    window.addEventListener("message", listen);
    window.parent.postMessage({ kind: FRAME_READY }, parentOrigin);
  });
}

function portOf(
  port: MessagePort,
  {
    build,
    entry,
    debug,
  }: { readonly build: string; readonly entry: Entry; readonly debug: boolean },
): ParentPort {
  let next = 1;
  let closed = false;
  // Each request's answer by its id; `null` when the port closed.
  const waiting = new Map<number, (reply: unknown) => void>();
  // What the parent's begin does, and whether it came before that was set.
  let begin: (() => void) | null = null;
  let begunBefore = false;
  let leave: () => Promise<void> = () => Promise.resolve();
  // The parent's last word on a pinch of its page, and what one does.
  let magnified: boolean | null = null;
  let showMagnified: ((magnified: boolean) => void) | null = null;
  // What a grant does, and a grant that came before that was set.
  let grant: ((after: number, focus: boolean) => void) | null = null;
  let grantBefore: {
    readonly after: number;
    readonly focus: boolean;
    readonly handoff: number;
  } | null = null;
  // The hand-over of the grant last given, which its acknowledgment names.
  let handoff: number | null = null;
  port.onmessage = (event) => {
    if (isParentClosed(event.data)) {
      closed = true;
      for (const settle of waiting.values()) settle(null);
      waiting.clear();
      return;
    }
    if (isParentBegin(event.data)) {
      if (begin === null) begunBefore = true;
      return begin?.();
    }
    if (isParentLeave(event.data)) {
      const left = () => send({ kind: FRAME_LEFT });
      return void leave().then(left, left);
    }
    const told = decodeMagnified(event.data);
    if (told !== null) {
      magnified = told;
      return showMagnified?.(told);
    }
    const granting = decodeGrant(event.data);
    if (granting !== null) {
      if (grant === null) grantBefore = granting;
      else handoff = granting.handoff;
      return grant?.(granting.after, granting.focus);
    }
    const requestId = requestIdOf(event.data);
    const settle = requestId === null ? undefined : waiting.get(requestId);
    if (requestId === null || settle === undefined) return;
    waiting.delete(requestId);
    settle(event.data);
  };
  /** Posts a message of the room's own once the port is open; one the browser refuses is lost, as an unanswered one. */
  const send = (message: unknown) => {
    if (closed) return;
    try {
      port.postMessage(message);
    } catch {
      // The parent's own deadlines settle it.
    }
  };
  /** Posts `op` with `answered` for its answer, and gives its request id; throws where it could not be sent. */
  const post = <O extends Operation>(
    op: O,
    payload: Payload<O>,
    answered: (received: unknown) => void,
  ) => {
    if (closed) throw new ParentRefused("aborted");
    const requestId = next++;
    waiting.set(requestId, answered);
    try {
      port.postMessage({ requestId, op, payload });
    } catch {
      waiting.delete(requestId);
      throw new ParentRefused("aborted");
    }
    return requestId;
  };
  return {
    build,
    entry,
    debug,
    read(op, payload) {
      return new Promise((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const requestId = post(op, payload, (received) => {
          clearTimeout(timer);
          const reply = received === null ? null : decodeReply(op, received);
          if (reply === null) reject(new ParentOutcomeUnknown("The parent did not answer."));
          else if (!reply.ok) reject(new ParentRefused(reply.refusal));
          else resolve(reply.result);
        });
        timer = setTimeout(() => {
          waiting.delete(requestId);
          reject(new ParentOutcomeUnknown("The parent did not answer."));
        }, ANSWER_MS);
      });
    },
    mutate(op, payload, operationId = randomUuid()) {
      const asked: number[] = [];
      return new Promise<Receipt>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const settle = (outcome: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          for (const requestId of asked) waiting.delete(requestId);
          outcome();
        };
        // A port that closed before the outcome came leaves it unknown: the caller's action stays pending, as nothing
        // can say whether it committed, until its session retires.
        const lost = () => {
          settled = true;
          clearTimeout(timer);
        };
        // Its own answer: the receipt of this operation, or a refusal. Another answer is none.
        const answered = (received: unknown) => {
          if (received === null) return lost();
          const reply = decodeReply(op, received);
          if (reply !== null && !reply.ok) settle(() => reject(new ParentRefused(reply.refusal)));
          const receipt = receiptOf(reply, op, operationId);
          if (receipt !== null) settle(() => resolve(receipt));
        };
        // Its status, which the parent answers once the operation ended: whichever terminal answer comes first settles
        // it, so one lost answer costs no wait. A status read refused or not answered is asked again after the deadline.
        const statusAnswered = (received: unknown) => {
          if (received === null) return lost();
          const reply = decodeReply("operation.status", received);
          if (reply === null || !reply.ok) return;
          if (reply.result.status === "notCommitted")
            return settle(() => reject(new ParentRefused("aborted")));
          const { receipt } = reply.result;
          if (receipt.operationId === operationId && receipt.kind === op)
            settle(() => resolve(receipt));
        };
        const askStatus = () => {
          if (settled) return;
          if (closed) return lost();
          asked.push(post("operation.status", { operationId }, statusAnswered));
          timer = setTimeout(askStatus, ANSWER_MS);
        };
        try {
          // EVIDENCE: validation: `payload` is the operation's payload without its id, which is added here.
          asked.push(post(op, { ...payload, operationId } as Payload<typeof op>, answered));
        } catch (error) {
          // Not sent: nothing of it was written.
          return reject(error);
        }
        askStatus();
      });
    },
    exit() {
      send({ kind: FRAME_EXIT });
    },
    toDebugRoom() {
      send({ kind: FRAME_DEBUG });
    },
    prepared(outcome) {
      send({ kind: FRAME_PREPARED, outcome });
    },
    onBegin(handler) {
      begin = handler;
      if (!begunBefore) return;
      begunBefore = false;
      handler();
    },
    onLeave(handler) {
      leave = handler;
    },
    onMagnified(handler) {
      showMagnified = handler;
      if (magnified !== null) handler(magnified);
    },
    onGrant(handler) {
      grant = handler;
      const before = grantBefore;
      grantBefore = null;
      if (before === null || closed) return;
      handoff = before.handoff;
      handler(before.after, before.focus);
    },
    granted(focused) {
      if (closed || handoff === null) return;
      try {
        port.postMessage({ kind: FRAME_GRANTED, handoff, focused });
      } catch {
        // The acknowledgment changes nothing the parent decides.
      }
    },
    nextRequestId: () => next,
  };
}

/** `reply`'s receipt where it is the receipt of `operationId`, a mutation of `op`. */
function receiptOf(reply: Reply | null, op: Mutation, operationId: string): Receipt | null {
  if (reply === null || !reply.ok || !("operationId" in reply.result)) return null;
  // EVIDENCE: validation: a mutation's result is its receipt (`Operations`), which `decodeReply` decoded.
  const receipt = reply.result as Receipt;
  return receipt.operationId === operationId && receipt.kind === op ? receipt : null;
}
