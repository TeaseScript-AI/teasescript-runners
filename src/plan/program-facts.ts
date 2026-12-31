import {
  compareProjectPaths,
  MAIN_FILE_PATH,
  packageAssetPathProblem,
  packagePathProblem,
} from "../project-paths.js";
import { isOwnRelease } from "../release.js";
import { isCanonicalTagList, type Tag } from "../tags.js";
import { isLastingId } from "../lasting-id.js";
import { type InstructionDraw, OPERAND_DRAW_KINDS } from "./instruction-draws.js";
import type {
  FileStoreCall,
  Instruction,
  LockCall,
  PartCheckPlan,
  PlanSourceLocation,
  StorageKeyPlan,
  TypeCheckPlan,
  TypePlan,
} from "./model.js";
import type { Variable } from "./names.js";
import { MISSING_KINDS } from "./model.js";
import type { ResumeRows } from "./resume-rows.js";
import type { RegionSlotFacts, VariableSlot } from "./table-slots.js";
import type { ResumePlace } from "./instruction-places.js";
import {
  ascending,
  distinct,
  exactly,
  type Fielded,
  type Fields,
  filled,
  flag,
  kinds,
  list,
  nullable,
  numberOf,
  oneOf,
  optional,
  ordered,
  type Part,
  record,
  such,
  text,
  type ValueOf,
  whole,
} from "./table-data.js";
import { type Spanned, TABLE_SPAN, type TableSpan } from "./table-spans.js";
import {
  validateOptionalPartChecks,
  validateOptionalTypeCheck,
  validateTypePlan,
} from "./validation/type-plans.js";
import type { PlanValidationError } from "./validation-support.js";

// What a play reads of its plan, as the generated table carries it beside its module (ADR 0028 point 1). Something reads
// each field, and none repeats what another holds; one that a key of another row answers may stand (#9394). A load
// checks the form by what the descriptions here say and by the reader's checks across rows; what neither tells stands in
// `src/plan/README.md`.

/** A part of a plan that plan validation has a check for, under `key` of its owner. */
function planPart<Value>(
  key: string,
  check: (owner: Record<string, unknown>, errors: PlanValidationError[]) => void,
): Part<Value> {
  return {
    fault: (value) => {
      const errors: PlanValidationError[] = [];
      check({ [key]: value }, errors);
      const [first] = errors;
      return first === undefined ? null : `${first.path.slice(key.length + 1)}: ${first.message}`;
    },
  };
}

export const INSTRUCTION = numberOf("instruction");
const FILE = numberOf("file");
/** An author function or a block, by its ID: its number among the functions of all files, from 1. */
const FUNCTION = numberOf("function");
const VARIABLE = numberOf("variable");

const TYPE = planPart<TypePlan>("type", (owner, errors) =>
  validateTypePlan(owner.type, ".type", errors),
);
const TYPE_CHECK = planPart<TypeCheckPlan>("typeCheck", (owner, errors) =>
  validateOptionalTypeCheck(owner, "", errors),
);
const PART_CHECKS = planPart<readonly PartCheckPlan[]>("partChecks", (owner, errors) =>
  validateOptionalPartChecks(owner, "", errors),
);

/** An operand of an instruction, by the place of the table that has its span. */
export const PLACE = numberOf("place");

/** Beside a name, the ID its source gives it there. */
const ITS_LASTING_ID = such(text, isLastingId, "must be a lasting ID");
const LASTING_ID = optional(ITS_LASTING_ID);

/** `InstructionPlan.keys`, as the plan and the table have it. */
export const STORAGE_KEYS: Part<readonly StorageKeyPlan[]> = such(
  ordered(
    list(
      record({
        name: such(text, (name) => name !== "", "must have a sign"),
        lastingId: ITS_LASTING_ID,
        family: optional(exactly(true)),
      }),
    ),
    (key, before) =>
      before.name === key.name
        ? key.family === true && before.family === undefined
        : before.name < key.name,
    "must follow the one before it in name order, a whole key before a family",
  ),
  (keys) => new Set(keys.map(({ lastingId }) => lastingId)).size === keys.length,
  "must give each key a lasting ID of its own",
);

