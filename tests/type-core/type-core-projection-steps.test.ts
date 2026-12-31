import assert from "node:assert/strict";
import test from "node:test";
import type { PropertyAccessExpression } from "../../src/ast.js";
import { keyOf, keyOfText, keyStep } from "../../src/type-inference/core/definitions.js";
import { CoreProgram, siteKey } from "../../src/type-inference/core/program.js";
import { prefixPath } from "../../src/type-inference/core/projection-prefixes.js";
import { writtenName } from "../../src/type-inference/core/projection-steps.js";
import { coreRequest } from "../helpers/type-core-analysis.js";

test("an element step names the place of its index or key, read or stored through", () => {
  const source = [
    "let i = 0",
    "let xs = [[1], [2]]",
    'let d = dict{"a": 1}',
    "say xs[(i)]",
    "xs[i][1] = 3",
    'd["b"] = 4',
    "say xs[i + 1].first",
    "exit",
  ].join("\n");
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const program = new CoreProgram(request);
  program.index();
  const named = [...program.projOf].flatMap(([place, { step }]) => {
    if (step.op !== "index") return [];
    const index = program.indexOf.get(place);
    const text = (id: number): string => program.textAt(program.place(id).site!);
    return [`${text(place)}: ${index === undefined ? "none" : text(index)}`];
  });
  assert.deepEqual(named.sort(), [
    'd["b"]: "b"',
    "xs[(i)]: i",
    "xs[i + 1]: i + 1",
    "xs[i]: i",
    "xs[i][1]: 1",
  ]);
});

// #3979: a projection's step comes from its resolver; a reader keys it only by the resolved step's fields.
test("each projection's step resolves as the base dispatches its name, and keys only through the resolved step", () => {
  const source = [
    "let o = {p: 1, element: 6}",
    "let xs = [1]",
    "say o.p",
    "say o.element",
    "say xs.first",
    "say xs.last",
    "say xs.random()",
    "say xs[0]",
    "for x in xs { say x }",
    "say xs.length",
    "xs.add(2)",
    'let d = dict{"a": 1}',
    "say d.keys",
    "say d.values",
    "for k, v in d { say v }",
    "let t = getDate()",
    "say t.year",
    "exit",
  ].join("\n");
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const program = new CoreProgram(request);
  program.index();
  const steps = [...program.projOf.values()].map(({ step }) =>
    [step.op, step.key, step.stored, step.draws, writtenName(step).text].join(" "),
  );
  assert.deepEqual(
    new Set(steps),
    new Set([
      "property p p false p",
      "property 'element 'element false element",
      "selection element first false first",
      "selection element last false last",
      "selection element random() true random()",
      "index element index false index",
      "iteration iteration iteration false iteration",
      "length length length false length",
      "element element element false element",
      "keys keys keys false keys",
      "values values values false values",
      "entry element entry false entry",
      "declared year year false year",
    ]),
  );
  // (four siblings on one key path, each its own prefix; a syntax reader's step is its projection's own)
  const reads = ["xs.first", "xs.last", "xs.random()", "xs[0]"].map((text) => {
    const start = source.indexOf(`say ${text}`) + 4;
    return program.placeBySite.get(siteKey({ file: 0, start, end: start + text.length }))!;
  });
  const prefixes = reads.map((place) => program.prefixes.byPlace.get(place)!);
  assert.equal(new Set(prefixes).size, 4);
  assert.deepEqual(
    prefixes.map((id) => prefixPath(program.prefixes, id)),
    [["element"], ["element"], ["element"], ["element"]],
  );
  const first = accessAt(request.files[0]!.program, source.indexOf("xs.first"));
  assert.equal(program.accessStep(first), program.projOf.get(reads[0]!)!.step);
  const projection = [...program.projOf.values()][0]!;
  // @ts-expect-error -- a projection's step is no key's step: its resolver's fields are (#3979)
  keyOf(0, [projection.step]);
  // @ts-expect-error -- a step's written name is a message's text, never a key's step (#3979)
  keyOf(0, [writtenName(projection.step).text]);
  // @ts-expect-error -- as `keyOf`'s: no key helper takes a written name (#3979)
  keyStep(keyOf(0, []), 0, writtenName(projection.step).text);
  // @ts-expect-error -- as `keyOf`'s
  keyOfText(0, writtenName(projection.step).text);
});

/** The property access that starts at `offset`. */
function accessAt(root: unknown, offset: number): PropertyAccessExpression {
  const pending = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== "object") continue;
    // EVIDENCE: invariant: a parsed node or an array of them, read by key.
    const fields = value as Readonly<Record<string, unknown>>;
    if (fields["kind"] === "propertyAccessExpression") {
      // EVIDENCE: invariant: a parsed node of the kind `propertyAccessExpression` is a property access.
      const access = value as PropertyAccessExpression;
      if (access.span.start.offset === offset) return access;
    }
    pending.push(...Object.values(fields));
  }
  throw new Error(`no property access at ${offset}`);
}
