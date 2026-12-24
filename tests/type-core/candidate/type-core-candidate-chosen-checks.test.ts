import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import {
  type ChosenCheck,
  NO_CORE_CHECKS,
  type TypeAnalysisBackend,
} from "../../../src/type-inference/backend.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { loadPlay, playTrace } from "../../helpers/expected-play/trace.js";
import {
  closing,
  type Expected,
  fault,
  says,
  stack,
  waited,
  wrongLines,
} from "../../compiler-javascript/played.js";
import { wrongRow } from "../../compiler-javascript/waiting/played-rows.js";

// A store `old = fresh` into a parameter without a written type whose check `old`'s value chooses (#2768, accepted
// record r4-540): each family is tested in turn and the last false test is a stop, so a value of `old` of none of them
// stops before the store even where `fresh` fits the last family.

/** The guard on `old = score` of a script the core plans, as the core publishes one for two families. */
const GUARDED: TypeAnalysisBackend = {
  name: "core",
  analyze(request) {
    const outcome = CORE_BACKEND.analyze(request);
    const store = request.files[0]!.program.statements[1]!;
    assert.equal(store.kind, "assignmentStatement");
    const chosen: ChosenCheck = { kinds: ["integer", "string"], place: "'old'" };
    const core = outcome.checked.coreChecks ?? NO_CORE_CHECKS;
    return {
      ...outcome,
      checked: {
        ...outcome.checked,
        coreChecks: { ...core, chosenChecks: new Map([[store, chosen]]) },
      },
    };
  },
};

const GUARDED_SOURCE = "let old = before\nold = score\nsay old, instant\nexit";

test("a chosen check stops where the old value is of none of its families, even where the new one fits the last", async () => {
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source: GUARDED_SOURCE }],
    { globals: ["before", "score"] },
    GUARDED,
  );
  assert.ok(plan !== null);
  assert.deepEqual(validateInstructionPlan(JSON.parse(JSON.stringify(plan))).errors, []);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const trace = playTrace({
    build,
    fresh: { seed: 7, globals: { before: null, score: "Star" } },
    operations: [{ kind: "run" }],
  });
  // (the stop at the last false test, before the store and the say)
  const lines = [fault("TSR058", "store", "«old» = score")];
  assert.equal(wrongLines(trace, { "main.tease": GUARDED_SOURCE }, lines), null);
});

const HELPER =
  "function announce(old, fresh) {\n  wait 1 ms\n  old = fresh\n  say old, instant\n}\n";
const SCORE = "announce(0, score)";
const BADGE = 'announce("New", badge)';

/** The wait of the helper called by `call`, at `ms`: its request, the stack there, the rest. */
const waitIn = (call: string, ms: number): Expected[] => [
  waited(ms)[0],
  stack(["announce", call]),
  ...waited(ms).slice(1),
];
const END: readonly Expected[] = [closing(), "stack"];
/** The stop at the helper's store. */
const STOP: Expected = fault("TSR058", "store", "old = «fresh»");

/**
 * Each script with the helper, with its plays: the host values and what V30 gives them (V30 §11: each call types the
 * parameter from its argument, and one that can have decimals makes it a number in every call; a value of another type
 * stops at the store, before the say).
 */
