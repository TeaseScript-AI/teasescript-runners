import assert from "node:assert/strict";
import { test } from "node:test";
import { watchOpening } from "./page-opening.mjs";

/** A DevTools connection whose calls `answer(method)` answers and whose events the test sends. */
function fakeConnection(answer = async () => ({})) {
  const listeners = new Map();
  return {
    calls: [],
    call(method, params) {
      this.calls.push(method);
      return answer(method, params);
    },
    on(method, listener) {
      listeners.set(method, listener);
      return () => listeners.delete(method);
    },
    emit(method, params) {
      listeners.get(method)?.(params);
    },
    listening: () => listeners.size,
  };
}

test("an opening's record names its own document's failed, refused and pending requests, its console and the page's state (#5628)", async () => {
  const cdp = fakeConnection(async (method) =>
    method === "Page.navigate"
      ? { result: { loaderId: "new" } }
      : method === "Runtime.evaluate"
        ? { result: { result: { value: { evaluated: false } } } }
        : {},
  );
  const opening = await watchOpening(cdp);
  const log = (text) =>
    cdp.emit("Log.entryAdded", { entry: { level: "error", source: "network", text } });
  const sent = (requestId, url, loaderId = "new") =>
    cdp.emit("Network.requestWillBeSent", { requestId, loaderId, request: { url } });
  log("the previous page's entry, replayed by Log.enable");
  await opening.navigate({ url: "/player/transcript-moves.html" });
  cdp.emit("Runtime.consoleAPICalled", {
    type: "warning",
    args: [{ value: "the previous page, unloading" }],
  });
  sent("0", "/the-previous-page.js", "old");
  sent("1", "/player/transcript-moves.html");
  cdp.emit("Page.frameNavigated", { frame: { id: "main", loaderId: "new" } });
  cdp.emit("Network.responseReceived", { requestId: "1", response: { status: 200 } });
  cdp.emit("Network.loadingFinished", { requestId: "1" });
  sent("2", "/node_modules/.vite/deps/vue.js");
  cdp.emit("Network.responseReceived", { requestId: "2", response: { status: 404 } });
  cdp.emit("Network.loadingFinished", { requestId: "2" });
  sent("3", "/src/style.css");
  cdp.emit("Network.responseReceived", { requestId: "3", response: { status: 500 } });
  cdp.emit("Network.loadingFailed", { requestId: "3", errorText: "net::ERR_ABORTED" });
  sent("4", "/src/transcript/Transcript.vue");
  log("Failed to load resource");
  cdp.emit("Runtime.exceptionThrown", { exceptionDetails: { text: "Uncaught Error: no mount" } });
  const record = await opening.record("state");
  assert.deepEqual(
    { ...record, console: record.console.map((line) => line.replace(/^\S+ /u, "")) },
    {
      page: { evaluated: false },
      navigation: "made",
      requests: 4,
      failed: [{ url: "/src/style.css", failed: "net::ERR_ABORTED", status: 500 }],
      errors: [{ url: "/node_modules/.vite/deps/vue.js", status: 404 }],
      pending: [{ url: "/src/transcript/Transcript.vue", status: undefined }],
      console: [
        "log error network: Failed to load resource",
        "exception: Uncaught Error: no mount",
      ],
    },
  );
  await opening.stop();
  assert.equal(cdp.listening(), 0);
  assert.deepEqual(new Set(cdp.calls.slice(-2)), new Set(["Log.disable", "Network.disable"]));
});

test("an opening's watch that cannot start or stop undoes what it began and keeps the first failure (#5628)", async () => {
  const refused = (name) => async (method) => {
    if (method === name) throw new Error(`${name} refused`);
    return {};
  };
  const unstarted = fakeConnection(refused("Log.enable"));
  await assert.rejects(watchOpening(unstarted), /^Error: Log\.enable refused$/u);
  assert.equal(unstarted.listening(), 0);
  assert.ok(unstarted.calls.includes("Network.disable"));
  const unstopped = fakeConnection(refused("Log.disable"));
  const opening = await watchOpening(unstopped);
  await assert.rejects(opening.stop(), /^Error: Log\.disable refused$/u);
  assert.equal(unstopped.listening(), 0);
  assert.ok(unstopped.calls.includes("Network.disable"));
});
