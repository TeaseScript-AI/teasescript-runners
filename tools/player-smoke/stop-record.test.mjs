import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordingStops, writeStop } from "./stop-record.mjs";

test("a stop leaves the page's picture and state, and what it could not read, in the job's results", async (t) => {
  const results = mkdtempSync(join(tmpdir(), "stop-record-"));
  t.after(() => rmSync(results, { recursive: true, force: true }));
  process.env.SX_OUT = results;
  const page = {
    async call(method, params) {
      if (method === "Page.captureScreenshot")
        return { result: { data: Buffer.from("picture").toString("base64") } };
      if (params.expression.includes("outerHTML"))
        return { result: { exceptionDetails: { text: "the page lost its document" } } };
      return {
        result: { result: { value: { url: "http://127.0.0.1/player/", readyState: "loading" } } },
      };
    },
    consoleTail: () => ["error: the engine stopped"],
  };
  const stop = new Error("[data-settings-trigger] is not visible and enabled");
  await assert.rejects(
    recordingStops(page, "fresh-profile", async () => {
      throw stop;
    }),
    (error) => error === stop,
  );
  const folder = await writeStop({ scenario: "savedDataImport" }, stop);

  assert.deepEqual(readdirSync(results), [folder.slice(results.length + 1)]);
  assert.equal(readFileSync(join(folder, "1-fresh-profile.png"), "utf8"), "picture");
  const record = JSON.parse(readFileSync(join(folder, "1-fresh-profile.json"), "utf8"));
  assert.deepEqual(
    [record.state.readyState, record.console, record.missing],
    ["loading", ["error: the engine stopped"], { dom: "the page lost its document" }],
  );
  const written = JSON.parse(readFileSync(join(folder, "stop.json"), "utf8"));
  assert.equal(written.scenario, "savedDataImport");
  assert.match(written.error, /is not visible and enabled/u);
});
