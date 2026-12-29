import assert from "node:assert/strict";
import test from "node:test";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../src/runtime/host-data/script-storage.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { loadPlay, type PlayTrace, playTrace } from "../helpers/expected-play/trace.js";
import { closing, Compared, type Expected, fault, says, warning, wrongTrace } from "./played.js";

// Script storage's loads in main.tease's root region (V30 §25), played on generated code over stored values that fit,
// misfit (TSW016 at the load, then the default) or are absent, the key and default from the host's `h` and `g`; a
// stored record repaired field by field (#2916).

const HOST = { globals: ["h", "g"] };

/** A play: the host's `h` and `g`, the storage it starts with, its lines, and its variables at its end. */
type Case = readonly [
  h: SerializableRuntimeValue,
  g: SerializableRuntimeValue,
  stored: readonly RuntimeScriptStorageEntrySnapshot[],
  lines: readonly Expected[],
  variables: Readonly<Record<string, unknown>>,
];

/** A program, to which the test appends `exit`, and its plays. */
type Row = readonly [source: string, ...cases: Case[]];

/** A stored object of `fields`. */
function record(
  fields: Readonly<Record<string, SerializableRuntimeValue>>,
): SerializableRuntimeValue {
  return {
    kind: "object",
    properties: Object.entries(fields).map(([name, value]) => ({ name, value })),
  };
}

const LOAD_N = 'load("n", default: 0)';
/** The misfit's warning: its key, and each of the two types V30 §25 names, in the clause its label opens. */
const MISFIT = warning("TSW016", LOAD_N, "main.tease", {
  names: ['"n"'],
  types: [
    ["loaded as", "integer"],
    ["saved value", "string"],
  ],
});

const PROGRAMS: readonly Row[] = [
  // Absent, the default; a fit, the value; a misfit, the warning and the default.
  [
    `let n = ${LOAD_N}\nsay n + 1, instant`,
    [null, null, [], [...says("1"), closing()], { n: 0 }],
    [null, null, [{ key: "n", value: 3 }], [...says("4"), closing()], { n: 3 }],
    [null, null, [{ key: "n", value: "x" }], [MISFIT, ...says("1"), closing()], { n: 0 }],
  ],
  // A key that is not text fails at the key.
  [
    'let s: string? = load(h, default: null)\nsay s otherwise "none", instant',
    [3, null, [], [fault("TSR054", "key", "load(«h»")], {}],
  ],
  // A default of unknown type that does not fit fails at the default, which a stored value that fits skips; `null`
  // fits an `integer?`.
  [
    'let v: integer? = load("v", default: g)\nsay v otherwise 0, instant',
    [null, "y", [], [fault("TSR058", "default", "default: «g»")], {}],
    [null, "y", [{ key: "v", value: 2 }], [...says("2"), closing()], { v: 2 }],
    [null, null, [], [...says("0"), closing()], { v: null }],
  ],
  // A stored record lacking a field, repaired field by field from the default, with one warning whose message holds the
  // field's quoted name; the stored value stays as it is (V30 §25).
  [
    'let p = load("p", default: { a: 1, b: "x" })\nsay p.b, instant',
    [
      null,
      null,
      [{ key: "p", value: record({ a: 5 }) }],
      [
        warning("TSW016", 'load("p", default: { a: 1, b: "x" })', "main.tease", { names: ["'b'"] }),
        ...says("x"),
        closing(),
      ],
      { p: record({ a: 5, b: "x" }) },
    ],
  ],
  // The key first, then the default only where it is needed, itself a load with a default.
  [
    'let n = load("a" + h, default: load("m", default: [g][0]))\nsay n, instant',
    ["b", 9, [], [...says("9"), closing()], { n: 9 }],
    ["b", 9, [{ key: "m", value: 2 }], [...says("2"), closing()], { n: 2 }],
    ["b", 9, [{ key: "ab", value: 1 }], [...says("1"), closing()], { n: 1 }],
  ],
];

test("each load gives on generated code what V30 gives it, its value stored, misfit or absent", async () => {
  const wrong: string[] = [];
  // The misfit warning's messages planted on its play.
  let messages = 0;
  const compared = new Compared(
    PROGRAMS.flatMap(([body, ...cases]) =>
      cases.map((each) => [each, `${body} (${JSON.stringify(each.slice(0, 3))})`] as const),
    ),
  );
  for (const [body, ...cases] of PROGRAMS) {
    const source = `${body}\nexit`;
    const result = compileProject([{ path: "main.tease", source }], HOST);
    if (result.plan === null || result.diagnostics.some(({ severity }) => severity === "error")) {
      wrong.push(`${body}: does not compile`);
      continue;
    }
    const build = await loadPlay(result.plan, generateJavaScript(result.plan));
    for (const each of cases) {
      const [h, g, scriptStorage, lines, variables] = each;
      const trace = playTrace({
        build,
        fresh: { seed: 7, globals: { h, g }, scriptStorage },
        operations: [{ kind: "run" }],
      });
      const message = wrongTrace(trace, { "main.tease": source }, lines, {
        way: "plain",
        variables,
      });
      if (message !== null)
        wrong.push(`${body} (${JSON.stringify([h, g, scriptStorage])}): ${message}`);
      compared.add(each);
      // The misfit's warning with another key, another type's name, none of them, or the two types each other's, in
      // their order or not, fails its row; one whose types a sentence's period ends passes.
      if (lines[0] === MISFIT)
        for (const [text, fails] of [
          ["Wrong stored value", true],
          [
            'Storage key "n-old" is loaded as a whole number (integer) here, but the saved value is text (string).',
            true,
          ],
          [
            'Storage key "n" is loaded as whole numbers (integers) here, but the saved value is text (string).',
            true,
          ],
          [
            'Storage key "n" is loaded as text (string) here, but the saved value is a whole number (integer).',
            true,
          ],
          [
            'Storage key "n" holds integer, but this load expects string. This load uses its default, and the saved value is kept.',
            true,
          ],
          ['Storage key "n" is loaded as integer, but the saved value is string.', false],
        ] as const) {
          // EVIDENCE: test fixture: a trace is plain data (`projectRecord`), and the misfit play's first event is its warning.
          const planted = JSON.parse(JSON.stringify(trace)) as PlayTrace & {
            readonly operations: readonly { readonly events: { message: string }[] }[];
          };
          planted.operations[0]!.events[0]!.message = text;
          messages += 1;
          const refused = wrongTrace(planted, { "main.tease": source }, lines, {
            way: "plain",
            variables,
          });
          if (fails ? !/ lacks /u.test(refused ?? "") : refused !== null)
            wrong.push(`${body}: the warning ${JSON.stringify(text)} gives ${refused}`);
        }
    }
  }
  assert.deepEqual(wrong, []);
  assert.equal(compared.wrong(), null);
  assert.equal(messages, 6);
});
