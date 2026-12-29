// `probe.mjs --compare-route --judge` (`judge-join.mjs`' header): two outputs' verdicts joined per case and mode.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { judgeJoined } from "./judge-join.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
const ALL = MODES.join(" / ");
const plan = { outcome: "plan", diagnostics: [], checks: [] };
const errors = {
  outcome: "errors",
  diagnostics: [
    { severity: "error", code: "TSV041", message: "m", at: "main.tease:2:5", text: "n" },
  ],
};
const refusal = { outcome: "refused", refusal: { what: "this calculation", at: "main.tease:2:5" } };
const threw = { outcome: "threw", error: "TypeError: x" };
const check = {
  field: "typeCheck",
  path: "main.tease",
  line: 6,
  offset: 76,
  end: 98,
  type: "integer",
  place: "'k'",
};
/** A record whose modes give `answer`, but those `apart` names. */
const record = (name, answer, apart = {}) => ({
  name,
  globals: [],
  route: Object.fromEntries(MODES.map((mode) => [mode, apart[mode] ?? answer])),
  modes: [MODES],
});
const output = (...records) => records.map((each) => `${JSON.stringify(each)}\n`).join("");
const expected = {
  kept: { plan: true },
  inherited: { plan: true },
  lost: { plan: true },
  mended: { plan: true },
  either: { anyOf: [{ errors: "any" }, { plan: true }] },
  absent: { plan: true },
};
const base = output(
  record("kept", plan),
  record("inherited", errors),
  record("lost", plan, { reversed: errors }),
  record("mended", errors),
  record("either", errors),
  record("unwritten", plan),
);
const head = output(
  record("kept", plan),
  record("inherited", errors),
  record("lost", plan),
  record("mended", plan),
  record("either", plan),
  record("unwritten", plan),
);

test("each case and mode is classed by both sides' verdicts, the inherited misses apart from the new, and a case or mode on one side is not judged", () => {
  const joined = judgeJoined(JSON.stringify(expected), base, head);
  const miss = "wanted a plan, got errors TSV041@main.tease:2:5";
  assert.deepEqual(joined.lines, [
    `"kept" [${ALL}]: plan->plan, right at both`,
    `"inherited" [${ALL}]: errors->errors, missed at both (both: ${miss})`,
    '"lost" [forward / forward, unshared / reversed, unshared]: plan->plan, right at both',
    `"lost" [reversed]: errors->plan, newly right (base: ${miss})`,
    `"mended" [${ALL}]: errors->plan, newly right (base: ${miss})`,
    `"either" [${ALL}]: errors->plan, right at both (base: answer 1 of 2; head: answer 2 of 2)`,
    '"unwritten": no expected answer',
    '"absent": no record',
    "errors->errors, missed at both: 4",
    "errors->plan, newly right: 5",
    "errors->plan, right at both: 4",
    "plan->plan, right at both: 7",
    "20 case-modes: 11 right at both, 4 missed at both, 0 newly missed, 0 newly wrong, 5 newly right; 4 not judged at both; 1 expected cases without a record",
  ]);
  assert.equal(joined.failed, true);
  // (a plan turned errors is newly missed; a case one side lacks is not judged)
  const swapped = judgeJoined(
    JSON.stringify({ lost: expected.lost, mended: expected.mended }),
    output(record("lost", plan), record("mended", plan)),
    output(record("lost", plan, { reversed: errors })),
  );
  assert.deepEqual(swapped.lines, [
    '"lost" [forward / forward, unshared / reversed, unshared]: plan->plan, right at both',
    `"lost" [reversed]: plan->errors, newly missed (head: ${miss})`,
    `"mended" [${ALL}]: only in base`,
    "plan->errors, newly missed: 1",
    "plan->plan, right at both: 3",
    "4 case-modes: 3 right at both, 0 missed at both, 1 newly missed, 0 newly wrong, 0 newly right; 4 not judged at both; 0 expected cases without a record",
  ]);
});

