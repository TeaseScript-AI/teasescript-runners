import type { PlayerScriptDiagnostic } from "../../../runtime/runtime-adapter.js";
import type { ScriptIdentity } from "../../../runtime/script-identity.js";
import type { Room } from "../../../persistence/player-data/database.js";

/*
 * The hallway (#5853; docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "The hallway"): the parent page's screen
 * before a room and after it. It says once which Tease this is, then offers the one next step, or says what stops it;
 * where the host offers Debug, as two groups, the Playroom's and the Debug room's, with the same buttons and names
 * (#6097; owner, 97671 on #6097).
 */

/**
 * What a room's group offers: Continue, with Restart session below it, or Start, with why a kept session cannot continue
 * above it (`outdated`); then the actions under its "Saved data", none where it shows no Saved data.
 */
export interface RoomOffer {
  readonly entry: "start" | "continue";
  readonly outdated: string | null;
  readonly saved: readonly SavedData[];
}

export type Choices =
  /** Nothing yet, while the kept session is read: the choices' place kept empty. */
  | { readonly kind: "reading" }
  | { readonly kind: "waiting" }
  /** The Playroom's group, and the Debug room's beside it where the host offers Debug (else `null`). */
  | { readonly kind: "offer"; readonly normal: RoomOffer; readonly debug: RoomOffer | null }
  | { readonly kind: "cannotStart"; readonly errors: readonly PlayerScriptDiagnostic[] }
  /** The Tease cannot be loaded, `missing` where the server has none; `reason` under Technical details. */
  | { readonly kind: "cannotOpen"; readonly missing: boolean; readonly reason: string | null }
  | { readonly kind: "card" };

export type Chosen = "start" | "continue" | "restart";
/** An action under the hallway's "Saved data" (92775 on #5853), each opening the parent page's own dialog. */
export type SavedData = "export" | "import" | "clear";

const UNREADABLE_FILE_CODE = "TSC011";
// A room's notice text, which its entry names; the Playroom's is the page's own where it stands alone.
const NOTICE_TEXT = { normal: "hallway-notice-text", debug: "hallway-notice-text-debug" } as const;
const LABELS = { start: "Start", continue: "Continue", restart: "Restart session" } as const;
const HEADINGS = { normal: "Playroom", debug: "Debug room" } as const;
const SAVED_DATA = { export: "Export", import: "Import", clear: "Clear" } as const;
// The error, missing and outdated texts are the hallway's as the owner approved it shown, with "can't" (97244 on
// #6203); the outdated heading is the owner's (97671 on #6097).
const NOTICES = {
  error: {
    heading: "This Tease can't start",
    text: "The creator needs to fix an error in this Tease.",
  },
  unreadable: {
    heading: "This Tease can't start",
    text: "A file of this Tease can't be read, so the Tease can't start. The creator of this Tease needs to fix the file.",
  },
  missing: { heading: "This Tease can't be opened", text: "This Tease couldn't be found." },
  failed: {
    heading: "This Tease can't be opened",
    text: "Something went wrong while loading this Tease. Please reload the page to try again.",
  },
  outdated: {
    heading: "Your session can't continue",
    text: "You'll need to start again. Your saved data won't be lost.",
  },
} as const;
type Notice = keyof typeof NOTICES;

export interface Hallway {
  readonly layer: HTMLElement;
  readonly cardPlace: HTMLElement;
  /** The card's one action, centred under it as Start is (owner, 94397 on #5853). */
  readonly cardAction: HTMLElement;
  /**
   * Shows `identity` (none where the Tease cannot be opened) and `choices`, the focus on `room`'s group; a press calls
   * `chosen` with its room, and one under a room's "Saved data" calls `saved` with its room.
   */
  show(
    identity: ScriptIdentity | null,
    choices: Choices,
    chosen: (choice: Chosen, room: Room, button: HTMLButtonElement) => void,
    saved?: (action: SavedData, room: Room, button: HTMLButtonElement) => void,
    room?: Room,
  ): void;
}

