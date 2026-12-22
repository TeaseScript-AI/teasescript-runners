import assert from "node:assert/strict";
import test from "node:test";

import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { absentWriterAt } from "../../../src/type-inference/core/contract/objects.js";
import type { CoreAnalysisRequest } from "../../../src/type-inference/core/program.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { inMode, MODES } from "../../helpers/type-core-oracles.js";
import { narrowingPass } from "../../helpers/type-core/type-core-narrowing.js";

/*
 * #3844: what `invocations/` answers that no differential record shows: the deferred results a function with several
 * returns reports, the objects a call's result has at a part, and a warning's origin in a call read directly.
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

test("a call's objects at a part are its callee result's at that part, not at its root (#3844)", () => {
  const source = "function f {\nreturn {o: {p: 1}}\n}\nlet x = f()\nsay x.o.p\nexit\n";
  for (const mode of MODES)
    inMode(mode, () => {
      const { program, contract, solver } = narrowingPass(requestOf(source));
      const [call] = [...program.callSites.keys()];
      // (the root has no `p`: read there, the query would name its missing writer)
      assert.deepEqual(
        solver.run(absentWriterAt(contract, call!, ["o"], "p")),
        { covered: true, writer: null },
        JSON.stringify(mode),
      );
    });
});

test("a call read directly is the origin of the warning its possibly null result gives (#3844)", () => {
  const source =
    "function f {\nif hostValue == 1 { return null }\nreturn {a: 1}\n}\nsay f().a\nexit\n";
  const answers = analyseCore(requestOf(source));
  const [read] = answers.diagnostics.filter((d) => d.code === "TSV043");
  assert.ok(read !== undefined && "requiredCheck" in read && read.requiredCheck !== undefined);
  assert.equal(read.requiredCheck.provenance.detail.direct, true);
});
