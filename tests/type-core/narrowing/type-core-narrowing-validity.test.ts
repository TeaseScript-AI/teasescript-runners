// Narrowing's validity query at a read, through a real pass (#7239): held, clear or undecided.

import assert from "node:assert/strict";
import test from "node:test";

import { EVERY, NULL, WHOLE } from "../../../src/type-inference/core/narrowing/kind-bits.js";
import { validity } from "../../../src/type-inference/core/narrowing/validity.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { narrowingPass } from "../../helpers/type-core/type-core-narrowing.js";

interface Row {
  readonly name: string;
  /** The source, its read marked by `@` before it. */
  readonly source: string;
  readonly want: string;
}

/** A validity as text: `clear`, `undecided`, or `held` and the whole mask of the kinds it leaves (`kind-bits.ts`). */
function said(source: string): string {
  const at = source.indexOf("@");
  const text = source.slice(0, at) + source.slice(at + 1);
  const request = coreRequest([{ path: "main.tease", source: text }], ["hv"]);
  if (request === null) return "no request";
  const pass = narrowingPass(request);
  const { program } = pass;
  const read = [...program.occurrenceOf.keys()].find(
    (id) => program.place(id).site?.start === at && program.place(id).site?.file === 0,
  );
  if (read === undefined) return "no read";
  const found = pass.solver.run(validity(pass, read, []));
  if (found.kind !== "held") return found.kind;
  return `held ${found.allowed}`;
}

function departures(rows: readonly Row[]): string[] {
  return rows.flatMap((row) => {
    const got = said(row.source);
    return got === row.want ? [] : [`${row.name}: ${got}`];
  });
}

/** A read of `n` after a test of it, the test given, and `n` widened after. */
const later = (test: string): string => `let n = 3\n${test}\nlet c = @n\nn = 2.5\nexit\n`;

test("a read is clear only where no test anywhere in the program names its root (#7239)", () => {
  assert.deepEqual(
    departures([
      { name: "no test", source: later(""), want: "clear" },
      {
        name: "a test inside a switch's subject",
        source:
          "let n = 3\nswitch (n is integer) {\n  case true {\n    let c = @n\n  }\n  default {\n    exit\n  }\n}\nn = 2.5\nexit\n",
        want: "undecided",
      },
      {
        name: "a switch's subject a value case tests",
        source: later(
          'switch n {\n  case 3 {\n    say "a", instant\n  }\n  default {\n    exit\n  }\n}',
        ),
        want: "undecided",
      },
      {
        name: "a parameter's default",
        source: later("function f(p = n is integer) {\n  return p\n}\nsay f(), instant"),
        want: "undecided",
      },
      {
        name: "an assignment target's index",
        source: later("function at(b) {\n  return 0\n}\nlet xs = [1, 2]\nxs[at(n is integer)] = 5"),
        want: "undecided",
      },
      {
        name: "a dict entry's comparison",
        source: later("let d = dict{a: n == null}"),
        want: "undecided",
      },
      {
        name: "a button's body",
        source: later(
          'showPermanentButton "b" {\n  if n is integer {\n    say "a", instant\n  }\n}',
        ),
        want: "undecided",
      },
      {
        name: "a later test no run reaches",
        source:
          "let n = 3\nlet c = @n\nif false {\n  if n is integer {\n    exit\n  }\n}\nn = 2.5\nexit\n",
        want: "undecided",
      },
      {
        name: "an element's test, which names its list",
        source: 'let xs = [3]\nif xs[0] is integer {\n  say "a", instant\n}\nlet c = @xs\nexit\n',
        want: "undecided",
      },
      {
        name: "a property's null comparison no condition holds, which names its dict",
        source: "let d = dict{a: 1}\nlet e = dict{k: d.a == null}\nlet c = @d\nexit\n",
        want: "undecided",
      },
    ]),
    [],
  );
});

test("a read is held where the proofs that hold at its point leave it, and undecided where none holds", () => {
  const tested = "let n: number = hv\n";
  assert.deepEqual(
    departures([
      {
        name: "inside the test",
        source: `${tested}if n is integer {\n  let c = @n\n}\nexit\n`,
        want: `held ${WHOLE}`,
      },
      {
        name: "a test on each way into a join",
        source: `${tested}if hv > 1 {\n  if n is not integer {\n    exit\n  }\n} else {\n  if n is not integer or n < 0 {\n    exit\n  }\n}\nlet c = @n\nexit\n`,
        want: `held ${WHOLE}`,
      },
      {
        name: "a whole-number test beside null",
        source: "let n: number? = hv\nif n is integer? {\n  let c = @n\n}\nexit\n",
        want: `held ${WHOLE | NULL}`,
      },
      {
        name: "a load's default, at its call's snapshot (F18)",
        source:
          'let seed: integer? = 3\nlet cp = seed\nif cp is not integer {\n  exit\n}\nlet got = load("k", default: @cp)\nlet t: integer = got\nsay "${t}", instant\ncp = 4.5\nexit\n',
        want: `held ${WHOLE}`,
      },
      {
        name: "a store between the test and the read",
        source: `${tested}if n is integer {\n  n = 2.5\n  let c = @n\n}\nexit\n`,
        want: "undecided",
      },
      {
        name: "a test on one way into a join only",
        source: `${tested}if hv > 1 {\n  if n is not integer {\n    exit\n  }\n}\nlet c = @n\nexit\n`,
        want: "undecided",
      },
      {
        name: "a join of a whole-number test and a null test, which leaves fractions",
        source:
          "let n: number? = hv\nif hv > 1 {\n  if n is not integer {\n    exit\n  }\n} else {\n  if n == null {\n    exit\n  }\n}\nlet c = @n\nexit\n",
        want: `held ${EVERY & ~NULL}`,
      },
    ]),
    [],
  );
});
