// The answer-pair helper's comparison (`tests/helpers/type-core-answer-pairs.ts`): every key of a real answer's
// diagnostics and plan checks is compared whole. Aligned fixtures also reject undecided shapes and raw coordinates.

import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import {
  alignedCalls,
  alignedDifferences,
  answer,
  changes,
  differences,
  MAIN,
  RECORD_KEYS,
  rejects,
  shapeOf,
  shown,
  sideDifferences,
  spanIn,
  type Answer,
  type Answered,
  type Check,
  type Item,
  type RecordKind,
  type Refused,
} from "../../helpers/type-core-answer-pairs.js";
import { refusedExpression } from "../../helpers/type-core/refused-marker.js";

const GLOBALS = { globals: ["hostValue", "hostOther", "hostInit"] };
// (a receiver's warning, a store's `typeCheck` with its place, a part check, and a second file's diagnostic and check)
const lines = (seed: string): string =>
  [
    "let s = hostValue.toISO()",
    "s = hostOther",
    `let seed: integer = ${seed}`,
    "let copy = hostInit",
    "copy.open = seed",
    "copy = hostOther",
    'call "other.tease"',
    "exit",
    "",
  ].join("\n");
const METHOD = lines("getAbsoluteDateTime().toSeconds()");
const OTHER = {
  path: "other.tease",
  source: 'let o: integer = hostOther\nsay "${o}"\nend\n',
};

type Files = readonly { readonly path: string; readonly source: string }[];
const filesOf = (source: string, other: Files = [OTHER]): Files => [
  { path: MAIN, source },
  ...other,
];
const compile = (files: Files) => compileProjectWithBackend(files, GLOBALS, CORE_BACKEND);
const RESULT = compile(filesOf(METHOD));
/** A result whose warning records the gate the route plans past (`runCheck`, #5691). */
const RUN_CHECKED = compile(
  filesOf('if hostValue is dict {\n  say "${hostValue.keys.length}"\n}\nexit\n', []),
);
const real = (
  source: string,
  other: Files = [OTHER],
  result = compile(filesOf(source, other)),
): Required<Answered> => {
  const side = answer(() => result, filesOf(source, other), true);
  assert.ok(!("refused" in side) && side.checks !== undefined, source);
  return { ...side, checks: side.checks };
};
const ACTUAL = real(METHOD, [OTHER], RESULT);
const withItem = (index: number, item: Item): Answer => ({
  ...ACTUAL,
  items: ACTUAL.items.map((each, at) => (at === index ? item : each)),
});
const withCheck = (index: number, check: Check): Answer => ({
  ...ACTUAL,
  checks: ACTUAL.checks.map((each, at) => (at === index ? check : each)),
});
const rejected = (plant: Answer): boolean => sideDifferences("candidate", ACTUAL, plant).length > 0;
const FIXTURE = alignedCalls(lines("C"), "round(2.5)", "getAbsoluteDateTime().toSeconds()");
const PLANS = { plan: true, items: [] };

// (a source the route refuses: the marker)
const REFUSED_SOURCE = `let r = ${refusedExpression()}\nexit\n`;
const thrown = (): CandidateOutsideSlice => {
  try {
    compile(filesOf(REFUSED_SOURCE));
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return error;
    throw error;
  }
  assert.fail(REFUSED_SOURCE);
};
/** The route's refusal of `REFUSED_SOURCE`, as it throws it. */
const THROWN = thrown();
/** The answer of a refusal with `REFUSED_SOURCE`'s fields, after `plant` changes a fresh copy of its error. */
const refusal = (plant = (error: CandidateOutsideSlice) => error): Answer =>
  answer(
    () => {
      throw plant(new CandidateOutsideSlice(THROWN.path, { ...THROWN.site }, THROWN.what));
    },
    filesOf(REFUSED_SOURCE),
    true,
  );
// (a diagnostic whose line and column disagree with its offset, and a refusal whose file index disagrees with its path)
const flagged = answer(
  () => ({
    ...RESULT,
    diagnostics: RESULT.diagnostics.map((each, index) =>
      index === 0
        ? {
            ...each,
            span: { ...each.span, end: { ...each.span.end, line: each.span.end.line + 1 } },
          }
        : each,
    ),
  }),
  filesOf(METHOD),
  true,
);
assert.ok(!("refused" in flagged));
const FLAGGED = flagged;
const REFUSED = answer(
  () => {
    throw THROWN;
  },
  filesOf(REFUSED_SOURCE),
  true,
);
const MISLAID = refusal(
  (error) => new CandidateOutsideSlice(error.path, { ...error.site, file: 1 }, error.what),
);
const keys = (records: readonly object[]) => new Set(records.flatMap((each) => Object.keys(each)));
const listed = (kind: RecordKind) =>
  new Set<string>([
    ...Object.keys(RECORD_KEYS[kind].written),
    ...Object.keys(RECORD_KEYS[kind].optional),
  ]);
