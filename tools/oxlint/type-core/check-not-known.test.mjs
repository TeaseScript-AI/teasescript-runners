import assert from "node:assert/strict";
import test from "node:test";
import { Project, ts } from "ts-morph";

import { notKnownDiagnostics } from "./check-not-known.mjs";

const VALUES = `
interface Any { readonly element: Value | null }
export interface KnownValue extends Any {
  readonly known: true; readonly outside: false; readonly unknown: false; readonly kinds: number;
}
export interface OutsideValue extends Any {
  readonly known: false; readonly outside: true; readonly unknown: false;
}
export type Value = KnownValue | OutsideValue;
export const namedKinds = (value: Value): number => (value as KnownValue).kinds;
export declare const values: { with(value: Value, made: { kinds?: number; marks?: number }): Value };
`;

/** The lines that the check refuses in `body`, a file of the walk that has the doors of the values. */
function refused(body, from = "namedKinds") {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      strict: true,
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  const folder = "/repo/src/type-inference/core/moments";
  project.createSourceFile(`${folder}/values.ts`, VALUES);
  const heading = `import { ${from}, values, type Value } from "./values.js";\n`;
  project.createSourceFile(`${folder}/steps.ts`, heading + body);
  return notKnownDiagnostics(project.getProgram().compilerObject, "/repo").map(
    ({ line, message }) => `${line - 1} ${message.split(":")[0]}`,
  );
}
const OPEN = (value) =>
  `\`${value}\` may be data from outside here, which is of any kind besides those it names`;

test("refuses the kinds a value names where nobody asked whether data from outside comes beside them", () => {
  assert.deepEqual(
    refused(
      "export function isNull(owner: Value): boolean {\n  return namedKinds(owner) === 1;\n}",
    ),
    [`2 ${OPEN("owner")}`],
  );
  // (by another name, and handed on as a function)
  assert.deepEqual(
    refused("export const a = (v: Value) => k(v) === 1;\nexport const b = [k];", "namedKinds as k"),
    [`1 ${OPEN("v")}`, `2 ${OPEN("k")}`],
  );
  // (a value made anew with other marks may be known where the first was not)
  assert.deepEqual(
    refused("export const a = (v: Value) => values.with(v, { kinds: namedKinds(v), marks: 0 });"),
    [`1 ${OPEN("v")}`],
  );
});

test("accepts them once it was asked, and where the marks stay", () => {
  assert.deepEqual(
    refused(
      "export function a(v: Value): boolean {\n  if (v.outside) return false;\n  return namedKinds(v) === 1;\n}\n" +
        "export const b = (v: Value) => namedKinds(v) === 1 && !v.outside;\n" +
        "export const c = (v: Value) => values.with(v, { kinds: namedKinds(v) & 1 });",
    ),
    [],
  );
});

test("takes a reason above the statement or its function, for the values that it names", () => {
  const reads = "  const kinds = namedKinds(a) & namedKinds(b);\n  return kinds;\n}";
  const heading = "export function both(a: Value, b: Value): number {\n";
  assert.deepEqual(refused(`// NOT KNOWN (a, b): both keep their marks\n${heading}${reads}`), []);
  assert.deepEqual(refused(`${heading}  // NOT KNOWN (a, b): as above\n${reads}`), []);
  assert.deepEqual(refused(`// NOT KNOWN (a): only one of them\n${heading}${reads}`), [
    `3 ${OPEN("b")}`,
  ]);
  assert.deepEqual(refused(`// NOT KNOWN (a, b):\n${heading}${reads}`), [
    "1 Name the value and the reason",
    `3 ${OPEN("a")}`,
    `3 ${OPEN("b")}`,
  ]);
  assert.deepEqual(refused("// NOT KNOWN (a): nothing here reads it\nexport const none = 1;"), [
    "1 No kinds of `a` are read below this line without asking",
  ]);
});
