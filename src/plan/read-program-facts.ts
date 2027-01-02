import { entryDraws } from "./instruction-draws.js";
import { lastingIdOf } from "../lasting-id.js";
import { callsFunction, hasRole, playsMedia } from "./instruction-roles.js";
import {
  type DebugRows,
  type GeneratedTable,
  generatedTableFault,
  openingInstructions,
} from "./generated-table.js";
import { beforePlace, type ResumePlace } from "./instruction-places.js";
import { isDeclaration, startupDeclarations } from "./model.js";
import type { Variable } from "./names.js";
import {
  BLOCK_HANDLERS,
  type FileFacts,
  type FunctionFacts,
  type ProgramCall,
  type ProgramDraw,
  type ProgramFacts,
  type ProgramPlace,
  type ProgramSite,
  siteBlocks,
  sourceFile,
  type TableFacts,
} from "./program-facts.js";
import { type ResumeLayout, type ResumeRows, rowsOf, stepAfterClears } from "./resume-rows.js";
import {
  fileSpan,
  number,
  type Numbered,
  PAST_LINES,
  type ReadSpan,
  refuse,
} from "./table-regions.js";
import { readSlots, type Slots } from "./table-slots.js";
import { spanReader } from "./table-spans.js";
import { instructionWaits } from "./waits.js";

// A table's facts as a play reads them (`ProgramFacts`): the form of each part checked, and then what follows from them,
// with an index for what a play looks up. What the reader checks beside `generatedTableFault` is that such an index can
// be built and that each number the table gives leads to one of its rows. A malformed table is a `TypeError` that names
// the place. Of `debug`, the build load checks the rest (`loadBuild`, `src/runtime/chain/build.ts`).

interface Declared {
  readonly variables: readonly Variable[];
  /** By the function's or block's ID. */
  readonly parameters: ReadonlyMap<number, readonly Variable[]>;
  readonly selves: ReadonlyMap<number, Variable>;
  /** By the `for` loop's instruction. */
  readonly loops: ReadonlyMap<number, readonly Variable[]>;
}

/**
 * `value`, a generated table's JSON, its facts and the debug form's part as a play reads them, each span with its lines
 * and columns, and where each temporary stands.
 */
export function readGeneratedTable(value: unknown): {
  readonly table: GeneratedTable;
  readonly facts: ProgramFacts;
  readonly debug: DebugRows | null;
  readonly temporaries: Slots["temporaries"];
  /** The fixed values' places. */
  readonly fixed: readonly Omit<ProgramPlace, "instruction">[];
} {
  const fault = generatedTableFault(value);
  if (fault !== null)
    throw new TypeError(
      `A generated table${fault.startsWith(".") ? `'s ${fault.slice(1)}` : fault}.`,
    );
  // EVIDENCE: validation: `generatedTableFault` found each part as it has to be just above.
  const table = value as GeneratedTable;
  const { debug } = table;
  if (table.spanLines.length !== table.facts.files.length)
    throw new TypeError("A generated table's spanLines must have an item for each file.");
  const readers = table.spanLines.map((lines) => spanReader(lines));
  const read: ReadSpan = (file, span) => readers[file]!(span);
  const { facts, temporaries } = programFacts(table, read);
  return {
    table,
    facts,
    debug: debug === undefined ? null : { ...debug, marks: readMarks(debug.marks, facts, read) },
    temporaries,
    fixed: table.fixed.map(({ file, span: written }, at) => {
      const span = read(file, written);
      if (span === null)
        throw new TypeError(`A generated table's fixed[${at}].span ${PAST_LINES}.`);
      return { file, span };
    }),
  };
}

function readMarks(
  marks: NonNullable<GeneratedTable["debug"]>["marks"],
  facts: ProgramFacts,
  read: ReadSpan,
): DebugRows["marks"] {
  return marks.map((mark, at) => {
    const instruction = mark.kind === "rounds" ? mark.entry : mark.instruction;
    const span = read(sourceFile(facts, instruction), mark.span);
    if (span === null)
      throw new TypeError(`A generated table's debug.marks[${at}].span ${PAST_LINES}.`);
    return { ...mark, span };
  });
}

