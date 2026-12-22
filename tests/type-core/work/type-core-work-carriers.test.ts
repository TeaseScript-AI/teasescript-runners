// Carriers and chains of copies (S6-CARRIERS): an identity in linear space, every alias member answering as its class
// does, and chains resolved changing no published record.

import assert from "node:assert/strict";
import test from "node:test";
import { withMemberOracle, withoutChains } from "../../../src/type-inference/core/admission.js";
import { analyseCore, coreResult, type Answers } from "../../../src/type-inference/core/answers.js";
import { withConsumerOrder } from "../../../src/type-inference/core/consumers.js";
import { coreRecord } from "../../../src/type-inference/core/result.js";
import type { CoreAnalysisRequest } from "../../../src/type-inference/core/program.js";
import { withSolverSeam } from "../../../src/type-inference/core/solver.js";
import { coreRequest, type SourceFile } from "../../helpers/type-core-analysis.js";
import { ADMISSION_FAMILIES } from "../../helpers/type-core/families/admission.js";
import {
  ADMISSION_SAME_SOURCES,
  VALUE_CLASS_SITES,
} from "../../helpers/type-core/families/admission-products.js";
import {
  DIRECT_INGRESS_PROGRAMS,
  ORACLE_PROGRAMS,
} from "../../helpers/type-core/families/sharing-faults.js";
import { HOT_CANDIDATE_FAMILIES } from "../../helpers/type-core/families/candidates.js";
import { VALUE_SHARING_PROGRAMS } from "../../helpers/type-core/families/value-sharing.js";
import { W34_VARIANTS } from "../../helpers/type-core/families/w34-links.js";
import {
  W44_VARIANTS,
  W45_VARIANTS,
  WORK_FAMILIES,
} from "../../helpers/type-core/families/work-gates.js";
import { readFixture } from "../../helpers/type-core/type-core-fixture.js";

/**
 * A value's identity names its inputs by their own identities: a chain of 32 `otherwise`s, each
 * of the one before twice, is a source of 32 lines, never an identity of 2^32 characters.
 */
test("a chain of carriers over shared inputs is identified in linear space", () => {
  const levels = Array.from(
    { length: 32 },
    (_, index) => `let a${index + 1} = a${index} otherwise a${index}`,
  );
  const source = `let a0 = {n: 1}\n${levels.join("\n")}\nlet xs = [a32, a32]\nlet n: integer = xs[0].n\nexit`;
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  assert.equal(analyseCore(request).outcome, "valid");
});

function publishedRecord(answers: Answers, files: readonly SourceFile[]): string {
  return JSON.stringify(
    coreRecord(
      coreResult(answers),
      files.map((file) => file.path),
    ),
  );
}

/**
 * S6-CARRIERS's member-answer oracle, as a generated family: at every decided path, each alias member's own answer
 * equals its class representative's, each with its own guard applied, its items compared whole. It runs over every work
 * family at small sizes, two witnesses (a conditional store below the copied path before and between the copies) and
 * every alias form beside the events its class answers through, in both orders, and over the fixture's records.
 */
test("every alias member answers as its class does at every decided path, in both orders (condition (a))", (t) => {
  const differences: string[] = [];
  let compared = 0;
  const report = (difference: string | null): void => {
    compared += 1;
    if (difference !== null) differences.push(difference);
  };
  // (S6-CARRIERS's chains: a member read through a chain of copies keeps its own links' writers, which the oracle sets
  // aside, so every published record, its F28 writers included, is the same with no chain resolved (`withoutChains`),
  // over the work families and the fixture's records)
  const differing: string[] = [];
  const run = (
    name: string,
    files: readonly SourceFile[],
    request: CoreAnalysisRequest,
    reversed: boolean,
    chains: boolean,
  ): void => {
    const analysed = (): Answers =>
      reversed
        ? withConsumerOrder(
            (list) => [...list].reverse(),
            () => withSolverSeam({ reverseWorklist: true }, () => analyseCore(request)),
          )
        : analyseCore(request);
    const answers = withMemberOracle(report, analysed);
    if (
      chains &&
      publishedRecord(answers, files) !== withoutChains(() => publishedRecord(analysed(), files))
    )
      differing.push(`${name}${reversed ? " reversed" : ""}`);
  };

  // each program prepared once, then analysed in each order
  const inBoth = (name: string, files: readonly SourceFile[], chains = false): void => {
    const request = coreRequest(files);
    assert.ok(request !== null, `${name}: its files parse and resolve`);
    for (const reversed of [false, true]) run(name, files, request, reversed, chains);
  };
  // (W1, scalar globals alone, holds no chain)
  const chained = new Set([
    ...WORK_FAMILIES.filter(({ name }) => name !== "W1"),
    ...W34_VARIANTS,
    ...W44_VARIANTS,
    ...W45_VARIANTS,
    ...ADMISSION_FAMILIES,
    ...ADMISSION_SAME_SOURCES,
  ]);
  const families = [
    ...WORK_FAMILIES,
    ...W34_VARIANTS,
    ...W44_VARIANTS,
    ...W45_VARIANTS,
    ...ADMISSION_FAMILIES,
    ...HOT_CANDIDATE_FAMILIES,
    ...ADMISSION_SAME_SOURCES,
    ...VALUE_CLASS_SITES,
  ];
  // (both oracles are pointwise, so k = 5 holds every construction k = 3 does, except where k shapes the program
  // beyond repeating its rows: k halved, k a modulus, or an index paired with its mirror k - 1 - i)
  const shapedByK = new Set([
    "W15",
    "A2-projected-mutable-source",
    "A2-projected-conditional-between",
    "A4-inherited-changed-root",
    "A8-same-source-crossed-alias-gets",
    "A5-two-blocks-adds-unknown",
    "S6c-choice-crossed-gets",
    "S6c-nested-defaults",
  ]);
  // (a renamed family would leave k = 3 unnoticed)
  assert.deepEqual(
    [...shapedByK].filter((name) => !families.some((family) => family.name === name)),
    [],
  );
  for (const family of families)
    for (const k of shapedByK.has(family.name) ? [2, 3, 5] : [2, 5])
      inBoth(`${family.name} at ${k}`, family.program(k), chained.has(family));
  for (const { name, files } of [
    ...ORACLE_PROGRAMS,
    ...VALUE_SHARING_PROGRAMS,
    ...DIRECT_INGRESS_PROGRAMS,
  ])
    inBoth(name, files);
  for (const record of readFixture()) {
    const request = coreRequest(record.files);
    if (request !== null) run(record.name, record.files, request, false, true);
  }
  t.diagnostic(`${compared} member answers compared with their classes'`);
  assert.deepEqual(differences, []);
  assert.ok(compared > 1_000, `${compared} member answers compared`);
  assert.deepEqual(
    differing,
    [],
    "resolving chains of copies changes no published record or writer",
  );
});
