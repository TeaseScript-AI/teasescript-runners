/*
 * The file-transfer tests' shared host (`runtime/file-transfers`, `semantic/file-transfer-checks`,
 * `semantic/file-transfer-check-runs`): projects, what a play said, and a clean plan. Who changes it:
 * `docs/ORCHESTRATION.md`, "Repository ownership"; the semantic files use its exports.
 */

import assert from "node:assert/strict";
import { compileProject, type ProjectSourceFile } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { GeneratedEvent } from "../../../src/runtime/chain/session.js";

export function project(main: string, others: Record<string, string> = {}): ProjectSourceFile[] {
  return [
    { path: "main.tease", source: main },
    ...Object.entries(others).map(([path, source]) => ({ path, source })),
  ];
}

export function outputs(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "say"
      ? [event.text]
      : event.kind === "runtimeFailure"
        ? [`failure ${event.code}`]
        : event.kind === "exit"
          ? ["exit"]
          : [],
  );
}

/** The plan of a project whose only diagnostics are the TSV065 warnings of the files in `unstarted`, which nothing starts. */
export function compiled(
  files: readonly ProjectSourceFile[],
  unstarted: readonly string[] = [],
): InstructionPlan {
  const result = compileProject(files);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    unstarted.map((path) => [path, "TSV065"]),
  );
  return result.plan!;
}
