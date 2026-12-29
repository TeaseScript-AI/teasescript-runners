// What a page did while it opened, for the record of one that did not (#5628): the requests of its navigation that
// failed, that a server answered with an error or that are still pending, and its console lines, exceptions and log
// entries (a module script that failed to load is a log entry, not a console message).
import { consoleLine, withTimeout } from "./driver.mjs";

// Each list keeps its first entries; a page that loads hundreds of modules still gives a bounded record.
const KEPT = 20;
const READ_MS = 5_000;

/**
 * Watches the navigation `navigate(params)` makes: its document's requests, and the lines that came once it was the
 * main frame's (`Page.frameNavigated`, the smoke's `Page` domain) or that its requests made. `stop()` tries both
 * disables and throws the first failure; a refused disable leaves its domain on until the connection closes. A watch
 * that cannot start stops so, then throws.
 */
export async function watchOpening(cdp) {
  let watching = false;
  let loader = null;
  let refused = null;
  // The loader of the main frame's document now, as `Page.frameNavigated` last said.
  let shown = null;
  const requests = new Map();
  // Each document's lines, by its loader, the first KEPT of each.
  const lines = new Map();
  const add = (line, of = shown) => {
    if (!watching) return;
    if (!lines.has(of)) lines.set(of, []);
    if (lines.get(of).length < KEPT) lines.get(of).push(line);
  };
  const request = (requestId) => requests.get(requestId) ?? {};
  const listening = [
    cdp.on("Page.frameNavigated", ({ frame }) => {
      if (frame.parentId === undefined) shown = frame.loaderId;
    }),
    cdp.on("Network.requestWillBeSent", ({ requestId, loaderId, request: { url } }) => {
      if (watching) requests.set(requestId, { url: url.slice(0, 300), loaderId });
    }),
    cdp.on("Network.responseReceived", ({ requestId, response }) => {
      request(requestId).status = response.status;
    }),
    cdp.on("Network.loadingFinished", ({ requestId }) => {
      request(requestId).done = true;
    }),
    cdp.on("Network.loadingFailed", ({ requestId, errorText, canceled }) =>
      Object.assign(request(requestId), { done: true, failed: canceled ? "canceled" : errorText }),
    ),
    cdp.on("Log.entryAdded", ({ entry }) =>
      add(
        `${new Date().toISOString()} log ${entry.level} ${entry.source}: ${entry.text.slice(0, 300)}${entry.url ? ` (${entry.url})` : ""}`,
        entry.networkRequestId === undefined ? shown : request(entry.networkRequestId).loaderId,
      ),
    ),
    cdp.on("Runtime.consoleAPICalled", (params) => add(consoleLine(params))),
    cdp.on("Runtime.exceptionThrown", (params) => add(consoleLine(params))),
  ];
  const stop = async () => {
    for (const unlisten of listening) unlisten();
    const ends = await Promise.allSettled([cdp.call("Log.disable"), cdp.call("Network.disable")]);
    const failure = ends.find(({ status }) => status === "rejected");
    if (failure !== undefined) throw failure.reason;
  };
  try {
    await cdp.call("Network.enable");
    await cdp.call("Log.enable");
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
  const ofNavigation = () => [...requests.values()].filter((each) => each.loaderId === loader);
  const listed = (keep, shape) => ofNavigation().filter(keep).slice(0, KEPT).map(shape);
  return {
    async navigate(params) {
      watching = true;
      const reply = await cdp.call("Page.navigate", params);
      loader = reply?.result?.loaderId ?? null;
      refused = reply?.result?.errorText ?? null;
      return reply;
    },
    async record(expression) {
      let page;
      try {
        page = await withTimeout(
          cdp.call("Runtime.evaluate", { expression, returnByValue: true }),
          READ_MS,
          `the page did not answer within ${READ_MS / 1000} s`,
        ).then((reply) => reply?.result?.result?.value ?? reply?.result?.exceptionDetails?.text);
      } catch (error) {
        page = String(error?.message ?? error);
      }
      return {
        page,
        navigation: refused ?? "made",
        requests: ofNavigation().length,
        failed: listed(
          (each) => each.failed !== undefined,
          ({ url, failed, status }) => ({ url, failed, status }),
        ),
        errors: listed(
          (each) => each.failed === undefined && each.status >= 400,
          ({ url, status }) => ({ url, status }),
        ),
        pending: listed(
          (each) => each.done !== true,
          ({ url, status }) => ({ url, status }),
        ),
        console: lines.get(loader) ?? [],
      };
    },
    stop,
  };
}
