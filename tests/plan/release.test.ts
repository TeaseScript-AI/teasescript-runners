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

test("plan validation takes the mark of versions on a comparison alone, and beside it no text that is none", () => {
  const { plan } = compileSource('---\nversion: 2\n---\nlet old = lastVersion < "1.5"\nexit\n');
  const written = JSON.stringify(plan);
  assert.deepEqual(validateInstructionPlan(JSON.parse(written)).errors, []);
  for (const [from, to] of [
    ['"operator":"<"', '"operator":"+"'],
    ['"versions":true', '"versions":false'],
    ['"value":"1.5"', '"value":"old"'],
  ] as const) {
    assert.ok(written.includes(from), from);
    const { errors } = validateInstructionPlan(JSON.parse(written.replace(from, to)));
    assert.deepEqual(
      errors.map(({ code, path }) => [code, path.split(".").at(-1)]),
      [["TSC002", "versions"]],
      to,
    );
  }
});
