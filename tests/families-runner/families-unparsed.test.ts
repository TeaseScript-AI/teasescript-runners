import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { coreRequest, type SourceFile } from "../helpers/type-core-analysis.js";

// A source a generator emits that does not parse or resolve gives no analysis on that tree; a landing read-out lists it
// unless its generator names it in `meantUnparsed` (#5382). This refuses it at test time, over every case and each
// shape at its generator's smallest size; the read-out still lists one that only a larger size makes.

interface Source {
  readonly name: string;
  readonly files: readonly SourceFile[];
  readonly globals: readonly string[];
}
interface Generator {
  readonly name: string;
  readonly sources: readonly Source[];
  readonly meant: Readonly<Record<string, string>>;
}
interface Sources {
  readonly generatorFolders: (families: string) => string[];
  readonly generatorsOf: (folder: string, sizes?: readonly number[]) => Promise<Generator[]>;
}

/** Each source that does not parse or resolve and is not named, each name of a source that does, and each name of none. */
function unparsedProblems(generators: readonly Generator[]): string[] {
  const problems: string[] = [];
  for (const { name, sources, meant } of generators) {
    for (const source of sources) {
      const unparsed = coreRequest(source.files, source.globals) === null;
      const named = Object.hasOwn(meant, source.name);
      if (unparsed && !named) problems.push(`${name} ${source.name}: unparsed, not named`);
      if (!unparsed && named) problems.push(`${name} ${source.name}: named, parses`);
    }
    for (const named of Object.keys(meant))
      if (!sources.some((source) => source.name === named))
        problems.push(`${name} ${named}: named, no such case`);
  }
  return problems;
}

test("every source of the generators parses and resolves, or its generator names it meant not to", async () => {
  const families = resolve("tests/families");
  const { generatorFolders, generatorsOf }: Sources = await import(
    pathToFileURL(resolve(families, "sources.mjs")).href
  );
  const generators: Generator[] = [];
  for (const folder of generatorFolders(families)) {
    // (with no sizes a generator's sources are its cases alone, which come first at any sizes)
    const cases = await generatorsOf(folder, []);
    for (const [at, generator] of (await generatorsOf(folder)).entries()) {
      const own = cases[at]?.sources.length ?? 0;
      const shapes = generator.sources.slice(own);
      const size = (source: Source) => Number(/@(\d+)$/u.exec(source.name)?.[1]);
      const smallest = Math.min(...shapes.map(size));
      const sources = [
        ...generator.sources.slice(0, own),
        ...shapes.filter((s) => size(s) === smallest),
      ];
      generators.push({ ...generator, sources });
    }
  }
  assert.deepEqual(unparsedProblems(generators), []);
});

test("the check names an unparsed source no generator names, a name whose source parses and a name of none", () => {
  const main = (source: string): SourceFile[] => [{ path: "main.tease", source }];
  const generator: Generator = {
    name: "g.mjs",
    sources: [
      { name: "typo", files: main("let a = \nexit\n"), globals: [] },
      { name: "fine", files: main("let a = 1\nexit\n"), globals: [] },
    ],
    meant: { fine: "stale", gone: "renamed" },
  };
  assert.deepEqual(unparsedProblems([generator]), [
    "g.mjs typo: unparsed, not named",
    "g.mjs fine: named, parses",
    "g.mjs gone: named, no such case",
  ]);
});
