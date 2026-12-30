import type { PlanSourceLocation } from "./model.js";
import { type ProgramSite, siteFile, type SlotRow, type TableFacts } from "./program-facts.js";
import { regionNumber } from "./resume-rows.js";
import type { TableSpan } from "./table-spans.js";

// A generated table's instructions in the plan's one numbering, each with the region it runs in. Every index of a play
// is built on it (`read-program-facts.ts`).

export function refuse(place: string, wanted: string): never {
  throw new TypeError(`A generated table's facts${place} ${wanted}.`);
}

/** A file's root, a function or a block: the instructions one frame runs. */
export interface Region {
  /** Where it stands in the table. */
  readonly place: string;
  /** The file whose source it stands in. */
  readonly file: number;
  /** The function's or block's ID; `null` for a root. */
  readonly functionId: number | null;
  readonly start: number;
  readonly end: number;
  readonly slots: readonly SlotRow[];
}

/** The table's rows in the plan's numbering. */
export interface Numbered {
  /** In the instructions' order. */
  readonly all: readonly Region[];
  /** Each file's root. */
  readonly roots: readonly Region[];
  /** Function ID `n` at `n - 1`. */
  readonly bodies: readonly Region[];
  readonly sites: readonly ProgramSite[];
  /** Each instruction's region (`regionNumber`). */
  readonly regions: readonly number[];
  readonly regionOf: (instruction: number) => Region;
  /** Where instruction `at` stands in the table. */
  readonly placeOf: (at: number) => string;
}

/** What reads a span in the source of a file; `null` for one that ends past what the table knows of that file. */
export type ReadSpan = (file: number, span: TableSpan) => PlanSourceLocation | null;
export const PAST_LINES = "must not end past its file's spanLines";

export function number(table: TableFacts, read: ReadSpan): Numbered {
  const all: Region[] = [];
  const roots: Region[] = [];
  const bodies: Region[] = [];
  const sites: ProgramSite[] = [];
  const regions: number[] = [];
  const add = (
    list: Region[],
    place: string,
    file: number,
    { slots, sites: own }: Pick<TableFacts["files"][number], "slots" | "sites">,
  ): void => {
    const start = sites.length;
    const functionId = list === roots ? null : bodies.length + 1;
    const region = regionNumber(
      functionId === null ? { kind: "root", file } : { kind: "function", functionId },
    );
    own.forEach((site, at) => {
      const span =
        read(siteFile(site, file), site.span) ?? refuse(`${place}.sites[${at}].span`, PAST_LINES);
      sites.push({ ...site, span });
      regions.push(region);
    });
    const closing = functionId === null ? "end" : "returnVoid";
    const last = own.at(-1)!;
    if (last.kind !== closing)
      refuse(`${place}.sites`, `must close with an instruction of kind ${closing}`);
    list.push({ place, file, functionId, start, end: sites.length, slots });
    all.push(list.at(-1)!);
  };
  table.files.forEach((file, at) => {
    add(roots, `.files[${at}]`, at, file);
    file.functions.forEach((each, index) =>
      add(bodies, `.files[${at}].functions[${index}]`, at, each),
    );
  });
  const regionOf = (instruction: number): Region => {
    const region = regions[instruction]!;
    return region < 0 ? roots[-1 - region]! : bodies[region - 1]!;
  };
  const placeOf = (at: number): string => {
    const { place, start } = regionOf(at);
    return `${place}.sites[${at - start}]`;
  };
  return { all, roots, bodies, sites, regions, regionOf, placeOf };
}

/** All of `file`'s source, which its root's closing `end` stands at the end of. */
export function fileSpan({ roots, sites }: Numbered, file: number): PlanSourceLocation {
  const { eo, el, ec } = sites[roots[file]!.end - 1]!.span;
  return { so: 0, sl: 0, sc: 0, eo, el, ec };
}
