import type { PlanSourceLocation } from "./model.js";
import { INSTRUCTION, PLACE, TABLE_FACTS } from "./program-facts.js";
import {
  exactly,
  flag,
  kinds,
  list,
  nullable,
  oneOf,
  type Part,
  record,
  such,
  text,
  type ValueOf,
  whole,
} from "./table-data.js";
import { SPAN_LINES, type Spanned, TABLE_SPAN, type TableSpan } from "./table-spans.js";
import { isRecord } from "../values/records.js";

// The JSON table a generated module comes with: which code it is of, the places that code names, the facts a play
// reads (`program-facts.ts`), and what the debug form's play reads beside them.

export const GENERATED_TABLE_FORMAT = "teasescript-generated-table";
export const GENERATED_TABLE_VERSION = 4;

const LEVEL = such(whole, (level) => level > 0, "must be a whole number from 1");

/** What the unit a stop starts may draw (`StatementUnit`). */
const UNIT = record({ rounds: flag, copy: flag });
/** A mark's; `null` where its instruction cannot draw. */
const MARK_UNIT = nullable(UNIT);

/** A stop's source, which Debug marks from its start to its end: never empty. */
const MARK_SPAN = such(TABLE_SPAN, ([, length]) => length > 0, "must end after it starts");

const DEBUG = record({
  /** The statement stops, in order; a `repeat`'s or `for`'s two share the loop's header. */
  marks: list(
    kinds({
      statement: { instruction: INSTRUCTION, span: MARK_SPAN, unit: MARK_UNIT },
      // `inside`: whether it stands in the loop whose head starts there, as a `while`'s does, or before the instruction.
      test: { instruction: INSTRUCTION, inside: flag, span: MARK_SPAN, unit: MARK_UNIT },
      rounds: { entry: INSTRUCTION, round: INSTRUCTION, span: MARK_SPAN, unit: MARK_UNIT },
    }),
  ),
  /** The instructions that can draw with no mark before them (`drawUnits`). */
  units: list(record({ instruction: INSTRUCTION, unit: UNIT })),
  /** `eventEdges`' rows. `trigger`: only the driver holds there (#4387). */
  events: list(
    record(
      { role: oneOf("entry", "label", "await", "completedCall", "boundary"), resume: whole },
      { trigger: exactly("transferCleanup") },
    ),
  ),
  /** The reads of a prepared reference that a method is called on. */
  receivers: list(record({ at: PLACE, temporary: whole })),
});

const TABLE = record(
  {
    format: exactly(GENERATED_TABLE_FORMAT),
    version: exactly(GENERATED_TABLE_VERSION),
    generator: LEVEL,
    /** The interface level of the entries the module calls (`RUNTIME_ABI`), which a build load requires to be its own. */
    runtimeAbi: LEVEL,
    /** The plan it was generated from, as Debug's source sidecar binds to it (`validatedPlanSha256`). */
    planSha256: such(text, (hash) => /^[0-9a-f]{64}$/u.test(hash), "must be a SHA-256"),
    facts: TABLE_FACTS,
    /**
     * By their ID: an instruction, for its own span, or one operand of it. The file follows from the instruction. The
     * instructions of `openingInstructions` come first.
     */
    places: list<number | { readonly instruction: number; readonly span: TableSpan }>(placeRow()),
    /** By file: what gives the spans in its source their lines and columns. */
    spanLines: list(SPAN_LINES),
  },
  {
    /**
     * Only for a module generated under `unadmitted: "stop"` (`GenerationOptions`), a test instrument: a build load
     * refuses such a table unless a test asks for it.
     */
    unadmitted: exactly("stop"),
    /** Only in the debug form (`GenerationOptions.form`). */
    debug: DEBUG,
  },
);

function placeRow(): Part<number | { readonly instruction: number; readonly span: TableSpan }> {
  const operand = record({ instruction: INSTRUCTION, span: TABLE_SPAN });
  return { fault: (value, named) => (isRecord(value) ? operand : INSTRUCTION).fault(value, named) };
}

/**
 * The instructions a table's places begin with, in the order of the files: where each starts and is entered. A path's
 * preparation is none of them, since its place would be the path's last access or only the parentheses around the path.
 * Its places stand where its code names them, as those of a later preparation do.
 */
export function openingInstructions(
  files: readonly { readonly startInstruction: number; readonly entryInstruction: number }[],
  steps: readonly { readonly kind: string }[],
): ReadonlySet<number> {
  const opening = files.flatMap((file) => [file.startInstruction, file.entryInstruction]);
  return new Set(opening.filter((instruction) => steps[instruction]!.kind !== "prepareReference"));
}

/** The table a generated module comes with: JSON, whose form a build load checks (`loadBuild`). */
export interface GeneratedTable extends ValueOf<typeof TABLE> {}
export type DebugTable = ValueOf<typeof DEBUG>;

/** The debug form's part as the generator makes it and a play reads it. */
export interface DebugRows extends Omit<DebugTable, "marks"> {
  readonly marks: readonly Spanned<DebugTable["marks"][number], PlanSourceLocation>[];
}

/**
 * What is wrong with a part of `value`, a generated table, where it stands first, else `null`: each part alone. What a
 * load checks as it builds a play's indexes, `loadBuild` names.
 */
export function generatedTableFault(value: unknown): string | null {
  const rows = (owner: unknown, part: string): readonly unknown[] => {
    const found = isRecord(owner) ? owner[part] : undefined;
    return Array.isArray(found) ? found : [];
  };
  const facts = isRecord(value) ? value.facts : undefined;
  const files = rows(facts, "files");
  const functions = files.flatMap((file) => rows(file, "functions"));
  const count: Readonly<Record<string, number>> = {
    instruction: [...files, ...functions].reduce<number>(
      (sum, region) => sum + rows(region, "sites").length,
      0,
    ),
    file: files.length,
    variable: rows(facts, "variables").length,
    place: rows(value, "places").length,
  };
  return TABLE.fault(value, (kind, at) =>
    kind === "function" ? at > 0 && at <= functions.length : at < (count[kind] ?? 0),
  );
}
