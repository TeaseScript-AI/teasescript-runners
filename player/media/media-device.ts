import type {
  MediaLoadReport,
  MediaPlaybackProjection,
  MediaProgressReport,
} from "../../src/index.js";

/** The browser media element surface the device uses; `HTMLAudioElement` satisfies it. */
export interface MediaDeviceElement {
  src: string;
  preload: string;
  volume: number;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  /** Whether a seek is under way. */
  readonly seeking: boolean;
  /** The source positions, in seconds, the browser can seek to now. */
  readonly seekable: {
    readonly length: number;
    start(index: number): number;
    end(index: number): number;
  };
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: "src"): void;
  addEventListener(type: MediaDeviceEvent, listener: () => void): void;
  removeEventListener(type: MediaDeviceEvent, listener: () => void): void;
}

type MediaDeviceEvent = "loadedmetadata" | "error" | "seeked" | "ended" | "waiting" | "playing";

export interface MediaDeviceHost {
  createElement(): MediaDeviceElement;
  /**
   * Receives an element the device no longer uses, with its source cleared, so the host may reuse it: a browser that
   * allowed playback on an element keeps allowing it after its source changes.
   */
  releaseElement?(element: MediaDeviceElement): void;
  /** Maps an authored, package-relative media reference to a playable URL, or `null` when it is not available. */
  resolveSource(source: string): string | null;
  /**
   * Forwards a load report to the runtime: one initial report per media instance (`phase` `"load"`), and after a
   * `loaded` one at most one later `failed` (`phase` `"playback"`), when the element fails during playback.
   */
  reportLoad(mediaId: number, report: MediaLoadReport, phase: "load" | "playback"): void;
  /** Asks for a prompt time observation, for example after a range end. */
  requestObservation(): void;
  /** Called when the player starts or stops needing Enable audio. */
  blockedChanged(blocked: boolean): void;
  /** Calls `expired` after `ms` of wall time, unless the returned function cancels it first. */
  startDeadline(ms: number, expired: () => void): () => void;
  /** Whether the script waits for this instance now, for its load or its end; not while the player holds the session. */
  awaited(mediaId: number): boolean;
  /** Whether the host has the file at `url`; `null` where the network or the host failed. */
  hasFile(url: string): Promise<boolean | null>;
  /** Calls `ask` once after each `later`, unless `stop` comes first. */
  askingAgain(ask: () => void): { later(): void; stop(): void };
}

export const VIDEO_UNSUPPORTED_MESSAGE = "Video playback is not supported by this Playroom yet.";
export const SOURCE_UNAVAILABLE_MESSAGE = "This media source is not available to the Playroom.";
const LOAD_FAILED_MESSAGE = "The Playroom could not load this media source.";
const PLAYBACK_FAILED_MESSAGE = "The Playroom could not play this media source.";
/**
 * How far a seek to a target the browser can seek to may land from it and still count as reached (#6016): a browser may
 * land on a frame of the source, as Chromium landed 4.8 ms after 1.983 s in a WAV file in its probe. 30 ms holds that
 * landing and one MP3 frame (26 ms at 44.1 kHz); a codec's longer frames (Opus's up to 60 ms) can land farther off, and
 * such a landing fails the sound.
 */
const LANDING_TOLERANCE_MS = 30;
/**
 * How long positioning may take, from the request with metadata present to an accepted landing, before the sound counts
 * as failed: a seek the browser offered but never completes would otherwise hold it, and a script waiting for it, silent.
 */
export const POSITION_DEADLINE_MS = 10_000;
/**
 * How many seconds the script waits for a sound that does not play on: as long as the Playroom waits for any answer of
 * the host (`HOST_ANSWER_WAIT_MS`, #6504).
 */
const STILL_S = 10;
/**
 * How long each further play of a sound that was given up fails at once: a beat beside a question, its file hanging,
 * would otherwise hold the script at every play, and the question would not come back.
 */
const REST_MS = 30_000;
/**
 * The least wall time before an element is measured again at a range's end it has not reached: an element that stalls
 * just short of it is measured at this cadence, not at every task.
 */
const PASS_END_RETRY_MS = 20;

