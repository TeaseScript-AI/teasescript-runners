import type { View } from "./ownership.js";

/**
 * The hallway's own card for a saved session it could not read on load, wake or return (91351 on #5853): its Try again
 * reads it again.
 */
export const UNREAD = { kind: "unread" } as const;
type Shown = View | typeof UNREAD;

/** A card's heading, its text, its button's label, if it has one, and its words while that button's work is slow. */
export interface Card {
  readonly title: string;
  readonly text?: string;
  readonly action?: "Try again";
  readonly waiting?: string;
}

/** What a screen reader hears while a room the player left, or one that closes, stores its last keep. */
export const LAST_SAVE = "Finishing the last save…";

/** How long a pressed button's work runs before the page says it waits, as the parent's "Opening…" does. */
export const SLOW_MS = 400;

/**
 * The parent's card for `view`, or `null` for a state that passes by itself (a card only where the player has
 * something to know or do): the Tease is open in another tab, which keeps it; the other tab does not answer; it could
 * not open here, or it closed here (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md).
 */
export function cardOf(view: Shown): Card | null {
  switch (view.kind) {
    case "playing":
    case "opening":
    case "leaving":
    case "ending":
    case "checking":
    case "hallway":
      return null;
    case "elsewhere":
      // The owner's words (92498 on #6083).
      return view.waits
        ? {
            title: "This Tease is open in another tab",
            text: "Go on in that tab. If it closes, the Tease opens here.",
          }
        : {
            title: "This Tease is open in another tab",
            text: "Go on in that tab, or try again to check if the Tease can open here.",
            action: "Try again",
          };
    case "silent":
      return {
        title: "The other tab doesn't answer",
        text: "If it still doesn't answer, close it to go on here. You may lose the last moments of your session.",
        action: "Try again",
      };
    case "failed":
      return { title: "This Tease couldn't open here", action: "Try again" };
    case "closed":
      return { title: "The Tease closed in this tab", action: "Try again" };
    case "unread":
      // The owner's words (94397 on #5853, point 4); its wait's, a proposal (91624 on #6099, point 6).
      return {
        title: "Browser storage didn't respond",
        text: "We couldn't load your session or saved data. Try again.",
        action: "Try again",
        waiting: "Checking again…",
      };
  }
}

/**
 * What a screen reader hears for `view` from the status region: a card's words only where it has no button (a button
 * takes focus and is described by them), or what a passing state is doing.
 */
function statusOf(view: Shown, card: Card | null): string {
  if (card !== null)
    return card.action === undefined
      ? [card.title, card.text].filter((part) => part).join(". ")
      : "";
  switch (view.kind) {
    case "opening":
      return "Opening this Tease…";
    case "ending":
      return LAST_SAVE;
    default:
      return "";
  }
}

/**
 * Shows `view`'s card in `place` and its button, calling `act`, in `actionPlace` under it, and nothing for a passing
 * state (the hallway shows its waiting state). `status`, a region present from the page's start, announces each state's
 * words; the hallway's own it writes itself.
 */
export function showTabMessage(
  place: HTMLElement,
  actionPlace: HTMLElement,
  status: HTMLElement,
  view: Exclude<Shown, { readonly kind: "hallway" }>,
  act: () => void,
): void {
  const card = cardOf(view);
  place.dataset["tabView"] = view.kind;
  place.hidden = card === null;
  place.replaceChildren();
  actionPlace.replaceChildren();
  status.textContent = statusOf(view, card);
  if (card === null) return;
  // Under the hallway's title, the Tease's.
  const title = document.createElement("h2");
  title.id = "tab-message-title";
  title.textContent = card.title;
  place.append(title);
  // A card without text keeps an empty one; the card ends at it, and its action stands one gap under the card.
  const text = document.createElement("p");
  text.id = "tab-message-text";
  // A card that says it waits holds both texts in one place, the waiting one hidden, so that its button stays put.
  const words = document.createElement("span");
  words.textContent = card.text ?? "";
  const waits = document.createElement("span");
  waits.className = "tab-message-waiting";
  waits.textContent = card.waiting ?? "";
  if (card.waiting === undefined) text.append(words);
  else text.append(words, waits);
  place.append(text);
  // A card without a button takes no focus: the status says it, once.
  if (card.action === undefined) return;
  const button = document.createElement("button");
  button.type = "button";
  // The card's one action is the hallway's main one (owner, 94397 on #5853).
  button.className = "primary";
  button.textContent = card.action;
  button.setAttribute(
    "aria-describedby",
    card.text === undefined ? title.id : `${title.id} tab-message-text`,
  );
  // One activation: the button shows it is pending, and keeps the focus, until the next state replaces it; where that
  // is slow, the card's text and the status say it waits.
  button.addEventListener(
    "click",
    () => {
      button.setAttribute("aria-disabled", "true");
      const { waiting } = card;
      if (waiting !== undefined)
        setTimeout(() => {
          if (!button.isConnected) return;
          words.style.visibility = "hidden";
          waits.style.visibility = "visible";
          status.textContent = waiting;
        }, SLOW_MS);
      act();
    },
    { once: true },
  );
  actionPlace.append(button);
  button.focus();
}
