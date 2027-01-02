// A proof made before a loop, read inside it or past it, on the candidate route (#4251): a store drops it only where a
// live way from the store reaches the read before the proof is made again (V30 §13, ADR 0021 rule 5.5).

import assert from "node:assert/strict";
import test from "node:test";

import { coreRequest } from "../../helpers/type-core-analysis.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { candidate, runWith, sited } from "../../helpers/type-core/type-core-candidate-setup.js";
import { narrowingAt, narrowingPass, nodeAt } from "../../helpers/type-core/type-core-narrowing.js";

const HEAD = "let r: integer? = null\nif hostValue is boolean { r = 2 }\n";
const READ = 'say "read"';

/**
 * A row: its source, its diagnostics as `sited` gives them, each without an offset standing at the read's count (the
 * last `repeat` before `say "read"`): none where it keeps the proof; and per `hostValue`, what a plan's run says, to
 * its end or, with `stops`, to its failure at the count's check; `null` where no plan is made.
 */
type Row = readonly [
  name: string,
  source: string,
  diagnostics: readonly string[],
  runs: readonly (readonly [boolean | number, readonly string[], "stops"?])[] | null,
];

const TWICE = ["read", "read"];
const WARNS = ["warning TSV011"];
const FAILS = ["error TSV011"];
const guarded = (loop: string): string => `${HEAD}if r != null {\n${loop}\n}\nexit\n`;

function check(rows: readonly Row[]): void {
  const wrong: string[] = [];
  for (const [name, source, diagnostics, runs] of rows) {
    const start = source.lastIndexOf("repeat ", source.lastIndexOf(READ)) + "repeat ".length;
    const expected = diagnostics.map((d) => (d.includes("@") ? d : `${d}@${start}`));
    const failure = `TSR043@${start}:${source.indexOf(" {", start)}`;
    for (const mode of MODES)
      inMode(mode, () => {
        const at = `${name} (${JSON.stringify(mode)})`;
        const result = candidate(source);
        const got = sited(result);
        if (JSON.stringify(got) !== JSON.stringify(expected))
          wrong.push(`${at}: ${JSON.stringify(got)}`);
        if ((result.plan === null) !== (runs === null))
          wrong.push(`${at}: plan ${result.plan !== null}`);
        if (result.plan === null || runs === null) return;
        for (const [hostValue, says, stops] of runs) {
          const ran = runWith(result.plan, hostValue);
          const want =
            stops === undefined
              ? { status: "halted", failure: null }
              : { status: "failed", failure };
          if (
            JSON.stringify([ran.status, ran.failure, ran.says]) !==
            JSON.stringify([want.status, want.failure, says])
          )
            wrong.push(`${at} with ${JSON.stringify(hostValue)}: ${JSON.stringify(ran)}`);
        }
      });
  }
  assert.deepEqual(wrong, []);
}

test("the walk takes only live edges: code after an exit, a one-round loop's continue, and a `for` over one whole number, do not run the body again (#4251)", () => {
  const storeAfter = (head: string): string =>
    guarded(`${head} {\nrepeat r { ${READ} }\nr = null\n}`);
  check([
    [
      "a store after the script's exit",
      guarded(`repeat 2 {\nrepeat r { ${READ} }\nexit\nr = null\n}`),
      ["warning TSV065@112"],
      [[true, TWICE]],
    ],
    [
      "a continue that ends repeat 1's only round",
      guarded(`repeat 1 {\nif hostValue == true {\nr = null\ncontinue\n}\nrepeat r { ${READ} }\n}`),
      [],
      [
        [true, []],
        [false, TWICE],
      ],
    ],
    ["an inclusive range of one", storeAfter("for i in 1..=1"), [], [[true, TWICE]]],
    ["an exclusive range of one", storeAfter("for i in 1..2"), [], [[true, TWICE]]],
    ["a range of two", storeAfter("for i in 1..=2"), FAILS, null],
  ]);
});

test("the walk goes back from the read to the proof: a store on a way that leaves keeps it, one that comes back to the read drops it (#4251)", () => {
  check([
    [
      "a store on a sibling way that breaks",
      guarded(
        `while hostValue is boolean {\nif hostValue == true {\nr = null\nbreak\n} else {\nrepeat r { ${READ} }\nbreak\n}\n}`,
      ),
      [],
      [
        [true, []],
        [false, TWICE],
      ],
    ],
    [
      "a store whose inner break goes on to the script's exit",
      guarded(
        `while hostValue == true {\nrepeat 2 {\nr = null\nbreak\n}\nexit\n}\nrepeat r { ${READ} }`,
      ),
      [],
      [
        [true, []],
        [false, TWICE],
      ],
    ],
    [
      "a proof made again each round",
      guarded(`repeat 2 {\nif r != null {\nrepeat r { ${READ} }\n}\nr = null\n}`),
      [],
      [[true, TWICE]],
    ],
    [
      "a store after the read, on the next round",
      guarded(`repeat 2 {\nrepeat r { ${READ} }\nr = null\n}`),
      FAILS,
      null,
    ],
    [
      "a store an inner loop's break carries to the read",
      guarded(
        `repeat 2 {\nrepeat 2 {\nif hostValue == true {\nr = null\nbreak\n}\n}\nrepeat r { ${READ} }\nbreak\n}`,
      ),
      WARNS,
      [
        [true, [], "stops"],
        [false, TWICE],
      ],
    ],
    [
      "a store that ends one way into a join",
      `let n = hostValue\nlet tick: integer = 0\nrepeat 2 {\nif tick == 0 {\nif n is not integer { exit }\nn = 2.5\n} else {\nif n is not integer { exit }\n}\nrepeat n { ${READ} }\ntick = tick + 1\n}\nexit\n`,
      ["warning TSV041@8", ...WARNS, ...WARNS],
      [[2, [], "stops"]],
    ],
  ]);
});

