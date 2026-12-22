// What a stopped browser smoke leaves (#4970): for each page a stop ends on, a screenshot, its DOM, its visible state
// and its last console lines, and the stop itself in `stop.json`, in one failure-artifacts folder of the run
// (`tools/failure-artifacts.mjs`: a queue job's results when `SX_OUT` is set), made at the first stop. Recording never
// throws, so the stop's own error is what the run reports.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { artifactsFolder } from "../failure-artifacts.mjs";
import { withTimeout } from "./driver.mjs";

const TOOL = "player-browser-smoke";
// A page that does not answer still leaves the rest of the record: each read is bounded below the driver's 30 s.
const READ_MS = 10_000;

const STATE = `(() => {
  const describe = (element) => element && {
    tag: element.localName,
    attributes: Object.fromEntries([...element.attributes]
      .filter(({ name }) => ['id', 'role', 'class'].includes(name) || /^(data|aria)-/u.test(name))
      .map(({ name, value }) => [name, value.slice(0, 200)])),
    text: element.textContent.trim().replace(/\\s+/gu, ' ').slice(0, 300),
  };
  return {
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    visibilityState: document.visibilityState,
    msSinceLoad: Math.round(performance.now()),
    activeElement: describe(document.activeElement),
    dialogs: [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')]
      .filter((element) => element.checkVisibility()).map(describe),
    text: document.body?.innerText.slice(0, 20_000) ?? null,
  };
})()`;

let folder;
let pages = 0;

/** The run's folder, made at the first stop; undefined, said so, where it cannot be made. */
function stopFolder() {
  try {
    folder ??= artifactsFolder(TOOL);
  } catch (error) {
    console.error(`${TOOL}: no folder for the stop's record: ${error.message}`);
  }
  return folder;
}

async function read(cdp, expression) {
  const reply = await withTimeout(
    cdp.call("Runtime.evaluate", { expression, returnByValue: true }),
    READ_MS,
    `the page did not answer within ${READ_MS / 1000} s`,
  );
  const details = reply?.result?.exceptionDetails;
  if (details) throw new Error(details.exception?.description ?? details.text);
  return reply?.result?.result?.value;
}

/**
 * Writes `<n>-<label>.png`, `.html` and `.json` for the page `cdp` drives, the label cut to 80 characters in the names
 * and whole in the `.json`; a part the page does not give is named in the `.json`.
 */
export async function recordPage(cdp, label) {
  if (stopFolder() === undefined) return;
  const base = join(folder, `${++pages}-${label.slice(0, 80)}`);
  const record = {
    label,
    recordedAt: new Date().toISOString(),
    console: cdp.consoleTail?.() ?? [],
  };
  const parts = [
    ["state", async () => (record.state = await read(cdp, STATE))],
    [
      "dom",
      async () => writeFile(`${base}.html`, await read(cdp, "document.documentElement.outerHTML")),
    ],
    [
      "screenshot",
      async () => {
        const reply = await withTimeout(
          cdp.call("Page.captureScreenshot", { format: "png" }),
          READ_MS,
          `no screenshot within ${READ_MS / 1000} s`,
        );
        const data = reply?.result?.data;
        if (typeof data !== "string") throw new Error(JSON.stringify(reply?.error ?? reply));
        await writeFile(`${base}.png`, Buffer.from(data, "base64"));
      },
    ],
  ];
  for (const [part, take] of parts)
    try {
      await take();
    } catch (error) {
      (record.missing ??= {})[part] = String(error?.message ?? error);
    }
  try {
    await writeFile(`${base}.json`, `${JSON.stringify(record, null, 2)}\n`);
  } catch (error) {
    console.error(`${TOOL}: the stop's record of ${label} was not written: ${error.message}`);
  }
}

/** Runs `run`; when it throws, records the page `cdp` drives as `label` before the caller closes it, then rethrows. */
export async function recordingStops(cdp, label, run) {
  try {
    return await run();
  } catch (error) {
    await recordPage(cdp, label);
    throw error;
  }
}

/**
 * Runs `run`, then `cleanup` however it ended. A failing cleanup fails the call where `run` passed; after `run`'s own
 * error it is printed, and that error stands.
 */
export async function withCleanup(run, cleanup) {
  let value;
  try {
    value = await run();
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      console.error(
        `${TOOL}: the cleanup after the stop failed too: ${cleanupError?.stack ?? cleanupError}`,
      );
    }
    throw error;
  }
  await cleanup();
  return value;
}

/** Writes `stop.json` (`details` and the error) and returns the run's folder. */
export async function writeStop(details, error) {
  if (stopFolder() === undefined) return undefined;
  const file = join(folder, "stop.json");
  const stop = { ...details, error: String(error?.stack ?? error) };
  try {
    await writeFile(file, `${JSON.stringify(stop, null, 2)}\n`);
  } catch (writeError) {
    console.error(`${TOOL}: ${file} was not written: ${writeError.message}`);
  }
  return folder;
}
