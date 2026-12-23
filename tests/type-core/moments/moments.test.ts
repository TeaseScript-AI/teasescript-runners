import assert from "node:assert/strict";
import test from "node:test";

import { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import { type HoldsNow, momentsOf } from "../../../src/type-inference/core/moments/moments.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { ADMISSION_FAMILIES } from "../../helpers/type-core/families/admission.js";
import type { WorkFamily } from "../../helpers/type-core/families/builders.js";
import { filesOf } from "../../helpers/type-core/type-core-flow-oracle.js";
import { FLOW_PROGRAMS, HOST_GLOBALS } from "../../helpers/type-core/type-core-flow-programs.js";
import {
  MOMENT_ROWS,
  type MomentRow,
  ROW_HOST_VALUES,
} from "../../helpers/type-core/moment-rows.js";
import { givenTo, watchMoments } from "../../helpers/type-core/moment-watch.js";
import { type Sized, steepCounters } from "../../helpers/type-core/type-core-work.js";

const written = (now: HoldsNow | undefined): string =>
  now === undefined
    ? "no such value"
    : now.answer !== "known"
      ? now.answer
      : [
          ...now.kinds,
          ...(["outside", "unsettled", "unasked", "unmet"] as const).filter((mark) => now[mark]),
        ].join("|");

/** The script with a statement that has nothing to do with it before each of its own. */
const besideOthers = (script: string): string =>
  `let beside = 1\n${script.replaceAll(/^(?=[a-z])/gm, "beside += 1\n")}`;

/** What of a row the table answers otherwise, and what its run shows the table to have wrong. */
function amiss({ script, files = {}, got, noPlan }: MomentRow): string[] {
  const { moments, program, values, wrong, ended, refused } = watchMoments(
    [
      { path: "main.tease", source: script },
      ...Object.entries(files).map(([path, source]) => ({ path, source })),
    ],
    { hostValues: ROW_HOST_VALUES },
  );
  const found: string[] = [...wrong];
  for (const [name, expected] of Object.entries(got)) {
    const value = program === null ? undefined : givenTo(program, name);
    const answer = written(value === undefined ? undefined : moments?.now(value));
    if (answer !== expected) found.push(`${name}: ${answer}, not ${expected}`);
  }
  // (a run that watches nothing proves nothing)
  if (noPlan === undefined ? values === 0 : ended !== null)
    found.push(`watched ${values} values, ended ${ended}, refused ${refused.join(", ")}`);
  return found;
}

test("the table answers each deciding script as V30 does and as it runs, also beside lines that have nothing to do with it", () => {
  const found = MOMENT_ROWS.flatMap((row) => [
    ...amiss(row).map((lack) => `${row.claim}: ${lack}`),
    ...amiss({ ...row, script: besideOthers(row.script) }).map(
      (lack) => `${row.claim}, beside other lines: ${lack}`,
    ),
  ]);
  assert.deepEqual(found, []);
});

test("no value a program of the flow corpus stores, passes or returns is one the table rules out", () => {
  const wrong: string[] = [];
  const watched = new Set<string>();
  for (const program of FLOW_PROGRAMS) {
    if (program.endless === true) continue;
    const seen = watchMoments(filesOf(program), { globals: HOST_GLOBALS });
    wrong.push(...seen.wrong.map((each) => `${program.name}: ${each}`));
    if (seen.values > 0) watched.add(program.name);
  }
  assert.deepEqual(wrong, []);
  assert.ok(watched.size > 0);
});

test("a source of any depth is walked, and a part deeper than the table keeps is not known", () => {
  const deep = 4000;
  const source = `let n: integer? = 1
if ${"(".repeat(deep)}n != null${" and n != 0)".repeat(deep)} { let tested = n }
let u: ${"(".repeat(deep)}integer${" | null)".repeat(deep)} = null
let held = u
let nested = ${"[".repeat(deep)}1${"]".repeat(deep)}
let ring = [1]
repeat 3 { ring = [ring] }
let grown = ring[0]
exit`;
  const program = new CoreProgram(coreRequest([{ path: "main.tease", source }])!);
  program.index();
  const moments = momentsOf(program, new DefinitionIndex(program));
  const at = (name: string, path: readonly string[] = []): string =>
    written(moments.now(givenTo(program, name)!, path));
  assert.deepEqual(
    {
      tested: at("tested"),
      held: at("held"),
      nested: at("nested"),
      deeper: at("nested", new Array<string>(deep - 1).fill("element")),
      grown: at("grown"),
    },
    { tested: "integer", held: "null", nested: "list", deeper: "not known", grown: "not known" },
  );
});

/** Each round of the loop hands a value to one property more, so every reader of the object is asked again. */
const HANDED_ON: WorkFamily = {
  name: "handed-on",
  measures: "a value that goes round a loop, one property further each time",
  program: (k) => {
    const numbers = Array.from({ length: k }, (_, at) => k - at);
    const properties = ["k0: 1", ...numbers.map((at) => `k${at}: null`)].join(", ");
    const stores = numbers.map((at) => `  held.k${at} = held.k${at - 1}`).join("\n");
    const source = `let held = { ${properties} }\nrepeat 9 {\n${stores}\n}\nexit`;
    return [{ path: "main.tease", source }];
  },
};

/** A story told in screens, each of which opens the next by a button: every block is set by the one before it. */
const SCREENS: WorkFamily = {
  name: "screens",
  measures: "blocks that blocks set, one after the other",
  program: (k) => {
    const screens = Array.from(
      { length: k },
      (_, at) =>
        `function step${at} {\n  say "Screen ${at}"\n  showPermanentButton "Next ${at}" { step${at + 1}() }\n}`,
    );
    const source = `${screens.join("\n")}\nfunction step${k} { say "end" }\nstep0()\nwait 10 s\nexit`;
    return [{ path: "main.tease", source }];
  },
};

/** A change that reaches one variable more on each round, and a list that reads them all. */
const LISTED: WorkFamily = {
  name: "listed",
  measures: "a value read from many places that change one after the other",
  program: (k) => {
    const names = Array.from({ length: k }, (_, at) => `x${at}`);
    const source = [
      ...[...names, `x${k}`].map((name) => `let ${name} = 1`),
      ...names.map((name, at) => `${name} = x${at + 1}`),
      `x${k} = 0.5`,
      `let all = [${names.join(", ")}]`,
      "exit",
    ].join("\n");
    return [{ path: "main.tease", source }];
  },
};

test("the walk's own work grows with the script, on every form the checker's work is held to and where a change goes from part to part", () => {
  const measure = ({ request }: Sized) => {
    const program = new CoreProgram(request);
    program.index();
    const definitions = new DefinitionIndex(program);
    const before = program.work.total;
    momentsOf(program, definitions);
    return { total: program.work.total - before, counts: program.work.counts() };
  };
  const families = [...ADMISSION_FAMILIES, HANDED_ON, SCREENS];
  assert.deepEqual(steepCounters(families, false, measure), []);
  // (below `PATIENCE` rounds it still grows with their number, so it is held from the size at which that ends)
  assert.deepEqual(steepCounters([LISTED], false, measure, [256, 512]), []);
});
