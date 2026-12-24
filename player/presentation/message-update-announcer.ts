/** Announcements of live messages: docs/ui/playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md#message-presentation-and-provenance. */
export interface MessageUpdateAnnouncerOptions {
  readonly now: () => number;
  /** Runs `callback` after `delayMs`; the returned function cancels it. */
  readonly schedule: (callback: () => void, delayMs: number) => () => void;
  readonly announce: (text: string) => void;
  /** Whether message `id` now shows under the same name as the earlier message `heard`, with no other between them. */
  readonly sameGroup: (heard: number, id: number) => boolean;
  readonly globalIntervalMs?: number;
  readonly messageIntervalMs?: number;
}

interface NewMessage {
  readonly kind: "new";
  readonly speaker: string;
  text: string;
}

interface PendingChange {
  readonly kind: "change";
  speaker: string;
  /** The new visible text, or `null` once the message left the conversation. */
  text: string | null;
  /** The visible text the player last saw or heard before this change. */
  readonly before: string;
}

/** A closing mark, with the quotes and brackets that may follow it. */
const CLOSED = /[\p{Terminal_Punctuation}\p{Dash_Punctuation}…][\p{Pe}\p{Pf}"']*$/u;

/** `texts` as one, each line of each closed where another follows, since a voice runs on where no mark stands. */
function joined(texts: readonly string[]): string {
  const lines = texts
    .join("\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines
    .map((line, index) => (index === lines.length - 1 || CLOSED.test(line) ? line : `${line}.`))
    .join(" ");
}

export class MessageUpdateAnnouncer {
  readonly #options: MessageUpdateAnnouncerOptions;
  readonly #globalIntervalMs: number;
  readonly #messageIntervalMs: number;
  // In the order they first came; a later change of a queued message keeps its place.
  readonly #pending = new Map<number, NewMessage | PendingChange>();
  readonly #spokenAt = new Map<number, number>();
  #lastSpokenAt = Number.NEGATIVE_INFINITY;
  /** The new message the player heard last, or `null` once anything else was heard. */
  #lastHeard: number | null = null;
  #quietUntil = Number.NEGATIVE_INFINITY;
  #held = false;
  #scheduled: { readonly at: number; readonly cancel: () => void } | null = null;

  constructor(options: MessageUpdateAnnouncerOptions) {
    this.#options = options;
    this.#globalIntervalMs = options.globalIntervalMs ?? 1_000;
    this.#messageIntervalMs = options.messageIntervalMs ?? 5_000;
  }

  /** Message `id` of `speaker` came. */
  add(id: number, speaker: string, text: string): void {
    this.#pending.set(id, { kind: "new", speaker, text });
    this.#wakeAt(this.#eligibleAt(id));
  }

  /**
   * Message `id` of `speaker` changed from the visible text `before` to `text`, or, with `null`, left the
   * conversation (#836). One whose turn has not come yet is spoken as it is then, or not at all.
   */
  update(id: number, speaker: string, before: string, text: string | null): void {
    const pending = this.#pending.get(id);
    if (pending === undefined) {
      this.#pending.set(id, { kind: "change", speaker, text, before });
      this.#wakeAt(this.#eligibleAt(id));
    } else if (pending.kind === "change") {
      pending.speaker = speaker;
      pending.text = text;
    } else if (text === null) this.#pending.delete(id);
    else pending.text = text;
  }

  /** Announces nothing before `at`, which a later call moves either way. */
  quietUntil(at: number): void {
    const sooner = at < this.#quietUntil;
    this.#quietUntil = at;
    if (sooner) this.#plan();
  }

  /** Announces nothing while `held`; what is queued stays, and what comes, changes or goes meanwhile still counts. */
  hold(held: boolean): void {
    this.#held = held;
    if (held) this.#cancel();
    else this.#plan();
  }

  #cancel(): void {
    this.#scheduled?.cancel();
    this.#scheduled = null;
  }

  /** Forgets every message and cancels the next announcement, as for a new session or a restored state. */
  reset(): void {
    this.#cancel();
    this.#pending.clear();
    this.#spokenAt.clear();
    this.#lastSpokenAt = Number.NEGATIVE_INFINITY;
    this.#lastHeard = null;
  }

  #eligibleAt(id: number): number {
    return Math.max(
      this.#quietUntil,
      this.#lastSpokenAt + this.#globalIntervalMs,
      (this.#spokenAt.get(id) ?? Number.NEGATIVE_INFINITY) + this.#messageIntervalMs,
    );
  }

  // Schedules the next announcement for the first moment any queued message may be spoken.
  #plan(): void {
    if (this.#pending.size === 0) return;
    let at = Number.POSITIVE_INFINITY;
    for (const id of this.#pending.keys()) at = Math.min(at, this.#eligibleAt(id));
    this.#wakeAt(at);
  }

  // Schedules the next announcement for `due`, or leaves it where one is scheduled no later: while a message is queued,
  // one always is unless `hold` stops it, and finds the next moment itself where nothing may be spoken yet.
  #wakeAt(due: number): void {
    if (this.#held) return;
    const at = Math.max(due, this.#options.now());
    if (this.#scheduled !== null && this.#scheduled.at <= at) return;
    this.#scheduled?.cancel();
    this.#scheduled = {
      at,
      cancel: this.#options.schedule(() => {
        this.#scheduled = null;
        this.#flush();
      }, at - this.#options.now()),
    };
  }

  // Speaks the first queued message that may be spoken now, a new one with every other new one, dropping changes that
  // changed nothing visible.
  #flush(): void {
    const now = this.#options.now();
    for (const [id, message] of this.#pending) {
      if (message.kind === "change" && message.text === message.before) {
        this.#pending.delete(id);
        continue;
      }
      if (now < this.#eligibleAt(id)) continue;
      const text = message.kind === "new" ? this.#takeNew(now) : this.#takeChange(id, message, now);
      if (text === "") continue;
      this.#lastSpokenAt = now;
      this.#options.announce(text);
      break;
    }
    this.#plan();
  }

  #takeChange(id: number, change: PendingChange, now: number): string {
    this.#pending.delete(id);
    this.#spokenAt.set(id, now);
    this.#lastHeard = null;
    const text = change.text === null ? "message removed" : joined([change.text]);
    return `${change.speaker}: ${text === "" ? "message cleared" : text}`;
  }

  /** The text of every queued new message, named where a group begins or goes on after something else was heard. */
  #takeNew(now: number): string {
    const texts: string[] = [];
    for (const [id, message] of this.#pending) {
      if (message.kind !== "new") continue;
      this.#pending.delete(id);
      if (message.text.trim() === "") continue;
      this.#spokenAt.set(id, now);
      const named = this.#lastHeard === null || !this.#options.sameGroup(this.#lastHeard, id);
      texts.push(named ? `${message.speaker}: ${message.text}` : message.text);
      this.#lastHeard = id;
    }
    return joined(texts);
  }
}
