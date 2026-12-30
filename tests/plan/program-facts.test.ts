import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { PlanControlFlow } from "../../src/plan/control-flow.js";
import { instructionDraws } from "../../src/plan/instruction-draws.js";
import {
  type InstructionPlan,
  instructionSourcePath,
  mainSourceSpan,
  startupDeclarations,
} from "../../src/plan/model.js";
import { instructionOfPlace } from "../../src/plan/instruction-places.js";
import { planNames, type Variable } from "../../src/plan/names.js";
import type { GeneratedTable } from "../../src/plan/generated-table.js";
import type { ProgramFacts, SiteRow, TableFacts } from "../../src/plan/program-facts.js";
import { planAnalyses } from "../../src/plan/plan-analyses.js";
import { readGeneratedTable } from "../../src/plan/read-program-facts.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { resumeRows } from "../../src/plan/resume-rows.js";
import { type RegionSlot, regionSlots } from "../../src/plan/slot-order.js";
import type { VariableSlot } from "../../src/plan/table-slots.js";
import { planWaits } from "../../src/plan/waits.js";
import { skipping } from "../helpers/core-refusals.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { fixturePlan } from "../helpers/generated-waiting/waiting-side.js";
import { factsOf } from "../helpers/plan-facts.js";
import { GENERATED_TABLE_VERSION } from "../../src/plan/generated-table.js";

const test = skipping(baseTest, import.meta.url);

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Draft = Mutable<TableFacts>;
type TableDraft = Mutable<GeneratedTable>;

interface Fixture {
  readonly plan: InstructionPlan;
  /** Its table, as the JSON it comes in. */
  readonly text: string;
  readonly facts: ProgramFacts;
}
const fixtures = new Map<string, Fixture>();
/** Fixture `name`, compiled whatever the compiler warns of, with its table read as a play reads it, once for all tests. */
function fixture(name: string): Fixture {
  let known = fixtures.get(name);
  if (known === undefined) {
    const plan = fixturePlan(name);
    assert.ok(plan !== null, name);
    const text = JSON.stringify(generateJavaScript(plan).table);
    fixtures.set(name, (known = { plan, text, facts: readGeneratedTable(JSON.parse(text)).facts }));
  }
  return known;
}

/** The functions and blocks of `facts`, by ID from 1. */
const functionsOf = (facts: Draft) => facts.files.flatMap(({ functions }) => functions);

/** An instruction of `kind`: the first in the files' roots, else in the functions and blocks. */
function site<Kind extends SiteRow["kind"]>(facts: Draft, kind: Kind) {
  type Found = Mutable<SiteRow & { readonly kind: Kind }>;
  const found = [...facts.files, ...functionsOf(facts)]
    .flatMap(({ sites }) => sites)
    .find((each): each is Found => each.kind === kind);
  assert.ok(found !== undefined, kind);
  return found;
}

/** Where `variable` stands in a region's `slots`. */
function held(slots: readonly RegionSlot[], variable: Variable): VariableSlot {
  const slot = slots.findIndex(
    (each) => each.kind === "variable" && each.variable.id === variable.id,
  );
  if (slot >= 0) return { slot };
  const record = slots.findIndex(
    (each) => each.kind === "record" && each.fields.some(({ id }) => id === variable.id),
  );
  return { record, name: variable.name };
}

