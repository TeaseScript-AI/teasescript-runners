/**
 * Which lines may have put in what stands in a variable at a read, and what the tests on the way there say of it. It
 * asks no kinds, and it follows every way of the text that can run.
 */
import type { Allowed } from "../allowed.js";
import type { Body, Part, Read, Script, Step, Variable } from "../graph.js";
import { Facts, type Leaves } from "./facts.js";
import { type Guards, guardsOf } from "./guards.js";
import { Links } from "./links.js";
import { Items } from "./tests.js";
import { linked, type Version } from "./versions.js";
import { type Found, Walk } from "./walk.js";

export interface Before {
  /** What a variable that can be left empty holds at a read; no other variable has a row. */
  readonly found: ReadonlyMap<Read, Found>;
  /** What stands at a read of a followed variable, with what the tests on the way let through. */
  readonly stands: ReadonlyMap<Read, Version>;
  /** What the tests leave at a read, where they say something of the variable. */
  readonly tested: ReadonlyMap<Read | Part, Allowed>;
  readonly guards: ReadonlyMap<Body, Guards>;
  /** The version that a step makes. */
  readonly leafOf: (step: Step) => Version;
  /** The version of a parameter that a call makes. */
  readonly givenTo: (parameter: Variable) => Version;
}
export function beforeOf(script: Script): Before {
  const facts = new Facts(script);
  const items = new Items();
  const shown = leavesOf(script, facts, items);
  const links = new Links(facts, shown);
  const walks = script.bodies.map((body) => {
    const walk = new Walk(body, facts, links, items);
    walk.handOn(links, shown.has(body));
    return walk;
  });
  links.finish(script.bodies);
  linked(links.all);
  return {
    found: new Map(walks.flatMap(({ found }) => [...found])),
    stands: new Map(walks.flatMap(({ stands }) => [...stands])),
    tested: new Map(walks.flatMap(({ tested }) => [...tested])),
    guards: new Map(walks.map(({ start, end }, i) => [script.bodies[i]!, guardsOf(start, end)])),
    leafOf: (step) => links.leafOf(step),
    givenTo: (parameter) => links.givenTo(parameter),
  };
}
/** Fills in what each body leaves changed, until nothing moves, and gives the blocks that some line shows. */
function leavesOf({ bodies }: Script, facts: Facts, items: Items): ReadonlySet<Body> {
  const { leaves } = facts;
  const shown = new Set<Body>();
  // (a body may be taken up once more while it stands in the set, and then goes to its end)
  const todo = new Set([...bodies].reverse());
  for (const body of todo) {
    todo.delete(body);
    const walk = new Walk(body, facts, null, items);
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
  const all = new Map(had);
  let isMore = false;
  for (const [key, kept] of more) {
    const own = all.get(key);
    const both = own && kept ? own.or(kept) : (own ?? kept);
    if (own !== undefined && (own === both || (own && both?.isSame(own)))) continue;
    all.set(key, both);
    isMore = true;
  }
  return isMore ? all : had;
}
