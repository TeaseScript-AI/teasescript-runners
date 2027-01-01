import assert from "node:assert/strict";
import test from "node:test";

import {
  allowanceFor,
  BudgetExhausted,
  countApart,
  ledgerFor,
  WORK_FLOOR,
  WORK_PER_NODE,
  WorkLedger,
  withTestAllowance,
  withTestDemandAllowance,
  withWorkRecords,
} from "../../src/type-inference/core/budget.js";
import {
  alternatives,
  IngressGraph,
  itemsSignature,
  mergeItems,
} from "../../src/type-inference/core/items.js";
import { compileProject, compileProjectWithBackend, compileSource } from "../../src/compiler.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { diagnosticSites } from "../../src/type-inference/core/check-result/diagnostic-sites.js";
import { withConsumerOrder } from "../../src/type-inference/core/consumers.js";
import { operationItems } from "../../src/type-inference/core/operator-table.js";
import { withSolverSeam } from "../../src/type-inference/core/solver.js";
import { SpeakerSets } from "../../src/type-inference/core/speaker-fields/speaker-set.js";
import { coreMessage, messageSource } from "../../src/type-inference/core/messages.js";
import { chargesBySite } from "../helpers/type-core/type-core-charges.js";
import { coreRequest } from "../helpers/type-core-analysis.js";
import { ItemSource } from "../helpers/type-core-items.js";
import { inMode, MODES } from "../helpers/type-core-oracles.js";

// The work budget: the counters sum to the charged total, and an analysis stops at exactly the unit that crosses its
// allowance. This proves the accounting, not that every loop is charged: that is the work tests' to show.

/** A fixed amount of item work charged to `work`: merges, alternatives, signatures and operations from one seed. */
function workload(work: WorkLedger): void {
  const scope = { work, ingress: new IngressGraph(), speakers: new SpeakerSets() };
  const source = new ItemSource(4242, scope);
  for (let round = 0; round < 200; round += 1) {
    const a = source.items(1 + source.below(4));
    const b = source.items(1 + source.below(4));
    itemsSignature(alternatives([...a, ...b], scope), scope);
    operationItems(
      source.pick(["+", "-", "*", "/", "<"] as const),
      [mergeItems(a, scope), mergeItems(b, scope)],
      scope,
      { file: 0, start: round, end: round + 1 },
    );
  }
}

const counted = (work: WorkLedger): number =>
  [...work.counts().values()].reduce((sum, units) => sum + units, 0);

test("the counters sum to the charged total", () => {
  const work = new WorkLedger(Number.MAX_SAFE_INTEGER);
  workload(work);
  assert.equal(counted(work), work.total);
  assert.deepEqual([...work.counts().keys()].sort(), ["mergeItems", "operatorSteps", "sigItems"]);
});

test("an analysis stops at the unit that crosses its allowance, and runs to the end within it", () => {
  const unbounded = new WorkLedger(Number.MAX_SAFE_INTEGER);
  workload(unbounded);
  const total = unbounded.total;
  const under = new WorkLedger(total - 1);
  assert.throws(
    () => workload(under),
    (error: unknown) => error instanceof BudgetExhausted && error.limit === "work",
  );
  assert.equal(under.total, total);
  assert.equal(counted(under), total);
  const at = new WorkLedger(total);
  workload(at);
  assert.equal(at.total, total);
});

test("the allowance is 30,000,000 or 256 per syntax node, whichever is larger", () => {
  const crossing = Math.ceil(WORK_FLOOR / WORK_PER_NODE);
  assert.equal(allowanceFor(0), 30_000_000);
  assert.equal(allowanceFor(crossing - 1), 30_000_000);
  assert.equal(allowanceFor(crossing), 256 * crossing);
  assert.equal(ledgerFor(crossing + 1000).allowance, 256 * (crossing + 1000));
});

test("a test allowance holds for every ledger made inside it, and only there", () => {
  assert.equal(
    withTestAllowance(10, () => ledgerFor(1_000_000).allowance),
    10,
  );
  assert.equal(ledgerFor(1_000_000).allowance, 256_000_000);
  assert.throws(
    () => withTestAllowance(10, () => withTestAllowance(20, () => 0)),
    /already active/u,
  );
  assert.throws(() =>
    withTestAllowance(10, () => {
      throw new Error("inside");
    }),
  );
  assert.equal(ledgerFor(0).allowance, WORK_FLOOR);
  // the seam reaches the limit with a small workload
  assert.throws(
    () => withTestAllowance(50, () => workload(ledgerFor(0))),
    (error: unknown) => error instanceof BudgetExhausted,
  );
});

