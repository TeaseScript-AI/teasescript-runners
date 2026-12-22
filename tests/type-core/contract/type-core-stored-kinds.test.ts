// What a place's stores can bring it, through a real pass (#7239): complete with its kinds, or incomplete.

import assert from "node:assert/strict";
import test from "node:test";

import { storedKinds, type Level } from "../../../src/type-inference/core/contract/stored-kinds.js";
import { KINDS } from "../../../src/type-inference/core/narrowing/kind-bits.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { narrowingPass } from "../../helpers/type-core/type-core-narrowing.js";

interface Row {
  readonly name: string;
  /** The source, the read asked of marked by `@` before it. */
  readonly source: string;
  readonly level?: Level;
  /**
   * `incomplete`, or `complete` with its kinds (`number` a value that is not whole), `proved` after a proof, and `from`
   * the source text where a value that is not whole enters.
   */
  readonly want: string;
}

function said(source: string, level: Level): string {
  const at = source.indexOf("@");
  const text = source.slice(0, at) + source.slice(at + 1);
  const request = coreRequest([{ path: "main.tease", source: text }]);
  if (request === null) return "no request";
  const pass = narrowingPass(request);
  const { program } = pass;
  const read = [...program.occurrenceOf.keys()].find(
    (id) => program.place(id).site?.start === at && program.place(id).site?.file === 0,
  );
  if (read === undefined) return "no read";
  const found = pass.solver.run(storedKinds(pass, read, level));
  if (found.kind === "incomplete") return found.kind;
  const names = KINDS.filter((_, bit) => (found.kinds & (1 << bit)) !== 0);
  const widened = found.evidence.widened;
  return [
    "complete",
    names.join("|") || "nothing",
    ...(found.evidence.proved ? ["proved"] : []),
    ...(widened === null ? [] : ["from", text.slice(widened.start, widened.end)]),
  ].join(" ");
}

function departures(rows: readonly Row[]): string[] {
  return rows.flatMap((row) => {
    const got = said(row.source, row.level ?? 0);
    return got === row.want ? [] : [`${row.name}: ${got}`];
  });
}

const helper = (calls: string): string => `function f(x) {\n  let c = @x\n  return 0\n}\n${calls}`;

test("an unwritten parameter holds every call's actual, a dead one's too, and its default (#7239)", () => {
  assert.deepEqual(
    departures([
      {
        name: "one live named call",
        source: helper("say f(x: 3), instant"),
        want: "complete integer",
      },
      {
        name: "a call after exit",
        source: helper("say f(3), instant\nexit\nsay f(2.5), instant"),
        want: "complete integer|number from 2.5",
      },
      {
        name: "a call under a false condition",
        source: helper("say f(3), instant\nif false {\n  say f(2.5), instant\n}"),
        want: "complete integer|number from 2.5",
      },
      {
        name: "a call in a function nothing calls",
        source: helper("say f(3), instant\nfunction g {\n  return f(2.5)\n}"),
        want: "complete integer|number from 2.5",
      },
      {
        name: "a default every call supplies",
        source: "function f(x = 2.5) {\n  let c = @x\n  return 0\n}\nsay f(3), instant",
        want: "complete integer|number from 2.5",
      },
      {
        name: "an identity function, one of whose calls the view reads as its argument",
        source: "function id(v) {\n  return @v\n}\nsay id(3), instant\nsay id(v: 2.5), instant",
        want: "incomplete",
      },
      {
        name: "a divisor nothing calls its function with",
        source: "let n = 3\nfunction scale(divisor) {\n  n = n / divisor\n}\nlet c = @n",
        want: "incomplete",
      },
    ]),
    [],
  );
});

