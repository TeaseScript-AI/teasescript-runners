// The Playroom browser smoke's stop at a fault of ours (#8962): what a player reads, keeps and leaves with.
import {
  addInitScript,
  assertEqual,
  evaluate,
  navigate,
  physicalClick,
  pressEnter,
  removeInitScript,
  setViewport,
  value,
  waitFor,
} from "../driver.mjs";

const STOP = "[data-session-error-dialog]";
const FAULT =
  "TSR023: 'Nobody' is not a declared speaker. This is a fault in the Playroom, not in the script.";

/**
 * On a phone, the package `own-fault` stopped by the engine's own fault, its first copy refused: another Enter leaves
 * the dialog open; the report is selected, in view, at the refusal and copied by the second try, which moves nothing,
 * with one result at a time under an unchanged button; the line shows coloured and unmarked; Exit ends the session at
 * Start, and the bell's Details gives the same report there until a new session shows.
 */
export async function ownFaultScenario(cdp, origin) {
  // So low that the dialog scrolls once the refused report shows.
  await setViewport(cdp, 360, 600);
  const refusal = await addInitScript(
    cdp,
    `Object.defineProperty(navigator, "clipboard", { value: undefined });
     globalThis.copies = [];
     document.execCommand = () => {
       const { value, selectionStart, selectionEnd } = document.activeElement;
       copies.push(value?.slice(selectionStart, selectionEnd));
       return copies.length > 1;
     };`,
  );
  try {
    await navigate(cdp, `${origin}/player/?package=own-fault`);
    await physicalClick(cdp, "[data-session-activation] button");
    await answerReady(cdp);
    await waitFor(
      cdp,
      `!!document.querySelector('${STOP}')`,
      8_000,
      "the stop dialog did not open",
    );
    await waitFor(cdp, `document.activeElement?.matches('${STOP} [data-session-error-title]')`);
    await pressEnter(cdp);
    assertEqual(
      await value(
        cdp,
        `[...document.querySelectorAll('${STOP} [data-session-error-title], ${STOP} [data-session-error-summary], ${STOP} [data-dialog-actions] button')].map((each) => (each.disabled ? "(off) " : "") + each.textContent.trim()).join(" | ")`,
      ),
      "The Playroom ran into an error | The session stopped and can't continue. | (off) Send report | Download | Copy report | Exit",
      "What the stop dialog says and offers at a fault of ours",
    );

    await physicalClick(cdp, `${STOP} [data-session-error-technical-toggle]`);
    await waitFor(
      cdp,
      `!!document.querySelector('${STOP} [data-session-error-source] .script-string')`,
      8_000,
      "The stop dialog's line did not get its colours",
    );
    assertEqual(
      await evaluate(
        cdp,
        `const line = document.querySelector('${STOP} [data-session-error-source]');
         return JSON.stringify([line.textContent, line.querySelectorAll("[data-code-mark]").length]);`,
      ),
      JSON.stringify(['say as Vera "Count to ${count}."', 0]),
      "The line at a fault of ours, and its marks",
    );

    for (const [result, tries] of [
      ["Could not copy. The text is selected, so copy it by hand or use Download.", 1],
      ["Copied.", 2],
    ]) {
      const before = await evaluate(
        cdp,
        `document.querySelector('${STOP} [data-copy-report]').scrollIntoView({ block: "nearest" });
         return document.querySelector('${STOP}').scrollTop;`,
      );
      await physicalClick(cdp, `${STOP} [data-copy-report]`);
      await waitFor(cdp, `copies.length === ${tries}`);
      await waitFor(
        cdp,
        `document.querySelector('${STOP} [data-report-status]').textContent.trim() === ${JSON.stringify(result)}`,
        4_000,
        `Copy report did not say ${JSON.stringify(result)}`,
      );
      const after = await evaluate(
        cdp,
        `const box = (each) => document.querySelector('${STOP}' + each).getBoundingClientRect();
         const dialog = document.querySelector('${STOP}');
         return {
           scrolls: dialog.scrollHeight > dialog.clientHeight,
           inView: box(" [data-report-status]").top >= box("").top && box(" [data-report-field]").bottom <= box("").bottom,
           scrollTop: dialog.scrollTop,
         };`,
      );
      if (tries === 1)
        assertEqual(after.scrolls && after.inView, true, "The refusal and its report are in view");
      else assertEqual(after.scrollTop, before, "Where the second try leaves the dialog scrolled");
      assertEqual(
        await value(cdp, `document.querySelector('${STOP} [data-copy-report]').textContent.trim()`),
        "Copy report",
        "The copy button's name after a copy",
      );
    }
    const copies = await evaluate(cdp, "return copies");
    assertEqual(copies[0], copies[1], "What the refused and the second copy selected");
    assertEqual(
      copies[1].split("\n").slice(0, 5).join("\n"),
      [
        "The Playroom ran into an error",
        "Tease: Own fault fixture",
        "Stopped at main.tease, line 13",
        FAULT,
        "Call path: in begin(), called from main.tease:9",
      ].join("\n"),
      "The report",
    );

    await physicalClick(cdp, `${STOP} [data-session-error-close]`);
    await waitFor(
      cdp,
      `!document.querySelector('${STOP}') && document.activeElement?.matches("[data-session-start]")`,
      8_000,
      "Exit did not give Start the focus",
    );
    assertEqual(
      await value(cdp, `document.body.textContent.includes("Good evening.")`),
      false,
      "The session is still on the page after Exit",
    );
    await physicalClick(cdp, "[data-notification-bell]");
    await physicalClick(cdp, "[data-player-notification-panel] [data-notice-action]");
    await waitFor(cdp, `!!document.querySelector('${STOP}')`);
    assertEqual(
      await evaluate(
        cdp,
        `return JSON.stringify([
          document.querySelector('${STOP} [data-report-field]').value === copies[1],
          document.querySelector('${STOP} [data-session-error-close]').textContent.trim(),
        ]);`,
      ),
      JSON.stringify([true, "Close"]),
      "The report the bell gives after Exit, and the way out",
    );
    await physicalClick(cdp, `${STOP} [data-session-error-close]`);
    await waitFor(cdp, `!document.querySelector('${STOP}')`);
    await physicalClick(cdp, "[data-session-start]");
    await waitFor(
      cdp,
      `document.querySelector("[data-notification-bell]")?.getAttribute("aria-label") === "Notifications"`,
      8_000,
      "A new session did not take the notice away",
    );
  } finally {
    await removeInitScript(cdp, refusal);
  }
}

async function answerReady(cdp) {
  const ready = `[...document.querySelectorAll("button")].find((each) => each.textContent.trim() === "I'm ready")`;
  await waitFor(cdp, `!!${ready}`);
  await evaluate(cdp, `${ready}.click()`);
}
