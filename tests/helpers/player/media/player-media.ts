import assert from "node:assert/strict";
import {
  MediaDevice,
  type MediaDeviceElement,
  type MediaDeviceHost,
} from "../../../../player/media/media-device.js";
import {
  advancePlayerRuntimeTime,
  observePlayerRuntimeTime,
  reportPlayerRuntimeMediaLoad,
  type PlayerRuntimeSession,
} from "../../../../player/runtime/runtime-adapter.js";
import { playerRuntimeMedia } from "../../../../player/runtime/runtime-view.js";
import type { MediaLoadReport } from "../../../../src/index.js";
import { generatedStart } from "../generated-builds.js";

// A deterministic stand-in for HTMLAudioElement: tests move `position` to simulate what was actually played. Its seeks
// follow the HTML seek steps the device meets: a target clamps into the nearest seekable range, with no ranges a seek
// does nothing and fires nothing, and `seeked` comes once the seek completes.
export class FakeElement implements MediaDeviceElement {
  src = "";
  preload = "";
  volume = 1;
  position = 0;
  duration = Number.NaN;
  paused = true;
  ended = false;
  seeking = false;
  refuse = false;
  /** When set, `play()` waits until a test runs its resolver in `pendingPlays`. */
  deferPlays = false;
  readonly pendingPlays: Array<() => void> = [];
  /** When set, a seek's `seeked` event waits for `completeSeek()`, as a browser completes seeks asynchronously. */
  deferSeeked = false;
  /**
   * The ranges the element can seek in, in seconds: by default the whole source once its duration is known; `[[0, 0]]`
   * as Chromium's for a source served whole without byte ranges (#6016); `[]` for none.
   */
  seekableRanges: Array<readonly [number, number]> | null = null;
  /** Where a seek within a range lands from its target, in seconds, as a browser lands on a frame of the source. */
  landingOffsetS = 0;
  /** How far short of the duration an element that ended reads its position, as a browser may (Mozilla's bug 1839576). */
  endReadShortS = 0;
  /** The targets of every seek, in seconds, in order. */
  readonly seeks: number[] = [];
  plays = 0;
  /** How often `play()` was called on an element at its end, which a browser answers by seeking to the start. */
  playsAtEnd = 0;
  /** The source of each `play()` call, in order. */
  readonly playedSources: string[] = [];
  readonly listeners = new Map<string, Array<() => void>>();
  #ranges(): ReadonlyArray<readonly [number, number]> {
    if (this.seekableRanges !== null) return this.seekableRanges;
    return Number.isFinite(this.duration) ? [[0, this.duration]] : [];
  }
  get currentTime() {
    return this.position;
  }
  set currentTime(value: number) {
    this.seeks.push(value);
    const ranges = this.#ranges();
    if (ranges.length === 0) return;
    const inside = ranges.find(([start, end]) => start <= value && value <= end);
    let landing: number;
    if (inside !== undefined) landing = value + this.landingOffsetS;
    else {
      // The nearest end of the nearest range.
      const ends = ranges.flatMap(([start, end]) => [start, end]);
      landing = ends.reduce((best, each) =>
        Math.abs(each - value) < Math.abs(best - value) ? each : best,
      );
    }
    this.position = Math.min(
      Math.max(0, landing),
      Number.isFinite(this.duration) ? this.duration : landing,
    );
    this.ended = false;
    this.seeking = true;
    if (this.deferSeeked) return;
    this.completeSeek();
  }
  get seekable() {
    const ranges = this.#ranges();
    return {
      length: ranges.length,
      start: (index: number) => ranges[index]![0],
      end: (index: number) => ranges[index]![1],
    };
  }
  /** Completes the seek under way, if any; one that landed at the source's end leaves it ended, as a browser's does. */
  completeSeek() {
    if (!this.seeking) return;
    this.seeking = false;
    this.ended = Number.isFinite(this.duration) && this.position >= this.duration;
    if (this.ended) this.position -= this.endReadShortS;
    this.emit("seeked");
  }
  play(): Promise<void> {
    this.plays++;
    this.playedSources.push(this.src);
    if (this.refuse) {
      const error = new Error("refused");
      error.name = "NotAllowedError";
      return Promise.reject(error);
    }
    if (this.ended) {
      this.playsAtEnd++;
      this.position = 0;
      this.ended = false;
    }
    if (this.deferPlays)
      return new Promise((resolve) =>
        this.pendingPlays.push(() => {
          this.paused = false;
          resolve();
        }),
      );
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  load() {}
  removeAttribute() {
    this.src = "";
  }
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: () => void) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener),
    );
  }
  emit(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  metadata(durationS: number) {
    this.duration = durationS;
    this.emit("loadedmetadata");
  }
  /** Plays `seconds` on a playing element, to the end of the source at most, where it ends as a browser's does. */
  advance(seconds: number) {
    if (this.paused) return;
    this.position += seconds;
    if (Number.isFinite(this.duration) && this.position >= this.duration) {
      this.position = this.duration - this.endReadShortS;
      this.ended = true;
      this.paused = true;
      this.emit("ended");
    }
  }
}