/** A project's request, its files parsing and resolving. */
function requestOf(files: readonly { readonly path: string; readonly source: string }[]) {
  const request = coreRequest(files);
  assert.ok(request !== null, "the files parse and resolve");
  return request;
}

const main = (source: string) => [{ path: "main.tease", source }];

/** An analysis in the source order, or with the consumers' and the solver's orders reversed (`reversed`). */
function analysed(request: ReturnType<typeof requestOf>, reversed = false) {
  const run = () => analyseCore(request);
  return reversed
    ? withSolverSeam({ reverseWorklist: true }, () =>
        withConsumerOrder((list) => [...list].reverse(), run),
      )
    : run();
}

test("after a stop the ledger counts only finishing work, and before it each unit to its spender", () => {
  const work = new WorkLedger(10);
  work.spender = 3;
  work.charge("checks", 4);
  work.spender = 0;
  work.charge("checks", 5);
  assert.throws(
    () => work.charge("checks", 2),
    (error: unknown) => error instanceof BudgetExhausted && error.limit === "work",
  );
  work.stop("work");
  work.charge("checks", 100);
  assert.deepEqual(
    {
      total: work.total,
      finishing: work.finishing,
      stopped: work.stopped,
      spent: [...work.spent()],
    },
    { total: 11, finishing: 100, stopped: "work", spent: [7, undefined, undefined, 4] },
  );
  // (a later limit does not replace the first)
  work.stop("read-depth");
  assert.equal(work.stopped, "work");
});

test("work counted apart never stops the analysis, inside another apart callback too, and keeps its counter", () => {
  const work = new WorkLedger(10);
  work.charge("checks", 9);
  work.apart(() => {
    countApart(work, "readerRecords", 5);
    // (still apart after an inner `countApart` ends)
    work.charge("checks", 7);
  });
  countApart(work, "stopAsks", 3);
  assert.deepEqual(
    { total: work.total, finishing: work.finishing, stopped: work.stopped },
    { total: 9, finishing: 15, stopped: null },
  );
  assert.deepEqual(
    [...work.apartCounts()],
    [
      ["readerRecords", 5],
      ["checks", 7],
      ["stopAsks", 3],
    ],
  );
  // (a question asked aside has the allowance once more, and stops the analysis past it)
  work.aside(() => work.charge("checks", 10));
  assert.throws(
    () => work.aside(() => work.charge("checks", 11)),
    (error: unknown) => error instanceof BudgetExhausted && error.limit === "work",
  );
});

/**
 * #1573: work a reader repeats (`WorkLedger.repeat`, a shared class's walk made once for every reader) counts to a
 * demand's allowance (`own`) and to its spender as a charge would, never to the total or a counter, so the allowance
 * never stops on it; inside a `shared` build to the spender alone, as that build's charges leave `own`; nothing apart
 * or after the stop.
 */
test("repeated work counts to the demand and its spender, never to the total, a counter or a shared build", () => {
  const work = new WorkLedger(10);
  work.spender = 1;
  work.charge("checks", 4);
  work.repeat(20);
  work.shared(() => work.repeat(5));
  work.apart(() => work.repeat(3));
  assert.deepEqual(
    { total: work.total, own: work.own, spent: work.spent(), counts: [...work.counts()] },
    { total: 4, own: 24, spent: [0, 29], counts: [["checks", 4]] },
  );
  work.stop("work");
  work.repeat(7);
  assert.deepEqual({ own: work.own, spent: work.spent() }, { own: 24, spent: [0, 29] });
});

/**
 * #1323: a generator's shared build (`sharedSteps`) counts its units, the demands it yields included, to the
 * total and not to the asker: its `own` stands where the build began, repeats included, until the build ends; one a
 * stop abandons suspended ends when the solver closes it (`closeShared`), as its end would have.
 */