/**
 * A place the device was asked to play from: source position `targetMs`, standing for segment progress `progressMs`, in
 * the segment's pass `pass` (`MediaPlaybackProjection.playheadPass`).
 */
interface Intent {
  readonly targetMs: number;
  readonly progressMs: number;
  readonly pass: number;
}

/** An intent accepted at `landedMs`, where a seek landed or the element already stood: its pass is measured from there. */
interface Origin extends Intent {
  readonly landedMs: number;
}

interface Entry {
  readonly mediaId: number;
  readonly element: MediaDeviceElement | null;
  projection: MediaPlaybackProjection;
  /** The segment the element is positioned for; `null` until the first loaded projection is applied. */
  segment: number | null;
  /** Reported progress within `segment`: what was played from accepted landings, never more. */
  progressMs: number;
  /** The latest place asked for and not yet accepted; nothing plays or is measured meanwhile. */
  intent: Intent | null;
  /** The intent whose seek the element is making: at most one seek at a time. */
  seeking: Intent | null;
  /** Where the current pass is measured from; `null` while positioning, once finished, and after a failure. */
  origin: Origin | null;
  /** Cancels the current intent's deadline; `null` when none runs. */
  cancelDeadline: (() => void) | null;
  /** Cancels the measurement at the range's end of the pass that plays (`#armPassEnd`); `null` when none waits. */
  cancelPassEnd: (() => void) | null;
  /** Cancels the count of the seconds the sound stands still (`#countStill`); `null` when none runs. */
  cancelSecond: (() => void) | null;
  /** Loads the source anew after the network lost it; `null` without an element. */
  again: ReturnType<MediaDeviceHost["askingAgain"]> | null;
  /** Whether the source failed while the host had its file: the next time, the browser cannot play it. */
  failedThere: boolean;
  /** Whether the element waits for data since its last `waiting`, with no `playing` since. */
  stalled: boolean;
  metadata: boolean;
  loadReported: boolean;
  /** Whether a `failed` report was sent, initial or after load: the runtime takes one failure per media instance. */
  failureReported: boolean;
  failed: boolean;
  blocked: boolean;
  finished: boolean;
  /** Listeners this entry added, removed again before the element is released. */
  readonly listeners: Array<readonly [MediaDeviceEvent, () => void]>;
}

/**
 * Plays the runtime's media projection on browser elements and reports what was actually played; the runtime owns
 * lifecycle, cues, segments and settlement. Every place it plays from goes through one positioning step per element
 * (`#request`, `#position`), and progress counts from the accepted landing to the runtime's own pass end
 * (docs/runtime/TIME-AND-MEDIA.md, "Playroom projection").
 */
export class MediaDevice {
  readonly #host: MediaDeviceHost;
  readonly #entries = new Map<number, Entry>();
  /** Whether no sound has loaded since one was given up: a load that fails then is not asked for again. */
  #noLine = false;
  /** The sources given up within the last `REST_MS`, each with what cancels its end. */
  readonly #resting = new Map<string, () => void>();
  #blocked = false;

  constructor(host: MediaDeviceHost) {
    this.#host = host;
  }

  /** Applies the latest projection: creates, loads, positions, plays, pauses and removes elements. */
  reconcile(media: readonly MediaPlaybackProjection[]): void {
    this.#sync(media, false);
  }

  /**
   * Applies the projection after a development time jump that reported progress the elements did not play: every
   * loaded instance goes to its projected playhead before anything plays, and its measurement continues from the
   * reported progress, also within an unchanged segment.
   */
  jumped(media: readonly MediaPlaybackProjection[]): void {
    this.#sync(media, true);
  }

  /** Measures every running loaded instance; include the result in each time observation. */
  sample(): readonly MediaProgressReport[] {
    const reports: MediaProgressReport[] = [];
    for (const entry of this.#entries.values()) {
      const { projection } = entry;
      if (
        !projection.loaded ||
        projection.state !== "running" ||
        entry.segment !== projection.segment
      )
        continue;
      if (entry.element !== null && !entry.failed) this.#measure(entry, entry.element);
      reports.push({
        mediaId: entry.mediaId,
        segment: entry.segment,
        progressMs: entry.progressMs,
      });
    }
    return reports;
  }

