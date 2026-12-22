import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { lex } from "../../src/lexer.js";
import { parse } from "../../src/parser.js";
import type { RuntimeBuiltinFunction } from "../../src/runtime/values/builtin-calls.js";
import { TokenKind } from "../../src/token.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const nestedSource = 'say "Outer: ${"Hello ${name}"}"';

test("lexes nested quoted strings and interpolations with exact spans", () => {
  const result = lex(nestedSource);
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(
    result.tokens.map((token) => [token.kind, token.span.start.offset, token.span.end.offset]),
    [
      [TokenKind.KeywordSay, 0, 3],
      [TokenKind.StringStart, 4, 5],
      [TokenKind.StringText, 5, 12],
      [TokenKind.InterpolationStart, 12, 14],
      [TokenKind.StringStart, 14, 15],
      [TokenKind.StringText, 15, 21],
      [TokenKind.InterpolationStart, 21, 23],
      [TokenKind.Identifier, 23, 27],
      [TokenKind.InterpolationEnd, 27, 28],
      [TokenKind.StringEnd, 28, 29],
      [TokenKind.InterpolationEnd, 29, 30],
      [TokenKind.StringEnd, 30, 31],
      [TokenKind.EndOfFile, 31, 31],
    ],
  );
});

test("parses one string AST family at both nesting levels", () => {
  const result = parse(nestedSource);
  const statement = result.program.statements[0];
  assert.deepEqual(result.diagnostics, []);
  assert.equal(statement?.kind, "sayStatement");
  if (statement?.kind !== "sayStatement") return;
  assert.equal(statement.value.kind, "stringLiteral");
  if (statement.value.kind !== "stringLiteral") return;
  assert.equal(statement.value.form, "singleLine");
  const outerInterpolation = statement.value.parts[1];
  assert.equal(outerInterpolation?.kind, "stringInterpolation");
  if (outerInterpolation?.kind !== "stringInterpolation") return;
  assert.deepEqual(
    [outerInterpolation.span.start.offset, outerInterpolation.span.end.offset],
    [12, 30],
  );
  assert.equal(outerInterpolation.expression.kind, "stringLiteral");
  if (outerInterpolation.expression.kind !== "stringLiteral") return;
  assert.equal(outerInterpolation.expression.form, "singleLine");
  assert.deepEqual(
    [
      outerInterpolation.expression.span.start.offset,
      outerInterpolation.expression.span.end.offset,
    ],
    [14, 29],
  );
});

test("supports a nested multiline block inside an outer block", () => {
  const source = ['say """', '  Outer: ${"""', "    Inner ${name}", '  """}', '"""'].join("\n");
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const statement = parsed.program.statements[0];
  assert.equal(statement?.kind, "sayStatement");
  if (statement?.kind !== "sayStatement") return;
  assert.equal(statement.value.kind, "stringLiteral");
  if (statement.value.kind !== "stringLiteral") return;
  assert.equal(statement.value.form, "block");
  const interpolation = statement.value.parts[1];
  assert.equal(interpolation?.kind, "stringInterpolation");
  if (interpolation?.kind !== "stringInterpolation") return;
  assert.equal(interpolation.expression.kind, "stringLiteral");
  if (interpolation.expression.kind !== "stringLiteral") return;
  assert.equal(interpolation.expression.form, "block");
});

test("evaluates nested interpolation in deterministic source order", () => {
  let nextValue = 0;
  const next: RuntimeBuiltinFunction = () => {
    nextValue += 1;
    return nextValue;
  };
  const source = 'say "A${"B ${next()} ${"C ${next()}"}"}"\nexit';
  const compiled = compileSource(source, { builtins: ["next"] });
  // Each of the host function's answers comes from outside the script, so the text checks it when it runs.
  assert.deepEqual(
    compiled.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
    ["warning TSV042", "warning TSV042"],
  );
  assert.notEqual(compiled.plan, null);
  const execution = firstStop(compiled.plan!, {}, undefined, { next });
  assert.equal(nextValue, 2);
  assert.deepEqual(saidTexts(execution.events), ["AB 1 C 2"]);
});

test("keeps structured recovery at an outer quote boundary", () => {
  const source = 'say "Outer: ${value"\nexit';
  const result = lex(source);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSL005"],
  );
  assert.deepEqual(
    result.tokens.map((token) => token.kind),
    [
      TokenKind.KeywordSay,
      TokenKind.StringStart,
      TokenKind.StringText,
      TokenKind.InterpolationStart,
      TokenKind.Identifier,
      TokenKind.StringEnd,
      TokenKind.Newline,
      TokenKind.KeywordExit,
      TokenKind.EndOfFile,
    ],
  );
});

test("a quote inside brackets or a block of an interpolation starts a nested string", () => {
  const source =
    'say "${[showPermanentButton "Hint" { say "y" }].length} ${[timer async 5 s "Label" { say "z" }].length}"\nexit';
  const compiled = compileSource(source);
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(saidTexts(firstStop(compiled.plan!).events), ["1 1"]);
  // Without the quotes that would close a nested string, a quote after a value inside brackets ends the outer string.
  const recovered = lex('say "${[1, 2"\nexit');
  assert.deepEqual(
    recovered.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSL005"],
  );
  assert.deepEqual(
    recovered.tokens.slice(-4).map((token) => token.kind),
    [TokenKind.StringEnd, TokenKind.Newline, TokenKind.KeywordExit, TokenKind.EndOfFile],
  );
  // A block string ends only at `"""`, which inside brackets also keeps ending it, so the next line still parses.
  const block = parse('say """${[1, 2"""\nlet = 5\nexit');
  assert.deepEqual(
    block.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSL005", "TSP017", "TSP013"],
  );
  assert.equal(block.program.statements.at(-1)?.kind, "exitStatement");
});

test("keeps exact ordered diagnostics for malformed nested strings", () => {
  const cases = [
    [
      "unterminated inner string",
      'say "Outer: ${"Inner',
      [
        ["TSL003", 14, 20],
        ["TSL005", 12, 20],
        ["TSL003", 4, 20],
      ],
    ],
    [
      "EOF after inner opening",
      'say "Outer: ${"',
      [
        ["TSL003", 14, 15],
        ["TSL005", 12, 15],
        ["TSL003", 4, 15],
      ],
    ],
    [
      "unterminated inner interpolation",
      'say "Outer: ${"Inner ${1',
      [
        ["TSL005", 21, 24],
        ["TSL003", 14, 24],
        ["TSL005", 12, 24],
        ["TSL003", 4, 24],
      ],
    ],
    [
      "unterminated outer interpolation",
      'say "Outer: ${value',
      [
        ["TSL005", 12, 19],
        ["TSL003", 4, 19],
      ],
    ],
  ] as const;

  for (const [name, source, expected] of cases) {
    assert.deepEqual(
      lex(source).diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.span.start.offset,
        diagnostic.span.end.offset,
      ]),
      expected,
      name,
    );
  }
});
