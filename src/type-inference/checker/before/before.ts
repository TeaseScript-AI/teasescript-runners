/**
 * Which lines may have put in what stands in a variable at a read, and what the tests on the way there say of it. It
 * asks no kinds, and it follows every way of the text that can run.
 */
import type { Allowed } from "../allowed.js";
import type { Body, Read, Script, Step } from "../graph.js";
import { Facts, type Leaves } from "./facts.js";
import { Links } from "./links.js";
import { linked, type Version } from "./versions.js";
import { type Found, Walk } from "./walk.js";

export interface Before {
  /** What an asked variable holds at a read; no other variable has a row. */
  readonly found: ReadonlyMap<Read, Found>;
  /** What the tests leave at a read, where they say something of the variable. */
  readonly tested: ReadonlyMap<Read, Allowed>;
  /** The version that a step makes. */
  readonly leafOf: (step: Step) => Version;
}
export function beforeOf(script: Script): Before {
  const facts = new Facts(script);
  const shown = leavesOf(script, facts);
  const links = new Links(facts, shown);
  const walks = script.bodies.map((body) => {
    const walk = new Walk(body, facts, links);
    walk.handOn(links, shown.has(body));
    return walk;
  });
  links.finish(script.bodies);
  linked(links.all);
  return {
    found: new Map(walks.flatMap(({ found }) => [...found])),
    tested: new Map(walks.flatMap(({ tested }) => [...tested])),
    leafOf: (step) => links.leafOf(step),
  };
}
/** Fills in what each body leaves changed, until nothing moves, and gives the blocks that some line shows. */
function leavesOf({ bodies }: Script, facts: Facts): ReadonlySet<Body> {
  const { leaves } = facts;
  const shown = new Set<Body>();
  // (a body may be taken up once more while it stands in the set, and then goes to its end)
  const todo = new Set([...bodies].reverse());
  for (const body of todo) {
    todo.delete(body);
    const walk = new Walk(body, facts, null);
    for (const block of walk.shown) shown.add(block);
    const own = joined(leaves.get(body) ?? null, walk.leaves);
    if (own === leaves.get(body)) continue;
    leaves.set(body, own);
    for (const by of body.runBy) todo.add(by.body);
  }
  return shown;
}
/** What either round found; the same one where the second adds nothing. */
function joined(had: Leaves, more: Leaves): Leaves {
  if (had === null || more === null) return had ?? more;
  const isMore = [...more].some(([key, kept]) => !had.has(key) || (kept && !had.get(key)));
  if (!isMore) return had;
  const all = new Map(had);
  for (const [key, kept] of more) all.set(key, kept || all.get(key) === true);
  return all;
}
