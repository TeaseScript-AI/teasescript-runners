import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import baseTest from "node:test";

import { compileSource } from "../../src/index.js";
import { firstStop } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("large flat chains complete full compilation with source provenance", () => {
  const statement = flatChain(12_800);
  // (a later store, judged by the type the chain gave the variable: a walk of its first value is iterative too)
  const source = `${statement}\nlet kept = value\nvalue = 2\nexit`;
  const result = compileSource(source);
  assert.deepEqual(result.diagnostics, []);
  assert.notEqual(result.plan, null);
  const declaration = result.plan!.instructions[0];
  assert.equal(declaration?.kind, "declareBinding");
  assert.deepEqual(declaration === undefined ? null : [declaration.span.so, declaration.span.eo], [
    0,
    statement.length,
  ]);
  const executed = firstStop(result.plan!);
  assert.equal(executed.status, "halted");
  // (the terms cycle through 0..9: each cycle adds 45)
  assert.equal(
    executed.session.inspectState().chain[0]?.bindings.find((binding) => binding.name === "kept")
      ?.value,
    45 * 1_280,
  );
});

test("a value kept through thousands of sibling conditions is known without a native frame per condition", () => {
  const conditions = (store: string) =>
    Array.from({ length: 3_200 }, (_, item) => `if itemId == ${item} { ${store} }`).join("\n");
  const codes = (source: string) =>
    compileSource(source, { globals: ["itemId", "w", "u", "x"] }).diagnostics.map(
      ({ code, severity }) => `${severity} ${code}`,
    );
  // A start that is null on every way (V30 §20), and a selector whose every store writes the same key.
  assert.deepEqual(
    codes(
      `let v: string? = null\n${conditions("v = null")}\nlet r = askText("q", prefill: v)\nexit`,
    ),
    ["error TSV039"],
  );
  assert.deepEqual(
    codes(
      `let a = w\nif a.p is string {\nlet b = [a, u]\nlet k = 0\n${conditions("k = 0")}\nlet c = b[k].p\nc = x\nsay c\n}\nexit`,
    ),
    ["warning TSV043", "warning TSV043", "warning TSV041"],
  );
});

