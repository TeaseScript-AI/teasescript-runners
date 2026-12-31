/**
 * Playroom notices: the one channel through which host-side features tell the player that something about the session's
 * environment matters, such as blocked audio or unavailable storage. Notices never stop the session. They are separate
 * from runtime `developerWarning` events, which are creator diagnostics about a script location.
 */
export type PlayerNoticeLevel = "info" | "warning" | "error";

export interface PlayerNotice {
  /** Identifies the condition; publishing the same key again replaces that notice instead of adding another. */
  readonly key: string;
  readonly level: PlayerNoticeLevel;
  readonly message: string;
  /** One control the player may activate, such as retrying audio; it runs from the player's click. */
  readonly action?: { readonly label: string; readonly run: () => void };
  /**
   * `false` for a notice whose action is the player's only way to recover, such as retrying blocked audio the script
   * waits for; its producer withdraws it once the condition resolves. Notices are dismissible otherwise.
   */
  readonly dismissible?: boolean;
  /**
   * Where it shows: `everywhere` by default, or `debug`, only while the debug room is shown, for a condition that matters
   * to a creator debugging and would only pull a player out of the story (owner, #3040 comment 68089).
   */
  readonly shows?: "everywhere" | "debug";
  /** `false` for a notice that a dialog opened with it already says, such as a stop: it shows in the panel alone. */
  readonly toast?: false;
  /** What the player need not read, such as a file and its line, under a collapsed Technical details in the panel. */
  readonly details?: string;
}

export type PlayerNoticeListener = (notices: readonly PlayerNotice[]) => void;

/** The current notices in publication order. */
export class PlayerNotices {
  readonly #notices = new Map<string, PlayerNotice>();
  readonly #listeners = new Set<PlayerNoticeListener>();

