import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// The runner's discovery (`sources.mjs`): an area's generators are its top-level `.mjs` files; an area with none there
// holds groups, one level of subfolders, whose top-level `.mjs` files are its generators (C0).
const sources = pathToFileURL(resolve(process.cwd(), "tests/families/sources.mjs")).href;
const baselines = pathToFileURL(resolve(process.cwd(), "tests/families/baselines.mjs")).href;

type Generator = { name: string; file: string; sources: unknown[] };
type Sources = {
  generatorFiles: (folder: string) => string[];
  generatorsOf: (folder: string) => Promise<Generator[]>;
  holdsGenerators: (folder: string) => boolean;
  renamedIn: (families: string) => Map<string, Map<string, { id: string; sources: string }>>;
  sourcesKey: (sources: unknown[]) => string;
  verifiedRenames: (families: string) => Promise<Map<string, Map<string, string>>>;
};

/** A stand-in generator: its cases. */
const generator = (cases: string[]) =>
  `export const cases = ${JSON.stringify(
    cases.map((name) => [name, `let ${name} = 1\nexit\n`]),
  )};\n`;

const area = (root: string, name: string, files: Record<string, string>) => {
  const folder = join(root, name);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(folder, file, ".."), { recursive: true });
    writeFileSync(join(folder, file), text);
  }
  return folder;
};

