// The browser smoke's question that stays while a timer's block waits for its sound (#8513), taking the driver's `cdp`:
// an answer given meanwhile counts after the block, but not past a line the player had not read or to the block's own
// question, and what is typed meanwhile, or erased after it, is kept.
import {
  assertEqual,
  delay,
  evaluate,
  key,
  navigate,
  pressEnter,
  setViewport,
  value,
  waitFor,
  waitForKept,
} from "../driver.mjs";

const START = "document.querySelector('[data-session-activation] button')";
const REFUSE =
  "[...document.querySelectorAll('[data-foreground-controls] button')].find((button) => button.textContent.trim() === 'Refuse')";
const IMPORT_FIELD = "document.querySelector('[data-import-text-field]')";
const said = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;

/** Holds each sound back from its first request until `release()`; `asked()` resolves once one is held. */
async function holdSounds(cdp) {
  let held = [];
  const free = new Set();
  const go = (requestId) => cdp.call("Fetch.continueRequest", { requestId });
  cdp.on("Fetch.requestPaused", ({ requestId, request }) => {
    if (free.has(request.url)) void go(requestId);
    else held.push({ requestId, url: request.url });
  });
  await cdp.call("Fetch.enable", { patterns: [{ urlPattern: "*.wav*" }] });
  return {
    async asked() {
      for (const until = Date.now() + 8_000; held.length === 0; await delay(20))
        if (Date.now() > until) throw new Error("The block did not ask for its sound");
    },
    async release() {
      const waiting = held;
      held = [];
      for (const { url } of waiting) free.add(url);
      for (const { requestId } of waiting) await go(requestId);
    },
  };
}

export async function questionStaysScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  const sounds = await holdSounds(cdp);
  try {
    await navigate(cdp, `${origin}/player/?package=question-stays`);
    await waitFor(cdp, `!!${START}`, 15_000);
    await value(cdp, `${START}.click()`);
    // By key, as the focus is then the player's place among the buttons.
    const refusesMeanwhile = async () => {
      await waitFor(cdp, `!!(${REFUSE})`, 8_000, "The choice did not show");
      await key(cdp, "Tab");
      await evaluate(cdp, `(window.__refuse = ${REFUSE}).focus();`);
      await sounds.asked();
      await delay(300);
      const stays = `${REFUSE} === window.__refuse && document.activeElement === window.__refuse`;
      assertEqual(await value(cdp, stays), true, "Refuse and its focus while a block waits");
      await pressEnter(cdp);
      await waitFor(cdp, `${said("› Refuse")} && !(${REFUSE})`, 8_000, "The answer did not show");
    };
    await refusesMeanwhile();
    await sounds.release();
    await waitFor(cdp, said("First Refuse."), 8_000, "The answer given meanwhile did not count");
    await refusesMeanwhile();
    await sounds.release();
    await waitFor(
      cdp,
      `${said("New rule")} && document.activeElement === ${REFUSE}`,
      8_000,
      "After a new line the choice did not come back with the focus on the button pressed",
    );
    await pressEnter(cdp);
    await waitFor(cdp, `!!${IMPORT_FIELD}`, 8_000, "The import did not show");
    await sounds.asked();
    const types = (text) =>
      evaluate(
        cdp,
        `(() => { const field = ${IMPORT_FIELD}; field.value = ${JSON.stringify(text)}; field.dispatchEvent(new Event("input", { bubbles: true })); })();`,
      );
    await types("Be good");
    // The pause after which a draft is stored passes while the block waits.
    await delay(700);
    await sounds.release();
    await waitForKept(cdp, /Be good/u, "development-package:question-stays");
    // Back to the text the field opened with (#8778).
    await types("");
    await waitForKept(cdp, /"importDraft":""/u, "development-package:question-stays");
    await key(cdp, "Escape");
    await refusesMeanwhile();
    await sounds.release();
    await waitFor(
      cdp,
      `${said("Leave")} && !!document.activeElement?.matches("[data-composer-input]")`,
      8_000,
      "The block's own question did not leave the focus to the composer",
    );
  } finally {
    await sounds.release();
    await cdp.call("Fetch.disable");
  }
}
