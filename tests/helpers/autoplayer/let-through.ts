// Plays a script as if the compiler had let a wrong value through: each 4242 of it is a text once its program runs, and
// each 4243 is 1.5. A text of the program can quote the line, so one in a text stays.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { pathToFileURL } from "node:url";

import { readEarlier } from "../../../autoplayer/earlier.js";
import { loadScript, type Script } from "../../../autoplayer/engine.js";
import { type Report, reportOf } from "../../../autoplayer/report.js";
import { Search } from "../../../autoplayer/search.js";
import { type Play, playsOf } from "./looks.js";
import { wrongWays } from "./ways.js";

const root = mkdtempSync(join(tmpdir(), "let-through-"));
after(() => rmSync(root, { recursive: true }));

const hooks = registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.startsWith(pathToFileURL(root).href)) return loaded;
    const { source: given } = loaded;
    const text = typeof given === "string" ? given : new TextDecoder().decode(given);
    const source = text.replaceAll(/"(?:[^"\\]|\\.)*"|\b424[23]\b/gu, (found) =>
      found === "4242" ? '"let through"' : found === "4243" ? "1.5" : found,
    );
    return { ...loaded, source };
  },
});
after(() => hooks.deregister());

/**
 * Plays `source`, a script or the files of a package by their paths, for `steps` steps, without the watch `off`, and
 * first what the report `earlier` found; holds that each way the report tells leads where it says.
 */
export async function played(...given: Parameters<typeof playedIn>): Promise<Report> {
  return (await playedIn(...given)).report;
}

export async function playedIn(
  source: string | Readonly<Record<string, string>>,
  steps = 60,
  { off = "", earlier }: { readonly off?: string; readonly earlier?: Report } = {},
): Promise<{ readonly script: Script; readonly report: Report; readonly plays: readonly Play[] }> {
  const [folder, out] = [
    join(mkdtempSync(join(root, "script-")), "main"),
    mkdtempSync(join(root, "reports-")),
  ];
  // An earlier report is known by the name of what it played.
  mkdirSync(folder);
  const files = typeof source === "string" ? { "main.tease": source } : source;
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  if (earlier !== undefined)
    writeFileSync(join(out, `${earlier.name}.json`), JSON.stringify(earlier));
  const path = typeof source === "string" ? join(folder, "main.tease") : folder;
  const script = await loadScript(path, join(root, "cache"));
  const search = new Search(script, {
    seconds: 30,
    steps,
    seed: 1,
    patience: 20_000,
    off: new Set([off]),
    earlier: readEarlier([out], script.name, script.wording),
  });
  const { result: report, plays } = playsOf(script, () => {
    search.run();
    return reportOf(search);
  });
  const sources = earlier === undefined ? [] : [earlier];
  assert.deepEqual(wrongWays(report, script, sources, plays), []);
  return { script, report, plays };
}
