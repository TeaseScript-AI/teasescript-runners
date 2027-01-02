/** Which store settles a place: the first one in the text that says a kind (ADR 0044, rule 1). */
import { clash, fitting } from "../fitting.js";
import type { Body, Step } from "../graph.js";
import type { Kinds } from "../kinds.js";
import type { Place, Reading, Site } from "./place.js";

/** The stores into a place by the readings that count, in the order of the text; a declaration comes first. */
export function sitesOf(place: Place, counts: (reading: Reading) => boolean): readonly Site[] {
  const sites = [...place.sites.values()].filter(({ line }) => counts(line.reading));
  return sites.sort(
    (left, right) =>
      Number(isDeclared(right.line.step)) - Number(isDeclared(left.line.step)) ||
      left.line.step.at - right.line.step.at ||
      calledAt(left.line.reading) - calledAt(right.line.reading),
  );
}
const isDeclared = (step: Step): boolean => step.kind === "store" && step.isDeclaration;
/** Of one line in two kinds of call, the call that stands first in the text counts first. */
const calledAt = ({ callers }: Reading): number =>
  [...callers].reduce((least, { step }) => Math.min(least, step.at), Infinity);

/**
 * The first store that says a kind. An empty list above it says already that a list stands here, and a `[]` that went
 * into it that lists stand in there.
 */
export function firstOf(sites: readonly Site[]): Site | undefined {
  const first = sites.findIndex(({ kinds }) => kinds.says);
  const list = sites.findIndex(({ kinds }) => kinds.collections.length > 0);
  if (first < 0 || list < 0 || list >= first) return sites[first];
  const fits = (kinds: Kinds, above: Site): boolean =>
    fitting(kinds, { kinds: above.kinds, isWritten: false }) === kinds;
  const good = sites.find(
    ({ kinds }, i) =>
      kinds.says &&
      sites
        .slice(0, i)
        .every((above) => above.kinds.collections.length === 0 || fits(kinds, above)),
  );
  return (
    good ??
    sites.reduce(
      (own, each) =>
        each.kinds.collections.length > 0 && !each.kinds.says && fits(each.kinds, own) ? each : own,
      sites[list]!,
    )
  );
}
/** The steps of the text that bring something to this place, in no order: a default counts where the call uses it. */
function bringersOf({ variable, home }: Place): readonly Step[] {
  if (variable === null) return home.body.steps.filter(({ kind }) => kind === "return");
  const { parameter, stores, puts } = variable;
  const isLeftOut = parameter !== null && home.leavesOut(parameter.index);
  const start = isLeftOut ? parameter.fallback?.value : undefined;
  return [...(start === undefined ? [] : [start]), ...stores, ...puts];
}
/** Whether the text has a store into this place above `first` that nobody has read yet, though something starts it. */
export function isUnread(place: Place, first: Site | undefined, begun: ReadonlySet<Body>): boolean {
  const read = new Set([...place.sites.keys()].map(({ step }) => step));
  return bringersOf(place).some(
    (step) =>
      (first === undefined || isBefore(step, first)) && begun.has(step.body) && !read.has(step),
  );
}
/** Whether nothing can come before this store into a place of its own body any more, so that nobody has to wait. */
export function isSurelyFirst(place: Place, first: Site): boolean {
  const { reading, step: own } = first.line;
  return bringersOf(place).every((step) => {
    if (step === own || !isBefore(step, first)) return true;
    const site = step.body === own.body ? place.sites.get(reading.at(step)) : undefined;
    return site !== undefined && !isOnItsWay(site) && !site.kinds.speaks;
  });
}
const isBefore = (step: Step, { line }: Site): boolean =>
  !isDeclared(line.step) && (isDeclared(step) || step.at < line.step.at);
export const isSame = (a: Kinds, b: Kinds): boolean => !clash(a, b) && !clash(b, a);
/** What this line brings is still on its way, or may still become another kind. */
export const isOnItsWay = ({ line, kinds }: Site): boolean =>
  line.isOpen || (kinds.isEmpty && !line.isAbsent);
