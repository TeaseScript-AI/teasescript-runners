// The Playroom browser smoke's form of choices (`tests/fixtures/packages/form-choice-list`, #9554), taking the driver's
// `cdp`, at a phone's size: the list that a field with more than two options opens out of its button.
import {
  clickLabelled,
  evaluate,
  insertText,
  key,
  navigate,
  physicalClick,
  physicalClickOn,
  pressEscape,
  pressSpace,
  setViewport,
  value,
  waitFor,
} from "../driver.mjs";
import { layoutWindow } from "../layout-shift.mjs";

const button = (id) => `[data-form-field="${id}"]`;
const OPTIONS = "[...document.querySelectorAll('.choice-list button')]";
const shows = (id, option) =>
  `document.querySelector('${button(id)}').innerText.replace(/\\s+/gu, ' ').includes(': ${option}')`;
// The words of the ticked options, without the digit a keyboard player sees beside each.
const ticked = (option) =>
  `String(${OPTIONS}.filter((one) => one.ariaPressed === 'true').map((one) => one.innerText.trim().split(/\\s/u)[0])) === '${option}'`;
const OPEN = `${OPTIONS}.length > 0`;
const CLOSED = `${OPTIONS}.length === 0`;

/** Presses `id` and waits for `reached`, with every button of the form where it was. */
const press = (cdp, id, name, reached) =>
  layoutWindow(cdp, {
    name,
    stay: [...["pace", "guide", "name", "stop"].map(button), "[data-form-actions] button"],
    action: () => physicalClick(cdp, button(id)),
    reached: { reached },
  });

export async function formChoiceListScenario(cdp, origin) {
  try {
    await setViewport(cdp, 360, 667);
    await navigate(cdp, `${origin}/player/?package=form-choice-list`);
    await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
    await physicalClick(cdp, "[data-session-start]");
    await waitFor(cdp, `!!document.querySelector('${button("stop")}')`, 15_000, "No form");

    await press(
      cdp,
      "stop",
      "Stop opens its list",
      `${ticked("Harbour")} && ${OPTIONS}.length === 10`,
    );
    await evaluate(
      cdp,
      `return Promise.all(document.querySelector('.choice-list').getAnimations().map((one) => one.finished)).then(() => 0);`,
    );
    const covered = await value(
      cdp,
      `[...${OPTIONS}, document.querySelector('${button("stop")}')]
        .filter((one) => {
          const { left, right, top, bottom } = one.getBoundingClientRect();
          const [x, y] = [(left + right) / 2, (top + bottom) / 2];
          return [[left + 2, y], [right - 2, y], [x, top + 2], [x, bottom - 2]].some((at) => !one.contains(document.elementFromPoint(...at)));
        })
        .map((one) => one.innerText.trim())`,
    );
    if (covered.length > 0) throw new Error(`The open list cuts off or covers ${String(covered)}`);
    await press(
      cdp,
      "stop",
      "Stop's second press takes the next option",
      `${shows("stop", "Garden")} && ${ticked("Garden")}`,
    );
    await physicalClickOn(cdp, `${OPTIONS}.at(-2)`, "Bridge");
    await waitFor(cdp, `${CLOSED} && ${shows("stop", "Bridge")}`, 8_000, "Bridge was not chosen");
    // A step after a choice: the button and the tick go on from it, and OK below sends what they show.
    await press(cdp, "stop", "Stop opens its list again", ticked("Bridge"));
    await press(
      cdp,
      "stop",
      "A press after a choice takes the option after it",
      `${shows("stop", "Tower")} && ${ticked("Tower")}`,
    );
    await pressEscape(cdp);
    await waitFor(cdp, CLOSED, 8_000, "Escape did not close the list of ten");

    await press(cdp, "guide", "A field of two options needs one press", shows("guide", "Off"));
    if (await value(cdp, OPEN)) throw new Error("A field of two options opened a list");

    // A typed name, then one press on a choice: the name's commit takes neither the text nor the list.
    await physicalClick(cdp, button("name"));
    await waitFor(cdp, "!!document.querySelector('[data-editing]')", 8_000, "Name did not open");
    await insertText(cdp, "Grace");
    await physicalClick(cdp, button("pace"));
    await waitFor(
      cdp,
      `${shows("name", "Grace")} && !document.querySelector('[data-editing]')`,
      8_000,
      "The name typed before the list opened was not kept",
    );
    await evaluate(
      cdp,
      "return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(0))));",
    );
    if (!(await value(cdp, `${ticked("Slow")} && ${shows("pace", "Slow")}`)))
      throw new Error("The list did not stay open once the name was kept");

    await pressEscape(cdp);
    await waitFor(cdp, CLOSED, 8_000, "Escape did not close the list");
    const onPace = `document.activeElement === document.querySelector('${button("pace")}')`;
    if (!(await value(cdp, onPace)))
      throw new Error("Escape left the field's button without focus");
    await pressSpace(cdp);
    await waitFor(cdp, OPEN, 8_000, "Space did not open the list");
    await pressSpace(cdp);
    await waitFor(cdp, ticked("Steady"), 8_000, "Space did not take the next option");
    await key(cdp, "ArrowDown");
    await key(cdp, "ArrowDown");
    await waitFor(
      cdp,
      `document.activeElement === ${OPTIONS}[2]`,
      8_000,
      "The arrows did not move from the ticked option to the next",
    );
    await pressSpace(cdp);
    await waitFor(cdp, `${CLOSED} && ${shows("pace", "Fast")}`, 8_000, "Fast was not chosen");
    await pressSpace(cdp);
    await waitFor(cdp, OPEN, 8_000, "Space did not open the list again");
    await cdp.call("Input.dispatchKeyEvent", { type: "keyDown", key: "2", code: "Digit2" });
    await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key: "2", code: "Digit2" });
    await waitFor(cdp, `${CLOSED} && ${shows("pace", "Steady")}`, 8_000, "2 did not choose");

    await clickLabelled(cdp, "OK", "[data-form-actions] button");
    await waitFor(
      cdp,
      "document.body.innerText.includes('Steady, Off, Grace, Tower')",
      8_000,
      "The script did not get the answers chosen",
    );
  } finally {
    await cdp.call("Emulation.clearDeviceMetricsOverride");
  }
}
