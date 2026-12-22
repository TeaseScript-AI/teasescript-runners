import assert from "node:assert/strict";
import { childTest as test, nodeChild } from "../helpers/child-bound.js";

/*
 * long-comment -- why these depths: the crash each one witnessed
 * Scale regressions of deep literals: before the core charged the work its literal indexes keep,
 * the candidate route's analysis of a list literal nested 1,024 deep, and the core's of any literal nested 1,024 deep
 * with one read of it, grew until the process died (V8's heap abort, or a 2 GiB scope's OOM kill). Now the program's
 * work limit refuses them first (#2801). Per literal kind, a child process with a capped V8 heap compiles `let value =` the
 * literal nested 1,024 deep on the candidate route (`compileSourceWithBackend(…, CORE_BACKEND)`;
 * after the switch, production `compileSource(source)` in its place) and analyses the same literal with one read of it
 * in the core, a record and a dict also 4,097 deep. Each must end with a plan, the refusal past the work limit (no plan; on the core's own route a
 * `TypeAnalysisRefused`), or the candidate's structured rejection (the slice it does not cover yet: records and dicts,
 * lists deeper than its facts follow), and with the core's outcome; a signal exit (134, 137), an uncaught exception or the timeout fails the
 * test.
 * 4,097 is one beyond the deepest depth measured (4,096): scale regressions, not a supported maximum, since none
 * exists. It is past a generator chain's native stack (about 2,448), which a list nested 4,096 deep shows below.
 */

const DEPTHS = [1_024, 4_097];

/** Per literal kind: its opening and closing text around the leaf, and a read of its first level. */
const KINDS: readonly (readonly [string, string, string, string])[] = [
  ["list", "[", "]", "value[0]"],
  ["record", "{x:", "}", "value.x"],
  ["dict", "dict{x:", "}", 'value["x"]'],
];

/** The heap a child may use: about the deepest case's need with a margin, far below what the uncharged work took. */
const HEAP_MIB = 1_536;

const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);

/**
 * The lines `script` prints in a child with the capped heap and a timeout, each the depth, tab-separated from what it
 * reports there; a signal, an error, a non-zero exit or the timeout fails `name`.
 */
async function childLines(name: string, script: string): Promise<string[]> {
  const child = await nodeChild(
    [`--max-old-space-size=${HEAP_MIB}`, "--input-type=module", "--eval", script],
    { maxBuffer: 256 * 1024 },
  );
  const lines = child.stdout.trim().split("\n").filter(Boolean);
  const reached = `after depth ${lines.at(-1)?.split("\t")[0] ?? "none"}`;
  assert.equal(child.error, undefined, `${name}: ${child.error?.message} ${reached}`);
  assert.equal(child.signal, null, `${name}: killed by ${child.signal} ${reached}`);
  assert.equal(
    child.status,
    0,
    `${name}: exit ${child.status} ${reached}\n${child.stderr.slice(-2_000)}`,
  );
  return lines;
}

for (const [kind, open, close, read] of KINDS)
  test(`a ${kind} literal nested ${kind === "list" ? "1,024" : DEPTHS.join(", ")} deep compiles or is refused within the work limit, never crashing`, async () => {
    const depths = kind === "list" ? DEPTHS.slice(0, 1) : DEPTHS;
    const script = `
      import {compileSourceWithBackend} from ${url("../../src/compiler.js")};
      import {CandidateOutsideSlice, CORE_BACKEND} from ${url("../../src/type-inference/core/backend.js")};
      import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
      import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
      const outcomeOf = (run) => { try { return run().outcome; } catch (error) { if (error?.name !== "TypeAnalysisRefused") throw error; return "refused " + error.limit; } };
      for (const depth of ${JSON.stringify(depths)}) {
        const literal = ${JSON.stringify(open)}.repeat(depth) + "1" + ${JSON.stringify(close)}.repeat(depth);
        let candidate = "-";
        if (depth === ${DEPTHS[0]})
          try {
            candidate = compileSourceWithBackend("let value = " + literal + "\\nexit\\n", {}, CORE_BACKEND).plan === null ? "no plan" : "plan";
          } catch (error) {
            if (!(error instanceof CandidateOutsideSlice)) throw error;
            candidate = "outside: " + error.what;
          }
        const request = coreRequest([{path: "main.tease", source: "let value = " + literal + "\\nlet n: integer = " + ${JSON.stringify(read)} + "\\nexit\\n"}]);
        console.log(depth + "\\t" + candidate + "\\t" + outcomeOf(() => analyseCore(request)));
      }
    `;
    const lines = await childLines(kind, script);
    assert.deepEqual(
      lines.map((line) => Number(line.split("\t")[0])),
      depths,
    );
    for (const line of lines) {
      const candidate = line.startsWith(`${DEPTHS[0]}\t`) ? "(plan|no plan|outside: [^\t]+)" : "-";
      assert.match(
        line,
        new RegExp(
          `^\\d+\\t${candidate}\\t(valid|warning-runtime-check|compile-error|refused work)$`,
          "u",
        ),
        `${kind}: ${line}`,
      );
    }
  });

