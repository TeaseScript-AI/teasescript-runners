/**
 * Holds a checker against everything that was written of it beforehand.
 *
 *   node dist/tests/type-core-production/checker/run-cases.js lists CHECKER CASES [OUT]
 *
 * CHECKER is a module that exports `checker` (`checker-type.ts`), CASES the folder that holds the folders of the lists.
 * OUT gets a line for each case that is not simply right. Exit status 1 where a case fails.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { heldToAnswers } from "./cases/held-to-answers.js";
import { listedCases } from "./cases/listed.js";
import type { Checker } from "./checker-type.js";

async function checkerOf(path: string): Promise<Checker> {
  // EVIDENCE: invariant: the caller names a module that exports `checker`; the next line refuses another one.
  const module = (await import(pathToFileURL(resolve(path)).href)) as {
    readonly checker?: Checker;
  };
  if (typeof module.checker !== "function") throw new Error(`${path} exports no \`checker\`.`);
  return module.checker;
}

const [what, checkerPath, home, out] = process.argv.slice(2);
if (what !== "lists" || checkerPath === undefined || home === undefined)
  throw new Error("usage: run-cases.js lists CHECKER CASES [OUT]");
const { table, differences, isFailed } = heldToAnswers(
  listedCases(home),
  await checkerOf(checkerPath),
);
console.log(table);
if (out === undefined) console.log(differences.join("\n"));
else writeFileSync(out, `${differences.join("\n")}\n`);
process.exitCode = isFailed ? 1 : 0;
