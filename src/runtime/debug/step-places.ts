import type { ProgramFacts, ProgramPlace } from "../../plan/program-facts.js";

/** A step that a walk of a stored path found gone. */
export interface WalkedStep {
  /** How many steps of the place's path follow it. */
  readonly after: number;
  /** Its number in the path, from 1; `null` where the path starts from a copy, which drops the steps before it. */
  readonly depth: number | null;
}

/** Where a walked step stands: its own `place`, or, where the table does not tell, the place of a path that holds it. */
export interface StepPlace {
  readonly place: ProgramPlace;
  /** `null` for its own place; else how many steps of the path at `place` follow it. */
  readonly after: number | null;
}

/** What the places of a program's table say of the steps of its paths: `readSteps` reads it. */
interface PathSteps {
  /** The place of the receiver of the access at a place, as `a.b` of `a.b["c"]`. */
  readonly receivers: ReadonlyMap<ProgramPlace, ProgramPlace>;
  /** The last step of each path a `prepareReference` prepares, by `spanKey` of the span that uses it. */
  readonly prepared: ReadonlyMap<string, ProgramPlace>;
  /** The places in `prepared` that are either a path's last step or only the parentheses around the path. */
  readonly unsure: ReadonlySet<ProgramPlace>;
}

type StepFacts = Pick<ProgramFacts, "files" | "places" | "sites">;

const known = new WeakMap<readonly ProgramPlace[], PathSteps>();

const spanKey = (file: number, { so, eo }: { readonly so: number; readonly eo: number }): string =>
  `${file}/${so}-${eo}`;

/** The place that the first evaluation of `step` names, in the path that `whole` is the place of. */
export function stepPlace(facts: StepFacts, whole: ProgramPlace, step: WalkedStep): StepPlace {
  let steps = known.get(facts.places);
  if (steps === undefined) known.set(facts.places, (steps = readSteps(facts)));
  const { prepared, receivers, unsure } = steps;
  let place = whole;
  for (let { after } = step; ; after -= 1) {
    place = prepared.get(spanKey(place.file, place.span)) ?? place;
    if (unsure.has(place)) {
      if (step.depth === null) return { place, after };
      // The path's variable and each of its steps has one place; the parentheses would be one more.
      const more = receiversOf(receivers, place) - (step.depth + after);
      if (more === 1) place = receivers.get(place)!;
      else if (more !== 0) return { place, after };
    }
    if (after === 0) return { place, after: null };
    const receiver = receivers.get(place);
    if (receiver === undefined) return { place, after };
    place = receiver;
  }
}

function receiversOf(receivers: PathSteps["receivers"], place: ProgramPlace): number {
  let count = 0;
  for (let at = receivers.get(place); at !== undefined; at = receivers.get(at)) count += 1;
  return count;
}

/**
 * Relies on what the generator keeps of a table's places (`src/compiler/javascript/README.md`, "The order of the
 * places"): an instruction's expression places stand together, first, and an access's span encloses its receiver's.
 */
function readSteps({ files, places, sites }: StepFacts): PathSteps {
  const receivers = new Map<ProgramPlace, ProgramPlace>();
  const prepared = new Map<string, ProgramPlace>();
  const unsure = new Set<ProgramPlace>();
  const groups = new Map<number, ProgramPlace[]>();
  // The table begins with one place for each instruction that a file starts or is entered at, its whole span.
  const entered = new Set(files.flatMap((file) => [file.startInstruction, file.entryInstruction]));
  let group: ProgramPlace[] | null = null;
  let last = -1;
  for (const place of places.slice(entered.size)) {
    if (place.instruction !== last) {
      last = place.instruction;
      group = groups.has(last) ? null : [];
      if (group !== null) groups.set(last, group);
    }
    // (the debug form adds places after these, such as one for the parentheses around a path)
    group?.push(place);
  }
  for (const own of groups.values())
    own.sort((a, b) => a.span.so - b.span.so || b.span.eo - a.span.eo);
  for (const place of places.slice(0, entered.size)) {
    const own = groups.get(place.instruction) ?? [];
    groups.set(place.instruction, [place, ...own]);
    if (sites[place.instruction]!.kind === "prepareReference" && holdsOne(place, own))
      unsure.add(place);
  }
  for (const [instruction, own] of groups) {
    const around: ProgramPlace[] = [];
    for (const place of own) {
      while (around.length > 0 && around.at(-1)!.span.eo < place.span.eo) around.pop();
      const outer = around.at(-1);
      if (outer !== undefined && !receivers.has(outer)) receivers.set(outer, place);
      around.push(place);
    }
    const site = sites[instruction]!;
    if (site.kind === "prepareReference") prepared.set(spanKey(own[0]!.file, site.span), own[0]!);
  }
  return { receivers, prepared, unsure };
}

/** Whether one of `inner`, in their order, holds the others and stands within `outer` with something on both sides. */
function holdsOne({ span: outer }: ProgramPlace, inner: readonly ProgramPlace[]): boolean {
  const span = inner[0]?.span;
  return (
    span !== undefined &&
    span.so > outer.so &&
    span.eo < outer.eo &&
    inner.every((place) => place.span.eo <= span.eo)
  );
}
