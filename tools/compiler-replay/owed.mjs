// What a part of an evidence run owes, and whether its shards gave exactly that (#2796).
//
// What a part owes is fixed by its submission's own inputs, never by what its shards report back. The set's is listed by
// an owed job (`plans.mjs --owed`, on the head's tree with the submission's corpus file and shard count); the packages'
// by `evidence` when it submits, from the folders it is given. Each list holds, in this order:
//   - its head: the part's sources, enumerated directly (the corpus file's entries, each folder's packages), never
//     through the shard selection; the modes each owes; and `listed`, their count by another route (the corpus file's
//     length as plain JSON, each folder's directories), which the enumeration must equal;
//   - each shard's sources, by the runner's own selection (`index % N`);
//   - its end: its shard count and its source count.
// A list is whole only where it is so ordered, each line of its form (`forms.mjs`), every shard is listed once, each
// source owes at least one run and none twice, and the shards' sources are the part's sources each exactly once. A list missing, empty, cut short or not whole
// leaves its part not run: an owed list is never read as nothing owed. What remains unchecked is only the enumeration
// that defines the part, its modes among it: a source the corpus file or a folder does not hold, or a mode the head's
// `HELD_MODES` does not name, is owed by no one.
//
// A unit is one run a source owes: the source by its id, with a held mode. Per shard, the units received are compared
// with the units owed as sets: each owed unit received exactly once, none twice, none foreign (`coverage`). Every count
// the report prints is of sources whose units came back whole.
import { DOMAINS, FORMS, faultOf } from "./forms.mjs";

/**
/** A unit's key: a source's id with one mode. Never taken apart: `owedList`'s `parts` and the report's own map name them. */
export const unitOf = (id, mode) => `${id}\t${mode}`;

/**
 * An owed job's list (its JSON lines) read and checked: `{ listed, modes, sources: Map<id, units>, shards: Map<"i/N", ids>,
 * parts: Map<unit, { id, mode }> }`, each source owing one unit per mode of the head, or `{ refused }`, why the list is
 * not whole.
 */
export function owedList(lines) {
  if (!Array.isArray(lines)) return { refused: "no owed list" };
  const head = lines[0]?.owed;
  const end = lines.length > 1 ? lines.at(-1)?.end : undefined;
  if (head === undefined) return { refused: "no owed list" };
  if (end === undefined) return { refused: "the owed list ends before its last line" };
  // (its head first, its end last, and nothing but shards between)
  const between = lines
    .slice(1, -1)
    .findIndex((line) => !DOMAINS.object(line) || Object.keys(line).join() !== "shard");
  if (between !== -1) return { refused: `line ${between + 2} of the owed list is no shard` };
  // (each line of its form before any field of it is read)
  for (const [at, line] of lines.entries()) {
    const form = at === 0 ? "owed head" : at === lines.length - 1 ? "owed end" : "owed shard";
    const { fault } = faultOf(FORMS[form], line);
    if (fault !== null) return { refused: `line ${at + 1} of the owed list: ${fault}` };
  }
  const sources = new Map();
  const parts = new Map();
  for (const id of head.sources) {
    const units = head.modes.map((mode) => unitOf(id, mode));
    if (sources.has(id)) return { refused: `the owed list holds ${id} twice` };
    // (each source owes at least one run, and each run once: a mode list empty or repeated owes nothing or twice)
    if (units.length === 0) return { refused: `the owed list owes ${id} no run` };
    if (new Set(units).size !== units.length)
      return { refused: `the owed list owes a run of ${id} twice` };
    sources.set(id, units);
    for (const [at, mode] of head.modes.entries()) parts.set(units[at], { id, mode });
  }
  if (sources.size === 0) return { refused: "the owed list holds no source" };
  if (end.sources !== sources.size)
    return { refused: `the owed list holds ${sources.size} of the ${end.sources} its end names` };
  if (head.listed !== sources.size)
    return { refused: `owed ${sources.size} of ${head.listed} listed` };
  const shards = new Map();
  for (const { shard } of lines.filter((line) => line.shard !== undefined)) {
    if (shards.has(shard.at)) return { refused: `shard ${shard.at} is listed twice` };
    shards.set(shard.at, shard.sources);
  }
  if (shards.size !== end.shards)
    return {
      refused: `the owed list holds ${shards.size} of the ${end.shards} shards its end names`,
    };
  // (the shards' sources, the selection's, are the part's sources each exactly once)
  const seen = new Map();
  for (const [at, ids] of shards)
    for (const id of ids) {
      if (!sources.has(id))
        return { refused: `shard ${at} owes ${id}, which the part does not hold` };
      if (seen.has(id)) return { refused: `shards ${seen.get(id)} and ${at} both owe ${id}` };
      seen.set(id, at);
    }
  for (const id of sources.keys()) if (!seen.has(id)) return { refused: `no shard owes ${id}` };
  return { listed: head.listed, modes: head.modes, sources, shards, parts };
}

/**
 * One shard's units received against those it owes, as sets: `{ missing, twice, foreign }`, each a list of units.
 * `received` lists each unit as often as a record gave it.
 */
export function coverage(owed, received) {
  const count = new Map();
  for (const unit of received) count.set(unit, (count.get(unit) ?? 0) + 1);
  const owing = new Set(owed);
  return {
    missing: owed.filter((unit) => !count.has(unit)),
    twice: [...count].filter(([, n]) => n > 1).map(([unit]) => unit),
    foreign: [...count.keys()].filter((unit) => !owing.has(unit)),
  };
}
