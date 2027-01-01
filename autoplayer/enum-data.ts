// Works out the data of each enum's entry that a line of the script uses, once and beside any play: a mistake in it
// stops a play only where that needs the entry (docs/decisions/0041-enums.md), and GOD's plays may not come there.
import type { ProjectFileCompilation } from "../src/compiler.js";
import type { InstructionPlan } from "../src/plan/model.js";
import { RuntimeFault } from "../src/runtime/errors.js";

/** What stops a play that uses `entry`, as `E.bad`; `at` is `path:line:column` in its data. */
export interface EntryFault {
  readonly entry: string;
  readonly at: string;
  readonly code: string;
  readonly message: string;
}

/** The entry whose data each of `fixed` is, as `E.bad`; `null` for that of a whole enum, which its entries make up. */
export function entriesOf(
  files: readonly ProjectFileCompilation[],
  { fixed }: InstructionPlan,
): (string | null)[] {
  const byStart = files.map(({ program }) => {
    const starts = new Map<number, string | null>();
    for (const { name: of, entries, span } of program.enums ?? []) {
      starts.set(span.start.offset, null);
      for (const { name, data } of entries)
        starts.set((data ?? name).span.start.offset, `${of.name}.${name.name}`);
    }
    return starts;
  });
  return fixed.map(({ file, value }) => {
    const entry = byStart[file]!.get(value.span.so);
    if (entry === undefined)
      throw new Error("GOD cannot check this script's enums: a fixed value is no entry's data.");
    return entry;
  });
}

/** The mistakes that `values`, the program's functions of the plan's fixed values, meet in the data of `entries`. */
export function entryFaults(
  { files, fixed }: InstructionPlan,
  entries: readonly (string | null)[],
  values: readonly (() => void)[] | null,
): EntryFault[] {
  if (values?.length !== fixed.length)
    throw new Error("GOD cannot check this script's enums: the program does not give their data.");
  return entries.flatMap((entry, index) => {
    if (entry === null) return [];
    try {
      values[index]!();
      return [];
    } catch (error) {
      if (!(error instanceof RuntimeFault)) throw error;
      const { code, message, span } = error;
      const { line, column } = span.start;
      const at = `${files[fixed[index]!.file]!.path}:${line + 1}:${column + 1}`;
      return [{ entry, at, code, message }];
    }
  });
}