type Listed<K extends RecordKind> =
  keyof (typeof RECORD_KEYS)[K]["written"] | keyof (typeof RECORD_KEYS)[K]["optional"];

test("each record kind's key list is the keys its producer writes, in both files", () => {
  // (each key of the helper's own record types is listed: the lists' other direction is their `satisfies`)
  const unlisted: [
    Exclude<keyof Answered, Listed<"answered">>,
    Exclude<keyof Item, Listed<"item">>,
    Exclude<keyof Refused, Listed<"refused">>,
    Exclude<keyof Check, Listed<"check">>,
  ] extends [never, never, never, never]
    ? true
    : false = true;
  assert.ok(unlisted);
  assert.ok(!("refused" in FLAGGED) && "refused" in REFUSED && "refused" in MISLAID);
  const error = THROWN;
  const samples: readonly [RecordKind, readonly object[]][] = [
    ["result", [RESULT]],
    ["diagnostic", [...RESULT.diagnostics, ...RUN_CHECKED.diagnostics]],
    ["span", RESULT.diagnostics.map((each) => each.span)],
    ["position", RESULT.diagnostics.flatMap((each) => [each.span.start, each.span.end])],
    ["error", [error]],
    ["site", [error.site]],
    ["answered", [ACTUAL, FLAGGED]],
    ["item", FLAGGED.items],
    ["refused", [REFUSED, MISLAID]],
    ["check", ACTUAL.checks],
  ];
  assert.deepEqual(new Set(samples.map(([kind]) => kind)), new Set(Object.keys(RECORD_KEYS)));
  for (const [kind, records] of samples) {
    assert.deepEqual(keys(records), listed(kind), kind);
    for (const record of records) assert.deepEqual(shapeOf(record, kind), [], kind);
  }
  assert.deepEqual(new Set(ACTUAL.checks.map((check) => check.path)), new Set([MAIN, OTHER.path]));
  assert.deepEqual(new Set(ACTUAL.items.map((item) => item.file)), new Set([MAIN, OTHER.path]));
});

/**
 * How `variant` differs from `record` by one key: `changed`, `left out` or `added`, with the key; `other` where it
 * differs otherwise.
 */
function oneKey<R extends object, V extends object>(record: R, variant: V): string {
  const before = new Map(Object.entries(record));
  const after = new Map(Object.entries(variant));
  const differing = [...new Set([...before.keys(), ...after.keys()])].filter(
    (key) =>
      !after.has(key) || !before.has(key) || !isDeepStrictEqual(before.get(key), after.get(key)),
  );
  if (differing.length !== 1) return "other";
  const key = differing[0]!;
  return `${!after.has(key) ? "left out" : !before.has(key) ? "added" : "changed"} ${key}`;
}

