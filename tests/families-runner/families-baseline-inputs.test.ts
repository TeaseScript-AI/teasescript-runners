import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import {
  baselineKey,
  baselines,
  FILLABLE,
  LEDGER,
  runner,
  SRC,
  storable,
  writeSrc,
  writeLibrary,
} from "../helpers/families-runner/families-runner-stand-ins.js";

// The files a baseline depends on (`baseline-inputs.mjs`, its list `baseline-inputs.txt`) and the key they give
// (`identityOf` in `baseline-key.mjs`).
const script = resolve(process.cwd(), "tests/families/baseline-inputs.mjs");
type Inputs = {
  inputsOf: (root: string) => string[];
  render: (inputs: string[]) => string;
  LOADS: Record<string, string[]>;
  SET_LOADS: string[];
};
type Identity = { version: number; src: string | null };
type BaselineKey = { identityOf: (tree: string) => Identity };

/**
 * A small tree: the runner's roots (the oracle modules a run reads, the work ledger, the fixture area's generator), a
 * family, and files no root imports: the library's entry and what only it imports.
 */
const TREE: Record<string, string> = {
  "tests/helpers/type-core-oracles-publication.ts":
    'import type { A } from "../../src/a.js";\nexport { b } from "../../src/b.js";\n',
  "tests/helpers/type-core-oracles-modes.ts": "export const m = 1;\n",
  "tests/helpers/type-core-oracles-answers.ts": "export const q = 1;\n",
  "tests/helpers/type-core-oracles-stops.ts": "export const s = 1;\n",
  "tests/helpers/type-core-oracles.ts":
    'export * from "./type-core-oracles-publication.js";\nexport { emit } from "../../src/compiler/javascript/emit.js";\n',
  "src/a.ts": 'export type A = number;\nexport const later = () => import("./c.js");\n',
  "src/b.ts": "export const b = 1;\n",
  "src/c.ts": "export const c = 1;\n",
  "src/type-inference/core/budget.ts": 'import { b } from "../../b.js";\nexport const x = b;\n',
  "src/compiler/javascript/emit.ts": "export const emit = 1;\n",
  "tests/families/run.mjs": 'import { y } from "./sources.mjs";\nexport const z = y;\n',
  "tests/families/sources.mjs": "export const y = 1;\n",
  "tests/families/README.md": "# Families\n",
  "tools/corpus/fixture/fixture.mjs":
    'import { readFixture } from "../../../dist/tests/helpers/type-core/type-core-fixture.js";\nexport const f = readFixture;\n',
  "tests/helpers/type-core/type-core-fixture.ts": "export const readFixture = () => 1;\n",
  "tests/fixtures/type-core/cells.jsonl": "{}\n",
  // (the set's and the packages' loads, `SET_LOADS`, but the two above)
  "src/compiler.ts": "export const compile = 1;\n",
  "src/type-inference/core/answers.ts": "export const answers = 1;\n",
  "src/type-inference/core/backend.ts": "export const backend = 1;\n",
  "src/type-inference/core/check-result/check-result.ts": "export const result = 1;\n",
  "tests/helpers/type-core-analysis.ts": "export const analysis = 1;\n",
  "tests/helpers/type-core-held-host.ts": "export const host = 1;\n",
};

