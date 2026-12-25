// A read of an unwritten place after a store of outside data the run checks, on the candidate route (#5272): the kept
// cases of `checked-outside-read-family.ts`, each case's plan and runs in the four held modes against its expected
// answer, and the look's and the design round's sources (fixture `checked-outside-read-rows.json`). The whole family is
// run as evidence, through the queue.

import { withWorkRecords } from "../../../src/type-inference/core/budget.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  CONSUMERS,
  DECIDERS,
  FORMS,
  KINDS,
  NULLS,
  POSITIONS,
  LEFT_OUT,
  PATH_LEFT_OUT,
  WIDENINGS,
  familyCases,
  keptCases,
  keptPathCases,
  pathCases,
  type FamilyCase,
  type PathCase,
} from "../../helpers/type-core/checked-outside-read-family.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import {
  analyseCore,
  replayedCheckedReads,
  solveDemands,
} from "../../../src/type-inference/core/answers.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { propertyStep } from "../../../src/type-inference/core/projection-steps.js";
import type { ProjectionStep } from "../../../src/type-inference/graph.js";

test("the family holds every combination of its axes once, but a fraction into text and a literal's copied null", () => {
  const names = familyCases().map((found) => found.name);
  const expected: string[] = [];
  for (const form of FORMS)
    for (const kind of KINDS)
      for (const decider of DECIDERS)
        for (const position of POSITIONS)
          for (const widening of WIDENINGS)
            for (const nulls of NULLS)
              for (const consumer of CONSUMERS)
                if (
                  (kind === "whole number" || widening === "none") &&
                  (decider === "inherited copy" || nulls !== "the copied type admits null")
                )
                  expected.push(
                    [form, kind, decider, position, widening, nulls, consumer].join(", "),
                  );
  assert.deepEqual([...names].sort(), expected.sort());
  // the kept cases and the combinations left out by name hold each combination but the consumer once, every consumer
  const kept = keptCases();
  const combination = ({ axes: { consumer: _consumer, ...rest } }: FamilyCase): string =>
    JSON.stringify(rest);
  const left = familyCases().filter((found) => LEFT_OUT.some((entry) => entry.matches(found.axes)));
  const combinations = new Set(familyCases().map(combination));
  const held = new Set([...kept, ...left].map(combination));
  assert.deepEqual([...held].sort(), [...combinations].sort());
  assert.equal(new Set(kept.map(combination)).size, kept.length);
  assert.deepEqual(new Set(kept.map((found) => found.axes.consumer)), new Set(CONSUMERS));
});

/** A case: its source, host globals, the line of its one compile error (or `null`) and each input's end. */
interface Judged {
  readonly name: string;
  readonly source: string;
  readonly globals: readonly string[];
  readonly errorAt: number | null;
  readonly inputs: readonly {
    readonly label: string;
    readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
    readonly end: readonly string[] | { readonly failedAt: number | readonly number[] };
  }[];
}

/**
 * Each mode's departures of a case from its answer: its one compile error, or (where one is expected, also) a plan
 * whose runs end as its inputs say.
 */
function departures(cases: readonly Judged[]): string[] {
  const found: string[] = [];
  for (const judged of cases)
    for (const mode of HELD_MODES) {
      const at = `${judged.name} [${mode.name}]`;
      const files = [{ path: "main.tease", source: judged.source }];
      const { plan, diagnostics } = mode.run(() => publishedRoute(files, judged.globals));
      const errors = diagnostics
        .filter((diagnostic) => diagnostic.severity === "error")
        .map((diagnostic) => diagnostic.span.start.line + 1);
      if (plan === "outside") {
        found.push(`${at}: outside the route`);
        continue;
      }
      if (plan === null) {
        if (judged.errorAt === null || JSON.stringify(errors) !== JSON.stringify([judged.errorAt]))
          found.push(`${at}: errors at ${JSON.stringify(errors)}`);
        continue;
      }
      for (const input of judged.inputs) {
        const ran = runGlobals(plan, input.globals);
        const line =
          ran.failure === null
            ? null
            : judged.source.slice(0, Number(ran.failure.split("@")[1]!.split(":")[0])).split("\n")
                .length;
        const end = input.end;
        const fine =
          "failedAt" in end
            ? ran.status === "failed" && [end.failedAt].flat().includes(line!)
            : ran.status !== "failed" &&
              JSON.stringify(ran.said.map((said) => said.text)) === JSON.stringify(end);
        if (!fine)
          found.push(
            `${at} ${input.label}: ${ran.status === "failed" ? `failed line ${line}` : JSON.stringify(ran.said.map((said) => said.text))}, not ${JSON.stringify(end)}`,
          );
      }
    }
  return found;
}