test("where both miss, a wrong plan or a throw where the base gave neither, or errors over a base refusal where only a plan is right, is newly wrong and fails; a refusal kept, errors over a refusal where errors are admitted, the same wrong plan or a kept throw stays missed at both", () => {
  const warned = { plan: true, warnings: ["TSW019"] };
  /** Each case's expected answer, base answer and head answer. */
  const cases = {
    lifted: [{ plan: true }, refusal, plan],
    wrong: [warned, refusal, plan],
    crash: [{ plan: true }, refusal, threw],
    kept: [{ plan: true }, refusal, refusal],
    erred: [{ plan: true }, refusal, errors],
    unlifted: [{ refused: "this calculation" }, refusal, plan],
    "error planned": [warned, errors, plan],
    "error crash": [{ plan: true }, errors, threw],
    "same wrong plan": [warned, plan, plan],
    "kept throw": [{ plan: true }, threw, threw],
  };
  const names = Object.keys(cases);
  const want = Object.fromEntries(names.map((name) => [name, cases[name][0]]));
  const side = (at, ...only) =>
    output(...(only.length > 0 ? only : names).map((name) => record(name, cases[name][at])));
  const joined = judgeJoined(JSON.stringify(want), side(1), side(2));
  const refusedNote = 'base: wanted a plan, got refused "this calculation" at main.tease:2:5';
  const erredNote = "wanted a plan, got errors TSV041@main.tease:2:5";
  const threwNote = "wanted a plan, got threw TypeError: x";
  assert.deepEqual(joined.lines, [
    `"lifted" [${ALL}]: refused->plan, newly right (${refusedNote})`,
    `"wrong" [${ALL}]: refused->plan, newly wrong (${refusedNote}; head: wanted warnings TSW019, got none)`,
    `"crash" [${ALL}]: refused->threw, newly wrong (${refusedNote}; head: ${threwNote})`,
    `"kept" [${ALL}]: refused->refused, missed at both (both: ${refusedNote.slice(6)})`,
    `"erred" [${ALL}]: refused->errors, newly wrong (${refusedNote}; head: ${erredNote})`,
    `"unlifted" [${ALL}]: refused->plan, newly missed (head: wanted refused "this calculation", got plan)`,
    `"error planned" [${ALL}]: errors->plan, newly wrong (base: ${erredNote}; head: wanted warnings TSW019, got none)`,
    `"error crash" [${ALL}]: errors->threw, newly wrong (base: ${erredNote}; head: ${threwNote})`,
    `"same wrong plan" [${ALL}]: plan->plan, missed at both (both: wanted warnings TSW019, got none)`,
    `"kept throw" [${ALL}]: threw->threw, missed at both (both: ${threwNote})`,
    "errors->plan, newly wrong: 4",
    "errors->threw, newly wrong: 4",
    "plan->plan, missed at both: 4",
    "refused->errors, newly wrong: 4",
    "refused->plan, newly missed: 4",
    "refused->plan, newly right: 4",
    "refused->plan, newly wrong: 4",
    "refused->refused, missed at both: 4",
    "refused->threw, newly wrong: 4",
    "threw->threw, missed at both: 4",
    "40 case-modes: 0 right at both, 12 missed at both, 4 newly missed, 20 newly wrong, 4 newly right; 0 not judged at both; 0 expected cases without a record",
  ]);
  const alone = (name) =>
    judgeJoined(JSON.stringify({ [name]: want[name] }), side(1, name), side(2, name)).failed;
  assert.deepEqual(
    ["wrong", "error planned", "error crash", "erred", "same wrong plan"].map(alone),
    [true, true, true, true, false],
  );
  // (errors over a refusal stay inherited where the case admits errors, alone or beside a plan)
  const admitted = judgeJoined(
    JSON.stringify({
      other: { errors: ["TSV020"] },
      either: { anyOf: [{ errors: ["TSV020"] }, { plan: true }] },
    }),
    output(record("other", refusal), record("either", refusal)),
    output(record("other", errors), record("either", errors)),
  );
  assert.deepEqual(
    [admitted.lines.at(-1), admitted.failed],
    [
      "8 case-modes: 0 right at both, 8 missed at both, 0 newly missed, 0 newly wrong, 0 newly right; 0 not judged at both; 0 expected cases without a record",
      false,
    ],
  );
});

