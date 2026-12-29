import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";

// V30 §22, "Camera view": the placement is "window" or "stage", and another value fails with TSV059, also at runtime.

const RULE = 'Camera placement must be "window" or "stage"';

function diagnostics(source: string, globals: readonly string[] = []) {
  return compileSource(source, { globals }).diagnostics.map(
    ({ severity, code, message }) => [severity, code, message] as const,
  );
}

test("a placement of another type fails with TSV059 and one text when compiled and when run", () => {
  for (const [value, shown, source] of [
    ["null", "null", "let view = showCamera\nview.placement = null"],
    [
      "5",
      "a whole number (integer)",
      "let view = showCamera\nlet where = 5\nview.placement = where",
    ],
    [
      "true",
      "true or false (boolean)",
      "function place(v, where) {\n    v.placement = where\n}\nplace(showCamera, true)",
    ],
  ] as const) {
    const message = `${RULE}, but this is ${shown}.`;
    assert.deepEqual(diagnostics(`${source}\nexit`), [["error", "TSV059", message]], source);
    // (an object with a placement reaches the parameter too, so the compiler only warns)
    const { failure } = playValid(
      `function place(v) {\n    v.placement = ${value}\n}\nplace({ placement: ${value} })\nplace(showCamera)\nexit`,
      { warnings: ["TSV043"] },
    );
    assert.deepEqual([failure?.code, failure?.message], ["TSV059", message]);
  }
});

test("a placement of unknown type warns with the code and the rule that its stop gives", () => {
  const source = "let view = showCamera\nview.placement = hostValue\nexit";
  const [[severity, code, message] = [], ...others] = diagnostics(source, ["hostValue"]);
  assert.deepEqual([severity, code, others], ["warning", "TSV059", []]);
  assert.ok(message?.startsWith(`${RULE}, but 'hostValue' may be a value of another type here.`));
  const { failure } = playValid(source, { globals: { hostValue: 5 }, warnings: ["TSV059"] });
  assert.equal(failure?.code, "TSV059");
});

test("a literal that holds a warned placement's value adds no warning of its own", () => {
  for (const [lines, codes] of [
    ['view.placement = [hostValue[0], "stage"][0]', ["TSV043", "TSV059"]],
    ['let where = hostValue\nview.placement = where\nsay [where, "stage"][0]', ["TSV059"]],
  ] as const)
    assert.deepEqual(
      diagnostics(`let view = showCamera\n${lines}\nexit`, ["hostValue"]).map(([, code]) => code),
      codes,
      lines,
    );
});

test("the fallback advised for a placement that may be null is a placement", () => {
  const script = (value: string) =>
    `function move(where: string?) {\n    let view = showCamera stage\n    view.placement = ${value}\n    say view.placement, instant\n}\nmove(null)\nexit`;
  const [[severity, code, message] = [], ...others] = diagnostics(script("where"));
  assert.deepEqual([severity, code, others], ["error", "TSV059", []]);
  const advised = /give a fallback, as in '(.*)'\.$/.exec(message ?? "")?.[1];
  assert.ok(advised !== undefined, message);
  assert.deepEqual(playValid(script(advised)).said, ["window"]);
});
