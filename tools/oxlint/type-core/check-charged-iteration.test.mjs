import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Project, ts } from "ts-morph";

import {
  CONFIGURED,
  chargedIterationDiagnostics,
  chargedModules,
} from "./check-charged-iteration.mjs";

const ITERATION = `
import type { WorkLedger } from "./budget.js";
export function* each<T>(work: WorkLedger, counter: string, items: Iterable<T>): Generator<T> {
  for (const item of items) {
    work.charge(counter);
    yield item;
  }
}
export function* steps(work: WorkLedger, counter: string, more: () => boolean): Generator<void> {
  while (more()) {
    work.charge(counter);
    yield;
  }
}
export function mapped<T, U>(work: WorkLedger, counter: string, items: Iterable<T>, map: (item: T) => U): U[] {
  const made: U[] = [];
  for (const item of items) {
    work.charge(counter);
    made.push(map(item));
  }
  return made;
}
export function some<T>(work: WorkLedger, counter: string, items: Iterable<T>, test: (item: T) => boolean): boolean {
  for (const item of each(work, counter, items)) if (test(item)) return true;
  return false;
}
`;

const BUDGET = `
export class WorkLedger {
  charge(_counter: string, _units = 1): void {}
}
export function listed(units: number): number {
  return units;
}
export function helper(items: readonly number[]): number {
  return items.length;
}
export function joinParts(...parts: readonly (string | number | readonly string[])[]): string {
  return parts.length === 0 ? "" : "|";
}
`;

const OUTSIDE = new Set([
  "lib:Map",
  "lib:Map.get",
  "lib:Map.set",
  "lib:Math.max",
  "lib:Set",
  "src/budget.ts:WorkLedger.charge",
  "src/budget.ts:listed",
]);

/** One project for every case of this file, so that the library is parsed once: `files` (path to text) are all it holds. */
const project = new Project({
  useInMemoryFileSystem: true,
  compilerOptions: {
    strict: true,
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2023.d.ts"],
  },
});
const held = new Map();
function programOf(files) {
  for (const [path, file] of held)
    if (files[path] === undefined) {
      project.removeSourceFile(file);
      held.delete(path);
    }
  for (const [path, text] of Object.entries(files))
    if (held.get(path)?.getFullText() !== text)
      held.set(path, project.createSourceFile(path, text, { overwrite: true }));
  return project.getProgram().compilerObject;
}

/** The lines the check rejects in `sourceText`, as a narrowing module beside a fixture iterator and ledger. */
function rejected(sourceText) {
  const program = programOf({
    "/repo/src/iteration.ts": ITERATION,
    "/repo/src/budget.ts": BUDGET,
    "/repo/src/narrowing.ts": sourceText,
  });
  return chargedIterationDiagnostics(program, "/repo", {
    files: ["src/narrowing.ts"],
    iteration: "src/iteration.ts",
    charge: "src/budget.ts:WorkLedger.charge",
    outside: OUTSIDE,
  }).map(({ line }) => line);
}

test("allows the charging iterators, listed callables, fixed-size copies and recursion charged on entry", () => {
  const sourceText = `
import { each, some, steps } from "./iteration.js";
import { listed, type WorkLedger } from "./budget.js";
declare const work: WorkLedger;
declare const items: readonly number[];
declare function use(item: unknown): void;
for (const item of each(work, "indexSteps", items)) use(item);
let low = 0;
for (const _ of steps(work, "eventSteps", () => low < 3)) low += 1;
some(work, "eventSteps", items, (item) => item > 0);
const item = { tag: "integer", cert: "def" };
const copy = { ...item, tag: "number" };
const [first, second] = [1, 2];
const table = new Map<string, number>([["a", 1]]);
table.set("b", listed(table.get("a") ?? 0));
const set = new Set<string>();
function climb(depth: number): number {
  work.charge("eventSteps");
  return depth === 0 ? 0 : climb(depth - 1);
}
function down(depth: number): number {
  work.charge("eventSteps");
  return depth === 0 ? 0 : up(depth - 1);
}
function up(depth: number): number {
  work.charge("eventSteps");
  return down(depth);
}
use([copy, first, second, set, climb(1), up(1), Math.max(1, 2)]);
`;
  assert.deepEqual(rejected(sourceText), []);
});

