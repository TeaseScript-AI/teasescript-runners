import type { DebugView, DebugViewRequest } from "../debug-view.js";
import type { ClientPort } from "../../engine-bridge/client.js";
import type { Activation } from "../../persistence/debug-recording/recording-reader.js";
import {
  readFromRecovery,
  type FromRecovery,
  type RecoveredAt,
  type SoughtPoint,
  type ToRecovery,
} from "./recovery-protocol.js";

/** A channel to a recovery Worker: its messages, its failure, and its end. */
export interface RecoveryPort {
  post(message: ToRecovery): void;
  listen(listener: (data: unknown) => void): void;
  /** A Worker that fails to load or run, or sends what the page cannot receive. */
  onFailure(listener: () => void): void;
  /**
   * Settles once the Worker is gone, by whatever end, a silent one included: the lock it holds for its life is free.
   * Asked only once the Worker said it holds that lock (`alive`).
   */
  gone(): Promise<void>;
  terminate(): void;
}

/** The parts of a browser's dedicated Worker the client uses. */
interface BrowserWorker {
  postMessage(message: unknown): void;
  addEventListener(
    type: "message" | "error" | "messageerror",
    listener: (event: { readonly data?: unknown }) => void,
  ): void;
  terminate(): void;
}

// The browser's `Worker`, typed by the parts this client uses; the call below is the literal form Vite bundles as a
// module Worker.
declare const Worker: new (
  url: URL,
  options: { readonly type: "module"; readonly name: string },
) => BrowserWorker;

/**
 * The browser's recovery Worker (`recovery.worker.ts`), or `null` where none can start. Its name is a Web Lock it holds
 * for its life, which the browser frees however the Worker ends; the page's request for it is granted only then.
 */
export function openRecoveryWorker(): RecoveryWorker | null {
  const { navigator, crypto } = globalThis;
  if (navigator?.locks === undefined || crypto?.randomUUID === undefined) return null;
  const { locks } = navigator;
  const life = `playroom-recovery-worker:${crypto.randomUUID()}`;
  let worker: BrowserWorker;
  try {
    worker = new Worker(new URL("./recovery.worker.ts", import.meta.url), {
      type: "module",
      name: life,
    });
  } catch {
    return null;
  }
  return new RecoveryWorker({
    post: (message) => worker.postMessage(message),
    listen: (listener) => worker.addEventListener("message", (event) => listener(event.data)),
    onFailure: (listener) => {
      worker.addEventListener("error", listener);
      worker.addEventListener("messageerror", listener);
    },
    gone: () => locks.request(life, () => undefined),
    terminate: () => worker.terminate(),
  });
}

/** A seek's answer (`RecoveryWorker.seek`): the point found, with the channel that serves it, or why there is none. */
export type SeekAnswer =
  | (SoughtPoint & { readonly kind: "found"; readonly port: ClientPort })
  | { readonly kind: "gone" | "failed"; readonly reason?: string };

/**
 * The page's side of one recovery Worker (#3040 design round 11): it lends one cut, learns when its read closed
 * (`returned`) and the point recovered, and reads Debug's view of it; or, for Debug's rewind, seeks points in it, each
 * served on a channel of its own. A Worker that fails, is terminated, or is gone has returned its lease and finds and
 * views nothing; its channels fail. Not observed: a silent end before `alive` is posted (#5895 comment 82994).
 */