  public get list(): readonly PlayerNotice[] {
    return [...this.#notices.values()];
  }

  public publish(notice: PlayerNotice): void {
    // A replaced notice keeps its place, so a repeated condition does not move to the end.
    this.#notices.set(notice.key, Object.freeze({ ...notice }));
    this.#notify();
  }

  /** Removes a notice, when its condition is resolved or the player dismisses it. */
  public dismiss(key: string): void {
    if (this.#notices.delete(key)) this.#notify();
  }

  public subscribe(listener: PlayerNoticeListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    const notices = this.list;
    for (const listener of this.#listeners) listener(notices);
  }
}

/** The keys of the conditions the Playroom reports, so a feature can dismiss its notice when it resolves. */
export const playerNoticeKeys = {
  audioBlocked: "audio-blocked",
  storageUnavailable: "storage-unavailable",
  storageWriteFailed: "storage-write-failed",
  sessionNotKept: "session-not-kept",
  importUnreadable: "import-unreadable",
  imageNeedsCamera: "image-needs-camera",
  importTextRefused: "import-text-refused",
  sessionError: "session-error",
  restarted: "restarted",
  restartLostAction: "restart-lost-action",
  rewindNotAdopted: "rewind-not-adopted",
  rewindRefused: "rewind-refused",
  recordingStopped: "recording-stopped",
} as const;

/** What the page says where a session import committed but it cannot open the session (the owner's words, #4261). */
export const IMPORT_UNREADABLE =
  "Session imported, but this browser can't open it right now. Reload the page to continue. Start begins a new session with its saved data instead.";

/** What the Playroom says for each refusal of Debug's rewind (#3040 rulings 62004 and 83880). */
export const REWIND_REFUSALS = Object.freeze({
  busy: "Can't go back while the session is busy. Try again in a moment.",
  gone: "That point is no longer available.",
  failed: "Couldn't show this point.",
});

/** What the player meets: that a picture, sound or video did not show or play. Which file, and why, are details. */
const mediaMessages = {
  image: "An image could not be shown.",
  audio: "A sound could not be played.",
  video: "A video could not be played.",
} as const;
/** How each unusable-media problem reads: a source that loaded and then could not be played is not one that never loaded. */
const unusable = {
  missing: "not found",
  failed: "could not be loaded",
  unplayable: "could not be played",
} as const;

/**
 * The Playroom's fixed wording for each condition it reports. To report a new condition, add an entry here and publish
 * it from the feature that detects the condition.
 */
export const playerNotices = {
  audioBlocked: (retry: () => void): PlayerNotice => ({
    key: playerNoticeKeys.audioBlocked,
    level: "warning",
    message: "The browser blocked audio.",
    action: { label: "Enable audio", run: retry },
    dismissible: false,
  }),
  storageUnavailable: (): PlayerNotice => ({
    key: playerNoticeKeys.storageUnavailable,
    level: "info",
    message: "We couldn't load your saved data.",
  }),
  storageWriteFailed: (): PlayerNotice => ({
    key: playerNoticeKeys.storageWriteFailed,
    level: "warning",
    message: "We couldn't update some of your saved data.",
  }),
  /** The session's state cannot be written, so the session kept for a reload was discarded. */
  sessionNotKept: (): PlayerNotice => ({
    key: playerNoticeKeys.sessionNotKept,
    level: "warning",
    message: "This browser can't keep the session as it is now, so a reload would lose it.",
  }),
  /**
   * The page cannot tell whether a session import committed: a read it needs failed or the host's restore went
   * unanswered (docs/DATA-AND-API.md#session-transfer). The words are the owner's (#4261).
   */
  importUnreadable: (): PlayerNotice => ({
    key: playerNoticeKeys.importUnreadable,
    level: "warning",
    message: IMPORT_UNREADABLE,
  }),
  /** Debug's rewind could not adopt the inspected state: its saved data could not replace the browser's. */
  rewindNotAdopted: (): PlayerNotice => ({
    key: playerNoticeKeys.rewindNotAdopted,
    level: "warning",
    message:
      "The saved data of this earlier state could not be restored in this browser, so the session did not go on from it.",
  }),
  /** Debug's rewind refused a Back with no hold standing, whose bar would say it. */
  rewindRefused: (reason: keyof typeof REWIND_REFUSALS): PlayerNotice => ({
    key: playerNoticeKeys.rewindRefused,
    level: "info",
    message: REWIND_REFUSALS[reason],
  }),
  /**
   * The session's recording could not be opened, or stopped at a refused write, a lost connection or its budget, so
   * Debug's history ends there; play goes on.
   */
  recordingStopped: (): PlayerNotice => ({
    key: playerNoticeKeys.recordingStopped,
    level: "warning",
    message: "Debug recording stopped.",
    shows: "debug",
  }),
  /** `skip` is the label of the request's skip control, which still answers it, or `null` without one. */
  imageNeedsCamera: (skip: string | null): PlayerNotice => ({
    key: playerNoticeKeys.imageNeedsCamera,
    level: "warning",
    message:
      skip === null
        ? "This image request needs a camera, which can't be used here."
        : `The camera can't be used here. Choose ${skip} to answer without an image.`,
  }),
  /**
   * An `importText` dialog's Paste the browser refused, or a file it loaded that is not UTF-8 text; the dialog withdraws
   * it at the player's next choice and when it closes. The words are the owner's (#1129).
   */
  importTextRefused: (refused: "paste" | "file"): PlayerNotice => ({
    key: playerNoticeKeys.importTextRefused,
    level: "warning",
    message:
      refused === "paste"
        ? "Could not paste. Paste directly into the text box, or use Load file."
        : "Wrong file type. Choose a text file.",
  }),
  /**
   * The session stopped because of a script error or a fault of the engine's own (`isOwnFault`), or the Playroom itself
   * failed. The stop dialog opens with it, so it has no toast; its action opens the dialog again, and it cannot be
   * dismissed while that is the only way out of the session (`onlyWayOut`).
   */
  sessionError: (
    cause: "script" | "engine" | "player",
    showDetails: () => void,
    onlyWayOut = false,
  ): PlayerNotice => ({
    key: playerNoticeKeys.sessionError,
    level: "error",
    message: cause === "script" ? "This Tease stopped." : "The Playroom ran into an error.",
    action: { label: "Details", run: showDetails },
    dismissible: !onlyWayOut,
    toast: false,
  }),
  /**
   * The Playroom restarted the session `count` times after a lost engine; the owner's words (#5955): a quiet line, no
   * toast. Its Details (`showDetails`) list each loss while the page is open.
   */
  restarted: (count: number, showDetails: () => void): PlayerNotice => ({
    key: playerNoticeKeys.restarted,
    level: "info",
    message:
      count === 1
        ? "The Playroom restarted after an error."
        : `The Playroom restarted ${count} times after an error.`,
    action: { label: "Details", run: showDetails },
    toast: false,
  }),
  /**
   * A restart after a lost engine went back before the player's last action; the owner's words (#5955). Its Details
   * are the counting row's.
   */
  restartLostAction: (showDetails: () => void): PlayerNotice => ({
    key: playerNoticeKeys.restartLostAction,
    level: "info",
    message: "The Playroom restarted after an error. The last thing you did wasn't saved.",
    action: { label: "Details", run: showDetails },
    toast: false,
  }),
  /**
   * A media file the script refers to is not in the package (`missing`), the browser cannot load or decode it
   * (`failed`), or it loaded and then could not be played (`unplayable`). Its details name the authored path, and the
   * script file and line when the Playroom knows them.
   */
  unusableMedia: (
    media: "image" | "audio" | "video",
    path: string,
    problem: "missing" | "failed" | "unplayable",
    location?: { readonly path: string; readonly line: number },
  ): PlayerNotice => ({
    key: `unusable-media:${path}`,
    level: "warning",
    message: mediaMessages[media],
    details:
      `${path}: ${unusable[problem]}` +
      (location === undefined ? "" : ` (${location.path}, line ${location.line})`),
  }),
} as const;