test("a generator's shared build counts to the total, never to the asker, and ends where a stop abandons it (#1323)", () => {
  const work = new WorkLedger(1_000);
  work.charge("checks", 7);
  const steps = work.sharedSteps(
    (function* () {
      work.charge("checks", 5);
      work.repeat(20);
      yield 1;
      work.charge("checks", 3);
      return "done";
    })(),
  );
  steps.next();
  work.charge("checks", 2);
  assert.deepEqual({ total: work.total, own: work.own }, { total: 14, own: 7 });
  assert.deepEqual(steps.next(), { value: "done", done: true });
  assert.deepEqual({ total: work.total, own: work.own }, { total: 17, own: 7 });
  // (abandoned at its yield: the solver's stop closes it)
  const abandoned = work.sharedSteps(
    (function* () {
      work.charge("checks", 4);
      yield 1;
    })(),
  );
  abandoned.next();
  work.closeShared();
  work.charge("checks", 1);
  assert.deepEqual(
    { total: work.total, own: work.own, sharing: work.sharing },
    { total: 22, own: 8, sharing: false },
  );
});

/**
 * #2289: a shared build of structure (`sharedStructure`) counts its own steps to the total and not to the asker,
 * but what runs while it is suspended at a yield, the read it yielded, is the asker's, and so is a read it runs
 * `outside` its window: no demand runs inside it. A build abandoned at its yield leaves nothing open.
 */
test("a shared structure build counts its own steps to the total, and each read it yields to the asker (#2289)", () => {
  const work = new WorkLedger(1_000);
  work.charge("checks", 7);
  const steps = work.sharedStructure(
    (function* (): Generator<string, string, string> {
      work.charge("checks", 5);
      const answer = yield "read";
      work.charge("checks", 3);
      return answer;
    })(),
  );
  assert.deepEqual(steps.next(), { value: "read", done: false });
  assert.equal(work.sharing, false);
  // (the read the build yielded, run by its driver)
  work.charge("checks", 2);
  assert.deepEqual({ total: work.total, own: work.own }, { total: 14, own: 9 });
  assert.deepEqual(steps.next("answered"), { value: "answered", done: true });
  assert.deepEqual(
    { total: work.total, own: work.own, sharing: work.sharing },
    { total: 17, own: 9, sharing: false },
  );
  const abandoned = work.sharedStructure(
    (function* () {
      work.charge("checks", 4);
      yield "read";
    })(),
  );
  abandoned.next();
  work.charge("checks", 1);
  assert.deepEqual(
    { total: work.total, own: work.own, sharing: work.sharing },
    { total: 22, own: 10, sharing: false },
  );
  // (a read the build makes without yielding it, run `outside` its window: the asker's, as a yielded one is)
  const unyielded = work.sharedStructure(
    (function* (): Generator<never, number, never> {
      work.charge("checks", 2);
      return work.outside(() => {
        work.charge("checks", 3);
        return 1;
      });
    })(),
  );
  assert.deepEqual(unyielded.next(), { value: 1, done: true });
  assert.deepEqual(
    { total: work.total, own: work.own, sharing: work.sharing },
    { total: 27, own: 13, sharing: false },
  );
  // (and each step of a generator it runs through `outsideSteps`)
  const stepped = work.sharedStructure(
    (function* (): Generator<string, string, string> {
      work.charge("checks", 1);
      return yield* work.outsideSteps(
        (function* (): Generator<string, string, string> {
          work.charge("checks", 2);
          const answer = yield "inner";
          work.charge("checks", 4);
          return answer;
        })(),
      );
    })(),
  );
  assert.deepEqual(stepped.next(), { value: "inner", done: false });
  assert.deepEqual(stepped.next("done"), { value: "done", done: true });
  assert.deepEqual(
    { total: work.total, own: work.own, sharing: work.sharing },
    { total: 34, own: 19, sharing: false },
  );
});

/**
 * S3: the pipeline handles depth 10,000; the consumers of statements nested past the core's 256 are
 * checked when the script runs, every other statement proved as ever (admission still decides every place from every
 * store), an `else if` one level more: a check inside them is moved, an error outside stands, and one warning names the
 * deepest nesting's place.
 */
/** A candidate compile of `files` with a work limit (none: the default). */
function compiledWith(
  files: readonly { readonly path: string; readonly source: string }[],
  limit?: number,
) {
  return compileProjectWithBackend(
    files,
    { globals: ["hostValue"], ...(limit === undefined ? {} : { typeAnalysisWorkLimit: limit }) },
    CORE_BACKEND,
  );
}