test("rejects raw loops and loops over anything but the charging iterators", () => {
  const sourceText = `
import { each as _each } from "./iteration.js";
import type { WorkLedger } from "./budget.js";
declare const work: WorkLedger;
declare const items: number[];
declare const record: Record<string, number>;
declare function use(item: unknown): void;
for (let index = 0; index < items.length; index += 1) use(items[index]);
for (const key in record) use(key);
while (items.length > 0) items.length = 0;
do use(1); while (items.length > 0);
for (const item of items) use(item);
function shadow(): void {
  work.charge("eventSteps");
  const each = (_work: WorkLedger, _counter: string, list: number[]) => {
    work.charge("eventSteps");
    return list;
  };
  for (const item of each(work, "indexSteps", items)) use(item);
}
shadow();
use(_each);
`;
  assert.deepEqual(rejected(sourceText), [8, 9, 10, 11, 12, 19]);
});

test("rejects walks through recursion, aliases, computed members, unlisted callables and copies", () => {
  const sourceText = `
import type { WorkLedger } from "./budget.js";
import { helper } from "./budget.js";
declare const items: number[];
declare const source: string;
declare const record: Record<string, number>;
declare function use(item: unknown): void;
declare const _work: WorkLedger;
function walk(xs: number[], i = 0): void {
  if (i < xs.length) { use(xs[i]); walk(xs, i + 1); }
}
class Box { get all(): number { return this.sum(0); } sum(i: number): number { return i < items.length ? this.all : 0; } }
const visit = Array.prototype.forEach;
visit.call(items, use);
items["forEach"](use);
source.split(".");
source.replaceAll("x", "y");
Math.max.apply(null, items);
Math.max(...items);
const copy = { ...record };
function* all(): Generator<number> { yield* items; }
helper(items);
items.map((item) => item);
const set = new Set(items);
const keys = Object.keys(record);
const array = Array.from(items);
use([walk, new Box(), copy, all, set, keys, array]);
`;
  assert.deepEqual(
    rejected(sourceText),
    [9, 12, 12, 13, 13, 14, 15, 16, 17, 18, 19, 20, 21, 21, 22, 23, 23, 24, 25, 25, 26, 26],
  );
});

test("rejects a function body that does not charge a positive unit on entry, but an arrow the iterator calls", () => {
  const sourceText = `
import { some } from "./iteration.js";
import type { WorkLedger } from "./budget.js";
declare const work: WorkLedger;
declare const items: number[];
declare const other: { charge(counter: string): void };
function even(n: number): boolean {
  work.charge("eventSteps");
  return n === 0 || odd(n - 1);
}
function odd(n: number): boolean {
  return n !== 0 && even(n - 1);
}
const search = (n: number): number => (n === 0 ? 0 : search(n - 1));
function remembered(n: number): number {
  if (n > 0) return n;
  work.charge("eventSteps");
  return 0;
}
function nothing(): void {
  work.charge("eventSteps", 0);
}
function counted(n: number): void {
  work.charge("eventSteps", n + 1);
}
function twice(): void {
  work.charge("eventSteps", 2);
}
function spelled(): void {
  other.charge("eventSteps");
}
class Walk {
  constructor() {}
  get size(): number {
    return items.length;
  }
  set size(_: number) {}
  step(): number {
    return 1;
  }
}
const descend = (function down(i: number): number {
  return i < items.length ? down(i + 1) : i;
})(0);
const table = {
  run(): number {
    return 1;
  },
};
some(work, "eventSteps", items, (item) => item > 0);
some(work, "eventSteps", items, function (item) {
  return item > 0;
});
function shadow(): boolean {
  work.charge("eventSteps");
  const some = (_work: WorkLedger, _counter: string, list: number[], test: (item: number) => boolean) => {
    work.charge("eventSteps");
    return list.length > 0 && test(0);
  };
  return some(work, "eventSteps", items, (item) => item > 0);
}
const charged = (n: number): number => {
  work.charge("eventSteps");
  return n === 0 ? 0 : charged(n - 1);
};
export const all = [charged(1), search(1), remembered(1), nothing(), counted(1), twice(), spelled(), new Walk(), descend, table, shadow()];
`;
  assert.deepEqual(rejected(sourceText), [11, 14, 15, 20, 23, 29, 33, 34, 37, 38, 42, 46, 51, 60]);
});