test("changes plants each key of each record by its rule: a key it has changed and left out, one it lacks added", () => {
  const named = <R extends object>(record: R, kind: RecordKind): string[] =>
    [
      ...[...listed(kind)].flatMap((key) =>
        Object.hasOwn(record, key)
          ? [`changed ${key}`, `left out ${key}`]
          : kind === "answered"
            ? []
            : [`added ${key}`],
      ),
      "added outside",
    ].sort();
  // (an answer whose collected check list is empty: no plan)
  const unplanned = real('let n: integer = "x"\nexit\n');
  assert.deepEqual(unplanned.checks, []);
  for (const side of [ACTUAL, FLAGGED, answer(() => RESULT, filesOf(METHOD)), unplanned]) {
    assert.ok(!("refused" in side));
    const plants = changes(side).flatMap((each) => ("refused" in each ? [] : [each]));
    const root = plants.filter(
      (each) =>
        (!Array.isArray(each.items) || each.items === side.items) &&
        (!Array.isArray(each.checks) || each.checks === side.checks),
    );
    assert.deepEqual(root.map((each) => oneKey(side, each)).sort(), named(side, "answered"));
    for (const field of ["items", "checks"] as const) {
      const records: readonly (Item | Check)[] = side[field] ?? [];
      const other = field === "items" ? "checks" : "items";
      // (the list's own operations: each entry left out once and repeated once, an empty collected list given one)
      const multiset = (list: readonly unknown[]) => list.map((each) => shown(each)).sort();
      const same = (list: readonly unknown[], wanted: readonly unknown[]) =>
        isDeepStrictEqual(multiset(list), multiset(wanted));
      const occurrences = plants.flatMap((each): string[] => {
        const list: unknown = each[field];
        if (!Array.isArray(list) || each[other] !== side[other] || list.length === records.length)
          return [];
        if (records.length === 0) return [list.length === 1 ? "added" : "other"];
        const at = records.findIndex((_, index) => same(list, records.toSpliced(index, 1)));
        const again = records.findIndex((record) => same(list, [...records, record]));
        return [at !== -1 ? `left out ${at}` : again !== -1 ? `repeated ${again}` : "other"];
      });
      assert.deepEqual(
        occurrences.sort(),
        (side[field] === undefined
          ? []
          : records.length === 0
            ? ["added"]
            : records.flatMap((_, index) => [`left out ${index}`, `repeated ${index}`])
        ).sort(),
        `${field} of ${shown(side)}`,
      );
      for (const [index, record] of records.entries()) {
        const variants = plants.flatMap((each): object[] => {
          const list = each[field];
          return Array.isArray(list) &&
            list.length === records.length &&
            each[other] === side[other] &&
            list.every((value: unknown, at) => at === index || value === records[at]) &&
            list[index] !== record
            ? [list[index]!]
            : [];
        });
        assert.deepEqual(
          variants.map((each) => oneKey(record, each)).sort(),
          named(record, field === "items" ? "item" : "check"),
          JSON.stringify(record),
        );
      }
    }
  }
  for (const side of [REFUSED, MISLAID]) {
    assert.ok("refused" in side);
    const variants = changes(side).filter((each) => oneKey(side, each) !== "other");
    assert.deepEqual(variants.map((each) => oneKey(side, each)).sort(), named(side, "refused"));
  }
  // (each present optional key in the sample, and each absent one)
  for (const [kind, records] of [
    ["item", FLAGGED.items],
    ["check", ACTUAL.checks],
    ["refused", [REFUSED, MISLAID]],
  ] as const)
    for (const key of Object.keys(RECORD_KEYS[kind].optional))
      assert.deepEqual(
        new Set(records.map((record) => key in record)),
        new Set([true, false]),
        `${kind} ${key}`,
      );
});

test("each entry refuses a record outside its kind's shape: a new kind, a key outside its list", () => {
  const compare = (actual: unknown, expected: Answer = ACTUAL): string[] =>
    sideDifferences("candidate", expected, negativeAnswer(actual));
  for (const [label, actual] of [
    ["a new kind", { verdict: "plan" }],
    ["a key outside the answer's list", { ...ACTUAL, kind: "future-answer" }],
    ["a refusal's key held as undefined", { ...REFUSED, future: undefined }],
  ] as const)
    assert.notDeepEqual(compare(actual), [], label);
  assert.notDeepEqual(
    compare(ACTUAL, negativeAnswer({ ...ACTUAL, kind: "future-answer" })),
    [],
    "a stated key outside the list",
  );
  // (a check's field that holds no check, stated and compiled alike, so that only the shape tells it)
  const checkedAs = (field: string) => ({
    ...ACTUAL,
    checks: [{ ...ACTUAL.checks[0]!, field }, ...ACTUAL.checks.slice(1)],
  });
  const unchecked = checkedAs("span");
  assert.deepEqual(compare(unchecked, negativeAnswer(unchecked)), [
    "candidate: stated check: field holds 'span', not check field",
    "candidate: check: field holds 'span', not check field",
  ]);
  // (a literal cell's check, #4695)
  const cell = checkedAs("cellCheck");
  assert.deepEqual(compare(cell, negativeAnswer(cell)), []);
  // (what a stated record may leave out: a place's file in `main.tease`, the checks)
  assert.ok("refused" in REFUSED);
  const { file: _file, ...unfiled } = REFUSED;
  assert.deepEqual(compare(REFUSED, unfiled), []);
  assert.deepEqual(compare(ACTUAL, { plan: ACTUAL.plan, items: ACTUAL.items }), []);
  // (the aligned entry)
  const control = real(FIXTURE.control);
  const method = real(FIXTURE.method);
  assert.throws(
    () =>
      alignedDifferences(
        FIXTURE,
        [OTHER],
        { control: PLANS, method: PLANS },
        {
          control: negativeAnswer({ ...control, kind: "x" }),
          method: negativeAnswer({ ...method, kind: "x" }),
        },
      ),
    /undecided record key kind/,
  );
  // (`answer`'s entry takes projects whose paths are unique package paths, the files the compiler keeps: a path that is
  // none, and a path given twice, each refused before any compile)
  for (const [label, files] of [
    ["a path that is no package path", [{ path: "a.txt", source: "" }]],
    [
      "a path given twice",
      [
        { path: MAIN, source: "" },
        { path: MAIN, source: "" },
      ],
    ],
  ] as const)
    assert.throws(
      () => answer(() => assert.fail(`${label}: compiled`), files),
      /a project path the helper does not take/,
      label,
    );
  // (a diagnostic of no loaded script file, on both routes: a project without `main.tease`, and an image whose tags the
  // host could not read beside each source of an aligned pair)
  const image = {
    ...GLOBALS,
    images: [{ path: "photo.jpg", keywords: [], tagsProblem: "The tags could not be read." }],
  };
  for (const [files, options, named] of [
    [[{ path: "sub/a.tease", source: "function a {}\n" }], GLOBALS, /TSC009 at main\.tease/],
    [filesOf(FIXTURE.control, []), image, /TST007 at photo\.jpg/],
    [filesOf(FIXTURE.method, []), image, /TST007 at photo\.jpg/],
  ] as const)
    for (const route of [
      () => compileProject(files, options),
      () => compileProjectWithBackend(files, options, CORE_BACKEND),
    ])
      assert.throws(
        () => answer(route, files),
        (error: unknown) =>
          error instanceof assert.AssertionError &&
          /a diagnostic the helper does not take/.test(error.message) &&
          named.test(error.message),
      );
  // (`answer`'s entry: the compiler's result, its diagnostics and the refusal error, before it reads them)
  const { plan: _plan, ...noPlan } = RESULT;
  assert.throws(
    () => answer(() => negativeRecord<typeof RESULT>(noPlan), filesOf(METHOD)),
    /missing record key plan/,
  );
  const error = THROWN;
  for (const [label, plant] of [
    [
      "error",
      Object.assign(new CandidateOutsideSlice(error.path, error.site, error.what), { future: 0 }),
    ],
    [
      "site",
      new CandidateOutsideSlice(
        error.path,
        // EVIDENCE: invariant: a negative test site adds an unknown field.
        { ...error.site, future: 0 } as typeof error.site,
        error.what,
      ),
    ],
  ] as const)
    assert.throws(
      () =>
        answer(() => {
          throw plant;
        }, filesOf(REFUSED_SOURCE)),
      /undecided record key future/,
      label,
    );
});