  get blocked(): boolean {
    return this.#blocked;
  }

  /**
   * Retries refused playback; call from a user activation such as a click. A sound retried is no longer refused, unless
   * the browser refuses it again: WebKit leaves `play()` unanswered while the sound has too little data to start.
   */
  retryBlocked(): void {
    for (const entry of this.#entries.values()) {
      if (!entry.blocked || entry.element === null || !this.#wantsPlayback(entry)) continue;
      entry.blocked = false;
      this.#play(entry, entry.element);
      this.#countStill(entry);
    }
    this.#updateBlocked();
  }

  /** Stops and releases every element, for example before another session starts. */
  reset(): void {
    for (const entry of this.#entries.values()) this.#remove(entry);
    this.#noLine = false;
    for (const cancel of this.#resting.values()) cancel();
    this.#resting.clear();
    this.#updateBlocked();
  }

  #sync(media: readonly MediaPlaybackProjection[], jumped: boolean): void {
    const present = new Set(media.map((projection) => projection.mediaId));
    // Release ended instances first, so new instances can reuse their elements.
    for (const [mediaId, entry] of this.#entries) {
      if (!present.has(mediaId)) this.#remove(entry);
    }
    for (const projection of media) {
      const known = this.#entries.get(projection.mediaId);
      const entry = known ?? this.#create(projection);
      entry.projection = projection;
      if (
        jumped &&
        known !== undefined &&
        entry.element !== null &&
        !entry.failed &&
        projection.loaded
      ) {
        // The jump's progress counts in the projected segment, a new one too.
        entry.segment = projection.segment;
        this.#request(entry, {
          targetMs: projection.playheadMs,
          progressMs: projection.reportedProgressMs,
          pass: projection.playheadPass,
        });
      }
      this.#apply(entry);
      this.#countStill(entry);
    }
    this.#updateBlocked();
  }