function programFacts(
  { facts: table, places: rows }: GeneratedTable,
  read: ReadSpan,
): Pick<ReturnType<typeof readGeneratedTable>, "facts" | "temporaries"> {
  const numbered = number(table, read);
  const { sites } = numbered;
  const startup = startupNames(numbered);
  const creators = blockCreators(numbered);
  const declared = declarations(table, numbered, creators);
  const slots = readSlots(declared.variables, declared.loops, numbered);
  const files = fileRows(table, numbered, slots, startup.length);
  const { first, prepared: unplaced } = openingInstructions(files, sites);
  [...first].forEach((instruction, at) => {
    if (rows[at] !== instruction)
      throw new TypeError(
        `A generated table's places[${at}] must be ${instruction}, where a file starts or is entered.`,
      );
  });
  const functions = functionRows(table, numbered, creators, declared, slots);
  const { regions } = numbered;
  const places = rows.map((row, at): ProgramPlace => {
    const instruction = typeof row === "number" ? row : row.instruction;
    unplaced.delete(instruction);
    const file = sourceFile({ sites, regions, functions }, instruction);
    const own = sites[instruction]!.span;
    if (typeof row === "number") return { instruction, file, span: own };
    const span = read(file, row.span);
    if (span === null) throw new TypeError(`A generated table's places[${at}].span ${PAST_LINES}.`);
    if (span.so === own.so && span.eo === own.eo)
      throw new TypeError(
        `A generated table's places[${at}] must be ${instruction}, whose span it has.`,
      );
    return { instruction, file, span };
  });
  for (const instruction of unplaced)
    throw new TypeError(
      `A generated table's places must have one of ${instruction}, where a file starts or is entered.`,
    );
  const resumes = resumeRows(table, numbered, files, functions);
  const facts: ProgramFacts = {
    places,
    mainSpan: fileSpan(numbered, 0),
    startup,
    images: table.images,
    release: table.release,
    storageTypes: table.storageTypes,
    draws: allDraws(table, sites, places),
    files,
    functions,
    sites,
    regions,
    variables: declared.variables,
    loops: declared.loops,
    calls: authorCalls(numbered, functions, slots),
    rows: resumes,
    unstoredHandles: new Map(
      [...resumes.unstored].map(([place, id]) => [place, slots.temporaries.get(id)!.slot]),
    ),
  };
  return { facts, temporaries: slots.temporaries };
}

/** The instruction that creates each block, by the block's ID; a function none creates is an author's. */
function blockCreators({ sites, placeOf }: Numbered): ReadonlyMap<number, number> {
  const creators = new Map<number, number>();
  sites.forEach((site, at) => {
    if (!("captures" in site)) return;
    const blocks = siteBlocks(site);
    for (const block of blocks) {
      if (creators.has(block)) refuse(placeOf(at), `creates block ${block} a second time`);
      creators.set(block, at);
    }
    if (site.captures.length > 0 && blocks.length === 0)
      refuse(`${placeOf(at)}.captures`, "must be empty without a block");
    if (playsMedia(site) && site.handle !== null && blocks.length === 0)
      refuse(`${placeOf(at)}.handle`, "must be null without a block that waits for it");
  });
  return creators;
}

/** The variables with their scopes, in whose records each name stands once, and by what declares them. */
function declarations(
  table: TableFacts,
  numbered: Numbered,
  creators: ReadonlyMap<number, number>,
): Declared {
  const parameters = new Map<number, Variable[]>();
  const selves = new Map<number, Variable>();
  const loops = new Map<number, Variable[]>();
  const names = new Set<string>();
  const add = (lists: Map<number, Variable[]>, at: number, variable: Variable): void => {
    const list = lists.get(at);
    if (list === undefined) lists.set(at, [variable]);
    else list.push(variable);
  };
  const variables = table.variables.map((row, id): Variable => {
    const place = `.variables[${id}]`;
    const { name, kind } = row;
    const scope = scopeOf(row, place, numbered);
    const lastingId = row.kind === "root" ? lastingIdOf(row) : {};
    const variable: Variable = { id, name, ...lastingId, kind, scope };
    const key = `${scope.kind} ${scope.at} ${name}`;
    if (names.has(key)) refuse(`${place}.name`, "is in its scope already");
    names.add(key);
    if (kind === "parameter") {
      if (creators.has(row.functionId)) refuse(`${place}.functionId`, "names a block");
      add(parameters, row.functionId, variable);
    }
    if (kind === "loop") add(loops, row.loop, variable);
    if (kind === "self") {
      const creator = creators.get(row.functionId);
      if (creator === undefined || !playsMedia(numbered.sites[creator]))
        refuse(`${place}.functionId`, "names no block of a play");
      if (selves.has(row.functionId)) refuse(place, "is its block's second handle");
      selves.set(row.functionId, variable);
    }
    return variable;
  });
  numbered.sites.forEach((site, at) => {
    if (site.kind !== "loopStart" || site.loopKind !== "for") return;
    const count = loops.get(at)?.length ?? 0;
    if (count < 1 || count > 2) refuse(numbered.placeOf(at), "must bind one variable or two");
  });
  return { variables, parameters, selves, loops };
}