/**
 * A record nested 2,048 deep whose property names are each over 1,024 characters long, never read: admission kept the
 * text of its paths uncharged, and the analysis died at 5 % of the allowance (the deep-literal review's witness). The
 * core analyses it at that depth in a child with the same heap; it must end with its outcome.
 */
test("a record nested 2,048 deep with long property names is analysed or refused within the work limit, never crashing", async () => {
  const depths = [2_048];
  const script = `
    import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    const outcomeOf = (run) => { try { return run().outcome; } catch (error) { if (error?.name !== "TypeAnalysisRefused") throw error; return "refused " + error.limit; } };
    for (const depth of ${JSON.stringify(depths)}) {
      const names = Array.from({length: depth}, (_, i) => "field" + i + "_" + "q".repeat(1024));
      const source = "let value = " + names.map((name) => "{" + name + ":").join("") + "1" + "}".repeat(depth) + "\\nexit\\n";
      console.log(depth + "\\t" + outcomeOf(() => analyseCore(coreRequest([{path: "main.tease", source}]))));
    }
  `;
  const lines = await childLines("long names", script);
  assert.deepEqual(
    lines.map((line) => Number(line.split("\t")[0])),
    depths,
  );
  for (const line of lines)
    assert.match(line, /^\d+\t(valid|warning-runtime-check|compile-error|refused work)$/, line);
});

/**
 * A typed leaf referenced 16,384 times at the bottom of a list nested 4,096 deep, never read: admission's discovery of
 * typed copies kept a path per reference uncharged and died at 32 % of the allowance (deep-literal round-2 witness).
 * Beside it: the reversed orders; that literal 2,048 deep copied through 16 variables; and a copy at every depth, 2,048
 * levels each a list of the one below twice; both read at the bottom. Each ends with its outcome in a same-heap child.
 */
test("typed copies of a list nested 4,096 deep with 16,384 references are analysed or refused within the work limit, never crashing", async () => {
  const script = `
    import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
    import {withConsumerOrder} from ${url("../../src/type-inference/core/consumers.js")};
    import {withSolverSeam} from ${url("../../src/type-inference/core/solver.js")};
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    const outcomeOf = (run) => { try { return run().outcome; } catch (error) { if (error?.name !== "TypeAnalysisRefused") throw error; return "refused " + error.limit; } };
    const leaves = Array(16384).fill("leaf").join(",");
    const deep = (depth) => "let value = " + "[".repeat(depth) + leaves + "]".repeat(depth);
    const below = (depth) => "[0]".repeat(depth);
    const chain = Array.from({length: 16}, (_, i) => "let c" + (i + 1) + " = " + (i === 0 ? "value" : "c" + i));
    const levels = Array.from({length: 2047}, (_, i) => "let x" + (i + 2) + " = [x" + (i + 1) + ", x" + (i + 1) + "]");
    const cases = [
      [4096, "fanout", false, [deep(4096)]],
      [4096, "fanout", true, [deep(4096)]],
      [2048, "chain", false, [deep(2048), ...chain, "let n: integer = c16" + below(2048)]],
      [2048, "levels", false, ["let x1 = [" + leaves.split(",").slice(0, 16).join(",") + "]", ...levels, "let n: integer = x2048" + below(2048)]],
    ];
    for (const [depth, shape, reversed, lines] of cases) {
      const request = coreRequest([{path: "main.tease", source: ["let leaf: integer = 1", ...lines, "exit"].join("\\n") + "\\n"}]);
      const run = () => outcomeOf(() => analyseCore(request));
      const outcome = reversed
        ? withConsumerOrder((list) => [...list].reverse(), () => withSolverSeam({reverseWorklist: true}, run))
        : run();
      console.log(depth + "\\t" + shape + (reversed ? " reversed" : "") + "\\t" + outcome);
    }
  `;
  const lines = await childLines("typed copies", script);
  assert.deepEqual(
    lines.map((line) => line.split("\t").slice(0, 2).join(" ")),
    ["4096 fanout", "4096 fanout reversed", "2048 chain", "2048 levels"],
  );
  for (const line of lines)
    assert.match(
      line,
      /\t(valid|warning-runtime-check|compile-error|refused work|refused read-depth)$/,
      line,
    );
});

