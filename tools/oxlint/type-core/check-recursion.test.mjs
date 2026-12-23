import assert from "node:assert/strict";
import test from "node:test";
import { Project, ts } from "ts-morph";

import { CONFIGURED, checkRecursion, limitIds, recursionDiagnostics } from "./check-recursion.mjs";
import {
  QUALIFIES_ACCEPTED,
  QUALIFIES_REFUSED,
  READS_TEMPORARY_ACCEPTED,
  READS_TEMPORARY_REFUSED,
} from "./check-recursion.fixture.mjs";
import { repositoryRoot } from "../files.mjs";

const CONTINUATION = `
export type CompileTask<T> = Generator<CompileTask<unknown>, T, unknown>;
export function* compileChild<T>(task: CompileTask<T>): CompileTask<T> {
  return (yield task) as T;
}
`;

/** The diagnostics of `sourceText` as a file of the type core, with `filed` as the check's FILED list. */
function diagnostics(sourceText, filed = new Set()) {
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
  project.createSourceFile("/repo/src/compile-continuation.ts", CONTINUATION);
  project.createSourceFile("/repo/src/type-inference/core/walk.ts", sourceText);
  return recursionDiagnostics(project.getProgram().compilerObject, "/repo", {
    files: ["src/type-inference/core/walk.ts"],
    handoffs: CONFIGURED.handoffs,
    filed,
    limits: new Set(["compiler.core-read-depth"]),
    filedAt: "check.mjs",
  });
}
const refused = (sourceText, filed) => diagnostics(sourceText, filed).map(({ line }) => line);

test("the type core and the generator recurse only where a DEPTH line names the bound, or as filed", () => {
  assert.deepEqual(checkRecursion(repositoryRoot), []);
});

test("refuses recursion through array method callbacks and accepts the work-list versions", () => {
  const lineOf = (text, start) => text.split("\n").findIndex((line) => line.startsWith(start)) + 1;
  assert.deepEqual(refused(QUALIFIES_REFUSED), [lineOf(QUALIFIES_REFUSED, "  const qualifies")]);
  assert.deepEqual(diagnostics(READS_TEMPORARY_REFUSED), [
    {
      fileName: "src/type-inference/core/walk.ts",
      line: lineOf(READS_TEMPORARY_REFUSED, "function readsTemporary"),
      column: 1,
      message:
        "`readsTemporary` may call itself (line 6), so its native stack can grow with its input until it is " +
        "exhausted: walk with an explicit work list, or name what bounds its depth on a `// DEPTH:` line directly " +
        "above it.",
    },
  ]);
  assert.deepEqual(refused(QUALIFIES_ACCEPTED), []);
  assert.deepEqual(refused(READS_TEMPORARY_ACCEPTED), []);
  // (a callback that calls another function)
  assert.deepEqual(
    refused(
      [
        "interface Plan { kind: string; children: Plan[] }",
        "declare function other(plan: Plan): boolean;",
        "function reads(plan: Plan): boolean {",
        "  return plan.kind === 'x' || plan.children.some((child) => other(child));",
        "}",
      ].join("\n"),
    ),
    [],
  );
});