const withTree = async (run: (root: string) => Promise<void>, files = TREE) => {
  const root = mkdtempSync(join(tmpdir(), "families-baseline-inputs-"));
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    await run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const inputs = async (): Promise<Inputs> => {
  const loaded: Inputs = await import(pathToFileURL(script).href);
  return loaded;
};

test("the list holds the runner's roots' import closure, every family file but Markdown, and the data they read", async () => {
  const { inputsOf } = await inputs();
  await withTree(async (root) => {
    // (a type-only import, a re-export and a literal `import()` are followed; a file nothing imports is not listed)
    assert.deepEqual(inputsOf(root), [
      "src/a.ts",
      "src/b.ts",
      "src/c.ts",
      "src/compiler.ts",
      "src/type-inference/core/answers.ts",
      "src/type-inference/core/backend.ts",
      "src/type-inference/core/budget.ts",
      "src/type-inference/core/check-result/check-result.ts",
      "tests/families/run.mjs",
      "tests/families/sources.mjs",
      "tests/fixtures/type-core/cells.jsonl",
      "tests/helpers/type-core-analysis.ts",
      "tests/helpers/type-core-held-host.ts",
      "tests/helpers/type-core-oracles-answers.ts",
      "tests/helpers/type-core-oracles-modes.ts",
      "tests/helpers/type-core-oracles-publication.ts",
      "tests/helpers/type-core-oracles-stops.ts",
      "tests/helpers/type-core/type-core-fixture.ts",
      "tools/corpus/fixture/fixture.mjs",
    ]);
  });
  // a followed source that imports by a computed name: the list cannot name its target
  await withTree(
    async (root) => {
      assert.throws(() => inputsOf(root), /src\/c\.ts imports a module by a computed name/u);
    },
    { ...TREE, "src/c.ts": 'const name = "./b.js";\nexport const c = () => import(name);\n' },
  );
  // a followed source that reads a file by path, not listed in DATA: the list cannot know the file
  await withTree(
    async (root) => {
      assert.throws(() => inputsOf(root), /src\/c\.ts reads a file by its path/u);
    },
    {
      ...TREE,
      "src/c.ts":
        'import { readFileSync } from "node:fs";\nexport const c = () => readFileSync("x");\n',
    },
  );
});

test("check:baseline-inputs fails on a list that is not what the script writes, and says to run it", async () => {
  await withTree(async (root) => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
    const stale = run("--check");
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /run node tests\/families\/baseline-inputs\.mjs/u);
    assert.equal(run().status, 0);
    assert.equal(run("--check").status, 0);
  });
});

