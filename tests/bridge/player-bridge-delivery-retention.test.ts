import assert from "node:assert/strict";
import test from "node:test";

import { runRetentionChild } from "../helpers/retention-witness.js";

/*
 * The delivery invariant, decided by the runtime's own heap (#2006; `retention-witness.ts`): after a delivery aborts,
 * or its connection ends, the heap holds no marked payload of its allocations. Each allocation class `own` registers
 * runs its real op in one child (`delivery-retention-child.ts`), committed (the control the witness must find), aborted
 * on the same open connection, and closed.
 */

const CLASSES = ["plan", "session", "transfer"] as const;
/**
 * The classes decided by a marker of their own. A plan is a build's, whose module the realm keeps loaded with its text,
 * which no marker reaches: it is decided by weak references to what its op added.
 */
const MARKED = new Set(["session", "transfer"]);
const MOMENTS = ["committed", "aborted", "closed"] as const;

test("after a delivery aborts, or its connection ends, the heap holds no marked payload of its allocations, within the named residual; a committed one is found", () => {
  const cases = MOMENTS.flatMap((moment) => CLASSES.map((allocation) => `${moment}/${allocation}`));
  const { report, hits } = runRetentionChild(
    new URL("../helpers/delivery-retention-child.js", import.meta.url),
    cases,
  );
  // EVIDENCE: fixture: the child reports one entry per case it ran.
  const reports = report as readonly {
    readonly name: string;
    readonly refs: number;
    readonly held: number;
  }[];
  assert.deepEqual(reports.map(({ name }) => name).sort(), [...cases].sort(), "every case ran");
  const problems: string[] = [];
  const paths = (name: string) =>
    hits
      .get(name)!
      .map((hit) => hit.path.join(" "))
      .join(" || ");
  for (const { name, refs, held } of reports) {
    const [moment, allocation] = name.split("/");
    const marked = MARKED.has(allocation!);
    const found = hits.get(name)!.length > 0;
    if (refs === 0) problems.push(`${name}: the op added nothing to observe`);
    if (moment === "committed") {
      if (held === 0) problems.push(`${name}: the committed allocation was not found alive`);
      if (marked && !found) problems.push(`${name}: the committed payload's marker was not found`);
      continue;
    }
    if (held > 0) problems.push(`${name}: ${held} of ${refs} objects it added survive`);
    if (marked && found) problems.push(`${name}: its marker is held: ${paths(name)}`);
  }
  assert.deepEqual(problems, []);
});
