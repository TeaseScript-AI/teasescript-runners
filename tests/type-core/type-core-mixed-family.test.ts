import assert from "node:assert/strict";
import { resolve } from "node:path";
import baseTest from "node:test";
import { pathToFileURL } from "node:url";
import { compileSource } from "../../src/compiler.js";
import { runGlobals } from "../helpers/type-core-route.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { coreRequest } from "../helpers/type-core-analysis.js";
import { mixedSentences } from "../helpers/type-core/type-core-mixed-family.js";
import { inMode, MODES } from "../helpers/type-core-oracles.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** The family modules (the families' module contract), read where the tests run. */
async function family<T>(name: string): Promise<T> {
  const file = resolve(process.cwd(), `tests/families/messages/${name}`);
  // EVIDENCE: the family modules export `cases` (name and source) and `shapes` with `sizes` (the module contract).
  return (await import(pathToFileURL(file).href)) as T;
}

/**
 * #1765's invariant, its work: each composition dimension of
 * `tests/families/messages/nested-carriers-and-diagnostic-work/nested-mixed-list-composition-work.mjs` at its first
 * doubling, in one mode. The queue runs both doublings in four modes against main, the head's work over main's flat
 * (#1857 names the shapes main itself grows past their bound on).
 */
test("a mixed-list error's work grows as its dimensions do (#1765)", async () => {
  const { shapes, sizes } = await family<{
    shapes: Record<string, (size: number) => string>;
    sizes: readonly number[];
  }>("nested-carriers-and-diagnostic-work/nested-mixed-list-composition-work.mjs");
  const total = (source: string, mode = MODES[0]!): number => {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, source);
    const answers = inMode(mode, () => analyseCore(request));
    assert.equal(answers.budget.exhausted, null, source);
    assert.ok(!answers.budget.decisions.some((decision) => decision.stopped), source);
    return answers.budget.total;
  };
  for (const [shape, make] of Object.entries(shapes)) {
    // (width and the otherwise chain linear, ×2.5; depth as the errors' paths grow, ×4.5)
    const bound = /^(wide:|join-width:|otherwise-chain)/.test(shape) ? 2.5 : 4.5;
    const [small, large] = [sizes[0]!, sizes[1]!].map((size) => total(make(size)));
    assert.ok(large! <= bound * small!, `${shape}: ${small}, ${large}`);
  }
  // (the written index chain reversed as well, at the smaller size)
  total(
    shapes["index-chain:written"]!(sizes[0]!),
    MODES.find((mode) => mode.reversed && !mode.unshared),
  );
});

/*
 * A list whose elements mix types the list cannot hold together is TSV044 (V30 §12, ADR 0021 rule 1.3): a nested list
 * of objects whose property holds a number in one and text in another, and a copy of a written `list[integer?]` beside
 * a list of text; every mode gives the same error. Lists of one type get none. A variable read again after a call that
 * stored to it is another element, bare or in an object (#8072).
 */
test("a mixed list gives one TSV044 at the conflicting value in every mode and a matching list plays", () => {
  const stored = (value: string, list: string): string =>
    `let box = null\nfunction make {\n  box = {n: ${value}}\n  return {n: 1}\n}\nlet xs = ${list}\nexit\n`;
  const again = ["[box, make(), box]", "[{a: box}, {a: make()}, {a: box}]"];
  const mixes = (property: string): string[] => [
    `This list mixes objects whose property '${property}' holds a whole number (integer) in one and text (string) in another. `,
  ];
  for (const [source, site, sentences] of [
    ['let xs = [[{count: 2}], [{count: "four"}]]\nexit\n', '"four"', mixes("count")],
    [
      'let d: list[integer?] = [1]\nlet copy = d\nlet xs = [copy, ["word"]]\nexit\n',
      '"word"',
      // (the copy by its written type, or by the whole numbers it holds)
      ["list[integer?]", "list[integer]"].map(
        (copied) => `This list mixes a list (${copied}) and a list (list[string]). `,
      ),
    ],
    [stored('"text"', again[0]!), "box", mixes("n")],
    [stored('"text"', again[1]!), "box", mixes("a.n")],
  ] as const) {
    const start = source.lastIndexOf(site);
    const [published, ...others] = MODES.map((mode) => inMode(mode, () => compileSource(source)));
    assert.equal(published!.plan, null);
    assert.deepEqual(
      published!.diagnostics.map((d) => [
        d.severity,
        d.code,
        d.span.start.offset,
        d.span.end.offset,
      ]),
      [["error", "TSV044", start, start + site.length]],
      source,
    );
    const { message } = published!.diagnostics[0]!;
    assert.ok(
      sentences.some((sentence) => message.startsWith(sentence)),
      message,
    );
    for (const other of others) assert.deepEqual(other, published, source);
  }
  for (const source of [
    "let xs = [[{count: 2}], [{count: 4}]]\nexit\n",
    "let d: list[integer?] = [1]\nlet copy = d\nlet xs = [copy, [2]]\nexit\n",
    ...again.map((list) => stored("5", list)),
  ]) {
    for (const mode of MODES) {
      const { diagnostics, plan } = inMode(mode, () => compileSource(source));
      assert.deepEqual(diagnostics, [], source);
      assert.ok(plan, source);
      assert.deepEqual(runGlobals(plan, {}), { status: "halted", failure: null, said: [] }, source);
    }
  }
});

