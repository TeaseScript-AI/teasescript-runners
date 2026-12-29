// The version check's set held against its record, in PARTS test files so that its compiles run side by side (#7283).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { GENERATOR_VERSION } from "../../src/compiler/javascript/model.js";
import { OUTPUTS, outputsText, PROGRAMS } from "../helpers/generated-play/generator-outputs.js";

const PARTS = 3;

/**
 * Whether this build gives every PARTS-th program of the set, from the `part`-th on, what the record holds: the same
 * plan, with the statement positions its compilation recorded, form and generator version give the same module (ADR 0028
 * point 1, #3294). Each part also holds that the record has one row for each program of the whole set.
 */
export async function holdsPart(part: 1 | 2 | 3): Promise<void> {
  const inPart = (_: string, index: number): boolean => index % PARTS === part - 1;
  const programs = readFileSync(PROGRAMS, "utf8")
    .split("\n")
    .filter((line) => line !== "");
  const [version, ...rows] = readFileSync(OUTPUTS, "utf8").split("\n");
  const end = rows.pop();
  const recorded = [version, ...rows.filter(inPart), end];
  const given = outputsText(GENERATOR_VERSION, programs.filter(inPart).join("\n")).split("\n");
  const differing = given.filter((line, index) => line !== recorded[index]);
  if (differing.length === 0 && rows.length === programs.length) return;
  // EVIDENCE: tools/generated-comparison/version.mjs exports `RENEW`, the commands that renew the record, and a note.
  const { RENEW, RENEW_NOTE } = (await import(
    pathToFileURL(resolve(process.cwd(), "tools/generated-comparison/version.mjs")).href
  )) as { RENEW: string; RENEW_NOTE: string };
  assert.fail(
    `${OUTPUTS} differs from what this build gives in ${differing.length} lines, as ${differing.slice(0, 3).join("; ")}, ` +
      `and holds ${rows.length} rows for ${programs.length} programs. ` +
      "Where the generator's output for an unchanged plan changed, move GENERATOR_VERSION first. Then renew the record " +
      "(the header of tools/generated-comparison/version.mjs says how a program of a form the set lacks is added; " +
      `${RENEW_NOTE}):\n${RENEW}`,
  );
}