test("where both plans miss, a check, a warning or a run's stop the head's lacks is newly wrong and named, and so is a head plan over a right refusal whose runs no answer admits; plans alike, a gain, a check of another type, named as changed, and admitted runs keep their class", () => {
  const warning = {
    severity: "warning",
    code: "TSV041",
    message: "m",
    at: "main.tease:6:18",
    text: "k",
  };
  /** A plan's runs of the input `one` on two paths, each with these events and status. */
  const runs = (status, ...events) =>
    ["live", "fork"].map((continuation) => ({
      input: "one",
      build: "release",
      continuation,
      status,
      summary: status,
      events: [...events, "exit"],
      storage: [],
    }));
  const stopped = runs("failed", "runtime failure TSR058 at main.tease:6:18: m");
  const said = (text) => runs("halted", `say: ${text}`);
  const guarded = { ...plan, diagnostics: [warning], checks: [check], runs: stopped };
  const bare = { ...plan, runs: said("2.5") };
  const either = (answer) => ({ anyOf: [{ refused: "any" }, { plan: true, ...answer }] });
  const wider = { ...check, type: "integer|string" };
  const { type: _type, ...untyped } = check;
  /** Each case's expected answer, base answer and head answer. */
  const cases = {
    retyped: [{ errors: "any" }, { ...plan, checks: [check] }, { ...plan, checks: [wider] }],
    untyped: [{ errors: "any" }, { ...plan, checks: [check] }, { ...plan, checks: [untyped] }],
    "retyped elsewhere": [
      { errors: "any" },
      { ...plan, checks: [check] },
      { ...plan, checks: [{ ...wider, offset: 80 }] },
    ],
    "two in one": [
      { errors: "any" },
      { ...plan, checks: [check, { ...check, type: "string" }] },
      { ...plan, checks: [wider] },
    ],
    "one path": [{ errors: "any" }, { ...plan, runs: stopped }, { ...plan, runs: [stopped[0]] }],
    lost: [{ errors: "any" }, guarded, bare],
    alike: [{ errors: "any" }, guarded, guarded],
    gained: [{ errors: "any" }, bare, guarded],
    // (both runs say "2.5" where 3 is wanted: the check the head lost changed none of them)
    "same runs": [
      { plan: true, runs: { one: ["say: 3"] } },
      { ...plan, checks: [check], runs: said("2.5") },
      bare,
    ],
    "other runs": [
      { plan: true, runs: { one: ["say: 3"] } },
      { ...plan, checks: [check], runs: said("2") },
      bare,
    ],
    "retyped wrong, same runs": [
      {
        plan: true,
        checks: { "main.tease:6": [{ field: "typeCheck", type: "integer" }] },
        runs: { one: ["say: 3"] },
      },
      { ...plan, checks: [check], runs: said("2.5") },
      { ...plan, checks: [wider], runs: said("2.5") },
    ],
    // (the same words said, and another value stored, which the expected answer does not judge)
    "other storage": [
      { plan: true, runs: { one: ["say: 3"] } },
      { ...plan, checks: [check], runs: said("2.5") },
      { ...plan, runs: said("2.5").map((run) => ({ ...run, storage: [{ key: "k", value: 1 }] })) },
    ],
    "ran wrong": [either({ runs: { one: ["say: 3"] } }), refusal, bare],
    "ran admitted": [either({ warnings: ["TSW019"], runs: { one: ["say: 2.5"] } }), refusal, bare],
  };
  const names = Object.keys(cases);
  const want = Object.fromEntries(names.map((name) => [name, cases[name][0]]));
  const side = (at) => output(...names.map((name) => record(name, cases[name][at])));
  const joined = judgeJoined(JSON.stringify(want), side(1), side(2));
  const planned = "wanted errors of any codes, got plan";
  const warned = `${planned} TSV041@main.tease:6:18`;
  const stop = "stop TSR058 at main.tease:6:18";
  const refused = "answer 1 of 2";
  const lostCheck = "check main.tease:6 typeCheck integer 'k' (76-98)";
  const misread =
    "checks at main.tease:6 wanted typeCheck integer; got typeCheck integer|string 'k'";
  const wanted = (text) =>
    `[one (release live)] wanted say: 3; got say: ${text}; [one (release fork)] wanted say: 3; got say: ${text}`;
  assert.deepEqual(joined.lines.slice(0, names.length), [
    `"retyped" [${ALL}]: plan->plan, missed at both (both: ${planned}; changed: check main.tease:6 typeCheck integer → integer|string 'k' (76-98))`,
    `"untyped" [${ALL}]: plan->plan, newly wrong (both: ${planned}; lost: check main.tease:6 typeCheck integer 'k' (76-98))`,
    `"retyped elsewhere" [${ALL}]: plan->plan, newly wrong (both: ${planned}; lost: check main.tease:6 typeCheck integer 'k' (76-98))`,
    `"two in one" [${ALL}]: plan->plan, newly wrong (both: ${planned}; lost: check main.tease:6 typeCheck string 'k' (76-98); changed: check main.tease:6 typeCheck integer → integer|string 'k' (76-98))`,
    `"one path" [${ALL}]: plan->plan, newly wrong (both: ${planned}; lost: run one (release fork))`,
    `"lost" [${ALL}]: plan->plan, newly wrong (base: ${warned}; head: ${planned}; lost: check main.tease:6 typeCheck integer 'k' (76-98), warning TSV041 at main.tease:6:18, run one: ${stop})`,
    `"alike" [${ALL}]: plan->plan, missed at both (both: ${warned})`,
    `"gained" [${ALL}]: plan->plan, missed at both (base: ${planned}; head: ${warned})`,
    `"same runs" [${ALL}]: plan->plan, missed at both (both: ${wanted("2.5")}; lost: ${lostCheck})`,
    `"other runs" [${ALL}]: plan->plan, newly wrong (base: ${wanted("2")}; head: ${wanted("2.5")}; lost: ${lostCheck})`,
    `"retyped wrong, same runs" [${ALL}]: plan->plan, newly wrong (base: ${wanted("2.5")}; head: ${misread}; ${wanted("2.5")}; changed: check main.tease:6 typeCheck integer → integer|string 'k' (76-98); new: ${misread})`,
    `"other storage" [${ALL}]: plan->plan, newly wrong (both: ${wanted("2.5")}; lost: ${lostCheck})`,
    `"ran wrong" [${ALL}]: refused->plan, newly wrong (base: ${refused}; head: wanted one of 2 answers: (1) wanted refused by any sentence, got plan; (2) [one (release live)] wanted say: 3; got say: 2.5; [one (release fork)] wanted say: 3; got say: 2.5)`,
    `"ran admitted" [${ALL}]: refused->plan, newly missed (base: ${refused}; head: wanted one of 2 answers: (1) wanted refused by any sentence, got plan; (2) wanted warnings TSW019, got none)`,
  ]);
  assert.equal(
    joined.lines.at(-1),
    "56 case-modes: 0 right at both, 16 missed at both, 4 newly missed, 36 newly wrong, 0 newly right; 0 not judged at both; 0 expected cases without a record",
  );
  const byCase = judgeJoined(JSON.stringify(want), side(1), side(2), true).lines;
  assert.ok(
    byCase.includes(`"same runs": missed -> missed, missed at both 4; lost at head: ${lostCheck}`),
  );
  assert.equal(
    byCase[names.indexOf("retyped")],
    `"retyped": missed -> missed, missed at both 4; changed: check main.tease:6 typeCheck integer → integer|string 'k' (76-98)`,
  );
});

