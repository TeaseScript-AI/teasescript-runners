// An error at a function's transfer on the candidate route (#4016): today's code, place, sentence and fix, as the
// binding recorded the transfer, in every mode.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { MODES, inMode } from "../../helpers/type-core-oracles.js";
import { OPTIONS } from "../../helpers/type-core/type-core-candidate-setup.js";

const ID = "function id(x) {\n  return x\n}\n";
const TAKES_TEXT = (fn: string, p: string): string =>
  `'${fn}' takes '${p}' as a whole number (integer), so it cannot take text (string).`;
const BOTH = (p: string): string =>
  ` To allow both, declare the parameter as '${p}: integer | string'.`;
const BOTH_WORDS = (p: string): string =>
  ` To allow both, declare the parameter '${p}' with the type 'integer | string'.`;
const DEFAULTS_TEXT =
  "Parameter 'p' is declared as integer, so it cannot default to text (string).";

type Files = string | readonly { readonly path: string; readonly source: string }[];

// Each row: its files (a string is `main.tease`) and each error: its file, the text just before its value, its value as
// written and its whole message, written from V30 §§11 and 17 and #4016's rulings 55764 and 55773. A default today's fix
// writes as `= ...` and a whole list beside text take the route's own fix; an identity call is V30's error where today's
// checker plans (r4-452). A store into a parameter in its body keeps the store's own sentence.
const ROWS: readonly (readonly [
  string,
  Files,
  readonly (readonly [string, string, string, string])[],
])[] = [
  [
    "a grouped positional argument",
    'function use(n: integer) {\n  say n\n}\nuse((("t")))\nexit\n',
    [["main.tease", "use(", '(("t"))', TAKES_TEXT("use", "n") + BOTH("n")]],
  ],
  [
    "two named arguments, reversed",
    'function use(a: integer, n: integer) {\n  say a + n\n}\nuse(n: "t", a: true)\nexit\n',
    [
      ["main.tease", "n: ", '"t"', TAKES_TEXT("use", "n") + BOTH("n")],
      [
        "main.tease",
        "a: ",
        "true",
        "'use' takes 'a' as a whole number (integer), so it cannot take true or false (boolean). To allow both, declare the parameter as 'a: integer | boolean'.",
      ],
    ],
  ],
  [
    "an identity call's argument",
    `${ID}function use(n: integer) {\n  say n\n}\nuse(id("t"))\nexit\n`,
    [["main.tease", "use(", 'id("t")', TAKES_TEXT("use", "n") + BOTH("n")]],
  ],
  [
    "a dead call's argument",
    'function use(n: integer) {\n  say n\n}\nif false {\n  use("t")\n}\nexit\n',
    [["main.tease", "use(", '"t"', TAKES_TEXT("use", "n") + BOTH("n")]],
  ],
  [
    "another file's function, its argument and its returned value",
    [
      { path: "main.tease", source: 'use("t")\nlet r = read()\nexit\n' },
      {
        path: "lib.tease",
        source:
          'global function use(n: integer) {\n  say n\n}\nglobal function read: integer {\n  return "t"\n}\n',
      },
    ],
    [
      ["main.tease", "use(", '"t"', TAKES_TEXT("use", "n") + BOTH("n")],
      ["lib.tease", "return ", '"t"', "'read' returns integer, so it cannot return text (string)."],
    ],
  ],
  [
    "a self-call by name in its own parameter's default",
    `${ID}function f(p: integer = f(p: ((id("inner"))))): string {\n  return "outer"\n}\nf()\nexit\n`,
    [
      ["main.tease", "= ", 'f(p: ((id("inner"))))', DEFAULTS_TEXT + BOTH_WORDS("p")],
      ["main.tease", "p: ", '((id("inner")))', TAKES_TEXT("f", "p") + BOTH_WORDS("p")],
    ],
  ],
  [
    "a self-call by position in its own parameter's default",
    `${ID}function f(p: integer = f(((id("inner"))))): string {\n  return "outer"\n}\nf()\nexit\n`,
    [
      ["main.tease", "= ", 'f(((id("inner"))))', DEFAULTS_TEXT + BOTH_WORDS("p")],
      ["main.tease", "= f(", '((id("inner")))', TAKES_TEXT("f", "p") + BOTH_WORDS("p")],
    ],
  ],
  [
    "another function's argument in a default",
    'function g(q: integer): integer {\n  return q\n}\nfunction f(p: integer = g("x")) {\n  say p\n}\nf()\nexit\n',
    [["main.tease", "g(", '"x"', TAKES_TEXT("g", "q") + BOTH("q")]],
  ],
  [
    "a default that reads an earlier parameter",
    'function use(a: string, p: integer = a) {\n  say p\n}\nuse("x")\nexit\n',
    [
      [
        "main.tease",
        "= ",
        "a",
        DEFAULTS_TEXT + " To allow both, declare the parameter as 'p: integer | string = a'.",
      ],
    ],
  ],
  [
    "a store into a parameter in its body",
    'function use(n: integer) {\n  n = "t"\n  say n\n}\nuse(1)\nexit\n',
    [
      [
        "main.tease",
        "n = ",
        '"t"',
        "'n' is declared as a whole number (integer), so it cannot take text (string)." + BOTH("n"),
      ],
    ],
  ],
  [
    "a grouped identity call returned",
    `${ID}function read: integer {\n  return ((id("t")))\n}\nlet r = read()\nexit\n`,
    [
      [
        "main.tease",
        "return ",
        '((id("t")))',
        "'read' returns integer, so it cannot return text (string).",
      ],
    ],
  ],
  [
    "a range and a speaker returned",
    'speaker vera { name: "Vera" }\nfunction f: integer {\n  return 1..3\n}\nfunction g: integer {\n  return vera\n}\nlet r = f()\nlet s = g()\nexit\n',
    [
      ["main.tease", "return ", "1..3", "'f' returns integer, so it cannot return a range."],
      ["main.tease", "return ", "vera", "'g' returns integer, so it cannot return a speaker."],
    ],
  ],
  [
    "a bare return, an explicit exit and the end",
    "function f(n: integer): integer {\n  if n == 1 {\n    return\n  }\n  if n == 2 {\n    exit\n  }\n}\nlet r = f(1)\nexit\n",
    [
      [
        "main.tease",
        "function ",
        "f",
        "'f' returns integer, but it can end without returning a value. Add a 'return' at the end. To allow null, declare the result as 'integer?'.",
      ],
      [
        "main.tease",
        "    ",
        "return",
        "'f' returns integer, so it cannot return without a value. To allow null, declare the result as 'integer?'.",
      ],
    ],
  ],
  [
    "an optional result's bare return and end",
    "function f(n: integer): integer? {\n  if n == 1 {\n    return\n  }\n}\nlet r = f(1)\nexit\n",
    [],
  ],
  [
    "a whole list beside text",
    'function use(a: integer, n: integer[] = [1]) {\n  say n\n}\nuse(1, n: "text")\nexit\n',
    [
      [
        "main.tease",
        "n: ",
        '"text"',
        "'use' takes 'n' as a list (integer[]), so it cannot take text (string). Use a separate variable for a value of another type.",
      ],
    ],
  ],
  [
    "null into a whole list",
    "function use(n: integer[]) {\n  say n\n}\nuse(null)\nexit\n",
    [
      [
        "main.tease",
        "use(",
        "null",
        "'use' takes 'n' as a list (integer[]), so it cannot take null. To allow both, declare the parameter as 'n: integer[]?'.",
      ],
    ],
  ],
];

test("each error at a transfer names its receiving function and parameter or result, at the value as written", () => {
  for (const [title, given, errors] of ROWS) {
    const files = typeof given === "string" ? [{ path: "main.tease", source: given }] : given;
    const expected = errors
      .map(([path, before, value, message]) => {
        const source = files.find((file) => file.path === path)!.source;
        const start = source.indexOf(before + value) + before.length;
        return [path, "TSV041", start, start + value.length, message] as const;
      })
      .sort((a, b) => a[0].localeCompare(b[0]) || a[2] - b[2]);
    for (const mode of MODES)
      inMode(mode, () => {
        const route = compileProjectWithBackend(files, OPTIONS, CORE_BACKEND);
        const at = `${title} (${JSON.stringify(mode)})`;
        assert.equal(route.plan === null, expected.length > 0, at);
        assert.deepEqual(
          route.diagnostics
            .map(
              (d) => [d.path, d.code, d.span.start.offset, d.span.end.offset, d.message] as const,
            )
            .sort((a, b) => a[0].localeCompare(b[0]) || a[2] - b[2]),
          expected,
          at,
        );
      });
  }
});
