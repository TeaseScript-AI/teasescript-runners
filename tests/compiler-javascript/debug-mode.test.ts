import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { loadBuild, type ProgramFunction } from "../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../src/runtime/entries/library.js";
import { compiled } from "./literals.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A read of `debugMode` (V30 §38) is `rt.debugMode()`, written where it is evaluated: one call for each read the play
// evaluates, none for a read it skips.

/**
 * `source` played on generated code with `rt.debugMode` counted: run, the switch set to `true` at the first stop, then
 * the scene times `observe`. What it said, and how many reads it made.
 */
async function counted(source: string, observe: readonly number[]) {
  const plan = compiled(source);
  assert.ok(plan !== null, source);
  const { module, table } = generateJavaScript(plan);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the module's one export is `program(rt)` (`PROGRAM_HEAD`), which gives the program's parts.
  const program = imported.default as ProgramFunction<GeneratedLibrary>;
  let reads = 0;
  const build = loadBuild<GeneratedLibrary>(plan, table, (rt) =>
    program({
      ...rt,
      debugMode: () => {
        reads += 1;
        return rt.debugMode();
      },
    }),
  );
  const session = createFreshGeneratedSession(build, { seed: 7 });
  const events = [...session.run().events];
  assert.deepEqual(session.setDebugMode(true).outcome, { kind: "set", enabled: true }, source);
  for (const atMs of observe)
    events.push(...session.observeTime(atMs).events, ...session.run().events);
  const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  return { said, reads };
}

const LATER = "function later {\n  wait 1 s\n  return debugMode\n}\n";
const gate = (gives: string) => `function gate {\n  wait 1 s\n  return ${gives}\n}\n`;
const choose = (condition: string) =>
  `if ${condition} {\n  say "taken", instant\n} else {\n  say "skipped", instant\n}\nexit`;

test("each read of debugMode a play evaluates is one call of rt.debugMode where it stands, and a read it skips is none", async () => {
  // Each row: its source, the scene times after the switch, what it says, and the reads evaluated.
  const rows: readonly (readonly [string, readonly number[], readonly string[], number])[] = [
    [
      `${LATER}let pair = [debugMode, later()]\nsay "\${pair[0]} \${pair[1]}", instant\nexit`,
      [1000],
      ["false true"],
      2,
    ],
    [
      `${LATER}say "\${debugMode} \${later()} \${debugMode}", instant\nexit`,
      [1000],
      ["false true true"],
      3,
    ],
    [gate("true") + choose("gate() and debugMode"), [1000], ["taken"], 1],
    [gate("false") + choose("gate() and debugMode"), [1000], ["skipped"], 0],
    [
      gate("true") + choose("debugMode and gate()").replace("exit", "wait 2 s\nexit"),
      [1000],
      ["skipped"],
      1,
    ],
    [
      `${gate("true")}function f(first, on = debugMode) {\n  return on\n}\nsay f(gate()), instant\nexit`,
      [1000],
      ["true"],
      1,
    ],
    [
      `${gate("true")}function f(first, on = debugMode) {\n  return on\n}\nsay f(gate(), false), instant\nexit`,
      [1000],
      ["false"],
      0,
    ],
    [
      `${gate("4")}let xs = [false]\nsay xs.get(gate(), default: debugMode), instant\nexit`,
      [1000],
      ["true"],
      1,
    ],
    [
      `${gate("0")}let xs = [false]\nsay xs.get(gate(), default: debugMode), instant\nexit`,
      [1000],
      ["false"],
      0,
    ],
  ];
  for (const [source, observe, said, reads] of rows) {
    const played = await counted(source, observe);
    assert.deepEqual(played.said, said, source);
    assert.equal(played.reads, reads, source);
  }
});
