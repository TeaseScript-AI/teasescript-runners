import { PROGRAM_HEAD, DEBUG_PROGRAM_HEAD } from "./entries.js";
import { writeJson } from "./json.js";
import type { GeneratedTable } from "./model.js";

/** Each region's function as a function expression, by the table's ID for an author function or a block. */
export interface ProgramRegions {
  readonly files: readonly string[];
  readonly functions: ReadonlyMap<number, string>;
  readonly blocks: ReadonlyMap<number, string>;
}

/**
 * The module around a program's code: `program(rt)` returns `regions` as function expressions, so it declares none
 * however many regions the plan has ("Native bindings"). The constant pool is JSON text, which engines parse faster
 * than an object literal; generated code never changes it. Nothing outside `program(rt)` holds state, so two sessions
 * share no variable. Where the table has its marks, the debug form: its first line names it, and it is `program(rt, d)`.
 */
export function programModule(
  table: GeneratedTable,
  constants: readonly unknown[],
  regions: ProgramRegions,
): string {
  const keyed = (byId: ReadonlyMap<number, string>): string[] =>
    [...byId].map(([id, code]) => `  ${String(id)}: ${code.trimStart()},`);
  return [
    `// TeaseScript program${table.debug === undefined ? "" : ", debug form"}. Generator ${table.generator}. Plan sha256 ${table.planSha256}.`,
    `const K = JSON.parse(${JSON.stringify(writeJson(constants))});`,
    table.debug === undefined ? PROGRAM_HEAD : DEBUG_PROGRAM_HEAD,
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
}