test("a row's sides differ by a side whose answer changes, one left out and one no row states", () => {
  const sides = { today: ACTUAL, candidate: ACTUAL };
  assert.deepEqual(differences(sides, sides), []);
  for (const name of Object.keys(sides))
    assert.ok(
      differences(sides, { ...sides, [name]: REFUSED }).some((d) => d.startsWith(`${name}: `)),
      name,
    );
  assert.deepEqual(differences(sides, { today: ACTUAL }), ["candidate: no answer"]);
  assert.deepEqual(differences(sides, { ...sides, other: ACTUAL }), [
    "other: an answer no row states",
  ]);
});

test("the comparison rejects a wrong value in each key of a diagnostic and of a check", () => {
  for (const change of changes(ACTUAL)) assert.ok(rejected(change), JSON.stringify(change));
  // (a store's checked place named as another value, a part check's path as another part)
  const store = ACTUAL.checks.findIndex((check) => check.place === "'s'");
  assert.ok(rejected(withCheck(store, { ...ACTUAL.checks[store]!, place: "'hostValue'" })));
  const part = ACTUAL.checks.findIndex((check) => check.part === ".open");
  assert.ok(rejected(withCheck(part, { ...ACTUAL.checks[part]!, part: ".wrong" })));
  // (a receiver's warning naming another value, and another sentence at its place)
  const warning = ACTUAL.items.findIndex((item) =>
    item.sentence.includes("'hostValue' may not have"),
  );
  const item = ACTUAL.items[warning]!;
  assert.ok(
    rejected(
      withItem(warning, {
        ...item,
        sentence: item.sentence.replaceAll("'hostValue'", "'hostOther'"),
      }),
    ),
  );
  assert.ok(rejected(withItem(warning, { ...item, sentence: "'p' may be null here." })));
});

