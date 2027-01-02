import { openingInstructions } from "../../plan/generated-table.js";
import { hasRole } from "../../plan/instruction-roles.js";
import type { ProgramFacts, ProgramPlace } from "../../plan/program-facts.js";

/** What the places of a program's table say of the steps of its paths: `readSteps` reads it. */
interface PathSteps {
  /** The place of the receiver of the access at a place, as `a.b` of `a.b["c"]`. */
  readonly receivers: ReadonlyMap<ProgramPlace, ProgramPlace>;
  /** The last step of each path a `prepareReference` prepares, by `spanKey` of the span that uses it. */
  readonly prepared: ReadonlyMap<string, ProgramPlace>;
}

type StepFacts = Pick<ProgramFacts, "files" | "places" | "sites">;

const known = new WeakMap<readonly ProgramPlace[], PathSteps>();

const spanKey = (file: number, { so, eo }: { readonly so: number; readonly eo: number }): string =>
  `${file}/${so}-${eo}`;

/**
 * The place that the first evaluation of a step names, where `after` steps follow it in the path at `whole`; where a
 * place on the way has no receiver, that place: a less exact line in Debug's Log, which must not end a play.
 */
export function stepPlace(facts: StepFacts, whole: ProgramPlace, after: number): ProgramPlace {
  let steps = known.get(facts.places);
  if (steps === undefined) known.set(facts.places, (steps = readSteps(facts)));
  const { prepared, receivers } = steps;
  let place = whole;
  for (let left = after; ; left -= 1) {
    place = prepared.get(spanKey(place.file, place.span)) ?? place;
    const receiver = receivers.get(place);
    if (left === 0 || receiver === undefined) return place;
    place = receiver;
  }
}

/**
 * Relies on what the generator keeps of a table's places (`src/compiler/javascript/README.md`, "The order of the
 * places"): an instruction's expression places stand together, first, and an access's span encloses its receiver's.
 */
function readSteps({ files, places, sites }: StepFacts): PathSteps {
  const receivers = new Map<ProgramPlace, ProgramPlace>();
  const prepared = new Map<string, ProgramPlace>();
  const { size } = openingInstructions(files, sites).first;
  // (an instruction whose whole span is a path has that path's place here)
  const opening = new Map(places.slice(0, size).map((place) => [place.instruction, place]));
  const groups = new Map<number, ProgramPlace[]>();
  let group: ProgramPlace[] | undefined;
  let last = -1;
  for (const place of places.slice(size)) {
    if (place.instruction !== last) {
      last = place.instruction;
      const own = opening.get(last);
      group = groups.has(last) ? undefined : own === undefined ? [] : [own];
      if (group !== undefined) groups.set(last, group);
    }
    // (the debug form adds places after these, such as one for the parentheses around a path)
    group?.push(place);
  }
  for (const [instruction, own] of groups) {
    // In this order an access stands right before its receiver, the first of the places it encloses.
    own.sort((a, b) => a.span.so - b.span.so || b.span.eo - a.span.eo);
    own.forEach((place, at) => {
      const next = own[at + 1];
      if (next !== undefined && next.span.eo <= place.span.eo) receivers.set(place, next);
    });
    const site = sites[instruction]!;
    // (read before `hasRole`, which leaves no type of a site whose kind has no fields)
    const { span } = site;
    if (hasRole(site, "reference")) prepared.set(spanKey(own[0]!.file, span), own[0]!);
  }
  return { receivers, prepared };
}
