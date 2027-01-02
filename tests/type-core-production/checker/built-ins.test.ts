import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DICT_METHODS, DICT_PROPERTIES } from "../../../src/dict-operations.js";
import { unwrap } from "../../../src/expression-children.js";
import { HANDLE_KINDS, HANDLE_MEMBERS } from "../../../src/handle-members.js";
import {
  CORE_RUNTIME_BUILTINS,
  TEASESCRIPT_GRAMMAR_KEYWORDS,
  TEASESCRIPT_PROTECTED_NAMES,
  TEASESCRIPT_PROTECTED_TYPE_NAMES,
} from "../../../src/language-facts.js";
import { LIST_METHODS, LIST_PROPERTIES } from "../../../src/list-methods.js";
import { parse } from "../../../src/parser.js";
import {
  CALENDAR_DURATION_PARTS,
  TEMPORAL_FIELDS,
  TEMPORAL_METHODS,
} from "../../../src/temporal-builtins.js";
import { TEXT_METHODS } from "../../../src/text-operations.js";
import {
  functionRow,
  methodRow,
  propertyRow,
  propertyStoreRow,
} from "../../../src/type-inference/checker/built-ins.js";
import type { Row } from "../../../src/type-inference/checker/forms.js";
import { type Kinds, KindTable, PLAIN_SIDES } from "../../../src/type-inference/checker/kinds.js";
import { CASES, STORES, WITHOUT_ROW } from "./built-ins/cases.js";

/** The kinds of a cell such as `string list[integer null]`. */
// DEPTH: the nesting of a side that a case writes out.
function kindsOf(table: KindTable, cell: string): Kinds {
  const sides = cell.match(/(?:list|set|dict)\[.*?\]|\w+/gu) ?? [];
  return sides.reduce<Kinds>((all, side) => {
    const [, shape, items] = /^(list|set|dict)\[(.*)\]$/u.exec(side) ?? [];
    if (shape === "list" || shape === "set" || shape === "dict")
      return all.or(kindsOf(table, items!).in(shape));
    const plain = PLAIN_SIDES.find((each) => each === side);
    assert.ok(plain !== undefined || side === "nothing", `${side} is a side`);
    return plain === undefined ? all : all.or(table.of(plain));
  }, table.none);
}
interface Line {
  readonly says: string;
  readonly use: string;
  readonly cells: readonly string[];
}
/** Each use with V30's words above it. */
function linesOf(text: string): readonly Line[] {
  const lines: Line[] = [];
  let says = "";
  for (const line of text.trim().split("\n")) {
    const [use, ...cells] = line.split(" | ");
    if (line.startsWith("# ")) says = line.slice(2);
    else lines.push({ says, use: use!, cells });
  }
  return lines;
}
/** The inputs of a line with the one that V30 refuses in its place, and which one that is. */
function wrongInputs(
  table: KindTable,
  inputs: readonly Kinds[],
  cell: string,
): readonly [at: number, inputs: readonly Kinds[]] | null {
  if (cell === "-") return null;
  const [place, sides] = cell.split(": ");
  const at = Number(place) - 1;
  return [at, inputs.map((kinds, index) => (index === at ? kindsOf(table, sides!) : kinds))];
}
const inputsOf = (table: KindTable, cell: string): readonly Kinds[] =>
  cell === "-" ? [] : cell.split(", ").map((each) => kindsOf(table, each));

/** The name and the row of a use, with the arguments as the parser reads them. */
function rowOfUse(use: string): { readonly name: string; readonly row: Row | null } {
  const [line] = parse(`let it = ${use}\n`).program.statements;
  assert.ok(line?.kind === "letStatement", use);
  const node = unwrap(line.initializer);
  if (node.kind === "propertyAccessExpression")
    return { name: node.property.name, row: propertyRow(node.property.name) };
  assert.ok(node.kind === "callExpression", use);
  const callee = unwrap(node.callee);
  if (callee.kind === "identifier")
    return { name: callee.name, row: functionRow(callee.name, node.arguments) };
  assert.ok(callee.kind === "propertyAccessExpression", use);
  return { name: callee.property.name, row: methodRow(callee.property.name, node.arguments) };
}
/** The row for the side of the first input, where that is one. */
const rowFor = (row: Row, [first]: readonly Kinds[]): Row =>
  first?.isOne === true ? (row.of?.(first) ?? row) : row;
/** The places whose input holds a side, or an item, that the row refuses. */
function refusedBy(row: Row, inputs: readonly Kinds[]): readonly number[] {
  const own = rowFor(row, inputs);
  return inputs.flatMap((kinds, at) => {
    const takes = own.needs[at];
    const items = own.items[at] ?? null;
    const fits =
      (takes === undefined || kinds.allowed(takes) === kinds) &&
      (items === null ||
        kinds.collections.every((each) => each.items.allowed(items) === each.items));
    return fits ? [] : [at];
  });
}

