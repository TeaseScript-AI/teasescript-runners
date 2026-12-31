import {
  COUNTED_PROGRAM_HEAD,
  DEBUG_PROGRAM_HEAD,
  FIXED_VALUES_END,
  FIXED_VALUES_HEAD,
  PROGRAM_HEAD,
} from "./entries.js";
import type { GeneratedTable } from "../../plan/generated-table.js";

/** Each region's function as a function expression, by the table's ID for an author function or a block. */
export interface ProgramRegions {
  /** Whether the regions are the counted form's, which tell `m` what runs. */
  readonly counted?: boolean;
  readonly files: readonly string[];
  readonly functions: ReadonlyMap<number, string>;
  readonly blocks: ReadonlyMap<number, string>;
  /** The functions of the plan's fixed values, by their index. */
  readonly fixed: readonly string[];
}

/**
 * The module around a program's code: `program` returns `regions` as function expressions, so it declares none however
 * many regions the plan has ("Native bindings"). `constants` holds each constant's JSON text; the pool is JSON text,
 * which engines parse faster than an object literal, and generated code never changes it. Nothing outside `program`
 * holds state, so two sessions share none.
 */
export function programModule(
  table: GeneratedTable,
  constants: readonly string[],
  regions: ProgramRegions,
): string {
  const keyed = (byId: ReadonlyMap<number, string>): string[] =>
    [...byId].map(([id, code]) => `  ${String(id)}: ${code.trimStart()},`);
  const [form, head] = regions.counted
    ? [", counted form", COUNTED_PROGRAM_HEAD]
    : table.debug === undefined
      ? ["", PROGRAM_HEAD]
      : [", debug form", DEBUG_PROGRAM_HEAD];
  const indented = [
    `// TeaseScript program${form}. Generator ${table.generator}. Plan sha256 ${table.planSha256}.`,
    `const K = JSON.parse(${JSON.stringify(`[${constants.join(",")}]`)});`,
    head,
    ...(regions.fixed.length === 0 ? [] : [FIXED_VALUES_HEAD, ...regions.fixed, FIXED_VALUES_END]),
    "  return {",
    "    files: [",
    ...regions.files.map((code) => `${code},`),
    "    ],",
    "    functions: {",
    ...keyed(regions.functions),
    "    },",
    "    blocks: {",
    ...keyed(regions.blocks),
    "    },",
    "  };",
    "}",
    "",
  ].join("\n");
  // The construct walk needs the indentation. A string of the code never holds a line feed, but it can hold U+2028 or
  // U+2029 with spaces after it, where `^` would match too.
  return indented.replace(/\n +/gu, "\n");
}
