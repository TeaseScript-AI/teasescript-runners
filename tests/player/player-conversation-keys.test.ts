import assert from "node:assert/strict";
import test, { before } from "node:test";

import type {
  ConversationKey,
  FocusKind,
  KeyPress,
} from "../../player/vue/src/transcript/conversationKeys.js";
import { loadPlayerModule } from "../helpers/player-modules.js";

let conversationKey: (kind: FocusKind, press: KeyPress) => ConversationKey | null;

before(async () => {
  const keys = await loadPlayerModule("player/vue/src/transcript/conversationKeys.ts");
  // EVIDENCE: validation: Vite loaded the real source module; this is its export.
  conversationKey = keys.conversationKey as typeof conversationKey;
});

const press = (key: string, modifiers: Partial<KeyPress> = {}): KeyPress => ({
  key,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...modifiers,
});

// The owner's decision of 2026-11-20 (#3564), one row per focus kind: Home, End, Page Up, Page Down, Arrow Up, Arrow
// Down, Space, Shift+Space; `-` leaves the key to its target or the browser.
const moves = "home end page-up page-down line-up line-down";
const table: readonly (readonly [FocusKind, string])[] = [
  ["nothing", `${moves} - -`],
  ["conversation", `${moves} space none`],
  ["link", `${moves} space none`],
  ["button", `${moves} - -`],
  ["empty-field", `${moves} - -`],
  ["text-field", "- - page-up page-down - - - -"],
  ["page-control", "- - - - - - - -"],
  ["control", "- - page-up page-down - - - -"],
  ["own-keys", "- - - - - - - -"],
];
const columns = [
  press("Home"),
  press("End"),
  press("PageUp"),
  press("PageDown"),
  press("ArrowUp"),
  press("ArrowDown"),
  press(" "),
  press(" ", { shiftKey: true }),
];

test("each focus kind takes the conversation's keys as the owner decided", () => {
  for (const [kind, row] of table) {
    const expected = row.split(" ").map((cell) => (cell === "-" ? null : cell));
    assert.deepEqual(
      columns.map((column) => conversationKey(kind, column)),
      expected,
      kind,
    );
  }
});

// The modifiers and an unlisted key are decided before the focus's row is read, but for Home and End, which keep their
// row with Shift or Ctrl: there a row that takes them and one that leaves them to native editing.
test("Home and End keep their move with Shift or Ctrl; Alt, Meta and every other modified key but Shift+Space are the browser's", () => {
  for (const kind of ["conversation", "text-field"] as const) {
    for (const key of ["Home", "End"]) {
      const plain = conversationKey(kind, press(key));
      assert.equal(
        conversationKey(kind, press(key, { shiftKey: true })),
        plain,
        `${kind} Shift+${key}`,
      );
      assert.equal(
        conversationKey(kind, press(key, { ctrlKey: true })),
        plain,
        `${kind} Ctrl+${key}`,
      );
    }
  }
  for (const key of ["Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", " "]) {
    assert.equal(conversationKey("conversation", press(key, { altKey: true })), null, `Alt+${key}`);
    assert.equal(
      conversationKey("conversation", press(key, { metaKey: true })),
      null,
      `Meta+${key}`,
    );
    if (key === "Home" || key === "End") continue;
    assert.equal(
      conversationKey("conversation", press(key, { ctrlKey: true })),
      null,
      `Ctrl+${key}`,
    );
    if (key !== " ")
      assert.equal(
        conversationKey("conversation", press(key, { shiftKey: true })),
        null,
        `Shift+${key}`,
      );
  }
  assert.equal(conversationKey("conversation", press("ArrowLeft")), null, "ArrowLeft");
});
