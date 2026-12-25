import type { MessagePresentation } from "../../src/message-presentation.js";
import type { MessageMarkup } from "../../src/message-markup.js";

export type PlayerTimerKind = "visible" | "mystery" | "hidden";

/** One presented timer. Hidden timers are never presented, so they have no entry. */
export interface PlayerTimerPresentation {
  /** Stable presentation key; it is never displayed. */
  readonly id: string;
  readonly kind: Exclude<PlayerTimerKind, "hidden">;
  readonly name?: string;
  readonly remainingSeconds: number;
  readonly totalSeconds: number;
  /**
   * The scene time at which the timer runs out; `null` while the timer is paused, or blocking and interrupted by a
   * block. A hold of the whole session leaves the number, as scene time stops with it. The runtime's entries carry it; a
   * fixture's may not.
   */
  readonly deadlineMs?: number | null;
}

/** One shown permanent button, in creation order. A busy button stays in place but is inactive until its block ends. */
export interface PlayerPermanentButtonPresentation {
  readonly buttonId: number;
  readonly label: string;
  readonly busy: boolean;
}

export interface PlayerSpeakerPresentation {
  readonly name: string;
  readonly accent: string;
  /** Letter glyph shown when no authored avatar image is available or it fails to load. */
  readonly avatar: string;
  /** Authored, package-relative speaker `avatar` reference; the Playroom resolves it through its host. */
  readonly avatarImage?: string;
  readonly fontFamily: string;
  readonly identityId?: string;
}

export interface PlayerMessagePresentation {
  readonly kind: "message";
  readonly id: string;
  readonly speakerId: string;
  readonly text: string;
  /** Present only for authored runtime output, also a message of `player`; an answer remains plain text. */
  readonly content?: MessageMarkup;
  /** For a script's message, the runtime event whose content it shows, which Debug's Explain values explains. */
  readonly contentSequence?: number;
  /** Completed choice, button, or form, distinct from a free-text or numeric response. */
  readonly responseKind?: "choice" | "button" | "form";
  readonly presentation?: MessagePresentation;
  /**
   * An answer's row key, from the interaction it answers (`answer-<actionId>`): the Playroom shows the answer under that key
   * before the runtime settles it, and this entry then takes that row over.
   */
  readonly renderKey?: string;
  /**
   * A submitted form's answer: every field in field order, a toggle with its state and any other field with its value
   * as shown, which the Playroom shows one per line; `text` is its plain form.
   */
  readonly formSummary?: readonly PlayerFormSummaryLine[];
  /** A message of the later state Debug's rewind can restore, which the inspected state has not reached; shown grey. */
  readonly future?: true;
  /**
   * A script message that `remove()` took out of the conversation (#836). It keeps its place among the entries, so the
   * others keep theirs, but the Playroom shows nothing of it.
   */
  readonly removed?: true;
}

export type PlayerFormSummaryLine =
  | { readonly kind: "toggle"; readonly label: string; readonly on: boolean }
  | { readonly kind: "value"; readonly label: string; readonly value: string };

export interface PlayerSessionEventPresentation {
  readonly kind: "session-event";
  readonly id: string;
  readonly text: string;
}

export type PlayerTranscriptEntryPresentation =
  PlayerMessagePresentation | PlayerSessionEventPresentation;

export interface PlayerForegroundOptionPresentation {
  readonly id: string;
  readonly label: string;
  readonly authoredFill?: string;
  /** The button `prefill:` preselects: it is marked, and Space activates it. */
  readonly preselected?: true;
}