test("refuses each way a root reaches itself; a near miss of each passes", () => {
  const source = [
    "interface Node { left: Node | null; right: Node | null }",
    // (direct, a function and an arrow held by a const)
    "function depth(node: Node | null): number {",
    "  return node === null ? 0 : 1 + depth(node.left);",
    "}",
    "const qualifies = (node: Node): boolean => node.left === null || qualifies(node.left);",
    // (by name, handed to a call)
    "function anyLeft(nodes: Node[]): boolean {",
    "  return nodes.length > 0 && [nodes.slice(1)].some(anyLeft);",
    "}",
    // (through a closure it defines and calls)
    "function outer(node: Node): void {",
    "  const step = (next: Node) => outer(next);",
    "  if (node.left) step(node.left);",
    "}",
    // (mutual recursion among local closures, reported at the first)
    "function local(node: Node): void {",
    "  const even = (n: Node | null): void => { if (n) odd(n.left); };",
    "  const odd = (n: Node | null): void => { if (n) even(n.right); };",
    "  even(node);",
    "}",
    // (a closure called on the spot)
    "function spot(node: Node | null): void {",
    "  (() => { if (node) spot(node.left); })();",
    "}",
    // (a method through this, a private one too)
    "class Walker {",
    "  walk(node: Node | null): void { if (node) this.walk(node.left); }",
    "  #hidden(node: Node | null): void { if (node) this.#hidden(node.right); }",
    "}",
    // (a generator iterated where it is called)
    "function* nodes(node: Node | null): Generator<Node> {",
    "  if (node) { yield node; yield* nodes(node.left); }",
    "}",
  ].join("\n");
  assert.deepEqual(refused(source), [2, 5, 6, 9, 14, 18, 22, 23, 25]);

  const nearMisses = [
    "import { compileChild, type CompileTask } from '../../compile-continuation.js';",
    "interface Node { left: Node | null; right: Node | null }",
    // (a call of another function with the same name, in another scope)
    "function size(node: Node): number {",
    "  const size = (n: Node) => (n.left === null ? 0 : 1);",
    "  return size(node);",
    "}",
    // (a closure only stored or returned runs after the call has returned)
    "function view(node: Node): { rest: () => unknown } {",
    "  return { rest: () => view(node) };",
    "}",
    "function later(node: Node): () => void {",
    "  const step = () => later(node);",
    "  return step;",
    "}",
    // (two roots that call each other: review's, not this check's)
    "function ping(node: Node | null): void { if (node) pong(node.left); }",
    "function pong(node: Node | null): void { if (node) ping(node.right); }",
    // (a method of another class with the same name)
    "class Other { walk(_node: Node | null): void {} }",
    "class Walker {",
    "  constructor(private readonly other: Other) {}",
    "  walk(node: Node | null): void { this.other.walk(node); }",
    "}",
    // (a generator handed to the compile trampoline, which drives it from a loop)
    "function* task(node: Node | null): CompileTask<number> {",
    "  return node === null ? 0 : 1 + (yield* compileChild(task(node.left)));",
    "}",
  ].join("\n");
  assert.deepEqual(refused(nearMisses), []);
});

test("reads a callee through parentheses and type assertions, and a class's construction", () => {
  const source = [
    "function a(n: number): number { return n ? (a)(n - 1) : 0; }",
    "function b(n: number): number { return n ? b!(n - 1) : 0; }",
    "function c(n: number): number { return n ? (c as typeof c)(n - 1) : 0; }",
    "function d(n: number): number { return n ? (<typeof d>d)(n - 1) : 0; }",
    "const e = ((): void => e())!;",
    // (a constructor, an instance field's initializer, a class held by a const)
    "function construct(n: number): void {",
    "  class Box { constructor(m: number) { if (m) new Box(m - 1); } }",
    "  new Box(n);",
    "}",
    "class Chain { next = new Chain(); }",
    "const Held = class { constructor(n: number) { if (n) new Held(n - 1); } };",
    // (a class constructed where it is written; a method's computed name, run where its class is defined)
    "function inline(n: number): void { if (n) new (class { value = inline(n - 1); })(); }",
    "function built(n: number): void { if (n) new (class { constructor() { built(n - 1); } })(); }",
    "function named(n: number): string { if (n) { class C { [named(n - 1)]() {} } } return 'x'; }",
  ].join("\n");
  assert.deepEqual(refused(source), [1, 2, 3, 4, 5, 7, 10, 11, 12, 13, 14]);

  const nearMisses = [
    "declare function other(n: number): number;",
    "function a(n: number): number { return n ? (other)(n - 1) : 0; }",
    // (a class's instance field runs when it is constructed, not when it is defined)
    "function f(): number { class C { value = f(); } return 0; }",
    "function g() { return class { value = g(); }; }",
  ].join("\n");
  assert.deepEqual(refused(nearMisses), []);
});

test("a marked function breaks the cycles through it, not another cycle beside it", () => {
  const source = (b) =>
    [
      "function root(): number {",
      "  // DEPTH: two calls: a always calls b(0)",
      "  function a(n: number): number { return n === 0 ? 0 : b(0); }",
      `  function b(n: number): number { return ${b}; }`,
      "  return b(100000);",
      "}",
    ].join("\n");
  assert.deepEqual(refused(source("n > 0 ? b(n - 1) : a(0)")), [4]);
  assert.deepEqual(refused(source("a(n)")), []);
});