/**
 * 8,192 and 10,000 nested defaults around a host value (`null otherwise (null otherwise (… hostValue …))`, family
 * `C9-nested-own-otherwise`): each carrier kept an uncharged evaluation key and operation chain one entry longer than
 * the one around it, holding about 1.4 GB at 8,192 with under 4 % charged and dying on the heap at 10,000 (8,192 in
 * source order; deep-literal round-3 witness). In both orders, in a child with the same heap, each ends with its outcome.
 */
test("8,192 and 10,000 nested defaults around a host value are analysed or refused within the work limit in either order, never crashing", async () => {
  const script = `
    import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
    import {withConsumerOrder} from ${url("../../src/type-inference/core/consumers.js")};
    import {withSolverSeam} from ${url("../../src/type-inference/core/solver.js")};
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    const outcomeOf = (run) => { try { return run().outcome; } catch (error) { if (error?.name !== "TypeAnalysisRefused") throw error; return "refused " + error.limit; } };
    // (each order at the depth it died at: 8,192 in the source order, 10,000 in the other)
    for (const [depth, reversed] of [[8192, false], [10000, true]]) {
        const value = "null otherwise (".repeat(depth) + "hostValue" + ")".repeat(depth);
        const request = coreRequest([{path: "main.tease", source: "let out = " + value + "\\nrepeat out {}\\nexit\\n"}]);
        const run = () => outcomeOf(() => analyseCore(request));
        const outcome = reversed
          ? withConsumerOrder((list) => [...list].reverse(), () => withSolverSeam({reverseWorklist: true}, run))
          : run();
        console.log(depth + "\\t" + (reversed ? "reversed" : "forward") + "\\t" + outcome);
    }
  `;
  const lines = await childLines("nested defaults", script);
  assert.deepEqual(
    lines.map((line) => line.split("\t").slice(0, 2).join(" ")),
    ["8192 forward", "10000 reversed"],
  );
  for (const line of lines)
    assert.match(line, /\t(valid|warning-runtime-check|compile-error|refused work)$/, line);
});

/**
 * A read 3,000 index steps deep of a one-element list (`value[0][0]…`), past the depth at which steps read by generators
 * one inside the other overflow the native stack (`RangeError`, about 2,450 levels). The core's read-depth guard refuses
 * it cleanly (#2801); on the candidate route and in the core, in a child with the same heap, it must end with a result.
 */
test("a read 3,000 index steps deep is refused cleanly, never overflowing the native stack", async () => {
  const depths = [3_000];
  const script = `
    import {compileSourceWithBackend} from ${url("../../src/compiler.js")};
    import {CandidateOutsideSlice, CORE_BACKEND} from ${url("../../src/type-inference/core/backend.js")};
    import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    const outcomeOf = (run) => { try { return run().outcome; } catch (error) { if (error?.name !== "TypeAnalysisRefused") throw error; return "refused " + error.limit; } };
    for (const depth of ${JSON.stringify(depths)}) {
      const source = "let value = [1]\\nlet n: integer = value" + "[0]".repeat(depth) + "\\nexit\\n";
      let candidate;
      try {
        candidate = compileSourceWithBackend(source, {}, CORE_BACKEND).plan === null ? "no plan" : "plan";
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        candidate = "outside: " + error.what;
      }
      console.log(depth + "\\t" + candidate + "\\t" + outcomeOf(() => analyseCore(coreRequest([{path: "main.tease", source}]))));
    }
  `;
  const lines = await childLines("deep read", script);
  assert.deepEqual(
    lines.map((line) => Number(line.split("\t")[0])),
    depths,
  );
  for (const line of lines)
    assert.match(
      line,
      /^\d+\t(plan|no plan|outside: [^\t]+)\t(valid|warning-runtime-check|compile-error|refused read-depth)$/,
      line,
    );
});