test("rejects functions used as values unless charged on entry, and objects converted to text", () => {
  const sourceText = `
import { some } from "./iteration.js";
import type { WorkLedger } from "./budget.js";
declare const work: WorkLedger;
declare const items: number[];
function positive(item: number): boolean {
  return item > 0;
}
function counted(item: number): boolean {
  work.charge("eventSteps");
  return item > 0;
}
some(work, "eventSteps", items, positive);
some(work, "eventSteps", items, counted);
const table = { run: (n: number): number => (n === 0 ? 0 : table.run(n - 1)) };
const text = \`\${items}\`;
const sum = "" + items;
const size = \`\${items.length}\` + items.length;
const number = Number(items);
export const all = [table, text, sum, size, number];
`;
  assert.deepEqual(rejected(sourceText), [6, 15, 16, 17, 19]);
});

function configuredLines(file, source, others = {}) {
  const [chargeFile] = CONFIGURED.charge.split(":");
  const files = { [`/repo/${chargeFile}`]: BUDGET, [`/repo/${CONFIGURED.iteration}`]: ITERATION };
  assert.ok(CONFIGURED.files.includes(file), `${file} is in the configured scope`);
  for (const checked of CONFIGURED.files)
    files[`/repo/${checked}`] = checked === file ? source : (others[checked] ?? "export {};\n");
  for (const [path, text] of Object.entries(others)) files[`/repo/${path}`] ??= text;
  return chargedIterationDiagnostics(programOf(files), "/repo", CONFIGURED)
    .filter(({ fileName }) => fileName === file)
    .map(({ line }) => line);
}

const objectsLines = (source, others) =>
  configuredLines("src/type-inference/core/contract/objects.ts", source, others);

const backendLines = (source, others) =>
  configuredLines("src/type-inference/core/backend.ts", source, others);

test("a variable-cost syntax helper needs a row at its resolved adapter site", () => {
  const source = `
import { expressionParts as parts } from "../../expression-children.js";
import type { WorkLedger } from "./budget.js";
function answerAt(work: WorkLedger, expression: readonly number[]) {
  work.charge("regionSteps");
  return parts(expression);
}
function outsideAdapter(expression: readonly number[]) {
  return parts(expression);
}
`;
  assert.deepEqual(
    backendLines(source, {
      "src/expression-children.ts":
        "export function expressionParts(xs: readonly number[]) { return xs.slice(); }",
    }),
    [6],
  );
});

test("an adapter may build a fixed set but needs a precharge row to copy a variable list", () => {
  const source = `
import type { WorkLedger } from "./budget.js";
function occurrence(work: WorkLedger, values: readonly string[]) {
  work.charge("regionSteps");
  const fixed = new Set(["fixed"]);
  const copied = new Set(values);
  return { fixed, copied };
}
`;
  assert.deepEqual(backendLines(source), [6]);
});

test("an adapter's name declared in a form the rule does not enter is reported, its body unread", () => {
  const source = `
import type { WorkLedger } from "./budget.js";
export const proofsOf = (work: WorkLedger, values: readonly string[]) => {
  work.charge("regionSteps");
  return new Set(values);
};
`;
  assert.deepEqual(backendLines(source), [3]);
});