test("flat, parenthesis, collection, object, and block compilation remain iterative with a constrained host stack, a collection past the value depth refused with TSC012", () => {
  const source = `${flatChain(1_024)}\nexit`;
  const nestedSource = `let value = ${"(".repeat(1_024)}1${")".repeat(1_024)}\nexit`;
  const collectionSource = `let value = ${"[".repeat(1_024)}1${"]".repeat(1_024)}\nexit`;
  const setSource = `let value = ${"set[".repeat(1_024)}1${"]".repeat(1_024)}\nexit`;
  const dictSource = `let value = ${"dict{x:".repeat(1_024)}1${"}".repeat(1_024)}\nexit`;
  const objectSource = `let value = ${"{ value: ".repeat(1_024)}1${" }".repeat(1_024)}\nexit`;
  const blockSource = `${"if true {".repeat(1_024)}exit${"}".repeat(1_024)}`;
  const compilerUrl = new URL("../../src/compiler.js", import.meta.url).href;
  const parserUrl = new URL("../../src/parser.js", import.meta.url).href;
  const semanticUrl = new URL("../../src/semantic.js", import.meta.url).href;
  const compilerLoweringUrl = new URL("../../src/compiler/compile-program.js", import.meta.url)
    .href;
  const sessionUrl = new URL("../../src/runtime/chain/session.js", import.meta.url).href;
  const buildUrl = new URL("../helpers/type-core/emitted-build.js", import.meta.url).href;
  const script = `
    const [
      { compileSource },
      { parse },
      { validateSemantics },
      { compileStableProgram },
      { createFreshGeneratedSession, restoreGeneratedSession },
      { emittedBuild },
    ] = await Promise.all([
      import(${JSON.stringify(compilerUrl)}),
      import(${JSON.stringify(parserUrl)}),
      import(${JSON.stringify(semanticUrl)}),
      import(${JSON.stringify(compilerLoweringUrl)}),
      import(${JSON.stringify(sessionUrl)}),
      import(${JSON.stringify(buildUrl)}),
    ]);
    // A compiled plan played on its generated code to its first stop, and its save restored.
    const played = (plan) => {
      const build = emittedBuild(plan);
      const session = createFreshGeneratedSession(build, { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 });
      session.run();
      return { session, restored: restoreGeneratedSession(build, session.exportSave()) };
    };
    const valueOf = (session) => session.inspectState().chain[0]?.bindings.find((binding) => binding.name === "value")?.value;
    const source = process.env.TEASESCRIPT_STACK_SOURCE;
    const parsed = parse(source);
    const semantic = validateSemantics(parsed.program);
    compileStableProgram(parsed.program);
    const compiledFlat = compileSource(source);
    const compiledNested = compileSource(process.env.TEASESCRIPT_NESTED_SOURCE);
    // A list or set 1,024 deep is past the analysis's value depth: refused with TSC012, its lowering run apart.
    const compiledCollection = compileSource(process.env.TEASESCRIPT_COLLECTION_SOURCE);
    const compiledSet = compileSource(process.env.TEASESCRIPT_SET_SOURCE);
    compileStableProgram(parse(process.env.TEASESCRIPT_COLLECTION_SOURCE).program);
    compileStableProgram(parse(process.env.TEASESCRIPT_SET_SOURCE).program);
    const compiledDict = compileSource(process.env.TEASESCRIPT_DICT_SOURCE);
    compileStableProgram(parse(process.env.TEASESCRIPT_DICT_SOURCE).program);
    const compiledObject = compileSource(process.env.TEASESCRIPT_OBJECT_SOURCE);
    const deepObject = "{ x: ".repeat(1024) + "1" + " }".repeat(1024);
    const innerObjectCodes = ["{a:1, b:{q:1}}", "{a:{q:1}, b:2}", "{a:{q:1}.q}", "{a:{q:1}.q + 2}"].map((leaf) =>
      compileSource("let value = " + "{x:".repeat(1024) + leaf + "}".repeat(1024) + "\\nexit").diagnostics.map((diagnostic) => diagnostic.code),
    );
    const siblingObjects = ["{ before: 2, child: " + deepObject + " }", "{ child: " + deepObject + ", after: 2 }"].map((expression) => {
      const compiled = compileSource("let value = " + expression + "\\nexit");
      return {codes: compiled.diagnostics.map((diagnostic) => diagnostic.code), status: compiled.plan ? played(compiled.plan).session.view().status : null};
    });
    const compiledBlock = compileSource(process.env.TEASESCRIPT_BLOCK_SOURCE);
    const downstreamObjects = [
      "let value = " + deepObject + " == null\\nexit",
      "function take(value = " + deepObject + ") { return value }\\nlet got = take()\\nexit",
    ].map((source) => {
      const compiled = compileSource(source);
      if (!compiled.plan) return {codes: compiled.diagnostics.map((diagnostic) => diagnostic.code), status: null};
      return {codes: [], status: played(compiled.plan).restored.view().status};
    });
    const objectRuntime = played(compiledObject.plan);
    let objectValue = valueOf(objectRuntime.restored);
    let objectDepth = 0;
    while (objectValue?.kind === "object") {
      objectDepth += 1;
      objectValue = objectValue.properties[0].value;
    }
    process.stdout.write(JSON.stringify({
      parserDiagnostics: parsed.diagnostics.length,
      semanticDiagnostics: semantic.diagnostics.length,
      compiledFlatCodes: compiledFlat.diagnostics.map((diagnostic) => diagnostic.code),
      compiledFlatValue: valueOf(played(compiledFlat.plan).session),
      compiledNestedCodes: compiledNested.diagnostics.map((diagnostic) => diagnostic.code),
      compiledNestedProgramStatements: compiledNested.program.statements.length,
      compiledNestedValue: valueOf(played(compiledNested.plan).session),
      innerObjectCodes,
      downstreamObjects,
      siblingObjects,
      objectCodes: compiledObject.diagnostics.map((diagnostic) => diagnostic.code),
      objectRuntimeStatus: objectRuntime.session.view().status,
      objectDepth,
      objectLeaf: objectValue,
      collectionCodes: compiledCollection.diagnostics.map((diagnostic) => diagnostic.code),
      dictCodes: compiledDict.diagnostics.map((diagnostic) => diagnostic.code),
      setCodes: compiledSet.diagnostics.map((diagnostic) => diagnostic.code),
      blockCodes: compiledBlock.diagnostics.map((diagnostic) => diagnostic.code),
      blockProgramStatements: compiledBlock.program.statements.length,
      blockSpan: [compiledBlock.program.span.start.offset, compiledBlock.program.span.end.offset],
      blockPlanned: compiledBlock.plan !== null,
    }));
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "--eval", script],
    {
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 256 * 1024,
      env: {
        ...process.env,
        TEASESCRIPT_STACK_SOURCE: source,
        TEASESCRIPT_NESTED_SOURCE: nestedSource,
        TEASESCRIPT_COLLECTION_SOURCE: collectionSource,
        TEASESCRIPT_OBJECT_SOURCE: objectSource,
        TEASESCRIPT_SET_SOURCE: setSource,
        TEASESCRIPT_DICT_SOURCE: dictSource,
        TEASESCRIPT_BLOCK_SOURCE: blockSource,
      },
    },
  );

  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, "");
  assert.deepEqual(JSON.parse(child.stdout), {
    parserDiagnostics: 0,
    semanticDiagnostics: 0,
    // 1,024 terms cycling through 0..9: 102 full cycles of 45 plus 0 + 1 + 2 + 3.
    compiledFlatCodes: [],
    compiledFlatValue: 4_596,
    compiledNestedCodes: [],
    compiledNestedProgramStatements: 2,
    compiledNestedValue: 1,
    innerObjectCodes: [[], [], [], []],
    downstreamObjects: [
      { codes: [], status: "halted" },
      { codes: [], status: "halted" },
    ],
    siblingObjects: [
      { codes: [], status: "halted" },
      { codes: [], status: "halted" },
    ],
    objectCodes: [],
    objectRuntimeStatus: "halted",
    objectDepth: 1_024,
    objectLeaf: 1,
    collectionCodes: ["TSC012"],
    setCodes: ["TSC012"],
    dictCodes: ["TSC012"],
    // Past the analysis's statement nesting (`compiler.core-statement-nesting`).
    blockCodes: ["TSC012"],
    blockProgramStatements: 1,
    blockSpan: [0, blockSource.length],
    blockPlanned: false,
  });
});

test("type checking follows long function, default, and property chains, and wide unions with a constrained host stack", () => {
  const compilerUrl = new URL("../../src/compiler.js", import.meta.url).href;
  // The child builds the sources itself: they are larger than an environment variable may be.
  // The work allowance and, on this stack, its walk's depth bound the store's path: 448 steps give TSC007 (#7322).
  const script = `
    const { compileSource } = await import(${JSON.stringify(compilerUrl)});
    const chain = (link) => Array.from({ length: 512 }, (_, index) => link(index, index === 511 ? "1" : "f" + (index + 1) + "()"));
    const sources = [
      chain((index, next) => "function f" + index + " { return " + next + " }").join("\\n") + "\\nlet result = f0()\\nexit",
      chain((index, next) => "function f" + index + "(x = " + next + ") { return x }").join("\\n") + "\\nlet result = f0()\\nexit",
      "function f(obj) { obj" + ".x".repeat(256) + ".p = 1 }\\nexit",
      'let passed = (load "" + "v", default: null) is ' + Array.from({ length: 65536 }, (_, index) => (index % 2 === 0 ? "integer" : "string")).join(" | ") + "\\nexit",
    ];
    process.stdout.write(JSON.stringify(sources.map((source) => {
      const compiled = compileSource(source);
      return { codes: compiled.diagnostics.map((diagnostic) => diagnostic.code), plan: compiled.plan !== null };
    })));
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "--eval", script],
    { encoding: "utf8", timeout: 60_000, maxBuffer: 256 * 1024 },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(
    JSON.parse(child.stdout),
    Array.from({ length: 4 }, () => ({ codes: [], plan: true })),
  );
});

