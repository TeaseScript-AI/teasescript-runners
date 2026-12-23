import assert from "node:assert/strict";
import test from "node:test";

import { analyseCore } from "../../../src/type-inference/core/answers.js";
import type { CoreAnalysisRequest } from "../../../src/type-inference/core/program.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";

/*
 * #3844: what `invocations/` answers that no differential record shows: the deferred results a function with several
 * returns reports, and a warning's origin in a call read directly.
 */

const GLOBALS = ["hostValue"];

function requestOf(source: string): CoreAnalysisRequest {
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS);
  assert.ok(request !== null, source);
  return request;
}

test("a function with two returns reports its result as deferred, one with one return does not (#3844)", () => {
  for (const [source, deferred] of [
    [
      "function f(x) {\nif x { return 1 }\nreturn hostValue\n}\nlet n = f(false)\nsay n\nexit\n",
      true,
    ],
    ["function f(x) {\nreturn x\n}\nlet n = f(1)\nsay n\nexit\n", false],
  ] as const) {
    assert.equal(analyseCore(requestOf(source)).deferred.results.length, deferred ? 1 : 0, source);
  }
});

test("a call read directly is the origin of the warning its possibly null result gives (#3844)", () => {
  const source =
    "function f {\nif hostValue == 1 { return null }\nreturn {a: 1}\n}\nsay f().a\nexit\n";
  const answers = analyseCore(requestOf(source));
  const [read] = answers.diagnostics.filter((d) => d.code === "TSV043");
  assert.ok(read !== undefined && "requiredCheck" in read && read.requiredCheck !== undefined);
  assert.equal(read.requiredCheck.provenance.detail.direct, true);
});
