// An element store on the candidate route (#3706, cut 1), by index and key, nested, through a property, `+=` and `-=`.
// Each row's answer is stated before the head runs: the core's answer as the route publishes it, or its refusal; a
// regression oracle of the base, where the removed checker answered otherwise named with its rule (V30, ADR 0021).

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import {
  answer,
  answered,
  sideDifferences,
  spanIn,
  type Answer,
} from "../../helpers/type-core-answer-pairs.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const JOIN = "this join of lists of objects";

interface Row {
  readonly name: string;
  readonly source: string;
  readonly candidate: Answer;
  /** Where the removed checker answered otherwise: the difference and its rule. */
  readonly difference?: string;
}

const ROWS: readonly Row[] = [
  {
    name: "E02 index store, number into integer list",
    source: "let xs = [1, 2]\nxs[0] = 2.5\nsay xs.join()\nexit\n",
    candidate: answered([]),
  },
  {
    name: "E03 index store, other kind",
    source: 'let xs = [1, 2]\nxs[0] = "a"\nsay xs.join()\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 24,
        end: 27,
        sentence:
          "'xs' holds whole numbers (list[integer]) since line 1, so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[integer | string]'.",
      },
    ]),
  },
  {
    name: "E04 index store, written integer list takes a number",
    source: "let xs: list[integer] = [1]\nxs[0] = 2.5\nsay xs.join()\nexit\n",
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 36,
        end: 39,
        sentence:
          "'xs' holds whole numbers (list[integer]), so it cannot contain a number. Round the number with the floor, round or ceil function first.",
      },
    ]),
  },
  {
    name: "E07 index store, value of unknown type",
    source: "let xs = [1]\nxs[0] = hostValue\nsay xs.join()\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV041",
        start: 21,
        end: 30,
        sentence:
          "'xs' holds whole numbers (list[integer]) since line 1, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check 'hostValue' first, as in 'if hostValue is integer { xs[0] = hostValue }'. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
      },
    ]),
    difference:
      "a warning beside the run-time check, as at a variable's store (ADR 0021 1.10; output added)",
  },
  {
    name: "E08 index store, index of type number",
    source: "let xs = [1, 2]\nxs[1.5] = 3\nsay xs.join()\nexit\n",
    candidate: answered([
      {
        severity: "error",
        code: "TSV043",
        start: 19,
        end: 22,
        sentence:
          "A list index must be a whole number (integer), but '1.5' is a number that can have decimals. Round the number with the floor, round or ceil function first.",
      },
    ]),
  },
  {
    name: "E10 index store, text index on a list",
    source: 'let xs = [1, 2]\nxs["a"] = 3\nsay xs.join()\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV043",
        start: 19,
        end: 22,
        sentence:
          "A list index must be a whole number (integer), but '\"a\"' is text (string). Use a whole number here.",
      },
    ]),
  },
  {
    name: "E12 index store on an object",
    source: 'let o = { n: 1 }\no["n"] = 2\nsay o.n\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV043",
        start: 17,
        end: 23,
        sentence:
          "An object has no elements, so 'o[\"n\"]' cannot be used. Use a dict to look up by name. If 'o' has a property 'n', use a dot instead of brackets.",
      },
    ]),
    difference: "the error's site: the core names the whole target",
  },
  {
    name: "E13 index store on text",
    source: 'let t = "abc"\nt[0] = "x"\nsay t\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV043",
        start: 14,
        end: 18,
        sentence: "Text (string) has no elements, so 't[0]' cannot be used.",
      },
    ]),
    difference: "the error's site: the core names the whole target",
  },
  {
    name: "E15 index store, unknown receiver",
    source: "let xs = hostValue\nxs[0] = 1\nsay xs\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV043",
        start: 19,
        end: 24,
        sentence:
          "'xs' may not have elements here. If it does not, the Tease stops with an error at this line. 'xs' comes from outside the script, so its type is known only when the script runs.",
      },
    ]),
    difference: "an unknown receiver owes its member check, with its warning (A7; output added)",
  },
  {
    name: "E17 index store, list of objects, same shape",
    source: "let rows = [{ n: 1 }]\nrows[0] = { n: 2 }\nsay rows[0].n\nexit\n",
    candidate: answered([]),
  },
  {
    name: "E18 index store, list of objects, other property type",
    source: 'let rows = [{ n: 1 }]\nrows[0] = { n: "a" }\nsay rows[0].n\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 37,
        end: 40,
        sentence:
          "'n' of an element of 'rows' holds a whole number (integer) since line 1, so it cannot take text (string). Use a separate property for a value of another type.",
      },
    ]),
  },
  {
    name: "E21 index store, then whole read",
    source: "let xs = [1, 2]\nxs[1] = 7\nlet ys: list[integer] = xs\nexit\n",
    candidate: answered([]),
  },
  {
    name: "N01 nested index store, same kind",
    source: "let m = [[1, 2], [3]]\nm[0][1] = 5\nsay m[0].join()\nexit\n",
    candidate: answered([]),
  },
  {
    name: "N02 nested index store, other kind",
    source: 'let m = [[1, 2], [3]]\nm[0][1] = "a"\nsay m[0].join()\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 32,
        end: 35,
        sentence:
          "An element of an element of 'm' holds a whole number (integer) since line 1, so it cannot take text (string). Use a separate list for values of another type.",
      },
    ]),
  },
  {
    name: "N04 three-level index store",
    source: "let m = [[[1]]]\nm[0][0][0] = 2\nsay m[0][0].join()\nexit\n",
    candidate: answered([]),
  },
  {
    name: "N05 property then index store",
    source: 'let o = { xs: [1] }\no.xs[0] = "a"\nsay o.xs.join()\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 30,
        end: 33,
        sentence:
          "'o.xs' holds whole numbers (list[integer]) since line 1, so it cannot contain text (string). To allow both, give 'o.xs' a first value of type 'list[integer | string]', such as a variable declared with that type.",
      },
    ]),
  },
  {
    name: "N07 index store into a list a call returns",
    source: "function f {\n  return [1]\n}\nf()[0] = 2\nexit\n",
    candidate: answered([
      {
        severity: "error",
        code: "TSV067",
        start: 28,
        end: 34,
        sentence:
          "This changes a copy that no variable holds: 'f()' gives a new value each time, so the change is lost. Store it in a variable first, as in 'let value = f()', then change 'value[0]'.",
      },
    ]),
  },
  {
    name: "N08 index store into a literal",
    source: "[1, 2][0] = 3\nexit\n",
    candidate: answered([
      {
        severity: "error",
        code: "TSV067",
        start: 0,
        end: 9,
        sentence:
          "This changes a copy that no variable holds, so the change is lost. Store the value in a variable first, then change the variable.",
      },
    ]),
  },
  {
    name: "C01 index +=, integer",
    source: "let xs = [1, 2]\nxs[0] += 1\nlet i: integer = xs[0]\nexit\n",
    candidate: answered([]),
  },
  {
    name: "C02 index +=, number widens",
    source: "let xs = [1, 2]\nxs[0] += 0.5\nsay xs.join()\nexit\n",
    candidate: answered([]),
  },
  {
    name: "C04 index -=, text",
    source: 'let xs = ["a"]\nxs[0] -= 1\nsay xs.join()\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV043",
        start: 15,
        end: 20,
        sentence: "'-' needs a number, but 'xs[0]' is text (string).",
      },
    ]),
    difference:
      "the operator's rule names the operand: TSV043 where the removed checker gave TSV041",
  },
  {
    name: "C06 index += on a list of lists",
    source: "let m = [[1]]\nm[0] += [2]\nsay m[0].join()\nexit\n",
    candidate: answered([]),
  },
  {
    name: "C07 index += of unknown type",
    source: "let xs = [1]\nxs[0] += hostValue\nsay xs.join()\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV041",
        start: 22,
        end: 31,
        sentence:
          "'xs' holds whole numbers (list[integer]) since line 1, but 'hostValue' may be a number here. If it is, the Tease stops with an error at this line. Round the number with the floor, round or ceil function first.",
      },
      {
        severity: "warning",
        code: "TSV043",
        start: 22,
        end: 31,
        sentence:
          "'+' needs a number, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a number first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
      },
    ]),
    difference:
      "a warning beside the run-time check, as at a variable's store (ADR 0021 1.10; output added)",
  },
  {
    name: "R02 index store on a parameter, empty argument",
    source: 'function f(xs) {\n  xs[0] = "a"\n}\nf([])\nexit\n',
    candidate: answered([]),
  },
  {
    name: "R04 a copy carries its source's type",
    source: 'let a = [1]\nlet b = a\nb[0] = "s"\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 29,
        end: 32,
        sentence:
          "'b' holds whole numbers (list[integer]) since line 2, so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[integer | string]'.",
      },
    ]),
  },
  {
    name: "R06 loop variable is a copy",
    source: 'let m = [[1]]\nfor row in m {\n  row[0] = "a"\n}\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 40,
        end: 43,
        sentence:
          "An element of 'row' holds a whole number (integer) since line 2, so it cannot take text (string). Use a separate list for values of another type.",
      },
    ]),
  },
  {
    name: "S01 index store into an empty list decides",
    source: 'let xs = []\nxs[0] = 1\nxs[0] = "a"\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 30,
        end: 33,
        sentence:
          "'xs', declared on line 1, holds whole numbers (list[integer]) since line 2, so it cannot contain text (string). To allow both, put the type before '=' in the declaration, as in ': list[integer | string]'.",
      },
    ]),
  },
  {
    name: "S09 a key store on an unknown receiver",
    source: 'let d = hostValue\nd["a"] = 2\nexit\n',
    candidate: answered([
      {
        severity: "warning",
        code: "TSV043",
        start: 18,
        end: 24,
        sentence:
          "'d' may not have elements here. If it does not, the Tease stops with an error at this line. 'd' comes from outside the script, so its type is known only when the script runs.",
      },
      {
        severity: "warning",
        code: "TSV043",
        start: 20,
        end: 23,
        sentence:
          "A list index must be a whole number (integer), but '\"a\"' may be text (string) here. If it is, the Tease stops with an error at this line.",
      },
    ]),
    difference:
      "an unknown receiver's member and index checks, with their warnings (A7; output added)",
  },
  {
    name: "S03 a join of lists of objects into an element",
    source: 'let rows = [[{ n: 1 }]]\nrows[0] += [{ n: "x" }]\nexit\n',
    candidate: {
      refused: JOIN,
      ...spanIn(
        'let rows = [[{ n: 1 }]]\nrows[0] += [{ n: "x" }]\nexit\n',
        'rows[0] += [{ n: "x" }]',
      ),
    },
    difference:
      "the route's join gate refuses a join of lists of objects (#2924), as at a variable",
  },
  {
    name: "S04 a join of lists of objects into an element through a property",
    source: 'let o = { rows: [[{ n: 1 }]] }\no.rows[0] += [{ n: "x" }]\nexit\n',
    candidate: {
      refused: JOIN,
      ...spanIn(
        'let o = { rows: [[{ n: 1 }]] }\no.rows[0] += [{ n: "x" }]\nexit\n',
        'o.rows[0] += [{ n: "x" }]',
      ),
    },
    difference:
      "the route's join gate refuses a join of lists of objects (#2924), as at a variable",
  },
  {
    // (the join gate reads the element, not the list: the element is empty, so the join is admitted)
    name: "S08 a join of a list of objects into an empty element",
    source: "let xs = [[]]\nxs[0] += [{ n: 1 }]\nexit\n",
    candidate: answered([]),
  },
  {
    name: "S05 a copy carries its source's element type",
    source: 'let a = [[1]]\nlet b = a\nb[0] = ["s"]\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 32,
        end: 35,
        sentence:
          "An element of an element of 'b' holds a whole number (integer) since line 2, so it cannot take text (string). Use a separate list for values of another type.",
      },
    ]),
  },
  {
    name: "S06 a store of null makes the element optional",
    source: "let xs = [1]\nxs[0] = null\nlet n: integer? = xs[0]\nexit\n",
    candidate: answered([]),
    difference:
      "the removed checker's error is not one: storing null makes the element optional (ADR 0021 1.2)",
  },
  {
    name: "S07 an element store in a function body earlier in source decides",
    source: 'let xs = [[]]\nfunction f {\n  xs[0] = ["a"]\n}\nxs[0] = [1]\nf()\nexit\n',
    candidate: answered([
      {
        severity: "error",
        code: "TSV041",
        start: 54,
        end: 55,
        sentence:
          "An element of an element of 'xs' holds text (string) since line 3, so it cannot take a whole number (integer). Use a separate list for values of another type.",
      },
    ]),
    difference:
      "source order decides (ADR 0021 1.6): the removed checker decided by the order it met the stores",
  },
  // (a conversion without `default:` in the value, #3765, and `randomInteger` in the key, #3767: walked as reads)
  {
    name: "B01 a conversion without a default as the value",
    source: "let xs = [8]\nxs[0] = toInteger(hostValue)\nsay xs.join()\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV078",
        start: 31,
        end: 40,
        sentence:
          "The compiler cannot check here yet that toInteger(...) converts 'hostValue'; it is checked when the script runs. Give a fallback with 'default:' if the value may not convert.",
      },
    ]),
  },
  {
    name: "B02 randomInteger as the key",
    source: "let xs = [8, 9, 10]\nxs[randomInteger(0..=2)] = 1\nsay xs.join()\nexit\n",
    candidate: answered([]),
  },
  // (a whole-number use reads the value's possible kinds, not its place's decided type, ADR 0021 1.2: where the widening
  // store may not have applied, the removed checker's error is a warning and a check; an element store may never have, #3067)
  {
    name: "W01 a variable widened under a branch, then a whole-number use (the control of `main`)",
    source: "let c = hostValue is integer\nlet x = 1\nif c { x = 2.5 }\nlet i: integer = x\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV041",
        start: 73,
        end: 74,
        sentence:
          "'i' is declared as a whole number (integer), but 'x' may be a number here. If it is, the Tease stops with an error at this line. Round the number with the floor, round or ceil function first. 'x' is set inside an 'if' or another branch, so which value reaches this line depends on which branch runs.",
      },
    ]),
    difference:
      "a lost error: the use reads the value's kinds, not the place's decided type (#3067)",
  },
  {
    name: "W02 a property widened under a branch, then a whole-number use (the control of `main`)",
    source:
      "let c = hostValue is integer\nlet o = {n: 1}\nif c { o.n = 2.5 }\nlet i: integer = o.n\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV041",
        start: 80,
        end: 83,
        sentence:
          "'i' is declared as a whole number (integer), but 'o.n' may be a number here. If it is, the Tease stops with an error at this line. Round the number with the floor, round or ceil function first. The value is set inside an 'if' or another branch, so which value reaches this line depends on which branch runs.",
      },
    ]),
    difference:
      "a lost error: the use reads the value's kinds, not the place's decided type (#3067)",
  },
  {
    name: "W03 an element widened under a branch, then a whole-number use",
    source:
      "let c = hostValue is integer\nlet xs = [1]\nif c { xs[0] = 2.5 }\nlet i: integer = xs[0]\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV041",
        start: 80,
        end: 85,
        sentence:
          "'i' is declared as a whole number (integer), but 'xs[0]' may be a number here. If it is, the Tease stops with an error at this line. Round the number with the floor, round or ceil function first. The value is set inside an 'if' or another branch, so which value reaches this line depends on which branch runs.",
      },
    ]),
    difference:
      "a lost error: the use reads the value's kinds, not the place's decided type (#3067)",
  },
  {
    name: "W04 an element widened, then a whole-number use of it",
    source: "let xs = [1]\nxs[0] = 2.5\nlet i: integer = xs[0]\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV041",
        start: 42,
        end: 47,
        sentence:
          "'i' is declared as a whole number (integer), but 'xs[0]' may be a number here. If it is, the Tease stops with an error at this line. Round the number with the floor, round or ceil function first. The value is a list element, and any element of the list may be a number.",
      },
    ]),
    difference:
      "a lost error: the use reads the value's kinds, not the place's decided type (#3067)",
  },
  {
    name: "W05 an element widened, then a count of another",
    source: "let xs = [1, 2]\nxs[0] = 2.5\nrepeat xs[1] {}\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV011",
        start: 35,
        end: 40,
        sentence:
          "A repeat count must be a whole number (integer) of at least 0, but 'xs[1]' may be a number here. If it is, the Tease stops with an error at this line. Round the number with the floor, round or ceil function first. The value is a list element, and any element of the list may be a number.",
      },
    ]),
    difference:
      "a lost error: the use reads the value's kinds, not the place's decided type (#3067)",
  },
  {
    name: "W06 an element widened, then a whole-number use of another",
    source: "let xs = [1, 2]\nxs[0] = 2.5\nlet i: integer = xs[1]\nexit\n",
    candidate: answered([
      {
        severity: "warning",
        code: "TSV041",
        start: 45,
        end: 50,
        sentence:
          "'i' is declared as a whole number (integer), but 'xs[1]' may be a number here. If it is, the Tease stops with an error at this line. Round the number with the floor, round or ceil function first. The value is a list element, and any element of the list may be a number.",
      },
    ]),
    difference:
      "a lost error: the use reads the value's kinds, not the place's decided type (#3067)",
  },
];