test("a read of an unwritten place after a checked store of outside data has the kind that check enforces (#5272)", () => {
  const cases = keptCases().map((found) => ({
    ...found,
    globals: ["replacement", "flag", "late"],
  }));
  assert.deepEqual(departures(cases), []);
});

test("a checked read meets admission's early paths and a test's narrowing as the place's decision does (#5272, ruling 69689)", () => {
  // (the kept path cases and the combinations left out hold each combination but the consumer once, every consumer)
  const combination = ({ axes: { consumer: _consumer, ...rest } }: PathCase): string =>
    JSON.stringify(rest);
  const kept = keptPathCases();
  const left = pathCases().filter((found) =>
    PATH_LEFT_OUT.some((entry) => entry.matches(found.axes)),
  );
  assert.deepEqual(
    [...new Set([...kept, ...left].map(combination))].sort(),
    [...new Set(pathCases().map(combination))].sort(),
  );
  assert.deepEqual(departures(kept.map((found) => ({ ...found, globals: ["replacement"] }))), []);
});

test("the look's and the design round's sources give the answers their authors predicted (#5272)", () => {
  const { rows }: { readonly rows: readonly Judged[] } = JSON.parse(
    readFileSync(
      new URL(
        "../../../../tests/fixtures/type-core/checked-outside-read-rows.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  assert.deepEqual(departures(rows), []);
});

/**
 * A checked read's sources whose proof the replay below reaches: a field, a cycle, a truth value, a read that may find no
 * element, a rejected store.
 */
const REPLAYED: readonly Judged[] = [
  {
    name: "a record's field",
    source:
      'let p = {a: "seed"}\np.a = replacement\nif p.a is integer {\nlet n = {copy: p.a}\nsay n.copy\n}\nsay "after"\nexit\n',
    globals: ["replacement"],
    errorAt: null,
    inputs: [
      { label: "valid", globals: { replacement: "next" }, end: ["after"] },
      { label: "wrong ingress", globals: { replacement: 8 }, end: { failedAt: 2 } },
      { label: "null ingress", globals: { replacement: null }, end: ["after"] },
    ],
  },
  {
    name: "a place whose decision reads the place after its outside store",
    source:
      'let p = replacement\np = p\nif p is integer {\nlet m: integer = p\nsay m\n}\nsay "after"\nexit\n',
    globals: ["replacement"],
    errorAt: null,
    inputs: [
      { label: "whole number", globals: { replacement: 3 }, end: ["3", "after"] },
      { label: "text", globals: { replacement: "x" }, end: ["after"] },
    ],
  },
  {
    name: "a truth value",
    source:
      'let p = true\np = replacement\nif p is string {\nlet n = {copy: p}\nsay n.copy\n}\nsay "after"\nexit\n',
    globals: ["replacement"],
    errorAt: null,
    inputs: [
      { label: "truth value", globals: { replacement: false }, end: ["after"] },
      { label: "text", globals: { replacement: "x" }, end: { failedAt: 2 } },
      { label: "null", globals: { replacement: null }, end: ["after"] },
    ],
  },
  {
    name: "a field a later null may hold",
    source:
      'let p = {a: "seed"}\np.a = replacement\nif flag { p.a = null }\nif p.a is integer {\nlet n = {copy: p.a}\nsay n.copy\n}\nsay "after"\nexit\n',
    globals: ["replacement", "flag"],
    errorAt: null,
    inputs: [
      { label: "valid", globals: { replacement: "next", flag: false }, end: ["after"] },
      { label: "null", globals: { replacement: "next", flag: true }, end: ["after"] },
      { label: "wrong ingress", globals: { replacement: 8, flag: false }, end: { failedAt: 2 } },
    ],
  },
  {
    // (a cleared list has no first element, so the read stops the run there)
    name: "a list's first element after a store and a clear",
    source:
      'let p = ["seed"]\np[0] = replacement\nif flag {\np.clear()\n}\nif p.first is integer {\nlet n = {copy: p.first}\nsay n.copy\n}\nsay "after"\nexit\n',
    globals: ["replacement", "flag"],
    errorAt: null,
    inputs: [
      { label: "cleared", globals: { replacement: "next", flag: true }, end: { failedAt: 6 } },
      { label: "kept", globals: { replacement: "next", flag: false }, end: ["after"] },
      { label: "wrong ingress", globals: { replacement: 8, flag: false }, end: { failedAt: 2 } },
    ],
  },
  {
    // (ADR 0021: the rejected value is ignored, so the read after it is decided by the literal)
    name: "a rejected store before the outside store",
    source:
      'let p = {a: "seed"}\np.a = 5\np.a = replacement\nif p.a is integer {\nlet n = {copy: p.a}\nsay n.copy\n}\nsay "after"\nexit\n',
    globals: ["replacement"],
    errorAt: 2,
    inputs: [{ label: "valid", globals: { replacement: "next" }, end: { failedAt: 2 } }],
  },
];

/** Each `REPLAYED` source's checked reads as their replay by key leaves them: their kind, `?` where `null` is beside it. */
const PROVED: Readonly<Record<string, readonly string[]>> = {
  "a record's field": ["string"],
  "a place whose decision reads the place after its outside store": ["-"],
  "a truth value": ["boolean"],
  "a field a later null may hold": ["string?"],
  "a list's first element after a store and a clear": ["string"],
  "a rejected store before the outside store": ["string"],
};

test("a checked read's proof replays by its key with its kind, and a rejected store before it leaves its reads their answers (#5272)", () => {
  for (const judged of REPLAYED) {
    const request = coreRequest([{ path: "main.tease", source: judged.source }], judged.globals)!;
    const { budget } = withWorkRecords(() => analyseCore(request));
    const proofs = budget.finished!.map(({ key }) => key).filter((key) => key.startsWith("a6|"));
    assert.ok(proofs.length > 0, judged.name);
    for (const key of proofs) assert.equal(solveDemands(request, [key]).length, 1, key);
    // (each proof as its replay by key made it, read back in the replay's own pass)
    const kinds = replayedCheckedReads(request, proofs).map((proof) =>
      proof?.tag == null ? "-" : `${proof.tag}${proof.nullable ? "?" : ""}`,
    );
    assert.deepEqual(kinds, PROVED[judged.name], judged.name);
    if (judged.errorAt !== null) {
      // (a store of another kind than the place's is the compile's error, not a run's: rule 1.1)
      assert.ok((budget.counts.get("rejectPasses") ?? 0) > 0);
      for (const mode of HELD_MODES) {
        const { diagnostics } = mode.run(() =>
          publishedRoute([{ path: "main.tease", source: judged.source }], judged.globals),
        );
        assert.deepEqual(
          diagnostics
            .filter((found) => found.severity === "error")
            .map((found) => found.span.start.line + 1),
          [judged.errorAt],
          mode.name,
        );
      }
    }
  }
  assert.deepEqual(departures(REPLAYED), []);
});

const record = (a: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "object",
  properties: [{ name: "a", value: a }],
});

/**
 * Rounds 1 and 2's witnesses (comments 70983, 71164): a whole store of outside data above a field that a later literal
 * decides, where the record has no decided kind of its own or one whose check leaves the field open (a later copy of an
 * unrestricted object). Each wrong value stops at the store (V30 §12) or at the copy's check.
 */
const UNDECIDED_PARENT: readonly Judged[] = [
  {
    name: "text",
    source:
      'let p = replacement\nif p.a is integer { say "integer" }\nlet copied: string = p.a\nsay copied\np.a = "seed"\nexit\n',
    globals: ["replacement"],
    errorAt: null,
    inputs: [
      { label: "fits", globals: { replacement: record("ok") }, end: ["ok"] },
      { label: "a whole number", globals: { replacement: record(2) }, end: { failedAt: [1, 3] } },
      { label: "null", globals: { replacement: record(null) }, end: { failedAt: [1, 3] } },
    ],
  },
  {
    name: "truth value",
    source:
      'let p = replacement\nif p.a is string { say "text" }\nlet copied: boolean = p.a\nsay copied\np.a = true\nexit\n',
    globals: ["replacement"],
    errorAt: null,
    inputs: [
      { label: "fits", globals: { replacement: record(false) }, end: ["false"] },
      { label: "text", globals: { replacement: record("bad") }, end: { failedAt: [1, 3] } },
    ],
  },
  {
    name: "two parents, the field decided on one arm",
    source:
      'let p = replacement\nif flag { p = other }\nif p.a is integer { say "integer" }\nlet copied: string = p.a\nsay copied\nif flag { p.a = "seed" }\nexit\n',
    globals: ["replacement", "other", "flag"],
    errorAt: null,
    inputs: [
      {
        label: "fits",
        globals: { replacement: record("ok"), other: record("ok"), flag: true },
        end: ["ok"],
      },
      {
        label: "the arm's",
        globals: { replacement: record("ok"), other: record(2), flag: true },
        end: { failedAt: [2, 4] },
      },
      {
        label: "the first",
        globals: { replacement: record(2), other: record("ok"), flag: false },
        end: { failedAt: [1, 4] },
      },
    ],
  },
  {
    name: "a loop exit",
    source:
      'let p = replacement\nwhile p.a is not string {\nif flag { break }\np.a = "seed"\n}\nlet copied: string = p.a\nsay copied.length\nexit\n',
    globals: ["replacement", "flag"],
    errorAt: null,
    inputs: [
      {
        label: "the break",
        globals: { replacement: record(2), flag: true },
        end: { failedAt: [1, 6] },
      },
      // (the loop's store decides the field, so line 1 checks what comes from outside, as for a variable: V30 §12)
      {
        label: "the loop's store",
        globals: { replacement: record(2), flag: false },
        end: { failedAt: [1] },
      },
      { label: "fits", globals: { replacement: record("ok"), flag: true }, end: ["2"] },
    ],
  },
  {
    name: "a record a later unrestricted copy decides",
    source:
      'let typed: object = {a: "seed"}\nlet p = replacement\nif p.a is integer { say "integer" }\nlet copied: string = p.a\nsay copied\np.a = "seed"\np = typed\nexit\n',
    globals: ["replacement"],
    errorAt: null,
    inputs: [
      { label: "fits", globals: { replacement: record("ok") }, end: ["ok"] },
      // (the field's kind is known, so its check stands at the store that brings outside data: V30 §12, ADR 0021 1.7)
      { label: "a whole number", globals: { replacement: record(2) }, end: { failedAt: [2] } },
      // (the field has no written type, so a `null` from outside passes, and the typed read stops it)
      { label: "null", globals: { replacement: record(null) }, end: { failedAt: [4] } },
    ],
  },
];

test("a whole store of outside data above a field lets no other kind reach the field's read where the record's check leaves the field open (#5272)", () => {
  assert.deepEqual(departures(UNDECIDED_PARENT), []);
});

/**
 * Round 4's regression (comment 72193): a field named by each step word of a key's path (`STEP_WORDS`) and one that is
 * none, under the key's record, a nested record, a list's element or a dict's value, of text or a truth value, with a
 * whole store of outside data above it that a later unrestricted copy leaves open.
 */
const STEP_NAME_SHAPES: readonly {
  readonly shape: string;
  readonly seed: (field: string) => string;
  readonly type: string;
  readonly read: (name: string) => string;
  readonly steps: readonly string[];
  readonly wrap: (record: SerializableRuntimeValue) => SerializableRuntimeValue;
}[] = [
  {
    shape: "the record",
    seed: (field) => field,
    type: "object",
    read: (name) => `p.${name}`,
    steps: [],
    wrap: (at) => at,
  },
  {
    shape: "a nested record",
    seed: (field) => `{box: ${field}}`,
    type: "object",
    read: (name) => `p.box.${name}`,
    steps: ["box"],
    wrap: (at) => ({ kind: "object", properties: [{ name: "box", value: at }] }),
  },
  {
    shape: "a list's element",
    seed: (field) => `[${field}]`,
    type: "object[]",
    read: (name) => `p[0].${name}`,
    steps: ["element"],
    wrap: (at) => ({ kind: "list", items: [at] }),
  },
  {
    shape: "a dict's value",
    seed: (field) => `dict{k: ${field}}`,
    type: "dict",
    read: (name) => `p["k"].${name}`,
    steps: ["element"],
    wrap: (at) => ({ kind: "dict", entries: [{ key: "k", value: at }] }),
  },
];

const STEP_NAME_KINDS = [
  { kind: "string", seed: '"seed"', other: "integer", valid: "ok", wrong: 2 },
  { kind: "boolean", seed: "true", other: "string", valid: false, wrong: "x" },
] as const;

/** `ProjectionStep`'s own words: the compiler refuses a missing or an extra one. */
const STEP_WORDS = Object.keys({ element: 0, entry: 0, index: 0, iteration: 0 } satisfies Record<
  Exclude<ProjectionStep, object>,
  0
>);

/** Each row: its source and inputs, the reserved check's canonical steps and the plan's part check at the ingress. */
const STEP_NAME_ROWS = [...STEP_WORDS, "flag"].flatMap((name) =>
  STEP_NAME_SHAPES.flatMap((at) =>
    STEP_NAME_KINDS.map(({ kind, seed, other, valid, wrong }) => {
      const read = at.read(name);
      const field = (value: SerializableRuntimeValue): SerializableRuntimeValue =>
        at.wrap({ kind: "object", properties: [{ name, value }] });
      const judged: Judged = {
        name: `${name}, ${at.shape}, ${kind}`,
        source: `let seed: ${at.type} = ${at.seed(`{${name}: ${seed}}`)}\nlet p = incoming\nif ${read} is ${other} { say "wrong" }\nlet copy: ${kind} = ${read}\nsay copy\n${read} = ${seed}\np = seed\nexit\n`,
        globals: ["incoming"],
        errorAt: null,
        inputs: [
          { label: "valid", globals: { incoming: field(valid) }, end: [String(valid)] },
          // (the field's kind is known, so its check stands at the store that brings outside data: V30 §12, ADR 0021 1.7)
          { label: "wrong kind", globals: { incoming: field(wrong) }, end: { failedAt: [2] } },
          { label: "null", globals: { incoming: field(null) }, end: { failedAt: [4] } },
        ],
      };
      const parts = [
        ...at.steps.map((step) => (step === "element" ? { element: true } : { property: step })),
        { property: name },
      ];
      return { judged, reserved: [...at.steps, propertyStep(name)], parts };
    }),
  ),
);

test("a field named like a path step keeps its name from the checked read's reservation to the plan's check at the ingress (#5272)", () => {
  for (const { judged, reserved, parts } of STEP_NAME_ROWS) {
    const files = [{ path: "main.tease", source: judged.source }];
    const answers = analyseCore(coreRequest(files, judged.globals)!);
    assert.deepEqual(
      answers.reservedChecks().map(({ below }) => below),
      [reserved],
      judged.name,
    );
    const { plan } = publishedRoute(files, judged.globals);
    assert.ok(plan !== null && plan !== "outside", judged.name);
    assert.deepEqual(
      plan.instructions.flatMap((instruction) =>
        instruction.span.sl === 1 && "partChecks" in instruction
          ? (instruction.partChecks ?? []).map((part) => part.path)
          : [],
      ),
      [parts],
      judged.name,
    );
  }
  assert.deepEqual(departures(STEP_NAME_ROWS.map(({ judged }) => judged)), []);
});