export class RecoveryWorker {
  readonly #port: RecoveryPort;
  readonly #views = new Map<number, (view: DebugView | null) => void>();
  #lastView = 0;
  readonly #seeks = new Map<number, (answer: SeekAnswer) => void>();
  #lastSeek = 0;
  // Each channel's listener, or the messages that came before one listened; and each channel's failure listeners.
  readonly #channels = new Map<number, ((data: unknown) => void) | unknown[]>();
  readonly #failures = new Map<number, (() => void)[]>();
  #ended = false;
  // What the page sent before the Worker listened, sent once it does.
  #early: ToRecovery[] | null = [];
  #returned!: (read: boolean) => void;
  #recovered!: (point: RecoveredAt | null) => void;
  /** Settles once the Worker's read of the lent cut closed: whether it read the cut whole. */
  readonly returned = new Promise<boolean>((resolve) => (this.#returned = resolve));
  /** The point recovered, or `null`. */
  readonly recovered = new Promise<RecoveredAt | null>((resolve) => (this.#recovered = resolve));

  constructor(port: RecoveryPort) {
    this.#port = port;
    port.listen((data) => this.#receive(readFromRecovery(data)));
    port.onFailure(() => this.terminate());
  }

  /** Lends the Worker recording `name` through row `through`, to recover activation `activation` from, or to `seek` in. */
  lease(name: string, through: number, activation: Activation, seek = false): void {
    this.#post({ kind: "lease", name, through, activation, ...(seek ? { seek: true } : {}) });
  }

  /**
   * Asks the Worker to end its read of the cut now; `returned` settles once it closed. Before the Worker listens, no lease
   * reached it and nothing is read: it ends at once.
   */
  return(): void {
    if (this.#early !== null) this.terminate();
    else this.#post({ kind: "return" });
  }

  /** Debug's view of the recovered point, untraced; `null` without one, or once ended. */
  view(request: DebugViewRequest): Promise<DebugView | null> {
    if (this.#ended) return Promise.resolve(null);
    const id = (this.#lastView += 1);
    return new Promise((resolve) => {
      this.#views.set(id, resolve);
      this.#post({ kind: "view", id, request });
    });
  }

  /** Seeks the witness on row `witness` of a lease to seek in; `failed` once ended. */
  seek(witness: number): Promise<SeekAnswer> {
    if (this.#ended) return Promise.resolve({ kind: "failed" });
    const id = (this.#lastSeek += 1);
    this.#channels.set(id, []);
    return new Promise((resolve) => {
      this.#seeks.set(id, resolve);
      this.#post({ kind: "seek", id, witness });
    });
  }

  /** Ends the Worker and everything it holds. */
  terminate(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#port.terminate();
    this.#returned(false);
    this.#recovered(null);
    for (const resolve of this.#views.values()) resolve(null);
    this.#views.clear();
    for (const resolve of this.#seeks.values()) resolve({ kind: "failed" });
    this.#seeks.clear();
    for (const listeners of this.#failures.values()) for (const listener of listeners) listener();
    this.#failures.clear();
    this.#channels.clear();
  }

  /** The page's end of channel `channel`, which serves the point its seek found. */
  #channel(channel: number): ClientPort {
    return {
      post: (data) => this.#post({ kind: "bridge", channel, data }),
      listen: (listener) => {
        const early = this.#channels.get(channel);
        if (!Array.isArray(early)) return;
        this.#channels.set(channel, listener);
        for (const data of early) listener(data);
      },
      onFailure: (listener) => {
        if (this.#ended) return listener(new Error("The rewind's Worker ended."));
        const listeners = this.#failures.get(channel) ?? [];
        listeners.push(() => listener(new Error("The rewind's Worker ended.")));
        this.#failures.set(channel, listeners);
      },
      terminate: () => {
        this.#channels.delete(channel);
        this.#failures.delete(channel);
        this.#post({ kind: "close", channel });
      },
    };
  }

  #post(message: ToRecovery): void {
    if (this.#ended) return;
    if (this.#early === null) this.#port.post(message);
    else this.#early.push(message);
  }

  #receive(message: FromRecovery | null): void {
    if (message === null || this.#ended) return;
    if (message.kind === "alive") void this.#port.gone().then(() => this.terminate());
    else if (message.kind === "ready") {
      const early = this.#early ?? [];
      this.#early = null;
      for (const each of early) this.#port.post(each);
    } else if (message.kind === "returned") {
      this.#returned(message.read);
      // A cut not read recovers nothing.
      if (!message.read) this.#recovered(null);
    } else if (message.kind === "recovered") this.#recovered(message.point);
    else if (message.kind === "sought") {
      const resolve = this.#seeks.get(message.id);
      this.#seeks.delete(message.id);
      if (typeof message.found !== "string")
        return resolve?.({ kind: "found", ...message.found, port: this.#channel(message.id) });
      this.#channels.delete(message.id);
      resolve?.(
        message.reason === undefined
          ? { kind: message.found }
          : { kind: message.found, reason: message.reason },
      );
    } else if (message.kind === "bridge") {
      const channel = this.#channels.get(message.channel);
      if (Array.isArray(channel)) channel.push(message.data);
      else channel?.(message.data);
    } else {
      this.#views.get(message.id)?.(message.view);
      this.#views.delete(message.id);
    }
  }
}