test("what a play reads beside its table's facts is what the plan's own analyses give", () => {
  const names = [
    "goto-label",
    "goto-pick",
    "loop-pairs",
    "media-cue-shared",
    "repeat",
    "shared-parameters",
  ];
  // Declarations, a draw of each kind an entry takes, and two labels at one place.
  const written = compileValidPlan(
    "global g = 1\nspeaker ada { }\nsay random()\nwait (1..=2) s\nlet t = timer(duration: (5..=6) s, async: true, repeat: true)\nlabel first\nlabel second\nexit",
  );
  // The first instruction is a declaration of the other file, and each file has a variable of one name.
  const foreign = ["global g = 1", "speaker ada { }"].map((declaration) => {
    const { diagnostics, plan } = compileProject([
      { path: "main.tease", source: 'let n = 7\ncall "side.tease"\nsay n\nexit\n' },
      { path: "side.tease", source: `${declaration}\nlet n = 9\nsay n\nend\n` },
    ]);
    assert.deepEqual(diagnostics, []);
    return [declaration, plan!] as const;
  });
  const compiled = [["written", written] as const, ...foreign].map(([name, plan]) => ({
    name,
    plan,
    facts: factsOf(plan),
  }));
  const played = names.map((name) => ({ name, ...fixture(name) }));
  for (const { name, plan, facts } of [...played, ...compiled]) {
    assert.deepEqual(facts.mainSpan, mainSourceSpan(plan), name);
    assert.deepEqual(
      Array.from(facts.regions),
      Array.from(planAnalyses(plan).layout.regions),
      name,
    );
    for (const { instruction, file } of facts.places)
      assert.equal(plan.files[file]!.path, instructionSourcePath(plan, instruction), name);
    const flow = new PlanControlFlow(plan);
    const names = planNames(plan, flow);
    assert.deepEqual(facts.variables, names.variables, name);
    assert.deepEqual(
      facts.startup,
      startupDeclarations(plan.instructions).map((declaration) => declaration.name),
    );
    assert.deepEqual(
      facts.draws,
      plan.instructions.flatMap((each, instruction) =>
        instructionDraws(each).map((draw) => ({ instruction, ...draw })),
      ),
      name,
    );
    assert.deepEqual(facts.rows, resumeRows(plan, planWaits(plan)), name);
    const loops = new Map<number, number>();
    plan.instructions.forEach(
      (each, at) => each.kind === "loopStart" && loops.set(each.loopId, at),
    );
    const slots = (region: Parameters<typeof regionSlots>[2]) =>
      regionSlots(plan, names, region).map((slot) =>
        slot.kind === "loop" ? { ...slot, loopId: loops.get(slot.loopId) } : slot,
      );
    facts.files.forEach((file, at) => {
      const { startInstruction, entryInstruction, rootEndInstruction, endInstruction } = file;
      const { labels: _, sourceSpan: __, ...own } = plan.files[at]!;
      assert.deepEqual(
        { ...own, startInstruction, entryInstruction, rootEndInstruction, endInstruction },
        own,
      );
      assert.deepEqual(file.slots.list, slots({ kind: "root", file: at }), name);
    });
    facts.functions.forEach((each, at) => {
      const definition = plan.functions[at]!;
      for (const key of ["id", "name", "handler", "entryInstruction", "endInstruction"] as const)
        assert.equal(each[key], definition[key], `${name} ${key}`);
      assert.deepEqual(
        each.parameters,
        definition.parameters.map((parameter) => parameter.name),
      );
      const own = names.selfHandle(each.id);
      assert.deepEqual(each.self, own === null ? null : held(each.slots.list, own));
      assert.deepEqual(
        each.parameterSlots,
        names.variables
          .filter(({ kind, scope }) => kind === "parameter" && scope.at === each.entryInstruction)
          .map((parameter) => held(each.slots.list, parameter))
          .map((slot) => ("slot" in slot ? slot.slot : null)),
      );
      assert.deepEqual(each.captured, [...(names.sharedBy(each.id)?.values() ?? [])]);
      assert.equal(each.file, flow.fileOf(each.entryInstruction));
      assert.deepEqual(each.slots.list, slots({ kind: "function", functionId: each.id }), name);
      if (each.creator !== null) assert.ok(flow.handlersOf(each.creator).includes(each.id));
    });
    assert.equal(facts.unstoredHandles.size, facts.rows.unstored.size, name);
    for (const [place, slot] of facts.unstoredHandles) {
      const region = facts.regions[instructionOfPlace(place)]!;
      const own = (region < 0 ? facts.files[-1 - region]! : facts.functions[region - 1]!).slots;
      const temporary = own.list[slot]!;
      assert.ok(temporary.kind === "temporary" && temporary.id === facts.rows.unstored.get(place));
    }
    for (const { list, sources } of [...facts.files, ...facts.functions].map((each) => each.slots))
      for (const [at, { position, loopStart, target, pairs }] of sources) {
        assert.deepEqual(
          [list[at], list[position]],
          ["source", "position"].map((part) => ({ kind: "loop", loopId: loopStart, part })),
        );
        const loop = plan.instructions[loopStart]!;
        assert.ok(loop.kind === "loopStart" && loop.target === target);
        assert.equal(pairs, loop.loopKind === "for" && loop.valueVariable !== undefined, name);
      }
  }
});