test("a store into another fixed list index leaves the read's cell as it was, in a nested list or between two loops too; the same index, the whole list or an index in a variable drop it (#4251)", () => {
  const cell = (store: string): string =>
    `let xs: list[number] = [2, 2.5]\nlet i = 1\nif xs[0] is integer {\nrepeat 2 {\nrepeat xs[0] { ${READ} }\nrepeat 2 {\n${store}\nbreak\n}\n}\n}\nexit\n`;
  const nested = (store: string): string =>
    `let xs: list[list[number]] = [[2], [1.5]]\nif xs[0][0] is integer {\nrepeat 2 {\nrepeat xs[0][0] { ${READ} }\nrepeat 2 {\n${store}\nbreak\n}\n}\n}\nexit\n`;
  // (the store in no loop: the query selects it by its place between the proof and the read)
  const between = (store: string): string =>
    `let xs: list[number] = [2, 2.5]\nlet i = 0\nif xs[0] is integer {\nrepeat 1 { ${READ} }\n${store}\nrepeat xs[0] { ${READ} }\n}\nexit\n`;
  const four = ["read", "read", "read", "read"];
  check([
    ["another fixed index", cell("xs[1] = 0.5"), [], [[true, four]]],
    ["another fixed index's list", nested("xs[1] = [3.5]"), [], [[true, four]]],
    ["a cell of another fixed index's list", nested("xs[1][0] = 3.5"), [], [[true, four]]],
    ["the read's own list", nested("xs[0] = [2.5]"), WARNS, [[true, TWICE, "stops"]]],
    ["the same index", cell("xs[0] = 2.5"), WARNS, [[true, TWICE, "stops"]]],
    ["the whole list", cell("xs = [2.5]"), WARNS, [[true, TWICE, "stops"]]],
    ["an index in a variable", cell("xs[i] = 0.5"), WARNS, [[true, four]]],
    [
      "another fixed index between two loops",
      between("xs[1] = 0.5"),
      [],
      [[true, ["read", ...TWICE]]],
    ],
    [
      "an index in a variable between two loops",
      between("xs[i] = 2.5"),
      WARNS,
      [[true, ["read"], "stops"]],
    ],
  ]);
});

test("two reads alike in every event list but not in the walk get their own value environments (#4251)", () => {
  // (a store in the `if` arm reaches the read past the join, not the one in the `else`)
  const source =
    'let n: integer? = 2\nif hostValue == "skip" { n = null }\nif n != null {\nrepeat 1 {\nif hostValue == "clear" { n = null } else {\nlet first = [n]\nrepeat first[0] { say "first" }\n}\nlet second = [n]\nrepeat second[0] { say "second" }\n}\n}\nexit\n';
  for (const mode of MODES)
    inMode(mode, () => {
      const pass = narrowingPass(coreRequest([{ path: "main.tease", source }])!);
      const reads = [source.indexOf("[n]"), source.lastIndexOf("[n]")].map((at) =>
        nodeAt(pass, at + 1),
      );
      const proofs = reads.map((read) => narrowingAt(pass, read)!);
      assert.equal(proofs[0]!.g, proofs[1]!.g);
      assert.deepEqual(
        proofs.map((proof) => proof.fails),
        [null, "loop"],
      );
      const { events } = pass.guards.narrowings(pass);
      const [first, second] = reads.map((read) => events.environment(proofs[0]!.g, read));
      assert.notEqual(first, second);
    });
});

test("a proof whose code is past the walk's bound keeps the base's answer at the read: a store that comes back is an error there, one that only exits a warning whose check passes (#4251, #5115)", () => {
  // (32 declarations between the proof and the loop: its establishment's dominator subtree spans more than 48 nodes)
  const padded = (loop: string): string =>
    guarded(`${Array.from({ length: 32 }, (_, i) => `let pad${i} = ${i}`).join("\n")}\n${loop}`);
  check([
    [
      "a store after the read, on the next round",
      padded(`repeat 2 {\nrepeat r { ${READ} }\nr = null\n}`),
      FAILS,
      null,
    ],
    [
      "a store whose inner break goes on to the script's exit",
      padded(
        `while hostValue == true {\nrepeat 2 {\nr = null\nbreak\n}\nexit\n}\nrepeat r { ${READ} }`,
      ),
      WARNS,
      [
        [true, []],
        [false, TWICE],
      ],
    ],
  ]);
});