/** The checks a stored value has to pass, as the instruction that stores it says. */
const CHECKS = record({ typeCheck: nullable(TYPE_CHECK), partChecks: nullable(PART_CHECKS) });

/** What an instruction that gives a variable a value says of a `load` that is that value; `null` for any other value. */
const LOADED = nullable(record({ load: PLACE, checks: CHECKS }));

/** The variables an instruction's blocks share with it, in the order its `captures` name them. */
const CAPTURES = distinct(list(VARIABLE), (variable) => variable);

/** `files`: whether the call writes `files:`. */
const FILE_STORE_CALLS = {
  fileFromBase64: {},
  fileToBase64: {},
  hashFile: {},
  toJson: { files: flag },
  fromJson: { files: flag, expected: nullable(TYPE) },
} as const satisfies Record<FileStoreCall, Fields>;

/** `key`: whether the call writes `key:`. */
const LOCK_CALLS = {
  encryptText: {},
  encryptFile: {},
  decryptText: { key: flag },
  decryptFile: { key: flag },
} as const satisfies Record<LockCall, Fields>;

/**
 * What a play reads of an instruction of each kind, beside its span. Each kind is named, so a new one is decided here,
 * and `write-program-facts.ts` gives its fields. A field that names a temporary is checked by its name
 * (`TEMPORARY_FIELDS`).
 */
export const SITES = {
  // `declaredIn`: whose source declares it, its instruction being in `main.tease`'s start.
  declareGlobal: { name: text, lastingId: LASTING_ID, declaredIn: FILE, loaded: LOADED },
  declareSpeaker: { name: text, lastingId: LASTING_ID, declaredIn: FILE },
  setDefaultSpeaker: {},
  copyPlayerProfile: {},
  enterScope: {},
  leaveScope: {},
  declareBinding: { loaded: LOADED },
  prepareReference: {},
  // `index`: the temporary that holds the index of the element it writes, where one does.
  validateAssignmentTarget: { index: nullable(whole) },
  assign: { loaded: LOADED, index: nullable(whole) },
  validateCallReceiver: {},
  evaluate: {},
  jumpIfFalse: { target: INSTRUCTION },
  jump: { target: INSTRUCTION },
  loopStart: { loopKind: oneOf("repeat", "for", "while"), target: INSTRUCTION },
  loopControl: {},
  // `probe`: the `load` it tries before that load's own default runs. `checks`: those of the next instruction, where
  // that one gives this value to a variable.
  storeTemporary: { probe: nullable(PLACE), checks: nullable(CHECKS) },
  prepareSaySpeaker: {},
  prepareSayContextualSpeaker: {},
  prepareSayText: {},
  prepareInteractionSpeaker: {},
  clearTemporary: {},
  clearTemporaries: {},
  // `arguments`: the parameters it gives, in the order the call writes them, by their number among the function's.
  callFunction: {
    functionId: FUNCTION,
    arguments: distinct(list(whole), (parameter) => parameter),
    destination: whole,
  },
  bindSuppliedParameter: {},
  beginFunctionDefaults: {},
  prepareParameterDefault: {},
  bindDefaultParameter: {},
  enterFunctionBody: {},
  returnValue: {},
  returnVoid: {},
  // `waits`: whether it may hold for reading time. `selective`: whether it stages its message selectively. The others:
  // the temporaries its entry takes them from.
  say: { waits: flag, selective: flag, text: nullable(whole), presentation: nullable(whole) },
  // `ranged`: its duration, where its entry draws it from a range.
  wait: { command: oneOf("wait", "timer"), ranged: nullable(PLACE) },
  // `draws`: whether its entry draws its duration from a range, and then that of each later round too.
  startTimer: {
    block: nullable(FUNCTION),
    duration: PLACE,
    draws: oneOf("none", "first", "rounds"),
    captures: CAPTURES,
  },
  showImage: {},
  showCamera: {},
  hideCamera: {},
  showPermanentButton: { block: FUNCTION, persist: flag, captures: CAPTURES },
  storageWrite: {},
  // `handle`: where its blocks wait for the next store of its handle, the temporary that holds it until then.
  playMedia: {
    media: oneOf("audio", "video"),
    async: flag,
    file: PLACE,
    repeat: kinds({ once: {}, indefinite: {}, value: { value: PLACE }, times: { count: PLACE } }),
    startAt: nullable(PLACE),
    endAt: nullable(PLACE),
    volume: nullable(PLACE),
    cues: list(record({ kind: oneOf("at", "beforeEnd"), offset: PLACE, block: FUNCTION })),
    finish: nullable(FUNCTION),
    captures: CAPTURES,
    handle: nullable(whole),
  },
  stopAudio: {},
  interaction: { destination: nullable(whole) },
  capture: { destination: whole },
  fileStore: { call: kinds(FILE_STORE_CALLS) },
  // `password`: how it gets one.
  lock: { call: kinds(LOCK_CALLS), password: nullable(oneOf("written", "field", "hintedField")) },
  goto: { target: INSTRUCTION },
  transfer: {
    mode: oneOf("goto", "call"),
    destination: kinds({
      file: { file: FILE },
      pick: { files: distinct(filled(FILE), (file) => file) },
      missing: {
        what: oneOf(...MISSING_KINDS),
        name: such(text, (name) => name !== "", "must not be empty"),
      },
      computed: {},
    }),
  },
  end: {},
  exit: {},
} as const satisfies Record<Instruction["kind"], Fields>;

