/** Holds a checker against everything that was written of it beforehand; `USAGE` says how. */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { heldToAnswers } from "./cases/held-to-answers.js";
import { heldToPlays } from "./cases/held-to-plays.js";
import { listedCases } from "./cases/listed.js";
import { playedScripts } from "./cases/played.js";
import type { Checker } from "./checker-type.js";

const USAGE = `node dist/tests/type-core-production/checker/run-cases.js lists|plays CHECKER CASES [OUT [PART/OF]]
  lists    what is told of the cases of the three lists
  plays    the 415 scripts with a written play on their plan, at every choice, live and from a save at every wait
  CHECKER  a module that exports \`checker\` (checker-type.ts)
  CASES    the folder that holds the folders of the cases
  OUT      gets a line for each case that is not simply right
  PART/OF  as 0/4: one script in OF, from the PARTth on
Exit status 1 where a case fails.`;
async function checkerOf(path: string): Promise<Checker> {
  // EVIDENCE: invariant: the caller names a module that exports `checker`; the next line refuses another one.
  const module = (await import(pathToFileURL(resolve(path)).href)) as {
    readonly checker?: Checker;
  };
  if (typeof module.checker !== "function") throw new Error(`${path} exports no \`checker\`.`);
  return module.checker;
}

const [what, checkerPath, home, out, part = "0/1"] = process.argv.slice(2);
const [own, of] = part.split("/").map(Number);
if (checkerPath === undefined || home === undefined || (what !== "lists" && what !== "plays"))
  throw new Error(USAGE);
const isOwn = (_: unknown, i: number): boolean => i % of! === own;
const checker = await checkerOf(checkerPath);
const { table, differences, isFailed } =
  what === "lists"
    ? heldToAnswers(listedCases(home).filter(isOwn), checker)
    : await heldToPlays(playedScripts(home).filter(isOwn), checker);
console.log(table);
if (out === undefined) console.log(differences.join("\n"));
else writeFileSync(out, `${differences.join("\n")}\n`);
process.exitCode = isFailed ? 1 : 0;