  #create(projection: MediaPlaybackProjection): Entry {
    const rests = !projection.loaded && this.#resting.has(projection.source);
    const url =
      projection.media === "video" || rests ? null : this.#host.resolveSource(projection.source);
    const entry: Entry = {
      mediaId: projection.mediaId,
      element: url === null ? null : this.#host.createElement(),
      projection,
      segment: null,
      progressMs: 0,
      intent: null,
      seeking: null,
      origin: null,
      cancelDeadline: null,
      cancelPassEnd: null,
      cancelSecond: null,
      again: null,
      failedThere: false,
      stalled: false,
      metadata: false,
      loadReported: false,
      failureReported: false,
      failed: false,
      blocked: false,
      finished: false,
      listeners: [],
    };
    this.#entries.set(projection.mediaId, entry);
    if (entry.element === null) {
      entry.failed = true;
      this.#reportLoad(entry, {
        kind: "failed",
        message:
          projection.media === "video"
            ? VIDEO_UNSUPPORTED_MESSAGE
            : rests
              ? LOAD_FAILED_MESSAGE
              : SOURCE_UNAVAILABLE_MESSAGE,
      });
      return entry;
    }
    const element = entry.element;
    entry.again = this.#host.askingAgain(() => (element.src = url!));
    const listen = (type: MediaDeviceEvent, listener: () => void) => {
      entry.listeners.push([type, listener]);
      element.addEventListener(type, listener);
    };
    listen("loadedmetadata", () => this.#loadedMetadata(entry, element));
    listen("error", () => {
      if (this.#entries.get(entry.mediaId) !== entry) return;
      if (entry.metadata || this.#noLine || !this.#host.awaited(entry.mediaId))
        this.#fail(entry, element);
      else void this.#askAgain(entry, element, url!);
    });
    listen("seeked", () => this.#seeked(entry, element));
    listen("ended", () => this.#ended(entry, element));
    listen("waiting", () => this.#steadiness(entry, true));
    listen("playing", () => this.#steadiness(entry, false));
    element.preload = "auto";
    element.src = url ?? "";
    return entry;
  }

  /**
   * Loads a source anew that the network lost before it was there (#8191), within the time `#countStill` gives it. An
   * element reports a missing file, one it cannot play and a lost network alike, so the host is asked for the file: one
   * it has was lost with a single request, or cannot be played, which a second load tells.
   */
  async #askAgain(entry: Entry, element: MediaDeviceElement, url: string): Promise<void> {
    const there = await this.#host.hasFile(url);
    if (this.#entries.get(entry.mediaId) !== entry || entry.failed) return;
    if (there === null) entry.again?.later();
    else if (there && !entry.failedThere) {
      entry.failedThere = true;
      element.src = url;
    } else this.#fail(entry, element);
  }

  /**
   * Counts the seconds the sound stands still while the script waits for it; call it whenever that may have begun.
   */
  #countStill(entry: Entry): void {
    if (entry.cancelSecond === null && this.#holdsUp(entry)) this.#nextSecond(entry, 0);
  }

  /**
   * Gives a sound up once the script waited ten seconds for it in which it did not play on, whatever became of its file
   * (#8567). They are counted one by one, so that a computer that slept did not wait. A short sound that repeats may
   * stand at its start at each of them, but its progress grows with every pass.
   */
  #nextSecond(entry: Entry, stillS: number): void {
    const element = entry.element!;
    const { currentTime } = element;
    const { progressMs } = entry;
    entry.cancelSecond = this.#host.startDeadline(1000, () => {
      entry.cancelSecond = null;
      if (!this.#holdsUp(entry)) return;
      const played = element.currentTime !== currentTime || entry.progressMs !== progressMs;
      const counted = played ? 0 : stillS + 1;
      if (counted < STILL_S) return this.#nextSecond(entry, counted);
      this.#noLine = true;
      this.#rest(entry.projection.source);
      this.#fail(entry, element);
    });
  }

  #rest(source: string): void {
    this.#resting.get(source)?.();
    this.#resting.set(
      source,
      this.#host.startDeadline(REST_MS, () => this.#resting.delete(source)),
    );
  }

  /**
   * Whether the script waits for a sound that should load or play now; one the browser refused to start waits for the
   * player.
   */
  #holdsUp(entry: Entry): boolean {
    const { loaded, state } = entry.projection;
    return (
      this.#entries.get(entry.mediaId) === entry &&
      !entry.failed &&
      (!loaded || state === "running") &&
      !entry.blocked &&
      !entry.finished &&
      this.#host.awaited(entry.mediaId)
    );
  }

  #endWaits(entry: Entry): void {
    this.#endSeconds(entry);
    entry.again?.stop();
  }

  #endSeconds(entry: Entry): void {
    entry.cancelSecond?.();
    entry.cancelSecond = null;
  }

  #loadedMetadata(entry: Entry, element: MediaDeviceElement): void {
    if (this.#entries.get(entry.mediaId) !== entry) return;
    entry.metadata = true;
    this.#noLine = false;
    if (!entry.projection.loaded) {
      const durationMs = element.duration * 1000;
      this.#reportLoad(
        entry,
        Number.isFinite(durationMs) && durationMs >= 0
          ? { kind: "loaded", durationMs }
          : { kind: "failed", message: LOAD_FAILED_MESSAGE },
      );
      return;
    }
    this.#apply(entry);
  }

  #reportLoad(entry: Entry, report: MediaLoadReport): void {
    if (entry.loadReported) return;
    entry.loadReported = true;
    if (report.kind === "failed") entry.failureReported = true;
    this.#host.reportLoad(entry.mediaId, report, "load");
  }

  /**
   * The source played to its end: measured here, which starts the next pass or finishes. A next pass brings the runtime
   * an event only where its own projection already has the clock observe then (`nextPlayerRuntimeMediaEventMs`), so it
   * asks none (#6744); a finish, a failure, or an end not measured is the runtime's to settle now.
   */
  #ended(entry: Entry, element: MediaDeviceElement): void {
    if (this.#entries.get(entry.mediaId) !== entry) return;
    if (!this.#nextPass(entry, element)) this.#host.requestObservation();
  }

  /**
   * Playback stalls or goes on after a stall: the runtime reads progress between two samples as steady, so a sample at
   * each keeps a stall out of the playback around it (#6744). A start with no stall before it asks for none.
   */
  #steadiness(entry: Entry, stalled: boolean): void {
    if (this.#entries.get(entry.mediaId) !== entry || entry.stalled === stalled) return;
    entry.stalled = stalled;
    if (this.#wantsPlayback(entry)) this.#host.requestObservation();
  }

  /**
   * Measures `entry` at an end, and whether that started its next pass, being positioned or already playing; only an
   * entry whose pass was being measured can.
   */
  #nextPass(entry: Entry, element: MediaDeviceElement): boolean {
    const measured = entry.origin;
    if (measured === null || entry.failed) return false;
    this.#measure(entry, element);
    return !entry.failed && (entry.intent ?? entry.origin)?.pass === measured.pass + 1;
  }

  /**
   * Measures the element when it reaches the end of a range that ends before its source's end, which starts its next
   * pass or finishes it, as `ended` does at the source's end: the runtime asks for no observation at a silent pass's end,
   * and nothing else would stop the element there (#6744). Reported progress follows at the next observation.
   */
  #armPassEnd(entry: Entry, element: MediaDeviceElement): void {
    this.#endPassEnd(entry);
    const endMs = entry.projection.endMs;
    if (endMs === null || !(endMs < element.duration * 1000 - LANDING_TOLERANCE_MS)) return;
    const remainingMs = endMs - element.currentTime * 1000;
    entry.cancelPassEnd = this.#host.startDeadline(Math.max(PASS_END_RETRY_MS, remainingMs), () => {
      entry.cancelPassEnd = null;
      if (!this.#wantsPlayback(entry) || element.paused) return;
      if (this.#nextPass(entry, element)) return;
      if (entry.finished || entry.failed) this.#host.requestObservation();
      else if (this.#wantsPlayback(entry)) this.#armPassEnd(entry, element);
    });
  }

  #endPassEnd(entry: Entry): void {
    entry.cancelPassEnd?.();
    entry.cancelPassEnd = null;
  }

  #apply(entry: Entry): void {
    const { element, projection } = entry;
    if (element === null || entry.failed || !projection.loaded) return;
    element.volume = Math.min(1, Math.max(0, projection.volume));
    if (entry.segment !== projection.segment) {
      // The first applied segment continues from the runtime's saved progress: zero for new media, the checkpoint
      // value after a restore. Every later segment starts from zero.
      const progressMs = entry.segment === null ? projection.reportedProgressMs : 0;
      entry.segment = projection.segment;
      this.#request(entry, {
        targetMs: projection.playheadMs,
        progressMs,
        pass: projection.playheadPass,
      });
    }
    // A refusal of playback the runtime no longer asks for has no retry, also while the element positions.
    if (entry.blocked && projection.state !== "running") {
      entry.blocked = false;
      this.#updateBlocked();
    }
    if (!entry.metadata) return;
    if (entry.intent !== null) return this.#position(entry, element);
    if (this.#wantsPlayback(entry)) {
      // A refused element waits for a deliberate retry instead of being asked again on every update.
      if (element.paused && !entry.blocked) this.#play(entry, element);
    } else {
      // Only playback the runtime currently requests can be refused or retried.
      entry.blocked = false;
      if (!element.paused) element.pause();
    }
  }

  #wantsPlayback(entry: Entry): boolean {
    const { projection } = entry;
    return (
      this.#entries.get(entry.mediaId) === entry &&
      !entry.failed &&
      !entry.finished &&
      entry.metadata &&
      entry.origin !== null &&
      projection.loaded &&
      projection.state === "running" &&
      entry.segment === projection.segment
    );
  }

  /** Makes `intent` the place to play from: what was asked before is dropped, its deadline too. */
  #request(entry: Entry, intent: Intent): void {
    entry.intent = intent;
    entry.origin = null;
    entry.finished = false;
    entry.progressMs = intent.progressMs;
    this.#endDeadline(entry);
  }

  /**
   * Moves the element to the current intent, once metadata is there: paused first, so nothing plays from a place that
   * has not landed. A browser may report a target before it lands elsewhere, and a newer seek can replace one under way,
   * so only the `seeked` of the one seek issued decides, and a seek is issued only where the browser can seek.
   */
  #position(entry: Entry, element: MediaDeviceElement): void {
    const intent = entry.intent!;
    if (!element.paused) element.pause();
    const terminal = entry.projection.terminalProgressMs;
    if (terminal !== null && intent.progressMs >= terminal) {
      // Playback ended at this progress already; the element stays silent while the runtime settles it.
      entry.intent = null;
      entry.finished = true;
      this.#endDeadline(entry);
      return;
    }
    entry.cancelDeadline ??= this.#host.startDeadline(POSITION_DEADLINE_MS, () => {
      entry.cancelDeadline = null;
      if (this.#entries.get(entry.mediaId) === entry && entry.intent === intent)
        this.#fail(entry, element);
    });
    // The latest intent starts once the seek under way completed (`#seeked`).
    if (entry.seeking !== null) return;
    const { targetMs } = intent;
    // An element already at its target, and not at its source's end, needs no seek, which a browser without seekable
    // ranges would not answer: a new sound at its start, for one. One that ended may read its end short of the duration.
    if (!element.seeking && !element.ended && element.currentTime * 1000 === targetMs)
      return this.#accept(entry, element, targetMs);
    if (!seekableTo(element, targetMs)) return this.#fail(entry, element);
    entry.seeking = intent;
    try {
      element.currentTime = targetMs / 1000;
    } catch {
      this.#fail(entry, element);
    }
  }

  #seeked(entry: Entry, element: MediaDeviceElement): void {
    const done = entry.seeking;
    if (this.#entries.get(entry.mediaId) !== entry || done === null || element.seeking) return;
    entry.seeking = null;
    if (entry.failed) return;
    // Another intent replaced this one while the element sought: this landing goes unused, and the latest starts now.
    if (entry.intent !== done) return this.#apply(entry);
    const landedMs = element.currentTime * 1000;
    // A target the browser cannot seek to any more lands elsewhere, however near: played from there, its sound would
    // differ from the progress the runtime counts (#6016).
    if (
      !seekableTo(element, done.targetMs) ||
      !(Math.abs(landedMs - done.targetMs) <= LANDING_TOLERANCE_MS)
    )
      return this.#fail(entry, element);
    this.#accept(entry, element, landedMs);
  }

  /**
   * Admits the element's place `landedMs` for the current intent, reached without a seek or by one: only where the pass
   * has something left to play, on an element that has not ended, before both the range end and the source's end. Else
   * the sound fails.
   */
  #accept(entry: Entry, element: MediaDeviceElement, landedMs: number): void {
    if (
      element.ended ||
      !(landedMs < entry.projection.endMs! && landedMs < element.duration * 1000)
    )
      return this.#fail(entry, element);
    entry.origin = { ...entry.intent!, landedMs };
    entry.intent = null;
    this.#endDeadline(entry);
    this.#apply(entry);
  }

  /**
   * Counts what was played since the accepted landing: the physical stretch from the landing to the range end maps onto
   * the progress from the request's to the pass end's, so a landing a few milliseconds off its target shifts no pass
   * and no cue of the runtime's count. The pass end's progress comes from the runtime's own formula
   * (`MediaPlaybackProjection.playheadPass`), never from summed samples, so it equals what the runtime waits for there.
   */
  #measure(entry: Entry, element: MediaDeviceElement): void {
    const { projection, origin } = entry;
    if (
      origin === null ||
      entry.finished ||
      projection.endMs === null ||
      projection.firstPassEndProgressMs === null
    )
      return;
    const endMs = projection.endMs;
    const passEndMs =
      origin.pass * (endMs - projection.startAtMs) + projection.firstPassEndProgressMs;
    const terminal = projection.terminalProgressMs;
    const positionMs = element.currentTime * 1000;
    // A source that ended at the range end played the pass to its end, whatever position a browser reads there: one load
    // of a file may read its duration a little shorter than another (or than itself before), so an end within the
    // landing allowance of the range end is that end; a source shorter still did not play its pass.
    if (
      positionMs >= endMs ||
      (element.ended && element.duration * 1000 >= endMs - LANDING_TOLERANCE_MS)
    ) {
      if (terminal !== null && passEndMs >= terminal) return this.#finish(entry, element, terminal);
      // The pass played to its end; the next starts at the range start from that progress, once its seek landed.
      this.#request(entry, {
        targetMs: projection.startAtMs,
        progressMs: passEndMs,
        pass: origin.pass + 1,
      });
      return this.#position(entry, element);
    }
    let progressMs =
      positionMs <= origin.landedMs
        ? origin.progressMs
        : origin.progressMs +
          ((passEndMs - origin.progressMs) * (positionMs - origin.landedMs)) /
            (endMs - origin.landedMs);
    // Short of the range end, rounding must not reach the pass end's progress early.
    if (progressMs >= passEndMs) progressMs = entry.progressMs;
    if (terminal !== null && progressMs >= terminal) return this.#finish(entry, element, terminal);
    entry.progressMs = Math.max(entry.progressMs, progressMs);
    // A source that ended more than the allowance before the range end the runtime counts with cannot play the rest of
    // its pass.
    if (element.ended) this.#fail(entry, element);
  }

  /** The runtime settles playback from this report; stop audible output at the projected end. */
  #finish(entry: Entry, element: MediaDeviceElement, terminal: number): void {
    entry.progressMs = terminal;
    entry.finished = true;
    entry.origin = null;
    element.pause();
  }

  #endDeadline(entry: Entry): void {
    entry.cancelDeadline?.();
    entry.cancelDeadline = null;
  }

  /**
   * The element cannot play its instance. Before the media loaded this is the load failure. Once it loaded, by a
   * `loaded` report sent or already published, or as restored media that was loaded already, it is a playback failure,
   * reported once: the runtime stops the media and releases its wait. Progress stays as measured, and no later event of
   * this instance's element plays or positions it.
   */
  #fail(entry: Entry, element: MediaDeviceElement): void {
    entry.failed = true;
    entry.intent = null;
    entry.origin = null;
    this.#endDeadline(entry);
    this.#endWaits(entry);
    element.pause();
    // A failed element cannot be retried, so it no longer counts as refused playback.
    entry.blocked = false;
    this.#updateBlocked();
    if (!entry.loadReported && !entry.projection.loaded)
      this.#reportLoad(entry, { kind: "failed", message: LOAD_FAILED_MESSAGE });
    else if (!entry.failureReported) {
      entry.failureReported = true;
      this.#host.reportLoad(
        entry.mediaId,
        { kind: "failed", message: PLAYBACK_FAILED_MESSAGE },
        "playback",
      );
    }
  }

  #play(entry: Entry, element: MediaDeviceElement): void {
    // A browser plays an element at its source's end again from 0: the pass is measured there instead.
    if (element.ended) return this.#measure(entry, element);
    element.play().then(
      () => {
        // A released element may already play another instance; never touch it for this one.
        if (this.#entries.get(entry.mediaId) !== entry) return;
        // The runtime may have paused or stopped the instance, or asked for another place, while play() was pending.
        if (!this.#wantsPlayback(entry)) element.pause();
        else this.#armPassEnd(entry, element);
      },
      (error: unknown) => {
        // Never mute to get around a refusal: report no progress and offer a deliberate retry instead.
        if (
          error instanceof Error &&
          error.name === "NotAllowedError" &&
          this.#wantsPlayback(entry)
        ) {
          entry.blocked = true;
          this.#endSeconds(entry);
          this.#updateBlocked();
        }
      },
    );
  }

  #remove(entry: Entry): void {
    this.#entries.delete(entry.mediaId);
    this.#endDeadline(entry);
    this.#endPassEnd(entry);
    this.#endWaits(entry);
    const { element } = entry;
    if (element === null) return;
    for (const [type, listener] of entry.listeners) element.removeEventListener(type, listener);
    element.pause();
    element.removeAttribute("src");
    element.load();
    this.#host.releaseElement?.(element);
  }

  #updateBlocked(): void {
    let blocked = false;
    for (const entry of this.#entries.values()) blocked ||= entry.blocked;
    if (blocked === this.#blocked) return;
    this.#blocked = blocked;
    this.#host.blockedChanged(blocked);
  }
}