/**
 * Checks each medium's pass fields (#6016): an unloaded one's are pass 0 and no pass end; for a running one, the pass
 * that holds `playheadMs` ends at `playheadPass × (endMs − startAtMs) + firstPassEndProgressMs`, and the playhead stands
 * as far before the range end as the reported progress stands before that pass end.
 */
export function assertPasses(media: ReturnType<typeof playerRuntimeMedia>["media"]) {
  for (const medium of media) {
    if (!medium.loaded) {
      assert.deepEqual([medium.playheadPass, medium.firstPassEndProgressMs], [0, null]);
      continue;
    }
    if (medium.state !== "running") continue;
    const passEnd =
      medium.playheadPass * (medium.endMs! - medium.startAtMs) + medium.firstPassEndProgressMs!;
    const playheadMs = medium.endMs! - (passEnd - medium.reportedProgressMs);
    assert.ok(Math.abs(playheadMs - medium.playheadMs) < 1e-6, `${medium.source}: ${playheadMs}`);
  }
}

/** What a device asks its host about waits and the network, for a test without them: a file that failed is missing. */
export const NO_WAITS = {
  awaited: () => false,
  hasFile: async () => false,
  askingAgain: () => ({ later: () => {}, stop: () => {} }),
} satisfies Partial<MediaDeviceHost>;

/**
 * The same loop the Playroom host runs, on a session of `source`'s generated build: reconcile after each session change,
 * observe with sampled progress. `held` is the build the harness started with; `hasFile`, what the host says of a file
 * that failed.
 */
