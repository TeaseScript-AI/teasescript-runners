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
 * On a phone, the package `own-fault` stopped by the engine's own fault, its first copies refused: another Enter leaves
 * the dialog open; each refusal brings the selected report into view, and the copy that succeeds moves nothing, with
 * one result at a time under an unchanged button; the line shows coloured and unmarked; Exit ends the session at Start,
 * and the bell's Details gives the same report there, also after a Start that lost its engine, until a session shows.
 */
export async function ownFaultScenario(cdp, origin) {
  // So low that the refused report is out of view where the dialog is scrolled to its end.
  await setViewport(cdp, 360, 400);
  const refusal = await addInitScript(
    cdp,
    `Object.defineProperty(navigator, "clipboard", { value: undefined });
     globalThis.copies = [];
     document.execCommand = () => {
       const { value, selectionStart, selectionEnd } = document.activeElement;
       copies.push(value?.slice(selectionStart, selectionEnd));
       return copies.length > 2;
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

    const refused = "Could not copy. The text is selected, so copy it by hand or use Download.";
    for (const [index, result] of [refused, refused, "Copied."].entries()) {
      const before = await evaluate(
        cdp,
        `const dialog = document.querySelector('${STOP}');
         if (${result === refused}) dialog.scrollTop = dialog.scrollHeight;
         else document.querySelector('${STOP} [data-copy-report]').scrollIntoView({ block: "nearest" });
         return dialog.scrollTop;`,
      );
      await physicalClick(cdp, `${STOP} [data-copy-report]`);
      await waitFor(cdp, `copies.length === ${index + 1}`);
      await waitFor(
        cdp,
        `document.querySelector('${STOP} [data-report-status]').textContent.trim() === ${JSON.stringify(result)}`,
        4_000,
        `Copy report did not say ${JSON.stringify(result)}`,
      );
      if (result === refused)
        await waitFor(
          cdp,
          `(() => {
            const box = (each) => document.querySelector('${STOP}' + each).getBoundingClientRect();
            return box(" [data-report-status]").top >= box("").top && box(" [data-report-field]").bottom <= box("").bottom;
          })()`,
          4_000,
          "The refusal and its report are not in view",
        );
      else
        assertEqual(
          await value(cdp, `document.querySelector('${STOP}').scrollTop`),
          before,
          "Where the copy that succeeds leaves the dialog scrolled",
        );
      assertEqual(
        await value(cdp, `document.querySelector('${STOP} [data-copy-report]').textContent.trim()`),
        "Copy report",
        "The copy button's name after a copy",
      );
    }
    const copies = await evaluate(cdp, "return copies");
    assertEqual(copies[0], copies[2], "What the refused and the last copy selected");
    assertEqual(
      copies[2].split("\n").slice(0, 5).join("\n"),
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
    await bellGivesReport(cdp, "after Exit");
    await evaluate(
      cdp,
      `const post = Worker.prototype.postMessage;
       Worker.prototype.postMessage = function (message, ...rest) {
         if (message?.op !== "start") return Reflect.apply(post, this, [message, ...rest]);
         Worker.prototype.postMessage = post;
         queueMicrotask(() => { this.terminate(); this.dispatchEvent(new ErrorEvent("error", { message: "lost by the smoke" })); });
       };`,
    );
    await physicalClick(cdp, "[data-session-start]");
    await waitFor(cdp, `document.querySelector('${STOP}')?.dataset.stop === "loss"`);
    await physicalClick(cdp, `${STOP} [data-session-error-close]`);
    await waitFor(cdp, `!document.querySelector('${STOP}')`);
    await bellGivesReport(cdp, "after a Start that lost its engine");
    await physicalClick(cdp, "[data-connection-recover]");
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

/** Opens the stop dialog from the bell, checks that it holds the copied report, and closes it. */
async function bellGivesReport(cdp, when) {
  await physicalClick(cdp, "[data-notification-bell]");
  await physicalClick(cdp, "[data-player-notification-panel] [data-notice-action]");
  await waitFor(cdp, `!!document.querySelector('${STOP}')`);
  assertEqual(
    await evaluate(
      cdp,
      `return JSON.stringify([
        document.querySelector('${STOP} [data-report-field]')?.value === copies[2],
        document.querySelector('${STOP} [data-session-error-close]').textContent.trim(),
      ]);`,
    ),
    JSON.stringify([true, "Close"]),
    `The report the bell gives ${when}, and the way out`,
  );
  await physicalClick(cdp, `${STOP} [data-session-error-close]`);
  await waitFor(cdp, `!document.querySelector('${STOP}')`);
}