/** Whether `targetMs` lies in a range the browser can seek `element` to now, its ends included, without any allowance. */
function seekableTo(element: MediaDeviceElement, targetMs: number): boolean {
  const { seekable } = element;
  for (let index = 0; index < seekable.length; index++)
    if (seekable.start(index) * 1000 <= targetMs && targetMs <= seekable.end(index) * 1000)
      return true;
  return false;
}

/**
 * How a host delivers queued load reports: in order, after an observation of the current time when `observe` asks for
 * one, calling `acknowledge` for each report the runtime took or refused for good. A report it leaves unacknowledged
 * (`executionPending`, or one it did not reach) stays queued.
 */
export type MediaLoadDelivery = (
  reports: readonly (readonly [mediaId: number, report: MediaLoadReport])[],
  observe: boolean,
  acknowledge: (mediaId: number) => void,
) => Promise<void>;

/**
 * Delivers device load reports to the runtime. A load report continues execution, so a delivery of new reports first
 * observes the current time, as input does. A report the runtime cannot take yet (`executionPending`) stays queued and is
 * retried after the engine ran again; the host keeps observing while reports are queued. One delivery runs at a time;
 * requests meanwhile run as one more delivery after it.
 */
export class MediaLoadQueue {
  readonly #deliver: MediaLoadDelivery;
  readonly #changed: () => void;
  readonly #failed: (error: unknown) => void;
  readonly #pending = new Map<number, MediaLoadReport>();
  #scheduled = false;
  /** Whether a delivery runs, and whether another was requested meanwhile, with an observation. */
  #delivering = false;
  #again: { observe: boolean } | null = null;
  /** Advances at `clear`, so a delivery still under way changes nothing after it. */
  #generation = 0;

