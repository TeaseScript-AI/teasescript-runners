import { withWorkRecords } from "../../src/type-inference/core/budget.js";
import assert from "node:assert/strict";
import test from "node:test";

import { Admission } from "../../src/type-inference/core/admission.js";
import { analyseCore, solveDemands, type CorePass } from "../../src/type-inference/core/answers.js";
import { firstWriter, type Item, type Writer } from "../../src/type-inference/core/items.js";
import type { CoreAnalysisRequest } from "../../src/type-inference/core/program.js";
import { withoutSharing } from "../../src/type-inference/core/sharing.js";
import { withSolverSeam } from "../../src/type-inference/core/solver.js";
import type { PlaceId } from "../../src/type-inference/graph.js";
import { coreRequest } from "../helpers/type-core-analysis.js";
import { narrowingPass } from "../helpers/type-core/type-core-narrowing.js";
import { inMode, MODES, orderedItems, replayAnswer } from "../helpers/type-core-oracles.js";

/*
 * #1384: a run of `+` asked below its elements at a third property indexes its terms by the properties their objects
 * hold (`plusRun`) and answers each property from the terms holding it and the ranges of terms between them
 * (`indexedPlus`), on the value side, on the contract side and in admission's decider. Its answers are its operands'
 * walk's: the walk is the reference, asked first in a fresh pass (a pass's first property never indexes), the index
 * asked in another after two other properties of the same `+`.
 */

function request(source: string): CoreAnalysisRequest {
  const made = coreRequest([{ path: "main.tease", source }], ["hostValue"]);
  assert.ok(made !== null, source);
  return made;
}

/** The `+` operations of a pass's program, by their result places. */
function pluses(pass: CorePass): PlaceId[] {
  const out: PlaceId[] = [];
  for (const c of pass.program.opOf.values())
    if (c.kind === "operation" && c.contract.family === "operator" && c.contract.name === "+")
      out.push(c.result);
  return out;
}

/** Whether no `+` takes a value as an operand: a run's root. */
function isRoot(pass: CorePass, value: PlaceId): boolean {
  return !(pass.program.consumersOf.get(value) ?? []).some(
    (use) => use.kind === "operand" && pluses(pass).includes(use.operation.result),
  );
}

/** A `+`'s answer at `path` on one side, at its own expression's node. */
function asked(pass: CorePass, value: PlaceId, path: readonly string[], exact: boolean): string[] {
  const c = pass.program.opOf.get(value)!;
  const node = c.kind === "operation" ? pass.program.exprAt(c.site) : null;
  return orderedItems(
    pass.solver.run(
      exact
        ? pass.values.valueItems(value, node, path)
        : pass.contract.contractOfValueAt(value, path),
    ),
  );
}

const run = "o + [{p: 1}] + o + [{r: 1}] + o + [{s: 1}] + o";

/** k joins along the left operands, and each join in the next one's right, a variable of objects read beside each. */
const left = (k: number): string =>
  `let o = [{q: 1}]\nlet xs = o + ${Array.from({ length: k }, (_, i) => `[{p${i}: 1}] + o`).join(" + ")}\nsay xs.length\nexit`;
const right = (k: number): string =>
  `let o = [{q: 1}]\nlet xs = ${Array.from({ length: k }).reduce<string>((e, _, i) => `[{p${i}: 1}] + (o + (${e}))`, "[{lastValue: 0}]")}\nsay xs.length\nexit`;

