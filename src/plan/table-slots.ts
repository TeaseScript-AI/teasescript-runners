import type { Variable } from "./names.js";
import { type ProgramSite, SITES } from "./program-facts.js";
import { loopParts, type RegionSlot, sharedRecords } from "./slot-order.js";
import { type Numbered, refuse, type Region } from "./table-regions.js";

// The slots of each region of a generated table, expanded from its rows, with the indexes the build gives of them.

/**
 * A `for` loop's source slot, with the index of its position slot, whether each round binds a key and a value, and its
 * `loopStart` instruction and `target`: its body is the instructions between them.
 */
interface LoopSourceSlot {
  readonly position: number;
  readonly pairs: boolean;
  readonly loopStart: number;
  readonly target: number;
}

/** A record slot: where its scope opens and the variables it holds. */
export type RecordSlot = Extract<RegionSlot, { readonly kind: "record" }>;

/** What a region's slots are, as what reads a frame looks them up: in `regionSlots`' order, and by their index. */
export interface RegionSlotFacts {
  readonly list: readonly RegionSlot[];
  readonly sources: ReadonlyMap<number, LoopSourceSlot>;
  /** Each prepared reference's slot, with whether the plan keeps a copy of its root. */
  readonly references: ReadonlyMap<number, boolean>;
  readonly records: ReadonlyMap<number, RecordSlot>;
}

/** Where a region keeps a variable: in its slot, or, where a block shares it, under its name in a record's slot. */
export type VariableSlot =
  { readonly slot: number } | { readonly record: number; readonly name: string };

interface TemporarySlot {
  /** Its region's number. */
  readonly region: number;
  readonly slot: number;
  readonly holds: Extract<RegionSlot, { readonly kind: "temporary" }>["holds"]["kind"];
}

export interface Slots {
  readonly of: ReadonlyMap<Region, RegionSlotFacts>;
  /** By the temporary's ID. */
  readonly temporaries: ReadonlyMap<number, TemporarySlot>;
  /** By the ID of each variable but a file's own. */
  readonly variables: ReadonlyMap<number, VariableSlot>;
}

/** The fields of each record that holds variables blocks share, by its first variable. */
function sharedFields(
  variables: readonly Variable[],
  shared: ReadonlySet<number>,
): ReadonlyMap<number, readonly Variable[]> {
  const records = sharedRecords(variables.filter(({ id }) => shared.has(id)));
  return new Map([...records.values()].map((fields) => [fields[0]!.id, fields]));
}

/** Each region's slots, and in them every variable but a file's own once; `loops`: what each `for` loop binds. */
export function readSlots(
  variables: readonly Variable[],
  loops: ReadonlyMap<number, readonly Variable[]>,
  numbered: Numbered,
): Slots {
  const { all, sites, regions, regionOf, placeOf } = numbered;
  const shared = new Set(sites.flatMap((site) => ("captures" in site ? site.captures : [])));
  const records = sharedFields(variables, shared);
  const kept = new Map<number, VariableSlot>();
  const temporaries = new Map<number, TemporarySlot>();
  const slotsOf = (region: Region): RegionSlotFacts => {
    const list: RegionSlot[] = [];
    const sources = new Map<number, LoopSourceSlot>();
    const references = new Map<number, boolean>();
    const held = new Map<number, RecordSlot>();
    let next = region.start;
    region.slots.forEach((row, at) => {
      const place = `${region.place}.slots[${at}]`;
      const slot = list.length;
      switch (row.kind) {
        case "variable": {
          const variable = variables[row.variable]!;
          const { id, kind, scope } = variable;
          if (kind === "root" || regionOf(scope.at) !== region)
            refuse(`${place}.variable`, "names no variable of its region");
          if (kept.has(id)) refuse(`${place}.variable`, "has a slot already");
          if (!shared.has(id)) {
            kept.set(id, { slot });
            list.push({ kind: "variable", variable });
            break;
          }
          const fields = records.get(id);
          if (fields === undefined)
            return refuse(`${place}.variable`, "is not the first of its record");
          for (const field of fields) kept.set(field.id, { record: slot, name: field.name });
          const record: RecordSlot = { kind: "record", scope, fields };
          held.set(slot, record);
          list.push(record);
          break;
        }
        case "temporary": {
          const { id, holds } = row;
          if (temporaries.has(id)) refuse(`${place}.id`, "has a slot already");
          temporaries.set(id, { region: regions[region.start]!, slot, holds: holds.kind });
          if (holds.kind === "preparedReference") references.set(slot, holds.keepsRoot);
          list.push(row);
          break;
        }
        case "loop": {
          const loop = nextLoop(sites, next, region.end);
          if (loop === null) return refuse(place, "stands for no loop of its region");
          const { at: loopStart, target, parts } = loop;
          parts.forEach((part, offset) => {
            if (part === "source")
              sources.set(slot + offset, {
                position: slot + parts.indexOf("position"),
                pairs: loops.get(loopStart)!.length === 2,
                loopStart,
                target,
              });
            list.push({ kind: row.kind, loopId: loopStart, part });
          });
          next = loopStart + 1;
        }
      }
    });
    const left = nextLoop(sites, next, region.end);
    if (left !== null) refuse(placeOf(left.at), "has no slot for its loop");
    return { list, sources, references, records: held };
  };
  const of = new Map(all.map((region) => [region, slotsOf(region)]));
  for (const { id, kind } of variables)
    if (!kept.has(id) && (kind !== "root" || shared.has(id)))
      refuse(`.variables[${id}]`, "has no slot");
  checkTemporaries(numbered, temporaries);
  return { of, temporaries, variables: kept };
}

/** The first loop with a state from instruction `from` up to `end`, else `null`. */
function nextLoop(sites: readonly ProgramSite[], from: number, end: number) {
  for (let at = from; at < end; at += 1) {
    const site = sites[at]!;
    if (site.kind !== "loopStart") continue;
    const parts = loopParts(site.loopKind);
    if (parts.length > 0) return { at, target: site.target, parts };
  }
  return null;
}

/**
 * The fields in which a site of any kind names a temporary, with what the temporary's slot holds. An answer's
 * destination has none: the session holds the answer until its consumer takes it.
 */
const TEMPORARY_FIELDS = {
  index: "value",
  text: "preparedText",
  presentation: "value",
  destination: "value",
  handle: "value",
} as const;

/** Those of each kind: most have none. */
const TEMPORARIES = new Map(
  Object.entries(SITES).map(([kind, fields]) => [
    kind,
    Object.entries(TEMPORARY_FIELDS).filter(([field]) => Object.hasOwn(fields, field)),
  ]),
);

/** Checks that each temporary a site names has its slot, for what it holds, and an answer's destination has none. */
function checkTemporaries(
  { sites, regions, placeOf }: Numbered,
  temporaries: Slots["temporaries"],
): void {
  sites.forEach((site, at) => {
    const own: Readonly<Record<string, unknown>> = site;
    for (const [field, holds] of TEMPORARIES.get(site.kind)!) {
      const temporary = own[field];
      if (typeof temporary !== "number") continue;
      const found = temporaries.get(temporary);
      if (site.kind === "interaction") {
        if (found !== undefined)
          refuse(`${placeOf(at)}.${field}`, "names a temporary that has a slot");
      } else if (found?.region !== regions[at]! || found.holds !== holds)
        refuse(`${placeOf(at)}.${field}`, `names no temporary of its region for a ${holds}`);
    }
  });
}
