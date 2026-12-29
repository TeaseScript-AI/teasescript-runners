// `probe.mjs --judge` (`judge.mjs`' header): each form of expected answer judged per case and mode, and its exits.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { judgeRoute } from "./judge.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
const ALL = MODES.join(" / ");
const diagnostic = (severity, code) => ({
  severity,
  code,
  message: "m",
  at: "main.tease:2:5",
  text: "n",
});
const refused = {
  outcome: "refused",
  refusal: { what: "this written type", at: "main.tease:1:9", text: "integer", limit: false },
};
const errors = {
  outcome: "errors",
  diagnostics: [
    diagnostic("error", "TSV041"),
    diagnostic("error", "TSV041"),
    diagnostic("error", "TSV020"),
  ],
};
const played = {
  input: "text",
  status: "failed",
  summary: "failed",
  events: [
    "say: a",
    "requested: delay",
    "actionCompleted",
    "warning TSW019 at main.tease:3:1: m",
    "runtime failure TSR058 at main.tease:4:5: m",
  ],
};
const plan = {
  outcome: "plan",
  diagnostics: [diagnostic("warning", "TSV046")],
  checks: [],
  runs: [played, { input: 1, status: "halted", summary: "halted", events: ["say: b", "exit"] }],
};
/** A record whose modes give `answer`, but those `apart` names. */
const record = (name, answer, apart = {}) => ({
  name,
  globals: [],
  route: Object.fromEntries(MODES.map((mode) => [mode, apart[mode] ?? answer])),
  modes: [MODES],
});
const output = (...records) => records.map((each) => `${JSON.stringify(each)}\n`).join("");
const records = output(
  record("refused", refused),
  record("errors", errors),
  record("plan", plan, { reversed: { ...plan, runs: [{ input: "text", threw: "TypeError: x" }] } }),
);
const expected = {
  refused: { refused: "this written type" },
  errors: { errors: ["TSV020", "TSV041"] },
  plan: {
    plan: true,
    warnings: ["TSV046"],
    runs: { text: ["say: a", "warning TSW019", "fail TSR058"], 1: ["say: b"] },
  },
};

test("each form of expected answer is judged per case and mode, errors of any codes, a record or an expected case without the other and an input two runs share included", () => {
  const judged = judgeRoute(JSON.stringify(expected), records);
  assert.deepEqual(judged.lines, [
    `"refused" [${ALL}]: as expected`,
    `"errors" [${ALL}]: as expected`,
    '"plan" [forward / forward, unshared / reversed, unshared]: as expected',
    '"plan" [reversed]: [1] no runs; [text] wanted say: a | warning TSW019 | fail TSR058; got threw TypeError: x',
    "11 case-modes as expected, 1 not; 0 expected cases without a record",
  ]);
  assert.equal(judged.failed, true);
  const { refused: _refused, ...withoutOne } = expected;
  // (a label equal to another run's index: the second run, as expected, does not hide the first)
  const twice = {
    ...plan,
    runs: [{ ...plan.runs[1], input: "1", events: ["say: c"] }, plan.runs[1]],
  };
  const unmatched = judgeRoute(
    JSON.stringify({
      ...withoutOne,
      absent: { plan: true },
      twice: { plan: true, runs: { 1: ["say: b"] } },
      any: { errors: "any" },
      "any planned": { errors: "any" },
    }),
    output(
      record("refused", refused),
      record("errors", plan),
      record("twice", twice),
      record("any", errors),
      record("any planned", plan),
    ),
  );
  assert.deepEqual(unmatched.lines, [
    '"refused": no expected answer',
    `"errors" [${ALL}]: wanted errors TSV020,TSV041, got plan TSV046@main.tease:2:5`,
    `"twice" [${ALL}]: [1] 2 runs`,
    `"any" [${ALL}]: as expected`,
    `"any planned" [${ALL}]: wanted errors of any codes, got plan TSV046@main.tease:2:5`,
    '"plan": no record',
    '"absent": no record',
    "4 case-modes as expected, 16 not; 2 expected cases without a record",
  ]);
});

