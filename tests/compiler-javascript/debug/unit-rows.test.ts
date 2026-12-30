import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { instructionDraws } from "../../../src/plan/instruction-draws.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import { playTrace } from "../../helpers/expected-play/trace.js";
import { TIMED } from "./statement-stops.cases.js";
import { steppedBuild } from "./stepped.js";
import { skipping } from "../../helpers/core-refusals.js";
import { debugRowsOf } from "../../helpers/plan-facts.js";

const test = skipping(baseTest, import.meta.url);

// The debug form's unit rows (`debug.units`, #3027): a row before each instruction that can draw and that no mark
// stands before, at the mark's position `4i + 1`. Each case states its rows; in its play each draw follows the
// position of the instruction that takes it; and it plays as the release form with the
// rows asked and passed by, and with a stand at every row that enters its region again at once at the row's place.

const ID = "function id(v: integer): integer { return v }";

/**
 * Each case's source and its rows, ascending by instruction, as `kind@line`; a default's bind as
 * `bindDefaultParameter(<parameter>)@line`.
 */
const CASES: Readonly<Record<string, readonly [string, readonly string[]]>> = {
  "a default after a call in its own expression, skipped by a given argument": [
    `${ID}\nfunction f(a: integer, b: integer = id(a) + randomInteger(2..=5)) {\n  return a + b\n}\nsay f(1), instant\nsay f(1, 2), instant\nexit`,
    ["bindDefaultParameter(b)@2"],
  ],
  "an if's test after a call": [
    `${ID}\nif id(1) < randomInteger(2..=5) {\n  say "less", instant\n}\nexit`,
    ["jumpIfFalse@2"],
  ],
  "a later link's test of an if chain": [
    `${ID}\nif id(1) > 5 {\n  say "a", instant\n} else if id(2) < randomInteger(2..=5) {\n  say "b", instant\n}\nexit`,
    ["jumpIfFalse@4"],
  ],
  "a repeat's count after a call, whose loopStart has a round's mark alone": [
    `${ID}\nlet n = 0\nrepeat id(1) + randomInteger(1..=3) {\n  n = n + 1\n}\nsay "\${n}", instant\nexit`,
    ["loopStart@3"],
  ],
  "a while's loopStart after a call in its head, and none where its test starts the statement": [
    `${ID}\nlet n = 0\nwhile id(n) < randomInteger(2..=5) {\n  n = n + 1\n}\nwhile n < randomInteger(6..=9) {\n  n = n + 1\n}\nsay "\${n}", instant\nexit`,
    ["loopStart@3"],
  ],
  "a body two loops deep": [
    `${ID}\nlet total = 0\nrepeat 2 {\n  let k = 0\n  while k < 2 {\n    k = k + id(1) + randomInteger(0..=1)\n    total = total + 1\n  }\n}\nsay "\${total}", instant\nexit`,
    ["assign@6"],
  ],
  "a timer's block": [
    `${ID}\ntimer async 1 ms {\n  let z = [id(1), randomInteger(2..=5)]\n  say "\${z[1]}", instant\n}\nwait 1 s\nexit`,
    ["declareBinding@3"],
  ],
  "a ranged wait after a call, and a say's pacing after a call in its text": [
    `function note: integer {\n  say "from note", instant\n  return 7\n}\nfunction bounds {\n  return 2..=5\n}\nwait (bounds()) ms\nsay "\${note()}", (randomInteger(2..=5)) ms\nexit`,
    ["wait@8", "say@9"],
  ],
  // The store of a new timer into a field of that name ends no round, and its block is due before it (#8388).
  "a timer's round its remaining's write can draw, after the reference's preparation, and none at a new timer's store":
    [
      `let o = { remaining: timer async 1 s }\no.remaining = timer async 0 s { say "block", instant }\nlet t = timer(duration: (2..=5) ms, repeat: true, async: true)\nt.remaining = 0 ms\nwait 1 s\nexit`,
      ["assign@4"],
    ],
  "a timer's pause in a later instruction, which can end a round that is due": [
    `${ID}\nlet t = timer async 11 s { say "finished", instant }\nlet n = [id(1), [t.pause()].length]\nsay "\${n[1]}", instant\nexit`,
    ["declareBinding@3"],
  ],
};

/**
 * The draws of a play of `plan`'s debug form, each after the mark or unit row its region asked at last: what a draw's
 * pause can stand at. Each draw but a repeating timer's later round must follow a position, other than a round's mark,
 * of an instruction whose own sites hold the draw's (`instructionDraws`). Returns how many draws it checked.
 */