/**
 * A host value copied through 4,097 `let`s without a type and returned beside `return 1`: a walk of the return's
 * contributions that recursed per copy exhausted the native stack (`TSC007`) between 2,500 and 3,000 copies. Through
 * the compiler, in a child with the same heap, it must compile with a plan and no diagnostic.
 */
test("a host value copied through 4,097 variables and returned beside a known return compiles, never overflowing the native stack", async () => {
  const depth = 4_097;
  const script = `
    import {compileSource} from ${url("../../src/compiler.js")};
    const copies = Array.from({length: ${depth} - 1}, (_, k) => "    let v" + (k + 2) + " = v" + (k + 1) + "\\n").join("");
    const source = "function fetch(flag) {\\n    let v1 = hostValue\\n" + copies +
      "    if flag {\\n        return 1\\n    }\\n    return v${depth}\\n}\\nsay fetch(false)\\nexit\\n";
    const result = compileSource(source, {globals: ["hostValue"]});
    console.log(${depth} + "\\t" + (result.plan === null ? "no plan" : "plan") + "\\t" + (result.diagnostics.map((d) => d.code).join(",") || "none"));
  `;
  assert.deepEqual(await childLines("deep copies", script), [`${depth}\tplan\tnone`]);
});

/**
 * #1572: a list join of 1,100 terms (`o + [{p0: 1}] + o + …`) and a list `otherwise` chain of 1,100 (`hostValue.l0
 * otherwise … otherwise o`), each read below its elements. Each answer runs inline on its frame's explicit stack, deepening
 * neither the native stack (by `yield*`, a fresh process overflowed near 900 terms) nor the read chain (`READ_DEPTH_LIMIT`,
 * 1,024). In a child, in the four modes, each is answered without a stop, as 8 terms are; the deep chain runs first, cold.
 */
test("a join and an otherwise chain of 1,100 lists read below their elements are answered in the four modes (#1572)", async () => {
  const chain = (terms: number, term: (i: number) => string, last: string): string =>
    `let o = [{q: 1}]\nlet xs = ${Array.from({ length: terms - 1 }, (_, i) => term(i)).join("")}${last}\nsay "\${xs[0].q}"\nexit\n`;
  const forms = {
    join: (terms: number) => chain(terms, (i) => (i % 2 === 0 ? "o + " : `[{p${i}: 1}] + `), "o"),
    otherwise: (terms: number) => chain(terms, (i) => `hostValue.l${i} otherwise `, "o"),
  };
  const sources = Object.entries(forms).flatMap(([name, form]) =>
    [1_100, 8].map((terms) => [name, terms, form(terms)] as const),
  );
  const script = `
    import {analyseCore} from ${url("../../src/type-inference/core/answers.js")};
    import {coreRequest} from ${url("../helpers/type-core-analysis.js")};
    import {HELD_MODES} from ${url("../helpers/type-core-held-host.js")};
    for (const [name, terms, source] of ${JSON.stringify(sources)})
      for (const mode of HELD_MODES) {
        const answers = mode.run(() => analyseCore(coreRequest([{path: "main.tease", source}], ["hostValue"])));
        console.log([terms, name, mode.name, answers.outcome, answers.budget.exhausted].join("\\t"));
      }
  `;
  const lines = (await childLines("deep chains", script)).map((line) => line.split("\t"));
  assert.equal(lines.length, 16);
  for (const [terms, name, mode, outcome, exhausted] of lines.filter(
    ([terms]) => terms === "1100",
  )) {
    assert.equal(exhausted, "", `${name} of ${terms} in ${mode}: stopped (${exhausted})`);
    const small = lines.find((line) => line[0] === "8" && line[1] === name && line[2] === mode);
    assert.equal(outcome, small?.[3], `${name} of ${terms} in ${mode}`);
  }
});