type SiteFields = typeof SITES;
type BareKind = {
  [K in keyof SiteFields]: keyof SiteFields[K] extends never ? K : never;
}[keyof SiteFields];

/** What a play reads of one instruction: its kind, its span and that kind's facts. */
export type ProgramSite = { readonly span: PlanSourceLocation } & (
  | { readonly kind: BareKind }
  | {
      readonly [K in Exclude<keyof SiteFields, BareKind>]: { readonly kind: K } & Fielded<
        SiteFields[K]
      >;
    }[Exclude<keyof SiteFields, BareKind>]
);

/** A site as a table has it. */
export type SiteRow = Spanned<ProgramSite, TableSpan>;

// EVIDENCE: definition: `SiteRow` is each kind of `SITES` with its fields and the span every instruction has.
const SITE = kinds(
  Object.fromEntries(
    Object.entries<Fields>(SITES).map(([kind, fields]) => [kind, { span: TABLE_SPAN, ...fields }]),
  ),
) as Part<SiteRow>;

/** What a play reads of an instruction of `Kind`. */
export type SiteOf<Kind extends ProgramSite["kind"]> = ProgramSite & { readonly kind: Kind };

/**
 * A region's slots in `regionSlots`' order: a variable by its number, which stands for its whole record where blocks
 * share it, the first of those in it; a temporary by its own; and a loop's state by a mark, which stands for the next loop
 * of the region that has any.
 */
const SLOTS = list(
  kinds({
    variable: { variable: VARIABLE },
    temporary: {
      id: whole,
      holds: kinds({
        value: {},
        preparedReference: { keepsRoot: flag },
        preparedText: {},
        preparedSpeaker: {},
      }),
    },
    loop: {},
  }),
);

/** A variable, with what declares it; its scope follows from that but for a `local`. */
const VARIABLE_ROW = kinds({
  /** A file's own, whose root region opens at `at`. */
  root: { name: text, lastingId: LASTING_ID, at: INSTRUCTION },
  local: { name: text, scope: record({ kind: oneOf("region", "scope", "loop"), at: INSTRUCTION }) },
  /** One of a function's, in the function's order. */
  parameter: { name: text, functionId: FUNCTION },
  /** What a `for` binds: one, or its key and then its value. */
  loop: { name: text, loop: INSTRUCTION },
  /** A media block's own handle. */
  self: { name: text, functionId: FUNCTION },
});

