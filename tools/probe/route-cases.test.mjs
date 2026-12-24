// `probe.mjs --route`'s work limit (`probe-route.mjs`' header): what each compile is given, and the forms refused,
// with no build; `tests/language-tooling/probe-route-tool.test.ts` plays the route itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { caseList, compileOptionsFor } from "./cases.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const fail = (message) => {
  throw new Error(message);
};

test("probe --route gives each compile a case's work limit, else --work-limit's, beside the host globals its inputs give", () => {
  const [own, other] = caseList(
    JSON.stringify([
      { name: "own", source: "exit\n", workLimit: 50, inputs: [{ globals: { hostValue: 2 } }] },
      { name: "other", source: "exit\n" },
    ]),
    fail,
  );
  assert.deepEqual(compileOptionsFor(own, own.inputs, ["g"], 900), {
    globals: ["g", "hostValue"],
    typeAnalysisWorkLimit: 50,
  });
  assert.deepEqual(compileOptionsFor(other, [{}], [], 900), {
    globals: [],
    typeAnalysisWorkLimit: 900,
  });
  assert.deepEqual(compileOptionsFor(other, [{}], [], undefined), { globals: [] });
});

test("probe --route refuses a work limit that is no whole number from 1, in a case or as --work-limit", () => {
  for (const workLimit of [0, 2.5, "100"])
    assert.throws(
      () => caseList(JSON.stringify([{ name: "a", source: "exit\n", workLimit }]), fail),
      /case 0: workLimit is a whole number from 1\./u,
    );
  const ran = spawnSync(process.execPath, [probe, "--route", "--work-limit", "0", "-"], {
    encoding: "utf8",
  });
  assert.equal(ran.status, 2, ran.stdout);
  assert.match(ran.stderr, /--work-limit takes a whole number from 1, not 0\./u);
});

test("probe --route refuses an input's reading time or a press's time that is no whole number from 0", () => {
  const inputsOf = (input) =>
    caseList(JSON.stringify([{ name: "a", source: "exit\n", inputs: [input] }]), fail)[0].inputs;
  const timed = { readingMs: 0, answers: [{ press: "Look", at: 2500 }] };
  assert.deepEqual(inputsOf(timed), [timed]);
  for (const wrong of [-1, 2.5, "100"]) {
    assert.throws(() => inputsOf({ readingMs: wrong }), /readingMs\?: whole number from 0/u);
    assert.throws(
      () => inputsOf({ answers: [{ press: "Look", at: wrong }] }),
      /input 0 has a press whose at is no whole number from 0\./u,
    );
  }
});