test("probe --judge exits 0 where every case and mode is as expected, 1 on a wrong expected row and 2 on answers of another form", () => {
  const folder = mkdtempSync(join(tmpdir(), "probe-judge-"));
  try {
    const judge = (answers) => {
      writeFileSync(join(folder, "expected.json"), JSON.stringify(answers));
      writeFileSync(
        join(folder, "records.jsonl"),
        output(record("refused", refused), record("errors", errors)),
      );
      return spawnSync(
        process.execPath,
        [probe, "--judge", join(folder, "expected.json"), join(folder, "records.jsonl")],
        { encoding: "utf8" },
      );
    };
    const right = { refused: expected.refused, errors: expected.errors };
    const passed = judge(right);
    assert.deepEqual(
      [passed.status, passed.stdout.trim().split("\n").at(-1)],
      [0, "8 case-modes as expected, 0 not; 0 expected cases without a record"],
      passed.stderr,
    );
    const wrong = judge({ ...right, refused: { refused: "this calculation" } });
    assert.equal(wrong.status, 1, wrong.stderr);
    assert.match(
      wrong.stdout,
      new RegExp(
        `^"refused" \\[${ALL}\\]: wanted refused "this calculation", got refused "this written type" at main\\.tease:1:9$`,
        "mu",
      ),
    );
    const unreadable = judge({ ...right, errors: { errors: ["TSV041"], plan: true } });
    assert.equal(unreadable.status, 2, unreadable.stdout);
    assert.match(unreadable.stderr, /^expected "errors": not one of /u);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a run's admissible answers pass on any of them, the line naming which, and fail on an answer outside them", () => {
  const either = (...answers) => ({
    plan: true,
    runs: { text: { anyOf: answers }, 1: ["say: b"] },
  });
  const ended = ["say: a", "warning TSW019", "fail TSR058"];
  const judged = (want) => judgeRoute(JSON.stringify({ plan: want }), output(record("plan", plan)));
  assert.deepEqual(judged(either(["say: c"], ended)).lines, [
    `"plan" [${ALL}]: as expected ([text] answer 2 of 2)`,
    "4 case-modes as expected, 0 not; 0 expected cases without a record",
  ]);
  // (an input's label with a line break stays on its verdict's one line)
  const broken = { ...plan, runs: [{ ...plan.runs[1], input: "day\nnight" }] };
  const label = judgeRoute(
    JSON.stringify({ plan: { plan: true, runs: { "day\nnight": { anyOf: [[], ["say: b"]] } } } }),
    output(record("plan", broken)),
  );
  assert.equal(label.lines[0], `"plan" [${ALL}]: as expected ([day\\nnight] answer 2 of 2)`);
  const outside = judged(either(["say: c"], ["say: a"]));
  assert.deepEqual(outside.lines, [
    `"plan" [${ALL}]: [text] wanted say: c or say: a; got say: a | warning TSW019 | fail TSR058`,
    "0 case-modes as expected, 4 not; 0 expected cases without a record",
  ]);
  assert.equal(outside.failed, true);
  // (a list of answers is the expected file's: none, or one beside another field, is no answer)
  for (const runs of [{ text: { anyOf: [] } }, { text: { anyOf: [ended], also: [] } }])
    assert.throws(
      () =>
        judgeRoute(JSON.stringify({ plan: { plan: true, runs } }), output(record("plan", plan))),
      /not one of/u,
    );
});

test("a stop at a place whatever its code passes on a stop there with any code, and fails on a run that stops elsewhere, without a place, or not at all", () => {
  const stops = (...events) => ({ ...plan, runs: [{ ...played, events }, plan.runs[1]] });
  const at = (code, place) => `runtime failure ${code} at ${place}: m`;
  const judged = (stop, answer) =>
    judgeRoute(
      JSON.stringify({ plan: { plan: true, runs: { text: ["say: a", stop], 1: ["say: b"] } } }),
      output(record("plan", answer)),
    );
  const there = stops("say: a", at("TSR043", "main.tease:4:5"));
  assert.deepEqual(
    ["fail any at main.tease:4", "fail any at main.tease:4:5", "fail any at main.tease:4:6"].map(
      (stop) => judged(stop, there).failed,
    ),
    [false, false, true],
  );
  const wanted = `"plan" [${ALL}]: [text] wanted say: a | fail any at main.tease:4; got say: a`;
  assert.deepEqual(
    [
      stops("say: a", at("TSR024", "main.tease:41:5")),
      stops("say: a", "runtime failure TSR024 at main.tease: m"),
      stops("say: a"),
    ].map((answer) => judged("fail any at main.tease:4", answer).lines[0]),
    [`${wanted} | fail TSR024 at main.tease:41:5`, `${wanted} | fail TSR024`, wanted],
  );
  assert.throws(() => judged("fail any main.tease:4", there), /not one of/u);
});

test("errors and warnings at a place pass on that code of that severity there and fail on one missing, at another place or of the other severity, which codes alone let pass", () => {
  const at = (severity, place) => ({ ...diagnostic(severity, "TSV043"), at: place });
  const answer = (...diagnostics) =>
    diagnostics.some((d) => d.severity === "error")
      ? { outcome: "errors", diagnostics }
      : { outcome: "plan", diagnostics, checks: [] };
  const line = (want, got) =>
    judgeRoute(JSON.stringify({ case: want }), output(record("case", got))).lines[0].slice(
      `"case" [${ALL}]: `.length,
    );
  const both = answer(at("error", "main.tease:6:5"), at("error", "main.tease:8:9"));
  // (the head keeps the wrong one of two errors, and the right one becomes a warning)
  const wrong = answer(at("error", "main.tease:6:5"), at("warning", "main.tease:8:9"));
  const second = { errors: ["TSV043 at main.tease:8"] };
  const twin = { errors: ["TSV043 at main.tease:6", "TSV043 at main.tease:8:9"] };
  const gone = `refused ${JSON.stringify(refused.refusal.what)} at ${refused.refusal.at}`;
  assert.deepEqual(
    [
      [second, answer(at("error", "main.tease:8:9"))],
      [second, both],
      [second, wrong],
      [second, answer(at("error", "main.tease:6:5"))],
      [second, answer(at("warning", "main.tease:8:9"))],
      [twin, both],
      [twin, wrong],
      [{ errors: ["TSV043"] }, wrong],
      [{ errors: ["TSV043 at main.tease:6"], warnings: ["TSV043 at main.tease:8"] }, wrong],
      [{ errors: ["TSV043"], warnings: ["TSV043 at main.tease:9"] }, wrong],
      [
        { plan: true, warnings: ["TSV043 at main.tease:8:5"] },
        answer(at("warning", "main.tease:8:9")),
      ],
      // (a warning answer's differences stand beside a wrong outcome or a wrong error code)
      [{ plan: true, warnings: ["TSV043 at main.tease:8"] }, answer(at("error", "main.tease:8:5"))],
      [
        { errors: ["TSV043 at main.tease:6"], warnings: ["TSV043 at main.tease:8"] },
        answer(at("warning", "main.tease:6:5"), at("warning", "main.tease:9:5")),
      ],
      [
        { errors: ["TSV020"], warnings: ["TSV043 at main.tease:8"] },
        answer(at("error", "main.tease:8:5")),
      ],
      // (what stands beside a refusal, too; an output from before the probe gave it says the outcome alone, #7834)
      [second, { ...refused, shown: [at("error", "main.tease:6:5")] }],
      [
        { plan: true, warnings: ["TSV043 at main.tease:8"] },
        { ...refused, shown: [at("warning", "main.tease:9:1")] },
      ],
      [second, refused],
    ].map(([want, got]) => line(want, got)),
    [
      "as expected",
      "error TSV043 at main.tease:6:5 not expected",
      "error TSV043 at main.tease:8 is a warning; error TSV043 at main.tease:6:5 not expected",
      "no error TSV043 at main.tease:8; error TSV043 at main.tease:6:5 not expected",
      "wanted errors TSV043 at main.tease:8, got plan TSV043@main.tease:8:9; error TSV043 at main.tease:8 is a warning",
      "as expected",
      "error TSV043 at main.tease:8:9 is a warning",
      "as expected",
      "as expected",
      "no warning TSV043 at main.tease:9; warning TSV043 at main.tease:8:9 not expected",
      "no warning TSV043 at main.tease:8:5; warning TSV043 at main.tease:8:9 not expected",
      "wanted a plan, got errors TSV043@main.tease:8:5; warning TSV043 at main.tease:8 is an error",
      "wanted errors TSV043 at main.tease:6, got plan TSV043@main.tease:6:5,TSV043@main.tease:9:5; error TSV043 at main.tease:6 is a warning; no warning TSV043 at main.tease:8; warning TSV043 at main.tease:6:5 not expected; warning TSV043 at main.tease:9:5 not expected",
      "wanted errors TSV020, got errors TSV043@main.tease:8:5; warning TSV043 at main.tease:8 is an error",
      `wanted errors TSV043 at main.tease:8, got ${gone}; no error TSV043 at main.tease:8; error TSV043 at main.tease:6:5 not expected`,
      `wanted a plan, got ${gone}; no warning TSV043 at main.tease:8; warning TSV043 at main.tease:9:1 not expected`,
      `wanted errors TSV043 at main.tease:8, got ${gone}`,
    ],
  );
  assert.throws(() => line({ errors: ["TSV043 at main.tease"] }, both), /not one of/u);
});

test("an entry with what a message says fails on a message that names another block at the same code and place, and one with what it does not say on a message that says it", () => {
  const names = (block) => `A '}' is missing. Close the '{' on line ${block}.`;
  const lost = (...messages) => ({
    outcome: "errors",
    diagnostics: messages.map((message) => ({ ...diagnostic("error", "TSP007"), message })),
  });
  const line = (errors, got) =>
    judgeRoute(JSON.stringify({ case: { errors } }), output(record("case", got))).lines[0].slice(
      `"case" [${ALL}]: `.length,
    );
  const code = "TSP007 at main.tease:2:5";
  const says = { code, says: "the '{' on line 4." };
  const saysNot = { code: "TSP007", saysNot: "Close the" };
  const unexpected = (block) => `error ${code} saying ${JSON.stringify(names(block))} not expected`;
  assert.deepEqual(
    [
      line([says], lost(names(4))),
      line([says], lost(names(14))),
      line([says], lost(names(4), names(5))),
      line([saysNot], lost("A '}' is missing.")),
      line([saysNot], lost(names(4))),
      line([{ ...says, saysNot: "missing" }], lost(names(4))),
      line([{ ...says, code: "TSP007 at main.tease:3" }], lost(names(4))),
    ],
    [
      "as expected",
      `no error ${code} saying "the '{' on line 4."; ${unexpected(14)}`,
      unexpected(5),
      "as expected",
      `no error TSP007 not saying "Close the"; ${unexpected(4)}`,
      `no error ${code} saying "the '{' on line 4." not saying "missing"; ${unexpected(4)}`,
      `no error TSP007 at main.tease:3 saying "the '{' on line 4."; ${unexpected(4)}`,
    ],
  );
  for (const entry of [{ code }, { says: "a" }, { code, says: "" }, { code, holds: "a" }])
    assert.throws(() => line([entry], lost(names(4))), /not one of/u);
});

test("a plan's checks at each place named pass as written, a place and a part only where given, and fail on a wrong, a missing or an extra check there", () => {
  const check = (line, field, more = {}) => ({
    field,
    path: line === null ? null : "main.tease",
    line,
    offset: line,
    end: line,
    ...more,
  });
  const checked = {
    ...plan,
    checks: [
      check(null, "storageTypes", { type: "number", place: "stored key 'n'" }),
      check(3, "typeCheck", { type: "number", place: "variable 'x'" }),
      check(3, "typeCheck", { type: "number", place: "variable 'x'" }),
      check(3, "indexCheck"),
      check(4, "partChecks", { type: "string", place: "variable 'o'", part: ".name" }),
    ],
  };
  const judged = (checks) =>
    judgeRoute(JSON.stringify({ plan: { plan: true, checks } }), output(record("plan", checked)))
      .lines[0];
  const right = {
    "null:null": [{ field: "storageTypes", type: "number", place: "stored key 'n'" }],
    "main.tease:3": [{ field: "indexCheck" }, { field: "typeCheck", type: "number" }],
    "main.tease:5": [],
  };
  assert.equal(judged(right), `"plan" [${ALL}]: as expected`);
  assert.equal(
    judged({ ...right, "main.tease:4": [{ field: "partChecks", type: "string", part: ".name" }] }),
    `"plan" [${ALL}]: as expected`,
  );
  assert.equal(
    judged({
      ...right,
      "main.tease:3": [{ field: "indexCheck" }, { field: "typeCheck", type: "string" }],
    }),
    `"plan" [${ALL}]: checks at main.tease:3 wanted indexCheck, typeCheck string; got typeCheck number variable 'x', typeCheck number variable 'x', indexCheck`,
  );
  assert.equal(
    judged({ ...right, "main.tease:3": [{ field: "typeCheck", type: "number" }] }),
    `"plan" [${ALL}]: checks at main.tease:3 wanted typeCheck number; got typeCheck number variable 'x', typeCheck number variable 'x', indexCheck`,
  );
  assert.equal(
    judged({ ...right, "main.tease:5": [{ field: "indexCheck" }] }),
    `"plan" [${ALL}]: checks at main.tease:5 wanted indexCheck; got none`,
  );
  assert.equal(
    judged({
      ...right,
      "null:null": [{ field: "storageTypes", type: "number", place: "stored key 'm'" }],
    }),
    `"plan" [${ALL}]: checks at null:null wanted storageTypes number stored key 'm'; got storageTypes number stored key 'n'`,
  );
  // (a check with a type fits no entry without one)
  assert.match(
    judged({ "main.tease:4": [{ field: "partChecks" }] }),
    /: checks at main\.tease:4 wanted partChecks; got /u,
  );
  // (nor a check with a field this judge does not name, one an object inherits included)
  for (const [more, text] of [
    [{ kind: "x" }, "x"],
    [{ ["__proto__"]: {} }, "{}"],
  ]) {
    const unnamed = { ...checked, checks: [check(3, "indexCheck", more)] };
    assert.equal(
      judgeRoute(
        JSON.stringify({
          plan: { plan: true, checks: { "main.tease:3": [{ field: "indexCheck" }] } },
        }),
        output(record("plan", unnamed)),
      ).lines[0],
      `"plan" [${ALL}]: checks at main.tease:3 wanted indexCheck; got indexCheck ${text}`,
    );
  }
  for (const checks of [
    { "main.tease:3": [{ type: "number" }] },
    { "main.tease:3": [{ field: "typeCheck", offset: "1" }] },
    { "main.tease:3": {} },
    { "main.tease:three": [] },
    { ":": [] },
  ])
    assert.throws(() => judged(checks), /not one of/u);
});

test("a case's admissible answers pass on any of them, the line naming which, and fail on an answer outside them", () => {
  const either = {
    anyOf: [
      { errors: ["TSV020"] },
      {
        plan: true,
        warnings: ["TSV046"],
        runs: { text: { anyOf: [["say: c"], ["say: a", "warning TSW019", "fail TSR058"]] } },
      },
    ],
  };
  const lines = (want, answer) =>
    judgeRoute(JSON.stringify({ case: want }), output(record("case", answer))).lines;
  assert.deepEqual(lines(either, { ...plan, runs: [played] }), [
    `"case" [${ALL}]: as expected (answer 2 of 2) ([text] answer 2 of 2)`,
    "4 case-modes as expected, 0 not; 0 expected cases without a record",
  ]);
  assert.equal(
    lines(either, { outcome: "errors", diagnostics: [diagnostic("error", "TSV020")] })[0],
    `"case" [${ALL}]: as expected (answer 1 of 2)`,
  );
  assert.equal(
    lines(either, errors)[0],
    `"case" [${ALL}]: wanted one of 2 answers: (1) wanted errors TSV020, got errors TSV041@main.tease:2:5,TSV041@main.tease:2:5,TSV020@main.tease:2:5; (2) wanted a plan, got errors TSV041@main.tease:2:5,TSV041@main.tease:2:5,TSV020@main.tease:2:5`,
  );
  // (a case's answers are each one answer: none, one beside another field, or one of them a list of answers, is none)
  // (nor one whose checks name a place without its line)
  for (const want of [
    { anyOf: [] },
    { anyOf: [{ plan: true }], plan: true },
    { anyOf: [either] },
    { anyOf: [{ errors: "any" }, { plan: true, checks: { "main.tease": [] } }] },
  ])
    assert.throws(() => lines(want, plan), /not one of/u);
});

test("a run's stated storage passes on its keys and values, their order aside, after a run that failed too, and fails on another value, a key missing or added, or none read", () => {
  const stored = [
    { key: "k", value: "old" },
    { key: "keys", value: { kind: "list", items: ["k"] } },
  ];
  const ran = {
    ...plan,
    runs: [
      { ...played, storage: stored },
      { ...plan.runs[1], storage: null },
    ],
  };
  const ended = ["say: a", "warning TSW019", "fail TSR058"];
  const judged = (text, one = ["say: b"]) =>
    judgeRoute(
      JSON.stringify({ plan: { plan: true, runs: { text, 1: one } } }),
      output(record("plan", ran)),
    ).lines[0];
  // (the runtime's field order inside a value, and the entries' order, aside)
  const reordered = [{ key: "keys", value: { items: ["k"], kind: "list" } }, stored[0]];
  assert.equal(judged({ events: ended, storage: reordered }), `"plan" [${ALL}]: as expected`);
  assert.equal(
    judged({
      anyOf: [
        { events: ended, storage: [] },
        { events: ended, storage: stored },
      ],
    }),
    `"plan" [${ALL}]: as expected ([text] answer 2 of 2)`,
  );
  const keys = '"keys": {"items":["k"],"kind":"list"}';
  const wrong = [
    [[{ key: "k", value: "new" }, stored[1]], `"k": "new", ${keys}`],
    [[stored[0]], '"k": "old"'],
    [[...stored, { key: "x", value: 1 }], `"k": "old", ${keys}, "x": 1`],
  ];
  for (const [storage, shown] of wrong)
    assert.equal(
      judged({ events: ended, storage }),
      `"plan" [${ALL}]: [text] wanted ${ended.join(" | ")} with storage {${shown}}; got ${ended.join(" | ")} with storage {"k": "old", ${keys}}`,
    );
  assert.equal(
    judged(ended, { events: ["say: b"], storage: [] }),
    `"plan" [${ALL}]: [1] wanted say: b with storage {}; got say: b with no storage read`,
  );
  for (const run of [
    { events: ended, storage: [stored[0], stored[0]] },
    { events: ended, storage: [{ ...stored[0], also: 1 }] },
    { events: ended, storage: stored, also: 1 },
  ])
    assert.throws(() => judged(run), /not one of/u);
});

test("a refusal by any sentence passes on any refusal and fails on another outcome", () => {
  const judged = judgeRoute(
    JSON.stringify({ refused: { refused: "any" }, errors: { refused: "any" } }),
    output(record("refused", refused), record("errors", errors)),
  );
  assert.deepEqual(judged.lines.slice(0, 2), [
    `"refused" [${ALL}]: as expected`,
    `"errors" [${ALL}]: wanted refused by any sentence, got errors TSV041@main.tease:2:5,TSV041@main.tease:2:5,TSV020@main.tease:2:5`,
  ]);
});

test("runs played on paths are judged each: one answer holds every path, so a forked run that differs from the live one fails, and `paths` gives each path its own", () => {
  const PATHS = ["restore", "live", "fork"].map((continuation) => ({
    build: "release",
    continuation,
  }));
  const run = (path, events) => ({
    input: 0,
    ...path,
    status: "halted",
    summary: "halted",
    events,
  });
  const ran = (forked) =>
    output(
      record("paths", {
        ...plan,
        runs: PATHS.map((path) =>
          run(path, path.continuation === "fork" ? forked : ["say: a", "exit"]),
        ),
      }),
    );
  const judged = (runs, text = ran(["say: a", "exit"])) =>
    judgeRoute(JSON.stringify({ paths: { plan: true, runs: { 0: runs } } }), text).lines[0];
  assert.equal(judged(["say: a"]), `"paths" [${ALL}]: as expected`);
  assert.equal(
    judged(["say: a"], ran(["say: b", "exit"])),
    `"paths" [${ALL}]: [0 (release fork)] wanted say: a; got say: b`,
  );
  const own = { "release restore": ["say: a"], "release live": ["say: a"] };
  assert.equal(
    judged({ paths: { ...own, "release fork": ["say: b"] } }, ran(["say: b", "exit"])),
    `"paths" [${ALL}]: as expected`,
  );
  assert.equal(
    judged({ paths: { ...own, "step live": ["say: a"] } }),
    `"paths" [${ALL}]: [0 (release fork)] no expected run; [0 (step live)] no runs`,
  );
  assert.throws(() => judged({ paths: { "release rewind": ["say: a"] } }), /not one of/u);
});
