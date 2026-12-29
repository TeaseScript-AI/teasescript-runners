// long-comment -- contract: the mode's guards, its sources file, what it prints and the lists its test holds
// `probe.mjs --promises [--tree FOLDER] [--part I/N] SOURCES.json`: compiles each source and holds the two sides of each
// run-time check together, from the published warning to the generated game. It plays nothing.
//
// 1. A promise and its check: `judge.mjs`, whose header gives the verdicts and what it does not see.
// 2. The hand-over to the lowering: every entry of the check maps is asked for (`UNASKED`: one that is not).
// 3. The hand-over to the game: every check has a place of its own in the generated module (`NOT IN THE GAME`: one that
//    has none; `OTHER IN THE GAME`: one whose path or type is not the plan's; `UNREAD IN THE GAME`: one that stands
//    outside the module's pool of constants, or in a pool this cannot read; `NO GAME`: a plan the generator refuses).
//    Not a typed load's, whose plan holds its type and no place. Not seen: a check lost in one of two copies of its
//    code; of a chosen check (`chosenChecks`), the last of its branches missing, even in a single copy, the final stop
//    for a value of any other kind among them; and two writes through constants (`constantWrites`) that have each
//    other's entry in the game.
//
// SOURCES.json is a list of `{ "name", "source" | "files": [{ "path", "source" }], "globals"?, "builtins"? }`; without
// `globals`, every name the compiler does not know is declared a host global. `--part I/N` takes every Nth of them, from
// the Ith (from 0), and `--tree` compiles with the built tree there. It prints how many sources gave a plan, then a line
// per verdict and group: `VERDICT | GROUP | N in M sources: the shortest`. Exit status: 0 once printed, 2 usage.
//
// The test (`tests/type-core/type-core-promises.test.ts`) runs `tests/fixtures/promises/witnesses.json`, one short
// source per group, and holds the breaks to `known.tsv` beside it, which may only shrink; and it plants each change that
// can break a pair in each table of checks, so a new table needs its row there. A change of a check or its warning runs a
// wide sources file here at its base and its head, which reaches more forms than the test.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { builtModule } from "../tree.mjs";
import { broken, pairReader } from "./pairs.mjs";

const USAGE =
  "Usage: pnpm run probe --promises [--tree <folder>] [--part I/N] <sources.json>\n(its form: tools/probe/promises/command.mjs' header)";

/** The mode: prints what the sources of a file give; its exit status. */
export async function promisesCommand(args) {
  let tree = fileURLToPath(new URL("../../../", import.meta.url));
  let [part, parts] = [0, 1];
  const files = [];
  for (let at = 0; at < args.length; at += 1) {
    if (args[at] === "--tree") tree = resolve(args[(at += 1)] ?? "");
    else if (args[at] === "--part")
      [part, parts] =
        /^(\d+)\/(\d+)$/
          .exec(args[(at += 1)])
          ?.slice(1)
          .map(Number) ?? [];
    else files.push(args[at]);
  }
  const isPart = Number.isInteger(part) && Number.isInteger(parts) && part >= 0 && part < parts;
  if (files.length !== 1 || files[0].startsWith("--") || !isPart) {
    console.error(USAGE);
    return 2;
  }
  let sources;
  try {
    sources = JSON.parse(readFileSync(files[0], "utf8")).filter((_, at) => at % parts === part);
  } catch (error) {
    console.error(`Cannot read ${files[0]}: ${error.message}`);
    return 2;
  }
  const built = (path) => builtModule(join(tree, "dist/src"), path);
  const [{ compileProjectWithBackend }, { CORE_BACKEND, CandidateOutsideSlice }, generator] =
    await Promise.all([
      built("compiler.js"),
      built("type-inference/core/backend.js"),
      built("compiler/javascript/generate.js"),
    ]);
  const pairsOf = pairReader({
    compileProjectWithBackend,
    CORE_BACKEND,
    CandidateOutsideSlice,
    generateJavaScript: generator.generateJavaScript,
  });

  const groups = new Map();
  let planned = 0;
  let withBreak = 0;
  for (const source of sources) {
    const finds = pairsOf(source);
    if (finds === null) continue;
    planned += 1;
    if (finds.some(broken)) withBreak += 1;
    const size =
      source.source?.length ?? source.files.reduce((sum, file) => sum + file.source.length, 0);
    const seen = new Set();
    for (const { verdict, group, line } of finds) {
      const name = `${verdict} | ${group}`;
      const held = groups.get(name) ?? { finds: 0, sources: 0, size: Infinity, shortest: "" };
      held.finds += 1;
      if (!seen.has(name)) held.sources += 1;
      seen.add(name);
      if (size < held.size) Object.assign(held, { size, shortest: `${source.name}, line ${line}` });
      groups.set(name, held);
    }
  }
  console.log(`${sources.length} read, ${planned} plans, ${withBreak} with a break`);
  for (const [name, held] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1)))
    console.log(`${name} | ${held.finds} in ${held.sources} sources: ${held.shortest}`);
  return 0;
}
