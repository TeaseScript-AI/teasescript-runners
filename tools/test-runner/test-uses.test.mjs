import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { CORE_INVENTORY_TESTS, CORE_ROUTE_UNSELECTED } from "./core-inventory-tests.mjs";
import { SOURCE_READER_TESTS, UNSELECTED_READERS } from "./source-reader-tests.mjs";
import {
  testModules,
  toolTests,
  unlistedCoreRouteTests,
  unlistedSourceReaders,
} from "./test-uses.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const graph = testModules(root);
const fromTests = (names) => names.map((name) => `tests/${name}`);
const CORE = "src/type-inference/core/";

/** The unlisted source readers of `graph` with `listed` (names under `tests/`) and `exempt` (module paths). */
function unlisted(of, listed, exempt) {
  const inventories = new Set(fromTests(Object.keys(CORE_INVENTORY_TESTS)));
  return (
    unlistedSourceReaders(of, new Set([...fromTests(listed), ...toolTests(of)]), new Set(exempt))
      // (a core inventory test that reads only the core runs for every change that can fail it)
      .filter(
        ({ test: name, repository }) =>
          !inventories.has(name) ||
          repository.length === 0 ||
          !repository.every((path) => path.startsWith(CORE) || `${path}/` === CORE),
      )
      .map(({ test: name }) => name)
  );
}

test("each suite test that reads the repository is a listed source reader, a tool test, a core inventory of the core alone, or reads only through a module the unselected readers name; each named module exists (#5250)", () => {
  assert.deepEqual(
    unlisted(graph, Object.keys(SOURCE_READER_TESTS), Object.keys(UNSELECTED_READERS)),
    [],
    "give each its entry in tools/test-runner/source-reader-tests.mjs: in SOURCE_READER_TESTS, or the module that reads in UNSELECTED_READERS",
  );
  for (const module of Object.keys(UNSELECTED_READERS))
    assert.ok(existsSync(join(root, module)), module);
  // (the reported case: #5400's and #5446's misses, before #5500 listed it)
  const persistence = "player/player-persistence-operations-source.test.ts";
  assert.deepEqual(
    unlisted(
      graph,
      Object.keys(SOURCE_READER_TESTS).filter((name) => name !== persistence),
      Object.keys(UNSELECTED_READERS),
    ),
    [`tests/${persistence}`],
  );
});

test("each suite test outside tests/type-core/ that uses CORE_BACKEND is a core inventory test, a tool test or named unselected with why, #5321's two among them (#5336)", () => {
  const covered = new Set([
    ...fromTests([...Object.keys(CORE_INVENTORY_TESTS), ...Object.keys(CORE_ROUTE_UNSELECTED)]),
    ...toolTests(graph),
  ]);
  assert.deepEqual(unlistedCoreRouteTests(graph, covered), []);
  const witnesses = [
    "tests/compiler-javascript/globals.test.ts",
    "tests/compiler-javascript/waiting/defaults.test.ts",
  ];
  for (const name of witnesses) covered.delete(name);
  assert.deepEqual(unlistedCoreRouteTests(graph, covered).sort(), witnesses);
});

