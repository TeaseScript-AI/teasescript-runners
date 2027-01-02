// `probe.mjs --route`'s work limit (`probe-route.mjs`' header) and `--shard`: what each compile and each part is given,
// and the forms refused, with no build; `tests/language-tooling/probe-route-tool.test.ts` plays the route itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { caseList, compileOptionsFor, shardOf } from "./cases.mjs";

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

test("a case's advice has a regex with a group, a text to replace and a place for what the message says", () => {
  const advice = { says: "such as (.*)", from: "a", to: "{}" };
  const read = (given) =>
    caseList(JSON.stringify([{ name: "a", source: "exit\n", advice: given }]), fail);
  assert.deepEqual(read(advice)[0].advice, advice);
  const says = ["such as", "(", "(a)?|\\"].map((each) => ({ says: each }));
  for (const wrong of [...says, { from: "" }, { to: "b" }, { at: 1 }])
    assert.throws(() => read({ ...advice, ...wrong }), /case 0: advice is \{ "says"/u);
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

test("--shard I/N takes every Nth case from the Ith, and refuses a part out of range or without a case", () => {
  const cases = ["a", "b", "c", "d", "e"];
  assert.deepEqual(shardOf(cases, undefined, fail), cases);
  assert.deepEqual(shardOf(cases, "0/2", fail), ["a", "c", "e"]);
  assert.deepEqual(shardOf(cases, "1/2", fail), ["b", "d"]);
  for (const wrong of ["2/2", "0/0", "-1/2", "1", "1/2/3", ""])
    assert.throws(() => shardOf(cases, wrong, fail), /--shard is I\/N with 0 <= I < N/u);
  assert.throws(() => shardOf(cases, "5/6", fail), /--shard 5\/6 has no case: --cases holds 5/u);
  const ran = spawnSync(process.execPath, [probe, "--route", "--shard", "0/2", "-"], {
    encoding: "utf8",
  });
  assert.equal(ran.status, 2, ran.stdout);
  assert.match(ran.stderr, /--shard applies to --route --cases and --follow --cases only\./u);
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