/** What a refused compile shows: its diagnostics as `code path offset text`, and whether it planned. */
function refusalOf(result: ReturnType<typeof compiledWith>) {
  return {
    diagnostics: result.diagnostics.map(
      (diagnostic) =>
        `${diagnostic.code} ${diagnostic.path} ${diagnostic.span.start.offset} ${diagnostic.message}`,
    ),
    planned: result.plan !== null,
  };
}

/** The least work limit at which `files` compile on the candidate route, by bisection from a limit they pass. */
function leastLimit(files: readonly { readonly path: string; readonly source: string }[]): number {
  let [low, high] = [1, WORK_FLOOR];
  assert.ok(compiledWith(files, high).plan !== null, "the files compile within the floor");
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (compiledWith(files, middle).plan !== null) high = middle;
    else low = middle + 1;
  }
  return low;
}

const FUNCTION_REFUSAL =
  "This script is too costly to analyse; most of the work was in this function. Simplify it, or raise the analysis limit.";
const FILE_REFUSAL =
  "This script is too costly to analyse; most of the work was in this file. Simplify it, or raise the analysis limit.";

// two functions, the second with many more stores, each called once
const TWO_FUNCTIONS = `function light(n: integer) {\n  return n\n}\nfunction heavy(n: integer) {\n  let v0 = n\n${Array.from(
  { length: 39 },
  (_, i) => `  let v${i + 1} = v${i}\n`,
).join("")}  return v39\n}\nlet a = light(1)\nlet b = heavy(2)\nexit\n`;

test("a compile past its work limit is refused with one TSC012 at the heaviest function and no plan (#2801)", () => {
  // (the heavier function declared second and first: the heaviest, not the last that spent)
  const light = "function light(n: integer) {\n  return n\n}\n";
  const heavyFirst = TWO_FUNCTIONS.replace(light, "").replace(
    "let a = light(1)",
    `${light}let a = light(1)`,
  );
  for (const source of [TWO_FUNCTIONS, heavyFirst]) {
    const files = main(source);
    const least = leastLimit(files);
    // at the limit it compiles; below it, once the consumers' work has begun (which counts to its function), refused
    // there
    assert.ok(compiledWith(files, least).plan !== null);
    for (const limit of [least - 1, Math.floor(least / 2)])
      assert.deepEqual(
        refusalOf(compiledWith(files, limit)),
        {
          diagnostics: [`TSC012 main.tease ${source.indexOf("heavy")} ${FUNCTION_REFUSAL}`],
          planned: false,
        },
        `${limit} ${source === heavyFirst ? "heavy first" : "light first"}`,
      );
    // left out, the default limit: the same source compiles, and a later compile is not affected by the refused one
    assert.ok(compiledWith(files).plan !== null);
  }
});

test("a refusal names a file's top level at its start, the file whose top level spent the most (#2801)", () => {
  const files = [
    { path: "main.tease", source: 'goto "part.tease"\n' },
    {
      path: "part.tease",
      // (typed stores of host data: their checks' work counts to the file's top level, as copies' setup does not)
      source: `${Array.from({ length: 40 }, (_, i) => `let v${i}: integer = hostValue\n`).join("")}exit\n`,
    },
  ];
  assert.deepEqual(refusalOf(compiledWith(files, leastLimit(files) - 1)), {
    diagnostics: [`TSC012 part.tease 0 ${FILE_REFUSAL}`],
    planned: false,
  });
});

test("at every limit below a compile's least, it is refused with one TSC012 alone, also by a presentation check's late question (#2801)", () => {
  // (a `say` of a known value asks the analysis's known values after its outcome, #2801; in the project, the
  // second file's late question refuses with the first file's warning already found, which a refusal never reports)
  const projects = [
    main('let text = "hello"\nsay text\nexit\n'),
    [
      { path: "main.tease", source: 'let n: integer = hostValue\ngoto "part.tease"\n' },
      { path: "part.tease", source: 'let text = "hello"\nsay text\nexit\n' },
    ],
  ];
  for (const files of projects) {
    const least = leastLimit(files);
    assert.ok(compiledWith(files, least).plan !== null);
    // (the analysis alone spends less than the whole compile, so the limit at its spend is swept below: a question
    // after the finished analysis that passes the limit refuses the compile too)
    const analysis = files.length === 1 ? analyseCore(coreRequest(files, [])!).budget.total : null;
    if (analysis !== null)
      assert.ok(
        analysis < least,
        `the late question: the analysis's ${analysis} below the compile's ${least}`,
      );
    for (let limit = 1; limit < least; limit += 1) {
      const result = compiledWith(files, limit);
      assert.deepEqual(
        {
          codes: result.diagnostics.map((diagnostic) => diagnostic.code),
          planned: result.plan !== null,
        },
        { codes: ["TSC012"], planned: false },
        `${limit === analysis ? "the late question: " : ""}${files.length} ${limit} of ${least}`,
      );
    }
  }
});

