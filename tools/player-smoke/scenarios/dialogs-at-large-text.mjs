// The Playroom browser smoke's dialogs at a player's larger text (docs/ui/playroom-ui/LAYOUT-INPUT-AND-THEMES.md, "dialog
// box"): at 360 × 667 with 32 px browser text, each dialog is no wider than its box, no control covers a word of its
// text, no text is left no width and no native field cuts its text, as `tools/player-pictures/page.mjs`'s `geometry`
// measures them (#7268). The dialogs are those that were too wide for the window: Lock and Unlock, the storage editor,
// Import text, the end of a session, a popup with a creator's long words and Lock with its time.
import { geometry } from "../../player-pictures/page.mjs";
import {
  evaluate,
  navigate,
  physicalClick,
  pressEscape,
  setViewport,
  typeInto,
  value,
  waitFor,
} from "../driver.mjs";

const AGE_KEY = "age1szy34zwzdlhaxywum5gj5pvjp9z5auwqjl9m3kmv3gmz7t5tg9uqx4gu67";
// The two native fields that scroll sideways on their own at this size until their redesign (#7548): where the player
// can scroll to all of one, only its own box must not cut its text.
const PANS = "[data-lock-moment], [data-storage-editor-type]";

/** `garden`'s `main.tease` for the scenario's copy of it: a popup with a creator's long words, then Lock with its time. */
export const LONG_WORDS = {
  "main.tease":
    'showPopup(message: "Read https://example.com/teases/the-long-walk/notes-for-the-reader.html first.", buttonText: "Nutzungsbedingungen akzeptieren")\nlet sealed = encryptText("A note")\nexit\n',
};

/**
 * Fails unless the dialog that holds `open`, once its transitions end, is shown inside the window's width, no wider than
 * its box, covers none of its words, leaves none of its texts no width and has no native field that cuts its text.
 */
async function fits(cdp, what, open) {
  await waitFor(
    cdp,
    `!!document.querySelector('${open}')`,
    8_000,
    `Dialogs at large text: ${what} did not open`,
  );
  const seen = await evaluate(
    cdp,
    `const dialog = document.querySelector('${open}').closest('[role="dialog"]');
    await Promise.all(dialog.getAnimations({ subtree: true }).map((animation) => animation.finished));
    const box = dialog.getBoundingClientRect();
    return {
      inWindow: dialog.checkVisibility() && box.width > 0 && box.left >= 0 && box.right <= innerWidth,
      measured: (${geometry})(${JSON.stringify({ pans: PANS, holding: open })}).dialogs.map(
        ({ title, wider, widening, over, squeezed, cut }) => ({ title, wider, widening, over, squeezed, cut }),
      ),
    };`,
  );
  if (
    !seen.inWindow ||
    seen.measured.length !== 1 ||
    seen.measured[0].wider !== 0 ||
    seen.measured[0].over.length !== 0 ||
    seen.measured[0].squeezed.length !== 0 ||
    seen.measured[0].cut.length !== 0
  )
    throw new Error(
      `Dialogs at large text: ${what} is outside the window, wider than its box, or covers, squeezes or cuts its text: ${JSON.stringify(seen)}`,
    );
}

async function started(cdp, origin, tease) {
  await navigate(cdp, `${origin}/player/?package=${tease}`);
  await waitFor(cdp, `!!document.querySelector('[data-session-start]')`);
  await physicalClick(cdp, "[data-session-start]");
}

/**
 * `origin` serves the fixture packages; `debugOrigin`, a server of its own with a copy of `debug-room`, so the Debug
 * menu this turns on and the value the room saves stay out of the other scenarios' origin; `wordsOrigin`, one with
 * `garden` playing `LONG_WORDS`.
 */
export async function dialogsAtLargeTextScenario(cdp, origin, debugOrigin, wordsOrigin) {
  await setViewport(cdp, 360, 667);
  await cdp.call("Page.setFontSizes", { fontSizes: { standard: 32 } });
  try {
    await started(cdp, origin, "public-keys");
    await fits(cdp, "Lock for a public key", "[data-lock-public-keys]");
    await typeInto(cdp, "[data-lock-public-keys]", AGE_KEY);
    await physicalClick(cdp, "[data-lock-submit]");
    await fits(cdp, "Unlock with a private key", "[data-unlock-age-copy]");

    await started(cdp, origin, "import-text");
    await fits(cdp, "Import text", "[data-import-text-field]");

    await started(cdp, origin, "garden");
    await fits(cdp, "The end", "[data-session-end-dialog]");

    await started(cdp, wordsOrigin, "garden");
    await fits(cdp, "A popup with long words", "[data-popup-button]");
    await physicalClick(cdp, "[data-popup-button]");
    await fits(cdp, "Lock with its time", "[data-lock-moment]");

    await started(cdp, debugOrigin, "debug-room");
    await waitFor(cdp, `document.body.innerText.includes('inside')`);
    if (
      !(await value(cdp, `!!document.querySelector('[data-settings-trigger]')?.checkVisibility()`))
    )
      await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
    await physicalClick(cdp, "[data-settings-trigger]");
    await physicalClick(cdp, "[data-player-setting=debug-menu]");
    await pressEscape(cdp);
    await waitFor(cdp, `!document.querySelector('[data-player-settings]')`);
    if (
      !(await value(cdp, `!!document.querySelector('[data-debug-tab=storage]')?.checkVisibility()`))
    ) {
      if (
        !(await value(
          cdp,
          `!!document.querySelector('[data-tools-focus="launcher:Debug"]')?.checkVisibility()`,
        ))
      )
        await physicalClick(cdp, "[data-player-top-bar] [data-sidebar=trigger]");
      await physicalClick(cdp, '[data-tools-focus="launcher:Debug"]');
    }
    await physicalClick(cdp, "[data-debug-tab=storage]");
    await physicalClick(cdp, "[data-debug-storage-edit]");
    await fits(cdp, "The storage editor", "[data-storage-editor-type]");
    await evaluate(
      cdp,
      `const type = document.querySelector('[data-storage-editor-type]');
      type.value = 'advanced';
      type.dispatchEvent(new Event('change', { bubbles: true }));`,
    );
    await fits(cdp, "The storage editor's Advanced", "[data-storage-editor] code");
  } finally {
    // The text size and window the smoke's scenarios start in.
    await cdp.call("Page.setFontSizes", { fontSizes: { standard: 16 } });
    await setViewport(cdp, 1440, 900);
  }
}