test("a getter read by destructuring or by a literal or computed key goes through the getter check", () => {
  const source = `
import type { WorkLedger } from "./budget.js";
class Ledger { get total(): number { return 0; } }
function answerAt(work: WorkLedger, ledger: Ledger, key: "total") {
  work.charge("regionSteps");
  const { total } = ledger;
  return total + ledger["total"] + ledger[key];
}
`;
  assert.deepEqual(backendLines(source), [6, 7, 7]);
});

test("a named charge must stand, in its order, in the function its row names", () => {
  const options = `
function regionalOptions(options: number, regional: string, debit: (units: number) => void): number {
  debit(regional.length);
  return options;
}
`;
  const output = (first) => `${options}
export function regionalOutput(request: { options: number }, regional: string, debit: (units: number) => void) {
  ${first}
  return request;
}
`;
  assert.deepEqual(
    backendLines(output("const options = regionalOptions(request.options, regional, debit);")),
    [],
  );
  for (const first of [
    "const asked = { options: request.options };",
    "const asked = { options: regionalOptions(request.options, regional, debit) };",
    "const options = regional === '' ? regionalOptions(request.options, regional, debit) : 0;",
  ])
    assert.deepEqual(backendLines(output(first)), [7], first);
});

test("the configured checker covers objects.ts: a raw loop there is rejected, a charged one accepted (#1747)", () => {
  // (through the configured scope itself: dropping objects.ts from it lets the raw loop pass, and this fails)
  const lines = objectsLines(`
import { each } from "../charged-iteration.js";
import type { WorkLedger } from "../budget.js";
declare const work: WorkLedger;
export function raw(items: readonly number[]): number {
  work.charge("objectSteps");
  let total = 0;
  for (const item of items) total += item;
  return total;
}
export function charged(items: readonly number[]): number {
  work.charge("objectSteps");
  let total = 0;
  for (const item of each(work, "objectSteps", items)) total += item;
  return total;
}
`);
  // (the raw loop's line, and nothing in the charged function: its items an entry's input)
  assert.deepEqual(lines, [8]);
});

