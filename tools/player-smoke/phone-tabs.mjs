// The tabs of the test phone's Chrome, over the DevTools that `phone-run.mjs` forwards to 127.0.0.1:9222. A tab that
// uses an `adb reverse` is closed before that reverse is removed: a connection the phone still opens to a removed port
// ends the host's adb server (adb 34.0.5: `handle_packet disallowed connect to tcp:PORT`), and with it every agent's
// connection to the phone (#9200).
const DEVTOOLS = "http://127.0.0.1:9222";
/** How long DevTools may take to answer, and the closed tabs to be gone. */
const PATIENCE = 5000;

const ask = (path) => fetch(`${DEVTOOLS}${path}`, { signal: AbortSignal.timeout(PATIENCE) });

/** Chrome's open tabs, as DevTools lists them (`id`, `url`). */
export async function chromePages() {
  const list = await (await ask("/json/list")).json();
  return list.filter((target) => target.type === "page");
}

/**
 * Closes each tab `isLeft` holds for, one that opens meanwhile too, and resolves with their addresses once Chrome lists
 * none; throws where one stays or DevTools does not answer.
 */
export async function closePages(isLeft) {
  const closed = new Map();
  const deadline = Date.now() + PATIENCE;
  for (;;) {
    const open = (await chromePages()).filter(isLeft);
    if (open.length === 0) return [...closed.values()];
    if (Date.now() > deadline) throw new Error(`${open.length} tabs did not close`);
    for (const { id, url } of open) {
      closed.set(id, url);
      await (await ask(`/json/close/${id}`)).text();
    }
    await new Promise((done) => setTimeout(done, 100));
  }
}