test("each built-in takes, gives and does what V30 says", () => {
  const table = new KindTable();
  for (const { use, says, cells } of linesOf(CASES)) {
    const [takes, gives, refuses, marks = ""] = cells;
    const { row } = rowOfUse(use);
    assert.ok(row !== null, `${use} has a row`);
    const inputs = inputsOf(table, takes!);
    const said = `${use} of ${takes}, ${says}`;
    assert.deepEqual(refusedBy(row, inputs), [], said);
    assert.ok(row.gives(inputs, table) === kindsOf(table, gives!), `what comes out of ${said}`);
    const wrong = wrongInputs(table, inputs, refuses!);
    if (wrong !== null) assert.deepEqual(refusedBy(row, wrong[1]), [wrong[0]], said);
    const { alike, change, isOutside, mayFail, waits } = rowFor(row, inputs);
    const own = [
      ...(alike === null ? [] : [`alike=${alike}`]),
      ...(change === null ? [] : [`change=${change}`]),
      ...Object.entries({ isOutside, mayFail, waits }).flatMap(([name, is]) => (is ? [name] : [])),
    ];
    assert.deepEqual(own.sort(), marks.split(" ").filter(Boolean).sort(), said);
  }
});

test("the row of a call says which input is its default, wherever it stands", () => {
  assert.equal(rowOfUse("fromJson(a, default: b, files: c)").row?.other, 1);
  assert.equal(rowOfUse("fromJson(a, files: b, default: c)").row?.other, 2);
  assert.equal(rowOfUse("toNumber(a)").row?.other, null);
});

test("a store into a property takes what V30 says that it holds", () => {
  const table = new KindTable();
  for (const { use, cells } of linesOf(STORES)) {
    const [takes, refuses, says] = cells;
    const row = propertyStoreRow(/\.(\w+)/u.exec(use)![1]!);
    const inputs = inputsOf(table, takes!);
    assert.deepEqual(refusedBy(row, inputs), [], `${use}, ${says}`);
    const wrong = wrongInputs(table, inputs, refuses!);
    if (wrong !== null) assert.deepEqual(refusedBy(row, wrong[1]), [wrong[0]], `${use}, ${says}`);
  }
  const elapsed = [table.of("timer"), table.of("duration")];
  assert.deepEqual(refusedBy(propertyStoreRow("elapsed"), elapsed), [0], "V30 §22: read-only");
});

test("nothing comes out while nobody has said yet what goes in", () => {
  const table = new KindTable();
  for (const use of ["abs(a)", "a.reverse()", "a.length"])
    assert.ok(rowOfUse(use).row!.gives([table.none], table).isEmpty, use);
});

test("every built-in of V30 has a case with its row, or a reason to have none", () => {
  const specification = readFileSync("docs/specifications/accepted-syntaxes-v30.md", "utf8");
  const listed = (pattern: RegExp): string[] =>
    [...specification.matchAll(pattern)].map(([, name]) => name!);
  const noFunctions = new Set<string>([
    ...TEASESCRIPT_GRAMMAR_KEYWORDS,
    ...TEASESCRIPT_PROTECTED_TYPE_NAMES,
  ]);
  const names = new Set([
    // (every method that the text calls, and every function that heads a row of a table)
    ...listed(/\.([A-Za-z]\w*)\(/gu),
    ...listed(/^\| `([A-Za-z]\w*)\(/gmu),
    ...TEASESCRIPT_PROTECTED_NAMES.filter((name) => !noFunctions.has(name)),
    ...CORE_RUNTIME_BUILTINS,
    ...[TEXT_METHODS, LIST_METHODS, DICT_METHODS, TEMPORAL_METHODS].flatMap(Object.keys),
    ...[DICT_PROPERTIES, TEMPORAL_FIELDS, CALENDAR_DURATION_PARTS].flatMap(Object.keys),
    ...Object.keys(LIST_PROPERTIES).map((name) => name.replace("()", "")),
    ...HANDLE_KINDS.flatMap((kind) => [
      ...Object.keys(HANDLE_MEMBERS[kind].methods),
      ...Object.keys(HANDLE_MEMBERS[kind].properties),
    ]),
  ]);
  const shown = new Set(linesOf(CASES).map(({ use }) => rowOfUse(use).name));
  const without = new Set(Object.values(WITHOUT_ROW).flatMap((all) => all.split(/\s+/u)));
  assert.deepEqual(
    [...names].filter((name) => !shown.has(name) && !without.has(name)),
    [],
    "give each a row in built-ins.ts and a case, or name it in WITHOUT_ROW",
  );
  assert.deepEqual(
    [...without].filter(
      (name) =>
        !names.has(name) ||
        (name !== "random" && functionRow(name, []) !== null) ||
        methodRow(name, []) !== null,
    ),
    [],
    "WITHOUT_ROW names only what V30 has and the file has not",
  );
});
