// A list-valued tag query on the candidate route (V30 §41, #4314): `findImages`' `list[string]` and `findScripts`'
// `list[script]`, possibly empty, each source of each catalog compiled to a plan alike in the four modes, or to its
// error. The queries' runs are `tests/runtime/media/image-tags.test.ts`'; the bound and list positions' kinds and
// origins are swept by `type-core-declared-positions.test.ts`, the screen's refusals by the syntax table's.

import assert from "node:assert/strict";
import test from "node:test";
import {
  compileProjectWithBackend,
  type CompileOptions,
  type ProjectSourceFile,
} from "../../../src/compiler.js";
import type { ProjectImageFile } from "../../../src/image-catalog.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { runGlobals } from "../../helpers/type-core-route.js";

const IMAGES: readonly ProjectImageFile[] = [
  { path: "images/bed.jpg", keywords: ["bedroom", "punishment: 2"] },
  { path: "images/garden.jpg", keywords: ["garden", "punishment: 4"] },
  { path: "images/hall.jpg", keywords: ["hall"] },
];
const OPTIONS = { globals: ["hostValue"], images: IMAGES };

/** `main.tease` with `body`, beside two tagged files that run something and one of declarations only. */
const project = (body: string): ProjectSourceFile[] => [
  { path: "main.tease", source: `${body}exit\n` },
  { path: "lib.tease", source: '---\ntags: "garden"\n---\nfunction helper {\n  return 1\n}\n' },
  { path: "rooms/a.tease", source: '---\ntags: "garden", punishment: 3\n---\nsay "a"\nexit\n' },
  { path: "rooms/b.tease", source: '---\ntags: "hall"\n---\nsay "b"\nexit\n' },
];

/** A query whose bound and tags are calls that say their names, so a run shows their order. */
const ORDERED =
  'function bound {\n  say "bound"\n  return 1\n}\nfunction tags {\n  say "tags"\n  return ["punishment"]\n}\n' +
  'say findImages(where: "punishment" > bound(), all: tags()).length\n';

/** Sources that plan, each read of a query's list or element, a bound and a list computed by a call. */
const PLANNED: readonly string[] = [
  'let images = findImages(where: "garden")\nsay images.length\nsay images[0]\n',
  'say findImages(where: "nothing").length\nsay findScripts(where: "nothing").length\n',
  'for image in findImages(where: "punishment") {\n  say image\n}\n',
  'say findImages(where: ("garden" or "hall") and not "punishment").length\n',
  'let wanted = ["hall", "garden"]\nsay findImages(any: wanted).length\n',
  ORDERED,
  'let pool: list[script] = findScripts(where: "punishment" > 2)\nsay pool.length\nsay findScripts().length\n',
  'for s in findScripts(where: "hall") {\n  let t: script = s\n  say t\n}\n',
];

/** A source's compile error, by its code, and no plan. */
const ERRED: readonly { readonly body: string; readonly code: string }[] = [
  { body: 'let n: integer = findImages(where: "garden")[0]\n', code: "TSV041" },
  { body: "let xs: list[script] = findImages()\n", code: "TSV041" },
  { body: 'let s: string = findScripts(where: "garden")[0]\n', code: "TSV041" },
  { body: "let mixed = findImages() + findScripts()\n", code: "TSV044" },
  // (a query's list through a result, alone and joined with `findAll`'s, decides its holder: V30 §§12, 16; #4652)
  {
    body: 'function f {\n  return findImages(where: "missing")\n}\nlet x = f()\nx = [5]\nsay x.length\n',
    code: "TSV041",
  },
  {
    body: 'function f {\n  return findImages(where: "missing") + "x".findAll(/z/)\n}\nlet x = f()\nx = [5]\nsay x.length\n',
    code: "TSV041",
  },
  {
    body: 'function f {\n  return findScripts(where: "missing")\n}\nlet x = f()\nx = [5]\nsay x.first\n',
    code: "TSV041",
  },
];

const compiled = (files: readonly ProjectSourceFile[], options: CompileOptions = OPTIONS) =>
  HELD_MODES.map((mode) => ({
    mode: mode.name,
    result: mode.run(() => compileProjectWithBackend(files, options, CORE_BACKEND)),
  }));

test("a list query plans alike in the four modes, of each catalog, and its arguments run in the order the source writes them: the bound's call, then the tags' (V30 §41)", () => {
  for (const body of PLANNED) {
    const [first, ...others] = compiled(project(body));
    assert.ok(first!.result.plan !== null, body);
    for (const { mode, result } of others)
      assert.deepEqual(result.plan, first!.result.plan, `${body} [${mode}]`);
    if (body !== ORDERED) continue;
    const ran = runGlobals(first!.result.plan!, { hostValue: 1 });
    assert.deepEqual(
      [ran.status, ran.said.map((said) => said.text)],
      ["halted", ["bound", "tags", "2"]],
    );
  }
});

test("a list query's element or list errs with its code, of each catalog", () => {
  for (const { body, code } of ERRED) {
    const files = project(body);
    for (const { mode, result } of compiled(files)) {
      assert.equal(result.plan, null, `${body} [${mode}]`);
      assert.ok(
        result.diagnostics.some((found) => found.severity === "error" && found.code === code),
        `${body} [${mode}]: ${result.diagnostics.map((found) => `${found.code}@${found.span.start.offset}`).join(" ")}`,
      );
    }
  }
});

test("each image pick is judged by its own tags: one no package image has is TST002 beside one that matches (V30 §41)", () => {
  const body = 'showImage tagged "garden"\nshowImage tagged "attic"\n';
  const attic = body.indexOf('tagged "attic"');
  for (const { mode, result } of compiled([{ path: "main.tease", source: `${body}exit\n` }]))
    assert.deepEqual(
      result.diagnostics.map((found) => [found.code, found.span.start.offset]),
      [["TST002", attic]],
      mode,
    );
});

test("a pick is no TST002 where an image's tags are unknown, for they may match: not read, its path wrong too, or the file or folder not loaded, unless that is a script (V30 §41, #8416)", () => {
  const files = [{ path: "main.tease", source: 'showImage tagged "attic"\nexit\n' }];
  const unread = { keywords: [], tagsProblem: "The file is damaged." };
  const reason = "The file cannot be opened.";
  for (const [options, codes] of [
    [{ images: [...IMAGES, { path: "images/z.jpg", ...unread }] }, ["TST007"]],
    [{ images: [{ path: "images/z*.jpg", ...unread }] }, ["TSC009"]],
    [{ images: IMAGES, unreadableFiles: [{ path: "images/z.jpg", reason }] }, ["TSC011"]],
    [{ images: IMAGES, unreadableFiles: [{ path: "z.tease", folder: true, reason }] }, ["TSV065"]],
    [{ images: IMAGES, unreadableFiles: [{ path: "z.tease", reason }] }, ["TSV065", "TST002"]],
  ] as const)
    for (const { mode, result } of compiled(files, options))
      assert.deepEqual(
        result.diagnostics.map((found) => found.code),
        codes,
        mode,
      );
});

test("a from: names its files by a glob whose first name may hold `*`, and one naming only files of declarations is TST006 (V30 §41)", () => {
  const body =
    'say findScripts(from: "*/a.tease").length\nsay findScripts(from: "lib.tease").length\n';
  const lib = body.indexOf('"lib.tease"');
  for (const { mode, result } of compiled(project(body)))
    assert.deepEqual(
      result.diagnostics
        .filter((found) => found.severity === "error")
        .map((found) => [found.code, found.span.start.offset]),
      [["TST006", lib]],
      mode,
    );
});
