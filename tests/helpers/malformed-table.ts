import type { GeneratedTable } from "../../src/plan/generated-table.js";

/**
 * A generated table that a test spoils on purpose, or gives as another release's: its fields, each of whatever form, so
 * that a change of a field's form passes it by. A table that a load must take is `satisfies GeneratedTable` instead.
 */
export type MalformedTable = { readonly [Field in keyof GeneratedTable]?: unknown };