test("a call finds its parameters' slots, and its result's", () => {
  const { calls, functions } = factsOf(
    compileValidPlan(
      'function greet(name, mark = "!") {\n  return name + mark\n}\nlet x = greet(mark: "?", name: "hi")\nexit\n',
    ),
  );
  assert.deepEqual(
    [...calls],
    [[0, { place: 0, functionId: 1, supplied: [0, 1], destination: 0 }]],
  );
  assert.deepEqual(functions[0]!.parameterSlots, [0, 1]);
});

/** A malformed table by fixture: what is wrong, the change, and part of what the refusal says. */
const MALFORMED: readonly (readonly [
  string,
  string,
  (facts: Draft, table: TableDraft) => void,
  string,
])[] = [
  // A value by itself.
  [
    "a field left out",
    "repeat",
    (facts) => Reflect.deleteProperty(facts, "images"),
    ".images is missing",
  ],
  [
    "a field of no meaning",
    "repeat",
    (facts) => Object.assign(facts, { more: 1 }),
    ".more has no meaning here",
  ],
  [
    "a field of another kind of call",
    "lock-text",
    (facts) => Object.assign(site(facts, "lock").call, { key: true }),
    ".call.key has no meaning here",
  ],
  [
    "a type that is none",
    "file-json-typed",
    (facts) => Object.assign(site(facts, "fileStore").call, { expected: { kind: "nothing" } }),
    ".call.expected",
  ],
  [
    "a number that names nothing",
    "repeat",
    (facts) => (site(facts, "loopStart").target = 999),
    ".target names no instruction",
  ],
  [
    "another version",
    "repeat",
    (_, table) => Object.assign(table, { version: 3 }),
    `version must be ${GENERATED_TABLE_VERSION}`,
  ],
  ["no hash", "repeat", (_, table) => (table.planSha256 = "x"), "planSha256 must be a SHA-256"],
  [
    "a place of no instruction",
    "repeat",
    (_, table) => table.places.push(999),
    "] names no instruction",
  ],
  [
    "a place without its span",
    "repeat",
    (_, table) => Object.assign(table, { places: [...table.places, { instruction: 0 }] }),
    "].span is missing",
  ],
  [
    "a place before the source",
    "repeat",
    (_, table) => table.places.push({ instruction: 0, span: [-1, 1] }),
    "].span[0] must be a whole number from 0",
  ],
  [
    "a place past its file",
    "repeat",
    (_, table) => table.places.push({ instruction: 0, span: [0, 9_999] }),
    "].span must not end past its file's spanLines",
  ],
  [
    "an instruction's own place with its span",
    "repeat",
    ({ files: [main] }, table) => table.places.push({ instruction: 0, span: main!.sites[0]!.span }),
    "] must be 0, whose span it has",
  ],
  ["no place", "repeat", (_, table) => (table.places = []), "places[0] must be 0"],
  [
    "the first places swapped",
    "goto-pick",
    (_, { places }) => places.unshift(...places.splice(1, 1)),
    "places[0] must be 0, where a file starts or is entered",
  ],
  [
    "no place where a file is entered at a path",
    "reference-across-ask",
    (_, table) => {
      const entry = 1;
      table.places = table.places.filter(
        (row) => (typeof row === "number" ? row : row.instruction) !== entry,
      );
    },
    "places must have one of 1, where a file starts or is entered",
  ],
  // One list, or one value of several parts.
  ["no file", "repeat", (facts) => (facts.files = []), ".files must have an item"],
  [
    "a span with an end of its own",
    "repeat",
    (facts) => Object.assign(site(facts, "wait"), { span: [0, 1, 1] }),
    ".span must be a list of two",
  ],
  [
    "a span of a negative length",
    "repeat",
    (facts) => (site(facts, "wait").span[1] = -1),
    ".span[1] must be a whole number from 0",
  ],
  [
    "a span one past its file",
    "repeat",
    ({ files: [main] }) => (main!.sites.at(-1)!.span[1] += 1),
    "].span must not end past its file's spanLines",
  ],
  [
    "a file without its lines",
    "goto-pick",
    (_, table) => table.spanLines.pop(),
    "spanLines must have an item for each file",
  ],
  ["a file of no line", "repeat", (_, table) => (table.spanLines = [[]]), "spanLines[0] must have"],
  [
    "lines too long to add up exactly",
    "repeat",
    (_, table) => table.spanLines[0]!.push(Number.MAX_SAFE_INTEGER),
    "spanLines[0] must add up to a whole number",
  ],
  [
    "a pick of no file",
    "goto-pick",
    (facts) => Object.assign(site(facts, "transfer").destination, { files: [] }),
    ".destination.files must have an item",
  ],
  [
    "a place twice",
    "repeat",
    (facts) => (facts.boundaries = [2, 2]),
    ".boundaries[1] must be above the one before it",
  ],
  [
    "a file that is no script",
    "goto-pick",
    (facts) => (facts.files[1]!.path = "../a.tease"),
    ".files[1].path must be a package path",
  ],
  [
    "a path twice",
    "goto-pick",
    (facts) => (facts.files[1]!.path = "main.tease"),
    ".files[1] must follow the one before it in path order",
  ],
  [
    "another file first",
    "repeat",
    (facts) => (facts.files[0]!.path = "a.tease"),
    ".files must start with main.tease",
  ],
  [
    "a tag twice",
    "repeat",
    (facts) =>
      (facts.files[0]!.tags = [
        { name: "a", value: 1 },
        { name: "a", value: null },
      ]),
    ".tags must be canonical tags in name order",
  ],
  [
    "an image twice",
    "repeat",
    (facts) =>
      (facts.images = [
        { path: "a.jpg", tags: [] },
        { path: "a.jpg", tags: [] },
      ]),
    ".images[1] must follow the one before it in path order",
  ],
  [
    "storage types out of order",
    "repeat",
    (facts) =>
      (facts.storageTypes = ["b", "a"].map((key) => ({ key, type: { kind: "number" as const } }))),
    ".storageTypes[1] must follow the one before it in key order",
  ],
  [
    "a draw after a later instruction's",
    "repeat",
    (facts, table) => {
      const { span } = site(facts, "wait");
      const at = [1, 0].map((instruction) => table.places.push({ instruction, span }) - 1);
      facts.draws = at.map((place) => ({ kind: "random", at: place }));
    },
    ".draws[1] must not be of an instruction before",
  ],
  [
    "an entry's draw among the operands'",
    "repeat",
    (facts) => Object.assign(facts, { draws: [{ kind: "glob", at: 0 }] }),
    ".draws[0].kind must be one of",
  ],
  [
    "a shared variable twice",
    "shared-parameters",
    (facts) => (site(facts, "startTimer").captures = [0, 0]),
    ".captures[1] repeats one before it",
  ],
  [
    "a root without its end",
    "repeat",
    (facts) => (facts.files[0]!.sites.at(-1)!.kind = "evaluate"),
    ".files[0].sites must close with an instruction of kind end",
  ],
  [
    "a function without its return",
    "loop-pairs",
    (facts) => (functionsOf(facts)[0]!.sites.at(-1)!.kind = "evaluate"),
    ".functions[0].sites must close with an instruction of kind returnVoid",
  ],
  // What a play looks things up in.
  [
    "a label in a function",
    "loop-pairs",
    ({ files: [main] }) => (main!.labels = [main!.sites.length]),
    ".files[0].labels must be in the file's own root, from its entry",
  ],
  [
    "a declaration past the start",
    "repeat",
    ({ files: [main] }) => {
      const { span } = main!.sites[1]!;
      main!.sites[1] = { span, kind: "declareSpeaker", name: "ada", declaredIn: 0 };
    },
    ".sites[1] declares past the start",
  ],
  [
    "a pick of one file twice",
    "goto-pick",
    (facts) => Object.assign(site(facts, "transfer").destination, { files: [1, 1] }),
    ".files[1] repeats one before it",
  ],
  [
    "a parameter of a block",
    "media-cue-shared",
    (facts) => {
      const functionId = site(facts, "playMedia").cues[0]!.block;
      facts.variables.push({ kind: "parameter", name: "p", functionId });
    },
    ".functionId names a block",
  ],
  [
    "a handle of a function",
    "shared-parameters",
    (facts) => facts.variables.push({ kind: "self", name: "t", functionId: 1 }),
    ".functionId names no block of a play",
  ],
  [
    "a held handle without a block",
    "media-cue-shared",
    (facts) => Object.assign(site(facts, "playMedia"), { cues: [], finish: null, captures: [] }),
    ".handle must be null without a block",
  ],
  [
    "a block of a play and a timer",
    "media-cue-shared",
    (facts) => (site(facts, "startTimer").block = site(facts, "playMedia").cues[0]!.block),
    "a second time",
  ],
  [
    "shared variables without a block",
    "goto-label",
    (facts) => (site(facts, "startTimer").captures = [0]),
    ".captures must be empty without a block",
  ],
  [
    "a global declared twice",
    "repeat",
    (facts) => {
      const { sites } = facts.files[0]!;
      const { span } = sites[0]!;
      sites[0] = sites[1] = { span, kind: "declareSpeaker", name: "ada", declaredIn: 0 };
    },
    ".sites[1].name is declared already",
  ],
  [
    "a file's variable at no file's start",
    "goto-label",
    (facts) => {
      facts.variables[0] = { kind: "root", name: "x", at: 1 };
    },
    ".variables[0].at must be where a file's root opens",
  ],
  [
    "a file's variable that is written as a local",
    "goto-label",
    (facts) => {
      facts.variables[0] = { kind: "local", name: "x", scope: { kind: "region", at: 0 } };
    },
    ".variables[0].scope.at must be where a region opens",
  ],
  [
    "a level of an author's function",
    "loop-pairs",
    (facts) => (functionsOf(facts)[0]!.higherLevel = true),
    ".functions[0].higherLevel has no meaning of a function no instruction creates",
  ],
  [
    "a common level that is written",
    "media-cue-shared",
    (facts) => Object.assign(functionsOf(facts)[0]!, { higherLevel: false }),
    ".functions[0].higherLevel must be true",
  ],
  [
    "a scope where none opens",
    "loop-pairs",
    (facts) => {
      facts.variables[0] = { kind: "local", name: "x", scope: { kind: "loop", at: 0 } };
    },
    ".variables[0].scope.at must be where a loop opens",
  ],
  [
    "a loop variable of another loop",
    "repeat",
    (facts) => {
      const loop = facts.files[0]!.sites.findIndex(({ kind }) => kind === "loopStart");
      facts.variables.push({ kind: "loop", name: "x", loop });
    },
    ".loop names no for loop",
  ],
  [
    "a name twice in a scope",
    "shared-parameters",
    (facts) => (facts.variables[1]!.name = "n"),
    ".variables[1].name is in its scope already",
  ],
  [
    "a block's second handle",
    "media-cue-shared",
    (facts) => {
      const own = facts.variables.find(({ kind }) => kind === "self")!;
      facts.variables.push({ ...own, name: "other" });
    },
    "is its block's second handle",
  ],
  [
    "a loop of no variable",
    "repeat",
    (facts) => (site(facts, "loopStart").loopKind = "for"),
    "must bind one variable or two",
  ],
  [
    "a loop without a slot",
    "repeat",
    (facts) =>
      (facts.files[0]!.slots = facts.files[0]!.slots.filter(({ kind }) => kind !== "loop")),
    "has no slot for its loop",
  ],
  [
    "a slot for no loop",
    "repeat",
    (facts) => facts.files[0]!.slots.push({ kind: "loop" }),
    "stands for no loop of its region",
  ],
  [
    "a variable without a slot",
    "shared-parameters",
    (facts) => functionsOf(facts)[0]!.slots.splice(0),
    "has no slot",
  ],
  [
    "a variable in two slots",
    "shared-parameters",
    (facts) => {
      const { slots } = functionsOf(facts)[0]!;
      slots.push(slots[0]!);
    },
    ".variable has a slot already",
  ],
  [
    "a variable in another region's slot",
    "shared-parameters",
    (facts) => facts.files[0]!.slots.push(functionsOf(facts)[0]!.slots.shift()!),
    ".variable names no variable of its region",
  ],
  [
    "a record by its second variable",
    "shared-parameters",
    (facts) => {
      const { captures } = site(facts, "startTimer");
      for (const { slots } of [facts.files[0]!, ...functionsOf(facts)])
        for (const slot of slots)
          if (slot.kind === "variable" && slot.variable === captures[0])
            slot.variable = captures[1]!;
    },
    ".variable is not the first of its record",
  ],
  [
    "a temporary in two slots",
    "shared-parameters",
    (facts) => {
      const slot = facts.files[0]!.slots.find(({ kind }) => kind === "temporary")!;
      facts.files[0]!.slots.push(slot);
    },
    ".id has a slot already",
  ],
  [
    "a call of a block",
    "shared-parameters",
    (facts) => (site(facts, "callFunction").functionId = 2),
    ".functionId names a block, which nothing calls",
  ],
  [
    "an argument of no parameter",
    "shared-parameters",
    (facts) => (site(facts, "callFunction").arguments = [2]),
    ".arguments[0] names no parameter of the function",
  ],
  [
    "a call without a slot for its result",
    "shared-parameters",
    (facts) => (site(facts, "callFunction").destination = 999),
    ".destination names no temporary of its region",
  ],
  [
    "an index in another region's temporary",
    "shared-parameters",
    (facts) => {
      const { destination: index } = site(facts, "callFunction");
      const { sites } = functionsOf(facts)[0]!;
      sites[0] = { span: sites[0]!.span, kind: "validateAssignmentTarget", index };
    },
    ".functions[0].sites[0].index names no temporary of its region",
  ],
  [
    "a call whose result goes to a prepared text's slot",
    "shared-parameters",
    (facts) => {
      const { destination } = site(facts, "callFunction");
      for (const slot of facts.files[0]!.slots)
        if (slot.kind === "temporary" && slot.id === destination)
          slot.holds = { kind: "preparedText" };
    },
    ".destination names no temporary of its region for a value",
  ],
  [
    "an answer in a temporary with a slot",
    "shared-parameters",
    (facts) => {
      const { destination } = site(facts, "callFunction");
      const { sites } = functionsOf(facts)[0]!;
      sites[0] = { span: sites[0]!.span, kind: "interaction", destination };
    },
    ".destination names a temporary that has a slot",
  ],
  [
    "a handle without a slot",
    "media-cue-shared",
    (facts) => (site(facts, "playMedia").handle = 999),
    ".handle names no temporary of its region",
  ],
  [
    "a handle nothing stores",
    "media-cue-shared",
    (facts) => {
      const played = site(facts, "playMedia");
      const { sites } = [facts.files[0]!, ...functionsOf(facts)].find((region) =>
        region.sites.includes(played),
      )!;
      const play = sites.indexOf(played);
      const store = sites.findIndex(({ kind }, at) => at > play && kind !== "clearTemporary");
      sites[store] = { span: sites[store]!.span, kind: "evaluate" };
    },
    ".handle has no store after it",
  ],
];

test("a malformed table is refused by the place", () => {
  const missed: string[] = [];
  for (const [what, name, change, says] of MALFORMED) {
    // EVIDENCE: definition: a copy of a `GeneratedTable`, which JSON keeps as it is.
    const table = JSON.parse(fixture(name).text) as TableDraft;
    change(table.facts, table);
    try {
      readGeneratedTable(table);
      missed.push(`${what}: read`);
    } catch (error) {
      if (!(error instanceof TypeError && error.message.includes(says)))
        missed.push(`${what}: ${String(error)}`);
    }
  }
  assert.deepEqual(missed, []);
});