/** Programs with a run, whether its `+` are indexed, and the properties asked of each `+`. */
const RUNS: readonly { readonly source: string; readonly indexed: boolean }[] = [
  // along the left operands, and each join in the next one's right
  { source: `let o = [{q: 1}]\nlet xs = ${run}\nsay xs.length\nexit`, indexed: true },
  {
    source:
      "let o = [{q: 1}]\nlet xs = [{p: 1}] + (o + ([{r: 1}] + (o + [{s: 1}])))\nsay xs.length\nexit",
    indexed: true,
  },
  // holders lacking it in some objects, nested values below it, null
  {
    source:
      "let xs = [{q: 1}, {p: 2}] + [{p: [1]}] + [{r: {a: 1}}, {q: 2}] + [{s: null}] + [{}]\nsay xs.length\nexit",
    indexed: true,
  },
  // a missing, an empty object, a scalar, a null and an empty list beside the run's own objects (the defaults)
  ...["[{q: 1}]", "[{}]", "[{q: 1}, {p: 2}]"].map((literal) => ({
    source: `let o = ${literal}\nlet xs = ${run}\nsay xs.length\nexit`,
    indexed: true,
  })),
  ...["[1]", "[null]", "[]"].map((literal) => ({
    source: `let o = ${literal}\nlet xs = ${run}\nsay xs.length\nexit`,
    indexed: false,
  })),
  // a tested binding, its reads narrowed below the test; a second store; an unwritten read of host data
  {
    source: `let o = [{q: 1}]\nif o.first.p is integer {\n  let xs = ${run}\n  say xs.first.p\n}\nexit`,
    indexed: false,
  },
  {
    source: `let o = [{q: 1}]\no = [{p: 2}]\nlet xs = ${run}\nsay xs.length\nexit`,
    indexed: false,
  },
  { source: `let o = hostValue\nlet xs = ${run}\nsay xs.length\nexit`, indexed: false },
  // a binding's reads, one shape read again (#1562: its width times its reads): alone, beside literals and
  // another binding, holding the property in some objects, and in two runs
  {
    source: "let o = [{p: 1, q: 2, r: 3, s: 4}]\nlet xs = o + o + o + o\nsay xs.length\nexit",
    indexed: true,
  },
  {
    source:
      "let o = [{p: 1, q: 2}]\nlet w = [{r: 1}, {s: 2, p: 3}]\nlet xs = o + [{s: 1}] + w + o + [{q: 2}] + w + o\nsay xs.length\nexit",
    indexed: true,
  },
  {
    source:
      "let o = [{p: 1, q: 2, r: 3}]\nlet xs = o + [{s: 1}] + o\nlet ys = [{q: 2}] + (o + [{p: 3}])\nsay xs.length\nsay ys.length\nexit",
    indexed: true,
  },
  // (below a property its reads hold as a scalar, none of them an element: the one other term's kinds stay definite)
  {
    source: "let o = [{p: 1, q: 2}]\nlet xs = o + o + [{p: {a: 1}}]\nsay xs.length\nexit",
    indexed: true,
  },
  // bindings of other kinds at `q` read in another order than the pass found them (#1562): the run's own
  // in its order, and the pass's two holding `q` among the run's five, put in its order
  {
    source:
      'let a = [{q: 1}]\nlet b = [{q: "s"}]\nlet ys = a + b\nlet xs = b + a\nsay ys.length\nsay xs.length\nexit',
    indexed: true,
  },
  {
    source:
      'let a = [{q: 1}]\nlet b = [{q: "s"}]\nlet l = [{p: 1}]\nlet m = [{r: 1}]\nlet n = [{s: 1}]\nlet ys = b + a\nlet xs = a + l + m + n + b\nsay ys.length\nsay xs.length\nexit',
    indexed: true,
  },
];

const STEPS: readonly string[] = ["p", "q", "r", "s", "absent"];