/**
 * #7643: scripts whose route has a step after the analysis, or a further analysis, that a limit once left out in
 * silence or told as another refusal.
 */
const PUT = "function put(x, y) {\n  let v = x\n  v = y\n  say v, instant\n}\n";
const GUARDED = "function put(x, y) {\n  if y is integer { x = y }\n  say x, instant\n}\n";
const ANNOUNCE =
  "function announce(old, fresh) {\n  wait 1 ms\n  old = fresh\n  say old, instant\n}\n";
const TAGGED: readonly [string, string] = [
  'let wanted = 3\ngoto tagged "punishment" < wanted\n',
  '---\ntags: punishment: 2\n---\nsay "b", instant\nexit\n',
];
const AT_A_LIMIT: readonly (readonly [string, string, string?])[] = [
  ["the error of a call at a store", `${PUT}put(1, 2)\nput("p", "q")\nput(1, "q")\nexit\n`],
  [
    "a tested store's check, fed from outside",
    `${GUARDED}${Array.from({ length: 24 }, (_, i) => `put(${i % 2 === 0 ? i : '"p"'}, hostValue)\n`).join("")}exit\n`,
  ],
  [
    "a tested store's error beside a check from outside",
    `${GUARDED}put("o", hostValue)\nput("p", 3)\nexit\n`,
  ],
  [
    "the check of an outside object's parts",
    "let o = {v: 0}\nfunction put(x: object) {\n  o = x\n}\nput(hostValue)\nsay o.v, instant\nexit\n",
  ],
  [
    "a default's open field, which a poorer answer writes as null over the saved value",
    'let board = load("league", default: [{id: 1, points: null}, {id: 2}])\nsave board as "league"\nexit\n',
  ],
  ["a tagged goto's known value, asked after the plan", ...TAGGED],
  [
    "a check chosen at the store",
    `${ANNOUNCE}announce(0, hostValue)\nannounce("New", hostValue)\nexit\n`,
  ],
  [
    "an error at an object's own field `first`, which the dispatch without its table only warns of",
    'let a = {first: "x"}\nlet n: integer = a.first\nsay n, instant\nexit\n',
  ],
  [
    "a constant's error beside a refusal",
    'const o = { n: 1 }\no.n = 2\nspeaker vera { firstName: "Vera" }\nlet p = vera\np.firstName = "Ada"\nexit\n',
  ],
  [
    "a shared store's check, fed from outside",
    "let best = 0\nfunction record(score) {\n  best = score\n}\nrecord(3)\nrecord(hostValue)\nsay best, instant\nexit\n",
  ],
  [
    "a shared store's error, beside the check of another",
    'let last = null\nlet best = 0\nfunction record(score, name) {\n  best = score\n  last = name\n}\nrecord(3, "Ada")\nrecord(hostValue, 4)\nsay best, instant\nexit\n',
  ],
];

test("at every limit a script gives one TSC012 and no plan, or the answer it gives with room, in every mode (#7643)", () => {
  for (const [what, source, second] of AT_A_LIMIT)
    for (const mode of MODES) {
      const files = [
        ...main(source),
        ...(second === undefined ? [] : [{ path: "part.tease", source: second }]),
      ];
      const answer = (limit?: number): string => {
        const { plan, diagnostics } = inMode(mode, () =>
          compileProject(files, {
            globals: ["hostValue"],
            ...(limit === undefined ? {} : { typeAnalysisWorkLimit: limit }),
          }),
        );
        return plan === null && diagnostics.length === 1 && diagnostics[0]!.code === "TSC012"
          ? "TSC012"
          : JSON.stringify([plan, diagnostics]);
      };
      const whole = answer();
      assert.notEqual(whole, "TSC012", what);
      let [low, high] = [1, WORK_FLOOR];
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (answer(middle) === whole) high = middle;
        else low = middle + 1;
      }
      // (the limits just below hold what the last step gives; the others every earlier step's)
      const below = [
        ...Array.from({ length: 8 }, (_, i) => low - 1 - i),
        ...Array.from({ length: 40 }, (_, i) => Math.floor((low * i) / 40) + 1),
      ];
      for (const limit of below)
        assert.equal(
          answer(limit),
          "TSC012",
          `${what}: ${limit} of ${low} ${JSON.stringify(mode)}`,
        );
    }
});