test("aligned fixtures catch changed checks, closed keys and undeclared source shapes", () => {
  const control = real(FIXTURE.control);
  const method = real(FIXTURE.method);
  const compare = (changed: Answer = method, unchanged: Answer = control) =>
    alignedDifferences(
      FIXTURE,
      [OTHER],
      { control: PLANS, method: PLANS },
      { control: unchanged, method: changed },
    );
  assert.deepEqual(compare(), []);
  const changeCheck = (key: "place" | "part" | "path" | "offset") => {
    const check = method.checks.find((each) =>
      key === "offset" ? each.path === OTHER.path : each.part === ".open",
    )!;
    assert.ok(check !== undefined);
    const changed = {
      ...method,
      checks: method.checks.map((each) =>
        each === check
          ? {
              ...each,
              [key]: {
                place: "'wrong'",
                part: ".wrong",
                path: OTHER.path,
                offset: check.offset! + 1,
              }[key],
            }
          : each,
      ),
    };
    if (key === "path") assert.throws(() => compare(changed));
    else assert.notDeepEqual(compare(changed), [], key);
  };
  for (const key of ["place", "part", "path", "offset"] as const) changeCheck(key);
  const extra = { ...method.checks[0]!, undecided: 0 };
  assert.throws(() => compare({ ...method, checks: [extra] }), /undecided record key/);
  const newAnswer = { ...method, future: true };
  assert.throws(() => compare(newAnswer), /undecided record key/);
  // (the same check inside the call on both sides, which a comparison of the two answers alone accepts)
  const { start, end } = FIXTURE.at;
  const inside = {
    ...method.checks.find((each) => each.path === MAIN)!,
    line: FIXTURE.method.slice(0, start).split("\n").length,
    offset: start + 1,
    end: end - 1,
  };
  assert.throws(
    () =>
      compare(
        { ...method, checks: [...method.checks, inside] },
        { ...control, checks: [...control.checks, inside] },
      ),
    /undeclared check inside/,
  );
  assert.throws(() =>
    alignedCalls(lines("C") + "C", "round(2.5)", "getAbsoluteDateTime().toSeconds()"),
  );
  assert.throws(() =>
    alignedCalls(lines("C"), "round(\n2.5)", "getAbsoluteDateTime().toSeconds()"),
  );
  // (one side without a plan, either side: its diagnostics compare, the lone planning side's checks are admitted by
  // kind but not paired, so a well-formed changed check is the named residual and a `null` in its text is refused)
  for (const [control, method] of [
    ["getDate().toSeconds()", "getAbsoluteDateTime().toSeconds()"],
    ["round(2.5)", "getDate().toSeconds()"],
  ] as const) {
    const pair = alignedCalls(lines("C"), control, method);
    const lone = control === "round(2.5)" ? "method" : "control";
    const planning = lone === "method" ? "control" : "method";
    const answers = { control: real(pair.control), method: real(pair.method) };
    const error: Item = {
      file: MAIN,
      severity: "error",
      code: "TSV043",
      ...pair.at,
      sentence: `A date has no method 'toSeconds', so '${pair[lone].slice(pair.at.start, pair.at.end)}' cannot be used.`,
    };
    const stated =
      lone === "control"
        ? { control: { plan: false, items: [error] }, method: PLANS }
        : { control: PLANS, method: { plan: false, items: [error] } };
    const checks = answers[planning].checks;
    const index = checks.findIndex(
      (check) => check.path === OTHER.path && check.part === undefined,
    );
    assert.ok(index !== -1);
    const compare = (
      change: Partial<
        Record<"type" | "place" | "part" | "path" | "line" | "offset" | "end", string | null>
      >,
    ) =>
      alignedDifferences(pair, [OTHER], stated, {
        ...answers,
        [planning]: negativeAnswer({
          ...answers[planning],
          checks: checks.map((check, at) => (at === index ? { ...check, ...change } : check)),
        }),
      });
    assert.deepEqual(compare({}), []);
    for (const change of [{ type: null }, { place: null }, { part: null }])
      assert.throws(() => compare(change), /holds null/, `${planning} ${JSON.stringify(change)}`);
    // (a check's source location is whole or `null` whole: `planCheckList` writes all four or none)
    for (const change of [{ path: null }, { line: null }, { offset: null }, { end: null }])
      assert.throws(
        () => compare(change),
        /not null together/,
        `${planning} ${JSON.stringify(change)}`,
      );
    assert.deepEqual(compare({ type: "string" }), []);
  }
  // (a changed prefix or suffix of the same length, so that no line or offset check refuses it first)
  for (const changed of [
    { ...FIXTURE, method: "x" + FIXTURE.method.slice(1) },
    { ...FIXTURE, method: FIXTURE.method.slice(0, -1) + "x" },
  ])
    assert.throws(() =>
      alignedDifferences(changed, [OTHER], { control: PLANS, method: PLANS }, { control, method }),
    );
});