  /**
   * `changed` runs after each delivery, as the queue's size may have changed. A delivery reports its own errors; one
   * that still rejects goes to `failed`, which rethrows by default.
   */
  constructor(
    deliver: MediaLoadDelivery,
    changed: () => void = () => {},
    failed: (error: unknown) => void = (error) => {
      throw error;
    },
  ) {
    this.#deliver = deliver;
    this.#changed = changed;
    this.#failed = failed;
  }

  /** Queues a report; delivery happens after the current task, outside device reconciliation. */
  add(mediaId: number, report: MediaLoadReport): void {
    this.#pending.set(mediaId, report);
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.#pending.size > 0) this.#request(true);
    });
  }

  /** Offers queued reports again; call after the session changed. */
  retry(): void {
    if (this.#pending.size > 0) this.#request(false);
  }

  get size(): number {
    return this.#pending.size;
  }

  clear(): void {
    this.#generation++;
    this.#pending.clear();
  }

  /** Clears the queue and returns what it held, to be added again later. */
  take(): [number, MediaLoadReport][] {
    const taken = [...this.#pending];
    this.clear();
    return taken;
  }

  #request(observe: boolean): void {
    if (this.#delivering) {
      this.#again = { observe: observe || this.#again?.observe === true };
      return;
    }
    this.#run(observe).catch(this.#failed);
  }

  async #run(observe: boolean): Promise<void> {
    this.#delivering = true;
    const generation = this.#generation;
    const offered = [...this.#pending];
    const reports = new Map(offered);
    try {
      // A report added whose own request has not come yet is new as well: it is offered only after an observation.
      await this.#deliver(offered, observe || this.#scheduled, (mediaId) => {
        // Only the report that was offered: a newer one for the same medium stays, as does everything after a clear.
        if (generation === this.#generation && this.#pending.get(mediaId) === reports.get(mediaId))
          this.#pending.delete(mediaId);
      });
    } finally {
      this.#delivering = false;
      this.#changed();
      const again = this.#again;
      this.#again = null;
      if (again !== null && this.#pending.size > 0) this.#run(again.observe).catch(this.#failed);
    }
  }
}
