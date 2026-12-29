import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The browser smoke does not run in CI, so this keeps its list of refused scenarios true there (#5787): a pull request
// that lifts a refusal removes the smoke's entries with the tests'.

type Refusal = (script: string) => Promise<string | null>;
const tool = (path: string) => pathToFileURL(resolve(process.cwd(), path)).href;

test("every script the browser smoke's refusal list names is still refused, as the smoke compiles it", async () => {
  // EVIDENCE: tools/player-smoke/core-refusals.mjs exports `staleEntriesText`, which takes a refusal function.
  const { staleEntriesText } = (await import(tool("tools/player-smoke/core-refusals.mjs"))) as {
    staleEntriesText: (refusal: Refusal) => Promise<string | null>;
  };
  // EVIDENCE: tools/player-smoke/script-refusal.mjs exports `scriptRefusal`, the refusal function the smoke calls.
  const { scriptRefusal } = (await import(tool("tools/player-smoke/script-refusal.mjs"))) as {
    scriptRefusal: Refusal;
  };
  const stale = await staleEntriesText(scriptRefusal);
  if (stale !== null) assert.fail(stale);
});