test("the comparison reads each raw diagnostic, a field changed on one side, a coordinate or key on both", () => {
  type Diagnostic = ReturnType<typeof compile>["diagnostics"][number];
  const results = {
    control: compile(filesOf(FIXTURE.control)),
    method: compile(filesOf(FIXTURE.method)),
  };
  const planted = (plant: (d: Diagnostic) => Diagnostic, both: boolean) => {
    const side = (name: "control" | "method") => {
      const result = results[name];
      const changed = name === "method" || both;
      return real(FIXTURE[name], [OTHER], {
        ...result,
        diagnostics: result.diagnostics.map((each) =>
          changed && each.path === MAIN && each.code === "TSV043" ? plant(each) : each,
        ),
      });
    };
    return () =>
      alignedDifferences(
        FIXTURE,
        [OTHER],
        { control: PLANS, method: PLANS },
        { control: side("control"), method: side("method") },
      );
  };
  // (the warnings at `hostValue.toISO()` and `copy.open`, on both sides)
  assert.equal(
    RESULT.diagnostics.filter((each) => each.path === MAIN && each.code === "TSV043").length,
    2,
  );
  assert.deepEqual(planted((d) => d, true)(), []);
  const fields: readonly ((d: Diagnostic) => Diagnostic)[] = [
    (d) => ({ ...d, severity: "error" }),
    (d) => ({ ...d, code: "TSV041" }),
    (d) => ({ ...d, path: OTHER.path }),
    (d) => ({ ...d, message: d.message.replaceAll("hostValue", "hostOther") }),
  ];
  for (const [index, plant] of fields.entries())
    rejects(planted(plant, false), `field plant ${index}`);
  const raw: readonly ((d: Diagnostic) => Diagnostic)[] = [
    (d) => ({ ...d, foreign: true }),
    (d) => ({ ...d, span: { ...d.span, foreign: true } }),
    ...(["start", "end"] as const).flatMap((end) =>
      (["line", "column", "offset", "foreign"] as const).map((key) => (d: Diagnostic) => ({
        ...d,
        span: {
          ...d.span,
          [end]: { ...d.span[end], [key]: key === "foreign" ? 0 : d.span[end][key] + 1 },
        },
      })),
    ),
  ];
  for (const [index, plant] of raw.entries())
    assert.throws(
      planted(plant, true),
      /undecided record key|missing record key|raw disagreement/,
      `raw plant ${index}`,
    );
});

test("quotes of other calls of the control's text survive, in another file too, and a quote naming the method fails", () => {
  const control = "round(2.5)";
  const method = "getAbsoluteDateTime().toSeconds()";
  const other = [
    { path: OTHER.path, source: 'function other {\n  let s = round(2.5)\n  s = "bad"\n}\n' },
  ];
  const template = [
    "let earlier = round(2.5)",
    'earlier = "bad"',
    "let s = C",
    's = "bad"',
    "let later = round(2.5)",
    'later = "bad"',
    "exit",
    "",
  ].join("\n");
  const fixture = alignedCalls(template, control, method);
  const misfit = (call: string): Item => ({
    file: MAIN,
    severity: "error",
    code: "TSV041",
    ...spanIn(fixture.method, 's = «"bad"»'),
    sentence: `'s' holds a whole number (integer) since line 3, so it cannot take text (string). To allow both, declare it as 'let s: integer | string = ${call}'.`,
  });
  const answers = { control: real(fixture.control, other), method: real(fixture.method, other) };
  const compare = (changed = answers.method) =>
    alignedDifferences(
      fixture,
      other,
      {
        control: {
          plan: false,
          items: [misfit(fixture.control.slice(fixture.at.start, fixture.at.end))],
        },
        method: { plan: false, items: [misfit(method)] },
      },
      { ...answers, method: changed },
    );
  assert.deepEqual(compare(), []);
  const quoted = answers.method.items.filter((item) => item.sentence.includes(control));
  assert.deepEqual(
    quoted.map((item) => [item.file, item.sentence.match(/^'(\w+)'/)?.[1]]),
    [
      [MAIN, "earlier"],
      [MAIN, "later"],
      [OTHER.path, "s"],
    ],
  );
  for (const item of quoted) {
    const mutate = (sentence: string) => () =>
      compare({
        ...answers.method,
        items: answers.method.items.map((each) => (each === item ? { ...each, sentence } : each)),
      });
    rejects(mutate(item.sentence.replace(control, method)), `wrong call: ${item.sentence}`);
    rejects(
      mutate(
        item.sentence.replace(/declare it as .+$/, "declare it with the type 'integer | string'."),
      ),
      `wrong fix: ${item.sentence}`,
    );
  }
});