const PACKAGE_PATH = such(
  text,
  (path) => packagePathProblem(path) === null,
  "must be a package path",
);
const ASSET_PATH = such(
  text,
  (path) => packageAssetPathProblem(path) === null,
  "must be a path in the package",
);
const TAGS: Part<readonly Tag[]> = {
  fault: (value) => (isCanonicalTagList(value) ? null : " must be canonical tags in name order"),
};

const FILES = ordered(
  filled(
    record({
      path: PACKAGE_PATH,
      tags: nullable(TAGS),
      labels: ascending(INSTRUCTION),
      slots: SLOTS,
      sites: filled(SITE),
      functions: list(
        // `higherLevel`: only of a block, which starts over any block of the common level.
        record({
          name: text,
          lastingId: LASTING_ID,
          higherLevel: optional(exactly(true)),
          slots: SLOTS,
          sites: filled(SITE),
        }),
      ),
    }),
  ),
  (file, before) => compareProjectPaths(before.path, file.path) < 0,
  "must follow the one before it in path order",
);

export const TABLE_FACTS = record({
  /**
   * The files, and in each its functions and blocks, with the instructions of its root and of each of those in the
   * plan's order: an instruction's number is its place among them all, a function's or block's ID its place from 1.
   */
  files: such(
    FILES,
    ([main]) => main!.path === MAIN_FILE_PATH,
    `must start with ${MAIN_FILE_PATH}`,
  ),
  /** The variables, by their number. */
  variables: list(VARIABLE_ROW),
  images: ordered(
    list(record({ path: ASSET_PATH, tags: TAGS })),
    (image, before) => before.path < image.path,
    "must follow the one before it in path order",
  ),
  release: nullable(
    record({
      version: such(text, isOwnRelease, "must be whole numbers above 0"),
      updatedBySave: flag,
    }),
  ),
  storageTypes: ordered(
    list(record({ key: text, type: TYPE })),
    (type, before) => before.key < type.key,
    "must follow the one before it in key order",
  ),
  keys: STORAGE_KEYS,
  /** `ResumeLayout.boundaries`. */
  boundaries: ascending(INSTRUCTION),
  /** `ResumeRows.untaken`. */
  untaken: ascending(INSTRUCTION),
  /** The draws of the instructions' operands (`operandDraws`), in their order; an entry's follow (`entryDraws`). */
  draws: list(record({ kind: oneOf(...OPERAND_DRAW_KINDS), at: PLACE })),
});

/** What a generated table holds of its plan. */
export interface TableFacts extends ValueOf<typeof TABLE_FACTS> {}

export type SlotRow = ValueOf<typeof SLOTS>[number];

/** What a play reads of its plan: what the table holds, in the plan's one numbering, and what follows from it. */
export interface ProgramFacts extends Pick<
  TableFacts,
  "images" | "release" | "storageTypes" | "keys"
> {
  /** All of `main.tease`, for what belongs to no instruction. */
  readonly mainSpan: PlanSourceLocation;
  /** The names of the globals and speakers a start declares, in order, which no global of the host may have. */
  readonly startup: readonly string[];
  /** The table's places, by their ID. */
  readonly places: readonly ProgramPlace[];
  readonly files: readonly FileFacts[];
  /** Function ID `n` at `n - 1`. */
  readonly functions: readonly FunctionFacts[];
  /** Each instruction, by its number. */
  readonly sites: readonly ProgramSite[];
  /** Each instruction's region (`regionNumber`). */
  readonly regions: readonly number[];
  readonly variables: readonly Variable[];
  /** Every random draw an instruction can take (`instructionDraws`), in the instructions' order. */
  readonly draws: readonly ProgramDraw[];
  /** The variables each `for` loop binds, one or its key and its value, by its instruction. */
  readonly loops: ReadonlyMap<number, readonly Variable[]>;
  /** The author calls, by their call place `2i`. */
  readonly calls: ReadonlyMap<ResumePlace, ProgramCall>;
  readonly rows: ResumeRows;
  /** By each place of `rows.unstored`, the slot of the play's handle. */
  readonly unstoredHandles: ReadonlyMap<ResumePlace, number>;
}