const withRoot = async (run: (root: string, s: Sources) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), "families-discovery-"));
  try {
    const loaded: Sources = await import(sources);
    await run(root, loaded);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test("an area of groups is read one level deep, each generator in id order with its path in the area", async () => {
  await withRoot(async (root, { generatorsOf, holdsGenerators }) => {
    const folder = area(root, "grouped", {
      "b-group/x.mjs": generator(["x"]),
      "a-group/z.mjs": generator(["z"]),
      "a-group/y.mjs": generator(["y"]),
    });
    assert.equal(holdsGenerators(folder), true);
    assert.deepEqual(
      (await generatorsOf(folder)).map(({ name, file }) => [name, file]),
      [
        ["x.mjs", "b-group/x.mjs"],
        ["y.mjs", "a-group/y.mjs"],
        ["z.mjs", "a-group/z.mjs"],
      ],
    );
  });
});

test("a group's own subfolder is not read", async () => {
  await withRoot(async (root, { generatorFiles }) => {
    const folder = area(root, "grouped", {
      "group/x.mjs": generator(["x"]),
      "group/deeper/y.mjs": generator(["y"]),
    });
    assert.deepEqual(generatorFiles(folder), ["group/x.mjs"]);
  });
});

test("an area with a top-level generator reads none of its subfolders, as property/'s tool modules", async () => {
  await withRoot(async (root, { generatorFiles, generatorsOf }) => {
    // (a tool module that throws where imported: a subfolder beside a top-level generator is never read)
    const folder = area(root, "tooled", {
      "top.mjs": generator(["top"]),
      "lib/tool.mjs": 'throw new Error("a tool module was imported as a generator");\n',
      "bin/run.mjs": 'throw new Error("a tool module was imported as a generator");\n',
    });
    assert.deepEqual(generatorFiles(folder), ["top.mjs"]);
    assert.deepEqual(
      (await generatorsOf(folder)).map(({ name }) => name),
      ["top.mjs"],
    );
  });
  // the property area itself: its one generator, never its tool modules under lib/, bin/, test/, adapters/, families/
  const { generatorFiles }: Sources = await import(sources);
  assert.deepEqual(generatorFiles(resolve(process.cwd(), "tests/families/property")), [
    "s8-stores.mjs",
  ]);
});

test("a generator moved into a group keeps its sources' places and its area's PLAN", async () => {
  const { planOf }: { planOf: (area: string, generators: Generator[], shards: number) => string } =
    await import(baselines);
  await withRoot(async (root, { generatorsOf }) => {
    const flat = area(root, "flat/area", {
      "one.mjs": generator(["a", "b"]),
      "two.mjs": generator(["c", "d", "e"]),
    });
    const grouped = area(root, "grouped/area", {
      "first/one.mjs": generator(["a", "b"]),
      "second/two.mjs": generator(["c", "d", "e"]),
    });
    assert.equal(
      planOf("area", await generatorsOf(grouped), 2),
      planOf("area", await generatorsOf(flat), 2),
    );
  });
});

test("an `id` export is refused, and the renames beside the areas are a closed set where read: each area one the runner finds, each old id no generator's, each id a generator's, one to one; an entry is used only where its generator has the renamed one's sources", async () => {
  await withRoot(async (root, { generatorsOf, renamedIn, sourcesKey, verifiedRenames }) => {
    const folder = area(root, "area", { "a.mjs": generator(["x"]), "b.mjs": generator(["y"]) });
    // (a tool beside the areas, as `run.mjs` is)
    writeFileSync(join(root, "run.mjs"), generator(["t"]));
    assert.deepEqual(renamedIn(root), new Map());
    const [a] = await generatorsOf(folder);
    const entry = (id: string) => ({ id, sources: sourcesKey(a!.sources) });
    const renames = (map: unknown) =>
      writeFileSync(join(root, "renamed.json"), JSON.stringify(map));
    renames({ area: { "old-a.mjs": entry("a.mjs"), "old-b.mjs": entry("b.mjs") } });
    assert.deepEqual(
      await verifiedRenames(root),
      new Map([["area", new Map([["old-a.mjs", "a.mjs"]])]]),
    );
    for (const [map, refusal] of [
      [{ area: { "b.mjs": entry("a.mjs") } }, /area: b\.mjs is a generator's id/u],
      [{ area: { "old.mjs": entry("c.mjs") } }, /old\.mjs maps to "c\.mjs", no generator's id/u],
      [
        { area: { "o1.mjs": entry("a.mjs"), "o2.mjs": entry("a.mjs") } },
        /two old ids map to a\.mjs/u,
      ],
      [{ other: { "old.mjs": entry("a.mjs") } }, /other is no area/u],
      [{ ".": { "old.mjs": entry("run.mjs") } }, /: \. is no area/u],
    ] as const) {
      renames(map);
      assert.throws(() => renamedIn(root), refusal);
    }
    writeFileSync(join(folder, "c.mjs"), `export const id = "a.mjs";\n${generator(["z"])}`);
    await assert.rejects(generatorsOf(folder), /c\.mjs exports an id/u);
  });
});

test("two generators with one id in two groups are refused", async () => {
  await withRoot(async (root, { generatorsOf }) => {
    const folder = area(root, "grouped", {
      "a/same.mjs": generator(["x"]),
      "b/same.mjs": generator(["y"]),
    });
    await assert.rejects(
      generatorsOf(folder),
      /a\/same\.mjs and b\/same\.mjs have one id, same\.mjs/u,
    );
  });
});

test("an area that does not exist is refused where it is read, and holds no generator", async () => {
  await withRoot(async (root, { generatorFiles, generatorsOf, holdsGenerators }) => {
    const missing = join(root, "missing");
    assert.equal(holdsGenerators(missing), false);
    assert.throws(() => generatorFiles(missing), /ENOENT/u);
    await assert.rejects(generatorsOf(missing), /ENOENT/u);
  });
});

test("a record made before its generator moved into a group finds its area by its id", async () => {
  await withRoot(async (root, { generatorsOf }) => {
    // (a tree's tools, and its area after `g.mjs` and `h.mjs` moved into a group)
    const families = join(root, "tests", "families");
    mkdirSync(families, { recursive: true });
    for (const tool of [
      "baseline-key.mjs",
      "baselines.mjs",
      "coverage.mjs",
      "frame-forms.mjs",
      "frames.mjs",
      "run-contract.mjs",
      "sources.mjs",
      "stalls.mjs",
    ])
      cpSync(join("tests", "families", tool), join(families, tool));
    const folder = area(families, "area", {
      "group/g.mjs": generator(["s"]),
      "group/h.mjs": generator(["t"]),
    });
    // an `--out` record from before the move: each stalled source by its generator's id alone, no `file`
    const out = join(root, "out.jsonl");
    const {
      sourcesOf,
    }: { sourcesOf: (generator: unknown) => { name: string; files: unknown; globals: unknown }[] } =
      await import(pathToFileURL(join(families, "sources.mjs")).href);
    const record = [];
    for (const { name, file } of await generatorsOf(folder)) {
      const [source] = sourcesOf(await import(pathToFileURL(join(folder, file)).href));
      record.push(
        JSON.stringify({
          generator: name,
          source: source!.name,
          files: source!.files,
          globals: source!.globals,
          stalled: { head: "units" },
        }),
      );
    }
    writeFileSync(out, `${record.join("\n")}\n`);
    const index = spawnSync(process.execPath, [join(families, "stalls.mjs"), out], {
      encoding: "utf8",
    });
    assert.notEqual(index.status, 2, index.stderr);
    assert.match(index.stdout, /"area":"area","generator":"g\.mjs"/u);
    assert.match(index.stdout, /"area":"area","generator":"h\.mjs"/u);
    // (an id is unique within its area only: where another area holds it too, the record names no area, and is refused)
    area(families, "other", { "group/g.mjs": generator(["u"]) });
    const twice = spawnSync(process.execPath, [join(families, "stalls.mjs"), out], {
      encoding: "utf8",
    });
    assert.equal(twice.status, 2, twice.stderr);
    assert.match(twice.stderr, /the generator g\.mjs is an id in (area and other|other and area)/u);
  });
});

type Row = { generator: string; size: number; check: string; sources: number };
type Daily = Omit<Generator, "sources"> & {
  sources: { name: string }[];
  checks: string[];
  daily: Record<string, string[]>;
};
type DailyOf = {
  checksOf: (generator: Daily, source: { name: string }) => string[];
  dailyIn: (families: string) => Map<string, unknown[]>;
  droppedFault: (all: Daily[], kept: Daily[], omitted: Row[]) => string | undefined;
  generatorsOf: (folder: string) => Promise<Daily[]>;
  withoutDaily: (generators: Daily[]) => { generators: Daily[]; omitted: Row[] };
};
type CappedRun = (
  area: string,
  generators: Daily[],
  cap: number,
) => { listed: Daily[]; generators: Daily[]; omitted: Row[] };

test("a capped run leaves to the daily comparison exactly the runs `daily-runs.json` names by generator, size and check, and a capped run that leaves out a run no row names is refused (#7282)", async () => {
  const of: DailyOf = await import(sources);
  const { cappedRun }: { cappedRun: CappedRun } = await import(baselines);
  await withRoot(async (root) => {
    const folder = area(root, "area", {
      "g.mjs": `${generator(["p@4", "q@16", "r@16"])}export const checks = ["publication", "stops"];\nexport const leftOut = { "r@16": "too large" };\n`,
      "h.mjs": generator(["s@8", "t@4"]),
    });
    const rows = (value: unknown) =>
      writeFileSync(join(root, "daily-runs.json"), JSON.stringify(value));
    rows({
      area: [
        ["g.mjs", 16, "stops"],
        ["h.mjs", 8, "publication"],
      ],
    });
    const {
      listed: all,
      generators: kept,
      omitted,
    } = cappedRun("area", await of.generatorsOf(folder), 256);
    // (g's q@16 keeps its publication, h's s@8 runs no check and is left out whole; g's r@16, a case it leaves out of a
    // store, is in no run and no row)
    assert.deepEqual(
      kept.map((g) => [g.name, g.sources.map((s) => [s.name, of.checksOf(g, s)])]),
      [
        [
          "g.mjs",
          [
            ["p@4", ["publication", "stops"]],
            ["q@16", ["publication"]],
          ],
        ],
        ["h.mjs", [["t@4", ["publication"]]]],
      ],
    );
    assert.deepEqual(omitted, [
      { generator: "g.mjs", size: 16, check: "stops", sources: 1 },
      { generator: "h.mjs", size: 8, check: "publication", sources: 1 },
    ]);
    // the negative: a capped run that leaves out a run no row names, or fewer of a row's than it names
    const without = (name: string, source: string) =>
      kept.map((g) =>
        g.name === name ? { ...g, sources: g.sources.filter((s) => s.name !== source) } : g,
      );
    assert.match(
      of.droppedFault(all, without("h.mjs", "t@4"), omitted) ?? "",
      /leaves out h\.mjs t@4 publication, which no row of daily-runs\.json names/u,
    );
    assert.match(
      of.droppedFault(all, kept, [omitted[0]!]) ?? "",
      /leaves out h\.mjs s@8 publication, which no row/u,
    );
    assert.match(
      of.droppedFault(all, kept, [{ ...omitted[0]!, sources: 2 }, omitted[1]!]) ?? "",
      /the row \["g\.mjs",16,"stops"\] of daily-runs\.json leaves out 2 sources, a capped run 1/u,
    );
    // (each row names what a capped run runs, each once)
    for (const [value, refusal] of [
      [{ area: [["x.mjs", 16, "stops"]] }, /\["x\.mjs",16,"stops"\] names no generator's id/u],
      [{ area: [["g.mjs", 512, "stops"]] }, /names no size up to 256/u],
      [{ area: [["g.mjs", 16, "stops 16"]] }, /names no check, publication or stops/u],
      [
        {
          area: [
            ["g.mjs", 16, "stops"],
            ["g.mjs", 16, "stops"],
          ],
        },
        /is given twice/u,
      ],
      [{ other: [] }, /other is no area/u],
    ] as const) {
      rows(value);
      assert.throws(() => of.dailyIn(root), refusal);
    }
    rows({ area: [["h.mjs", 4, "stops"]] });
    await assert.rejects(
      of.generatorsOf(folder),
      /leaves h\.mjs's stops at 4, a check it has not/u,
    );
    rows({ area: [["h.mjs", 16, "publication"]] });
    const stale = await of.generatorsOf(folder);
    assert.throws(
      () => of.withoutDaily(stale),
      /leaves h\.mjs at 16, of which a capped run runs no source/u,
    );
  });
  // the repository's rows: 17 copies generators at 256 and landing-chain-narrow-read-work's stops at 64 and 128, 2,116
  // runs in the four modes, a stops check at each of three allowances (#7282's decision)
  const { omitted } = cappedRun(
    "copies",
    await of.generatorsOf(resolve(process.cwd(), "tests/families/copies")),
    256,
  );
  assert.equal(new Set(omitted.map((row) => row.generator)).size, 18);
  assert.equal(
    omitted.reduce((sum, row) => sum + row.sources * 4 * (row.check === "stops" ? 3 : 1), 0),
    2116,
  );
});
