import assert from "node:assert/strict";
import test from "node:test";
import { compileProject } from "../../../src/compiler.js";
import { runGlobals } from "../../helpers/type-core-route.js";

function compile(source: string) {
  return compileProject([{ path: "main.tease", source: source + "\nexit\n" }], {
    globals: ["hostValue"],
  });
}

test("a forwarded scalar keeps its ingress check and the original value", () => {
  const { plan } = compile(`function showValue(x) { return "(\${x})" }
function relayValue(v) {
  say v == true, instant
  say showValue(v), instant
}
let token: string | boolean | null = hostValue
relayValue(token)`);
  assert.ok(plan);
  for (const hostValue of [true, "ok"]) {
    const result = runGlobals(plan, { hostValue });
    assert.equal(result.status, "halted");
    assert.deepEqual(
      result.said.map((s) => s.text),
      [String(hostValue === true), `(${hostValue})`],
    );
  }
  assert.match(runGlobals(plan, { hostValue: 4 }).failure ?? "", /^TSR058@/);
});

test("a returned selection keeps the list bounds check at its original use", () => {
  const { plan } = compile(`function selectRow(xs, n) { return xs[n] }
let rows: list[list[string | boolean]] = [["ok", true]]
say "\${selectRow(rows, 0)[0]}", instant
say selectRow(rows, 1).length, instant`);
  assert.ok(plan);
  const run = runGlobals(plan, {});
  assert.deepEqual(
    run.said.map((s) => s.text),
    ["ok"],
  );
  assert.match(run.failure ?? "", /^TSR025@/);
});
