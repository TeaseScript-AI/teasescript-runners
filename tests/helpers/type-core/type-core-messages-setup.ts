// The message tests' shared setup (tests/type-core/messages/): a project of one file, its reported diagnostics, and two
// sentences' words.

import { compileProject } from "../../../src/compiler.js";
import type { SourceFile } from "../type-core-analysis.js";

export function reported(files: readonly SourceFile[]) {
  const sources = new Map(files.map(({ path, source }) => [path, source]));
  const { diagnostics } = compileProject(files, { globals: ["hostValue"] });
  return diagnostics.map(({ severity, code, path, span, message }) => ({
    error: severity === "error",
    code,
    site: sources.get(path)!.slice(span.start.offset, span.end.offset),
    message,
  }));
}

export const main = (source: string): SourceFile[] => [{ path: "main.tease", source }];

export const STOPS = "If it is, the Tease stops with an error at this line.";
export const OUTSIDE = (name: string): string =>
  `'${name}' comes from outside the script, so its type is known only when the script runs.`;