test("the work limit is a positive whole number: anything else is refused before the compile (#2801)", () => {
  // (a host's JavaScript may pass any value: the text "10" comes untyped, as from JSON)
  const text: number = JSON.parse('"10"');
  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, text])
    for (const compile of [
      () => compileSource("exit\n", { typeAnalysisWorkLimit: limit }),
      () => compiledWith(main("exit\n"), limit),
    ])
      assert.throws(compile, RangeError, String(limit));
  // given, it is the analysis's allowance; left out, the default formula's
  const request = coreRequest(main("let a = 1\nexit\n"), [])!;
  assert.equal(
    analyseCore({ ...request, options: { ...request.options, typeAnalysisWorkLimit: 12_345 } })
      .budget.allowance,
    12_345,
  );
  assert.equal(analyseCore(request).budget.allowance, WORK_FLOOR);
});

test("statements nested past 256 levels refuse the compile, at the function or file that holds them (#2801)", () => {
  const nested = (depth: number) =>
    `let n = 1\n${"if true {\n".repeat(depth)}n = 2\n${"}\n".repeat(depth)}exit\n`;
  // 256 levels pass the analysis (the generated module's own bound, `TSC013`, then refuses them).
  const passed = compiledWith(main(nested(256)));
  assert.deepEqual(
    {
      errors: passed.diagnostics
        .filter(({ severity }) => severity === "error")
        .map(({ code }) => code),
      planned: passed.plan !== null,
    },
    { errors: ["TSC013"], planned: false },
  );
  assert.deepEqual(refusalOf(compiledWith(main(nested(257)))), {
    diagnostics: [
      "TSC012 main.tease 0 This script nests statements too deeply to analyse. Simplify it.",
    ],
    planned: false,
  });
  const inFunction = `function deep {\n${nested(257).replace("exit\n", "")}}\ndeep()\nexit\n`;
  assert.deepEqual(refusalOf(compiledWith(main(inFunction))), {
    diagnostics: [
      `TSC012 main.tease ${inFunction.indexOf("deep")} This script nests statements too deeply to analyse. Simplify it.`,
    ],
    planned: false,
  });
});

test("a list, a set or a saved value whose type nests 256 levels refuses the compile at it; 255 plan (#6874)", () => {
  const nest = (open: string, close: string, depth: number) =>
    `${open.repeat(depth)}1${close.repeat(depth)}`;
  const forms: readonly [(depth: number) => string, string][] = [
    [(depth) => `let value = ${nest("[", "]", depth)}\nsay "\${value.length}"\nexit\n`, "value"],
    [
      (depth) => `let value = ${nest("set[", "]", depth)}\nsay "\${value.length}"\nexit\n`,
      "value.length",
    ],
    [
      (depth) => `let nested = ${nest("{item: ", "}", depth)}\nsave nested as "deep"\nexit\n`,
      "save",
    ],
    // (an empty object's level is counted by the save's own walk alone, `savedTask`)
    [
      (depth) => `save ${"{f: ".repeat(depth - 1)}{}${"}".repeat(depth - 1)} as "copy"\nexit\n`,
      "save",
    ],
  ];
  for (const [form, at] of forms) {
    assert.notEqual(compiledWith(main(form(255))).plan, null, form(1));
    const deep = form(256);
    assert.deepEqual(refusalOf(compiledWith(main(deep))), {
      diagnostics: [
        `TSC012 main.tease ${deep.indexOf(at)} This script nests a type too deeply to analyse. Simplify it.`,
      ],
      planned: false,
    });
  }
});

