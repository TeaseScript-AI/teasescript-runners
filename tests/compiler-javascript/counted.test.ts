import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { type Meter, METER_CALLS } from "../../src/compiler/javascript/meter.js";
import { GenerationRefused } from "../../src/compiler/javascript/refusal.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { loadBuild } from "../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../src/runtime/entries/library.js";
import type { ProgramParts } from "../../src/runtime/chain/build.js";

const MODULES = "tests/helpers/generated-waiting/modules";

function compiled(source: string): InstructionPlan {
  const { plan, diagnostics } = compileSource(source);
  assert.deepEqual(
    diagnostics.filter(({ severity }) => severity === "error"),
    [],
  );
  return plan!;
}

/** A line that tells the meter something, alone or where a call goes on or a default is bound: the call and its number. */
const CALL = new RegExp(
  `^ *(?:if \\(.+\\) )?m\\.(${METER_CALLS.join("|")})\\((\\d+)(?:, .+)?\\);$`,
  "u",
);

test("the counted form is the release form with a mark per instruction, a way per condition and a word per store into a variable and per value of an expression", () => {
  let compared = 0;
  for (const name of readdirSync(MODULES).filter((file) => file.endsWith(".tease"))) {
    const { plan } = compileSource(readFileSync(`${MODULES}/${name}`, "utf8"));
    if (plan === null) continue;
    let release: ReturnType<typeof generateJavaScript>;
    try {
      release = generateJavaScript(plan);
    } catch (error) {
      assert.ok(error instanceof GenerationRefused, name);
      continue;
    }
    const counted = generateJavaScript(plan, { form: "counted" });
    assert.deepEqual(counted.table, release.table, name);
    const told: Record<string, number[]> = Object.fromEntries(
      METER_CALLS.map((call) => [call, []]),
    );
    const rest = counted.module.split("\n").filter((line) => {
      const call = CALL.exec(line);
      if (call !== null) told[call[1]!]!.push(Number(call[2]));
      return call === null;
    });
    const head = "\nexport default function program(rt";
    assert.equal(
      rest.join("\n"),
      release.module
        .replace("// TeaseScript program.", "// TeaseScript program, counted form.")
        .replace(`${head}) {`, `${head}, m) {`),
      name,
    );
    const ascending = (call: keyof Meter) => told[call]!.sort((left, right) => left - right);
    assert.deepEqual(ascending("at"), [...plan.instructions.keys()], name);
    assert.deepEqual(
      ascending("way"),
      plan.instructions.flatMap(({ kind }, index) =>
        kind === "jumpIfFalse" || kind === "loopStart" ? [index] : [],
      ),
      name,
    );
    const names = planNames(plan);
    // One for each variable it binds, or for the one an assignment names; a global's store has an entry that tells.
    assert.deepEqual(
      ascending("write"),
      plan.instructions.flatMap((each, index) =>
        each.kind === "assign"
          ? each.target.kind === "identifier" &&
            names.readsAt(index).get(each.target.name)!.kind === "variable"
            ? [index]
            : []
          : names.declaredAt(index).map(() => index),
      ),
      name,
    );
    // (one that can be decided early has a line there too)
    assert.deepEqual([...new Set(ascending("value"))], [...counted.looks!.keys()], name);
    compared += 1;
  }
  assert.ok(compared > 0, "no fixture was compared");
});

test("a counted program tells its meter what runs, which way each condition took and what each variable gets and each expression leaves", async () => {
  const plan = compiled(
    [
      "function two {",
      "  wait 1 s",
      "  return 2",
      "}",
      "function add(value, more = two()) {",
      "  return value + more",
      "}",
      "let total = 0",
      "repeat 2 {",
      "  total = add(total)",
      "}",
      "if total > 9 {",
      '  say "never", instant',
      "}",
      "while total < 5 {",
      "  total = add(total, 1)",
      "}",
      "for name, value in dict{ a: true, b: false } {",
      "  total = 9",
      "}",
      "exit",
    ].join("\n"),
  );
  const { module, table, looks } = generateJavaScript(plan, { form: "counted" });
  // EVIDENCE: `COUNTED_PROGRAM_HEAD` writes `program(rt, m)` as the module's default export.
  const loaded = (await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  )) as { default(rt: GeneratedLibrary, m: Meter): ProgramParts };
  const ran: string[] = [];
  const ways: string[] = [];
  const writes: string[] = [];
  const values: string[] = [];
  const line = (index: number) => plan.instructions[index]!.span.sl + 1;
  const meter: Meter = {
    at: (index) => void ran.push(`${line(index)} ${plan.instructions[index]!.kind}`),
    way: (index, holds) => void ways.push(`${line(index)} ${holds}`),
    write: (index, old, value, nth) =>
      void writes.push(`${line(index)}${nth === undefined ? "" : ` ${nth}`}: ${old} to ${value}`),
    value: (look, value) => {
      const { instruction, kind } = looks![look]!;
      if (kind === "binary") values.push(`${line(instruction)}: ${value}`);
    },
  };
  const build = loadBuild<GeneratedLibrary>(table, (rt) => loaded.default(rt, meter));
  const session = createFreshGeneratedSession(build, { seed: 1 });
  session.run();
  for (const nowMs of [1000, 2000]) {
    session.observeTime(nowMs);
    session.run();
  }
  const loop = ["18 true", "18 true", "18 false"];
  assert.deepEqual(ways, [
    "9 true",
    "9 true",
    "9 false",
    "12 false",
    "15 true",
    "15 false",
    ...loop,
  ]);
  assert.ok(ran.includes("16 assign") && ran.includes("21 exit") && !ran.includes("13 say"));
  // Three calls, once for each of the two parameters: going on inside a default does not come to it again.
  assert.equal(ran.filter((each) => each === "5 prepareParameterDefault").length, 6);
  const [supplied, bound] = ["5: undefined to", "10:"];
  assert.deepEqual(writes, [
    "8: undefined to 0",
    `${supplied} 0`,
    `${supplied} 2`,
    `${bound} 0 to 2`,
    `${supplied} 2`,
    `${supplied} 2`,
    `${bound} 2 to 4`,
    `${supplied} 4`,
    `${supplied} 1`,
    "16: 4 to 5",
    "18: undefined to a",
    "18 1: undefined to true",
    "19: 5 to 9",
    "18: undefined to b",
    "18 1: undefined to false",
    "19: 9 to 9",
  ]);
  // The sums and the comparisons, in the order they ran.
  assert.deepEqual(values, ["6: 2", "6: 4", "12: false", "15: true", "6: 5", "15: false"]);
});
