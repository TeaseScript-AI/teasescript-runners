import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  argumentsForm,
  baseCheck,
  CannotRun,
  cycleGroups,
  isGeneratedComponentGroup,
  listFindings,
  SHARED_VALUES,
  waitingList,
} from "./imports.mjs";
import { isolateGit } from "../fixture-git.mjs";

isolateGit();
// (the tool runs here, on the LXC too: `throughFocusedRun`)
process.env.FOCUSED_RUN_INSIDE = "1";

// dependency-cruiser's own suite covers how it reads and resolves imports. These wrapper tests do not distinguish a
// regular-file filter from an existence one (a dangling symlink), an unread file that is not code (a `.json`), or
// an unread file that only erased imports reach.

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const tool = fileURLToPath(new URL("./imports.mjs", import.meta.url));

/** A checkout holding `files` (path to text), committed, with the repository's `node_modules`; its folder. */
function checkout(files) {
  const root = mkdtempSync(join(tmpdir(), "imports-"));
  for (const [path, text] of Object.entries({
    ".gitignore": "node_modules\n",
    "package.json": JSON.stringify({ type: "module" }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
      },
      include: ["src/**/*.ts", "player/**/*.ts"],
      exclude: ["player/vue/**/*.ts"],
    }),
    "player/vue/tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "ESNext",
        moduleResolution: "bundler",
        verbatimModuleSyntax: true,
        strict: true,
        noEmit: true,
        paths: { "@/*": ["./src/*"] },
      },
      include: ["src/**/*.ts", "src/**/*.vue"],
    }),
    ...files,
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  symlinkSync(join(repositoryRoot, "node_modules"), join(root, "node_modules"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  return root;
}

/** B4's line refusing `src/values/notes.txt`, and its line refusing the waiting entry of `src/temporal.ts` importing `imports`. */
const NOTES_LINE =
  'src/values/notes.txt: B4 (`docs/ARCHITECTURE.md` "Implemented source-layout seams"): a file of the values layer imports only files of the layer, but it is in `src/values/` and is not a `.ts` module or `README.md`';
const waitingLine = (imports) =>
  `imports-waiting.json lists src/temporal.ts importing '${imports}', but src/temporal.ts is a file of the values layer, whose imports the list cannot hold (B4): remove the entry`;

/** A values layer B4 has nothing to refuse in: its folder and the shared modules the check lists. */
const LAYER = Object.fromEntries([
  ["src/values/README.md", "The layer.\n"],
  ...SHARED_VALUES.map((path) => [path, "export {};\n"]),
]);

const FILES = {
  ...LAYER,
  // B1, and B2 with a built-in and a package not admitted beside an admitted one
  "src/crosses.ts":
    'import { p } from "../player/p.js";\nimport fs from "fs";\nimport { ref } from "vue";\nimport { RE2JS } from "re2js";\nexport const x = [p, fs, ref, RE2JS];\n',
  "player/p.ts": "export const p = 1;\n",
  // B3, twice: player/vue/ and a built-in; the Vue project's cruise also reaches this file, through uses-adapter.ts
  "player/adapter.ts":
    'import { w } from "./vue/src/widget.js";\nimport { o } from "@/other";\nimport fs from "node:fs";\nexport const x = [w, o, fs];\n',
  "player/vue/src/widget.ts": "export const w = 1;\n",
  "player/vue/src/other.ts": "export const o = 1;\n",
  "player/vue/src/uses-adapter.ts": 'import { x } from "../../adapter";\nexport const y = x;\n',
  // a Node file may import Node's built-ins; another file in its folder may not
  "player/engine-bridge/node-host.ts":
    'import { Worker } from "node:worker_threads";\nexport const w = Worker;\n',
  "player/engine-bridge/other.ts":
    'import { readFileSync } from "node:fs";\nexport const r = readFileSync;\n',
  // a package whose name a pattern of `colorjs.io` would match, unescaped: refused
  "player/lookalike.ts": 'import x from "colorjsXio";\nexport const y = x;\n',
  "player/node_modules/colorjsXio/package.json": JSON.stringify({
    name: "colorjsXio",
    type: "module",
    exports: "./index.js",
  }),
  "player/node_modules/colorjsXio/index.js": "export default 1;\n",
  // a folder whose name starts with `src` is not `src/`
  "src-extra/a.ts": 'import { p } from "../player/p.js";\nexport const x = p;\n',
  // files Git ignores, which a cruise reaches from a tracked file of the other project: refused, both ways
  ".gitignore": "node_modules\nplayer/hidden.ts\nplayer/vue/src/hidden.ts\n",
  "player/vue/src/a.ts": 'import { h } from "../../hidden.js";\nexport const a: number = h;\n',
  "player/hidden.ts": 'import { a } from "./vue/src/a.js";\nexport const h: number = a;\n',
  "playground/a.ts": 'import { v } from "../player/vue/src/hidden.js";\nexport const a = v;\n',
  "player/vue/src/hidden.ts":
    'import { a } from "../../../playground/a.js";\nexport const v = a;\n',
  // B5 from each project, an erased import included; the entry's own import of the runtime and the listed one hold
  "src/runtime/engine.ts":
    'import { c } from "./host-data/clock.js";\nexport type E = number;\nexport const e = c;\nexport class K {}\n',
  "src/playback.ts": 'export { e } from "./runtime/engine.js";\n',
  "player/deep.ts":
    'import type { E } from "../src/runtime/engine.js";\nimport { e } from "../src/playback.js";\nexport const d: E = e;\n',
  "player/vue/src/deep.ts":
    'import { e } from "../../../src/runtime/engine";\nexport const d = e;\n',
  "playground/listed-deep.ts":
    'import { e } from "../src/runtime/engine.js";\nexport const x = e;\n',
  // B7 twice, an erased import included; the engine's own import of the host's data holds
  "src/runtime/debug/limits.ts": "export const l = 1;\n",
  "src/runtime/host-data/clock.ts": "export type C = number;\nexport const c = 1;\n",
  "src/runtime/values/shared.ts":
    'import { l } from "../debug/limits.js";\nimport type { C } from "../host-data/clock.js";\nexport const s: C = l;\n',
  // B6
  "src/static-evaluation.ts": "export const v = 1;\n",
  "src/parser/x.ts": 'import { v } from "../static-evaluation.js";\nexport const x = v;\n',
  // B8: a reader of the analysis may import the answers and another reader, not the solver; a module that is no
  // reader may
  "src/type-inference/core/answers.ts": "export type Answers = number;\n",
  "src/type-inference/core/solver.ts": "export const s = 1;\n",
  "src/type-inference/core/messages.ts": "export const m = 1;\n",
  "src/type-inference/core/check-result/reader.ts":
    'import type { Answers } from "../answers.js";\nimport { s } from "../solver.js";\nimport { m } from "../messages.js";\nexport const r: Answers = s + m;\n',
  "src/type-inference/core/consumers.ts": 'import { s } from "./solver.js";\nexport const c = s;\n',
  // B9: the new type checker and the old one know nothing of each other, and no compile asks the new one; B10: inside
  // it a file imports those before it in the list, the look at the plan none, and only the graph reads the syntax
  "src/ast.ts": "export type Statement = number;\n",
  "src/type-inference/checker/graph.ts":
    'import type { Statement } from "../../ast.js";\nexport const g: Statement = 1;\n',
  "src/type-inference/checker/walk.ts":
    'import type { Statement } from "../../ast.js";\nimport { s } from "../core/solver.js";\nimport { g } from "./graph.js";\nexport const w: Statement = s + g;\n',
  "src/type-inference/checker/judge.ts":
    'import { b } from "./bodies.js";\nimport { w } from "./walk.js";\nexport const j = w + b;\n',
  "src/type-inference/checker/plan-check.ts":
    'import { w } from "./walk.js";\nexport const p = w;\n',
  "src/type-inference/checker/bodies.ts":
    'import { n } from "./new-part.js";\nexport const b = n;\n',
  "src/type-inference/checker/new-part.ts": "export const n = 1;\n",
  "src/compiler.ts":
    'import { j } from "./type-inference/checker/judge.js";\nexport const c = j;\n',
  // a tracked file deleted from the working tree, without staging (the test deletes it)
  "src/deleted.ts": "export const d = 1;\n",
  // a crossing the waiting list holds
  "src/listed-cross.ts": 'import { p } from "../player/p.js";\nexport const x = p;\n',
  // a crossing an open pull request's pending row holds
  "src/pending-cross.ts": 'import { p } from "../player/p.js";\nexport const x = p;\n',
  // a value cycle, a listed one, and a cycle through imports the compiler erases
  "src/cycle-a.ts": 'import { b } from "./cycle-b.js";\nexport const a = () => b;\n',
  "src/cycle-b.ts": 'import { a } from "./cycle-a.js";\nexport const b = () => a;\n',
  "src/listed-a.ts": 'import { b } from "./listed-b.js";\nexport const a = () => b;\n',
  "src/listed-b.ts": 'import { a } from "./listed-a.js";\nexport const b = () => a;\n',
  "src/type-a.ts": 'import type { B } from "./type-b.js";\nexport interface A { b?: B }\n',
  "src/type-b.ts": 'import type { A } from "./type-a.js";\nexport interface B { a?: A }\n',
  // erased in the root project, which owns the pair, though the Vue project's cruise, reaching it, keeps the import
  "src/inline-a.ts":
    'import { type B } from "./inline-b.js";\nexport const a = 1;\nexport type A = B;\n',
  "src/inline-b.ts":
    'import { a } from "./inline-a.js";\nexport const b = a;\nexport type B = number;\n',
  "player/vue/src/uses-inline.ts":
    'import { a } from "../../../src/inline-a.js";\nexport const u = a;\n',
  // under the Vue project's verbatimModuleSyntax, `import { type B }` still loads the module: a value cycle
  "player/vue/src/vms-a.ts":
    'import { type B } from "./vms-b";\nexport const a = 1;\nexport type A = B;\n',
  "player/vue/src/vms-b.ts":
    'import { a } from "./vms-a";\nexport const b = a;\nexport type B = number;\n',
  // shadcn-vue's shape: admitted
  "player/vue/src/components/ui/button/Button.vue":
    '<script setup lang="ts">\nimport { buttonVariants } from ".";\nconst c = buttonVariants;\n</script>\n<template><button :class="c" /></template>\n',
  "player/vue/src/components/ui/button/index.ts":
    'export { default as Button } from "./Button.vue";\nexport const buttonVariants = "b";\n',
  // the same shape reaching outside its folder: refused
  "player/vue/src/components/ui/badge/Badge.vue":
    '<script setup lang="ts">\nimport { badgeVariants } from ".";\nconst c = badgeVariants;\n</script>\n<template><span :class="c" /></template>\n',
  "player/vue/src/components/ui/badge/index.ts":
    'import { shared } from "../shared";\nexport { default as Badge } from "./Badge.vue";\nexport const badgeVariants = shared;\n',
  "player/vue/src/components/ui/shared.ts":
    'import { Badge } from "./badge";\nexport const shared = "s";\nexport const uses = Badge;\n',
  "tools/repository-checks/imports-waiting.json": JSON.stringify([
    { cycle: ["src/listed-b.ts", "src/listed-a.ts"], waits: "a test" },
    { cycle: ["src/gone-a.ts", "src/gone-b.ts"], waits: "a test" },
    { file: "src/listed-cross.ts", imports: "player/p.ts", waits: "a test" },
    { file: "playground/listed-deep.ts", imports: "src/runtime/engine.ts", waits: "a test" },
    { file: "src/crosses.ts", imports: "player/gone.ts", waits: "a test" },
    // open pull requests' crossings, which the check takes before and after the pull request has made them
    { file: "src/crosses.ts", imports: "player/later.ts", pending: "#1", waits: "a test" },
    { file: "src/pending-cross.ts", imports: "player/p.ts", pending: "#2", waits: "a test" },
  ]),
};

test(
  "a crossing, a value cycle and a stale waiting entry are each refused once, and the exceptions hold",
  { timeout: 120_000 },
  () => {
    const root = checkout(FILES);
    try {
      rmSync(join(root, "src/deleted.ts"));
      const result = spawnSync(process.execPath, [tool], { cwd: root, encoding: "utf8" });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      const findings = result.stderr.trim().split("\n");
      assert.equal(findings.pop(), "check:imports: 27 findings");
      // each finding once, by what it names, a crossing once per boundary it crosses: the Vue project's cruise reaching
      // player/adapter.ts adds nothing
      assert.deepEqual(
        findings
          .map((line) => {
            const crossing = /^(\S+): (B\d+) \(.*\): .*, but this imports '(.*)'$/u.exec(line);
            if (crossing)
              return `${crossing[1]} ${crossing[2]} ${crossing[3].replace(/^.*node_modules\/([^/]+)\/.*$/u, "package $1")}`;
            const cycle = /without cycles\): (.*): break the cycle/u.exec(line);
            if (cycle) return `cycle ${cycle[1]}`;
            return line;
          })
          .sort(),
        [
          // the root project cannot resolve `@/`; the Vue project's cruise, reaching this file, can: only the owner's reading counts
          "player/adapter.ts B3 @/other",
          "player/adapter.ts B3 fs",
          "player/adapter.ts B3 player/vue/src/widget.ts",
          "player/engine-bridge/other.ts B3 fs",
          "player/deep.ts B5 src/runtime/engine.ts",
          "player/vue/src/deep.ts B5 src/runtime/engine.ts",
          "src/crosses.ts B1 player/p.ts",
          "src/crosses.ts B2 fs",
          "src/crosses.ts B2 package vue",
          "player/lookalike.ts B3 package colorjsXio",
          "src/parser/x.ts B6 src/static-evaluation.ts",
          "src/type-inference/core/check-result/reader.ts B8 src/type-inference/core/solver.ts",
          "src/type-inference/checker/walk.ts B9 src/type-inference/core/solver.ts",
          "src/compiler.ts B9 src/type-inference/checker/judge.ts",
          "src/type-inference/checker/walk.ts B10 src/ast.ts",
          "src/type-inference/checker/judge.ts B10 src/type-inference/checker/bodies.ts",
          "src/type-inference/checker/plan-check.ts B10 src/type-inference/checker/walk.ts",
          "src/type-inference/checker/bodies.ts B10 src/type-inference/checker/new-part.ts",
          "src/runtime/values/shared.ts B7 src/runtime/debug/limits.ts",
          "src/runtime/values/shared.ts B7 src/runtime/host-data/clock.ts",
          "imports-waiting.json lists src/crosses.ts importing 'player/gone.ts', which no longer crosses a boundary: remove the entry (the list only shrinks)",
          "player/hidden.ts: player/vue/src/a.ts imports it, but it is not among Git's files (ignored, or outside the list), so its own project's cruise does not read it: track it, or stop importing it",
          "player/vue/src/hidden.ts: playground/a.ts imports it, but it is not among Git's files (ignored, or outside the list), so its own project's cruise does not read it: track it, or stop importing it",
          "cycle player/vue/src/components/ui/badge/Badge.vue, player/vue/src/components/ui/badge/index.ts, player/vue/src/components/ui/shared.ts",
          "cycle player/vue/src/vms-a.ts, player/vue/src/vms-b.ts",
          "cycle src/cycle-a.ts, src/cycle-b.ts",
          "imports-waiting.json lists the cycle src/gone-a.ts, src/gone-b.ts, which no longer exists as listed: remove or correct the entry (the list only shrinks)",
        ].sort(),
      );
      assert.equal(
        result.stdout,
        "check:imports: 2 groups of files form a cycle once imports the compiler erases count (advisory, not refused); the largest, 2 files, holds src/inline-a.ts\n",
      );
      // --groups: the same check and findings, and each group's files after the advisory line
      const grouped = spawnSync(process.execPath, [tool, "--groups"], {
        cwd: root,
        encoding: "utf8",
      });
      assert.equal(grouped.status, 1, grouped.stdout + grouped.stderr);
      assert.equal(grouped.stderr, result.stderr);
      const [advisory, ...groups] = grouped.stdout.trim().split("\n");
      assert.equal(`${advisory}\n`, result.stdout);
      // every group, whole and in order: refused, admitted and listed value groups, then the erased ones
      assert.deepEqual(
        groups,
        [
          "value, 3 files: player/vue/src/components/ui/badge/Badge.vue, player/vue/src/components/ui/badge/index.ts, player/vue/src/components/ui/shared.ts",
          "value, 2 files: player/vue/src/components/ui/button/Button.vue, player/vue/src/components/ui/button/index.ts",
          "value, 2 files: player/vue/src/vms-a.ts, player/vue/src/vms-b.ts",
          "value, 2 files: src/cycle-a.ts, src/cycle-b.ts",
          "value, 2 files: src/listed-a.ts, src/listed-b.ts",
          "erased, 2 files: src/inline-a.ts, src/inline-b.ts",
          "erased, 2 files: src/type-a.ts, src/type-b.ts",
        ].map((line) => `check:imports: group, ${line}`),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

const VALUES_FILES = {
  ...LAYER,
  ".gitignore": "node_modules\nsrc/values/ignored.ts\n",
  // (the Vue project's cruise needs one file)
  "player/vue/src/main.ts": "export const m = 1;\n",
  // a listed shared module missing, one importing a member, one importing the runtime, one beside a `.js`
  "src/public-keys.ts": undefined,
  // a listed shared module that is a folder
  "src/list-methods.ts": undefined,
  "src/list-methods.ts/inner.txt": "not a module\n",
  "src/temporal.ts": 'export { leaf } from "./values/leaf.js";\n',
  "src/token.ts": 'import type { L } from "./runtime/limits.js";\nexport type T = L;\n',
  "src/duration.js": "export const d = 1;\n",
  "src/runtime/limits.ts": "export type L = number;\nexport const l = 1;\n",
  // outside the layer, an import of the runtime: not B4's
  "src/flat.ts": 'import { l } from "./runtime/limits.js";\nexport const f = l;\n',
  // an ordinary comment, which is no pragma
  "src/values/leaf.ts":
    "// An ordinary comment.\nexport const leaf = 1;\nexport type Leaf = number;\n",
  // through a listed shared module, and through one that is not listed
  "src/values/two-hop.ts": 'import { leaf } from "../temporal.js";\nexport const t = leaf;\n',
  "src/values/unlisted.ts": 'import { f } from "../flat.js";\nexport const u = f;\n',
  "src/values/uses-duration.ts": 'export * from "../duration.js";\n',
  // beside a dangling symlink (the test makes it)
  "src/values/uses-source.ts": 'export * from "../source.js";\n',
  // read in a nested folder; not in one named `node_modules`, which is refused
  "src/values/nested/deep.ts":
    'import { l } from "../../runtime/limits.js";\nexport const d = l;\n',
  "src/values/node_modules/hidden.ts":
    'import { l } from "../../runtime/limits.js";\nexport const h = l;\n',
  // a member TypeScript reads as a declaration file: parsed, not emitted
  "src/values/panel.d.css.ts": "export interface CSS { value: string }\n",
  // a listed import of a member that also crosses B1: both are refused
  "src/values/crosses.ts": 'import { p } from "../../player/p.js";\nexport const c = p;\n',
  "player/p.ts": "export const p = 1;\n",
  // every admitted form, each naming a member
  "src/values/forms.ts": [
    'import { leaf } from "./leaf.js";',
    'import type { Leaf } from "./leaf.js";',
    'import { type Leaf as Other } from "./leaf.js";',
    'export { leaf as again } from "./leaf.js";',
    'export type { Leaf as Again } from "./leaf.js";',
    'export type Typed = import("./leaf.js").Leaf;',
    'export const load = () => import("./leaf.js");',
    "export const loadTemplate = () => import(`./leaf.js`);",
    "export const used: [Leaf, Other] = [leaf, leaf];",
    // a `require` of its own: a call of it loads nothing
    'export const own = (require: (name: string) => string) => require("../runtime/limits.js");',
    "",
  ].join("\n"),
  // each admitted form naming a file outside the layer, and the forms B4 does not admit, a call of an undefined
  // `require` among them (#3406); a local `require` method loads nothing and is not refused
  "src/values/refused.ts": [
    'import type { L } from "../runtime/limits.js";',
    'export { l } from "../runtime/limits.js";',
    'export type Typed = import("../runtime/limits.js").L;',
    'export const load = () => import("../runtime/limits.js");',
    "export const computed = (name: string) => import(`./${name}.js`);",
    'import { l as value, type L as Inline } from "../runtime/limits.js";',
    'export type { L as Again } from "../runtime/limits.js";',
    "export const loadTemplate = () => import(`../runtime/limits.js`);",
    'export const loadTwo = () => import("./leaf.js", { with: { type: "json" } });',
    'export type Attributed = import("./leaf.js", { with: { "resolution-mode": "import" } }).Leaf;',
    'export { leaf as json } from "./leaf.js" with { type: "json" };',
    'export { leaf as dotted } from "./nested/../leaf.js";',
    "export const both: [Inline, number] = [value, value];",
    'import Color from "colorjs.io";',
    'import "../../benchmarks/outbound.js";',
    'import "../../benchmarks/relay.jsx";',
    'import "../../tests/fixtures/b4/relay.js";',
    'import "../../tests/review-node_modules/relay.js";',
    'import "@/through-alias.js";',
    "export const meta = import.meta.url;",
    'export const required = require("./leaf.js");',
    'import json from "./leaf.js" with { type: "json" };',
    'declare module "augmented" {}',
    "export const used = [Color, json];",
    'export const local = { require: (name: string) => name }.require("./leaf.js");',
    'import { createRequire } from "node:module";',
    'import { type L as OnlyType } from "../runtime/limits.js";',
    "export type Templated = import(`../runtime/limits.js`).L;",
    "export namespace Named { export const n = 1; }",
    'export const deferred = () => import.defer("./leaf.js");',
    "",
  ].join("\n"),
  // compiler pragmas, two that select a module and one that names none; a reference with no reference refusal; two tags
  // in one comment, each at its own line
  "src/values/pragmas.ts": [
    "/** @jsxImportSource vue */",
    "// @ts-nocheck",
    '/// <reference no-default-lib="true" path="../runtime/limits.ts" />',
    "/**",
    " * @jsxImportSource vue",
    " * @jsxRuntime automatic",
    " */",
    "export const p = 1;",
    "",
  ].join("\n"),
  "src/values/equals.ts": 'import equals = require("./leaf.js");\nexport const e = equals;\n',
  // a `declare`d `require` defines nothing: its call is refused
  "src/values/declared.ts":
    'declare function require(name: string): unknown;\nexport const d = require("../runtime/limits.js");\n',
  "src/values/reference.ts":
    '/// <reference path="../runtime/limits.ts" />\n/// <reference types="node" />\n/// <reference lib="dom" />\nexport const r = 1;\n',
  "src/values/ignored.ts": 'import { l } from "../runtime/limits.js";\nexport const i = l;\n',
  "src/values/broken.ts": "export const = ;\n",
  "src/values/notes.txt": "not a module\n",
  "src/values/types.d.ts": "export type D = number;\n",
  // the old pair of a chain, and a listed import of a file of the layer
  "tools/repository-checks/imports-waiting.json": JSON.stringify([
    { file: "src/values/two-hop.ts", imports: "src/runtime/limits.ts", waits: "a test" },
    { file: "src/values/unlisted.ts", imports: "src/flat.ts", waits: "a test" },
    { file: "src/values/crosses.ts", imports: "player/p.ts", waits: "a test" },
  ]),
};

test(
  "the values layer's files are read on their own, and each may import only another, by a relative `.js` specifier",
  { timeout: 120_000 },
  () => {
    const files = Object.fromEntries(
      Object.entries(VALUES_FILES).filter(([, text]) => text !== undefined),
    );
    const root = checkout(files);
    try {
      // a listed shared module as a symlink to the runtime
      rmSync(join(root, "src/angle.ts"));
      symlinkSync("runtime/limits.ts", join(root, "src/angle.ts"));
      symlinkSync("missing.js", join(root, "src/source.js"));
      // a symlink in the folder, to a member
      symlinkSync("leaf.ts", join(root, "src/values/link.ts"));
      const result = spawnSync(process.execPath, [tool], { cwd: root, encoding: "utf8" });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      const b4 = result.stderr
        .trim()
        .split("\n")
        .filter((line) => /\bB4\b|^src\/values\/.*: B1 /u.test(line))
        .map((line) =>
          line
            .replace(
              / B4 \(.*?\): a file of the values layer imports only files of the layer, but /u,
              " ",
            )
            .replace(/ B1 \(.*\): .*, but this imports /u, " B1 "),
        );
      const outside = (at, specifier, target) =>
        `${at}: it imports '${specifier}' (${target}), which is not a file of the layer`;
      const notRelative = (at, specifier) =>
        `${at}: it imports '${specifier}', which is not an admitted relative \`.js\` specifier of plain path segments`;
      assert.deepEqual(
        b4.sort(),
        [
          "imports-waiting.json lists src/values/two-hop.ts importing 'src/runtime/limits.ts', but src/values/two-hop.ts is a file of the values layer, whose imports the list cannot hold (B4): remove the entry",
          "imports-waiting.json lists src/values/unlisted.ts importing 'src/flat.ts', but src/values/unlisted.ts is a file of the values layer, whose imports the list cannot hold (B4): remove the entry",
          "imports-waiting.json lists src/values/crosses.ts importing 'player/p.ts', but src/values/crosses.ts is a file of the values layer, whose imports the list cannot hold (B4): remove the entry",
          "src/values/crosses.ts: B1 'player/p.ts'",
          outside("src/values/crosses.ts:1:1", "../../player/p.js", "player/p.ts"),
          "src/angle.ts: it is not a regular file whose real path is its path",
          "src/public-keys.ts: it is not a regular file whose real path is its path",
          "src/list-methods.ts: it is not a regular file whose real path is its path",
          outside("src/token.ts:1:1", "./runtime/limits.js", "src/runtime/limits.ts"),
          "src/values/broken.ts: TypeScript cannot parse it: Variable declaration expected.",
          "src/values/equals.ts:1:1: it has an `import =` declaration",
          "src/values/declared.ts:2:18: it calls a `require` the layer does not define",
          "src/values/refused.ts:21:25: it calls a `require` the layer does not define",
          outside("src/values/ignored.ts:1:1", "../runtime/limits.js", "src/runtime/limits.ts"),
          outside(
            "src/values/nested/deep.ts:1:1",
            "../../runtime/limits.js",
            "src/runtime/limits.ts",
          ),
          "src/values/node_modules: it is in `src/values/` and is not a `.ts` module or `README.md`",
          "src/values/notes.txt: it is in `src/values/` and is not a `.ts` module or `README.md`",
          "src/values/reference.ts:1:22: it has a triple-slash reference (`path`) to '../runtime/limits.ts'",
          "src/values/reference.ts:2:23: it has a triple-slash reference (`types`) to 'node'",
          "src/values/reference.ts:3:21: it has a triple-slash reference (`lib`) to 'dom'",
          outside("src/values/refused.ts:1:1", "../runtime/limits.js", "src/runtime/limits.ts"),
          outside("src/values/refused.ts:2:1", "../runtime/limits.js", "src/runtime/limits.ts"),
          outside("src/values/refused.ts:3:21", "../runtime/limits.js", "src/runtime/limits.ts"),
          outside("src/values/refused.ts:4:27", "../runtime/limits.js", "src/runtime/limits.ts"),
          "src/values/refused.ts:5:43: an `import()` call requires exactly one string literal or no-substitution template literal argument",
          outside("src/values/refused.ts:6:1", "../runtime/limits.js", "src/runtime/limits.ts"),
          outside("src/values/refused.ts:7:1", "../runtime/limits.js", "src/runtime/limits.ts"),
          outside("src/values/refused.ts:8:35", "../runtime/limits.js", "src/runtime/limits.ts"),
          "src/values/refused.ts:9:30: an `import()` call requires exactly one string literal or no-substitution template literal argument",
          "src/values/refused.ts:10:26: an `import()` type has attributes",
          "src/values/refused.ts:11:1: a re-export has attributes",
          "src/values/refused.ts:30:31: it reads `import.defer`",
          "src/values/pragmas.ts:1:5: it carries the compiler pragma 'jsximportsource'",
          "src/values/pragmas.ts:2:4: it carries the compiler pragma 'ts-nocheck'",
          "src/values/pragmas.ts:3:5: it carries the compiler pragma 'reference'",
          "src/values/pragmas.ts:5:4: it carries the compiler pragma 'jsximportsource'",
          "src/values/pragmas.ts:6:4: it carries the compiler pragma 'jsxruntime'",
          notRelative("src/values/refused.ts:12:1", "./nested/../leaf.js"),
          notRelative("src/values/refused.ts:14:1", "colorjs.io"),
          outside(
            "src/values/refused.ts:15:1",
            "../../benchmarks/outbound.js",
            "benchmarks/outbound.ts",
          ),
          notRelative("src/values/refused.ts:16:1", "../../benchmarks/relay.jsx"),
          outside(
            "src/values/refused.ts:17:1",
            "../../tests/fixtures/b4/relay.js",
            "tests/fixtures/b4/relay.ts",
          ),
          outside(
            "src/values/refused.ts:18:1",
            "../../tests/review-node_modules/relay.js",
            "tests/review-node_modules/relay.ts",
          ),
          notRelative("src/values/refused.ts:19:1", "@/through-alias.js"),
          "src/values/refused.ts:20:21: it reads `import.meta`",
          "src/values/refused.ts:22:1: an import has attributes",
          "src/values/refused.ts:23:1: it has a string-named module declaration, 'augmented'",
          "src/values/types.d.ts: it is in `src/values/` and is not a `.ts` module or `README.md`",
          outside("src/values/unlisted.ts:1:1", "../flat.js", "src/flat.ts"),
          "src/values/uses-duration.ts:1:1: it imports '../duration.js', and the entry src/duration.js exists beside src/duration.ts",
          "src/values/uses-source.ts:1:1: it imports '../source.js', and the entry src/source.js exists beside src/source.ts",
          "src/values/link.ts: it is in `src/values/` and is not a `.ts` module or `README.md`",
          notRelative("src/values/refused.ts:26:1", "node:module"),
          outside("src/values/refused.ts:27:1", "../runtime/limits.js", "src/runtime/limits.ts"),
          "src/values/refused.ts:28:25: an `import()` type names no plain string",
        ].sort(),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    // a B4 refusal alone, in an otherwise clean checkout, is counted and fails the check
    for (const [name, files, line] of [
      ["notes.txt", { "src/values/notes.txt": "not a module\n" }, NOTES_LINE],
      [
        "a waiting entry",
        {
          "tools/repository-checks/imports-waiting.json": JSON.stringify([
            { file: "src/temporal.ts", imports: "src/token.ts", waits: "a test" },
          ]),
        },
        waitingLine("src/token.ts"),
      ],
    ]) {
      const alone = checkout({
        ...LAYER,
        "player/vue/src/main.ts": "export const m = 1;\n",
        "tools/repository-checks/imports-waiting.json": "[]",
        ...files,
      });
      try {
        const result = spawnSync(process.execPath, [tool], { cwd: alone, encoding: "utf8" });
        assert.equal(
          `${result.status}\n${result.stderr}`,
          `1\n${line}\ncheck:imports: 1 findings\n`,
          `a B4 refusal alone (${name}): its line, its count and exit 1`,
        );
      } finally {
        rmSync(alone, { recursive: true, force: true });
      }
    }
  },
);

test(
  "a layer under a symlinked folder and a shared path of another form are refused, and the refusals print when the check cannot run",
  { timeout: 120_000 },
  () => {
    const listed = [
      "benchmarks/intruder.ts",
      "src/node_modules/relay.ts",
      "src/runtime/tail.ts",
      "src/shared.d.ts",
      "src/shared.js",
      "src/notes.md",
    ];
    const text = readFileSync(tool, "utf8");
    const last = '  "src/token.ts",\n];';
    assert.ok(text.includes(last));
    const root = checkout({
      ...Object.fromEntries(
        Object.entries(LAYER).map(([path, file]) => [path.replace(/^src\//u, "real/"), file]),
      ),
      // a name dependency-cruiser would read as a glob: the check cannot run
      "real/values/review[case].ts": "export {};\n",
      "tools/repository-checks/imports-waiting.json": JSON.stringify([
        { file: "src/temporal.ts", imports: "src/token.ts", waits: "a test" },
      ]),
      "tools/test-runner/focused-run-route.mjs": readFileSync(
        join(repositoryRoot, "tools/test-runner/focused-run-route.mjs"),
        "utf8",
      ),
      "tools/repository-checks/imports.mjs": text.replace(
        last,
        `  "src/token.ts",\n${listed.map((path) => `  "${path}",\n`).join("")}];`,
      ),
    });
    try {
      symlinkSync("real", join(root, "src"));
      const result = spawnSync(
        process.execPath,
        [join(root, "tools/repository-checks/imports.mjs")],
        { cwd: root, encoding: "utf8" },
      );
      assert.equal(result.status, 2, result.stdout + result.stderr);
      const lines = result.stderr.trim().split("\n");
      assert.match(
        lines.pop(),
        /^check:imports: 'real\/values\/review\[case\]\.ts' has a glob character/u,
      );
      // both B4 groups, the member refusals and the waiting refusal, before the glob preflight's reason
      assert.deepEqual(
        lines
          .map((line) =>
            line.replace(
              / B4 \(.*?\): a file of the values layer imports only files of the layer, but /u,
              " ",
            ),
          )
          .sort(),
        [
          "src/values: it is not a folder whose real path is its path",
          ...SHARED_VALUES.map(
            (path) => `${path}: it is not a regular file whose real path is its path`,
          ),
          ...listed.map(
            (path) =>
              `${path}: \`SHARED_VALUES\` lists it, and lists only a \`.ts\` file directly in \`src/\``,
          ),
          waitingLine("src/token.ts"),
        ].sort(),
        "B4's lines before the glob preflight's reason",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("the groups are strongly connected components, and the generated-component exception is exactly its shape", () => {
  const edges = new Map([
    ["a", ["b"]],
    ["b", ["c"]],
    ["c", ["a", "d"]],
    ["d", []],
    ["e", ["e"]],
  ]);
  // one group of three, though a cycle-per-module report could name fewer; a self-import is no group of files
  assert.deepEqual(cycleGroups(edges), [["a", "b", "c"]]);
  const ui = "player/vue/src/components/ui";
  assert.equal(
    isGeneratedComponentGroup([`${ui}/button/Button.vue`, `${ui}/button/index.ts`]),
    true,
  );
  assert.equal(
    isGeneratedComponentGroup([
      `${ui}/button/Button.vue`,
      `${ui}/button/Icon.vue`,
      `${ui}/button/index.ts`,
    ]),
    true,
  );
  for (const group of [
    [`${ui}/button/Button.vue`, `${ui}/badge/index.ts`],
    [`${ui}/button/Button.vue`, `${ui}/button/helpers.ts`],
    [`${ui}/button/Button.vue`, `${ui}/button/index.ts`, `${ui}/shared.ts`],
    [`${ui}/button/a/A.vue`, `${ui}/button/a/index.ts`],
    [`${ui}/button/Button.vue`, `${ui}/button/Icon.vue`],
    ["player/vue/src/other/X.vue", "player/vue/src/other/index.ts"],
  ])
    assert.equal(isGeneratedComponentGroup(group), false, group.join(" "));
});

test("the waiting list refuses a row listed twice and a row its base does not allow, comparing rows by their fields", () => {
  const crossing = (file, imports = "src/runtime/r.ts", waits = "x") => ({ file, imports, waits });
  const cycle = (...files) => ({ cycle: files, waits: "x" });
  const base = [crossing("player/a.ts"), cycle("src/a.ts", "src/b.ts", "src/c.ts")];
  const twice = (row) => `imports-waiting.json lists the ${row} twice: remove one`;
  const lacks = (row) =>
    `imports-waiting.json lists the ${row}, which the base's list does not allow: the list only shrinks, so ${row.startsWith("crossing") ? "remove the crossing and its row" : "break the cycle and remove the row, or reduce it to files that one cycle row of the base lists and record that group"}`;
  // a pair listed twice, whatever its `waits`, with and without a base
  const pairTwice = [crossing("player/a.ts"), crossing("player/a.ts", undefined, "y")];
  const pairText = 'crossing "player/a.ts" importing "src/runtime/r.ts"';
  assert.deepEqual(listFindings(pairTwice), [twice(pairText)]);
  assert.deepEqual(listFindings(pairTwice, base), [twice(pairText)]);
  // a set of files listed twice, once with a file repeated
  assert.deepEqual(
    listFindings([cycle("src/a.ts", "src/b.ts"), cycle("src/b.ts", "src/a.ts", "src/a.ts")]),
    [twice('cycle ["src/a.ts","src/b.ts"]')],
  );
  // rows whose fields differ though their joined text is the same: two rows, neither the other
  const left = crossing("player/a.ts", "src/runtime/b.ts importing 'src/runtime/c.ts");
  const right = crossing("player/a.ts importing 'src/runtime/b.ts", "src/runtime/c.ts");
  assert.deepEqual(listFindings([left, right]), []);
  assert.deepEqual(listFindings([right], [left]), [
    lacks(`crossing "player/a.ts importing 'src/runtime/b.ts" importing "src/runtime/c.ts"`),
  ]);
  assert.deepEqual(
    listFindings([
      cycle("src/a.ts", "src/b.ts, src/c.ts"),
      cycle("src/a.ts, src/b.ts", "src/c.ts"),
    ]),
    [],
  );
  // a new pair and an enlarged cycle are refused; a changed `waits` and a cycle that shrank are allowed
  assert.deepEqual(
    listFindings([crossing("player/a.ts", undefined, "y"), crossing("player/b.ts")], base),
    [lacks('crossing "player/b.ts" importing "src/runtime/r.ts"')],
  );
  assert.deepEqual(listFindings([cycle("src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts")], base), [
    lacks('cycle ["src/a.ts","src/b.ts","src/c.ts","src/d.ts"]'),
  ]);
  assert.deepEqual(listFindings([cycle("src/c.ts", "src/a.ts")], base), []);
  // a row the base holds as found cannot become pending; a pending row may stay pending or lose it
  const pending = { ...crossing("player/a.ts"), pending: "#1" };
  assert.deepEqual(listFindings([pending], base), [
    'imports-waiting.json lists the crossing "player/a.ts" importing "src/runtime/r.ts" as pending, which the base\'s list holds as found: a row does not become pending, so remove `pending`',
  ]);
  assert.deepEqual(listFindings([pending], [pending]), []);
  assert.deepEqual(listFindings([crossing("player/a.ts")], [pending]), []);
});

/**
 * `--base HEAD`'s run on a repository whose commit holds an empty waiting list and a check whose `BOUNDARIES` is
 * `boundaries` (its text), and whose working list holds `rows`.
 */
function againstBase(boundaries, ...rows) {
  const root = mkdtempSync(join(tmpdir(), "imports-new-rule-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const waiting = join(root, "tools/repository-checks/imports-waiting.json");
  try {
    mkdirSync(dirname(waiting), { recursive: true });
    writeFileSync(
      join(root, "tools/repository-checks/imports.mjs"),
      `const BOUNDARIES = {\n${boundaries}\n};\n`,
    );
    writeFileSync(waiting, "[]");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    writeFileSync(waiting, JSON.stringify(rows.map((row) => ({ ...row, waits: "x" }))));
    return spawnSync(process.execPath, [tool, "--base", "HEAD"], { cwd: root, encoding: "utf8" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// (each key on a line of its own, as the check writes them)
const BEFORE_B7 = "  B1: {\n  },\n  B5: {\n  },";
const refusedRow = /lists the crossing .*, which the base's list does not allow/u;

test("a new crossing row that only a rule new since the base forbids is allowed", () => {
  // a row of B7, forbidden by its rule alone
  const row = { file: "src/runtime/values/shared.ts", imports: "src/runtime/debug/limits.ts" };
  const allowed = againstBase(BEFORE_B7, row);
  assert.equal(allowed.status, 0, allowed.stderr);
  const declared = againstBase(`${BEFORE_B7}\n  B7: {},`, row);
  assert.equal(declared.status, 1, declared.stderr);
  assert.equal(declared.stderr.match(new RegExp(refusedRow, "gu"))?.length, 1, declared.stderr);
  // and against a base check that does not parse whole, whose part TypeScript recovers lacks B7
  const broken = againstBase("  B1: {};\n  B5: {\n  },", row);
  assert.equal(broken.status, 1, broken.stderr);
  assert.match(broken.stderr, refusedRow);
});

test("a new crossing row that a rule of the base forbids is refused", () => {
  // B5 forbids this pair; the base declares B5, also with its key written as a string beside a plain one
  const row = { file: "player/deep.ts", imports: "src/runtime/engine.ts" };
  for (const boundaries of [BEFORE_B7, '  B1: {\n  },\n  "B5": {\n  },']) {
    const refused = againstBase(boundaries, row);
    assert.equal(refused.status, 1, `${boundaries}: ${refused.stderr}`);
    assert.match(refused.stderr, refusedRow);
  }
});

test("--base takes only what names, as written, an object that peels to a commit, and reads that commit's list", () => {
  const waiting = "tools/repository-checks/imports-waiting.json";
  const row = { file: "player/a.ts", imports: "src/runtime/r.ts", waits: "x" };
  const root = mkdtempSync(join(tmpdir(), "imports-base-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const run = (...args) =>
    spawnSync(process.execPath, [tool, ...args], { cwd: root, encoding: "utf8" });
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "before the list");
    write(waiting, "[]");
    // a folder `alternate`, and beside it a list with the row where `HEAD:alternate^{commit}` would read it
    write("alternate/notes.md", "a folder\n");
    write(`alternate^{commit}/${waiting}`, JSON.stringify([row]));
    git("add", "-A");
    git("commit", "-q", "-m", "baseline: an empty list");
    git("tag", "-a", "base-tag", "-m", "the base");
    write(waiting, JSON.stringify([row]));
    // the new row staged, which `:0` would read, and a gitlink `module^{commit}` to a commit holding it
    git("add", waiting);
    const holding = git("commit-tree", git("write-tree"), "-m", "holds the row");
    git("update-index", "--add", "--cacheinfo", `160000,${holding},module^{commit}`);
    // a commit whose gitlink `module` names the commit holding the row: `with-module:module` names that commit
    const tree = execFileSync("git", ["mktree"], {
      cwd: root,
      encoding: "utf8",
      input: `${git("ls-tree", "HEAD")}\n160000 commit ${holding}\tmodule\n`,
    }).trim();
    git("tag", "with-module", git("commit-tree", tree, "-p", "HEAD", "-m", "a gitlink"));
    const gitlink = run("--base", "with-module:module");
    assert.equal(gitlink.status, 0, gitlink.stderr);

    const allowed =
      /lists the crossing "player\/a\.ts" importing "src\/runtime\/r\.ts", which the base's list does not allow/u;
    for (const rev of ["HEAD", ":/baseline", "base-tag"]) {
      const accepted = run("--base", rev);
      assert.equal(accepted.status, 1, `${rev}: ${accepted.stderr}`);
      assert.match(accepted.stderr, allowed);
    }
    const older = run("--base", "HEAD~1");
    assert.equal(older.status, 2, older.stderr);
    assert.match(
      older.stderr,
      /^check:imports: cannot read HEAD~1:tools\/repository-checks\/imports-waiting\.json: /u,
    );
    const from = process.cwd();
    process.chdir(root);
    try {
      for (const rev of [
        "",
        "-x",
        ":0",
        ":0:module",
        git("rev-parse", "HEAD^{tree}"),
        "HEAD:alternate",
        "alternate",
      ])
        assert.throws(
          () => baseCheck(rev),
          (error) =>
            error instanceof CannotRun &&
            error.message === `check:imports: --base '${rev}' names no commit`,
          rev,
        );
    } finally {
      process.chdir(from);
    }
    // (and through the command: an empty argument, as a failed command substitution gives)
    const unnamed = run("--base", "");
    assert.equal(unnamed.status, 2, unnamed.stderr);
    assert.equal(unnamed.stderr, "check:imports: --base '' names no commit\n");

    // any argument list but the three forms
    for (const args of [
      ["--base", "HEAD", "--base", "no-such-ref"],
      ["--base", "HEAD", "--base"],
      ["--base"],
      ["--base", "HEAD", "--all"],
      ["--base", "HEAD", "--cruise", "root"],
      ["--cruise", "other"],
      ["extra"],
      ["--groups", "--base", "HEAD"],
      ["--groups", "--groups"],
    ]) {
      assert.equal(argumentsForm(args), null, args.join(" "));
    }
    // (and through the command, one list for each word a form begins with, and a missing revision)
    for (const args of [
      ["--base"],
      ["--base", "HEAD", "--base"],
      ["--groups", "--base", "HEAD"],
      ["--cruise", "other"],
    ]) {
      const refused = run(...args);
      assert.equal(refused.status, 2, `${args.join(" ")}: ${refused.stderr}`);
      assert.equal(
        refused.stderr,
        "check:imports: usage: imports.mjs [--groups], or imports.mjs --base REV\n",
      );
      assert.equal(refused.stdout, "");
    }

    // the list as a symlink, in the working tree and then in the base: neither is accepted
    rmSync(join(root, waiting));
    write("tools/repository-checks/relocated-list.json", JSON.stringify([row]));
    symlinkSync("relocated-list.json", join(root, waiting));
    const linked = run("--base", "HEAD");
    assert.equal(linked.status, 2, linked.stderr);
    assert.match(
      linked.stderr,
      /^check:imports: cannot read tools\/repository-checks\/imports-waiting\.json: it is not a regular file/u,
    );
    git("add", "-A");
    git("commit", "-q", "-m", "a symlinked list");
    rmSync(join(root, waiting));
    write(waiting, "[]");
    const linkedBase = run("--base", "HEAD");
    assert.equal(linkedBase.status, 2, linkedBase.stderr);
    assert.match(
      linkedBase.stderr,
      /^check:imports: cannot read HEAD:tools\/repository-checks\/imports-waiting\.json: it is not a regular file there \(mode 120000\)/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a malformed waiting list, an entry of another shape and a cruise result that is not JSON stop the check", () => {
  const root = checkout({ ...LAYER, "src/a.ts": "export const a = 1;\n" });
  const waiting = join(root, "tools/repository-checks/imports-waiting.json");
  // a cruise that prints part of a result, then ends as if it succeeded; the check marks its first cruise spawn
  const preload = join(root, "partial.mjs");
  writeFileSync(
    preload,
    [
      'import childProcess from "node:child_process";',
      'import { writeSync } from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      'if (process.argv.includes("--cruise")) { process.stdout.write(\'{"modules":\'); process.exit(0); }',
      "const { spawn } = childProcess;",
      "let marked = false;",
      "childProcess.spawn = (command, list, ...rest) => {",
      '  if (!marked && Array.isArray(list) && list.includes("--cruise")) {',
      '    writeSync(2, "first cruise spawned\\n");',
      "    marked = true;",
      "  }",
      "  return spawn(command, list, ...rest);",
      "};",
      "syncBuiltinESMExports();",
      "",
    ].join("\n"),
  );
  const run = (env = process.env) =>
    spawnSync(process.execPath, [tool], { cwd: root, encoding: "utf8", env });
  try {
    mkdirSync(dirname(waiting), { recursive: true });
    for (const [text, message] of [
      ["[", /^check:imports: cannot read tools\/repository-checks\/imports-waiting\.json: /u],
      ["[{}]", /, entry 1, is not a list of cycles/u],
      [
        JSON.stringify([
          { cycle: ["src/a.ts", "src/b.ts"], waits: "x" },
          { file: "src/a.ts", imports: "x" },
        ]),
        /, entry 2, is not a list of cycles/u,
      ],
      [
        JSON.stringify([{ cycle: ["src/a.ts", "src/b.ts"], waits: "x", wait: "y" }]),
        /, entry 1, /u,
      ],
      [
        JSON.stringify([{ file: "src/a.ts", imports: "x", pending: "7511", waits: "x" }]),
        /, entry 1, /u,
      ],
      [
        JSON.stringify([{ file: "src/a.ts", imports: "x", pending: ["#7511"], waits: "x" }]),
        /, entry 1, /u,
      ],
      [JSON.stringify({ cycle: [] }), /imports-waiting\.json is not a list of cycles/u],
    ]) {
      assert.throws(
        () => waitingList(() => text),
        (error) => error instanceof CannotRun && message.test(error.message),
        text,
      );
    }
    writeFileSync(waiting, "[{}]");
    const refused = run();
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /^check:imports: .*, entry 1, is not a list of cycles/u);
    // B4's pass prints before the cruises: both its groups come before the first cruise spawn and a cruise that fails
    writeFileSync(join(root, "src/values/notes.txt"), "not a module\n");
    writeFileSync(
      waiting,
      JSON.stringify([{ file: "src/temporal.ts", imports: "src/a.ts", waits: "a test" }]),
    );
    const result = run({ ...process.env, NODE_OPTIONS: `--import ${preload}` });
    assert.equal(result.status, 2, result.stderr);
    const [before, after = ""] = result.stderr.split("first cruise spawned\n");
    const lines = (text) => text.split("\n").filter(Boolean);
    const refusals = [NOTES_LINE, waitingLine("src/a.ts")].sort();
    assert.deepEqual(
      {
        before: lines(before).sort(),
        after: lines(after)
          .filter((line) => refusals.includes(line))
          .sort(),
        reason: /^check:imports: the \w+ project's cruise printed no JSON result: /mu.test(after),
      },
      { before: refusals, after: [], reason: true },
      "B4's lines before the first cruise spawn",
    );
    // outside a checkout Git cannot list the files, which stops the check too (#3337)
    renameSync(join(root, ".git"), join(root, "not-git"));
    const outside = run();
    assert.equal(outside.status, 2, outside.stderr);
    assert.match(outside.stderr, /^check:imports: Git cannot list the files: /mu);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The cruise processes running in `root`, by their working folder. */
function cruisesIn(root) {
  const folder = realpathSync(root);
  return readdirSync("/proc")
    .filter((entry) => /^\d+$/u.test(entry))
    .filter((pid) => {
      try {
        return (
          readlinkSync(`/proc/${pid}/cwd`) === folder &&
          readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("--cruise")
        );
      } catch {
        return false;
      }
    });
}

test("a signal ends the check by that signal", { timeout: 120_000 }, async () => {
  const root = checkout(FILES);
  try {
    const child = spawn(process.execPath, [tool], { cwd: root, stdio: "ignore" });
    const ended = new Promise((resolve) =>
      child.on("close", (status, signal) => resolve({ status, signal })),
    );
    // while its cruises run
    const deadline = Date.now() + 20_000;
    while (cruisesIn(root).length < 2 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(cruisesIn(root).length, 2, "both cruises started");
    child.kill("SIGTERM");
    assert.deepEqual(await ended, { status: null, signal: "SIGTERM" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