test("compiler containment recognizes native stack failures without relying on a failure depth", () => {
  const source = "let value = 1";
  // Firefox's own class, which Node lacks.
  class InternalError extends Error {}
  for (const error of [
    new RangeError("Maximum call stack size exceeded"),
    new RangeError("Stack overflow"),
    new SyntaxError("Invalid regular expression: /[.eE]/u: Stack overflow"),
    new SyntaxError("Invalid regular expression: /[.eE]/u: Maximum call stack size exceeded"),
    new InternalError("too much recursion"),
  ]) {
    const original = RegExp.prototype.test;
    let result;
    Object.assign(globalThis, { InternalError });
    RegExp.prototype.test = () => {
      throw error;
    };
    try {
      result = compileSource(source);
    } finally {
      RegExp.prototype.test = original;
      Reflect.deleteProperty(globalThis, "InternalError");
    }
    assert.equal(result.plan, null);
    assert.deepEqual(result.program.statements, []);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => diagnostic.code),
      ["TSC007"],
    );
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => [
        diagnostic.span.start.offset,
        diagnostic.span.end.offset,
      ]),
      [[0, source.length]],
    );
  }
});

test("compileSource does not convert unrelated errors into diagnostics", () => {
  for (const error of [
    new RangeError("unrelated compiler failure"),
    new Error("unrelated failure"),
  ]) {
    const original = RegExp.prototype.test;
    RegExp.prototype.test = () => {
      throw error;
    };
    try {
      assert.throws(
        () => compileSource("let value = 1"),
        (received: unknown) => received === error,
      );
    } finally {
      RegExp.prototype.test = original;
    }
  }
});

function flatChain(termCount: number): string {
  return `let value = ${Array.from({ length: termCount }, (_, index) => index % 10).join(" + ")}`;
}