test("a later element without a definite kind is compared by its decider's written type (#1906)", () => {
  const orders = (before: string, earlier: string, later: string): string[] => [
    `${before}let xs = [${earlier}, ${later}]\nexit\n`,
    `${before}let xs = [${later}, ${earlier}]\nexit\n`,
  ];
  const host = (type: string): string => `let atom: ${type} = hostValue\n`;
  const reported = [
    ...orders("let d: list[list[integer]?] = [[1]]\nlet held = d + [[2]]\n", '[["x"]]', "held"),
    ...orders("let d: list[integer?] = [1]\nlet held = d + [2]\n", '["x"]', "held"),
    ...orders('let d: list[string] = ["a"]\nlet held = d + ["b"]\n', "[1]", "held"),
    ...orders(host("string"), "1", "atom"),
    ...orders(`${host("string")}let h = {v: atom}\n`, "{v: 1}", "h"),
    ...orders(host("string"), "{v: 1}", "{v: atom}"),
    // (the later order alone: the earliest's own `or null` from the host is #1843's)
    `${host("integer?")}let xs = ["x", atom]\nexit\n`,
    ...orders("let ys: list[string] = hostValue\n", "[1]", "ys"),
    ...orders(host("boolean | string"), "1", "atom"),
    ...orders(host("boolean | string"), "{v: 1}", "{v: atom}"),
    `${host("string")}let xs = [1, atom, atom]\nexit\n`,
    // (a repeated identity below the root: its later copy is described by the paths the first one offends at, `known`)
    `${host("string")}let h = {v: atom}\nlet xs = [{v: 1}, h, h]\nexit\n`,
  ];
  const valid = [
    `${host("number")}let xs = [1, atom]\nexit\n`,
    `${host("integer")}let xs = [1, atom]\nexit\n`,
    `${host("integer | string")}let xs = [1, atom]\nexit\n`,
    // (a number a written decider gives beside a written whole number, in either order and below the root: the literal's
    // one element type is a number, ADR 0021 rule 1.3; #2267)
    ...orders(`let a: integer = 1\n${host("number")}`, "a", "atom"),
    ...orders(`let a: integer = 1\n${host("number?")}`, "{v: a}", "{v: atom}"),
    ...orders(`let a: integer = 1\n${host("number")}`, "[a]", "[atom]"),
    "let xs = [1, hostValue]\nexit\n",
  ];
  for (const source of reported) {
    const { current, core } = mixedSentences(source);
    assert.notEqual(current.length, 0, source);
    for (const each of core) assert.deepEqual(each, current, source);
  }
  for (const source of valid) {
    const { current, core } = mixedSentences(source);
    assert.deepEqual([current, ...core], [[], [], [], [], []], source);
  }
  for (const source of orders(`${host("integer | string")}if atom is string {\n`, "1", "atom")) {
    const { current, core } = mixedSentences(source.replace("\nexit\n", "\n}\nexit\n"));
    assert.notEqual(current.length, 0, source);
    assert.deepEqual(core, [[], [], [], []], source);
  }
  // (a copy of a written `integer?` holding `null` is that written type, which text does not fit: an error in either
  // order (#2289); the current checker gives none)
  const text =
    'let t: integer? = null\nlet root = {g: t}\nlet copy = root\nlet xs = [{g: "text"}, copy]\nexit\n';
  const { current, core } = mixedSentences(text);
  assert.deepEqual(current, [], text);
  for (const each of core)
    assert.deepEqual(
      each,
      [
        "This list mixes objects whose property 'g' holds text (string) in one and a whole number (integer) or null in another.",
      ],
      text,
    );
});