test("a stated record is used once, a side without a plan has no checks, and nothing undeclared stands inside the call", () => {
  const template = [
    "let p: absoluteDateTime? = getAbsoluteDateTime()",
    "if hostOther is string { p = null }",
    'if C { say "y" }',
    "exit",
    "",
  ].join("\n");
  const fixture = alignedCalls(template, "round(2.5)", "p.toSeconds()");
  const at = fixture.at;
  const condition = (side: "control" | "method"): Item => ({
    file: MAIN,
    severity: "error",
    code: "TSV043",
    ...at,
    sentence: `A condition must be true or false (boolean), but '${fixture[side].slice(at.start, at.end)}' is a whole number (integer). Compare it instead.`,
  });
  // (V30 §13: a `T?` with `null` on a way, unchecked; the same code and span as the condition's error)
  const receiver: Item = {
    file: MAIN,
    severity: "error",
    code: "TSV043",
    ...at,
    sentence:
      "'p' must be checked for null before it is used here: it is set to null on line 2. Check that 'p' is not null first, or give a fallback of the same type with 'otherwise'.",
  };
  const control = real(fixture.control);
  const method = real(fixture.method);
  const compare = (stated = [receiver, condition("method")], answers = { control, method }) =>
    alignedDifferences(
      fixture,
      [OTHER],
      {
        control: { plan: false, items: [condition("control")] },
        method: { plan: false, items: stated },
      },
      answers,
    );
  assert.deepEqual(compare(), []);
  assert.notDeepEqual(compare([receiver, receiver, condition("method")]), []);
  for (const item of [receiver, condition("method")])
    rejects(
      () =>
        compare(undefined, {
          control,
          method: {
            ...method,
            items: method.items.filter((each) => each.sentence !== item.sentence),
          },
        }),
      item.sentence,
    );
  const otherCheck = ACTUAL.checks.find((check) => check.path === OTHER.path)!;
  assert.throws(
    () => compare(undefined, { method, control: { ...control, checks: [otherCheck] } }),
    /checks without a plan/,
  );
  const inside: Item = {
    ...receiver,
    start: at.start + 1,
    end: at.end - 1,
    severity: "warning",
    sentence: "The use of the method result is incompatible here.",
  };
  assert.throws(
    () =>
      compare(undefined, {
        control: { ...control, items: [...control.items, inside] },
        method: { ...method, items: [...method.items, inside] },
      }),
    /undeclared diagnostic inside/,
  );
});

function negativeRecord<R>(record: unknown): R {
  // EVIDENCE: invariant: boundary tests pass records that break the receiver's static type.
  return record as R;
}
const negativeAnswer = (record: unknown): Answer => negativeRecord<Answer>(record);

/** Exercise each scalar and collection field from the records the producer actually writes. */
function valuePlants<R extends object>(record: R): [label: string, changed: object][] {
  return Object.entries(record)
    .flatMap(([key, value]): [string, object][] => [
      [`${key} undefined`, { ...record, [key]: undefined }],
      [`${key} null`, { ...record, [key]: null }],
      [`${key} wrong kind`, { ...record, [key]: typeof value === "string" ? 7 : "7" }],
      [
        `${key} omitted`,
        Object.fromEntries(Object.entries(record).filter(([each]) => each !== key)),
      ],
    ])
    .filter(([, changed]) => !isDeepStrictEqual(record, changed));
}

test("actual fields are never completed or serialized before comparison", () => {
  const control = real(FIXTURE.control);
  const method = real(FIXTURE.method);
  const direct = (changed: Answer) => sideDifferences("method", method, changed);
  const aligned = (changed: Answer) =>
    alignedDifferences(
      FIXTURE,
      [OTHER],
      { control: PLANS, method: PLANS },
      { control, method: changed },
    );
  assert.deepEqual(direct(method), []);
  assert.deepEqual(aligned(method), []);
  const extraSide = { control, method, extra: undefined };
  assert.throws(() =>
    alignedDifferences(FIXTURE, [OTHER], { control: PLANS, method: PLANS }, extraSide),
  );
  const extraField = { ...PLANS, checks: [] };
  assert.throws(() =>
    alignedDifferences(
      FIXTURE,
      [OTHER],
      { control: PLANS, method: extraField },
      { control, method },
    ),
  );
  for (const [label, changed] of valuePlants(method)) {
    rejects(() => direct(negativeAnswer(changed)), label);
    rejects(() => aligned(negativeAnswer(changed)), label);
  }
  for (const field of ["items", "checks"] as const) {
    // (one representative record per kind: the one with the most keys)
    const records = method[field];
    const index = records.reduce(
      (best, each, at) =>
        Object.keys(each).length > Object.keys(records[best]!).length ? at : best,
      0,
    );
    const record = records[index]!;
    const variants: [string, object][] = [
      ...valuePlants(record),
      ["extra undefined", { ...record, future: undefined }],
    ];
    for (const [label, changed] of variants) {
      const planted = {
        ...method,
        [field]: records.map((each, at) => (at === index ? changed : each)),
      };
      rejects(() => direct(negativeAnswer(planted)), `${field}[${index}] ${label}`);
      rejects(() => aligned(negativeAnswer(planted)), `${field}[${index}] ${label}`);
    }
    assert.ok(records.length > 1 && !isDeepStrictEqual(records[0], records.at(-1)));
    for (const [label, changed] of [
      ["duplicate", [...records, records[0]]],
      ["extra array key", Object.assign([...records], { future: undefined })],
    ] as const) {
      const planted = negativeAnswer({ ...method, [field]: changed });
      rejects(() => direct(planted), `${field} ${label}`);
      rejects(() => aligned(planted), `${field} ${label}`);
    }
    const reordered = { ...method, [field]: [...records].reverse() };
    assert.deepEqual(direct(reordered), [], `${field} is a multiset`);
    assert.deepEqual(aligned(reordered), [], `${field} is a multiset`);
  }
  for (const side of [REFUSED, MISLAID])
    for (const [label, changed] of valuePlants(side))
      rejects(() => sideDifferences("refusal", side, negativeAnswer(changed)), label);
  for (const side of [FLAGGED, MISLAID])
    for (const changed of changes(side))
      rejects(() => sideDifferences("disagreement", side, changed), JSON.stringify(changed));
});

