import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { issueOf } from "../../helpers/core-refusals.js";
import {
  type ExpectedData,
  FIXTURES,
  type PlayedRow,
  playFrozenRow,
} from "../../helpers/expected-play/expected-play.js";
import { fixturePlan } from "../../helpers/generated-waiting/waiting-side.js";

// The expected rows of held tests (`tests/helpers/core-refusals.ts`), each played on its own from its source by its own
// operations. The suite reports a held test that fails as skipped, so a row that a runtime change leaves behind shows
// nowhere else: its failure passes for the one the test is held for, or an earlier row ends the test before it.

/** The module that registers the expected plays' tests, by which the held list names them. */
const EXPECTED_PLAY = new URL("../../helpers/expected-play/expected-play.js", import.meta.url).href;
/** The held tests whose plays take more than their rows' sources, by what: their rows are not played here. */
const NOT_PLAYED: Readonly<Record<string, string>> = {
  "a button reached through an untyped value faults: remove() with an argument, read or prepared before a call; a property read; a store, past a property step, past an index step and a join; and remove() removes it":
    "host functions",
  "a for loop goes through its source as it was when it started, each round's value its own":
    "a program written by hand",
  "a property store through a prepared reference that does not fit fails, as today's":
    "a program written by hand",
};
/** What to do about a row named by the first test. */
const REPAIR =
  "Where the change is meant, renew the row by hand: a record run keeps a held test's rows. Where the row's own test " +
  "gives its play host functions, a project's files, a plan or a program, the row cannot be played from its source: " +
  "name the test in NOT_PLAYED instead, and leave the row.";

const isHeld = (title: string): boolean => issueOf(EXPECTED_PLAY, title) !== undefined;

/** The plan of `row`'s source, whatever the compiler warns of; `null` where it refuses it. A label does not parse. */
function planOf(row: PlayedRow): InstructionPlan | null {
  const fixture = /^fixture[: ](\S+)$/u.exec(row.source)?.[1];
  if (fixture !== undefined) return fixturePlan(fixture);
  const globals = Object.keys(Object(Object(row.fresh).globals));
  const { plan, parserDiagnostics } = compileSource(row.source, { globals });
  if (parserDiagnostics.length > 0)
    throw new Error(`its source is no script: ${JSON.stringify(row.source).slice(0, 80)}.`);
  return plan;
}

/** Each row of `data` under one of `titles` that does not play as it states, with how. */
async function strayRows(data: ExpectedData, titles: readonly string[]): Promise<string[]> {
  const strays: string[] = [];
  for (const title of titles)
    for (const [position, row] of data.tests[title]!.entries()) {
      const label = `'${title}', row ${position}`;
      try {
        const plan = planOf(row);
        if (plan !== null) await playFrozenRow(plan, title, position, row, data.recorded.start);
      } catch (error) {
        const how = error instanceof Error ? error.message : String(error);
        strays.push(how.startsWith(label) ? how : `${label}: ${how}`);
      }
    }
  return strays;
}

const expectedData = (file: string): ExpectedData =>
  // EVIDENCE: fixture: the repository's expected file, checked in, in `ExpectedData`'s form where it has `tests`.
  JSON.parse(readFileSync(file, "utf8")) as ExpectedData;

test("each expected row of a held test plays as it states where its source alone gives the play, whatever the test is held for", async () => {
  const strays: string[] = [];
  for (const file of globSync("tests/runtime/*/expected/*.json").sort()) {
    const data = expectedData(file);
    if (data.tests === undefined) continue;
    // The fixtures' rows are shared by several tests, held ones among them.
    const titles = Object.keys(data.tests).filter(
      (title) => file === FIXTURES || (isHeld(title) && !Object.hasOwn(NOT_PLAYED, title)),
    );
    strays.push(...(await strayRows(data, titles)).map((stray) => `${file}: ${stray}`));
  }
  assert.ok(
    strays.length === 0,
    `${strays.length} rows do not play as they state. ${REPAIR}\nThe first:\n${strays[0]}\n` +
      `All:\n${strays.map((stray) => stray.split("\n")[0]).join("\n")}`,
  );
});

test("a planted change of a stored state is named, also behind a row the compiler refuses, and so is a row whose source is no script", async () => {
  const { recorded, tests } = expectedData(FIXTURES);
  const title = 'media-stop 5 {"seed":7}';
  const row = tests[title]![0]!;
  const text = JSON.stringify(row);
  const stale = text.replace('"observedSessionTimeMs":20000', '"observedSessionTimeMs":19999');
  assert.notEqual(stale, text);
  // EVIDENCE: fixture: the checked-in row with one number of its state changed.
  const planted = JSON.parse(stale) as PlayedRow;
  const rows = [
    { ...row, source: "say missing, instant\nexit" },
    planted,
    { ...row, source: "two files" },
  ];
  const strays = await strayRows({ recorded, tests: { [title]: rows } }, [title]);
  assert.equal(strays.length, 2, strays.join("\n"));
  assert.match(strays[0]!, /row 1 .*operation 9: state\.observedSessionTimeMs differs/u);
  assert.match(strays[1]!, /row 2: its source is no script/u);
});

test("each test whose rows are not played here is held", () => {
  assert.deepEqual(
    Object.keys(NOT_PLAYED).filter((title) => !isHeld(title)),
    [],
    "a test in NOT_PLAYED is freed or renamed: take it out, or give it its new title",
  );
});
