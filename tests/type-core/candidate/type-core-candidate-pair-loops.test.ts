// A two-variable `for` on the candidate route (#3839): the key is text and the value has the dict's value type, a copy
// (V30 §23), in every held mode (each order of the consumers and the solver).

import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CandidateOutsideSlice } from "../../../src/type-inference/core/backend.js";
import { inMode, MODES, publicationParts } from "../../helpers/type-core-oracles.js";
import {
  candidate,
  inBothOrders,
  runWith,
} from "../../helpers/type-core/type-core-candidate-setup.js";

/** What a row gives, from V30: a plan whose run says this (warnings unpinned), compile errors, or a refusal by name. */
type Expect =
  | { readonly says: readonly string[] }
  | { readonly errors: readonly string[] }
  | { readonly refused: string };

const LOOP_CHECK = "a check of a loop variable";
const OUTSIDE_STORE = "a store of outside data that the analysis cannot show fits its place";

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const object = (n: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "object",
  properties: [{ name: "n", value: n }],
});
const dict = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "dict",
  entries: [{ key: "a", value }],
});

/** A source form: the lines before the loop, its iterable, the lines after it, and whether `d` names the dict there. */
interface Source {
  readonly before: string;
  readonly iterable: string;
  readonly after: string;
  readonly holds: boolean;
}
// (one source of each answer: a dict whose value type the core knows, and outside data the type test leaves unknown)
const KNOWN: Readonly<Record<string, Source>> = {
  "a dict literal's variable": {
    before: 'let d = dict{"a": $V}\n',
    iterable: "d",
    after: "",
    holds: true,
  },
};
const UNKNOWN: Readonly<Record<string, Source>> = {
  "outside data under is dict": {
    before: "let d = hostValue\nif d is dict {\n",
    iterable: "d",
    after: "}\n",
    holds: false,
  },
};

/** A use in the loop's body, of a list-valued dict (`[1]`) or an object-valued one (`{n: 1}`), and its answers. */
interface Use {
  readonly body: string;
  readonly object?: true;
  /** Read after the loop where `d` names the dict: the copy left it as it was. */
  readonly original?: string;
  readonly known: Expect;
  readonly unknown?: Expect;
}
const USES: Readonly<Record<string, Use>> = {
  "the key as text": { body: 'say k + "!"', known: { says: ["a!"] }, unknown: { says: ["a!"] } },
  "the key as a number": {
    body: "say k + 1",
    known: { errors: ["TSV043"] },
    unknown: { errors: ["TSV043"] },
  },
  "a number stored into the key": { body: "k = 2", known: { errors: ["TSV041"] } },
  "text stored into the key": { body: 'k = "z"\n  k += "y"\n  say k', known: { says: ["zy"] } },
  "a number stored into the key in an inner block": {
    body: "for y in [1] {\n    if y == 1 {\n      k = 2\n    }\n  }",
    known: { errors: ["TSV041"] },
  },
  "a number stored into a copy of the key": {
    body: "let c = k\n  c = 1",
    known: { errors: ["TSV041"] },
  },
  "null stored into the key, then a guarded use": {
    body: 'k = null\n  if k != null {\n    say k + "!"\n  }\n  say "x"',
    known: { says: ["x"] },
  },
  "null stored into the key, then an unguarded use": {
    body: 'k = null\n  say k + "!"',
    known: { errors: ["TSV043"] },
  },
  "a method of the value": {
    body: "say v.join()",
    known: { says: ["1"] },
    unknown: { says: ["1"] },
  },
  "a copy of the value": {
    body: "let r = v\n  say r.join()",
    known: { says: ["1"] },
    unknown: { says: ["1"] },
  },
  "a list stored into the value": {
    body: "v = [9]\n  say v.join()",
    original: 'say d["a"].join()',
    known: { says: ["9"] },
    unknown: { refused: LOOP_CHECK },
  },
  "an element stored into the value": {
    body: "v[0] = 5\n  say v.join()",
    original: 'say d["a"].join()',
    known: { says: ["5"] },
    unknown: { says: ["5"] },
  },
  "text stored into the value": { body: 'v = "x"', known: { errors: ["TSV041"] } },
  "a field stored into the value": {
    body: "v.n = 2\n  say v.n",
    object: true,
    original: 'say d["a"].n',
    known: { says: ["2"] },
    unknown: { says: ["2"] },
  },
  "a field added to in the value": {
    body: "v.n += 2\n  say v.n",
    object: true,
    known: { says: ["3"] },
    unknown: { refused: LOOP_CHECK },
  },
};

interface Row {
  readonly name: string;
  readonly source: string;
  readonly hostValue: SerializableRuntimeValue;
  readonly expect: Expect;
}

function row(form: string, source: Source, use: string, known: boolean): Row | null {
  const { body, object: objects, original, known: whenKnown, unknown } = USES[use]!;
  const expect = known ? whenKnown : unknown;
  if (expect === undefined) return null;
  const value = objects === true ? "{ n: 1 }" : "[1]";
  const shape = (text: string) => text.replace("$V", value);
  const after = original !== undefined && source.holds ? `${original}\n` : "";
  const says = "says" in expect && after !== "" ? { says: [...expect.says, "1"] } : expect;
  return {
    name: `${use}, over ${form}`,
    source: `${shape(source.before)}for k, v in ${source.iterable} {\n  ${body}\n}\n${shape(source.after)}${after}exit\n`,
    hostValue: dict(objects === true ? object(1) : list(1)),
    expect: says,
  };
}