const HELPERS: readonly (readonly [
  name: string,
  source: string,
  plays: readonly (readonly [hosts: Record<string, SerializableRuntimeValue>, lines: Expected[]])[],
])[] = [
  [
    "a score and a badge, beside a counter",
    `${HELPER}let rounds = 0\nrounds += 1\n${SCORE}\n${BADGE}\nexit`,
    [
      [
        { score: 7, badge: "Star" },
        [...waitIn(SCORE, 1), ...says("7"), ...waitIn(BADGE, 2), ...says("Star"), ...END],
      ],
      [{ score: "bad", badge: "Star" }, [...waitIn(SCORE, 1), STOP]],
      [{ score: 2.5, badge: "Star" }, [...waitIn(SCORE, 1), STOP]],
      [{ score: 7, badge: 2 }, [...waitIn(SCORE, 1), ...says("7"), ...waitIn(BADGE, 2), STOP]],
    ],
  ],
  [
    "a score that a call with 2.5 makes a number, the badge first",
    `${HELPER}${BADGE}\n${SCORE}\nannounce(2.5, score)\nexit`,
    [
      [
        { score: 2.5, badge: "Star" },
        [
          ...waitIn(BADGE, 1),
          ...says("Star"),
          ...waitIn(SCORE, 2),
          ...says("2.5"),
          ...waitIn("announce(2.5, score)", 3),
          ...says("2.5"),
          ...END,
        ],
      ],
      [
        { score: "bad", badge: "Star" },
        [...waitIn(BADGE, 1), ...says("Star"), ...waitIn(SCORE, 2), STOP],
      ],
    ],
  ],
];

