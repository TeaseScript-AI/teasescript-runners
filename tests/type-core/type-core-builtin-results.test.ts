// A call of a function of numbers or a random draw whose contract gives one kind for any arguments gives that kind
// (V30 §4, §13, §16), not data from outside the script (#2935); `pow` always a `number` (V30 §13). `abs`, `mod` and
// `clamp` of outside values give a whole number or a number, as the outside values decide (#3264).

import assert from "node:assert/strict";
import test from "node:test";

import { NUMERIC_CONTRACTS } from "../../src/numeric-functions.js";
import { RANDOM_CONTRACTS } from "../../src/random-functions.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { coreRequest } from "../helpers/type-core-analysis.js";

/** The core's outcome for a script, and its diagnostics' codes. */
function analysed(source: string): string {
  const answers = analyseCore(coreRequest([{ path: "main.tease", source: `${source}\nexit\n` }])!);
  return [answers.outcome, ...answers.diagnostics.map((diagnostic) => diagnostic.code)].join(" ");
}

test("a random draw's integer counts a repeat: no warning that it comes from outside the script (#2935)", () => {
  assert.equal(analysed("let n = 1\nn = n + randomInteger(0..3)\nrepeat n {}"), "valid");
});

test("every built-in whose contract gives one kind for any arguments publishes it and stores it unchecked", () => {
  // (the kind the tables declare: a constant result, `round`'s by whether `decimals:` is given, a draw's; none where
  // the result depends on the arguments; `pow`'s V30's, where the shared table gives an `integer` base with a known
  // whole exponent of at least 0 an `integer`, #2724)
  const calls: (readonly [string, number, readonly string[], string | undefined])[] = [
    ...Object.entries(NUMERIC_CONTRACTS).flatMap(
      ([name, contract]): (readonly [string, number, readonly string[], string | undefined])[] => {
        const named: readonly string[] = "named" in contract ? contract.named : [];
        const constant =
          name === "pow"
            ? "number"
            : typeof contract.result === "function"
              ? undefined
              : contract.result;
        const arity = contract.parameters.length;
        return name === "round"
          ? [
              [name, arity, [], "integer"],
              [name, arity, named, "number"],
            ]
          : [[name, arity, [], constant]];
      },
    ),
    ...Object.entries(RANDOM_CONTRACTS).map(
      ([name, contract]): readonly [string, number, readonly string[], string | undefined] => [
        name,
        "parameters" in contract ? contract.parameters.length : contract.shape.count,
        [],
        // (`randomWeighted` of one argument: a weighted dict's key, text, V30 §4, §40)
        contract.takes === "choices" ? "string" : contract.result,
      ],
    ),
  ];
  /** The core's answers for `source`, and the items it publishes at `call` in it. */
  const at = (source: string, call: string) => {
    const script = `${source}\nexit\n`;
    const answers = analyseCore(coreRequest([{ path: "main.tease", source: script }])!);
    const node = answers.graph.nodes.find(
      (candidate) =>
        candidate.kind === "expression" &&
        candidate.span !== null &&
        script.slice(candidate.span.start.offset, candidate.span.end.offset) === call,
    );
    return { answers, items: (node === undefined ? null : answers.at(node))?.items ?? [] };
  };
  const kept: (readonly [string, number])[] = [];
  for (const [name, arity, named, kind] of calls) {
    // (a host value for every positional argument: the kind is the contract's whatever the arguments are; `decimals:`
    // a whole number, where a host value is a whole-number use with its run-time check, V30 §12)
    const call = `${name}(${[
      ...Array.from({ length: arity }, () => "hostValue"),
      ...named.map((key) => `${key}: 1`),
    ].join(", ")})`;
    if (kind === undefined) {
      kept.push([name, arity]);
      continue;
    }
    const { answers, items } = at(`let x: ${kind} = ${call}`, call);
    assert.deepEqual(
      items.map((item) => [item.tag, item.cert]),
      [[kind, "def"]],
      call,
    );
    assert.equal(answers.outcome, "valid", call);
    assert.deepEqual(answers.diagnostics, [], call);
    assert.deepEqual(answers.checks, [], call);
  }
  assert.deepEqual(
    kept.map(([name]) => name),
    ["abs", "mod", "clamp"],
  );
  // a weighted list's element is its list's, unknown for a list from outside the script (V30 §4); `abs`, `mod` and
  // `clamp` of outside values give either number kind (#3264)
  const shapes = [
    ...kept.map(
      ([name, arity]) => `${name}(${Array.from({ length: arity }, () => "hostValue").join(", ")})`,
    ),
    'randomWeighted(hostValue, weight: "w")',
  ];
  for (const call of shapes) {
    const source = `let x = ${call}`;
    const { answers, items } = at(source, call);
    // (the value side at the call, the contract side in the place it stores into)
    const place = answers.at(
      answers.graph.statementAt({ file: 0, start: 0, end: source.length })!,
    )?.place;
    assert.ok(place, call);
    assert.deepEqual(
      [items, answers.place(place.id).contract.kinds].map((each) => each.map((item) => item.tag)),
      call.startsWith("randomWeighted")
        ? [["unknown"], ["unknown"]]
        : [
            ["integer", "number"],
            ["integer", "number"],
          ],
      call,
    );
  }
  assert.equal(analysed("let x: integer = round(2.5, decimals: 1)").split(" ")[0], "compile-error");
});