test("a list's or dict's elements hold each cell, add and indexed store into it (#7239)", () => {
  const read = (lines: string): string => `let xs = [1]\n${lines}\nlet c = @xs`;
  assert.deepEqual(
    departures([
      { name: "a literal's cells", source: read(""), level: 1, want: "complete integer" },
      {
        name: "an indexed store",
        source: read("xs[0] = 2.5"),
        level: 1,
        want: "complete integer|number from 2.5",
      },
      { name: "a bulk add", source: read("xs.addAll([2.5])"), level: 1, want: "incomplete" },
      {
        name: "a method that changes the list",
        source: read("xs.removeAt(0)"),
        level: 1,
        want: "incomplete",
      },
      {
        name: "a list whose own kinds a text leaves incomplete",
        source: "let xs: integer[] | string = [1]\nlet c = @xs",
        level: 1,
        want: "incomplete",
      },
      {
        name: "an element read",
        source: "let xs = [1]\nxs.add(2.5)\nlet e = xs[0]\nlet c = @e",
        want: "complete integer|number from 2.5",
      },
      {
        name: "a loop's element",
        source: "let xs = [1]\nxs.add(2.5)\nfor x in xs {\n  let c = @x\n}",
        want: "complete integer|number from 2.5",
      },
      {
        name: "a dict's entry",
        source: 'let d = dict{a: 1}\nd["b"] = 2.5\nlet e = d["a"]\nlet c = @e',
        want: "complete integer|number from 2.5",
      },
      {
        name: "a written list",
        source: "let xs: integer[] = []\nlet c = @xs",
        level: 1,
        want: "complete integer",
      },
      {
        name: "an empty list",
        source: "let xs = []\nlet c = @xs",
        level: 1,
        want: "complete nothing",
      },
    ]),
    [],
  );
});

test("null and numbers come from literals, written types and operations; anything else is incomplete (#7239)", () => {
  assert.deepEqual(
    departures([
      {
        name: "a stored null",
        source: "let n = 3\nn = null\nlet c = @n",
        want: "complete integer|null",
      },
      {
        name: "a written nullable number",
        source: "let n: number? = 3\nlet c = @n",
        want: "complete integer|number|null from let n: number? = 3",
      },
      {
        name: "a division",
        source: "let n = 3\nlet m = n / 2\nlet c = @m",
        want: "complete integer|number from n / 2",
      },
      {
        name: "a remainder",
        source: "let n = 3\nlet m = -n % 2\nlet c = @m",
        want: "complete integer",
      },
      {
        name: "a written result",
        source: "function f: integer {\n  return 3\n}\nlet n = f()\nlet c = @n",
        want: "complete integer",
      },
      {
        name: "an unwritten result",
        source: "function f {\n  return 3\n}\nlet n = f()\nlet c = @n",
        want: "incomplete",
      },
      { name: "a text", source: 'let n = 3\nn = "a"\nlet c = @n', want: "incomplete" },
      { name: "a comparison", source: "let n = 3 < 4\nlet c = @n", want: "incomplete" },
      { name: "the host's value", source: "let n = hostValue\nlet c = @n", want: "incomplete" },
      {
        name: "a built-in's result",
        source: "let xs = [1]\nlet n = 3\nn = xs.add(2)\nlet c = @n",
        want: "incomplete",
      },
      {
        name: "a written list result's element",
        source: "function f: integer[] {\n  return [1]\n}\nlet e = f()[0]\nlet c = @e",
        want: "incomplete",
      },
    ]),
    [],
  );
});

test("a read a test names passes only a whole result its proof holds (#7239)", () => {
  assert.deepEqual(
    departures([
      {
        name: "a held whole proof",
        source: "let n = 3\nif n is integer {\n  let c = @n\n}\nn = 2.5",
        want: "complete integer proved",
      },
      {
        name: "a proof whose source arrives through a list's cell",
        source: "let xs = [3 / 1]\nlet x = xs[0]\nif x is integer? {\n  let c = @x\n}",
        want: "complete integer proved",
      },
      {
        name: "the host's value under a held proof",
        source: "if hostValue is integer {\n  let c = @hostValue\n}",
        want: "complete integer proved",
      },
      {
        name: "a read no proof holds at",
        source: "let n = 3\nif n is integer {\n  n = 2.5\n  let c = @n\n}",
        want: "incomplete",
      },
      {
        name: "a proof over a store this does not know",
        source: 'let n = 3\nn = "a"\nif n is integer {\n  let c = @n\n}',
        want: "incomplete",
      },
      {
        name: "a proof that allows a value that is not whole",
        source: "let n = 3\nif n is number {\n  let c = @n\n}",
        want: "incomplete",
      },
      {
        name: "a proof of text on the host's value",
        source: "if hostValue is string {\n  let c = @hostValue\n}",
        want: "incomplete",
      },
      {
        name: "the host's value copied before its proof",
        source: "let n = hostValue\nif n is integer {\n  let c = @n\n}",
        want: "incomplete",
      },
    ]),
    [],
  );
});