test("a helper's store whose check its parameter's value chooses plans with one warning at the store and gives what V30 gives, plain, restored at its wait and forked, in both forms", async () => {
  const wrong: string[] = [];
  for (const [name, source, plays] of HELPERS) {
    const { plan, diagnostics } = compileProject([{ path: "main.tease", source }], {
      globals: ["score", "badge"],
    });
    const at = source.split("\n").indexOf("  old = fresh") + 1;
    assert.deepEqual(
      diagnostics.map((d) => `${d.code} ${d.span.start.line + 1}:${d.span.start.column + 1}`),
      [`TSV041 ${at}:9`],
      name,
    );
    const calls = source
      .split("\n")
      .flatMap((line, i) => (line.startsWith("announce(") ? [i + 1] : []));
    assert.match(
      diagnostics[0]!.message,
      new RegExp(
        ` from the calls on lines ${calls.slice(0, -1).join(", ")} and ${calls.at(-1)!}, `,
      ),
      name,
    );
    assert.ok(plan !== null, name);
    for (const [hosts, lines] of plays) {
      const message = await wrongRow({
        files: source,
        plan,
        fresh: { seed: 7, globals: hosts },
        lines,
        ways: ["-", "R", "A"],
        forms: ["release", "debug"],
      });
      if (message !== null) wrong.push(`${name} ${JSON.stringify(hosts)}: ${message}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("the store's warning names each call a value passes through, an omitted argument's and the default's too", () => {
  const source = `${HELPER}function route(v, t = "New") {\n  announce(t, v)\n}\nroute(score, 4)\nroute(badge)\nexit`;
  const { diagnostics } = compileProject([{ path: "main.tease", source }], {
    globals: ["score", "badge"],
  });
  assert.deepEqual(
    diagnostics.map((d) => d.code),
    ["TSV041"],
  );
  assert.match(
    diagnostics[0]!.message,
    / from the calls on lines 7, 9 and 10 and from a default, /,
  );
});

test("arguments in parentheses keep the store's chosen check, the old value's and the new one's alike", () => {
  const source = `${HELPER}announce((0), score)\nannounce("New", (badge))\nexit`;
  const { plan, diagnostics } = compileProject([{ path: "main.tease", source }], {
    globals: ["score", "badge"],
  });
  assert.deepEqual(
    diagnostics.map((d) => `${d.code} ${d.span.start.line + 1}:${d.span.start.column + 1}`),
    ["TSV041 3:9"],
  );
  assert.ok(plan !== null);
});

/**
 * Stores whose check one call's own values settle (V30 §11, V30 §13): the new value a later store into its parameter
 * brings past a test that store ends, and the old value an omitted argument's default gives, each with its plays.
 */
const SETTLED: readonly (readonly [
  name: string,
  source: string,
  diagnostics: readonly string[],
  plays: readonly (readonly [hosts: Record<string, SerializableRuntimeValue>, lines: Expected[]])[],
])[] = [
  [
    "a test the later store ends",
    "function announce(old, fresh, later) {\n  if fresh is integer {\n    fresh = later\n    wait 1 ms\n    old = fresh\n    say old, instant\n  }\n}\nannounce(0, score, next)\nexit",
    ["TSV041 5:11"],
    [
      [{ score: 2, next: 3 }, [...waitIn("announce(0, score, next)", 1), ...says("3"), ...END]],
      [{ score: 2, next: "bad" }, [...waitIn("announce(0, score, next)", 1), STOP]],
    ],
  ],
  [
    "an omitted argument's default beside text",
    'function announce(fresh, old = 0) {\n  wait 1 ms\n  old = fresh\n  say old, instant\n}\nannounce(score)\nannounce(badge, "New")\nexit',
    ["TSV041 3:9"],
    [
      [
        { score: 7, badge: "Star" },
        [
          ...waitIn("announce(score)", 1),
          ...says("7"),
          ...waitIn('announce(badge, "New")', 2),
          ...says("Star"),
          ...END,
        ],
      ],
      [
        { score: 7, badge: 2 },
        [
          ...waitIn("announce(score)", 1),
          ...says("7"),
          ...waitIn('announce(badge, "New")', 2),
          STOP,
        ],
      ],
    ],
  ],
];

test("a store whose check the calls that run settle plans with one warning at the store and gives what V30 gives", async () => {
  const wrong: string[] = [];
  for (const [name, source, expected, plays] of SETTLED) {
    const { plan, diagnostics } = compileProject([{ path: "main.tease", source }], {
      globals: ["score", "badge", "next"],
    });
    assert.deepEqual(
      diagnostics.map((d) => `${d.code} ${d.span.start.line + 1}:${d.span.start.column + 1}`),
      expected,
      name,
    );
    assert.ok(plan !== null, name);
    for (const [hosts, lines] of plays) {
      const message = await wrongRow({
        files: source,
        plan,
        fresh: { seed: 7, globals: hosts },
        lines,
        ways: ["-"],
      });
      if (message !== null) wrong.push(`${name} ${JSON.stringify(hosts)}: ${message}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// The ingress proof's guard that each leaf is a host read the walk entered (r4-540): the calls' own host reads for
// `temp` stay in `old`'s contract beside the one `temp = score` brings, and a call that never runs makes `count` a
// number in every call (V30 §12), so V30 calls this script wrong at the `repeat` (final review 131279 on #7400).
test("a store whose old value a host read outside its walk may bring, beside a call that never runs, has no plan", () => {
  const source =
    'function record(count, temp, old = 1) {\n  wait 1 ms\n  temp = score\n  old = temp\n  say old, instant\n  repeat count { say "go", instant }\n}\nrecord(1, initial)\nrecord(1, old: "p", temp: initial)\nif false { record(0.5, initial) }\nexit';
  const { plan } = compileProject([{ path: "main.tease", source }], {
    globals: ["initial", "score"],
  });
  assert.equal(plan, null);
});

/**
 * The score's call with what one fact elsewhere makes a `number` (V30 §11, §12): a call that never runs, a store
 * after the test, an identity call widened by its other call, an operand widened later. Where such a script plans,
 * the score 2.5 is stored; a refusal is no answer of this table.
 */
const WIDENED: readonly (readonly [fact: string, before: string, call: string, after: string])[] = [
  ["a call that never runs", "", "announce(4, score)", "if false { announce(2.5, score) }"],
  [
    "a store after the test",
    "let n: number = 4\nif n is integer {\nn = 5",
    "announce(n, score)",
    "}",
  ],
  [
    "an identity call widened elsewhere",
    "function same(x) { return x }",
    "announce(same(3), score)",
    "same(2.5)",
  ],
  ["an operand widened later", "let n = 4", "announce(n + 1, score)", "n = 2.5"],
];

test("a score call that a fact elsewhere makes a number stores 2.5 wherever the store plans", async () => {
  const wrong: string[] = [];
  for (const [fact, before, call, after] of WIDENED) {
    const source = `${HELPER}${before}\n${call}\n${after}\n${BADGE}\nexit`;
    const { plan } = compileProject([{ path: "main.tease", source }], {
      globals: ["score", "badge"],
    });
    if (plan === null) continue;
    const message = await wrongRow({
      files: source,
      plan,
      fresh: { seed: 7, globals: { score: 2.5, badge: "Star" } },
      lines: [...waitIn(call, 1), ...says("2.5"), ...waitIn(BADGE, 2), ...says("Star"), ...END],
      ways: ["-"],
    });
    if (message !== null) wrong.push(`${fact}: ${message}`);
  }
  assert.deepEqual(wrong, []);
});

test("a second helper's store keeps its own check wherever the script plans", async () => {
  const keep =
    'function keep(old, fresh) {\n  old = fresh\n  say old, instant\n}\nkeep(1, score)\nkeep("x", badge)\n';
  const source = `${HELPER}${keep}${SCORE}\n${BADGE}\nexit`;
  const { plan } = compileProject([{ path: "main.tease", source }], {
    globals: ["score", "badge"],
  });
  if (plan === null) return;
  const message = await wrongRow({
    files: source,
    plan,
    fresh: { seed: 7, globals: { score: 7, badge: 2 } },
    lines: [...says("7"), STOP],
    ways: ["-"],
  });
  assert.equal(message, null);
});
test("a helper's chosen check leaves every check and error of the rest of the script in place", async () => {
  const KEEP = "function keep(x) {\n  mood = x\n}\n";
  const PUT = "function put(x, y) {\n  let v = x\n  v = y\n  say v, instant\n}\n";
  const RELAY = `${PUT}function relay(a, b, n) {\n  if n > 0 { relay(a, b, n - 1) } else { put(a, b) }\n}\n`;
  // (each script's own diagnostics: V30 §§11-12)
  const scripts: readonly (readonly [string, string, readonly string[]])[] = [
    ["a shared store", `global mood = null\n${KEEP}keep(-1)\nkeep(score)\n`, ["TSV041 3:10"]],
    [
      "two calls",
      `global seen = 0\n${PUT.replace("{\n", "{\n  seen = 1\n")}put(1, "q")\nput("p", 2)\n`,
      ["TSV041 8:1", "TSV041 9:1"],
    ],
    ["a relay", `${RELAY}relay("p", "q", 1)\nrelay(1, "q", 1)\n`, ["TSV041 3:7"]],
  ];
  const compiled = (source: string): readonly [ReturnType<typeof compileProject>, string[]] => {
    const result = compileProject([{ path: "main.tease", source }], {
      globals: ["score", "badge"],
    });
    return [
      result,
      result.diagnostics.map(
        (d) => `${d.code} ${d.span.start.line + 1}:${d.span.start.column + 1}`,
      ),
    ];
  };
  const helper = `${HELPER}${SCORE}\n${BADGE}\n`;
  const lines = helper.split("\n").length - 1;
  const own = compiled(`${helper}exit`)[1];
  for (const [name, source, expected] of scripts) {
    assert.deepEqual(compiled(`${source}exit`)[1], expected, name);
    const moved = expected.map((at) => at.replace(/\d+(?=:)/, (line) => `${Number(line) + lines}`));
    assert.deepEqual(compiled(`${helper}${source}exit`)[1], [...own, ...moved], name);
  }
  const files = `global mood = null\n${KEEP}keep(-1)\nkeep(score)\n${helper}exit`;
  const { plan } = compiled(files)[0];
  assert.ok(plan !== null);
  const stopped = await wrongRow({
    files,
    plan,
    fresh: { seed: 7, globals: { score: "red", badge: "Star" } },
    stores: { globals: { score: "red", badge: "Star", mood: -1 } },
    lines: [fault("TSR058", "store", "mood = «x»"), stack(["keep", "keep(score)"])],
    ways: ["-"],
  });
  assert.equal(stopped, null);
});