test("where both plans miss the checks an answer names on a line, a check whose type was right at the base alone is newly wrong, also where another check there still fits its entry or it fits another's; one wrong at both keeps missed at both", () => {
  const other = { ...check, offset: 90, place: "'m'" };
  const wrong = { ...check, offset: 95, place: "'z'", type: "boolean" };
  const typed = (each, type) => ({ ...each, type });
  const named = (...types) => ({
    plan: true,
    checks: { "main.tease:6": types.map((type) => ({ field: "typeCheck", type })) },
  });
  /** Each case's expected answer, base checks and head checks. */
  const cases = {
    "fits none": [named("integer"), [check, other, wrong], [typed(check, "string"), other, wrong]],
    "fits another": [
      named("integer", "string"),
      [check, typed(other, "string"), wrong],
      [typed(check, "string"), typed(other, "string"), wrong],
    ],
    "wrong at both": [named("integer"), [other, wrong], [other, typed(wrong, "string")]],
  };
  const names = Object.keys(cases);
  const want = Object.fromEntries(names.map((name) => [name, cases[name][0]]));
  const side = (at) =>
    output(...names.map((name) => record(name, { ...plan, checks: cases[name][at] })));
  const { lines } = judgeJoined(JSON.stringify(want), side(1), side(2), true);
  const broken = "check main.tease:6 typeCheck integer → string 'k' (76-98)";
  assert.deepEqual(lines.slice(0, names.length), [
    `"fits none": missed -> missed, newly wrong 4; changed: ${broken}; new at head: ${broken}`,
    `"fits another": missed -> missed, newly wrong 4; changed: ${broken}; new at head: ${broken}`,
    `"wrong at both": missed -> missed, missed at both 4; changed: check main.tease:6 typeCheck boolean → string 'z' (95-98)`,
  ]);
});

