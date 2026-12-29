// The Playroom browser smoke's play of a package by the generator's own output (#3155) on its package address.
import {
  evaluate,
  GENERATED_CODE,
  navigate,
  physicalClick,
  setViewport,
  waitFor,
  waitForKept,
} from "../driver.mjs";

// What `porch` says, read from its files: `greet("guest")` in `helpers.tease`, then `say "Goodbye."`.
const PORCH = ["Welcome to the porch, guest.", "Goodbye."];

/**
 * The test package `porch` (a function of another file, a wait, an image and a blocking sound), which the generator
 * writes whole, played to its end from the build the server makes of its files: on `?package=porch`, then in the
 * development preview (`?package=porch&dev`). Each shows what the package says, and the session each keeps is a save of
 * generated code: each visit starts without the one before's keep (`navigate`), so that the second's is its own.
 */
export async function generatedPackageScenario(cdp, origin) {
  await setViewport(cdp, 1440, 900);
  // The preview's package page offers no Debug either.
  await navigate(cdp, `${origin}/player/?package=porch&dev`);
  await physicalClick(cdp, "[data-settings-trigger]");
  await waitFor(cdp, `!!document.querySelector('[data-player-setting="testing"]')`);
  if (
    await evaluate(
      cdp,
      `return !!document.querySelector('[data-player-setting="debug-menu"], [data-player-setting="debug-export"]')`,
    )
  )
    throw new Error("The preview's package page offers Debug in Settings");
  for (const address of ["?package=porch", "?package=porch&dev"]) {
    const said = await playToEnd(cdp, `${origin}/player/${address}`);
    if (JSON.stringify(said) !== JSON.stringify(PORCH))
      throw new Error(`${address} showed ${JSON.stringify(said)}, not ${JSON.stringify(PORCH)}`);
    await waitForKept(cdp, GENERATED_CODE, "development-package:porch");
  }
}

/** Starts the package at `url` and waits for its end dialog; the transcript's entries then. */
async function playToEnd(cdp, url) {
  await navigate(cdp, url);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  await waitFor(
    cdp,
    `!!document.querySelector('[data-session-end-dialog]') &&
      [...document.querySelectorAll('.transcript-entry')].some((entry) => entry.textContent.includes('Goodbye.'))`,
    20_000,
    `porch did not play to its end on ${url}`,
  );
  return messages(cdp);
}

/** The text of each message the transcript shows, without the speaker's name above a speaker's first message. */
export function messages(cdp) {
  return evaluate(
    cdp,
    `return [...document.querySelectorAll('.transcript-entry [data-slot=bubble]')].map((bubble) => {
      const copy = bubble.cloneNode(true);
      copy.querySelector('[data-slot=message-header]')?.remove();
      return copy.textContent.trim();
    })`,
  );
}