test("a demand allowance, however small, stops no read and no decision: the analysis is the natural one (#2801)", () => {
  // (decisions of a property stored many times, and reads of it; before #2801 a demand allowance of 16 stopped them)
  const stores = Array.from(
    { length: 12 },
    (_, i) => `box.branch.branch.n = ${i + 2} + ${i + 3}\n`,
  ).join("");
  const source = `let box = {branch: {branch: {n: 1}}}\n${stores}box = {branch: {branch: {n: 4}}}\nrepeat box.branch.branch.n {}\nexit\n`;
  const request = requestOf(main(source));
  const natural = withWorkRecords(() => analyseCore(request));
  const small = withTestDemandAllowance(1, () => withWorkRecords(() => analyseCore(request)));
  assert.ok(
    natural.budget.decisions.some((decision) => decision.units > 1),
    "a decision of more than one unit",
  );
  assert.ok(
    natural.budget.demands!.some((read) => read.units > 1),
    "a read of more than one unit",
  );
  assert.equal(small.budget.exhausted, null);
  assert.ok(small.budget.decisions.every((decision) => !decision.stopped));
  assert.ok(small.budget.demands!.every((read) => !read.stopped));
  assert.deepEqual(small.diagnostics, natural.diagnostics);
  assert.equal(small.budget.total, natural.budget.total);
});

test("a read past its function's own former allowance runs on within the work limit (#2801)", () => {
  // a function of a few nodes reads a list of many stores: before #2801 its read stopped at 256 × its nodes
  const source = `let items = [0]\n${Array.from({ length: 256 }, (_, i) => `items.add(${i})\n`).join("")}function first {\n  return items[0]\n}\nlet f = first()\nexit\n`;
  const answers = withWorkRecords(() => analyseCore(requestOf(main(source))));
  assert.equal(answers.budget.exhausted, null);
  assert.ok(answers.budget.demands!.every((read) => !read.stopped));
  assert.ok(
    answers.budget.demands!.some((read) => read.units > read.allowance),
    "some read spends more than its former allowance",
  );
});

test("a cycle of calls passing host data on is resolved once: its checks grow with the program (#1364)", () => {
  const cycles: Record<string, (k: number) => string> = {
    "two successors, read once": (k) =>
      [
        ...Array.from(
          { length: k },
          (_, i) =>
            `function f${i}(n) {\n  if n > 1 {\n    return f${(i + 1) % k}(n - 1)\n  }\n  if n > 0 {\n    return f${(i + 2) % k}(n - 2)\n  }\n  return hostValue\n}`,
        ),
        "repeat f0(3) {}",
      ].join("\n"),
    "a two-way ring, read at each": (k) =>
      [
        ...Array.from(
          { length: k },
          (_, i) =>
            `function f${i}(n) {\n  if n > 1 {\n    return f${(i + 1) % k}(n - 1)\n  }\n  if n > 0 {\n    return f${(i + k - 1) % k}(n - 1)\n  }\n  return hostValue\n}`,
        ),
        ...Array.from({ length: k }, (_, i) => `repeat f${i}(3) {}`),
      ].join("\n"),
  };
  const steep: string[] = [];
  for (const [name, cycle] of Object.entries(cycles))
    for (const reversed of [false, true]) {
      const [small, large] = [6, 12].map((k) => {
        const request = requestOf(main(cycle(k)));
        const { budget } = analysed(request, reversed);
        assert.equal(budget.exhausted, null, `${name} at ${k}`);
        return { nodes: budget.counts.get("syntaxNodes")!, checks: budget.counts.get("checks")! };
      });
      const doubling = (before: number, after: number) =>
        (2 * (after / before)) / (large!.nodes / small!.nodes);
      const where = `${name}${reversed ? " reversed" : ""}`;
      if (doubling(small!.checks, large!.checks) > 2.15)
        steep.push(`${where} checks: ${small!.checks} -> ${large!.checks}`);
    }
  assert.deepEqual(steep, []);
});

/**
 * #1364: a component answers every member with what the whole component reaches. Here a weighted list's element of
 * `hostValue` carries host data into a cycle of three calls. Its argument is no carrier operand, so no landing names
 * its host data, and each read of the cycle owes the boundary check at its consumer. A component closed before its
 * root, as when a closed child's low number is not passed up, answers `b` and `c` without it, in source order.
 */