test("the checker covers each module of narrowing/ and region/, a new one too, but those it names (#7340, #7648)", () => {
  const root = mkdtempSync(join(tmpdir(), "charged-modules-"));
  try {
    const core = "src/type-inference/core";
    for (const file of ["narrowing/new.ts", "narrowing/deep/new.ts", "region/new.ts"].concat(
      ["narrowing/kind-bits.ts", "narrowing/README.md", "region/debit.ts", "solver.ts"], // (not checked)
    )) {
      mkdirSync(dirname(join(root, core, file)), { recursive: true });
      writeFileSync(join(root, core, file), "");
    }
    const named = ["contract/objects.ts", "flow-graph/live-paths.ts", "backend.ts"];
    assert.deepEqual(
      chargedModules(root).sort(),
      [...named, "narrowing/new.ts", "narrowing/deep/new.ts", "region/new.ts"]
        .map((file) => `${core}/${file}`)
        .sort(),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // (through the configured scope itself: dropping either file from it lets the uncharged body pass, and this fails)
  for (const file of ["mentions.ts", "validity.ts"])
    assert.deepEqual(
      configuredLines(
        `src/type-inference/core/narrowing/${file}`,
        "\nexport function uncharged(): number {\n  return 1;\n}\n",
      ),
      [2],
    );
});

test("a call that resolves to a retained maker hands it no entries, or entries written out, however its callee is written (#7340)", () => {
  const lines = configuredLines(
    "src/type-inference/core/narrowing/mentions.ts",
    `
import { Retained } from "../retained/retained.js";
import type { WorkLedger } from "../budget.js";
declare const work: WorkLedger;
declare const seed: readonly number[];
const make = Retained.set;
const { set } = Retained;
class Factory {
  #make!: typeof Retained.set;
  copy(): unknown {
    work.charge("indexSteps");
    ({ "set": this.#make } = Retained);
    return this.#make("private", seed);
  }
}
export function made(): unknown[] {
  work.charge("indexSteps");
  return [
    make("alias", seed),
    (Retained.set)("parens", seed),
    Retained.set("direct", seed),
    Retained.set("literal", [1]),
    set("destructured", seed),
    (Retained.set<unknown>)("instantiated", seed),
    Retained.set("empty"),
    new Factory().copy(),
  ];
}
`,
    {
      "src/type-inference/core/retained/retained.ts": `
export const Retained = {
  set<T>(_name: string, values: Iterable<T> | null = null): Set<T> {
    return new Set(values ?? []);
  },
};
`,
    },
  );
  // (each call handed \`seed\`: private, alias, parens, direct, destructured, instantiated; not the literal or empty)
  assert.deepEqual(lines, [13, 19, 20, 21, 23, 24]);
});

test("objects.ts calls only its own allowlist, and hands no collection of any size to an allowed call outside OBJECTS_COLLECTIONS (#1747)", () => {
  // (an `object` may be an array; `joinParts` and `keyOf` walk an array part; `keyBelow` is the narrowing modules')
  const DEFINITIONS = `
export function keyOf(place: number, path: readonly string[]): string {
  return path.length === 0 ? String(place) : "|";
}
export function keyBelow(key: string, rest: readonly string[]): string {
  return rest.length === 0 ? key : "|";
}
`;
  const lines = objectsLines(
    `
import { joinParts, type WorkLedger } from "../budget.js";
import { keyBelow, keyOf } from "../definitions.js";
import { mapped } from "../charged-iteration.js";
declare const work: WorkLedger;
export function copy(input: object): object {
  work.charge("objectSteps");
  return { ...input };
}
export function name(input: readonly string[]): string {
  work.charge("objectSteps");
  return joinParts(input);
}
export function scalar(kind: string, at: number): string {
  work.charge("objectSteps");
  return joinParts(kind, at);
}
export function key(input: readonly string[]): string {
  work.charge("objectSteps");
  return keyOf(1, input);
}
export function fixed(): string {
  work.charge("objectSteps");
  return keyOf(1, []);
}
export function below(): string {
  work.charge("objectSteps");
  return keyBelow("1|", []);
}
export function labels(input: readonly string[]): string[] {
  work.charge("objectSteps");
  return mapped(work, "objectSteps", [input], joinParts);
}
export function called(input: readonly string[]): string[] {
  work.charge("objectSteps");
  return mapped(work, "objectSteps", [input], (parts) => joinParts(parts));
}
`,
    { "src/type-inference/core/definitions.ts": DEFINITIONS },
  );
  // (the spread, the array join, the array key, a narrowing modules' call even with a literal array, an allowed function
  // handed as a callback, and the same call in an arrow, now seen with its array; nothing in the scalar join or the
  // literal key. objects.ts's language (`objects-language.mjs`) also rejects the `object` entry parameter (6), the
  // narrowing modules' `keyBelow` as a callee (28), the unadmitted helper `mapped` (32, 36) and the arrow handed to it (36))
  assert.deepEqual(lines, [6, 8, 12, 20, 28, 28, 32, 32, 36, 36, 36]);
});

test("an adapter's name binds only its top-level function in backend.ts", () => {
  const source = `
import { output as regionalOutput } from "./other.js";
import type { WorkLedger } from "./budget.js";
function proofsOf(work: WorkLedger) {
  work.charge("regionSteps");
  return regionalOutput;
}
`;
  assert.deepEqual(
    backendLines(source, {
      "src/type-inference/core/other.ts": "export function output(): number { return 0; }",
    }),
    // (line 6 twice: the name's binding, and the unlisted function it reaches)
    [2, 6, 6],
  );
});

test("each declaration an access resolves to needs its own row, not the first", () => {
  const source = `
import type { WorkLedger } from "./budget.js";
class Counter { get(_key: number): number { return 0; } }
function occurrence(work: WorkLedger, counter: Map<number, number> | Counter) {
  work.charge("regionSteps");
  return counter.get(0);
}
function answerAt(work: WorkLedger, counter: Map<number, number>) {
  work.charge("regionSteps");
  return counter.get(0);
}
`;
  assert.deepEqual(backendLines(source), [6]);
});

test("a getter read by name, a destructuring assignment and a spread over a getter each go through the getter check", () => {
  const read = (statement) => `
import type { WorkLedger } from "./budget.js";
class Ledger { get total(): number { return 0; } }
function answerAt(work: WorkLedger, ledger: Ledger) {
  work.charge("regionSteps");
  let total = 0;
  ${statement}
  return total;
}
`;
  for (const statement of ["total = ledger.total;", "({ total } = ledger);", "void { ...ledger };"])
    assert.deepEqual(backendLines(read(statement)), [7], statement);
});

test("an unresolved callee and a callee in another call form than its row's are reported", () => {
  const source = `
import type { WorkLedger } from "./budget.js";
import { each } from "./charged-iteration.js";
function answerAt(work: WorkLedger, ledger: unknown) {
  work.charge("regionSteps");
  (ledger as any).walk();
  return each;
}
`;
  assert.deepEqual(backendLines(source), [6, 7]);
});

test("a named charge out of its order, or in another function than its row names, is reported", () => {
  const request = `
import type { WorkLedger } from "../budget.js";
export function regionalRequest(work: WorkLedger, own: number): number {
  work.charge("regionSteps");
  return own;
}
`;
  const specialize = (name, charges) =>
    configuredLines(
      "src/type-inference/core/region/specialize.ts",
      `
import type { WorkLedger } from "../budget.js";
import { each } from "../charged-iteration.js";
import { regionalRequest } from "./request.js";
export function ${name}(work: WorkLedger, own: number, callees: readonly number[], debit: (units: number) => void) {
  work.charge("regionSteps");
  ${charges}
  return regionalRequest(work, own);
}
`,
      { "src/type-inference/core/region/request.ts": request },
    );
  const own = "debit(own);";
  const perCallee = 'for (const callee of each(work, "regionSteps", callees)) debit(callee);';
  assert.deepEqual(specialize("requestOf", `${own}\n  ${perCallee}`), []);
  assert.deepEqual(specialize("requestOf", `${own}\n`), [9]);
  assert.deepEqual(specialize("requestOf", `${perCallee}\n  ${own}`), [9]);
  // (lines 7 and 8 too: `debit`'s binding rows name `requestOf` as its caller)
  assert.deepEqual(specialize("elsewhere", `${own}\n  ${perCallee}`), [7, 8, 9]);
});

test("answerAt's syntax-link loop and regionalOptions' debit entry are admitted only in their written form", () => {
  const links = (units) => `
import type { WorkLedger } from "./budget.js";
type Expression =
  | { kind: "propertyAccessExpression"; object: Expression }
  | { kind: "indexExpression"; object: Expression }
  | { kind: "parenthesizedExpression"; expression: Expression }
  | { kind: "identifier" };
function answerAt(work: WorkLedger, node: Expression) {
  work.charge("regionSteps");
  for (
    let link: Expression = node;
    link.kind === "propertyAccessExpression" ||
    link.kind === "indexExpression" ||
    link.kind === "parenthesizedExpression";
    link = link.kind === "parenthesizedExpression" ? link.expression : link.object
  )
    work.charge("regionSteps", ${units});
  return node;
}
`;
  assert.deepEqual(backendLines(links(2)), []);
  assert.deepEqual(backendLines(links(1)), [10]);

  const options = (first) => `
function regionalOptions(options: number, regional: string, debit: (units: number) => void): number {
  ${first}
  return options;
}
`;
  assert.deepEqual(backendLines(options("debit(regional.length);")), []);
  assert.deepEqual(backendLines(options("void regional;")), [2]);
});