test("an indexed run of `+` answers below its elements as its operands' walk does, on both sides (#1384)", () => {
  const differing: string[] = [];
  for (const { source, indexed } of RUNS) {
    const made = request(source);
    for (const [m, mode] of MODES.entries())
      inMode(mode, () => {
        // (the index: each `+` asked at three other properties first, so each root indexes its run; the walk: each
        // property a pass's first)
        const index = narrowingPass(made);
        for (const value of pluses(index))
          for (const step of ["t", "u", "v"]) asked(index, value, ["element", step], true);
        for (const step of STEPS) {
          const walked = narrowingPass(made);
          for (const path of [
            ["element", step],
            ["element", step, "a"],
          ])
            for (const exact of [true, false])
              for (const value of pluses(walked)) {
                const expected = asked(walked, value, path, exact);
                const got = asked(index, value, path, exact);
                // (a root answers from its run once indexed; every `+` below a root keeps its walk)
                const run = index.contract.plusIndex?.indexed?.runs.get(value) ?? null;
                const where = `${source.split("\n").at(-3)}: ${value} at ${path.join(".")}, ${exact ? "value" : "contract"}, mode ${m}`;
                if (isRoot(index, value) && (run !== null) !== indexed)
                  differing.push(`indexed: ${where}`);
                if (JSON.stringify(got) !== JSON.stringify(expected)) differing.push(where);
              }
        }
        if (!whole(index)) differing.push(`whole: ${source.split("\n").at(-3)}, mode ${m}`);
      });
  }
  assert.deepEqual(differing, []);
});

/** `run`'s admission passes in the order each first decides. */
function observed<T>(run: () => T): {
  readonly result: T;
  readonly admission: readonly CorePass[];
} {
  const admission: CorePass[] = [];
  const { decide } = Admission.prototype;
  Admission.prototype.decide = function (this: Admission, ...args) {
    if (!admission.includes(this.pass)) admission.push(this.pass);
    return decide.apply(this, args);
  };
  try {
    return { result: run(), admission };
  } finally {
    Admission.prototype.decide = decide;
  }
}

/** Whether a pass's index published a run. */
const published = (pass: CorePass): boolean =>
  [...(pass.contract.plusIndex?.indexed?.runs.values() ?? [])].some((run) => run !== null);

/**
 * Whether every run a pass's index published is whole: each term a literal posted at its names or one of a binding's
 * reads, its bindings in both orders and by proof, each binding the run found holding a property among its own in
 * first-read order, each position's next literal found, and the literals' earliest objects in the run's order (a
 * range's earliest its first literal's).
 */
function whole(pass: CorePass): boolean {
  for (const run of pass.contract.plusIndex?.indexed?.runs.values() ?? []) {
    if (run === null) continue;
    const { terms, holders, reads, byWriter, groupOf, holding, nextLiteral, writers } = run;
    const next = (at: number): number =>
      writers.findIndex((writer, index) => index >= at && writer !== null);
    const writer = (group: (typeof reads)[number]): Writer | null => group.proof.shape.writer;
    const literals = writers.filter((leaf) => leaf !== null);
    if (
      [...holders.values()].some((list) =>
        list.some((at) => at >= terms.length || writers[at] === null),
      ) ||
      writers.length !== terms.length ||
      reads.some((group) => writers[group.first] !== null) ||
      reads.reduce((all, group) => all + group.count, 0) !== terms.length - literals.length ||
      nextLiteral.some((at, index) => at !== (next(index) < 0 ? terms.length : next(index))) ||
      literals.some(
        (leaf, index) =>
          index > 0 && firstWriter(literals[index - 1]!, leaf) !== literals[index - 1],
      ) ||
      [...holding.values()].some((set) =>
        [...set].some((group, index, list) => index > 0 && group.first < list[index - 1]!.first),
      ) ||
      reads.some((group, index) => index > 0 && group.first < reads[index - 1]!.first) ||
      byWriter.length !== reads.length ||
      byWriter.some(
        (group, index) =>
          index > 0 &&
          firstWriter(writer(byWriter[index - 1]!), writer(group)) !== writer(byWriter[index - 1]!),
      ) ||
      reads.some((group) => groupOf.get(group.proof) !== group || !byWriter.includes(group)) ||
      [...holding.values()].some((set) => [...set].some((group) => !reads.includes(group)))
    )
      return false;
  }
  return true;
}