export async function harness(
  source: string,
  resolve: (path: string) => string | null = (path) => `asset:${path}`,
  {
    reuse = false,
    hasFile = false,
  }: { readonly reuse?: boolean; readonly hasFile?: boolean | null } = {},
) {
  const elements: FakeElement[] = [];
  const released: FakeElement[] = [];
  const loads: Array<[number, MediaLoadReport]> = [];
  /** Every progress report of the device's samples, in order. */
  const reports: Array<ReturnType<MediaDevice["sample"]>[number]> = [];
  /** The phase of each load report, in order (`MediaDeviceHost.reportLoad`). */
  const phases: Array<"load" | "playback"> = [];
  let blocked = false;
  /** The device's deadlines that run, each until it expired or was cancelled. */
  const deadlines = new Set<{
    readonly ms: number;
    readonly expired: () => void;
    readonly purpose: "position" | "passEnd" | "second" | "rest";
  }>();
  /** What the device asks again once `askAgain` runs it, as after the Playroom's own waits. */
  const asks = new Set<() => void>();
  // A report made while the device samples goes on after the observation that sampled, as the Playroom's load queue
  // delivers it (`MediaLoadQueue`).
  let sampling = false;
  const afterSample: Array<() => void> = [];
  const started = await generatedStart(source);
  let session: PlayerRuntimeSession = started.session;
  let now = 0;
  let observationRequests = 0;
  const device = new MediaDevice({
    createElement: () => {
      const reused = reuse ? released.pop() : undefined;
      if (reused !== undefined) return reused;
      const element = new FakeElement();
      elements.push(element);
      return element;
    },
    releaseElement: (element) => {
      const fake = elements.find((candidate) => candidate === element);
      if (fake !== undefined) released.push(fake);
    },
    resolveSource: resolve,
    reportLoad: (mediaId, report, phase) => {
      loads.push([mediaId, report]);
      phases.push(phase);
      const deliver = () => {
        const result = reportPlayerRuntimeMediaLoad(session, mediaId, report);
        if (result.outcome.kind === "accepted") publish(result.session);
      };
      if (sampling) afterSample.push(deliver);
      else deliver();
    },
    requestObservation: () => void observationRequests++,
    blockedChanged: (value) => (blocked = value),
    awaited: (mediaId) =>
      [session.state.foregroundAction, session.state.suspendedAction].some(
        (action) => action?.kind === "mediaPlayback" && action.mediaId === mediaId,
      ),
    hasFile: async () => hasFile,
    askingAgain: (ask) => ({ later: () => void asks.add(ask), stop: () => void asks.delete(ask) }),
    startDeadline: (ms, expired) => {
      // The purpose is the method that starts it: a range's end is measured in `#armPassEnd`, seconds are counted in
      // `#nextSecond`, and a sound given up rests in `#rest`.
      const from = new Error().stack ?? "";
      const deadline = {
        ms,
        expired,
        purpose: from.includes("#armPassEnd")
          ? "passEnd"
          : from.includes("#rest")
            ? "rest"
            : from.includes("#nextSecond")
              ? "second"
              : "position",
      } as const;
      deadlines.add(deadline);
      return () => deadlines.delete(deadline);
    },
  });
  const lengths = (purpose: "position" | "passEnd") =>
    [...deadlines].flatMap((deadline) => (deadline.purpose === purpose ? [deadline.ms] : []));
  /** Lets the deadlines that run now expire; one they start meanwhile runs on. */
  function expire(second: boolean) {
    for (const deadline of Array.from(deadlines)) {
      if ((deadline.purpose === "second") !== second || !deadlines.has(deadline)) continue;
      deadlines.delete(deadline);
      deadline.expired();
    }
  }
  function publish(next: PlayerRuntimeSession) {
    session = next;
    device.reconcile(media());
  }
  /** The session's media projection, its pass fields checked. */
  function media() {
    const { media } = playerRuntimeMedia(session.state);
    assertPasses(media);
    return media;
  }
  return {
    held: started.held,
    elements,
    loads,
    reports,
    phases,
    device,
    get session() {
      return session;
    },
    get blocked() {
      return blocked;
    },
    /** How many observations the device asked for. */
    get observationRequests() {
      return observationRequests;
    },
    /** The lengths of the positioning deadlines that run; the device's measurements at a range's end are `passEnds`. */
    deadlines: () => lengths("position"),
    /** The lengths of the device's measurements at a range's end that run. */
    passEnds: () => lengths("passEnd"),
    /** Lets every deadline that runs now expire, but for the seconds the device counts (`seconds`). */
    expireDeadlines: () => expire(false),
    /** Lets the device count `count` seconds in which nothing else happens. */
    seconds(count: number) {
      for (let second = 0; second < count; second++) expire(true);
    },
    /** Asks again now for whatever waits to be asked for. */
    askAgain() {
      for (const ask of Array.from(asks)) {
        asks.delete(ask);
        ask();
      }
    },
    start() {
      device.reconcile(media());
    },
    /** Publishes the session returned by a completed Playroom action. */
    update(next: PlayerRuntimeSession) {
      publish(next);
    },
    replace(next: PlayerRuntimeSession) {
      device.reset();
      // Like the Playroom's scene clock, continue from the restored observation.
      now = next.state.observedSessionTimeMs;
      publish(next);
    },
    /** Lets `ms` of wall time pass, during which playing elements advance by `played` seconds. */
    tick(ms: number, played = ms / 1000) {
      now += ms;
      for (const element of elements) element.advance(played);
      sampling = true;
      let samples;
      try {
        samples = device.sample();
      } finally {
        sampling = false;
      }
      reports.push(...samples);
      const result = observePlayerRuntimeTime(session, now, samples);
      assert.equal(result.outcome.kind, "observed");
      publish(result.session);
      for (const deliver of afterSample.splice(0)) deliver();
    },
    /** A development time jump to `targetMs`, published as the Playroom host publishes one. */
    jump(targetMs: number) {
      session = advancePlayerRuntimeTime(session, targetMs);
      now = session.state.observedSessionTimeMs;
      device.jumped(media());
    },
    texts() {
      return session.transcriptEntries.flatMap((entry) =>
        entry.kind === "message" ? [entry.text] : [],
      );
    },
  };
}