test("a DEPTH line directly above names the bound; a limit it begins with is a RESOURCE-LIMITS row", () => {
  const source = [
    "interface Node { left: Node | null }",
    "// DEPTH: compiler.core-read-depth, counted at each level",
    "function counted(node: Node | null): number {",
    "  return node === null ? 0 : counted(node.left);",
    "}",
    "/** A written type's levels. */",
    "// DEPTH: the levels of a fixed table, three",
    "const fixed = (node: Node | null): number => (node === null ? 0 : fixed(node.left));",
    "class Walker {",
    "  // DEPTH: `compiler.core-read-depth`",
    "  walk(node: Node | null): void { if (node) this.walk(node.left); }",
    "}",
    // (a sentence's period after a limit; words that begin like no limit)
    "// DEPTH: compiler.core-read-depth.",
    "function ended(node: Node | null): number { return node === null ? 0 : ended(node.left); }",
    "// DEPTH: e.g. three levels",
    "function words(node: Node | null): number { return node === null ? 0 : words(node.left); }",
    // (text that is no line comment: a string, a template, a block comment)
    'const text = "// DEPTH: this is data";',
    "const template = `// DEPTH: this is data`;",
    "/* // DEPTH: block text */",
    "const x = 0;",
  ].join("\n");
  assert.deepEqual(refused(source), []);

  const wrong = [
    "interface Node { left: Node | null }",
    // (no text)
    "// DEPTH:",
    "function empty(node: Node | null): number { return node === null ? 0 : empty(node.left); }",
    // (a limit docs/RESOURCE-LIMITS.md has no row for)
    "// DEPTH: compiler.core-walk-depth",
    "function unknown(node: Node | null): number { return node === null ? 0 : unknown(node.left); }",
    // (not directly above: the function is refused and the line is misplaced)
    "// DEPTH: the levels of a fixed table",
    "/** Not the line above. */",
    "function apart(node: Node | null): number { return node === null ? 0 : apart(node.left); }",
    // (above a function that does not call itself)
    "// DEPTH: the levels of a fixed table",
    "function flat(node: Node | null): number { return node === null ? 0 : 1; }",
    // (a limit the row list lacks, before a period)
    "// DEPTH: compiler.fake-bound.",
    "function fake(node: Node | null): number { return node === null ? 0 : fake(node.left); }",
    // (a blank line between: the function is refused and the line is misplaced)
    "// DEPTH: the levels of a fixed table",
    "",
    "function gap(node: Node | null): number { return node === null ? 0 : gap(node.left); }",
    // (after code on its line)
    "const x = 0; // DEPTH: the levels of a fixed table",
  ].join("\n");
  assert.deepEqual(refused(wrong), [3, 5, 6, 8, 9, 12, 13, 15, 16]);
});

test("FILED lists unbounded recursion, and an entry is refused once it is stale or marked", () => {
  const source = [
    "interface Node { left: Node | null }",
    "function filed(node: Node | null): number { return node === null ? 0 : filed(node.left); }",
    "class Walker {",
    "  // DEPTH: the levels of a fixed table",
    "  walk(node: Node | null): void { if (node) this.walk(node.left); }",
    "}",
  ].join("\n");
  const at = "src/type-inference/core/walk.ts";
  assert.deepEqual(refused(source, new Set([`${at}:filed`])), []);
  assert.deepEqual(
    diagnostics(source, new Set([`${at}:filed`, `${at}:Walker.walk`, `${at}:gone`])).map(
      ({ fileName, line }) => `${fileName}:${line}`,
    ),
    ["check.mjs:1", `${at}:5`],
  );
  // (a method of a class a const holds is named by the const, apart from a function of the method's name)
  const held = [
    "function f(n: number): number { return n ? f(n - 1) : 0; }",
    "const C = class {",
    "  f(n: number): number { return n ? this.f(n - 1) : 0; }",
    "};",
  ].join("\n");
  assert.deepEqual(refused(held, new Set([`${at}:f`])), [3]);
  assert.deepEqual(refused(held, new Set([`${at}:f`, `${at}:C.f`])), []);
});

test("reads the limit ids from RESOURCE-LIMITS.md's table rows", () => {
  assert.deepEqual(
    [
      ...limitIds(
        "| `compiler.core-read-depth` | x |\n| `runtime.call-depth-default` | y |\n`not.a-row` |\n| `n` | z |",
      ),
    ],
    ["compiler.core-read-depth", "runtime.call-depth-default"],
  );
});