test("the set's and the packages' loads from a tree are the roots SET_LOADS names, each by a name the test reads", async () => {
  const { SET_LOADS } = await inputs();
  // a load is `imp("…")`, `imp` declared as `IMP` once a function, or `import(pathToFileURL(path.join(<dist>, "…",
  // …)).href)`; any other `imp`, its declaration or `import()` fails: what it loads cannot be named here
  const IMP = "const imp = (file) => import(pathToFileURL(path.join(dist, file)).href);";
  const joined = (node: ts.Expression | undefined): string | null => {
    if (node === undefined || !ts.isPropertyAccessExpression(node) || node.name.text !== "href")
      return null;
    const url = node.expression;
    if (!ts.isCallExpression(url) || url.expression.getText() !== "pathToFileURL") return null;
    const [join, ...more] = url.arguments;
    if (join === undefined || more.length > 0 || !ts.isCallExpression(join)) return null;
    const parts = join.expression.getText() === "path.join" ? join.arguments.slice(1) : [];
    return parts.length > 0 && parts.every(ts.isStringLiteral)
      ? parts.map((part) => part.text).join("/")
      : null;
  };
  const loads = new Set<string>();
  for (const runner of ["tests/families/plans.mjs", "tests/families/packages.mjs"]) {
    const text = readFileSync(resolve(process.cwd(), runner), "utf8");
    const source = ts.createSourceFile(runner, text, ts.ScriptTarget.Latest, true);
    const loaders = new Map<ts.Node | undefined, number>();
    const visit = (node: ts.Node): void => {
      const load = (file: string | null, call: ts.Node) => {
        assert.notEqual(
          file,
          null,
          `${runner}: ${call.getText()} loads a module this test cannot name`,
        );
        loads.add(file!.replace(/\.js$/u, ".ts"));
      };
      if (ts.isIdentifier(node) && node.text === "imp") {
        const { parent } = node;
        if (ts.isVariableDeclaration(parent) && parent.name === node) {
          assert.equal(
            parent.parent.parent.getText(),
            IMP,
            `${runner}: \`imp\` is declared otherwise`,
          );
          const scope = ts.findAncestor(parent, ts.isFunctionLike);
          loaders.set(scope, (loaders.get(scope) ?? 0) + 1);
          assert.equal(
            loaders.get(scope),
            1,
            `${runner}: \`imp\` is declared twice in one function`,
          );
        } else if (ts.isCallExpression(parent) && parent.expression === node) {
          const [file, ...more] = parent.arguments;
          load(
            file !== undefined && ts.isStringLiteral(file) && more.length === 0 ? file.text : null,
            parent,
          );
        } else assert.fail(`${runner}: \`imp\` in ${parent.getText()} is not called by its name`);
      }
      const impBody =
        node.parent !== undefined &&
        ts.isArrowFunction(node.parent) &&
        ts.isVariableDeclaration(node.parent.parent) &&
        node.parent.parent.name.getText() === "imp";
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        !impBody
      )
        load(node.arguments.length === 1 ? joined(node.arguments[0]) : null, node);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual([...loads].sort(), [...SET_LOADS].sort());
});

test("the key moves with tsconfig.json, what of package.json the build reads, the files its scripts name and the held host, not with another script; a script it cannot read is refused", async () => {
  const baselines: BaselineKey = await import(pathToFileURL(baselineKey).href);
  const PACKAGE = {
    name: "p",
    imports: { "#a": { node: "./n.js", import: "./i.js" } },
    scripts: {
      test: "a",
      "build:typescript": "pnpm run emit",
      emit: "node tools/emit.mjs",
      "build:tree": "node tools/check/run-parallel.mjs player",
      player: "vite build --config vite.config.ts",
    },
  };
  const TSCONFIG =
    '{\n  // emit\n  "compilerOptions": { "target": "ES2025", "noUnusedLocals": true }\n}\n';
  await withTree(
    async (root) => {
      const run = (...args: string[]) =>
        spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
      const keyAfter = (file: string, text: string) => {
        writeFileSync(join(root, file), text);
        assert.equal(run().status, 0);
        return baselines.identityOf(root).src;
      };
      assert.equal(run().status, 0);
      const key = baselines.identityOf(root).src;
      const json = (value: unknown) => `${JSON.stringify(value)}\n`;
      // package.json changed and the list not written again: the check fails and names the build file
      writeFileSync(join(root, "package.json"), json({ ...PACKAGE, name: "q" }));
      const stale = run("--check");
      assert.equal(stale.status, 1);
      assert.match(stale.stderr, /baseline-build\.json/u);
      // a script the build runs that runs what the list cannot name is refused, naming the script: a pnpm pattern, a
      // shell separator, a path outside the tree, a file node finds by another name, a folder
      for (const command of [
        "pnpm run /emit/",
        "node tools/emit.mjs; pnpm run test",
        `node ../${basename(root)}/tools/emit.mjs`,
        "node tools/emit",
        "node tools",
      ]) {
        writeFileSync(
          join(root, "package.json"),
          json({ ...PACKAGE, scripts: { ...PACKAGE.scripts, "build:typescript": command } }),
        );
        const refused = run();
        assert.notEqual(refused.status, 0, command);
        assert.ok(refused.stderr.includes(`script build:typescript runs \`${command}\``), command);
      }
      writeFileSync(join(root, "package.json"), json(PACKAGE));
      // (each planted change alone: the file as it was after it, which the next run writes from)
      for (const [file, planted, moves] of [
        ["tsconfig.json", TSCONFIG.replace("true", "false"), true],
        ["package.json", json({ ...PACKAGE, name: "q" }), true],
        [
          "package.json",
          json({ ...PACKAGE, imports: { "#a": { import: "./i.js", node: "./n.js" } } }),
          true,
        ],
        [
          "package.json",
          json({ ...PACKAGE, scripts: { ...PACKAGE.scripts, emit: "node ./tools/emit.mjs" } }),
          true,
        ],
        ["tools/emit.mjs", "export const emit = 2;\n", true],
        ["tools/check/run-parallel.mjs", "export const parallel = 2;\n", true],
        ["vite.config.ts", "export default { base: '/x/' };\n", true],
        ["package.json", json({ ...PACKAGE, scripts: { ...PACKAGE.scripts, test: "b" } }), false],
        ["package.json", json({ ...PACKAGE, devDependencies: { x: "1" } }), false],
        ["package.json", `\uFEFF${json(PACKAGE)}`, false],
        ["tests/helpers/type-core-held-host.ts", "export const host = 2;\n", true],
      ] as const) {
        const was = readFileSync(join(root, file), "utf8");
        assert.equal(keyAfter(file, planted) !== key, moves, `${file}: ${planted}`);
        writeFileSync(join(root, file), was);
      }
    },
    {
      ...TREE,
      "package.json": `${JSON.stringify(PACKAGE)}\n`,
      "tsconfig.json": TSCONFIG,
      "tools/emit.mjs": "export const emit = 1;\n",
      "tools/check/run-parallel.mjs": "export const parallel = 1;\n",
      "vite.config.ts": "export default {};\n",
    },
  );
});

test("a baseline's key moves with a listed file and not with another, in a tree with the list", async () => {
  const { inputsOf, render } = await inputs();
  const baselines: BaselineKey = await import(pathToFileURL(baselineKey).href);
  const { identityOf } = baselines;
  await withTree(async (root) => {
    const before = identityOf(root);
    assert.equal(before.version, 3);
    writeFileSync(join(root, "tests/families/baseline-inputs.txt"), render(inputsOf(root)));
    const listed = identityOf(root);
    assert.equal(listed.version, 4);
    assert.match(listed.src ?? "", /^[0-9a-f]{40}$/u);
    writeFileSync(join(root, "src/compiler/javascript/emit.ts"), "export const emit = 2;\n");
    assert.equal(identityOf(root).src, listed.src);
    writeFileSync(join(root, "src/b.ts"), "export const b = 2;\n");
    assert.notEqual(identityOf(root).src, listed.src);
    // a listed file the tree lacks: an error, not a line left out
    rmSync(join(root, "src/c.ts"));
    assert.throws(() => identityOf(root), /lacks src\/c\.ts/u);
  });
});

/** A preload that appends the URL of every module its process loads to the file `LOADED_MODULES` names. */
const RECORDER = `import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, next) {
    appendFileSync(process.env.LOADED_MODULES, url + "\\n");
    return next(url, context);
  },
});
`;

test("the repository's list holds every module a families run on the built tree loads, and leaves the JavaScript emitter out", async () => {
  const root = process.cwd();
  const listed = readFileSync(resolve(root, "tests/families/baseline-inputs.txt"), "utf8").split(
    "\n",
  );
  assert.equal(listed[0], "# generated by tests/families/baseline-inputs.mjs");
  // (the compile's nesting measure, which imports nothing of the emitter, is the generator's one module it loads)
  assert.ok(
    !listed.some(
      (file) =>
        file.startsWith("src/compiler/javascript/") &&
        file !== "src/compiler/javascript/structure-depth.ts",
    ),
  );
  // one source of a family area with both checks and one of the fixture area, run by the runner and its child with
  // every module either loads recorded: each a listed file, by its source where `dist/` holds its build; the build
  // lacks nothing the runner reads (`capabilitiesOf`, the checks proposal's item 26)
  const { generatorsOf, placeOf } = await import(
    pathToFileURL(resolve(root, "tests/families/sources.mjs")).href
  );
  const directory = mkdtempSync(join(tmpdir(), "families-baseline-inputs-"));
  try {
    const recorder = join(directory, "recorder.mjs");
    const loaded = join(directory, "loaded.txt");
    writeFileSync(recorder, RECORDER);
    for (const area of ["tests/families/stops", "tools/corpus/fixture"]) {
      const generators: { name: string; checks: string[]; sources: unknown[] }[] =
        await generatorsOf(resolve(root, area));
      const generator = generators.find(({ checks }) => checks.includes("stops")) ?? generators[0]!;
      const items = join(directory, "items.txt");
      writeFileSync(items, `${placeOf(generator.name, generator.sources[0])}\n`);
      const ran = spawnSync(
        process.execPath,
        [runner, resolve(root, area), root, root, "--items", items],
        {
          encoding: "utf8",
          // (its own preloads only: the test runner's would be recorded too)
          env: {
            ...process.env,
            NODE_OPTIONS: `--import=${pathToFileURL(recorder).href}`,
            LOADED_MODULES: loaded,
          },
        },
      );
      assert.equal(ran.status, 0, ran.stderr);
      assert.deepEqual(JSON.parse(ran.stdout.trim().split("\n").at(-1)!).capabilities, {
        base: [],
        head: [],
      });
    }
    const files = new Set(
      readFileSync(loaded, "utf8")
        .split("\n")
        .filter((url) => url.startsWith("file:"))
        .map((url) => relative(root, fileURLToPath(url)).replace(/^dist\//u, ""))
        .filter((file) => !file.startsWith("..") && !file.startsWith("node_modules/"))
        .map(
          (file) =>
            [file.replace(/\.js$/u, ".ts"), file.replace(/\.mjs$/u, ".mts")].find((source) =>
              existsSync(resolve(root, source)),
            ) ?? file,
        ),
    );
    // (every root was loaded: the record holds the run)
    const { LOADS } = await inputs();
    for (const file of Object.values(LOADS).flat()) assert.ok(files.has(file), file);
    assert.deepEqual(
      [...files].filter((file) => !listed.includes(file)),
      [],
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a head run against a stored base with --store stores the head's shard as --store alone stores it", () => {
  const directory = mkdtempSync(join(tmpdir(), "families-baseline-inputs-"));
  try {
    const names = ["same", "changed", "throws", "stopped", "ends", "alike"];
    const tree = (name: string, sha: string) => {
      const folder = join(directory, name);
      mkdirSync(join(folder, "dist", "tests", "helpers"), { recursive: true });
      writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
      writeFileSync(join(folder, "package-lock.json"), "{}\n");
      writeLibrary(folder, storable(name === "head"));
      writeFileSync(join(folder, ".sha"), `${sha.repeat(40)}\n`);
      writeSrc(folder);
      mkdirSync(join(folder, "tests", "families", "area"), { recursive: true });
      writeFileSync(
        join(folder, "tests", "families", "area", "stored.mjs"),
        `export const cases = ${JSON.stringify(names.map((n) => [n, n]))};\n`,
      );
      return folder;
    };
    const base = tree("base", "1");
    const head = tree("head", "4");
    const area = join(base, "tests", "families", "area");
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [runner, area, ...args], { encoding: "utf8" });
    const shardOf = (store: string) =>
      readFileSync(join(store, SRC, "area", "0of1.runs.jsonl"), "utf8");
    const root = join(directory, "baselines");
    assert.notEqual(run(base, "--store", root, "--shard", "0/1").status, 2);
    // (the head differs from the stored base: exit 1, as against a baseline alone)
    const headStore = join(directory, "head-store");
    const compared = run(
      head,
      "--baseline",
      join(root, SRC, "area"),
      "--store",
      headStore,
      "--shard",
      "0/1",
    );
    assert.equal(compared.status, 1, compared.stderr);
    assert.ok(JSON.parse(compared.stdout.trim().split("\n").at(-1)!).differences > 0);
    const alone = join(directory, "alone");
    assert.notEqual(run(head, "--store", alone, "--shard", "0/1").status, 2);
    assert.equal(shardOf(headStore), shardOf(alone));
    assert.equal(
      readFileSync(join(headStore, SRC, "MANIFEST"), "utf8").split("\n")[0],
      "baseline 3",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a stored replay's head side: shards of two areas, each its own job from one head seed, import into one baseline", async () => {
  const directory = mkdtempSync(join(tmpdir(), "families-baseline-inputs-"));
  try {
    const at = (...parts: string[]) => join(directory, ...parts);
    // (a built tree with the tools and two areas, `area` holding `ends`, which stalls: index 1, shard 1 of 16)
    const tree = (name: string, sha: string, src: string) => {
      const folder = at(name);
      for (const part of ["dist/src/type-inference/core", "dist/tests/helpers", "src"])
        mkdirSync(join(folder, part), { recursive: true });
      writeFileSync(join(folder, "src", "a.ts"), src);
      writeFileSync(join(folder, "dist", "src", "a.js"), "compiled\n");
      writeFileSync(join(folder, "dist", "src", "type-inference", "core", "budget.js"), LEDGER);
      writeLibrary(folder, FILLABLE);
      writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
      writeFileSync(join(folder, "package-lock.json"), "{}\n");
      writeFileSync(join(folder, ".sha"), `${sha.repeat(40)}\n`);
      for (const tool of [
        "baseline-key",
        "baselines",
        "coverage",
        "frame-forms",
        "frames",
        "plan",
        "run-child",
        "run-clock",
        "run-contract",
        "run-results",
        "run",
        "sources",
        "split",
        "units",
      ])
        cpSync(
          join("tests", "families", `${tool}.mjs`),
          join(folder, "tests", "families", `${tool}.mjs`),
        );
      for (const [area, cases] of [
        ["area", ["same", "ends"]],
        ["other", ["alike"]],
      ] as const) {
        mkdirSync(join(folder, "tests", "families", area), { recursive: true });
        writeFileSync(
          join(folder, "tests", "families", area, "stored.mjs"),
          `export const cases = ${JSON.stringify(cases.map((n) => [n, n]))};\n`,
        );
      }
      return folder;
    };
    const base = tree("base", "1", "a\n");
    const head = tree("head", "4", "b\n");
    const { identityOf } = await import(pathToFileURL(baselineKey).href);
    const baseName: string = identityOf(base).src;
    const headName: string = identityOf(head).src;
    const env = { ...process.env, HOME: directory, TMPDIR: at() };
    const tool = (...args: string[]) =>
      spawnSync(process.execPath, [baselines, ...args], { encoding: "utf8" });
    const said = (result: { stdout: string }) =>
      JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    for (const area of ["area", "other"]) {
      const stored = spawnSync(
        process.execPath,
        [
          runner,
          join(base, "tests", "families", area),
          base,
          "--store",
          at("work", "baselines"),
          "--shard",
          "0/1",
        ],
        { encoding: "utf8" },
      );
      // (exit 1 for `area`: `ends` stalls, a run to read)
      assert.equal(stored.status, area === "area" ? 1 : 0, stored.stderr);
      assert.equal(said(stored).verified, true);
    }
    // the jobs as `compiler-replay submit --store` queues them: the head seed, then a shard of each area
    const submit = await import(
      pathToFileURL(resolve("tools", "compiler-replay", "submit.mjs")).href
    );
    // (each job's results its `--in-result` names, by its name, under its `$SX_IN`)
    const job = (args: string[], name: string, exit: number, results: string[] = []) => {
      mkdirSync(at(name, "out"), { recursive: true });
      mkdirSync(at(name, "in"));
      for (const result of results) cpSync(at(result), at(name, "in", result), { recursive: true });
      const ran = spawnSync("bash", ["-c", args.at(-1)!], {
        encoding: "utf8",
        env: {
          ...env,
          SX_TREE_base: base,
          SX_TREE_head: head,
          SX_OUT: at(name, "out"),
          SX_IN: at(name, "in"),
        },
      });
      const logs = readdirSync(at(name, "out"))
        .filter((file) => file.endsWith(".log"))
        .map((file) => readFileSync(at(name, "out", file), "utf8"));
      assert.equal(ran.status, exit, `${name}: ${ran.stdout}${ran.stderr}${logs.join("")}`);
    };
    job(submit.seedSubmission(head, { owner: "o", prefix: "p" }), "seed", 0);
    const areas = [
      { name: "area", folder: "tests/families/area" },
      { name: "other", folder: "tests/families/other" },
    ];
    const settings = {
      owner: "o",
      prefix: "p",
      baseline: true,
      baseSrc: baseName,
      stored: { seed: "seed", shards: { area: 16, other: 16 } },
      areas,
      full: true,
    };
    // (the plan job, which every shard reads, #3304)
    job(submit.planSubmission(base, head, settings), "plan", 0);
    const all = submit.submissions(base, head, { ...settings, plan: "plan" });
    const shards = [
      ["area", 1],
      ["other", 0],
    ] as const;
    for (const [area, index] of shards)
      job(
        submit.shardOf(
          all.find((args: string[]) => args[1] === `${area}-{i}of{n}`),
          index,
        ),
        `${area}-job`,
        area === "area" ? 1 : 0,
        ["seed", "plan"],
      );
    // every job's MANIFEST and PLANs the seed's, its build named; both shards imported into one baseline, verified
    const store = (area: string) => at(`${area}-job`, "out", "head-store");
    const manifest = (area: string) =>
      readFileSync(join(store(area), headName, "MANIFEST"), "utf8");
    assert.equal(manifest("area"), manifest("other"));
    assert.match(manifest("area"), /^compiled [0-9a-f]+$/mu);
    const central = at("central");
    for (const [area, index] of shards) {
      assert.equal(tool("import", central, store(area)).status, 0);
      const listing = at(`${area}-job`, "stalls.json");
      const shard = join(store(area), headName, area, `${index}of16.runs.jsonl`);
      assert.equal(tool("stalls", shard, area, `${index}/16`, listing).status, 0);
      const imported = tool("import", central, store(area), area, `${index}/16`, listing);
      assert.equal(said(imported).verified, true, imported.stdout);
    }
    const status = tool("status", central, headName);
    assert.equal(status.status, 1, status.stdout);
    assert.match(status.stdout, /area partial 1\/16/u);
    assert.match(status.stdout, /other partial 1\/16/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
