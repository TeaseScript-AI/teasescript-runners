import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

// Requires `pnpm run build:player` (part of `pnpm run build`).
const buildRoot = resolve(import.meta.dirname, "../../player-app");
const developmentMarkers = ["Stage media fixture", "development illustration"];
// A text of the development scenarios, one of the generator and one of the compiler's parser, which only the engine
// Worker's scenario `prepare` loads.
const scenarioMarkers = [
  "Coastal Guide",
  "JavaScript generation does not admit",
  "Expected a button timeout after",
];

test("the default Playroom build statically loads no development preview content", async () => {
  const html = await readFile(resolve(buildRoot, "index.html"), "utf8");
  const entry = /<script type="module"[^>]* src="\/player\/assets\/([^"]+\.js)"/u.exec(html)?.[1];
  assert.ok(entry, "The Playroom build has no module entry");

  // Follow only static imports: the development preview must stay behind its dynamic `?dev` import.
  const loaded = new Map<string, string>();
  const pending = [entry];
  while (pending.length > 0) {
    const chunk = pending.pop()!;
    if (loaded.has(chunk)) continue;
    const source = await readFile(resolve(buildRoot, "assets", chunk), "utf8");
    loaded.set(chunk, source);
    for (const match of source.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/gu)) {
      pending.push(match[1]!);
    }
  }
  for (const [chunk, source] of loaded) {
    for (const marker of developmentMarkers) {
      assert.ok(!source.includes(marker), `${chunk} statically loads "${marker}"`);
    }
  }

  const assets = await readdir(resolve(buildRoot, "assets"));
  const preview = assets.find((name) => /^DevelopmentPreview-.+\.js$/u.test(name));
  assert.ok(preview, "The opt-in development preview chunk is missing");
  const previewSource = await readFile(resolve(buildRoot, "assets", preview), "utf8");
  assert.ok(developmentMarkers.every((marker) => previewSource.includes(marker)));
});

test("the engine Worker's host statically loads no development scenario, no generator and no compiler; only an import() reaches them", async () => {
  const assets = resolve(buildRoot, "assets");
  const names = (await readdir(assets)).filter((name) => name.endsWith(".js"));
  const text = new Map(
    await Promise.all(
      names.map(async (name) => [name, await readFile(resolve(assets, name), "utf8")] as const),
    ),
  );
  const imported = (source: string, pattern: RegExp) =>
    [...source.matchAll(pattern)].map((match) => match[1]!);
  const statics = (source: string) => imported(source, /(?:from|import)\s*"\.\/([^"]+\.js)"/gu);
  const dynamics = (source: string) => imported(source, /import\(\s*["'`]\.\/([^"'`]+\.js)["'`]/gu);
  const graph = (entry: string, follow: (source: string) => string[]) => {
    const seen = new Set<string>();
    const pending = [entry];
    while (pending.length > 0) {
      const name = pending.pop()!;
      if (seen.has(name) || !text.has(name)) continue;
      seen.add(name);
      pending.push(...follow(text.get(name)!));
    }
    return seen;
  };
  // The Worker's entry only loads its host, by `import()`, and no chunk imports the entry (`engine.worker.ts` says why);
  // the host's static graph is what every Worker start loads.
  const entry = names.find((name) => /^engine\.worker-.+\.js$/u.test(name));
  assert.ok(entry, "The Playroom build has no engine Worker entry");
  const [host] = dynamics(text.get(entry)!);
  assert.ok(
    host !== undefined && text.has(host),
    "The engine Worker's entry imports no host chunk",
  );
  assert.deepEqual(
    statics(text.get(entry)!),
    [],
    "The engine Worker's entry imports a chunk statically",
  );
  for (const [name, source] of text)
    assert.ok(
      ![...statics(source), ...dynamics(source)].includes(entry),
      `${name} imports the engine Worker's entry`,
    );
  const loaded = graph(host, statics);
  const reachable = graph(host, (source) => [...statics(source), ...dynamics(source)]);
  for (const marker of scenarioMarkers) {
    for (const chunk of loaded)
      assert.ok(!text.get(chunk)!.includes(marker), `${chunk} statically loads "${marker}"`);
    assert.ok(
      [...reachable].some((chunk) => text.get(chunk)!.includes(marker)),
      `No chunk the host imports holds "${marker}"`,
    );
  }
});

// Nothing else runs the inventory regularly, so a build it could not read went unseen (#9213).
test("the inventory of the build's files knows what loads each of them", async () => {
  // The path stands in the import itself: elsewhere it would make this file, which needs the app's build, a tool test.
  // EVIDENCE: tools/player-gate/artifacts.mjs exports `fileClasses`, which throws for a file it cannot class.
  const { fileClasses } = (await import("../../../tools/player-gate/artifacts.mjs" as string)) as {
    fileClasses: (app: string) => Map<string, string[]>;
  };
  assert.deepEqual(fileClasses(buildRoot).get("parent.html"), ["parent eager"]);
});

// `build:tree` is what a worker's tree builds (`sx-tree`): what the compiled suite reads, the TypeScript, the Playroom app
// and its test modules, so that the Playroom tests run there; `build` is the same with the Playroom's typecheck beside them
test("build:tree builds what the compiled suite reads: the TypeScript, the Playroom app and its test modules", async () => {
  const parsed: unknown = JSON.parse(
    await readFile(resolve(import.meta.dirname, "../../../package.json"), "utf8"),
  );
  assert.ok(typeof parsed === "object" && parsed !== null && "scripts" in parsed);
  const scripts = new Map(Object.entries(Object(parsed.scripts)).map(([k, v]) => [k, String(v)]));
  const steps = (script: string) =>
    script
      .split(/\s*&&\s*/u)
      .flatMap((step) =>
        step.startsWith("node tools/check/run-parallel.mjs ")
          ? step.split(" ").slice(2)
          : [step.replace(/^pnpm run /u, "")],
      );
  assert.deepEqual(steps(scripts.get("build:tree")!), [
    "build:typescript",
    "build:player",
    "build:player-test-modules",
  ]);
  assert.deepEqual(steps(scripts.get("build")!), [
    "build:typescript",
    "typecheck:player",
    "build:player",
    "build:player-test-modules",
  ]);
  // (the two Playroom outputs that `build:typescript` alone leaves out, which the Playroom tests read)
  for (const output of [
    "player-app/index.html",
    "player-test-modules/player/vue/src/session/usePlayerSession.js",
  ])
    assert.ok(existsSync(resolve(import.meta.dirname, "../..", output)), `dist/${output}`);
});
