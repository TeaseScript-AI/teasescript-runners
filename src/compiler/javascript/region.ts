import { TRACE_LOCAL } from "./trace-hooks.js";
import { frameCode } from "./entries.js";
import { FRAME_LOCALS, slotDeclarations } from "./expressions.js";
import { writeJson } from "./json.js";
import type { Positions } from "./resume-dispatch.js";

/** A region's code and what its frame declares around it. */
export interface Region {
  /** The function's name: `file<i>` for file `i`'s root region, `f<id>` for author function `id`'s. */
  readonly name: string;
  /** What the `default` case's error calls the region, written into the module as a JSON string. */
  readonly description: string;
  /** How many frame slots it has (`regionSlots`). */
  readonly slots: number;
  readonly checkNumber?: string | undefined;
  /** The most expression slots one of its instructions uses. */
  readonly expressionSlots: number;
  /**
   * One case per start of the region (a file's start and entry, a function's entry), ascending, with its code to the
   * next start.
   */
  readonly cases: readonly { readonly place: number; readonly code: readonly string[] }[];
  /** Whether an entered place needs construct dispatch. */
  readonly dispatches: boolean;
  /** The scale of `cases`' places and of the dispatch, which maps the frame's address to it on entry. */
  readonly positions: Positions;
  /** Whether the region is the debug form's, which reads its value trace at entry. */
  readonly traced?: boolean;
}

/**
 * The region's function in the waiting form (`src/runtime/chain/README.md`, "A region in the waiting form"): `a`, the
 * frame's activation record; its slots from `rt.load(fr)`, `r<j>` and from `FRAME_LOCALS` on `f[j]`; `V()`, the values
 * `rt.save` and `rt.fault` take, promoted slots left off; its code in the cases of the places it is entered at.
 */
export function regionCode(region: Region): string[] {
  const locals = Math.min(region.slots, FRAME_LOCALS);
  const slots = Array.from({ length: locals }, (_, index) => `r${index}`).join(", ");
  return [
    `  function ${region.name}(fr) {`,
    "    const a = fr.activation;",
    ...(region.traced === true ? [`    ${TRACE_LOCAL}`] : []),
    `    const f = ${frameCode("load", "fr")};`,
    ...(locals === 0 ? [] : [`    let [${slots}] = f;`]),
    `    const V = () => [${slots}];`,
    ...slotDeclarations(region.expressionSlots).map((line) => `    ${line}`),
    ...(region.dispatches ? ["    let p = fr.place;"] : []),
    ...(region.positions.entry === null ? [] : [`    ${region.positions.entry}`]),
    "    try {",
    ...(region.checkNumber === undefined ? [] : [`      ${region.checkNumber};`]),
    `      switch (${region.dispatches ? "p" : "fr.place"}) {`,
    ...region.cases.flatMap(({ place, code }) => [
      `        case ${String(place)}:`,
      ...(region.dispatches ? ["          p = -1;"] : []),
      ...code.map((line) => `      ${line}`),
    ]),
    "        default:",
    `          throw new Error("No resume place " + fr.place + " in " + ${writeJson(region.description)} + ".");`,
    "      }",
    "    } catch (e) {",
    `      ${frameCode("fault", "e", "fr", "V()")};`,
    "      throw e;",
    "    }",
    "  }",
  ];
}
