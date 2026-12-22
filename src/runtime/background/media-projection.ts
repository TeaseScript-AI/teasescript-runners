import { mediaEndMs, mediaPlayhead, mediaTerminalProgressMs, type MediaCore } from "./media.js";
import type { PendingActionOf } from "../actions/model.js";
import type { RuntimeSnapshot } from "../snapshot/state.js";

/**
 * Host playback and observation contract: docs/runtime/TIME-AND-MEDIA.md#stage-image-and-media-playback ("Playroom
 * projection").
 */
export interface MediaPlaybackProjection {
  readonly mediaId: number;
  readonly media: "audio" | "video";
  readonly source: string;
  readonly state: "running" | "paused";
  /** `false` until the Playroom reports the load result. */
  readonly loaded: boolean;
  readonly volume: number;
  readonly segment: number;
  readonly startAtMs: number;
  /** Effective end of the active range; `null` until loaded. */
  readonly endMs: number | null;
  /** Latest reported progress of the current segment; a restored Playroom continues counting from here. */
  readonly reportedProgressMs: number;
  /** Source position that the reported progress reaches; playback resumes here. */
  readonly playheadMs: number;
  /**
   * The segment's passes before the one that holds `playheadMs`. Segment progress at the end of pass `n` is
   * `n × (endMs − startAtMs) + firstPassEndProgressMs`, the runtime's own formula, so a Playroom that counts a pass's
   * end by it reports exactly the progress the runtime waits for there.
   */
  readonly playheadPass: number;
  /** Segment progress at the end of the segment's first pass, which starts where the segment did; `null` until loaded. */
  readonly firstPassEndProgressMs: number | null;
  /** Segment progress at which playback ends; `null` when it repeats indefinitely or is not loaded. */
  readonly terminalProgressMs: number | null;
}

export interface StageProjection {
  /** The persistent Stage image, or `null` for an empty Stage. */
  readonly image: string | null;
  /** The active video occupying the Stage over the image, if any. */
  readonly videoMediaId: number | null;
}

/**
 * The session fields the Stage and media projections read, without frames, so that a session whose delays carry another
 * owner projects them by the same rules.
 */
export interface StageState extends Pick<RuntimeSnapshot, "stageImage"> {
  readonly backgroundActions: readonly PendingActionOf<object>[];
}

/** Active media in creation order. Settled media are not played. */
export function mediaPlaybackProjection(
  snapshot: Pick<StageState, "backgroundActions">,
): readonly MediaPlaybackProjection[] {
  const projections: MediaPlaybackProjection[] = [];
  for (const action of snapshot.backgroundActions) {
    if (action.kind !== "media") continue;
    projections.push(projectMedia(action.media));
  }
  return Object.freeze(projections);
}

export function stageProjection(snapshot: StageState): StageProjection {
  const video = snapshot.backgroundActions.find(
    (action) => action.kind === "media" && action.media.media === "video",
  );
  return Object.freeze({
    image: snapshot.stageImage,
    videoMediaId: video?.kind === "media" ? video.media.mediaId : null,
  });
}

function projectMedia(media: MediaCore): MediaPlaybackProjection {
  if (media.state !== "running" && media.state !== "paused") {
    throw new Error("Only active media is projected for playback.");
  }
  const playhead = mediaPlayhead(media);
  return Object.freeze({
    mediaId: media.mediaId,
    media: media.media,
    source: media.source,
    state: media.state,
    loaded: media.loaded,
    volume: media.volume,
    segment: media.segment,
    startAtMs: media.startAtMs,
    endMs: media.loaded ? mediaEndMs(media) : null,
    reportedProgressMs: media.points.at(-1)?.progressMs ?? 0,
    playheadMs: playhead.positionMs,
    playheadPass: playhead.pass,
    firstPassEndProgressMs: media.loaded ? mediaEndMs(media) - media.segmentPositionMs : null,
    terminalProgressMs: mediaTerminalProgressMs(media),
  });
}
