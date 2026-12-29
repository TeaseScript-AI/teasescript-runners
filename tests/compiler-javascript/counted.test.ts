import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { Meter } from "../../src/compiler/javascript/meter.js";
import { GenerationRefused } from "../../src/compiler/javascript/refusal.js";
import type { InstructionPlan } from "../../src/plan/model.js";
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

test("the counted form is the release form with one mark per instruction and a way per condition", () => {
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
    const marks: number[] = [];
    const ways: number[] = [];
    const rest = counted.module.split("\n").filter((line) => {
      const mark = /^ *(?:if \(p < 0\) )?m\.at\((\d+)\);$/u.exec(line);
      const way = /^ *m\.way\((\d+), .+\);$/u.exec(line);
      if (mark !== null) marks.push(Number(mark[1]));
      if (way !== null) ways.push(Number(way[1]));
      return mark === null && way === null;
    });
    const head = "\nexport default function program(rt";
    assert.equal(
      rest.join("\n"),
      release.module
        .replace("// TeaseScript program.", "// TeaseScript program, counted form.")
        .replace(`${head}) {`, `${head}, m) {`),
      name,
    );
    const ascending = (list: number[]) => list.sort((left, right) => left - right);
    assert.deepEqual(ascending(marks), [...plan.instructions.keys()], name);
    assert.deepEqual(
      ascending(ways),
      plan.instructions.flatMap(({ kind }, index) =>
        kind === "jumpIfFalse" || kind === "loopStart" ? [index] : [],
      ),
      name,
    );
    compared += 1;
  }
  assert.ok(compared > 0, "no fixture was compared");
});

test("a counted program tells its meter what runs and which way each condition took", async () => {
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
      "exit",
    ].join("\n"),
  );
  const { module, table } = generateJavaScript(plan, { form: "counted" });
  // EVIDENCE: `COUNTED_PROGRAM_HEAD` writes `program(rt, m)` as the module's default export.
  const loaded = (await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  )) as { default(rt: GeneratedLibrary, m: Meter): ProgramParts };
  const ran: string[] = [];
  const ways: string[] = [];
  const line = (index: number) => plan.instructions[index]!.span.sl + 1;
  const meter: Meter = {
    at: (index) => void ran.push(`${line(index)} ${plan.instructions[index]!.kind}`),
    way: (index, holds) => void ways.push(`${line(index)} ${holds}`),
  };
  const build = loadBuild<GeneratedLibrary>(plan, table, (rt) => loaded.default(rt, meter));
  const session = createFreshGeneratedSession(build, { seed: 1 });
  session.run();
  for (const nowMs of [1000, 2000]) {
    session.observeTime(nowMs);
    session.run();
  }
  assert.deepEqual(ways, ["9 true", "9 true", "9 false", "12 false", "15 true", "15 false"]);
  assert.ok(ran.includes("16 assign") && ran.includes("18 exit") && !ran.includes("13 say"));
  // Three calls, once for each of the two parameters: going on inside a default does not come to it again.
  assert.equal(ran.filter((each) => each === "5 prepareParameterDefault").length, 6);
});