const ROWS: readonly Row[] = [
  ...[true, false].flatMap((known) =>
    Object.entries(known ? KNOWN : UNKNOWN).flatMap(([form, source]) =>
      Object.keys(USES).flatMap((use) => row(form, source, use, known) ?? []),
    ),
  ),
  // a compound store of outside data into the key: #2727's refusal, as for any text variable; tested as text, it runs
  {
    name: "outside data added to the key",
    source: 'let d = dict{"a": 1}\nfor k, v in d {\n  k += hostValue\n}\nexit\n',
    hostValue: "z",
    expect: { refused: OUTSIDE_STORE },
  },
  {
    name: "outside data tested as text added to the key",
    source:
      'let d = dict{"a": 1}\nfor k, v in d {\n  if hostValue is string {\n    k += hostValue\n  }\n  say k\n}\nexit\n',
    hostValue: "z",
    expect: { says: ["az"] },
  },
  // the issue's stores over outside data in a variable, a host value and an untyped parameter, and the comment's
  // fallback into a field under the test
  {
    name: "a list stored into the value, over outside data",
    source: "let d = hostValue\nfor k, v in d {\n  v = [9]\n  say v.join()\n}\nexit\n",
    hostValue: dict(list(1)),
    expect: { refused: LOOP_CHECK },
  },
  {
    name: "a list stored into the value, over a host value",
    source: "for k, v in hostValue {\n  v = [9]\n  say v.join()\n}\nexit\n",
    hostValue: dict(list(1)),
    expect: { refused: LOOP_CHECK },
  },
  {
    name: "a list stored into the value, over an untyped parameter of outside data",
    source:
      "function f(d) {\n  for k, v in d {\n    v = [9]\n    say v.join()\n  }\n}\nf(hostValue)\nexit\n",
    hostValue: dict(list(1)),
    expect: { refused: LOOP_CHECK },
  },
  {
    name: "a fallback stored into the value's field, under is dict",
    source:
      "let t: integer? = hostValue\nlet d = hostValue\nif d is dict {\n  for k, x in d {\n    x.n = t otherwise 3\n    say x.n\n  }\n}\nexit\n",
    hostValue: null,
    expect: { says: [] },
  },
];

/** The row's answer in one compile: its plan's run, its errors, or the refusal's text. */
function answer(r: Row): Expect {
  try {
    const result = candidate(r.source);
    const errors = result.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
    if (result.plan === null) return { errors };
    assert.deepEqual(errors, [], r.name);
    const ran = runWith(result.plan, r.hostValue);
    return ran.failure === null ? { says: ran.says } : { errors: [ran.failure.split("@")[0]!] };
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return { refused: error.what };
    throw error;
  }
}

test("a two-variable for binds its key as text and its value as a copy of the dict's value, over a known dict and outside data, in every held mode (#3839, V30 §23)", () => {
  const wrong: string[] = [];
  for (const r of ROWS)
    for (const mode of MODES) {
      const got = inMode(mode, () => answer(r));
      if (!isDeepStrictEqual(got, r.expect))
        wrong.push(`${r.name} in ${JSON.stringify(mode)}: ${JSON.stringify(got)}`);
    }
  assert.deepEqual(wrong, []);
});

test("outside data stored into a loop variable of text is checked as text where the script runs, over a dict's keys and over a value no variable holds (#3839, #5691)", () => {
  for (const [before, loop] of [
    ['let d = dict{"a": 1}\n', "k, v in d"],
    ['let line = "a"\n', 'k in line.split(" ")'],
    ['function make {\n  return ["a"]\n}\n', "k in make()"],
  ]) {
    const source = `${before}for ${loop} {\n  k = hostValue\n  say k\n}\nexit\n`;
    const result = inBothOrders(() => candidate(source));
    assert.ok(result.plan !== null, loop);
    const at = source.indexOf("hostValue");
    assert.deepEqual(runWith(result.plan, "z").says, ["z"], loop);
    assert.equal(runWith(result.plan, 3).failure, `TSR058@${at}:${at + "hostValue".length}`, loop);
  }
});

test("a one-variable loop's variable is decided at its name, not at the iterable, as on main (#3839's sites)", () => {
  // (only a pair loop's source places stand at the iterable)
  const source = "let xs = [1]\nfor x in xs {\n  say x + 1\n}\nexit\n";
  const at = (text: string, length: number) => {
    const start = source.indexOf(text);
    return { file: 0, start, end: start + length };
  };
  for (const mode of MODES) {
    const parts = publicationParts([{ path: "main.tease", source }], mode, []);
    assert.ok(parts !== null);
    // (the answers' text is a JSON string of the published JSON)
    const { admitted }: { admitted: [number, { decider?: unknown }, unknown][] } = JSON.parse(
      JSON.parse(parts.answers),
    );
    const deciders = admitted.map(([, whole]) => whole.decider).filter((d) => d !== undefined);
    // (the list literal decides `xs`, and the loop's variable is decided at its own name)
    assert.deepEqual(deciders, [at("[1]", 3), at("x in", 1)], JSON.stringify(mode));
  }
});
