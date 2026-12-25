import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

import type { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import type { CoreProgram } from "../../../src/type-inference/core/program.js";

/*
 * Whether a walk settles by itself. `PATIENCE` ends every walk, so one that would go on for good gives answers all the same,
 * late and with less known. The built walk is loaded with a count at each place that gives up; where it gives up on
 * something in a way that this does not find, the load fails.
 */

const WALK = new URL("../../../src/type-inference/core/moments/walk.js", import.meta.url);

/** How often a walk gave up on a variable or on a value, for what still changed after `PATIENCE` rounds. */
export type GaveUp = (program: CoreProgram, definitions: DefinitionIndex) => number;

/** The walk with that count. */
export async function countedWalk(): Promise<GaveUp> {
  const counted = `${WALK.href}?patience`;
  const hooks = registerHooks({
    load(url, context, next) {
      if (url !== counted) return next(url, context);
      const own = readFileSync(WALK, "utf8");
      const tests = /([^\s(]+) > (2 \* PATIENCE|PATIENCE \* 2|PATIENCE)\b/g;
      const uses = own.match(/\bPATIENCE\b/g)!.length;
      const found = own.match(tests)?.length ?? 0;
      if (found === 0 || found + 1 !== uses)
        throw new Error("The walk uses `PATIENCE` in a way that this count does not know.");
      const source = `${own.replace(tests, "givesUp($1, $2)")}
let gaveUp = 0;
const givesUp = (count, most) => {
  if (count > most) gaveUp += 1;
  return count > most;
};
export const count = (program, definitions) => {
  gaveUp = 0;
  new Walk(program, definitions);
  return gaveUp;
};
`;
      return { format: "module", source, shortCircuit: true };
    },
  });
  try {
    // EVIDENCE: invariant: the source above exports it.
    return ((await import(counted)) as { count: GaveUp }).count;
  } finally {
    hooks.deregister();
  }
}
