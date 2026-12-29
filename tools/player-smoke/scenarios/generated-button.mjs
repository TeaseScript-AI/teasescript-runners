import {
  GENERATED_CODE,
  navigate,
  physicalClick,
  setViewport,
  waitFor,
  waitForKept,
} from "../driver.mjs";
import { messages } from "./generated-package.mjs";

const ADD = '[data-permanent-button="1"]';
const said = (text) =>
  `[...document.querySelectorAll('.transcript-entry')].some((entry) => entry.textContent.includes(${JSON.stringify(text)}))`;
const inactive = `document.querySelector(${JSON.stringify(ADD)})?.getAttribute('aria-disabled') === 'true'`;

// What `button-press` says with `Add` pressed once, read from its `main.tease`.
const SAID = ["shown", "click 1", "after wait 1", "n 1", "removed"];

/**
 * The test package `button-press` (button `Add`: `click 1`, a second's wait, `after wait 1`) played on
 * `?package=button-press` from the server's generated build (the route `playground-published-script.test.ts`
 * checks): `Add` is pressed, inactive while its block waits and active after, the transcript is what the package
 * says, and the session kept is a save of generated code.
 */
export async function generatedButtonScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  const said = await pressAndPlay(cdp, `${origin}/player/?package=button-press`);
  if (JSON.stringify(said) !== JSON.stringify(SAID))
    throw new Error(`button-press showed ${JSON.stringify(said)}, not ${JSON.stringify(SAID)}`);
  await waitForKept(cdp, GENERATED_CODE, "development-package:button-press");
}

async function pressAndPlay(cdp, url) {
  await navigate(cdp, url);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(cdp, `${said("shown")} && !!document.querySelector(${JSON.stringify(ADD)})`);
  await physicalClick(cdp, ADD);
  await waitFor(
    cdp,
    `${said("click 1")} && ${inactive}`,
    8_000,
    `Add was not pressed and inactive on ${url}`,
  );
  await waitFor(
    cdp,
    `${said("after wait 1")} && !!document.querySelector(${JSON.stringify(ADD)}) && !(${inactive})`,
    8_000,
    `Add was not active again on ${url}`,
  );
  await waitFor(
    cdp,
    `!!document.querySelector('[data-session-end-dialog]') && ${said("removed")}`,
    20_000,
    `${url} did not play to its end`,
  );
  return messages(cdp);
}