test("raw projection refuses invalid inputs before deriving coordinates and plan presence", () => {
  const [diagnostic, ...rest] = RESULT.diagnostics;
  assert.ok(diagnostic !== undefined);
  const withDiagnostic = <R extends object>(change: R) =>
    answer(
      () => ({ ...RESULT, diagnostics: [negativeRecord<typeof diagnostic>(change), ...rest] }),
      filesOf(METHOD),
    );
  for (const [label, change] of valuePlants(diagnostic))
    assert.throws(() => withDiagnostic(change), assert.AssertionError, label);
  for (const [label, change] of valuePlants(diagnostic.span))
    assert.throws(
      () => withDiagnostic({ ...diagnostic, span: change }),
      assert.AssertionError,
      label,
    );
  for (const end of ["start", "end"] as const) {
    for (const [label, change] of valuePlants(diagnostic.span[end]))
      assert.throws(
        () => withDiagnostic({ ...diagnostic, span: { ...diagnostic.span, [end]: change } }),
        assert.AssertionError,
        `${end} ${label}`,
      );
  }
  for (const [label, change] of valuePlants(RESULT)) {
    // A genuine null plan is a different answer. The other plants must fail before projection.
    const projected = () =>
      answer(() => negativeRecord<typeof RESULT>(change), filesOf(METHOD), true);
    if (label === "plan null")
      assert.notDeepEqual(sideDifferences("plan", ACTUAL, projected()), []);
    else assert.throws(projected, assert.AssertionError, label);
  }
  for (const key of ["path", "what", "name", "limit", "site"] as const) {
    for (const [label, value] of [
      ["null", null],
      ["undefined", undefined],
      ["wrong kind", 7],
    ] as const)
      assert.throws(
        () => refusal((error) => Object.assign(error, { [key]: value })),
        assert.AssertionError,
        `error ${key} ${label}`,
      );
    assert.throws(
      () =>
        refusal((error) => {
          Reflect.deleteProperty(error, key);
          return error;
        }),
      assert.AssertionError,
      `error ${key} omitted`,
    );
  }
  // (a `name` or `limit` of its kind that its class and `what` do not give)
  for (const change of [
    (error: CandidateOutsideSlice) => ({ name: `${error.name}0` }),
    (error: CandidateOutsideSlice) => ({ limit: !error.limit }),
  ])
    assert.throws(
      () => refusal((error) => Object.assign(error, change(error))),
      assert.AssertionError,
      JSON.stringify(change(THROWN)),
    );
  const source = "let s = hostValue.toISO()\nexit\n";
  const built = compile(filesOf(source));
  const [d, ...others] = built.diagnostics;
  assert.equal(d?.span.start.line, 0);
  assert.ok(d !== undefined);
  const shifted = real(source, [OTHER], {
    ...built,
    diagnostics: [{ ...d, span: { ...d.span, start: { ...d.span.start, line: -0 } } }, ...others],
  });
  assert.notDeepEqual(sideDifferences("raw signed zero", real(source), shifted), []);
  // (a published offset +0, stated independently: V30 §11, a call of a function no file declares errs at its name)
  const unknown = "foo()\nexit\n";
  const atZero: Item = {
    file: MAIN,
    severity: "error",
    code: "TSV018",
    start: 0,
    end: 3,
    sentence: "Unknown function 'foo'.",
  };
  const zero = real(unknown, []);
  assert.deepEqual(sideDifferences("offset +0", { plan: false, items: [atZero] }, zero), []);
  rejects(
    () => sideDifferences("signed zero", { plan: false, items: [{ ...atZero, start: -0 }] }, zero),
    "published offset +0 versus -0",
  );
  for (const [label, change] of valuePlants(THROWN.site))
    assert.throws(
      () => refusal((error) => Object.assign(error, { site: change })),
      assert.AssertionError,
      label,
    );
});
