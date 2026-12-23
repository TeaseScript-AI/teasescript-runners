// A replay's plan and its coverage value (#3304; `tests/families/README.md`, "A replay's plan"). `run.mjs` imports this
// module, so it writes nothing (`writes.mjs`).
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { REPLAY_PLAN } from "./frame-forms.mjs";
import { misfit } from "./frames.mjs";

export const PLAN = REPLAY_PLAN.plan.value;

const sha = (text) => createHash("sha256").update(text).digest("hex");

export function planText(plan) {
  const text = `${JSON.stringify(plan)}\n`;
  return { text, digest: sha(text) };
}

export function planRead(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    return { refused: `${file}: no plan` };
  }
  let plan;
  try {
    plan = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { refused: `${file}: no JSON in UTF-8` };
  }
  const why = misfit(plan, REPLAY_PLAN, "plan");
  return why === undefined
    ? { plan, digest: sha(bytes) }
    : { refused: `${file} is no plan: ${why}` };
}

/**
 * Why a job's slot is not the plan's, else `undefined`: `places` in the order the job would run them, each of `trees`
 * `comparedOf`'s or a stored base's `{ stored: <its baseline's name> }`, `assignment` of a plan part's form, `scope` the
 * job's cap (`{ maxSize }`, `null` for every size).
 */
export function slotFault(plan, name, slot, places, comparison, trees, assignment, scope) {
  const part = plan.parts.find((each) => each.part === name);
  if (part === undefined) return `the plan names no part ${name}`;
  if (JSON.stringify(part.scope) !== JSON.stringify(scope))
    return `${name} runs another scope than the plan (${JSON.stringify(scope)}, the plan ${JSON.stringify(part.scope)})`;
  if (JSON.stringify(part.assignment) !== JSON.stringify(assignment))
    return `${name} is shared out otherwise than the plan`;
  const apart = Object.keys({ ...part.comparison, ...comparison }).filter(
    (key) => JSON.stringify(part.comparison[key]) !== JSON.stringify(comparison[key]),
  );
  if (apart.length > 0) return `${name} compares otherwise than the plan (${apart.join(", ")})`;
  const other = ["base", "head"].filter(
    (tree) => JSON.stringify(part.trees[tree]) !== JSON.stringify(trees[tree]),
  );
  if (other.length > 0) return `the ${other.join(" and ")} tree is not the plan's`;
  const owed =
    part.assignment.by === "items"
      ? places.filter((place) => !part.places.includes(place))
      : undefined;
  if (owed !== undefined)
    return owed.length === 0 ? undefined : `${name} holds no place ${owed[0]} the batch names`;
  const planned = part.slots.find((each) => each.slot === slot);
  if (planned === undefined) return `the plan names no slot ${slot} of ${name}`;
  const expected = planned.places.map((at) => part.places[at]);
  return JSON.stringify(expected) === JSON.stringify(places)
    ? undefined
    : `${name} ${slot} would run other places than the plan's (${places.length}, the plan ${expected.length})`;
}

export const rowPlace = (part, row) =>
  part === "set"
    ? JSON.stringify([row.name, row.key])
    : JSON.stringify([row.generator, row.source, row.key]);

function unresolvedOf(part, row) {
  if (row.stalled !== undefined) return "stalled";
  if (row.uncharged !== undefined) return "uncharged";
  if (part === "set")
    return row.modes.some(({ base, head }) => base.thrown !== null || head.thrown !== null)
      ? "thrown"
      : undefined;
  return ["exceptions", "unparsed", "uncompared"].find((key) => (row.counts[key] ?? 0) > 0);
}

const sharedAs = (assignment, header, slot) =>
  (assignment.by === "items" ? header.shard.startsWith("items ") : header.shard === slot) &&
  header.split === (assignment.by === "costs" ? assignment.costs : undefined);

/**
 * The coverage value of part `name` of the plan `plan`, named by `digest`, from the attempts that stand, each
 * `{ slot, id, read }` with `read` what `frames.mjs`' `decode` gives. A pool's part (`items`) has no slots: its batches
 * together owe the part's places.
 */