test("where both miss over a base plan, a run the base passes and the head fails, by a plan or by none, or a warning only the head's plan gives, at a place, by code or by its words, is newly wrong and named, whatever else the base misses; a run failing at both, or an input the base did not play, keeps missed at both", () => {
  /** A run of `input` on one path that says `text`. */
  const run = (input, text) => ({
    input,
    build: "release",
    continuation: "live",
    status: "halted",
    summary: "halted",
    events: [`say: ${text}`, "exit"],
    storage: [],
  });
  const warning = (at, code = "TSV041") => ({
    severity: "warning",
    code,
    message: "m",
    at,
    text: "k",
  });
  const runs = { a: ["say: 1"], b: ["say: 2"] };
  /** Each case's expected answer, base answer and head answer. */
  const cases = {
    "new stop": [
      { plan: true, runs },
      { ...plan, runs: [run("a", "1"), run("b", "9")] },
      { ...plan, runs: [run("a", "8"), run("b", "9")] },
    ],
    "new warning": [
      { plan: true, warnings: ["TSV041 at main.tease:3:7"] },
      plan,
      { ...plan, diagnostics: [warning("main.tease:3:7"), warning("main.tease:3:21")] },
    ],
    "new code": [
      { plan: true, warnings: [] },
      { ...plan, diagnostics: [warning("main.tease:2:7", "TSV046")] },
      { ...plan, diagnostics: [warning("main.tease:2:7", "TSV046"), warning("main.tease:3:7")] },
    ],
    "same miss": [
      { plan: true, runs: { a: ["say: 1"] } },
      { ...plan, runs: [run("a", "8")] },
      { ...plan, runs: [run("a", "7")] },
    ],
    "new words": [
      { plan: true, warnings: [{ code: "TSV041", says: "m" }, "TSV046"] },
      { ...plan, diagnostics: [warning("main.tease:3:7")] },
      { ...plan, diagnostics: [{ ...warning("main.tease:3:7"), message: "x" }] },
    ],
    unplayed: [
      { plan: true, runs },
      { ...plan, runs: [run("b", "9")] },
      { ...plan, runs: [run("a", "8"), run("b", "9")] },
    ],
    unrun: [{ plan: true, runs }, plan, { ...plan, runs: [run("a", "1")] }],
    "erred stop": [{ plan: true, runs }, { ...plan, runs: [run("a", "1"), run("b", "9")] }, errors],
    "erred both": [{ plan: true, runs }, { ...plan, runs: [run("a", "8"), run("b", "9")] }, errors],
    "erred unnamed": [
      { plan: true, runs: { a: ["say: 1"] } },
      { ...plan, runs: [run("a", "8"), run("c", "1")] },
      errors,
    ],
  };
  const names = Object.keys(cases);
  const want = JSON.stringify(Object.fromEntries(names.map((name) => [name, cases[name][0]])));
  const side = (at) => output(...names.map((name) => record(name, cases[name][at])));
  const joined = judgeJoined(want, side(1), side(2));
  const a = (got) => `[a (release live)] wanted say: 1; got say: ${got}`;
  const b9 = "[b (release live)] wanted say: 2; got say: 9";
  const extra = "warning TSV041 at main.tease:3:21 not expected";
  const erred = "wanted a plan, got errors TSV041@main.tease:2:5";
  const words = [
    'no warning TSV041 saying "m"',
    'warning TSV041 at main.tease:3:7 saying "x" not expected',
  ];
  assert.deepEqual(joined.lines, [
    `"new stop" [${ALL}]: plan->plan, newly wrong (base: ${b9}; head: ${a(8)}; ${b9}; new: ${a(8)})`,
    `"new warning" [${ALL}]: plan->plan, newly wrong (base: no warning TSV041 at main.tease:3:7; head: ${extra}; new: ${extra})`,
    `"new code" [${ALL}]: plan->plan, newly wrong (base: wanted warnings , got TSV046; head: wanted warnings , got TSV041,TSV046; new: warning TSV041 not expected)`,
    `"same miss" [${ALL}]: plan->plan, missed at both (base: ${a(8)}; head: ${a(7)})`,
    `"new words" [${ALL}]: plan->plan, newly wrong (base: no warning TSV046; head: ${words[0]}; no warning TSV046; ${words[1]}; new: ${words.join("; ")})`,
    `"unplayed" [${ALL}]: plan->plan, missed at both (base: [a] no runs; ${b9}; head: ${a(8)}; ${b9})`,
    `"unrun" [${ALL}]: plan->plan, missed at both (base: wanted runs, got none (no --run); head: [b] no runs)`,
    `"erred stop" [${ALL}]: plan->errors, newly wrong (base: ${b9}; head: ${erred}; new: run a (release live))`,
    `"erred both" [${ALL}]: plan->errors, missed at both (base: ${a(8)}; ${b9}; head: ${erred})`,
    `"erred unnamed" [${ALL}]: plan->errors, missed at both (base: ${a(8)}; [c] no expected run; head: ${erred})`,
    "plan->errors, missed at both: 8",
    "plan->errors, newly wrong: 4",
    "plan->plan, missed at both: 12",
    "plan->plan, newly wrong: 16",
    "40 case-modes: 0 right at both, 20 missed at both, 0 newly missed, 20 newly wrong, 0 newly right; 0 not judged at both; 0 expected cases without a record",
  ]);
  assert.equal(joined.failed, true);
  assert.deepEqual(judgeJoined(want, side(1), side(2), true).lines.slice(0, 3), [
    '"new stop": missed -> missed, newly wrong 4; new at head: run a (release live)',
    `"new warning": missed -> missed, newly wrong 4; new at head: warning TSV041 at main.tease:3:21`,
    '"new code": missed -> missed, newly wrong 4; new at head: warning TSV041 not expected',
  ]);
});