/** Where the record of the variable of `row`, which stands at `place`, opens. */
function scopeOf(
  row: TableFacts["variables"][number],
  place: string,
  { bodies, sites, regionOf }: Numbered,
): Variable["scope"] {
  switch (row.kind) {
    case "root": {
      const { functionId, start } = regionOf(row.at);
      if (functionId !== null || start !== row.at)
        refuse(`${place}.at`, "must be where a file's root opens");
      return { kind: "region", at: row.at };
    }
    case "parameter":
    case "self":
      return { kind: "region", at: bodies[row.functionId - 1]!.start };
    case "loop": {
      const site = sites[row.loop]!;
      if (site.kind !== "loopStart" || site.loopKind !== "for")
        refuse(`${place}.loop`, "names no for loop");
      return { kind: "loop", at: row.loop };
    }
    case "local": {
      const { kind, at } = row.scope;
      const opens = {
        // (a root's own variable is of the kind `root`)
        region: regionOf(at).functionId !== null && regionOf(at).start === at,
        scope: sites[at]!.kind === "enterScope",
        loop: sites[at]!.kind === "loopStart",
      };
      if (!opens[kind]) refuse(`${place}.scope.at`, `must be where a ${kind} opens`);
      return row.scope;
    }
  }
}

/** The names `main.tease`'s start declares, the only place where a declaration stands. */
function startupNames({ sites, placeOf }: Numbered): readonly string[] {
  const names = startupDeclarations(sites).map(({ name }) => name);
  const known = new Set<string>();
  names.forEach((name, at) => {
    if (known.has(name)) refuse(`${placeOf(at)}.name`, "is declared already");
    known.add(name);
  });
  const past = sites.findIndex((site, at) => at >= names.length && isDeclaration(site));
  if (past >= 0) refuse(placeOf(past), "declares past the start of main.tease");
  return names;
}

function fileRows(
  table: TableFacts,
  { roots, bodies }: Numbered,
  slots: Slots,
  startup: number,
): readonly FileFacts[] {
  let last = 0;
  return roots.map((root, at) => {
    const file = table.files[at]!;
    const { path, tags, functions, labels } = file;
    last += functions.length;
    // (`main.tease` is entered after its declarations)
    const entry = at === 0 ? root.start + startup : root.start;
    // (ascending)
    if (labels.length > 0 && !(labels[0]! >= entry && labels.at(-1)! < root.end))
      refuse(`.files[${at}].labels`, "must be in the file's own root, from its entry");
    return {
      path,
      ...lastingIdOf(file),
      tags,
      startInstruction: root.start,
      entryInstruction: entry,
      rootEndInstruction: root.end,
      endInstruction: functions.length === 0 ? root.end : bodies[last - 1]!.end,
      slots: slots.of.get(root)!,
    };
  });
}

