import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import baseTest from "node:test";
import { pathToFileURL } from "node:url";

import { GENERATOR_VERSION } from "../../src/compiler/javascript/model.js";
import { OUTPUTS, outputsText, PROGRAMS } from "../helpers/generated-play/generator-outputs.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The same plan, with the statement positions its compilation recorded, form and generator version give the same module
// (ADR 0028 point 1): the record of what the generator gives for the version check's set (#3294) is this build's.

test("the generator gives each program of the version check's set what the record holds, under GENERATOR_VERSION", async () => {
  const recorded = readFileSync(OUTPUTS, "utf8").split("\n");
  const given = outputsText(GENERATOR_VERSION, readFileSync(PROGRAMS, "utf8")).split("\n");
  const differing = given.filter((line, index) => line !== recorded[index]);
  if (differing.length === 0 && given.length === recorded.length) return;
  // EVIDENCE: tools/generated-comparison/version.mjs exports `RENEW`, the commands that renew the record, and a note.
  const { RENEW, RENEW_NOTE } = (await import(
    pathToFileURL(resolve(process.cwd(), "tools/generated-comparison/version.mjs")).href
  )) as { RENEW: string; RENEW_NOTE: string };
  assert.fail(
    `${OUTPUTS} differs from what this build gives in ${differing.length} lines, as ${differing.slice(0, 3).join("; ")}. ` +
      "Where the generator's output for an unchanged plan changed, move GENERATOR_VERSION first. Then renew the record " +
      "(the header of tools/generated-comparison/version.mjs says how a program of a form the set lacks is added; " +
      `${RENEW_NOTE}):\n${RENEW}`,
  );
});