/** An author call at its call place `2i`, `place`. */
export interface ProgramCall {
  readonly place: ResumePlace;
  readonly functionId: number;
  /** The parameters it gives, by their number among the function's, ascending. */
  readonly supplied: readonly number[];
  /** The slot its result goes to in its region. */
  readonly destination: number;
}

/** The file whose root, functions and blocks hold instruction `at`. */
function containingFile({ regions, functions }: ContainingFacts, at: number): number {
  const region = regions[at]!;
  return region < 0 ? -1 - region : functions[region - 1]!.file;
}

type ContainingFacts = Pick<ProgramFacts, "regions"> & {
  readonly functions: readonly Pick<FunctionFacts, "file">[];
};

/** The file whose source instruction `at` stands in: a declaration's own, which `main.tease`'s start runs. */
export function sourceFile(
  facts: ContainingFacts & Pick<ProgramFacts, "sites">,
  at: number,
): number {
  return siteFile(facts.sites[at]!, containingFile(facts, at));
}

/** The file whose source `site` stands in, which a region of `file` runs (`sourceFile`). */
export function siteFile(site: ProgramSite | SiteRow, file: number): number {
  return "declaredIn" in site ? site.declaredIn : file;
}

/** A place of a generated table: an instruction, the file whose source it stands in, and one span in it. */
export interface ProgramPlace {
  readonly instruction: number;
  readonly file: number;
  readonly span: PlanSourceLocation;
}

export interface ProgramDraw extends InstructionDraw {
  readonly instruction: number;
}

export interface FileFacts extends Pick<TableFacts["files"][number], "path" | "tags"> {
  readonly startInstruction: number;
  readonly entryInstruction: number;
  readonly rootEndInstruction: number;
  readonly endInstruction: number;
  readonly slots: RegionSlotFacts;
}

/** An author function, which no instruction creates, or the block of the timer, media or button at `creator`. */
export interface FunctionFacts {
  readonly id: number;
  readonly name: string;
  readonly lastingId?: string;
  readonly creator: number | null;
  readonly handler: BlockHandler | null;
  readonly higherLevel: boolean;
  /** The file whose source it stands in. */
  readonly file: number;
  readonly entryInstruction: number;
  readonly endInstruction: number;
  readonly parameters: readonly string[];
  /** Each parameter's slot, `null` for one a block shares, a field of the region's record. */
  readonly parameterSlots: readonly (number | null)[];
  /** Where a media block's own handle lives. */
  readonly self: VariableSlot | null;
  /** The variables a block shares with its creator, in the order of the site's `captures`; none of an author function. */
  readonly captured: readonly Variable[];
  readonly slots: RegionSlotFacts;
}

type BlockCreator = Extract<ProgramSite, { readonly captures: unknown }>["kind"];

/** What an instruction that can create blocks makes them the blocks of. */
export const BLOCK_HANDLERS = {
  startTimer: "timer",
  showPermanentButton: "button",
  playMedia: "media",
} as const satisfies Record<BlockCreator, string>;
export type BlockHandler = (typeof BLOCK_HANDLERS)[BlockCreator];

/** The timer, button or media blocks the instruction at `site` creates. */
export function siteBlocks(site: ProgramSite): readonly number[] {
  if (!("captures" in site)) return [];
  switch (site.kind) {
    case "startTimer":
      return site.block === null ? [] : [site.block];
    case "showPermanentButton":
      return [site.block];
    case "playMedia": {
      const cues = site.cues.map(({ block }) => block);
      return site.finish === null ? cues : [...cues, site.finish];
    }
  }
  site satisfies never;
  return [];
}