test("--by-case prints each case once, both sides' verdicts over the modes judged at both and each class with its modes, the counts as the summary's", () => {
  const tail = (lines) => lines.slice(-5);
  const plain = judgeJoined(JSON.stringify(expected), base, head);
  const joined = judgeJoined(JSON.stringify(expected), base, head, true);
  assert.deepEqual(joined.lines, [
    '"kept": right -> right, right at both 4',
    '"inherited": missed -> missed, missed at both 4',
    '"lost": right in 3 of 4 -> right, right at both 3, newly right 1',
    '"mended": missed -> right, newly right 4',
    '"either": right -> right, right at both 4',
    '"unwritten": no expected answer',
    '"absent": no record',
    ...tail(plain.lines),
  ]);
  assert.equal(joined.failed, plain.failed);
  const swapped = judgeJoined(
    JSON.stringify({ lost: expected.lost, mended: expected.mended }),
    output(record("lost", plan), record("mended", plan)),
    output(record("lost", plan, { reversed: errors })),
    true,
  );
  assert.deepEqual(swapped.lines.slice(0, 2), [
    '"lost": right -> right in 3 of 4, right at both 3, newly missed 1',
    '"mended": only in base 4',
  ]);
});

test("probe --compare-route --judge exits 0 where only inherited misses remain, 1 on a new miss and 2 beside another option", () => {
  const folder = mkdtempSync(join(tmpdir(), "probe-judge-join-"));
  try {
    const run = (headText, ...more) => {
      const file = (name, text) => {
        writeFileSync(join(folder, name), text);
        return join(folder, name);
      };
      return spawnSync(
        process.execPath,
        [
          probe,
          "--compare-route",
          ...more,
          "--judge",
          file(
            "expected.json",
            JSON.stringify({ kept: { plan: true }, inherited: { plan: true } }),
          ),
          file("base.jsonl", output(record("kept", plan), record("inherited", errors))),
          file("head.jsonl", headText),
        ],
        { encoding: "utf8" },
      );
    };
    const inherited = run(output(record("kept", plan), record("inherited", errors)));
    assert.equal(inherited.status, 0, inherited.stderr);
    const lost = run(output(record("kept", errors), record("inherited", errors)));
    assert.equal(lost.status, 1, lost.stderr);
    assert.match(lost.stdout, /^"kept" \[[^\]]+\]: plan->errors, newly missed /mu);
    const usage = run(output(record("kept", plan)), "--by-outcome");
    assert.equal(usage.status, 2, usage.stdout);
    const byCase = run(output(record("kept", plan), record("inherited", errors)), "--by-case");
    assert.equal(byCase.status, 0, byCase.stderr);
    assert.match(byCase.stdout, /^"kept": right -> right, right at both 4$/mu);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