test("a test reads by a file-system read or a program in its own code or through a helper's declaration it calls, and reads the repository where those modules' strings name a path outside tests/ and dist/, or none", () => {
  const tree = mkdtempSync(join(tmpdir(), "test-uses-"));
  const write = (path, text) => {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), text);
  };
  try {
    write("src/type-inference/core/backend.ts", "export const CORE_BACKEND = {};\n");
    write("player/p.ts", "export const p = 1;\n");
    const reads = 'import { readFileSync } from "node:fs";\n';
    write(
      "tests/helpers/h.ts",
      `${reads}export function load() { return readFileSync(new URL("../../../player/p.ts", import.meta.url)); }\n` +
        "export function other() { return 1; }\n",
    );
    write("tests/helpers/again.ts", 'export { load as loaded } from "./h.js";\n');
    write("tests/helpers/m.mts", `${reads}export const load = () => readFileSync("src/x.ts");\n`);
    // (each other export form resolved)
    write(
      "tests/helpers/kinds.ts",
      `${reads}import * as fs from "node:fs";\n` +
        'export class Loader { read() { return readFileSync("src/x.ts"); } }\n' +
        'export enum Sizes { source = readFileSync("src/x.ts").length }\n' +
        'export namespace Files { export const load = () => readFileSync("src/x.ts"); }\n' +
        "export const { readFileSync: readSource } = fs;\n" +
        'function hidden() { return readFileSync("src/x.ts"); }\nexport { hidden as shown };\n' +
        "export function quiet() { return 1; }\nexport interface Shape { size: number }\n" +
        "export type Name = string;\n",
    );
    write(
      "tests/helpers/anonymous.ts",
      `${reads}export default function () { return readFileSync("src/x.ts"); }\n`,
    );
    write(
      "tests/helpers/route.ts",
      'import { CORE_BACKEND } from "../../src/type-inference/core/backend.js";\n' +
        "export const corePlan = () => CORE_BACKEND;\nexport const plain = () => 1;\n",
    );
    const cases = {
      own: `${reads}readFileSync(new URL("../../src/x.ts", import.meta.url));\n`,
      helper: 'import { load } from "./helpers/h.js";\nload();\n',
      reexported: 'import { loaded } from "./helpers/again.js";\nloaded();\n',
      other: 'import { other } from "./helpers/h.js";\nother();\n',
      // (a template part after a substitution continues a path, so this one names tests/, data alone)
      data: `${reads}readFileSync(\`\${process.cwd()}/tests/fixtures/x.json\`);\n`,
      unnamed: `${reads}readFileSync(process.argv[2]);\n`,
      written: 'import { writeFileSync } from "node:fs";\nwriteFileSync("src/x.ts", "");\n',
      namespace: 'import * as fs from "node:fs";\nfs.readdirSync("src");\n',
      namespaceWrite: 'import * as fs from "node:fs";\nfs.writeFileSync("src/a.ts", "");\n',
      program:
        'import { Project } from "ts-morph";\nnew Project({ tsConfigFilePath: "tsconfig.json" });\n',
      parsed: 'import { ts } from "ts-morph";\nts.createSourceFile("player/p.ts", "", 1);\n',
      tool: `${reads}readFileSync("tools/x.mjs");\n`,
      core: 'import { CORE_BACKEND } from "../src/type-inference/core/backend.js";\nCORE_BACKEND;\n',
      corePlan: 'import { corePlan } from "./helpers/route.js";\ncorePlan();\n',
      corePlain: 'import { plain } from "./helpers/route.js";\nplain();\n',
      // (resolved exactly: a namespace import's member, through parentheses or a literal bracket)
      helperNamespace: 'import * as h from "./helpers/h.js";\nh.load();\n',
      otherNamespace: 'import * as h from "./helpers/h.js";\nh.other();\n',
      otherBracket: 'import * as h from "./helpers/h.js";\nh["other"]();\n',
      writeBracket: 'import * as fs from "node:fs";\nfs["writeFileSync"]("src/a.ts", "");\n',
      elementProgram:
        'import { ts } from "ts-morph";\nts["createProgram"](["src/config.ts"], {});\n',
      parenthesizedProgram:
        'import { ts } from "ts-morph";\n(ts)["createProgram"](["src/config.ts"], {});\n',
      mtsNamespace: 'import * as m from "./helpers/m.mjs";\nm.load();\n',
      coreNamespace: 'import * as route from "./helpers/route.js";\nroute.corePlan();\n',
      backendNamespace:
        'import * as backend from "../src/type-inference/core/backend.js";\nbackend.CORE_BACKEND;\n',
      // (every other reference uses every export: an import(), whatever takes it, a namespace without a member)
      dynamicRead:
        'const { readFile } = await import("node:fs/promises");\nawait readFile("src/config.ts");\n',
      dynamicWrite:
        'const { writeFile } = await import("node:fs/promises");\nawait writeFile("src/config.ts", "");\n',
      dynamicProgram: '(await import("typescript"))["createProgram"](["src/config.ts"], {});\n',
      dynamicHelper: '(await import("./helpers/h.js")).other();\n',
      shadowed:
        'export async function a() {\n  const { readFile: operation } = await import("node:fs/promises");\n' +
        '  await operation("src/config.ts");\n}\nexport async function b() {\n' +
        '  const { writeFile: operation } = await import("node:fs/promises");\n  await operation("x", "");\n}\na();\n',
      staticDestructured:
        'import * as ts from "typescript";\nconst { createProgram } = ts;\ncreateProgram(["src/config.ts"], {});\n',
      classKind: 'import { Loader } from "./helpers/kinds.js";\nnew Loader().read();\n',
      enumKind: 'import { Sizes } from "./helpers/kinds.js";\nSizes.source;\n',
      namespaceKind: 'import { Files } from "./helpers/kinds.js";\nFiles.load();\n',
      destructuredKind:
        'import { readSource } from "./helpers/kinds.js";\nreadSource("src/x.ts");\n',
      localKind: 'import { shown } from "./helpers/kinds.js";\nshown();\n',
      typeKinds:
        'import { Shape, Name, quiet } from "./helpers/kinds.js";\n' +
        "const s: Shape | Name | undefined = undefined;\nvoid s;\nquiet();\n",
      anonymousDefault: 'import load from "./helpers/anonymous.js";\nload();\n',
      backendDynamic: 'await import("../src/type-inference/core/backend.js");\n',
      backendQuoted:
        'const { "CORE_BACKEND": backend } = await import("../src/type-inference/core/backend.js");\nbackend;\n',
    };
    for (const [name, text] of Object.entries(cases)) write(`tests/${name}.test.ts`, text);
    write("tests/type-core/inside.test.ts", cases.core.replace("../", "../../"));
    write("tsconfig.json", "{}\n");
    const of = testModules(tree);
    const expected = [
      "helper",
      "own",
      "reexported",
      "unnamed",
      "namespace",
      "program",
      "helperNamespace",
      "elementProgram",
      "parenthesizedProgram",
      "mtsNamespace",
      "dynamicRead",
      "dynamicWrite",
      "dynamicProgram",
      "dynamicHelper",
      "shadowed",
      "staticDestructured",
      "classKind",
      "enumKind",
      "namespaceKind",
      "destructuredKind",
      "localKind",
      "anonymousDefault",
    ];
    assert.deepEqual(
      unlistedSourceReaders(of, new Set(toolTests(of)), new Set())
        .map(({ test: name }) => name)
        .sort(),
      expected.map((name) => `tests/${name}.test.ts`).sort(),
    );
    // (a listed test, or a helper the unselected readers name, reads nothing to list)
    assert.deepEqual(
      unlistedSourceReaders(of, new Set(["tests/own.test.ts"]), new Set(["tests/helpers/h.ts"]))
        .map(({ test: name }) => name)
        .sort(),
      expected
        .filter(
          (name) =>
            !["own", "helper", "reexported", "helperNamespace", "dynamicHelper"].includes(name),
        )
        .concat("tool")
        .map((name) => `tests/${name}.test.ts`)
        .sort(),
    );
    assert.deepEqual(unlistedCoreRouteTests(of, new Set()).sort(), [
      "tests/backendDynamic.test.ts",
      "tests/backendNamespace.test.ts",
      "tests/backendQuoted.test.ts",
      "tests/core.test.ts",
      "tests/coreNamespace.test.ts",
      "tests/corePlan.test.ts",
    ]);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
});
