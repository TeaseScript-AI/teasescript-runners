import assert from "node:assert/strict";
import test from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { compileProject, compileSource } from "../../src/index.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";

// The Tease's own release, from `main.tease`'s header to the plan and the generated table (#9524).

test("the plan and the table hold the version as the header writes it, and null without one", () => {
  for (const [header, release] of [
    ["---\nversion: 2.0.00\n---\n", { version: "2.0.00", updatedBySave: false }],
    ['---\ntitle: "Hall"\n---\n', null],
    ["", null],
  ] as const) {
    const { plan } = compileProject([
      { path: "main.tease", source: `${header}call "part.tease"\nexit\n` },
      { path: "part.tease", source: '---\ntitle: "Part"\n---\nsay "Hi"\nend\n' },
    ]);
    assert.deepEqual(plan!.release, release, header);
    assert.deepEqual(generateJavaScript(plan!).table.facts.release, release, header);
  }
});

test("plan validation takes a release of a version above 0 and a boolean, or null, and nothing else", () => {
  const { release: _left, ...without } = compileSource("exit\n").plan!;
  for (const [changed, path] of [
    [without, "$.release"],
    [{ ...without, release: { version: "2.0.0" } }, "$.release"],
    [{ ...without, release: { version: "two", updatedBySave: false } }, "$.release.version"],
    [{ ...without, release: { version: "0.0", updatedBySave: false } }, "$.release.version"],
    [{ ...without, release: { version: "1", updatedBySave: 1 } }, "$.release.updatedBySave"],
  ] as const) {
    assert.deepEqual(
      validateInstructionPlan(changed).errors.map((error) => [error.code, error.path]),
      [["TSC002", path]],
    );
  }
});

test("plan validation takes lastVersion beside a version, or a case's subject before one, and no other comparison", () => {
  const { plan } = compileSource(
    '---\nversion: 2\n---\nswitch lastVersion {\n  case "1.5" { say "Hi" }\n}\nexit\n',
  );
  const { condition } = plan!.instructions.find((one) => one.kind === "jumpIfFalse")!;
  const written = JSON.stringify(plan);
  assert.ok(condition.kind === "binary" && condition.right.kind === "literal");
  const { left: subject, right: version, span } = condition;
  const read = { kind: "sessionValue", name: "lastVersion", span };
  const readInBrackets = { kind: "group", expression: read, span };
  const old = { ...version, value: "old" };
  const oldInBrackets = { kind: "group", expression: old, span };
  const debugMode = { ...read, name: "debugMode" };
  for (const [valid, left, operator, right, versions] of [
    [true, subject, "==", version, true],
    [true, read, "<", version, true],
    [true, version, ">=", readInBrackets, true],
    [false, subject, "<", version, true],
    [false, version, "==", subject, true],
    [false, read, "<", oldInBrackets, true],
    [false, read, "<", debugMode, true],
    [false, read, "<", read, true],
    [false, version, "<", version, true],
    [false, read, "+", version, true],
    [false, read, "<", version, false],
    [false, version, "<", readInBrackets, undefined],
    [true, read, "+", version, undefined],
    [true, version, "<", old, undefined],
    [false, { ...read, name: "lastSave" }, "+", version, undefined],
  ] as const) {
    const comparison = JSON.stringify({ kind: "binary", operator, left, right, versions, span });
    const text: string = written.replace(JSON.stringify(condition), () => comparison);
    assert.equal(validateInstructionPlan(JSON.parse(text)).valid, valid, comparison);
  }
});
