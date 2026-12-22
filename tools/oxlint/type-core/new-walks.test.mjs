import assert from "node:assert/strict";
import test from "node:test";
import { Project, ts } from "ts-morph";

import { newWalksList, walksOf } from "./new-walks.mjs";

const ARRIVALS = "src/type-inference/core/invocations/arrivals.ts";

/** `reacher` stands; `inventory` and `#rows` are the change's, a second walk over each function's calls. */
const SOURCE = `export interface Arrival {
  readonly caller: number | null;
}

export abstract class Arrivals {
  public abstract callsOf(fn: number): readonly Arrival[];

  public reacher(fn: number): number {
    let reached = 0;
    for (const arrival of this.callsOf(fn)) if (arrival.caller !== null) reached += 1;
    return reached;
  }

  public inventory(fn: number): number {
    return this.#rows(fn).length;
  }

  #rows(fn: number): Arrival[] {
    const rows: Arrival[] = [];
    const calls = this.callsOf(fn);
    for (const arrival of calls) rows.push(arrival);
    return rows;
  }
}
`;

test("a second walk the change adds is listed beside the walk over the same structure that stands", () => {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      strict: true,
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      lib: ["lib.es2023.d.ts"],
    },
  });
  project.createSourceFile(`/repo/${ARRIVALS}`, SOURCE);
  const program = project.getProgram().compilerObject;
  const lines = SOURCE.split("\n");
  const first = lines.findIndex((line) => line.includes("public inventory")) + 1;
  const added = new Map([
    [ARRIVALS, new Set(lines.map((_, at) => at + 1).filter((at) => at >= first))],
  ]);
  const walks = walksOf(program, "/repo", [ARRIVALS]);
  assert.equal(
    newWalksList(program, walks, added, "base"),
    [
      "new-walks: 1 walk the change adds over the program in src/type-inference/ against base; 1 stand.",
      "",
      "calls: 1 new, 1 standing",
      `  1. core/invocations/arrivals.ts:${lines.findIndex((line) => line.includes("of calls")) + 1} Arrivals.#rows, from Arrivals.inventory: for-of over Arrival`,
      "  standing over Arrival:",
      "    core/invocations/arrivals.ts: Arrivals.reacher",
    ].join("\n"),
  );
});
