import { createHash } from "node:crypto";

import {
  compileProject,
  type CompileOptions,
  type ProjectSourceFile,
} from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";

// The record of what the generator gives for each program of the version check's set
// (`tools/generated-comparison/version.mjs`, whose header defines the rows), and its files.

/** The set: one `{ files, options }` project per line, sorted by the line's key. */
export const PROGRAMS = "tests/fixtures/generator-version/programs.jsonl";
/** The record: `generator <GENERATOR_VERSION>`, then one row per program. */
export const OUTPUTS = "tests/fixtures/generator-version/outputs.txt";

const digest = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The module's first line names the version (`programModule`); the row leaves it out, as the table's field. */
const VERSION_LINE = /^(\/\/ TeaseScript program(?:, debug form)?\. Generator )\d+\./u;

function formDigest(
  plan: Parameters<typeof generateJavaScript>[0],
  form: "release" | "debug",
): string {
  try {
    const { module, table } = generateJavaScript(plan, form === "debug" ? { form } : {});
    return digest(
      `${module.replace(VERSION_LINE, "$1N.")}\n${JSON.stringify({ ...table, generator: "N" })}`,
    );
  } catch (error) {
    return `error:${digest(error instanceof Error ? `${error.name}: ${error.message}` : String(error))}`;
  }
}

/** `<key> <plan> <release> <debug>` for one line of the set; `none` for a plan the compilation does not give. */
function row(line: string): string {
  // EVIDENCE: each line of the set is `{ files, options }` for `compileProject` (`version.mjs`'s header).
  const { files, options } = JSON.parse(line) as {
    files: ProjectSourceFile[];
    options: CompileOptions;
  };
  const { plan } = compileProject(files, options);
  if (plan === null) return `${digest(line)} none none none`;
  return [
    digest(line),
    digest(JSON.stringify(plan)),
    formDigest(plan, "release"),
    formDigest(plan, "debug"),
  ].join(" ");
}

/** The record's text for the set's text `programs`, under `version`. */
export function outputsText(version: number, programs: string): string {
  const rows = programs
    .split("\n")
    .filter((line) => line !== "")
    .map(row);
  return `generator ${version}\n${rows.join("\n")}\n`;
}
