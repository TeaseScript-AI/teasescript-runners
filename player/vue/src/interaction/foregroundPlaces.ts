import type { PlayerForegroundPresentation } from "../../../presentation/model.js";

type ForegroundKind = PlayerForegroundPresentation["kind"];

/**
 * Where the Playroom shows each foreground presentation: its controls or its form under the transcript, a dialog
 * outside the chat, or the composer alone. It decides what the inline controls and the dialog slot take; the form and
 * the composer's field keep their own conditions.
 */
const FOREGROUND_PLACES = {
  "show-button": "controls",
  choose: "controls",
  "open-url": "controls",
  "ask-image": "controls",
  form: "form",
  popup: "dialog",
  "export-text": "dialog",
  "import-text": "dialog",
  "ask-text": "composer",
  "ask-number": "composer",
  "ask-date": "composer",
  "ask-time": "composer",
  "ask-datetime": "composer",
  "ask-password": "composer",
} as const satisfies Record<ForegroundKind, "controls" | "form" | "dialog" | "composer">;

type ForegroundPlace = (typeof FOREGROUND_PLACES)[ForegroundKind];

/** The presentations `Place` shows, each kind on its own, also one of a member that groups several kinds. */
export type ForegroundAt<Place extends ForegroundPlace> = PlayerForegroundPresentation & {
  readonly kind: {
    [Kind in ForegroundKind]: (typeof FOREGROUND_PLACES)[Kind] extends Place ? Kind : never;
  }[ForegroundKind];
};

/** `foreground` when `place` shows it, else `null`. */
export function foregroundAt<Place extends ForegroundPlace>(
  foreground: PlayerForegroundPresentation | null,
  place: Place,
): ForegroundAt<Place> | null {
  if (foreground === null || FOREGROUND_PLACES[foreground.kind] !== place) return null;
  // EVIDENCE: invariant: `FOREGROUND_PLACES` gives the kind `place`, so `ForegroundAt` holds it.
  return foreground as ForegroundAt<Place>;
}

/**
 * A consumer's last case, after a branch for each presentation its place shows: one without a branch fails to
 * type-check here. It shows nothing.
 */
export function shownNowhere(_foreground: never): string {
  return "";
}