test("an indexed run's answers replay by their names, and a cycle through its terms keeps its solver (#1384)", () => {
  for (const source of [left(3), right(3)]) {
    const made = request(source);
    const { result, admission } = observed(() => withWorkRecords(() => analyseCore(made)));
    const pass = admission.at(-1)!;
    assert.ok(published(pass), "the run is indexed");
    // (each below an element's property, answered alone in a fresh pass: there by the walk)
    const names = result.budget
      .finished!.map((demand) => demand.key)
      .filter((key) => /^(op|lit)\|/.test(key) && key.includes("|element."));
    assert.ok(names.length > 0);
    for (const name of names)
      assert.deepEqual(
        orderedItems(solveDemands(made, [name])[0]!),
        orderedItems(pass.solver.answer(name)!),
        name,
      );
  }
  for (const source of [
    "let a = [{q: 1}]\nlet b = [{p: 1}]\na = b + a\nb = a + b\nsay b.length\nexit",
    `let o = [{q: 1}]\no = o + [{r: 2}]\nlet xs = ${run}\nsay xs.length\nexit`,
  ]) {
    const made = request(source);
    const components: {
      readonly members: readonly { readonly key: string; readonly items: readonly Item[] }[];
      readonly replay: { readonly names: readonly string[]; readonly packet: unknown } | null;
    }[] = [];
    const { admission } = observed(() =>
      withSolverSeam(
        { onComponent: (members, replay) => components.push({ members, replay }) },
        () => analyseCore(made),
      ),
    );
    assert.ok(components.length > 0, source);
    for (const pass of admission) assert.ok(!published(pass), source);
    for (const { members, replay } of components) {
      const keys = replay?.names ?? members.map((member) => member.key);
      const expected = members.map((member) => replayAnswer(member.items));
      for (const entry of keys)
        for (const reverseWorklist of [false, true])
          assert.deepEqual(
            withSolverSeam({ reverseWorklist }, () =>
              solveDemands(made, [entry, ...keys], replay?.packet).slice(1),
            ).map(replayAnswer),
            expected,
            `${entry}${reverseWorklist ? " reversed" : ""}`,
          );
    }
  }
});

/**
 * #1562: one closed object of k properties read k times is k reads of one binding, never k² postings, so
 * the analysis at k = 512 answers as `main` does: valid, no check owed, no decision stopped (before the repair its
 * decision at `xs.element.p2` stopped and owed two checks; the source is valid, as it compiles and runs). With the
 * sharing on the run keeps its collapse and is not indexed; with it off the index holds the reads.
 */
test("a closed object of k properties read k times is one binding's reads, its analysis as main's at k = 512 (#1384)", () => {
  const k = 512;
  const source = `let o = [{${Array.from({ length: k }, (_, i) => `p${i}: 1`).join(", ")}}]\nlet xs = ${Array.from({ length: k }, () => "o").join(" + ")}\nsay xs.first.p0\nsay xs.first.p1\nsay xs.first.p2\nexit`;
  const made = request(source);
  for (const unshared of [false, true]) {
    const { result, admission } = observed(() =>
      unshared ? withoutSharing(() => analyseCore(made)) : analyseCore(made),
    );
    assert.equal(result.outcome, "valid", `unshared: ${unshared}`);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.checks, []);
    assert.deepEqual(
      result.budget.decisions.filter((decision) => decision.stopped),
      [],
    );
    const runs = admission.flatMap((pass) =>
      [...(pass.contract.plusIndex?.indexed?.runs.values() ?? [])].filter((run) => run !== null),
    );
    assert.deepEqual(
      runs.map(({ terms, holders, reads }) => [
        terms.length,
        holders.size,
        reads.map(({ count }) => count),
      ]),
      unshared ? admission.map(() => [k, 0, [k]]) : [],
      `unshared: ${unshared}`,
    );
  }
});
