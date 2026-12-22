// A read of outside data (`outsideRead`, #6710) or a value made from it (`madeAtOperand`, #6791) as an operand: at an
// instruction it plans as a host value read by name does (its missing warning is #6309's), a run-checked position
// keeping TSV078; at a store a parse or a load is checked as an operation over host data, a profile read refused
// (112616 on #6710). Each run stops at the use a value of another kind reaches.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";

const STORE = "a store of outside data that the analysis cannot show fits its place";
const OPERAND = "an operand its instruction does not take";

/** A plan with its warnings' codes and its checks (`field type place`), each sorted; a plan (`"plans"`); a refusal. */
type Answer =
  | { readonly warnings: readonly string[]; readonly checks: readonly string[] }
  | { readonly refused: string }
  | "plans";

/** A run of the plan with `hostText`: the runtime failure it stops with, or `null`, and what it says. */
type Run = readonly [hostText: string, failure: string | null, says: readonly string[]];

const CASES: Readonly<Record<string, readonly [source: string, answer: Answer, run?: Run]>> = {
  "a profile field at openUrl": ["openUrl(playerProfile.firstName)", "plans"],
  "a parse at openUrl": [
    "openUrl(fromJson(hostText, default: null))",
    "plans",
    ["x", "TSR050", []],
  ],
  "a load under a computed key at openUrl": ["openUrl(load(hostText, default: null))", "plans"],
  // (the store's check as an operation over a host value gets it; its other TSV043 says the default's `null`)
  "a parse at a store": [
    "let x = fromJson(hostText, default: null) + 2\nsay x",
    { warnings: ["TSV043", "TSV043"], checks: ["typeCheck number 'x'"] },
    ["3", null, ["5"]],
  ],
  "a load under a computed key at a store": [
    "let x = load(hostText, default: null) + 2\nsay x",
    { warnings: ["TSV043", "TSV043"], checks: ["typeCheck number 'x'"] },
    ["k", "TSR027", []],
  ],
  // (a run-checked position: `main` plans it with V30's warning there, which stays)
  "a profile field at a run-checked prefill": [
    'let r = askText("q", prefill: playerProfile.firstName)\nsay r',
    { warnings: ["TSV078"], checks: [] },
  ],
  // (a profile read names no ingress: as an operand at a store it would owe a check nothing makes)
  "a profile field at a store": ["let x = playerProfile.firstName + 2\nsay x", { refused: STORE }],
  // (a copy of a profile list is checked where a store settles its element: the look's script on #6710)
  "a copy of a profile name list": [
    "let a = playerProfile.petNames\nwait 1 s\na[0] = 4\nwait 1 s\nsay toJson(a)",
    { warnings: ["TSV041", "TSV043"], checks: ["partChecks integer an element of 'a'"] },
  ],
  // (a default not written `null` is no member: the default's own kinds stand beside the parse's)
  "a parse beside a read default at openUrl": [
    "let d = hostValue\nopenUrl(fromJson(hostText, default: d))",
    { refused: OPERAND },
  ],
  // (#6791's members, each standing directly where its `let` twin plans)
  "an otherwise of two outside values at openUrl": [
    "openUrl(hostValue otherwise hostText)",
    "plans",
    ["x", "TSR050", []],
  ],
  "a get beside a default at openUrl": ["openUrl(hostValue.get(0, default: null))", "plans"],
  "a call of the script's function at openUrl": [
    "function zqF {\n  return hostValue\n}\nopenUrl(zqF())",
    "plans",
  ],
  "an element of a literal at openUrl": ["openUrl([hostValue][0])", "plans"],
};

const GLOBALS = ["hostValue", "hostText"];
const main = (source: string) => [{ path: "main.tease", source: `${source}\nexit\n` }];
type Plan = Parameters<typeof firstStop>[0];
const PROFILE: NonNullable<FreshRuntimeOptions["playerProfile"]> = {
  firstName: "Ana",
  gender: "female",
  petNames: ["Kit"],
};

function answerOf(
  source: string,
  mode: (typeof HELD_MODES)[number],
): readonly [Answer, Plan | null] {
  const { plan, diagnostics, outside } = mode.run(() => publishedRoute(main(source), GLOBALS));
  if (plan === "outside") return [{ refused: outside! }, null];
  assert.notEqual(plan, null, JSON.stringify(diagnostics));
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
  const { events } = firstStop(plan, {
    playerProfile: PROFILE,
    globals: { hostText, hostValue: null },
  });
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
      const [shown, plan] = answerOf(source, mode);
      const got = answer === "plans" && plan !== null ? "plans" : shown;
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

test("a profile list lifted at openUrl stops the run there (#6710)", () => {
  const { plan } = publishedRoute(main("openUrl(playerProfile.petNames)"), GLOBALS);
  assert.ok(plan !== "outside" && plan !== null);
  assert.deepEqual(runOf(plan, ""), ["", "TSR050", []]);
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