export function coverageOf(plan, digest, name, attempts) {
  const part = plan.parts.find((each) => each.part === name);
  const value = {
    part: name,
    scope: part?.scope ?? null,
    planned: part?.places.length ?? 0,
    recorded: 0,
    slots: { planned: part?.slots.length ?? 0, stand: 0, standing: [], missing: [], refused: [] },
    missing: [],
    duplicate: [],
    foreign: [],
    unresolved: [],
  };
  if (part === undefined) {
    value.slots.refused.push(
      ...attempts.map(({ slot, id }) => ({ slot, id, why: "a part the plan does not name" })),
    );
    return { ...value, state: "refused" };
  }
  const pooled = part.assignment.by === "items";
  const owed = new Map(pooled ? [] : part.slots.map((slot) => [slot.slot, slot]));
  const seen = new Map();
  const counted = (place) => seen.set(place, (seen.get(place) ?? 0) + 1);
  const standing = new Set();
  // (a stored base is planned by its name alone, `slotFault`: a part's standing records name one stored identity)
  const storedOf = (header) => JSON.stringify(header.configuration?.trees?.[0]?.stored ?? null);
  let stored;
  for (const { slot, id, read } of attempts) {
    const refuse = (why) => value.slots.refused.push({ slot, id, why });
    if (!pooled && !owed.has(slot)) refuse("a slot the plan does not name");
    else if (read.fault !== undefined) refuse(`${read.fault}: ${read.why}`);
    else if (read.header.plan?.digest !== digest) refuse("a record of another plan");
    else if (read.header.plan.part !== name || read.header.plan.slot !== slot)
      refuse(`a record of ${read.header.plan.part} ${read.header.plan.slot}`);
    else if (!sharedAs(part.assignment, read.header, slot))
      refuse("a record shared out otherwise than the plan");
    else if (standing.has(slot)) refuse("a second attempt of its slot");
    else if (stored !== undefined && storedOf(read.header) !== stored)
      refuse("a record of another stored base than its part's");
    else {
      stored = storedOf(read.header);
      standing.add(slot);
      value.slots.stand += 1;
      value.slots.standing.push(id);
      for (const row of read.rows) {
        const place = rowPlace(name, row);
        counted(place);
        value.recorded += 1;
        const why = unresolvedOf(name, row);
        if (why !== undefined) value.unresolved.push({ place, why });
      }
    }
  }
  if (!pooled)
    for (const slot of part.slots)
      if (!standing.has(slot.slot) && !value.slots.refused.some((each) => each.slot === slot.slot))
        value.slots.missing.push(slot.slot);
  const owes = new Map();
  for (const at of pooled
    ? part.places.map((_, at) => at)
    : part.slots.filter((slot) => standing.has(slot.slot)).flatMap((slot) => slot.places))
    owes.set(part.places[at], (owes.get(part.places[at]) ?? 0) + 1);
  for (const [place, count] of owes) {
    const got = seen.get(place) ?? 0;
    if (got < count) value.missing.push(place);
    else if (got > count) value.duplicate.push(place);
  }
  for (const place of seen.keys()) if (!owes.has(place)) value.foreign.push(place);
  if (!pooled)
    for (const slot of part.slots)
      if (!standing.has(slot.slot))
        for (const at of slot.places) value.missing.push(part.places[at]);
  const state =
    value.slots.refused.length > 0
      ? "refused"
      : value.slots.missing.length +
            value.missing.length +
            value.duplicate.length +
            value.foreign.length >
          0
        ? "incomplete"
        : value.scope === null
          ? "full"
          : "complete";
  return { ...value, state };
}

export const ranWhole = ({ state }) => state === "full" || state === "complete";

export function coverageText({ state, scope, slots, missing, duplicate, foreign, unresolved }) {
  const parts = [
    ...(slots.missing.length > 0 ? [`slots missing ${slots.missing.join(", ")}`] : []),
    ...slots.refused.map(({ slot, id, why }) => `slot ${slot} (${id}) refused: ${why}`),
    ...(missing.length > 0 ? [`${missing.length} places missing`] : []),
    ...(duplicate.length > 0 ? [`${duplicate.length} places twice`] : []),
    ...(foreign.length > 0 ? [`${foreign.length} places foreign`] : []),
    ...(unresolved.length > 0 ? [`${unresolved.length} unresolved`] : []),
  ];
  const word =
    state === "complete"
      ? `complete ${scope.capped ? `capped at ${scope.maxSize}` : `within ≤ ${scope.maxSize}`}`
      : state;
  return parts.length === 0 ? word : `${word}: ${parts.join("; ")}`;
}
