import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { lex } from "../../src/lexer.js";
import { parse } from "../../src/parser.js";
import type { RuntimeBuiltinFunction } from "../../src/runtime/values/builtin-calls.js";
import { TokenKind, type Token } from "../../src/token.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const prototypeSensitiveNames = [
  "valueOf",
  "constructor",
  "toString",
  "hasOwnProperty",
  "prototype",
  "__proto__",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
] as const;

test("lexes prototype-sensitive names as ordinary identifiers with exact spans", () => {
  const source = prototypeSensitiveNames.join(" ");
  const result = lex(source);
  let offset = 0;
  assert.deepEqual(result.diagnostics, []);
  for (const [index, name] of prototypeSensitiveNames.entries()) {
    const token = result.tokens[index];
    assert.equal(token?.kind, TokenKind.Identifier, name);
    assert.equal(token?.lexeme, name, name);
    assert.equal(tokenValue(token), name, name);
    assert.deepEqual(
      token === undefined ? null : compactSpan(token),
      [offset, offset + name.length, 0, offset, 0, offset + name.length],
      name,
    );
    offset += name.length + 1;
  }
  assert.equal(result.tokens.at(-1)?.kind, TokenKind.EndOfFile);
});

test("parses and executes prototype-sensitive declarations and properties", () => {
  const source = [
    "let constructor = 1",
    "let valueOf = constructor + 1",
    "function hasOwnProperty(toLocaleString) {",
    "  return toLocaleString + valueOf",
    "}",
    "let result = hasOwnProperty(3)",
    "let record = { __proto__: result }",
    "say record.__proto__",
    "exit",
  ].join("\n");
  const parsed = parse(source);
  const compiled = compileSource(source);
  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(compiled.diagnostics, []);
  assert.notEqual(compiled.plan, null);
  assert.deepEqual(
    parsed.program.statements.map((statement) => statement.kind),
    [
      "letStatement",
      "letStatement",
      "functionDeclaration",
      "letStatement",
      "letStatement",
      "sayStatement",
      "exitStatement",
    ],
  );
  assert.deepEqual(saidTexts(firstStop(compiled.plan!).events), ["5"]);
});

test("accepts prototype-sensitive configured globals and builtins", () => {
  const source = 'say "${constructor}:${valueOf()}"\nexit';
  const compiled = compileSource(source, { globals: ["constructor"], builtins: ["valueOf"] });
  const valueOf: RuntimeBuiltinFunction = () => "builtin";
  // The host's global and function come from outside the script, so the text checks them when it runs.
  assert.deepEqual(
    compiled.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
    ["warning TSV042", "warning TSV042"],
  );
  assert.notEqual(compiled.plan, null);
  const execution = firstStop(compiled.plan!, { globals: { constructor: "global" } }, undefined, {
    valueOf,
  });
  assert.deepEqual(saidTexts(execution.events), ["global:builtin"]);
});

test("accepts direct prototype-sensitive configured global and builtin paths", () => {
  const globalSource = "say constructor\nexit";
  const globalCompilation = compileSource(globalSource, { globals: ["constructor"] });
  assert.deepEqual(globalCompilation.diagnostics, []);
  assert.notEqual(globalCompilation.plan, null);
  const globalExecution = firstStop(globalCompilation.plan!, {
    globals: { constructor: "global value" },
  });
  assert.deepEqual(saidTexts(globalExecution.events), ["global value"]);

  const builtinSource = "say valueOf()\nexit";
  const builtinCompilation = compileSource(builtinSource, { builtins: ["valueOf"] });
  const valueOf: RuntimeBuiltinFunction = () => "builtin value";
  assert.deepEqual(builtinCompilation.diagnostics, []);
  assert.notEqual(builtinCompilation.plan, null);
  const builtinExecution = firstStop(builtinCompilation.plan!, {}, undefined, { valueOf });
  assert.deepEqual(saidTexts(builtinExecution.events), ["builtin value"]);
});

test("preserves unknown-name and protected-name semantic diagnostics", () => {
  const unknown = compileSource("say missingPrototypeName");
  assert.deepEqual(unknown.parserDiagnostics, []);
  assert.deepEqual(
    unknown.semanticDiagnostics.map((diagnostic) => diagnostic.code),
    ["TSV002"],
  );

  const protectedName = compileSource("let toString = 1");
  assert.deepEqual(protectedName.parserDiagnostics, []);
  assert.deepEqual(
    protectedName.semanticDiagnostics.map((diagnostic) => diagnostic.code),
    ["TSV001"],
  );
});

test("preserves wide dedented block text without native failure", () => {
  const text = "x".repeat(100_000);
  const line = `    ${text}`;
  const source = ['"""', line, line, '"""'].join("\n");
  const result = lex(source);
  assert.deepEqual(result.diagnostics, []);
  const value = result.tokens.find((token) => token.kind === TokenKind.StringText);
  // The shared four-space indentation is removed from both lines.
  assert.equal(tokenValue(value), `${text}\n${text}`);
});

function tokenValue(token: Token | undefined): string | undefined {
  return token !== undefined && "value" in token ? token.value : undefined;
}

function compactSpan(token: Token): [number, number, number, number, number, number] {
  return [
    token.span.start.offset,
    token.span.end.offset,
    token.span.start.line,
    token.span.start.column,
    token.span.end.line,
    token.span.end.column,
  ];
}
