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
const LOSS =
  "The session stopped unexpectedly | You can start this Tease again. | Close | Start again";
const FAULT =
  "TSR023: 'Nobody' is not a declared speaker. This is a fault in the Playroom, not in the script.";

/**
 * The package `own-fault`, stopped by the engine's own fault on a phone whose browser refuses the first two copies: the
 * dialog's words, line, report and Exit, the report the bell keeps until a session shows, a loss of a Start meanwhile,
 * which opens a dialog of its own once the one before it is gone with its words unchanged, and the row with Debug on.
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
      await value(cdp, words(`document.querySelector('${STOP}')`)),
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
        "Stopped at main.tease, line 14",
        FAULT,
        "Call path: in begin(), called from main.tease:10",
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
    await holdNextStart(cdp);
    await physicalClick(cdp, "[data-session-start]");
    await openReport(cdp, "while the next Start waits");
    await followStop(cdp);
    await evaluate(cdp, "loseEngine()");
    await physicalClick(cdp, `${STOP} [data-session-error-close]`);
    await lossFollows(cdp, "the report");

    await physicalClick(cdp, `${STOP} [data-session-error-technical-toggle]`);
    await waitFor(cdp, `!!document.querySelector('${STOP} [data-session-error-code]')`);
    await followStop(cdp);
    await holdNextStart(cdp);
    await physicalClick(cdp, `${STOP} [data-connection-recover]`);
    await waitFor(cdp, "!!globalThis.loseEngine");
    await evaluate(cdp, "loseEngine()");
    await lossFollows(cdp, "a Start again that failed");
    assertEqual(
      await value(cdp, `!!document.querySelector('${STOP} [data-session-error-code]')`),
      false,
      "The next loss opens with its Technical details open",
    );

    await closeStop(cdp);
    await openReport(cdp, "beside a recovery the player left");
    await closeStop(cdp);
    await holdNextStart(cdp);
    await physicalClick(cdp, "[data-connection-recover]");
    await waitFor(cdp, `!document.querySelector("[data-player-notification-panel]")`);
    await openReport(cdp, "while a session begins");
    await waitFor(cdp, `document.querySelector('${STOP}').contains(document.activeElement)`);
    // The new session's sound is refused, and the panel, whose last notice went, fades until that one has come.
    await evaluate(
      cdp,
      `const hold = document.createElement("style");
       hold.textContent = "[data-player-notification-panel][data-state=closed] { animation-play-state: paused !important }";
       document.head.append(hold);
       HTMLMediaElement.prototype.play = async () => { throw new DOMException("Refused", "NotAllowedError"); };
       goOn();`,
    );
    await waitFor(
      cdp,
      `document.querySelector("[data-notification-bell]")?.getAttribute("aria-label") === "Notifications, 1 need attention" &&
       !!document.querySelector("[data-player-notification-panel][data-state=closed]")`,
      8_000,
      "The panel did not close as a new session took its last notice away",
    );
    await evaluate(
      cdp,
      `for (const fade of document.querySelector("[data-player-notification-panel]").getAnimations()) fade.finish();`,
    );
    await waitFor(
      cdp,
      `!document.querySelector('${STOP}, [data-player-notification-panel]')`,
      8_000,
      "A new session did not take the report and the panel away",
    );
    assertEqual(
      await value(cdp, `document.activeElement?.matches("[data-notification-bell]")`),
      false,
      "The bell takes the focus as play returns",
    );

    await navigate(cdp, `${origin}/player/?package=own-fault&room=debug`);
    await physicalClick(cdp, "[data-session-activation] button");
    await answerReady(cdp);
    await waitFor(cdp, `!!document.querySelector('${STOP} [data-session-error-debug]')`);
    assertEqual(
      await value(cdp, words(`document.querySelector('${STOP}')`)),
      "The Playroom ran into an error | The session stopped and can't continue. | (off) Send report | Download | Copy report | Open in Debug | Exit",
      "What the stop dialog offers at a fault of ours with Debug on",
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

/** The heading, the text and the buttons of the stop dialog `dialog`, as an expression. */
function words(dialog) {
  return `[...${dialog}.querySelectorAll('[data-session-error-title], [data-session-error-summary], [data-dialog-actions] button')].map((each) => (each.disabled ? "(off) " : "") + each.textContent.trim()).join(" | ")`;
}

/** Holds the next Start's request; on the page, `loseEngine()` then ends its engine, or `goOn()` sends it after all. */
async function holdNextStart(cdp) {
  await evaluate(
    cdp,
    `globalThis.loseEngine = null;
     const post = Worker.prototype.postMessage;
     Worker.prototype.postMessage = function (message, ...rest) {
       if (message?.op !== "start") return Reflect.apply(post, this, [message, ...rest]);
       Worker.prototype.postMessage = post;
       globalThis.goOn = () => Reflect.apply(post, this, [message, ...rest]);
       globalThis.loseEngine = () => {
         this.terminate();
         this.dispatchEvent(new ErrorEvent("error", { message: "lost by the smoke" }));
       };
     };`,
  );
}

/** Follows the stop dialog that is open: every wording it has until it leaves the page. */
async function followStop(cdp) {
  await evaluate(
    cdp,
    `const dialog = document.querySelector('${STOP}');
     const read = () => ${words("dialog")};
     globalThis.followed = { dialog, wordings: new Set([read()]) };
     new MutationObserver(() => followed.wordings.add(read())).observe(dialog, {
       attributes: true, characterData: true, childList: true, subtree: true,
     });`,
  );
}

/** Checks that the followed dialog left with the words it had, and that a dialog of its own then tells the loss. */
async function lossFollows(cdp, before) {
  await waitFor(
    cdp,
    `!followed.dialog.isConnected && !!document.querySelector('${STOP}')`,
    8_000,
    `No dialog told the loss after ${before}`,
  );
  assertEqual(
    await evaluate(
      cdp,
      `return JSON.stringify([followed.wordings.size, ${words(`document.querySelector('${STOP}')`)}]);`,
    ),
    JSON.stringify([1, LOSS]),
    `The wordings of ${before} until it was gone, and the dialog after it`,
  );
}

async function closeStop(cdp) {
  await physicalClick(cdp, `${STOP} [data-session-error-close]`);
  await waitFor(cdp, `!document.querySelector('${STOP}')`);
}

/** Opens the stop dialog from the bell and checks that it holds the copied report. */
async function openReport(cdp, when) {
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
}