async function drawsFollowTheirPositions(plan: InstructionPlan): Promise<number> {
  const stepped = await steppedBuild(plan, "never", true);
  const { marks, units } = debugRowsOf(generateJavaScript(plan, { form: "debug" }).table);
  const owners = new Map<string, number[]>();
  plan.instructions.forEach((instruction, index) => {
    const file = plan.files.findIndex(
      (each) => index >= each.startInstruction && index < each.endInstruction,
    );
    for (const { kind, span } of instructionDraws(instruction)) {
      const key = `${plan.files[file]!.path}:${span.sl + 1}:${span.sc + 1} ${kind}`;
      owners.set(key, [...(owners.get(key) ?? []), index]);
    }
  });
  const session = createFreshGeneratedSession(stepped.build, { seed: 7 }, undefined, {
    randomControl: {
      decide: (draw) => {
        stepped.calls.push(["draw", `${draw.site} ${draw.kind}`]);
        return { kind: "natural" };
      },
    },
  });
  session.run();
  for (const nowMs of [1000, 2000]) {
    session.observeTime(nowMs);
    session.run();
  }
  let last: { readonly instruction: number; readonly round: boolean } | null = null;
  let checked = 0;
  for (const call of stepped.calls) {
    if (!Array.isArray(call)) continue;
    const [what, at]: unknown[] = call;
    if (what === "ask" && typeof at === "number")
      last = { instruction: marks[at]!.instruction, round: marks[at]!.phase === "round" };
    else if (what === "unit" && typeof at === "number")
      last = { instruction: units[at]!.instruction, round: false };
    else if (what === "draw" && typeof at === "string" && !at.endsWith(" timerRepeat")) {
      checked += 1;
      assert.ok(
        last !== null && !last.round && (owners.get(at) ?? []).includes(last.instruction),
        `the draw ${at} follows ${JSON.stringify(last)}`,
      );
    }
  }
  return checked;
}

/** The case whose play runs in every form and stand (`CASES`' first). */
const FIRST = Object.keys(CASES)[0];

/** The compiled plan of `source`, which must compile without an error. */
function compiled(source: string): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source }]);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    source,
  );
  return result.plan!;
}

/** The name of instruction `index` (`CASES`), read from the plan and from the source at its span. */
function nameOf(plan: InstructionPlan, source: string, index: number): string {
  const { kind, span } = plan.instructions[index]!;
  const parameter =
    kind === "bindDefaultParameter" ? `(${/^\w+/u.exec(source.slice(span.so))?.[0] ?? "?"})` : "";
  return `${kind}${parameter}@${span.sl + 1}`;
}

for (const [name, [source, rows]] of Object.entries(CASES))
  test(`${name}: its unit rows, and a play as the release form's, standing at each row or not`, async () => {
    const plan = compiled(source);
    const { table } = generateJavaScript(plan, { form: "debug" });
    const { units } = debugRowsOf(table);
    const names = plan.instructions.map((_, index) => nameOf(plan, source, index));
    assert.deepEqual(
      units.map(({ instruction }) => names[instruction]),
      rows,
    );
    for (const { instruction, place } of units) {
      // A row's name names one instruction, so another instruction of that name with the row would fail above.
      assert.equal(names.filter((other) => other === names[instruction]).length, 1);
      assert.equal(place, -1 - (4 * instruction + 1));
    }
    const play = async (form: Parameters<typeof steppedBuild>[1], stand: "never" | "every") => {
      const stepped = await steppedBuild(plan, form, false, stand);
      const trace = playTrace({
        build: stepped.build,
        fresh: { seed: 7, globals: {} },
        operations: TIMED,
      });
      return { trace, unitStops: stepped.unitStops };
    };
    // A row's own sites draw in its play, so the check is not empty; a row by its work's effects alone may draw none.
    const checked = await drawsFollowTheirPositions(plan);
    if (
      units.some(({ instruction }) => instructionDraws(plan.instructions[instruction]!).length > 0)
    )
      assert.ok(checked > 0);
    const release = await play(null, "never");
    // Every form and stand on the first case; on the others, standing at every mark and row, the play that shows each
    // row's case where its frame enters it.
    const plays = [
      ["absent", "never"],
      ["never", "never"],
      ["never", "every"],
      ["every", "every"],
    ] as const;
    for (const [form, stand] of name === FIRST ? plays : plays.slice(-1)) {
      const debug = await play(form, stand);
      assert.deepEqual(debug.trace, release.trace, `${form}, ${stand}`);
      // Standing at every row, the play stands at each one at least once and enters its region again there.
      if (stand === "every")
        assert.deepEqual(
          [...new Set(debug.unitStops)].sort((left, right) => left - right),
          units.map((_, at) => at),
          `${form}, ${stand}`,
        );
      else assert.deepEqual(debug.unitStops, []);
    }
  });
