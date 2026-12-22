import { isTextEditingTarget } from "../lib/utils.js";
import { playerKeys } from "../interaction/playerKeys.js";

/**
 * The conversation's keys (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, "Input growth, focus, and keyboard behavior"): which key,
 * from which focus, scrolls the conversation or is its Space. `conversationKey` is the one home of that table.
 */
export type ConversationKey =
  | "home"
  | "end"
  | "page-up"
  | "page-down"
  | "line-up"
  | "line-down"
  | "space"
  /** Nothing, and not the browser's either. */
  | "none";

export type FocusKind =
  | "nothing"
  /** The conversation, or a message in it. */
  | "conversation"
  | "link"
  /** A button, or a link outside the conversation. */
  | "button"
  | "empty-field"
  /** The answer field's text field with text, or another editable element, whatever it holds. */
  | "text-field"
  /** A control that uses Page Up and Page Down itself, such as the answer field's date or time field. */
  | "page-control"
  /** Another control with keys of its own, such as the splitter handle or the camera window. */
  | "control"
  /**
   * A dialog, a menu, a tool panel or anything else outside the session; also any focus while a modal dialog hides
   * the conversation, or while the start page does.
   */
  | "own-keys";

export type KeyPress = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">;

const moves: ReadonlyMap<string, ConversationKey> = new Map<string, ConversationKey>([
  ["Home", "home"],
  ["End", "end"],
  ["PageUp", "page-up"],
  ["PageDown", "page-down"],
  ["ArrowUp", "line-up"],
  ["ArrowDown", "line-down"],
]);
const editsNothing: ReadonlySet<FocusKind> = new Set([
  "nothing",
  "conversation",
  "link",
  "button",
  "empty-field",
]);

/** The conversation's key for a press with focus on `kind`, or `null` where the key stays its target's or the browser's. */
export function conversationKey(kind: FocusKind, press: KeyPress): ConversationKey | null {
  if (press.altKey || press.metaKey || kind === "own-keys") return null;
  if (press.key === playerKeys.skipPacing.key) {
    if (press.ctrlKey || (kind !== "conversation" && kind !== "link")) return null;
    return press.shiftKey ? "none" : "space";
  }
  const move = moves.get(press.key);
  if (move === undefined) return null;
  // Home and End keep the conversation's measured jump with Shift or Ctrl too.
  if (move === "home" || move === "end") return editsNothing.has(kind) ? move : null;
  if (press.shiftKey || press.ctrlKey) return null;
  if (move === "page-up" || move === "page-down") return kind === "page-control" ? null : move;
  return editsNothing.has(kind) ? move : null;
}

const ownKeys = [
  "[role=dialog], [role=alertdialog], [role=menu], [role=menubar], [role=listbox]",
  "[data-tools-surface], [data-slot=sheet-content], [data-tools-context]",
].join(", ");
const pageControls = [
  "select, input[type=date], input[type=time], input[type=datetime-local], input[type=number]",
  "input[type=range], [role=slider], [role=spinbutton]",
].join(", ");

/**
 * The kind of `target`, the focused element a key goes to. `conversation` is the conversation's scroll viewport and
 * `area` the session's area, which holds it.
 */
export function focusKind(
  target: EventTarget | null,
  conversation: HTMLElement,
  area: Element | null,
): FocusKind {
  if (
    !conversation.checkVisibility({ visibilityProperty: true }) ||
    conversation.closest("[aria-hidden=true], [inert]") !== null
  )
    return "own-keys";
  if (target === null || target === document.body || target === document.documentElement)
    return "nothing";
  if (!(target instanceof HTMLElement)) return "own-keys";
  // The camera window floats in the whole shell.
  if (
    !conversation.contains(target) &&
    !(area?.contains(target) ?? false) &&
    target.closest("[data-floating-viewfinder]") === null
  )
    return "own-keys";
  if (target.closest(ownKeys) !== null) return "own-keys";
  if (target.matches(pageControls)) return "page-control";
  if (target instanceof HTMLTextAreaElement && target.matches("[data-composer-input]"))
    return target.value === "" ? "empty-field" : "text-field";
  if (isTextEditingTarget(target)) return "text-field";
  if (target.matches("a, [role=link]")) return conversation.contains(target) ? "link" : "button";
  if (target.matches("button, [role=button]")) return "button";
  if (target === conversation || target.matches(".transcript-entry")) return "conversation";
  return "control";
}