/** `source` on the route in each mode, which must agree. */
function compiled(source: string): Answer {
  const files = [{ path: "main.tease", source }];
  const options = { globals: ["hostValue"] };
  const modes = HELD_MODES.map((mode) =>
    mode.run(() => answer(() => compileProjectWithBackend(files, options, CORE_BACKEND), files)),
  );
  for (const [index, mode] of modes.entries())
    assert.deepEqual(mode, modes[0], `${HELD_MODES[index]!.name}: ${source}`);
  return modes[0]!;
}

test("each element store's answer is its row's, alike in the four modes (#3706)", () => {
  const failures = ROWS.flatMap((row) =>
    sideDifferences("candidate", row.candidate, compiled(row.source)).map(
      (difference) => `${row.name}: ${difference}`,
    ),
  );
  assert.deepEqual(failures, []);
});

test("a store of a value the analysis cannot know below an element carries its check, the place in words (#3706)", () => {
  // (the check's place names the part as messages do)
  for (const [source, place] of [
    ["let xs = [1]\nxs[0] += hostValue\nsay xs.join()\nexit\n", "an element of 'xs'"],
    ["let m = [[1]]\nm[0][0] = hostValue\nexit\n", "an element of an element of 'm'"],
    ["let rows = [{ n: 1 }]\nrows[0].n = hostValue\nexit\n", "'n' of an element of 'rows'"],
  ] as const)
    for (const mode of HELD_MODES) {
      const plan = mode.run(
        () =>
          compileProjectWithBackend(
            [{ path: "main.tease", source }],
            { globals: ["hostValue"] },
            CORE_BACKEND,
          ).plan,
      );
      assert.ok(plan !== null, source);
      assert.deepEqual(
        planCheckList(plan).map(({ field, line, type, place }) => ({ field, line, type, place })),
        [{ field: "typeCheck", line: 2, type: "integer", place }],
        `${mode.name}: ${source}`,
      );
    }
});