/** The hallway in `status`'s page, which announces what a choice without a button says. */
export function hallway(status: HTMLElement): Hallway {
  const layer = document.createElement("main");
  layer.className = "hallway";
  const title = document.createElement("h1");
  title.id = "hallway-title";
  const author = document.createElement("p");
  author.className = "hallway-author";
  const place = document.createElement("div");
  place.className = "hallway-choices";
  const cardPlace = document.createElement("section");
  cardPlace.className = "tab-message";
  const cardAction = document.createElement("div");
  cardAction.className = "hallway-buttons tab-message-action";
  layer.append(title, author, place);
  return {
    layer,
    cardPlace,
    cardAction,
    show(identity, choices, chosen, saved, room = "normal") {
      title.textContent = identity?.title ?? "";
      title.hidden = !identity?.title;
      author.textContent = identity?.author ? `by ${identity.author}` : "";
      author.hidden = !identity?.author;
      layer.toggleAttribute("data-waiting", choices.kind === "waiting");
      layer.dataset["choices"] = choices.kind === "offer" ? choices.normal.entry : choices.kind;
      if (choices.kind === "card") {
        place.replaceChildren(cardPlace, cardAction);
        return;
      }
      place.replaceChildren();
      status.textContent = "";
      if (choices.kind === "waiting" || choices.kind === "reading") return;
      if (choices.kind === "cannotStart" || choices.kind === "cannotOpen") {
        const shown: Notice =
          choices.kind === "cannotStart"
            ? choices.errors.some((error) => error.code === UNREADABLE_FILE_CODE)
              ? "unreadable"
              : "error"
            : choices.missing
              ? "missing"
              : "failed";
        place.append(
          problem(shown, detailsOf(choices), identity?.title ? "h2" : "h1", NOTICE_TEXT.normal),
        );
        status.textContent = `${NOTICES[shown].heading}. ${NOTICES[shown].text}`;
        return;
      }
      // Two labelled groups, side by side where they fit, each heading naming its room; one group without a heading.
      const two = choices.debug !== null;
      const rooms = document.createElement("div");
      rooms.className = "hallway-rooms";
      /** `at`'s group from `offer`: its notice, its buttons, its primary first, and its Saved data; returns that primary. */
      const group = (at: Room, offer: RoomOffer) => {
        let into: HTMLElement = place;
        if (two) {
          into = document.createElement("section");
          into.className = "hallway-room";
          into.setAttribute("aria-labelledby", `hallway-room-${at}`);
          const heading = document.createElement("h2");
          heading.id = `hallway-room-${at}`;
          heading.textContent = HEADINGS[at];
          into.append(heading);
          rooms.append(into);
        }
        const buttons = document.createElement("div");
        buttons.className = "hallway-buttons";
        const button = (choice: Chosen, primary: boolean) => {
          const element = document.createElement("button");
          element.type = "button";
          element.textContent = LABELS[choice];
          element.dataset["hallwayEntry"] = choice;
          element.dataset["hallwayRoom"] = at;
          if (primary) element.className = "primary";
          // One press: the button shows it is pending until the next state replaces it.
          element.addEventListener("click", () => {
            if (element.getAttribute("aria-disabled") === "true") return;
            chosen(choice, at, element);
          });
          // A key held through a leave from the room repeats here once focus lands; only a fresh press chooses (#6159).
          element.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && event.repeat) event.preventDefault();
          });
          buttons.append(element);
          return element;
        };
        // The notice's heading is the page's main one only where neither a title nor a room's heading stands above it.
        if (offer.outdated !== null)
          into.append(
            problem(
              "outdated",
              [offer.outdated],
              two ? "h3" : identity?.title ? "h2" : "h1",
              NOTICE_TEXT[at],
            ),
          );
        const first = button(offer.entry, true);
        if (offer.outdated !== null) first.setAttribute("aria-describedby", NOTICE_TEXT[at]);
        if (offer.entry === "continue") button("restart", false);
        into.append(buttons);
        if (saved !== undefined && offer.saved.length > 0)
          into.append(savedData(at, offer.saved, saved));
        return first;
      };
      const playroomFirst = group("normal", choices.normal);
      const debugFirst = choices.debug === null ? null : group("debug", choices.debug);
      if (two) place.append(rooms);
      (room === "debug" && debugFirst !== null ? debugFirst : playroomFirst).focus();
    },
  };
}

/**
 * "Saved data", collapsed, under `room`'s choices, with its `actions`, as the owner chose from its picture (92775 on
 * #5853). A press calls `saved`.
 */
function savedData(
  room: Room,
  actions: readonly SavedData[],
  saved: (action: SavedData, room: Room, button: HTMLButtonElement) => void,
): HTMLElement {
  const disclosure = document.createElement("details");
  disclosure.className = "hallway-saved";
  disclosure.dataset["hallwayRoom"] = room;
  const summary = document.createElement("summary");
  summary.textContent = "Saved data";
  const row = document.createElement("div");
  row.className = "hallway-saved-actions";
  for (const action of actions) {
    const element = document.createElement("button");
    element.type = "button";
    element.dataset["hallwaySaved"] = action;
    element.dataset["hallwayRoom"] = room;
    element.textContent = SAVED_DATA[action];
    element.addEventListener("click", () => {
      if (element.getAttribute("aria-disabled") !== "true") saved(action, room, element);
    });
    row.append(element);
  }
  disclosure.append(summary, row);
  return disclosure;
}

/** The technical details of what stops the way into the Tease: its errors, or why it cannot be opened. */
function detailsOf(choices: Choices): readonly string[] {
  if (choices.kind === "cannotStart")
    return choices.errors.map(
      (error) =>
        `${error.path}, line ${error.line}, column ${error.column}: ${error.code}: ${error.message}`,
    );
  if (choices.kind === "cannotOpen") return choices.reason === null ? [] : [choices.reason];
  return [];
}

/**
 * The notice `shown` of what stops a way in, with `details` collapsed under Technical details; its heading is `level`:
 * the page's main one where no title stands above it, one below a room's heading in its group; its text is `id`.
 */
function problem(
  shown: Notice,
  details: readonly string[],
  level: "h1" | "h2" | "h3",
  id: string,
): HTMLElement {
  const notice = document.createElement("section");
  notice.className = "hallway-notice";
  const title = document.createElement(level);
  title.textContent = NOTICES[shown].heading;
  const sentence = document.createElement("p");
  sentence.id = id;
  sentence.textContent = NOTICES[shown].text;
  notice.append(title, sentence);
  if (details.length === 0) return notice;
  const disclosure = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Technical details";
  const list = document.createElement("ol");
  for (const detail of details) {
    const item = document.createElement("li");
    item.textContent = detail;
    list.append(item);
  }
  disclosure.append(summary, list);
  notice.append(disclosure);
  return notice;
}