test("every read of a cycle of calls holding host data no landing names owes its boundary check (#1364)", () => {
  const request = coreRequest(
    main(
      'function a(n) {\n  if n > 0 { return b(n - 1) }\n  return randomWeighted(hostValue, weight: "w")\n}\nfunction b(n) { return c(n) }\nfunction c(n) { return a(n) }\nrepeat a(3) {}\nrepeat b(3) {}\nrepeat c(3) {}\nexit',
    ),
    ["hostValue"],
  );
  assert.ok(request !== null, "the files parse and resolve");
  const boundaries = (mode: (typeof MODES)[number]): string[] =>
    inMode(mode, () => analyseCore(request))
      .checks.filter((check) => check.boundary && check.target.endsWith(".result"))
      .map((check) => check.on);
  for (const mode of MODES)
    assert.deepEqual(
      boundaries(mode),
      ["a", "b", "c"].map((name) => `validate external data ${name}.result`),
      JSON.stringify(mode),
    );
});

/**
 * #1710 (a charge where work grows with the input): two consumer debits, each its site's own work, one
 * per site it serves, observed at the site (`chargesBySite`), not as a total. A count's operand check (`consume`, which
 * `integerOnly` calls) charges one `checks` unit for each count it checks, before it reads the count's items: `repeat []`
 * once, twice, three times. The expected-site question (`expectedTask`, which a fix's code form asks of the site its
 * value lands at) charges one for each site it answers, before it walks that site's consumers, and none for a site it
 * has answered: in `say true - 1`, the operand `true` and the operation it lands in, each once. Each source holds its own error or warning, so its message asks.
 */
test("a count's check and an expected site's question each charge their own site once (#1710)", () => {
  const checks = (source: string, site: string): number => {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, source);
    const { bySite } = chargesBySite("checks", () => {
      const answers = analyseCore(request);
      const text = messageSource([source], answers.diagnostics);
      for (const diagnostic of answers.diagnostics) coreMessage(diagnostic, text);
    });
    return bySite.get(site) ?? 0;
  };
  for (const k of [1, 2, 3])
    assert.equal(checks(`${"repeat [] {}\n".repeat(k)}exit\n`, "consume"), k, `${k} counts`);
  assert.equal(checks("say true - 1\nexit\n", "expectedTask"), 2);
});

/**
 * #4719: an add on a value no name holds walks from its receiver to the literal at its root (`receivers`), one charged
 * index step per projection and the add's own target: a chain below a literal is as long as its source. The final
 * review's witness, 11 adds on 19 property and index links, crossed with a short one.
 */
test("a temporary add's receiver walk charges each projection to its root (#4719)", () => {
  for (const [width, depth] of [
    [11, 19],
    [2, 3],
  ] as const) {
    const links = Array.from({ length: depth }, (_, i) => (i % 2 === 0 ? ".k" : "[0]"));
    const literal = links.reduceRight(
      (value, step) => (step === "[0]" ? `[${value}]` : `{ k: ${value} }`),
      "[9]",
    );
    const source = `(${literal})${links.join("")}.add(4)\n`.repeat(width) + "exit\n";
    const { result, bySite } = chargesBySite("indexSteps", () => compiledWith(main(source)));
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => diagnostic.code),
      Array.from({ length: width }, () => "TSV067"),
    );
    assert.equal(bySite.get("receivers"), width * (depth + 1), `${width} × ${depth}`);
  }
});

/**
 * #4321: the site index of an analysis's diagnostics (`diagnosticSites`) charges its build, a unit per diagnostic, and
 * each question it answers; a compile error's own site holds it, its ends included (`changedCopies`' question), and a
 * shorter site sharing the error's start holds only its start (`operandErrors`' question, #4729).
 */
test("the diagnostics' site index charges its build and each question it answers (#4321)", () => {
  const source =
    'let a: integer = "a"\nsay hostValue + 1\nsay hostValue + 2\nsay hostValue + 3\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const answers = analyseCore(request);
  const error = answers.diagnostics.find((diagnostic) => diagnostic.class === "compile-error")!;
  assert.ok(answers.diagnostics.length >= 4, "warnings beside the error");
  let before = answers.work.total;
  const sites = diagnosticSites(answers);
  assert.ok(answers.work.total - before >= answers.diagnostics.length, "the build");
  const shorter = { ...error.site, end: error.site.end - 1 };
  for (const ask of [
    () => assert.equal(sites.erredWithin(error.site), true),
    () => assert.equal(sites.erredStartingWithin(shorter), true),
    () => sites.at(error.site),
  ]) {
    before = answers.work.total;
    ask();
    assert.ok(answers.work.total > before, "a question");
  }
  assert.equal(sites.erredWithin(shorter), false);
});