export type PlayerForegroundPresentation =
  | {
      readonly kind: "show-button";
      readonly accessibleName: string;
      readonly label: string;
      readonly authoredFill?: string;
    }
  | {
      readonly kind: "choose";
      readonly accessibleName: string;
      readonly options: readonly PlayerForegroundOptionPresentation[];
    }
  | {
      /**
       * `openUrl`: the button with `buttonText` ("Open link" by default) that opens `url` in a new tab, shown where
       * `showButton` shows its button when the Playroom does not open it at once. It never shows the address, which may
       * be a surprise.
       */
      readonly kind: "open-url";
      readonly accessibleName: string;
      readonly url: string;
      readonly buttonText: string;
    }
  | {
      /** `showPopup`: a dialog outside the chat with the message and one button, which closes it. */
      readonly kind: "popup";
      readonly accessibleName: string;
      readonly message: string;
      readonly buttonText: string;
    }
  | {
      /**
       * `exportText`: a dialog outside the chat with the title and the text, which the player may copy or download as
       * a file named `fileName` until they close it.
       */
      readonly kind: "export-text";
      readonly accessibleName: string;
      readonly title: string;
      readonly text: string;
      readonly fileName: string;
    }
  | {
      /**
       * `importText`: a dialog outside the chat with the title and an editable field, which the player fills by pasting,
       * loading a file or typing, until they import its text or cancel.
       */
      readonly kind: "import-text";
      readonly accessibleName: string;
      readonly title: string;
      /** The field's text: the stored draft, else the prefill with its line breaks as `\n`, else empty. */
      readonly text: string;
    }
  | {
      /** `ask-date`, `ask-time`, and `ask-datetime` use the browser's date and time controls, which submit ISO text. */
      readonly kind: "ask-text" | "ask-number" | "ask-date" | "ask-time" | "ask-datetime";
      readonly accessibleName: string;
      readonly hint: string;
      readonly prefill?: string;
      /** `askInteger`: only a whole number is an answer. */
      readonly integer?: true;
      /**
       * A date or time answer is typed as ISO text, because the browser's control cannot show the default; a native
       * date control has no year 0000.
       */
      readonly isoText?: true;
    }
  | {
      /**
       * `askPassword`: a masked field. The Playroom answers with the SHA-256 of what was typed, never the text, and
       * adds nothing to the transcript.
       */
      readonly kind: "ask-password";
      readonly accessibleName: string;
      readonly hint: string;
    }
  | {
      /** `askForm`: its fields and answers, which change with each edit, are `PlayerFormPresentation`. */
      readonly kind: "form";
      readonly accessibleName: string;
      readonly hint: string;
    }
  | {
      /** `askImage`: the player answers with an image file, through the file picker or by dropping it. */
      readonly kind: "ask-image";
      readonly accessibleName: string;
      readonly hint: string;
      /** Whether an image file may answer. */
      readonly allowFile: boolean;
      /** Whether a photo from the camera may answer. */
      readonly allowCamera: boolean;
      /**
       * The label of the control that skips the request, which answers `null` and is then the player's transcript
       * entry; `null` when the request cannot be skipped.
       */
      readonly skip: string | null;
      /** The file extensions and image MIME types a file needs; `null` accepts any image. */
      readonly types: readonly string[] | null;
      readonly mime: readonly string[] | null;
    };

/**
 * The controls of a pending form as its answers stand: each field by its ID, the submit button, and the field the
 * composer edits. A toggle is `pressed` while on; a toggle with options and a cycle
 * show their current option as `state`, whose colour wins over the field's; a typed field shows its value as `state`,
 * or `null` without one.
 */
export interface PlayerFormPresentation {
  readonly actionId: number;
  readonly fields: readonly PlayerFormFieldPresentation[];
  readonly submit: { readonly label: string; readonly authoredFill?: string };
  /** The button that cancels the whole form, or `null` when the form must be submitted. */
  readonly cancel: { readonly label: string; readonly authoredFill?: string } | null;
  readonly editor: PlayerFormEditorPresentation | null;
}

export interface PlayerFormFieldPresentation {
  readonly id: string;
  readonly label: string;
  readonly kind: "toggle" | "cycle" | "value";
  readonly pressed: boolean;
  readonly state: string | null;
  /**
   * Every text a toggle with options or a cycle can show for `state`, in order, so that its button keeps the width of
   * the longest; empty for any other field.
   */
  readonly states: readonly string[];
  /** A typed field the form may be submitted without. */
  readonly optional: boolean;
  /** The typed field the composer edits now. */
  readonly editing: boolean;
  readonly authoredFill?: string;
}

/** The typed field the composer edits, with the text the form holds for it and how the composer takes its answer. */
export interface PlayerFormEditorPresentation {
  readonly fieldId: string;
  readonly label: string;
  readonly hint: string;
  readonly optional: boolean;
  readonly text: string;
  readonly inputMode: "text" | "numeric" | "decimal";
  readonly inputType: "text" | "date" | "time" | "datetime-local";
}
