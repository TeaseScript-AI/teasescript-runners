// The artifact inventory's classes (`artifacts.mjs`) over small builds of the Worker Playroom's shape.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inventoryOf } from "./artifacts.mjs";

/** A build of `files` (path → text) in a folder of its own, removed after the test. */
function buildOf(context, files) {
  const app = mkdtempSync(join(tmpdir(), "artifacts-"));
  context.after(() => rmSync(app, { recursive: true, force: true }));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(app, path, ".."), { recursive: true });
    writeFileSync(join(app, path), body);
  }
  return app;
}

const PLAYER = {
  "index.html":
    '<script type="module" src="/player/assets/index-a.js"></script><link href="/player/assets/index-a.css">',
  "assets/index-a.css": "body{}",
  "assets/index-a.js":
    'import { v } from "./vue-b.js";\nnew Worker(new URL("engine.worker-c.js", import.meta.url), { type: "module" });\nconst preview = () => import("./preview-d.js");',
  "assets/vue-b.js": "export const v = 1;",
  "assets/preview-d.js": 'import { v } from "./vue-b.js";',
  "assets/engine.worker-c.js": 'import("./engine-host-e.js");',
  "assets/engine-host-e.js":
    'import { plan } from "./plan-f.js";\nconst compile = () => import(`./compiler-g.js`);',
  "assets/plan-f.js": "export const plan = 1;",
  "assets/compiler-g.js": "export const compile = 1;",
  "assets/photo.png": "png",
};
const PARENT = {
  "parent.html": '<script type="module" src="/player/assets/parent-p.js"></script>',
  "assets/parent-p.js":
    'import { v } from "./vue-b.js";\nconst ask = () => import("./dialogs-q.js");',
  "assets/dialogs-q.js": "export {};",
};

test("the engine Worker's entry, its host and its lazily loaded compiler are the Worker's; the page's import() is lazy", (context) => {
  const inventory = inventoryOf(buildOf(context, PLAYER), "worker");
  const classes = Object.fromEntries(inventory.files.map((file) => [file.file, file.classes]));
  assert.deepEqual(classes, {
    "assets/compiler-g.js": ["Worker"],
    "assets/engine-host-e.js": ["Worker"],
    "assets/engine.worker-c.js": ["Worker"],
    "assets/index-a.css": ["eager"],
    "assets/index-a.js": ["eager"],
    "assets/photo.png": ["lazy"],
    "assets/plan-f.js": ["Worker"],
    "assets/preview-d.js": ["lazy"],
    "assets/vue-b.js": ["eager"],
    "index.html": ["eager"],
  });
  assert.equal(
    inventory.totals.Worker.raw,
    ["compiler-g", "engine-host-e", "engine.worker-c", "plan-f"].reduce(
      (sum, name) => sum + PLAYER[`assets/${name}.js`].length,
      0,
    ),
  );
});

test("a JavaScript file no root reaches fails the inventory", (context) => {
  const app = buildOf(context, { ...PLAYER, ...PARENT, "assets/stray-h.js": "export {};" });
  assert.throws(() => inventoryOf(app, "worker"), /no root reaches assets\/stray-h\.js:/u);
});

test("the parent page's files are told apart from the Playroom's, a shared one in both", (context) => {
  const inventory = inventoryOf(buildOf(context, { ...PLAYER, ...PARENT }), "worker");
  const classes = Object.fromEntries(inventory.files.map((file) => [file.file, file.classes]));
  assert.deepEqual(classes["parent.html"], ["parent eager"]);
  assert.deepEqual(classes["assets/parent-p.js"], ["parent eager"]);
  assert.deepEqual(classes["assets/dialogs-q.js"], ["parent lazy"]);
  assert.deepEqual(classes["assets/vue-b.js"], ["eager", "parent eager"]);
});
test("an import of a file the build does not hold fails the inventory", (context) => {
  const app = buildOf(context, {
    ...PLAYER,
    "assets/plan-f.js": 'import "./gone.js";\nexport const plan = 1;',
  });
  assert.throws(
    () => inventoryOf(app, "worker"),
    /plan-f\.js: imports \.\/gone\.js, which the build/u,
  );
});

test("an import() of a form the inventory does not read fails it", (context) => {
  // A variable, after a line comment and a line break; a template with a substitution, whose file the page also
  // reaches (so no unreached file would show the lost Worker edge).
  for (const call of [
    "import(`./${name}.js`)",
    "import // chunk\n(name)",
    "import(`data:text/javascript,${encodeURIComponent(name)}`)",
    "import(`data:text/javascript;charset=utf-8,${encodeURIComponent?.(name)}`)",
    "import(`data:text/javascript;charset=utf-8,${encodeURIComponent(...[name])}`)",
    'import(name ? "./compiler-g.js" : (name = URL.createObjectURL(new Blob([name]))))',
    "import(name = `./compiler-g.js`)",
  ]) {
    const app = buildOf(context, {
      ...PLAYER,
      "assets/index-a.js": `${PLAYER["assets/index-a.js"]}\nimport "./compiler-g.js";`,
      "assets/engine-host-e.js": `import { plan } from "./plan-f.js";\nconst name = "compiler-g";\nconst compile = () => ${call};`,
    });
    assert.throws(
      () => inventoryOf(app, "worker"),
      /engine-host-e\.js: an import\(\) of a form/u,
      call,
    );
  }
});

test("text that only looks like an import, in a string or a comment, is none", (context) => {
  const app = buildOf(context, {
    ...PLAYER,
    "assets/plan-f.js":
      'export const plan = 1;\n// import(name) and import "./gone.js"\nPromise.resolve(`import (name)`).then(postMessage);\nconst text = "import(\'./gone.js\')";',
  });
  const inventory = inventoryOf(app, "worker");
  assert.deepEqual(inventory.files.find((file) => file.file === "assets/plan-f.js").classes, [
    "Worker",
  ]);
});

test("the generated-build loader's import() of a module it makes adds no file", (context) => {
  const app = buildOf(context, {
    "index.html": "",
    "assets/engine.worker-a.js":
      "let n;const load=t=>`process`in globalThis?import(`data:text/javascript;charset=utf-8,${encodeURIComponent(t)}`):import(n=URL.createObjectURL(new Blob([t],{type:`text/javascript`})));",
  });
  assert.deepEqual(
    inventoryOf(app, "worker").files.map((file) => [file.file, file.classes]),
    [
      ["assets/engine.worker-a.js", ["Worker"]],
      ["index.html", ["eager"]],
    ],
  );
});
