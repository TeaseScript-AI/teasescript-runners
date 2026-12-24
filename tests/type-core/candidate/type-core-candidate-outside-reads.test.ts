// A read of outside data (#6710) or a value made from it (#6791) as an operand: at an instruction it plans as a host
// value read by name does, whatever its form, with V30 §13's warning at it (#5754); at a store a parse or a load beside
// `default: null` is checked as an operation over host data (112616 on #6710). Each run stops at the use a value of
// another kind reaches.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";

/**
 * A plan with its warnings' codes and its checks (`field type place`), each sorted; a plan with exactly the diagnostics
 * `warns`, each its code and the text it stands at; a refusal.
 */
type Answer =
  | { readonly warnings: readonly string[]; readonly checks: readonly string[] }
  | { readonly refused: string }
  | { readonly warns: readonly string[] };

/** A run of the plan with `hostText`: the runtime failure it stops with, or `null`, and what it says. */
type Run = readonly [hostText: string, failure: string | null, says: readonly string[]];

const CASES: Readonly<Record<string, readonly [source: string, answer: Answer, run?: Run]>> = {
  "a parse at openUrl": [
    "openUrl(fromJson(hostText, default: null))",
    { warns: ["TSV078 fromJson(hostText, default: null)"] },
    ["x", "TSR050", []],
  ],
  "a load under a computed key at openUrl": [
    "openUrl(load(hostText, default: null))",
    { warns: ["TSV078 load(hostText, default: null)", "TSV078 hostText"] },
  ],
  // (the store's check as an operation over a host value gets it; its other TSV043 says the default's `null`)
  "a parse at a store": [
    "let x = fromJson(hostText, default: null) + 2\nsay x",
    { warnings: ["TSV043", "TSV043"], checks: ["typeCheck number 'x'"] },
    ["3", null, ["5"]],
  ],
  "a load under a computed key at a store": [
    "let x = load(hostText, default: null) + 2\nsay x",
    { warnings: ["TSV043", "TSV043", "TSV078"], checks: ["typeCheck number 'x'"] },
    ["k", "TSR027", []],
  ],
  "a parse beside a read default at openUrl": [
    "let d = hostValue\nopenUrl(fromJson(hostText, default: d))",
    { warns: ["TSV078 fromJson(hostText, default: d)"] },
  ],
  "a load beside a text default at openUrl": [
    'openUrl(load(hostText, default: "https://a.example"))',
    { warns: ['TSV078 load(hostText, default: "https://a.example")', "TSV078 hostText"] },
    ["k", null, []],
  ],
  // (#6791's members, each standing directly where its `let` twin plans)
  "an otherwise of two outside values at openUrl": [
    "openUrl(hostValue otherwise hostText)",
    { warns: ["TSV078 hostValue otherwise hostText"] },
    ["x", "TSR050", []],
  ],
  // (the member read's own warnings stand: at the read, and two at its index)
  "a get beside a default at openUrl": [
    "openUrl(hostValue.get(0, default: null))",
    { warns: ["TSV043 hostValue.get(0, default: null)", "TSV043 0", "TSV043 0"] },
  ],
  "a call of the script's function at openUrl": [
    "function zqF {\n  return hostValue\n}\nopenUrl(zqF())",
    { warns: ["TSV078 zqF()"] },
  ],
  "an element of a literal at openUrl": [
    "openUrl([hostValue][0])",
    { warns: ["TSV078 [hostValue][0]"] },
  ],
};

const GLOBALS = ["hostValue", "hostText"];
const main = (source: string) => [{ path: "main.tease", source: `${source}\nexit\n` }];
type Plan = Parameters<typeof firstStop>[0];

function answerOf(
  source: string,
  answer: Answer,
  mode: (typeof HELD_MODES)[number],
): readonly [Answer, Plan | null] {
  const { plan, diagnostics, outside } = mode.run(() => publishedRoute(main(source), GLOBALS));
  if (plan === "outside") return [{ refused: outside! }, null];
  assert.notEqual(plan, null, JSON.stringify(diagnostics));
  if (typeof answer === "object" && "warns" in answer)
    return [
      {
        warns: diagnostics.map(
          (d) => `${d.code} ${source.slice(d.span.start.offset, d.span.end.offset)}`,
        ),
      },
      plan!,
    ];
  return [
    {
      warnings: diagnostics.map((d) => d.code).sort(),
      checks: planCheckList(plan!)
        .map((check) => `${check.field} ${check.type} ${check.place}`)
        .sort(),
    },
    plan!,
  ];
}

/** The run of `plan` as `Run` states it. */
function runOf(plan: Plan, hostText: string): Run {
  const { events } = firstStop(plan, { globals: { hostText, hostValue: null } });
  const failed = events.find((event) => event.kind === "runtimeFailure");
  return [
    hostText,
    failed?.kind === "runtimeFailure" ? failed.code : null,
    events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
  ];
}

// (a run: a lifted read of another kind stops at its use's own check, an operand's, an operator's or the store's)
test("a read of outside data itself at an operand gets the route's answer in four modes, and its run (#6710)", () => {
  const failing: string[] = [];
  for (const [name, [source, answer, run]] of Object.entries(CASES))
    for (const mode of HELD_MODES) {
      const [got, plan] = answerOf(source, answer, mode);
      if (JSON.stringify(got) !== JSON.stringify(answer))
        failing.push(`${name} [${mode.name}]: ${JSON.stringify(got)}`);
      else if (run !== undefined && mode === HELD_MODES[0] && plan !== null) {
        const played = runOf(plan, run[0]);
        if (JSON.stringify(played) !== JSON.stringify(run))
          failing.push(`${name} run: ${JSON.stringify(played)}`);
      }
    }
  assert.deepEqual(failing, []);
});

test("a host function's result at openUrl plans in four modes (#6791)", () => {
  for (const mode of HELD_MODES) {
    const { plan, diagnostics } = mode.run(() =>
      compileProjectWithBackend(
        main("openUrl(hostFn(hostValue))"),
        { globals: GLOBALS, builtins: ["hostFn"] },
        CORE_BACKEND,
      ),
    );
    assert.notEqual(plan, null, `${mode.name}: ${JSON.stringify(diagnostics)}`);
  }
});