function functionRows(
  table: TableFacts,
  { bodies, sites }: Numbered,
  creators: ReadonlyMap<number, number>,
  { variables, parameters, selves }: Declared,
  slots: Slots,
): readonly FunctionFacts[] {
  const rows = table.files.flatMap(({ functions }) => functions);
  // One list for all blocks of one instruction.
  const captured = new Map<number, readonly Variable[]>();
  const capturedAt = (creator: number): readonly Variable[] => {
    const site = sites[creator]!;
    let list = captured.get(creator);
    if (list === undefined && "captures" in site) {
      list = site.captures.map((variable) => variables[variable]!);
      captured.set(creator, list);
    }
    return list ?? [];
  };
  return bodies.map((body, at) => {
    const id = at + 1;
    const row = rows[at]!;
    const { name, higherLevel = false } = row;
    const creator = creators.get(id) ?? null;
    if (higherLevel && creator === null)
      refuse(`${body.place}.higherLevel`, "has no meaning of a function no instruction creates");
    const site = creator === null ? null : sites[creator]!;
    const own = parameters.get(id) ?? [];
    const self = selves.get(id);
    return {
      id,
      name,
      ...lastingIdOf(row),
      creator,
      handler: site !== null && "captures" in site ? BLOCK_HANDLERS[site.kind] : null,
      higherLevel,
      file: body.file,
      entryInstruction: body.start,
      endInstruction: body.end,
      parameters: own.map((parameter) => parameter.name),
      parameterSlots: own.map((parameter) => {
        const held = slots.variables.get(parameter.id)!;
        return "slot" in held ? held.slot : null;
      }),
      self: self === undefined ? null : slots.variables.get(self.id)!,
      captured: creator === null ? [] : capturedAt(creator),
      slots: slots.of.get(body)!,
    };
  });
}

/** Each author call, by its call place. */
function authorCalls(
  { sites, placeOf }: Numbered,
  functions: readonly FunctionFacts[],
  { temporaries }: Slots,
): ReadonlyMap<ResumePlace, ProgramCall> {
  const calls = new Map<ResumePlace, ProgramCall>();
  sites.forEach((site, at) => {
    if (!callsFunction(site)) return;
    const { functionId, arguments: given, destination } = site;
    const { creator, parameters } = functions[functionId - 1]!;
    if (creator !== null) refuse(`${placeOf(at)}.functionId`, "names a block, which nothing calls");
    const past = given.findIndex((parameter) => parameter >= parameters.length);
    if (past >= 0)
      refuse(`${placeOf(at)}.arguments[${past}]`, "names no parameter of the function");
    const place = beforePlace(at);
    calls.set(place, {
      place,
      functionId,
      supplied: [...given].sort((a, b) => a - b),
      destination: temporaries.get(destination)!.slot,
    });
  });
  return calls;
}

/** Every draw of each instruction: its operands', which the table lists, and then its entry's. */
function allDraws(
  table: TableFacts,
  sites: readonly ProgramSite[],
  places: readonly ProgramPlace[],
): readonly ProgramDraw[] {
  const draws: ProgramDraw[] = [];
  const spanOf = (at: number) => places[at]!.span;
  let next = 0;
  const listed = () => {
    const row = table.draws[next];
    return row === undefined ? undefined : places[row.at]!;
  };
  sites.forEach((site, instruction) => {
    for (let place = listed(); place?.instruction === instruction; place = listed()) {
      draws.push({ instruction, kind: table.draws[next]!.kind, span: place.span });
      next += 1;
    }
    for (const { kind, span } of entryDraws(site, spanOf)) draws.push({ instruction, kind, span });
  });
  if (next < table.draws.length)
    refuse(`.draws[${next}]`, "must not be of an instruction before the last one's");
  return draws;
}

/** Each play whose blocks wait for its handle, up to the instruction that stores it: the next that clears nothing. */
function heldHandles({ sites, placeOf }: Numbered): ResumeLayout["handles"] {
  const handles: ResumeLayout["handles"][number][] = [];
  sites.forEach((site, play) => {
    if (!playsMedia(site) || site.handle === null) return;
    const store = stepAfterClears(sites, play);
    const stored = sites[store]!;
    if (stored.kind !== "declareBinding" && !hasRole(stored, "assignment"))
      refuse(`${placeOf(play)}.handle`, "has no store after it");
    handles.push({ play, temporary: site.handle, store });
  });
  return handles;
}

function resumeRows(
  table: TableFacts,
  numbered: Numbered,
  files: readonly FileFacts[],
  functions: readonly FunctionFacts[],
): ResumeRows {
  const { sites, regions } = numbered;
  return rowsOf({
    files: files.map((file, at) => ({ ...file, labels: table.files[at]!.labels })),
    functions,
    steps: sites,
    regions,
    waitsAt: (index) => {
      const site = sites[index]!;
      return site.kind === "say" ? site.waits : instructionWaits(site);
    },
    boundaries: table.boundaries,
    untaken: table.untaken,
    handles: heldHandles(numbered),
  });
}
