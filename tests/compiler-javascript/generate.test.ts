import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import baseTest from "node:test";
import { pathToFileURL } from "node:url";
import { compileFunction } from "node:vm";

import {
  compileProject,
  compileProjectWithBackend,
  compileSource,
  compileSourceWithBackend,
} from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { writeJson } from "../../src/compiler/javascript/json.js";
import { planNames } from "../../src/plan/names.js";
import { ProgramTable } from "../../src/compiler/javascript/places.js";
import {
  programModule,
  type ProgramRegions,
} from "../../src/compiler/javascript/program-module.js";
import { UncompiledPlan } from "../../src/compiler/javascript/refusal.js";
import { loadInstructionPlan } from "../../src/plan/load.js";
import type { InstructionPlan, TypeCheckPlan } from "../../src/plan/model.js";
import { validatedPlanSha256 } from "../../src/runtime/debug/source-sidecar.js";
import { CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import type { TypeAnalysisBackend } from "../../src/type-inference/backend.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Plans the stage refuses by the name of the first instruction it reaches (what it admits: `instructions.test.ts`). Its
// table and its module's frame are checked through their own entries.

function compiled(
  files: Readonly<Record<string, string>>,
  globals: readonly string[] = [],
): InstructionPlan {
  const result = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { globals },
  );
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

const PROGRAMS: readonly Readonly<Record<string, string>>[] = [
  {
    "main.tease": 'function visit { call "rooms/hall.tease" }\nvisit()\nexit',
    "rooms/hall.tease": 'playAudio "a.mp3"\nend',
  },
];

/** What the tests give `program(rt)`: no runtime entry exists yet, and the frame calls none. */
type RuntimeStandIn = Readonly<Record<string, never>>;

/** A generated module's program, as the frame defines it. */
interface LoadedProgram {
  default(rt: RuntimeStandIn): {
    files: (() => object)[];
    functions: Record<number, () => number>;
    blocks: Record<number, () => number>;
  };
}

/** A program's regions: `files`, the expressions of its files' functions, and no author function or block. */
function regions(files: readonly string[]): ProgramRegions {
  return { files, functions: new Map(), blocks: new Map() };
}

async function loadProgram(module: string): Promise<LoadedProgram> {
  // EVIDENCE: `programModule` writes `export default function program(rt)` returning files, functions and blocks.
  return (await import(`data:text/javascript,${encodeURIComponent(module)}`)) as LoadedProgram;
}

/**
 * The plan of `guards/30000` of the families' builtin-value spreads, whose 30,000-term `and` chain nests 30,008 deep
 * in the plan: deeper than native `JSON.stringify` reaches.
 */
/** A families generator module: its named cases (the families' module contract). */
interface FamilyModule {
  readonly cases: readonly (readonly [string, string])[];
}

async function deepPlan(): Promise<InstructionPlan> {
  // Each import's path written out, so that a walk of the test's imports follows it.
  // EVIDENCE: the families' modules: `sources.mjs` exports `sourcesOf`, a generator module its cases (their contract).
  const { sourcesOf } = (await import(
    pathToFileURL(resolve(process.cwd(), "tests/families/sources.mjs")).href
  )) as {
    sourcesOf(
      generator: FamilyModule,
    ): {
      readonly name: string;
      readonly files: readonly { readonly path: string; readonly source: string }[];
      readonly globals: readonly string[];
    }[];
  };
  // EVIDENCE: as above: a generator module exports its cases.
  const generator = (await import(
    pathToFileURL(
      resolve(
        process.cwd(),
        "tests/families/copies/builtin-values/wide-builtin-value-and-spread-source-forms.mjs",
      ),
    ).href
  )) as FamilyModule;
  const source = sourcesOf(generator).find((candidate) => candidate.name === "guards/30000")!;
  return compiled(
    Object.fromEntries(source.files.map((file) => [file.path, file.source])),
    source.globals,
  );
}

test("only the plan object a compilation returned generates; a copy, however exact, is refused first", () => {
  const source = 'say "x", instant\nexit';
  const files = [{ path: "main.tease", source }];
  const returned = [
    compileSource(source).plan,
    compileProject(files).plan,
    compileSourceWithBackend(source, {}, CORE_BACKEND).plan,
    compileProjectWithBackend(files, {}, CORE_BACKEND).plan,
  ];
  for (const plan of returned) {
    assert.ok(plan !== null);
    assert.ok(generateJavaScript(plan).module.length > 0);
  }
  const plan = returned[1]!;
  const loaded = loadInstructionPlan(writeJson(plan));
  assert.ok(loaded.kind === "valid");
  const copies: Readonly<Record<string, InstructionPlan>> = {
    // EVIDENCE: the JSON text of a valid plan, parsed back: the same plan as data.
    "its JSON text parsed": JSON.parse(writeJson(plan)) as InstructionPlan,
    structuredClone: structuredClone(plan),
    "loaded and validated": loaded.plan,
    "built from its fields": { ...plan },
  };
  for (const [made, copy] of Object.entries(copies)) {
    assert.equal(writeJson(copy), writeJson(plan), made);
    for (const options of [{}, { unadmitted: "stop" }] as const)
      assert.throws(() => generateJavaScript(copy, options), UncompiledPlan, made);
  }
});

test("a compilation whose plan holds a part its backend can still change is not marked, and is refused", () => {
  // The freezer leaves a frozen object's parts as they are: a frozen check the backend made, whose type it keeps, or
  // whose union's member a prototype of the backend's supplies.
  const withCheck = (type: TypeCheckPlan["type"]): TypeAnalysisBackend => ({
    name: "core",
    analyze(request) {
      const outcome = CORE_BACKEND.analyze(request);
      const runtimeChecks = new Map(outcome.checked.runtimeChecks);
      const declaration = request.files[0]!.program.statements[0]!;
      assert.ok(declaration.kind === "letStatement");
      runtimeChecks.set(declaration, Object.freeze({ type, place: "'x'" }));
      return { ...outcome, checked: { ...outcome.checked, runtimeChecks } };
    },
  });
  const supplier: Record<number, TypeCheckPlan["type"]> = Object.create(Array.prototype);
  supplier[0] = Object.freeze({ kind: "integer" });
  const members = Object.freeze(Object.setPrototypeOf(new Array(1), supplier));
  const types: readonly TypeCheckPlan["type"][] = [
    { kind: "integer" },
    Object.freeze({ kind: "union", members }),
  ];
  const source = "let x: integer = h\nsay x, instant\nexit";
  for (const type of types)
    for (const plan of [
      compileSourceWithBackend(source, { globals: ["h"] }, withCheck(type)).plan,
      compileProjectWithBackend(
        [{ path: "main.tease", source }],
        { globals: ["h"] },
        withCheck(type),
      ).plan,
    ]) {
      assert.ok(plan !== null, type.kind);
      const declare = plan.instructions[0]!;
      assert.ok(declare.kind === "declareBinding" && declare.typeCheck?.type === type, type.kind);
      assert.throws(() => generateJavaScript(plan), UncompiledPlan, type.kind);
    }
});

test("a plan nested deeper than native JSON reaches generates, and its table and module are written", async () => {
  const plan = await deepPlan();
  assert.throws(() => JSON.stringify(plan), RangeError);
  assert.ok(generateJavaScript(plan).module.length > 0);
  // The plan's digest is of its JSON text, the bytes `writeJson` gives too.
  const digest = validatedPlanSha256(plan);
  assert.equal(digest, createHash("sha256").update(writeJson(plan)).digest("hex"));
  const table = new ProgramTable(plan, digest).table();
  assert.equal(table.planSha256, digest);
  // The plan itself as a constant, which native JSON cannot write and the module's code reads from its pool.
  assert.throws(() => JSON.stringify([plan]), RangeError);
  const module = programModule(table, [plan], regions(["() => K[0]"]));
  const loaded = await loadProgram(module);
  assert.equal(writeJson(loaded.default({}).files[0]!()), writeJson(plan));
});

test("the same plan gives the same table, names and module, also after its JSON round trip", () => {
  for (const files of PROGRAMS) {
    const plan = compiled(files);
    // EVIDENCE: the JSON text of a valid plan, parsed back: the same plan as data.
    const again = JSON.parse(writeJson(plan)) as InstructionPlan;
    const output = (from: InstructionPlan) => {
      const table = new ProgramTable(from, validatedPlanSha256(from));
      table.place(from.instructions.length - 1);
      const tableNow = table.table();
      return [
        writeJson(tableNow),
        writeJson(planNames(from).variables),
        programModule(tableNow, [from.instructions[0]], regions(["null"])),
      ];
    };
    assert.deepEqual(output(again), output(plan));
    assert.deepEqual(output(plan), output(plan));
  }
});

test("the module's frame returns the program's files, functions and blocks from one call of program(rt)", async () => {
  const plan = compiled({
    "main.tease": [
      "function a {",
      '    say "a", instant',
      "}",
      'showPermanentButton "B" {',
      "    a()",
      "}",
      'call "rooms/two.tease"',
      "exit",
    ].join("\n"),
    "rooms/two.tease": "end",
  });
  const table = new ProgramTable(plan, validatedPlanSha256(plan)).table();
  const functionIds = table.functions.map(({ id }) => id);
  const blockIds = table.blocks.map(({ id }) => id);
  assert.equal(functionIds.length, 1);
  assert.equal(blockIds.length, 1);
  const module = programModule(table, [], {
    files: ["(() => {\n    const marks = [];\n    return () => marks;\n  })()", "() => rt"],
    functions: new Map([[functionIds[0]!, `() => ${functionIds[0]}`]]),
    blocks: new Map([[blockIds[0]!, `() => ${blockIds[0]}`]]),
  });
  assert.ok(
    module.startsWith(
      `// TeaseScript program. Generator ${table.generator}. Plan sha256 ${table.planSha256}.\n`,
    ),
  );
  const loaded = await loadProgram(module);
  const rt = {};
  const first = loaded.default(rt);
  const second = loaded.default(rt);
  assert.equal(first.files.length, 2);
  assert.equal(first.files[1]!(), rt);
  assert.equal(first.functions[functionIds[0]!]!(), functionIds[0]);
  assert.equal(first.blocks[blockIds[0]!]!(), blockIds[0]);
  // Two calls share no state.
  assert.notEqual(first.files[0]!(), second.files[0]!());
});

test("each form of the module loads as a function body, as the importer loads it: one default export and no static import", () => {
  // The importer's tools (`sexscript-importer/src/engine.ts`, `programOf`, on `poc/sexscript-importer`) load it so, and
  // `main`'s CI does not run their suite. A static import or another export is a syntax error there.
  const head = "\nexport default function program";
  const plan = compiled({ "main.tease": `say ${JSON.stringify(head)}, instant\nexit` });
  for (const options of [{}, { form: "debug" }, { form: "counted" }] as const) {
    const { module } = generateJavaScript(plan, options);
    const body = module.replace(head, "\nreturn function program");
    assert.notEqual(body, module, JSON.stringify(options));
    const program: unknown = compileFunction(`"use strict";\n${body}`)();
    assert.ok(typeof program === "function" && program.name === "program", JSON.stringify(options));
  }
});
