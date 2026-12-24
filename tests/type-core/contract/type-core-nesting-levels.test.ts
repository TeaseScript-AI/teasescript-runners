import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { CONVERSIONS } from "../../../src/conversions.js";
import { DICT_METHODS, DICT_PROPERTIES } from "../../../src/dict-operations.js";
import { isListMethod, LIST_METHODS, LIST_PROPERTIES } from "../../../src/list-methods.js";
import {
  CALENDAR_DURATION_PARTS,
  CLOCK_CONTRACTS,
  TEMPORAL_FIELDS,
  TEMPORAL_METHODS,
} from "../../../src/temporal-builtins.js";
import { TEXT_METHODS } from "../../../src/text-operations.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { withTestAllowance } from "../../../src/type-inference/core/budget.js";
import { operandsOf } from "../../../src/type-inference/core/carriers.js";
import { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import {
  NestingIndex,
  withoutNestingCut,
} from "../../../src/type-inference/core/indexes/nesting.js";
import { kindLevel } from "../../../src/type-inference/core/indexes/nesting/levels.js";
import {
  clockResult,
  conversionCategory,
  declaredElement,
  declaredMethod,
  declaredProperty,
  declaredResult,
  dictList,
  kindElement,
  measuresLength,
  memberResult,
  methodCategory,
  selectsElement,
} from "../../../src/type-inference/core/method-categories.js";
import { OPERATOR_ROWS } from "../../../src/type-inference/core/operator-table.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import { Retained } from "../../../src/type-inference/core/retained/retained.js";
import type { PlaceId } from "../../../src/type-inference/graph.js";
import { VALUE_KIND_NAMES } from "../../../src/values/value-kinds.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { inMode, MODES } from "../../helpers/type-core-oracles.js";
import { SWEEP } from "../../helpers/sweep.js";
import { CHILD_BOUND_MS } from "../../helpers/child-bound.js";

/*
 * #2764: the level a value brings into a cycle is never below what the analysis knows of it. Each way a value enters
 * with a level (`indexes/nesting/levels.ts`, the routes in `nesting/routes.ts`) gives sources, made from the language's
 * tables, that put such a value `a0` into a wrap cycle. Each is analysed without the cut (`withoutNestingCut`) and with
 * it, in every order and sharing: at each element level of `a1` down to one below the deepest at which the uncut
 * analysis knows `a0` (what enters the cycle, ADR 0021 rule 1.1), wherever the uncut answer holds a known kind, the
 * cut's answer is the same.
 */

const WRAP = "function wrap(x) {\n  return [x]\n}\n";
const DEEPEST = 4;

/** The kinds whose values hold declared elements (`kindElement`): a range's whole numbers. */
const DECLARING = VALUE_KIND_NAMES.filter((kind) => kindElement(kind) !== undefined);

/** A list method's call with each required argument `1`. */
function listCall(name: keyof typeof LIST_METHODS): string {
  const parameters: readonly object[] = LIST_METHODS[name].parameters;
  const required = parameters.filter(
    (parameter) => !("optional" in parameter) || parameter.optional !== true,
  );
  return `${name}(${required.map(() => "1").join(", ")})`;
}

/** The methods that copy their receiver's elements, a kind's declared ones among them (`methodCategory`). */
const COPIES = Object.keys(LIST_METHODS)
  .filter(isListMethod)
  .filter((name) => methodCategory(name)?.gives.kind === "copy");

/** The written types the rows put at a variable, a parameter and a result. */
function writtenTerms(): string[] {
  // (and the collections written without their elements: those hold a level of values the compiler cannot know)
  return ["list", "list[]", "set", "dict"].concat(
    [...DECLARING, "integer"].flatMap((base) => [
      base,
      `${base}[]`,
      `${base}[][]`,
      `${base}[] set`,
      `${base}[][] | string`,
      `${base}[]?`,
    ]),
  );
}

/** `a0` read from a value of written type `type`, at a variable, a parameter or a result; `expose` reads it. */
function writtenSeeds(type: string, expose: (value: string) => string): string[] {
  return [
    `let w: ${type} = hostValue\nlet a0 = ${expose("w")}`,
    `function seed(w: ${type}) {\n  return ${expose("w")}\n}\nlet a0 = seed(hostValue)`,
    `function seed(v): ${type} {\n  return v\n}\nlet a0 = ${expose("seed(hostValue)")}`,
    `let w: ${type} = load("k", default: hostValue)\nlet a0 = ${expose("w")}`,
  ];
}

/** The dict members that list a dict's keys or values (`dictList`), read below any path. */
const MEMBERS = Object.keys(DICT_PROPERTIES).filter((name) => dictList(name) !== undefined);

/** A function whose result holds its argument's loop values, each wrapped once. */
const FILL =
  "function fill(d) {\n  let out = []\n  for value in d {\n    out = [value]\n  }\n  return out\n}\n";

/** A call of each text method whose list holds declared elements (`declaredElement`). */
const TEXT_LIST_CALLS: Readonly<Record<string, string>> = {
  split: 'split(" ")',
  findAll: "findAll(/[a-z]/)",
};

/** Each way a value enters with a level, by where `levels.ts` or the routes read it; each row's sources set `a0`. */
/**
 * The wrap cycle through a parameter of written type `type`, with the levels that type writes (`written`): a list's,
 * a dict's or a set's, a kind's declared elements'; none for an unwritten element.
 */
function writtenWrap(
  type: string,
  written: number,
): { readonly wrap: string; readonly written: number } {
  return { wrap: `function wrap(x: ${type}) {\n  return [x]\n}\n`, written };
}

/** The values the written-parameter rows put into their cycle. */
const INTO_WRITTEN = [
  "let a0 = hostValue",
  "let a0 = [[1]]",
  "let a0 = [[[1]]]",
  "let a0 = [1..3]",
];

const ROWS: readonly {
  readonly row: string;
  readonly seeds: readonly string[];
  /** The cycle, when not `WRAP`, and the levels its parameter's written type writes. */
  readonly through?: { readonly wrap: string; readonly written: number };
}[] = [
  ...(
    [
      ["integer[]", 1],
      ["integer[][]", 2],
      ["range[]", 2],
      ["string dict", 1],
      ["integer[][] | string", 2],
    ] as const
  ).map(([type, written]) => ({
    row: `a written place in the cycle, closed (${type})`,
    seeds: INTO_WRITTEN,
    through: writtenWrap(type, written),
  })),
  ...(
    [
      ["list", 0],
      ["list[]", 1],
      ["dict", 0],
      ["object", 0],
    ] as const
  ).map(([type, written]) => ({
    row: `a written place in the cycle, with an open level (${type})`,
    seeds: INTO_WRITTEN,
    through: writtenWrap(type, written),
  })),
  { row: "a written type", seeds: writtenTerms().flatMap((type) => writtenSeeds(type, (v) => v)) },
  {
    row: "a kind's declared elements, copied",
    seeds: [
      ...DECLARING.flatMap((kind) =>
        COPIES.flatMap((name) => writtenSeeds(kind, (v) => `${v}.${listCall(name)}`)),
      ),
      ...COPIES.map((name) => `let a0 = (1..3).${listCall(name)}`),
    ],
  },
  {
    row: "a loop's value",
    seeds: [
      ...DECLARING.flatMap((kind) => writtenSeeds(kind, (v) => `fill(${v})`)).map(
        (seed) => FILL + seed,
      ),
      `${FILL}let a0 = fill(1..3)`,
      `${FILL}let a0 = fill(dict{})`,
      `${FILL}let pool = dict{}\npool["k"] = [1]\nlet a0 = fill(pool)`,
      `${FILL}let a0 = fill([[1]])`,
      `${FILL}let a0 = fill(set[[1]])`,
    ],
  },
  {
    row: "a dict's member list",
    seeds: Object.keys(DICT_PROPERTIES)
      .filter((name) => dictList(name) !== undefined)
      .flatMap((name) => [
        `let a0 = dict{}.${name}`,
        `let d = dict{}\nd["k"] = [1]\nlet a0 = d.${name}`,
      ]),
  },
  {
    row: "a list of text's element",
    seeds: Object.entries(TEXT_LIST_CALLS).flatMap(([, call]) => [
      `let a0 = "a b".${call}`,
      `let a0 = ["a b".${call}]`,
    ]),
  },
  {
    row: "a tag query's list",
    seeds: ['let a0 = findImages(where: "a")', "let a0 = [findScripts()]"],
  },
  {
    row: "the player profile's name list",
    seeds: ["let a0 = playerProfile.petNames", "let a0 = [playerProfile.petNames]"],
  },
  {
    // (a list method's result or a length, on a list with elements and on one without; host data; a call)
    row: "an expression's value, a kind at its root",
    seeds: [
      ...Object.keys(LIST_METHODS)
        .filter(isListMethod)
        .filter((name) => methodCategory(name) !== undefined)
        .flatMap((name) => [
          `let a0 = [[1].${listCall(name)}]`,
          `let xs = []\nlet a0 = [xs.${listCall(name)}]`,
        ]),
      ...Object.keys(LIST_PROPERTIES)
        .filter((name) => measuresLength(name))
        .map((name) => `let a0 = [[1].${name}]`),
      "let a0 = [hostValue]",
      "function same(v) {\n  return v\n}\nlet a0 = [same(1)]",
      "let c = askChoice 5, 10\nlet a0 = [c]",
      'let f = dict{}\nf["a"] = { value: false, text: "A" }\nlet c = askForm "q", fields: f\nlet a0 = [c]',
      ...MEMBERS.map((name) => `let a0 = [dict{}.${name}]`),
      ...Object.keys(LIST_PROPERTIES)
        .filter((name) => selectsElement(name))
        .map((name) => `let xs = []\nlet a0 = [xs.${name}]`),
    ],
  },
  {
    row: "a fixed value: a function's null, a dict loop's key",
    seeds: [
      'function f {\n  say "x"\n}\nlet a0 = [f()]',
      'let pool = dict{}\npool["k"] = 1\nlet a0 = []\nfor key, value in pool {\n  a0 = [key]\n}',
    ],
  },
  {
    row: "a store in code that never runs",
    seeds: [
      "let a0 = []\nfor value in dict{} {\n  a0 = [value]\n}",
      "let a0 = []\nfor value in dict{} {\n  a0 = [[[value]]]\n}",
    ],
  },
  {
    row: "a literal",
    seeds: [
      "let a0 = [[1]]",
      "let a0 = [[[1]]]",
      "let a0 = set[[1]]",
      "let a0 = [1..3]",
      "let a0 = [dict{}]",
      "let a0 = [[dict{}]]",
      "let a0 = {v: [[1]]}",
      'let d = dict{}\nd["k"] = [[1]]\nlet a0 = d',
    ],
  },
];

/**
 * The paths each analysis is asked at, with their element levels: `k` element steps, and each dict member's elements
 * below them, a dict's values at its elements' level, its keys, a list it makes, at its own.
 */
const PATHS: readonly { readonly steps: readonly string[]; readonly level: number }[] = Array.from(
  { length: DEEPEST + 1 },
  (_, k) => {
    const elements = Array.from({ length: k }, () => "element");
    return [
      { steps: elements, level: k },
      ...(k < DEEPEST
        ? MEMBERS.map((name) => ({
            steps: [...elements, name, "element"],
            level: dictList(name) === "values" ? k + 1 : k,
          }))
        : []),
    ];
  },
).flat();

/** `name`'s kinds at each of `PATHS`, as tags with their contexts, for each of `names`. */
function levels(source: string, names: readonly string[]): readonly (readonly string[][])[] {
  const request = coreRequest([{ path: "main.tease", source }], ["hostValue"]);
  assert.ok(request !== null, source);
  const program = new CoreProgram(request);
  const answers = analyseCore(request);
  return names.map((name) => {
    const place = program.places.find(
      (candidate) => candidate.kind.kind === "binding" && candidate.kind.name === name,
    )!;
    return PATHS.map(({ steps }) =>
      answers
        .place(place.id, steps)
        .contract.kinds.map((item) => `${item.tag}/${item.context ?? ""}`),
    );
  });
}

/** Whether an answer holds a known kind: neither unknown nor `empty`. */
function known(items: readonly string[]): boolean {
  return items.some((item) => !item.startsWith("unknown/") && !item.startsWith("empty/"));
}

for (const { row, seeds, through } of ROWS)
  test(`the cut keeps every level the analysis knows of ${row}, in every order and sharing`, () => {
    for (const seed of seeds) {
      const source = `${through?.wrap ?? WRAP}${seed}\nlet a1 = wrap(a0)\nlet a2 = wrap(a1)\n`;
      // (what enters the cycle, `a0`, is known to `entering` levels without the cut, a written parameter's levels
      // among them; the cycle's values one level deeper, ADR 0021 rule 1.1: there, the cut's answer is the uncut one)
      const [a0, a1] = withoutNestingCut(() => levels(source, ["a0", "a1"]));
      const entering = Math.max(
        through?.written ?? 0,
        ...a0!.flatMap((items, at) => (known(items) ? [PATHS[at]!.level] : [])),
      );
      assert.ok(entering < DEEPEST, source);
      for (const mode of MODES) {
        const [cut] = inMode(mode, () => levels(source, ["a1"]));
        PATHS.forEach(({ steps, level }, at) => {
          if (level <= entering + 1 && known(a1![at]!))
            assert.deepEqual(
              cut![at],
              a1![at],
              `${source}\n(a1 at ${steps.join(".")}, ${JSON.stringify(mode)})`,
            );
        });
      }
    }
  });

/*
 * #2794: places that plain copies of weight zero join in both directions count as one place to the refinement by name
 * (r4-455), so a property stored into one of them only from outside (`s.c`) is held by all: the same value under each
 * alias. `o` carries it into `d`'s growing cycle, which is cut one level deeper than where the property was held only
 * at `s` (4). The cut is never shallower than that, and every answer above it is the analysis's without the cut.
 */
test("a property stored into one of two places that copy each other both ways is held by both", () => {
  const source =
    "let o = {a: 1, b: []}\nlet s = o\no = s\ns.c = [[[1]]]\nlet x = o.a\no.b = [[x]]\nlet d = [o]\nd = [d]\n" +
    "say d[0][0][0]\nexit\n";
  const request = coreRequest([{ path: "main.tease", source }], []);
  assert.ok(request !== null);
  const program = new CoreProgram(request);
  program.index();
  const index = new NestingIndex(
    program,
    new DefinitionIndex(program),
    // (#1072 R26: captures nothing)
    Retained.closure("NestingIndex.live", () => true),
    // (#1072 R26: captures the indexed program)
    Retained.closure("NestingIndex.operands", (value: PlaceId) => operandsOf(program, value)),
  );
  const place = (name: string): number =>
    program.places.find((at) => at.kind.kind === "binding" && at.kind.name === name)!.id;
  assert.equal(index.cutDepth(place("d")), 5);
  const paths = [
    ...Array.from({ length: 5 }, (_, k) => ({
      name: "d",
      steps: Array<string>(k).fill("element"),
    })),
    ...["o", "s"].flatMap((name) =>
      ["", "a", "b", "c"].flatMap((label) =>
        Array.from({ length: 4 }, (_, k) => ({
          name,
          steps: [...(label === "" ? [] : [label]), ...Array<string>(k).fill("element")],
        })),
      ),
    ),
  ];
  for (const mode of MODES) {
    const kinds = (): readonly string[][] => {
      const answers = analyseCore(request);
      return paths.map(({ name, steps }) =>
        answers
          .place(place(name), steps)
          .contract.kinds.map((kind) => `${kind.tag}/${kind.context ?? ""}`)
          .sort(),
      );
    };
    const cut = inMode(mode, kinds);
    const uncut = withoutNestingCut(() => inMode(mode, kinds));
    paths.forEach(({ name, steps }, at) => {
      if (uncut[at]!.some((kind) => !kind.startsWith("unknown/") && !kind.startsWith("empty/")))
        assert.deepEqual(cut[at], uncut[at], `${name}.${steps.join(".")} ${JSON.stringify(mode)}`);
    });
  }
});

test("no built-in's declared result holds declared elements but the range operator's and a list of text's", () => {
  // (a declared result of level 0 is never below what the analysis knows: a cycle's entering level is at least 0. One
  // that holds declared elements needs its row above)
  const methods = [
    ...Object.keys(LIST_METHODS),
    ...Object.keys(DICT_METHODS),
    ...Object.keys(TEXT_METHODS),
    ...Object.keys(TEMPORAL_METHODS),
  ];
  const properties = [
    ...Object.keys(LIST_PROPERTIES),
    ...Object.keys(DICT_PROPERTIES),
    ...Object.keys(TEMPORAL_FIELDS),
    ...Object.keys(CALENDAR_DURATION_PARTS),
  ];
  const declared = [
    ...methods.flatMap((name) => {
      const gives = methodCategory(name)?.gives;
      return gives?.kind === "declared" ? declaredResult(name, gives.kinds, "unknown") : [];
    }),
    ...VALUE_KIND_NAMES.flatMap((kind) =>
      methods.flatMap((name) => declaredMethod(kind, name) ?? []),
    ),
    ...VALUE_KIND_NAMES.flatMap((kind) =>
      properties.flatMap((name) => declaredProperty(kind, name) ?? []),
    ),
    ...properties.flatMap((name) => memberResult(name) ?? []),
    ...Object.keys(CLOCK_CONTRACTS).flatMap((name) => clockResult(name) ?? []),
    ...Object.keys(CONVERSIONS).flatMap((name) => {
      const conversion = conversionCategory(name);
      return conversion?.kind === "converts" ? [conversion.result] : [];
    }),
    ...OPERATOR_ROWS.map((row) => row.result),
  ];
  assert.deepEqual(
    [...new Set(declared)].filter((kind) => kindLevel(kind) > 0),
    [],
  );
  // (a method whose list holds declared elements has a seed in that row)
  assert.deepEqual(
    methods.filter(
      (name) =>
        VALUE_KIND_NAMES.some((kind) => declaredElement(kind, name) !== undefined) &&
        !Object.hasOwn(TEXT_LIST_CALLS, name),
    ),
    [],
  );
});

const range = (n: number): readonly number[] => Array.from({ length: n }, (_, i) => i);

/**
 * The index's dimensions, each a count in one program: plain routes into the place properties are read below
 * (`p = o`), aliases of the object copied back into it, properties read, properties stored, properties read and
 * stored back one level deeper (a cycle by name each), plain readers of the read place, and more members of the
 * component that grows with names ignored.
 */
const DIMENSIONS = ["routes", "aliases", "read", "stored", "both", "readers", "members"] as const;
type Counts = Readonly<Record<(typeof DIMENSIONS)[number], number>>;

/** One program with `k` of each dimension; it always reads a property and stores one deeper, so a component grows. */
function widthSource(k: Counts): string {
  const read = Math.max(k.read, 1);
  const stored = Math.max(k.stored, 1);
  const fields = [
    ...range(read).map((i) => `r${i}: 1`),
    ...range(stored).map((i) => `w${i}: []`),
    ...range(k.both).map((i) => `g${i}: []`),
  ];
  return [
    `let o = {${fields.join(", ")}}`,
    "let p = o",
    ...range(k.routes).map(() => "p = o"),
    ...range(k.aliases).map((i) => `let s${i} = o\no = s${i}`),
    ...range(read).map((i) => `let x${i} = p.r${i}`),
    ...range(stored).map((i) => `o.w${i} = [[x${i % read}]]`),
    ...range(k.both).map((i) => `let z${i} = p.g${i}\no.g${i} = [z${i}]`),
    ...range(k.readers).map((i) => `let e${i} = p`),
    ...range(k.members).map((i) => `let d${i} = [x${i % read}]\no.w${i % stored} = [d${i}]`),
    "say o.w0[0][0][0]",
    "exit\n",
  ].join("\n");
}

/** Each dimension alone at `n`, and each pair of them, the others at 2. */
const GENERATED: readonly { readonly name: string; readonly source: (n: number) => string }[] =
  DIMENSIONS.flatMap((first, a) =>
    DIMENSIONS.slice(a).map((second) => ({
      name: first === second ? first : `${first} × ${second}`,
      source: (n: number) => {
        const count = (d: (typeof DIMENSIONS)[number]): number =>
          d === first || d === second ? n : 2;
        return widthSource({
          routes: count("routes"),
          aliases: count("aliases"),
          read: count("read"),
          stored: count("stored"),
          both: count("both"),
          readers: count("readers"),
          members: count("members"),
        });
      },
    })),
  );

/** Shapes beside the generated ones: a nested object, a dict's keys, a cycle by name, routes through two properties. */
const pairs = (owner: string, n: number): string =>
  range(n)
    .map((i) => `let x${i} = ${owner}.a${i}\nlet y${i} = [x${i}]\n${owner}.b${i} = [[y${i}]]`)
    .join("\n");
const fields = (n: number): string =>
  range(n)
    .map((i) => `a${i}: 1, b${i}: []`)
    .join(", ");
const SHAPES: readonly { readonly name: string; readonly source: (n: number) => string }[] = [
  {
    name: "nested object",
    source: (n) =>
      `let o = {inner: {${fields(n)}}}\nlet p = o.inner\n${pairs("p", n)}\nsay p.b0[0][0][0]\nexit\n`,
  },
  {
    name: "dict keys",
    source: (n) =>
      [
        "let d = dict{}",
        ...range(n).map((i) => `d["a${i}"] = 1\nd["b${i}"] = []`),
        ...range(n).map(
          (i) => `let x${i} = d["a${i}"]\nlet y${i} = [x${i}]\nd["b${i}"] = [[y${i}]]`,
        ),
        "exit\n",
      ].join("\n"),
  },
  {
    name: "one pair grows",
    source: (n) =>
      `let o = {${fields(n)}}\n${pairs("o", n)}\no.b0 = [o.b0]\nsay o.b0[0][0][0]\nexit\n`,
  },
  {
    name: "reads two properties deep",
    source: (n) =>
      [
        `let o = {${range(n)
          .map((i) => `a${i}: {t: 1}, b${i}: []`)
          .join(", ")}}`,
        ...range(n).map((i) => `let x${i} = o.a${i}.t\nlet y${i} = [x${i}]\no.b${i} = [[y${i}]]`),
        "exit\n",
      ].join("\n"),
  },
  {
    name: "stores two properties deep",
    source: (n) =>
      [
        `let o = {${range(n)
          .map((i) => `a${i}: 1, b${i}: {t: []}`)
          .join(", ")}}`,
        ...range(n).map((i) => `let x${i} = o.a${i}\nlet y${i} = [x${i}]\no.b${i}.t = [[y${i}]]`),
        "exit\n",
      ].join("\n"),
  },
  {
    name: "readers that also take a value from outside",
    source: (n) =>
      [
        `let k = [1]\nlet o = {${fields(n)}}`,
        ...range(n).map(
          (i) => `let x${i} = o.a${i}\nx${i} = k\nlet y${i} = [x${i}]\no.b${i} = [[y${i}]]`,
        ),
        "exit\n",
      ].join("\n"),
  },
  // (controls, with no component that grows: copies one way, copies both ways, and a scalar that never asks the index)
  {
    name: "copies one way",
    source: (n) =>
      [
        "let o = [[[1]]]",
        "let p = o",
        ...range(n).map(() => "p = o"),
        "say p[0][0][0]",
        "exit\n",
      ].join("\n"),
  },
  {
    name: "copies both ways",
    source: (n) =>
      [
        "let o = {p: [[[1]]]}",
        ...range(n).map((i) => `let s${i} = o\no = s${i}`),
        "say o.p[0][0][0]",
        "exit\n",
      ].join("\n"),
  },
  {
    name: "many objects",
    source: (n) =>
      range(n)
        .map(
          (i) =>
            `let o${i} = {a: 1, b: []}\nlet x${i} = o${i}.a\nlet y${i} = [x${i}]\no${i}.b = [[y${i}]]`,
        )
        .concat("exit\n")
        .join("\n"),
  },
  { name: "properties stored apart", source: (n) => PROPERTIES_STORED_APART(n) },
];

/**
 * `n` properties of one object, each stored on its own before it is read (#2794): every property's
 * walk from its stores toward its read passes the object, whose readers are all `n` properties' reads.
 */
const PROPERTIES_STORED_APART = (n: number): string =>
  [
    "let o = {}",
    ...range(n).map((i) => `o.a${i} = 1\no.b${i} = []`),
    ...range(n).map((i) => `let x${i} = o.a${i}\nlet y${i} = [x${i}]\no.b${i} = [[y${i}]]`),
    "say o.b0[0][0][0]",
    "exit\n",
  ].join("\n");

/** `n` readers of one list that each store it back one level deeper: one component that grows with names or without. */
const READERS = (n: number): string =>
  `let a = []\nrepeat 3 {\n${range(n)
    .map((i) => `  let r${i} = a\n  a = [r${i}]`)
    .join("\n")}\n}\nexit\n`;

/** A budget's `indexSteps`: the indexes' work, the nesting index's among them. */
const indexSteps = (budget: ReturnType<typeof analyseCore>["budget"]): number =>
  budget.counts.get("indexSteps") ?? 0;

/** A list of a row's measurements at each of `sizes`, doubling: their factors. */
const factors = (series: readonly number[]): readonly number[] =>
  series.slice(1).map((value, at) => value / series[at]!);

/**
 * The rows over the gate's 10 %: their measured excess at 64 in the forward mode and at 256 (the most of the four modes),
 * each rounded up to 0.1 %, on `main` with #2802, every walk of the index charged (#2794; job 1116225145a0b5): recorded so
 * that a change adding index work to a row fails until it is recorded again (`BENCHMARK-AND-CHECK-SCALING.md`).
 */
const OVER: ReadonlyMap<string, readonly [at64: number, at256: number]> = new Map([
  ["routes", [37.6, 48.3]],
  ["routes × aliases", [20.4, 20.0]],
  ["routes × read", [19.7, 20.2]],
  ["routes × stored", [15.5, 16.6]],
  ["routes × both", [121.4, 500.1]],
  ["routes × readers", [27.9, 29.8]],
  ["routes × members", [23.2, 24.8]],
  ["aliases × stored", [10.1, 10.3]],
  ["aliases × both", [19.2, 20.6]],
  ["aliases × members", [14.9, 15.1]],
  ["read × stored", [12.2, 12.8]],
  ["read × both", [19.0, 20.8]],
  ["read × members", [15.9, 17.1]],
  ["stored", [11.1, 11.8]],
  ["stored × both", [16.7, 18.4]],
  ["stored × readers", [11.0, 11.5]],
  ["stored × members", [13.2, 14.3]],
  ["both", [22.9, 25.9]],
  ["both × readers", [21.7, 24.2]],
  ["both × members", [21.0, 23.0]],
  ["readers", [13.0, 10.6]],
  ["readers × members", [17.0, 17.9]],
  ["members", [18.1, 19.3]],
  ["nested object", [16.0, 17.7]],
  ["one pair grows", [15.3, 17.4]],
  ["reads two properties deep", [15.0, 16.8]],
  ["stores two properties deep", [14.0, 15.6]],
  ["readers that also take a value from outside", [14.9, 16.7]],
  ["copies one way", [10.9, 10.7]],
  ["many objects", [18.6, 21.6]],
  ["properties stored apart", [12.8, 14.4]],
]);

/**
 * The one row whose index work is a product of two dimensions: `n` parallel one-way routes into a place and `n`
 * properties both read and stored there (#2794's known limit, #2914). Its index work grows ×3.477, ×3.781 and ×3.953
 * per doubling in every mode, with every walk of the index charged (job 1116225145a0b5); it is held to those factors
 * rounded up, so that it cannot worsen, and a second such row fails the clause.
 */
const PRODUCT = { name: "routes × both", factors: [3.48, 3.79, 3.96] } as const;

/** A row's measurements at `sizes` in `mode`: units with and without the cut, the index's added work, the contract's. */
function gateRow(
  source: (n: number) => string,
  sizes: readonly number[],
  mode: (typeof MODES)[number],
) {
  return sizes.map((n) => {
    const request = coreRequest([{ path: "main.tease", source: source(n) }], []);
    assert.ok(request !== null, `${n}`);
    const run = () =>
      inMode(mode, () => withTestAllowance(3_000_000, () => analyseCore(request).budget));
    const cut = run();
    const uncut = withoutNestingCut(run);
    return {
      n,
      exhausted: cut.exhausted,
      cut: cut.total,
      uncut: uncut.total,
      index: indexSteps(cut) - indexSteps(uncut),
      contract: cut.total - indexSteps(cut) - (uncut.total - indexSteps(uncut)),
    };
  });
}

/**
 * The per-doubling clause in reading (ii) of the gate's bullet "A count with a fixed intercept": the units grow by a
 * factor at most main's at every doubling (the strict reading), or the index's added work at most doubles per doubling
 * while the contract's own work is at most main's at every size; "A saving" passes as well. `PRODUCT` is held to its
 * own factors. Gives the strict reading's outcome too (with "A saving"), which the full run reports and does not assert.
 */
function perDoubling(name: string, measured: ReturnType<typeof gateRow>, report: string): boolean {
  const cut = measured.map((at) => at.cut);
  const uncut = measured.map((at) => at.uncut);
  const index = measured.map((at) => at.index);
  const saving = cut.map((units, at) => uncut[at]! - units);
  const saves = saving.every((units) => units >= 0) && saving.at(-1)! >= saving.at(-2)!;
  const strict = saves || factors(cut).every((factor, at) => factor <= factors(uncut)[at]!);
  if (name === PRODUCT.name) {
    factors(index).forEach((factor, at) =>
      assert.ok(factor <= PRODUCT.factors[at]!, `${report}: the product grows faster`),
    );
    return strict;
  }
  const linear =
    factors(index).every((factor) => factor <= 2.01) && measured.every((at) => at.contract <= 0);
  assert.ok(strict || linear, `${report}: a doubling grows faster`);
  return strict;
}

/*
 * long-comment -- the growth gate's dimensions, its recorded rows and how the suite samples it, which the measurements cannot show
 * #2764, the growth gate of a structural repair (docs/TESTING.md, "Scaling diagnostics"), over the index's dimensions
 * and their pairs. Without the cut no nesting index is built, and the analysis's units equal main's (every generated row
 * in the forward mode, job 11142300589160 against main's 11142300585fb7; the shapes, 1114212824dfcc against
 * 11142025297920).
 *
 * The suite samples it ("Sampled sweeps"): in the forward mode, every row at 64 settles at the gate's allowance and is
 * at most 10 % above the analysis without the cut, or at most the figure `OVER` records at 64, which any added index work
 * passes; the growth clauses run at 32 to 128 on `members` (reading (ii) below), `PRODUCT` (its first two factors) and
 * `READERS`; a scalar copied costs main's units exactly. `TEASESCRIPT_SWEEP=full` runs the whole gate, the queue
 * evidence: every row in every mode at 32 to 256 settles, passes the per-doubling clause in reading (ii) (`perDoubling`;
 * the strict reading's outcome is printed, not asserted) and is at most 10 % above at 256 or at most `OVER`'s.
 * Reading (ii)'s bound is 2.01: twice for linear work, and the rise a sort's n ⌈log₂ n⌉ charge adds; the most a row
 * that needs it reaches is 2.007 (both × members, job 1116225145a0b5). A linear addition to a main
 * whose own factor is below 2 by its fixed cost fails the strict reading by arithmetic alone, which is what the gate's
 * bullet ("A site whose count is exactly linear with a fixed intercept is within the gate when, at each doubling after
 * the smallest, its doubling ratio exceeds total charged work's by no more than that intercept accounts for") is for.
 * `dict keys` and `one pair grows` pass (ii) by the contract's saving where their components are cut.
 */
test("the nesting index stays within its recorded work and growth figures across its dimensions", async (t) => {
  const modes = SWEEP ? MODES : [MODES[0]!];
  for (const { name, source } of [...GENERATED, ...SHAPES])
    await t.test(name, (row) => {
      for (const mode of modes) {
        const growth = SWEEP || name === "members" || name === PRODUCT.name;
        const sizes = SWEEP ? [32, 64, 128, 256] : growth ? [32, 64, 128] : [64];
        const measured = gateRow(source, sizes, mode);
        const report = `${name} ${JSON.stringify(mode)}: ${measured.map((at) => `${at.n}: ${at.cut} (${at.uncut} without the cut, index ${at.index})`).join("; ")}`;
        for (const at of measured) assert.equal(at.exhausted, null, `${report}: stops at ${at.n}`);
        const at64 = measured.find((at) => at.n === 64)!;
        if (mode === MODES[0]) {
          const over = OVER.get(name)?.[0] ?? 10;
          assert.ok(at64.cut <= (1 + over / 100) * at64.uncut, `${report}: over ${over} % at 64`);
        }
        if (growth) {
          const strict = perDoubling(name, measured, report);
          if (SWEEP)
            row.diagnostic(
              `${JSON.stringify(mode)}: strict reading ${strict ? "passes" : "fails"}`,
            );
        }
        if (SWEEP) {
          const at256 = measured.at(-1)!;
          const over = OVER.get(name)?.[1] ?? 10;
          assert.ok(
            at256.cut <= (1 + over / 100) * at256.uncut,
            `${report}: over ${over} % at 256`,
          );
        }
      }
    });
  await t.test("a scalar copied, which never asks the index", () => {
    for (const mode of modes)
      for (const n of SWEEP ? [32, 64, 128, 256] : [32, 128, 256]) {
        const source = [
          "let o = 1",
          "let p = o",
          ...range(n).map(() => "p = o"),
          "say p",
          "exit\n",
        ];
        const request = coreRequest([{ path: "main.tease", source: source.join("\n") }], []);
        assert.ok(request !== null);
        const run = () => inMode(mode, () => analyseCore(request).budget.total);
        assert.equal(run(), withoutNestingCut(run), `${JSON.stringify(mode)} at ${n}`);
      }
  });
  await t.test("readers of one growing list", () => {
    for (const mode of modes) {
      const index = (SWEEP ? [32, 64, 128, 256] : [32, 64, 128]).map((n) => {
        const request = coreRequest([{ path: "main.tease", source: READERS(n) }], []);
        assert.ok(request !== null);
        const budget = inMode(mode, () =>
          withTestAllowance(3_000_000, () => analyseCore(request).budget),
        );
        assert.equal(budget.exhausted, null, `${JSON.stringify(mode)} at ${n}`);
        return indexSteps(budget);
      });
      for (const factor of factors(index))
        assert.ok(factor <= 2.1, `${JSON.stringify(mode)}: the indexes' work ${index.join(", ")}`);
    }
  });
});

/**
 * #2794: V8's precise coverage counts what the index's four compiled files run (every function and block execution),
 * apart from the ledger, in a process of its own: coverage started after the code has run counts its functions, not its
 * blocks. As `n` doubles from 64 to 512, that count grows at most 3 % faster than the units the index's build charges.
 */
test("the nesting index charges the work it runs, counted apart from its ledger, where properties are stored apart", () => {
  const url = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);
  const files = [
    "nesting.js",
    "nesting/components.js",
    "nesting/levels.js",
    "nesting/routes.js",
  ].map(
    (file) => new URL(`../../../src/type-inference/core/indexes/${file}`, import.meta.url).href,
  );
  const sources = [64, 128, 256, 512].map((n) => PROPERTIES_STORED_APART(n));
  const script = `
    import { Session } from "node:inspector/promises";
    import { coreRequest } from ${url("../../helpers/type-core-analysis.js")};
    import { CoreProgram } from ${url("../../../src/type-inference/core/program.js")};
    import { DefinitionIndex } from ${url("../../../src/type-inference/core/definitions.js")};
    import { operandsOf } from ${url("../../../src/type-inference/core/carriers.js")};
    import { NestingIndex } from ${url("../../../src/type-inference/core/indexes/nesting.js")};
    const files = ${JSON.stringify(files)};
    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
    for (const source of ${JSON.stringify(sources)}) {
      const program = new CoreProgram(coreRequest([{ path: "main.tease", source }], []));
      program.index();
      const index = new NestingIndex(program, new DefinitionIndex(program), () => true, (v) => operandsOf(program, v));
      const o = program.places.find((p) => p.kind.kind === "binding" && p.kind.name === "o").id;
      await session.post("Profiler.takePreciseCoverage");
      const before = program.work.total;
      if (index.cutDepth(o, "b0") !== null) throw new Error("b0 is cut");
      const charged = program.work.total - before;
      const { result } = await session.post("Profiler.takePreciseCoverage");
      let ran = 0;
      for (const script of result)
        if (files.includes(script.url)) for (const fn of script.functions) for (const block of fn.ranges) ran += block.count;
      console.log(JSON.stringify({ charged, ran }));
    }
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    encoding: "utf8",
    timeout: CHILD_BOUND_MS,
  });
  assert.equal(child.status, 0, child.stderr.slice(-2_000));
  const runs = child.stdout
    .trim()
    .split("\n")
    .map(
      (line) =>
        // EVIDENCE: invariant: the child script above prints one `{ charged, ran }` object a line.
        JSON.parse(line) as { readonly charged: number; readonly ran: number },
    );
  assert.equal(runs.length, 4);
  for (const [at, run] of runs.slice(1).entries())
    assert.ok(
      run.ran / runs[at]!.ran <= 1.03 * (run.charged / runs[at]!.charged),
      JSON.stringify(runs),
    );
});

/**
 * #2794: the index sorts each place's held positions deepest first. Here `o`'s properties enter at
 * `n` levels of one chain in an unsorted order (`d(37 i mod n)`), so a sort compares more than once a position. Each
 * of the index's sorts is paid for by the charge made just before it, at least one unit for each comparison, counted
 * apart from the ledger.
 */
test("the nesting index charges its sort's comparisons before it sorts, where positions enter at unsorted levels", () => {
  const n = 64;
  const source = [
    "let d0 = 1",
    ...range(n - 1).map((i) => `let d${i + 1} = [d${i}]`),
    "let o = {}",
    ...range(n).map((i) => `o.a${i} = d${(37 * i) % n}\no.b${i} = []`),
    ...range(n).map((i) => `let x${i} = o.a${i}\nlet y${i} = [x${i}]\no.b${i} = [[y${i}]]`),
    "say o.b0[0][0][0]",
    "exit\n",
  ].join("\n");
  const request = coreRequest([{ path: "main.tease", source }], []);
  assert.ok(request !== null);
  const program = new CoreProgram(request);
  program.index();
  const index = new NestingIndex(
    program,
    new DefinitionIndex(program),
    // (#1072 R26: captures nothing)
    Retained.closure("NestingIndex.live", () => true),
    // (#1072 R26: captures the indexed program)
    Retained.closure("NestingIndex.operands", (value: PlaceId) => operandsOf(program, value)),
  );
  const o = program.places.find((at) => at.kind.kind === "binding" && at.kind.name === "o")!.id;
  const work = program.work;
  const charge = work.charge.bind(work);
  const sort = Array.prototype.sort;
  let last = 0;
  const sorts: { paid: number; comparisons: number }[] = [];
  work.charge = (counter, units = 1) => {
    last = units;
    charge(counter, units);
  };
  Array.prototype.sort = function (this: unknown[], compare?: (a: unknown, b: unknown) => number) {
    if (compare === undefined || !compare.toString().includes("b.level - a.level"))
      return sort.call(this, compare);
    const counted = { paid: last, comparisons: 0 };
    sorts.push(counted);
    return sort.call(this, (a, b) => {
      counted.comparisons += 1;
      return compare(a, b);
    });
  };
  try {
    index.cutDepth(o, "b0");
  } finally {
    Array.prototype.sort = sort;
  }
  assert.ok(Math.max(...sorts.map(({ comparisons }) => comparisons)) > 1, JSON.stringify(sorts));
  for (const { paid, comparisons } of sorts) assert.ok(comparisons <= paid, JSON.stringify(sorts));
});
