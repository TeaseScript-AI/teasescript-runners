// S10 part 2b: the two libraries its recorded run analysed, r1-cases.mjs's fixed cases and own-shapes.mjs's wheel
// families at the scale runs' 64 to 1,024 with the semantic cases, one recorded run (the two modules #1427 cut from it,
// merged).
import { cases as collectionTests } from "../collection-guards-and-selections/collection-type-test-mutation-cases.mjs";

/** A former module's sources: its fixed cases, then its shapes at its sizes. */
const expand = ({ sizes = [4, 8], shapes = {}, cases = [] }) => [
  ...cases,
  ...sizes.flatMap((size) =>
    Object.entries(shapes).map(([name, shape]) => [`${name}@${size}`, shape(size)]),
  ),
];

// store/holding, store/call and related fixed cases.
const s10p2bAstraR2RetainedR1Cases = (() => {
  const cases = (() => {
    const cases = [];
    const add = (name, source, note) => cases.push({ name, source: source + "\nexit\n", note });
    const intro = 'let source: integer? = load("review", default: null)';
    const mutator = "function clearSource { source = null }";
    const positions = {
      store: "let sink: integer = source",
      assignment: "let sink: integer = 0\nsink = source",
      add: "let sink: list[integer] = []\nsink.add(source)",
      argument: "accept(source)",
      return: "return source",
    };
    for (const [position, body] of Object.entries(positions)) {
      for (const mode of ["holding", "call", "after-null", "after-integer", "leaving", "sibling"]) {
        let middle =
          mode === "call"
            ? "clearSource()\n"
            : mode === "after-null"
              ? "source = null\n"
              : mode === "after-integer"
                ? "source = 19\n"
                : "";
        let guarded =
          mode === "leaving"
            ? `if source == null { return 0 }\n${body}`
            : mode === "sibling"
              ? `if source != null {} else { ${body} }`
              : `if source != null { ${middle}${body} }`;
        let source =
          position === "return" || mode === "leaving"
            ? `${intro}\n${mutator}\nfunction accept(x: integer) { say x }\nfunction produce: integer { ${guarded}\nreturn 0 }\nlet actual = produce()`
            : `${intro}\n${mutator}\nfunction accept(x: integer) { say x }\n${guarded}`;
        add(
          `${position}/${mode}`,
          source,
          "Stored transfer: live holding G versus invalidation/nearest definition/branch boundary",
        );
      }
    }
    add(
      "default/own-test",
      "function produce(v = hostValue) { if v is integer { let sink: integer = v } }\nproduce()",
      "Omitted argument uses parameter default, then local G",
    );
    add(
      "default/caller-not-inherited",
      `${intro}\nfunction produce(v: integer = source) { say v }\nif source != null { produce() }`,
      "Caller G cannot reach callee default evaluation",
    );
    add(
      "default/local-tested-expression",
      "function produce(v: boolean = (hostValue is integer and hostValue > 0)) { say v }\nproduce()",
      "Stored default contains operand-local G",
    );
    add(
      "argument/earlier-call",
      `${intro}\n${mutator}\nfunction combine(a, b: integer) { say b }\nif source != null { combine(clearSource(), source) }`,
      "Earlier argument call drops G before second argument",
    );
    add(
      "argument/later-call",
      `${intro}\n${mutator}\nfunction combine(a: integer, b) { say a }\nif source != null { combine(source, clearSource()) }`,
      "Later argument call cannot drop earlier evaluated argument",
    );
    add(
      "path/sibling",
      "let box = {left: hostValue, right: hostValue}\nif box.left is integer { let sink: integer = box.right }",
      "Refined text, not shared root",
    );
    add(
      "path/index-change",
      "let xs: list[integer?] = [1, null]\nlet i = 0\nif xs[i] != null { i = 1\nlet sink: integer = xs[i] }",
      "Index binding store invalidates path",
    );
    add(
      "path/reorder",
      "let xs: list[integer?] = [1, null]\nif xs[0] != null { xs.reverse()\nlet sink: integer = xs[0] }",
      "Collection invalidation retains check",
    );
    add(
      "path/root-replace",
      "let box = {n: 1}\nif hostValue { box = {n: null} }\nif box.n != null { box = {n: null}\nlet sink: integer = box.n }",
      "Replacing prefix drops G",
    );
    add(
      "path/positive-element",
      "let xs = hostValue\nif xs is list[integer] { let sink: integer = xs[2] }",
      "Element scope kinds only; empty obligation remains",
    );
    add(
      "path/root-not-child",
      "let box = hostValue\nif box is object { let sink: integer = box.n }",
      "Root kind does not prove child kind",
    );
    add(
      "nearer/before-filter",
      "let source: number | string | null = 2.5\nif source is integer { let sink: integer = source }",
      "Definition before G is filtered",
    );
    add(
      "nearer/after-preserving-object",
      'let source: object | string | null = "abc"\nif hostValue { source = null }\nif source != null { source = {length: "kept"}\nlet sink: string = source.length }',
      "Nearer definition supplies object property rather than G kind substitution",
    );
    add(
      "loop/local-direct",
      "let source: integer | string | null = null\nrepeat 2 { source = 7\nif source != null { let sink: integer = source } }",
      "Loop-local def still reaching read retains integer",
    );
    add(
      "loop/local-join",
      "let source: integer | string | null = null\nrepeat 2 { source = 7\nif source != null { if hostValue { source = 9 }\nlet sink: integer = source } }",
      "Contract input precision: join loses original exact def",
    );
    add(
      "loop/outside-join",
      "let source: integer | string | null = null\nsource = 7\nif source != null { if hostValue { source = 9 }\nlet sink: integer = source }",
      "Corresponding no-loop precision control",
    );
    add(
      "loop/retest",
      "let source: integer? = 1\nrepeat 2 { if source != null { let sink: integer = source }\nsource = null }",
      "G re-established each iteration before invalidation",
    );
    const common =
      'let a: integer? = load("a", default: null)\nlet b: integer? = load("b", default: null)\nlet c: integer? = load("c", default: null)';
    for (const [name, last] of [
      ["preserve", "c = s"],
      ["break", "c = null"],
      ["mixed", "if hostValue { c = null } else { c = s }"],
      ["fallback", "c = s otherwise null"],
    ]) {
      add(
        `component/${name}`,
        `${common}\nif a != null and b != null and c != null { repeat 3 { let s = a\na = b\nb = c\n${last}\nlet sink: integer = a\n} }`,
        "Three dependent locations with saved old value, stable result",
      );
    }
    add(
      "component/loop-local",
      `${common}\nif a != null and b != null and c != null { repeat 3 { let local = b\nif local != null { repeat 2 { c = local\nlocal = a + 1\na = c\nlet sink: integer = a } } } }`,
      "Loop-local input in a nested dependent component",
    );
    add(
      "order/same-literal",
      `${intro}\n${mutator}\nif source != null { let box = {beforeRead: source, middle: clearSource(), afterRead: source}\nlet good: integer = box.beforeRead\nlet bad: integer = box.afterRead }`,
      "One literal takes its first read before the call and last read after it",
    );
    add(
      "order/same-call",
      `${intro}\n${mutator}\nfunction collect(a: integer, unused, b: integer) { say a\nsay b }\nif source != null { collect(source, clearSource(), source) }`,
      "Two aliases must not share across intervening argument evaluation",
    );
    for (const shape of ["direct", "join", "outside"]) {
      const inside =
        "source = 7\nif source != null { " +
        (shape === "direct" ? "" : "if choice { source = 9 }\n") +
        "let sink: integer = source }";
      add(
        "precision/" + shape,
        'let choice = askChoice "change?"\nlet source: integer | string | null = null\n' +
          (shape === "outside" ? inside : "repeat 2 { " + inside + " }"),
        "Loop-local contract input precision control",
      );
    }
    return cases.map((c, i) => [c.name ?? c.id ?? String(i), c.source]);
  })();
  return { cases };
})();

// S10 part 2b: the wheel families at the scale runs' 64 to 1,024,
// and the semantic cases with the selection controls its semantics run added.
const s10p2bAstraR2WheelFamilies = (() => {
  const range = (k) => Array.from({ length: k }, (_, i) => i);
  const names = [
    "literal-wheel",
    "computed-wheel",
    "copy-wheel",
    "selected-wheel",
    "option-wheel",
    "list-wheel",
    "mixed-list-wheel",
  ];
  function shape(family, k) {
    const ids = range(k),
      vars = ids.map((i) => `v${i}`);
    const setup = ids
      .map(
        (i) =>
          `let v${i}: integer? = load("ring-${i}", default: ${i + 2})\nif change { v${i} = null }`,
      )
      .join("\n");
    const gathers = {
      "literal-wheel": `let bucket = [${vars.join(", ")}]\naggregate = bucket[pick] otherwise 3`,
      "computed-wheel": `let bucket = [${vars.map((v) => `(${v} otherwise null)`).join(", ")}]\naggregate = bucket[pick] otherwise 3`,
      "copy-wheel": `${ids.map((i) => `let box${i} = {amount: v${i}}`).join("\n")}\nlet bucket = [${ids.map((i) => `box${i}`).join(", ")}]\naggregate = bucket[pick].amount otherwise 3`,
      "selected-wheel": `let buttons = [${ids.map((i) => `{text: "pick ${i}", value: v${i}}`).join(", ")}]\naggregate = (askChoice buttons) otherwise 3`,
      "option-wheel": `aggregate = (askChoice ${ids.map((i) => `{text: "pick ${i}", value: v${i}}`).join(", ")}) otherwise 3`,
      "list-wheel": `aggregate = (askChoice [${vars.join(", ")}]) otherwise 3`,
      "mixed-list-wheel": `aggregate = (askChoice [${ids.map((i) => (i === k - 1 ? `v${i}` : `{text: "pick ${i}", value: v${i}}`)).join(", ")}]) otherwise 3`,
    };
    if (!(family in gathers)) throw Error(family);
    return `let pick = 1\nlet change = askChoice "optional?"\n${setup}\nlet aggregate: integer? = 3\nif ${vars.map((v) => `${v} != null`).join(" and ")} and aggregate != null {\nrepeat 3 {\n${gathers[family]}\n${ids.map((i) => `let carried${i} = v${(i + 1) % k}`).join("\n")}\n${ids.map((i) => `v${i} = ${i === k - 1 ? "aggregate otherwise null" : `carried${i}`}`).join("\n")}\nlet observed: integer = aggregate\n}\n}\nexit\n`;
  }
  const semanticCases = [];
  function add(name, body) {
    semanticCases.push({ name, source: body + "\nexit\n" });
  }
  for (const k of [7, 8, 9, 17, 33]) {
    for (const family of names)
      semanticCases.push({ name: `${family}/${k}`, source: shape(family, k) });
    const ids = range(k);
    for (const mode of ["keep", "call", "assign"]) {
      const mutate = mode === "keep" ? "" : mode === "call" ? "clear()" : "source = null";
      add(
        `ordered-literal/${k}/${mode}`,
        `let source: integer? = load("held", default: null)\nfunction clear { source = null }\nif source != null { let before = [${ids.map((i) => `source + ${i}`).join(", ")}]\n${mutate}\nlet after = [${ids.map((i) => `source + ${i + 1}`).join(", ")}]\nlet left: integer = before[0]\nlet right: integer = after[0] }`,
      );
    }
    add(
      `choice-mixed/${k}`,
      `let choice = askChoice [${ids.map((i) => (i % 3 === 0 ? `{text: "label ${i}"}` : i % 3 === 1 ? `{text: "label ${i}", value: load("q${i}", default: ${i})}` : `(${i} otherwise null)`)).join(", ")}]\nlet got: integer = choice`,
    );
    add(
      `choice-projection/${k}`,
      `let choice = askChoice ${ids.map((i) => `{text: "label ${i}", value: {code: ${i % 2 ? `load("code${i}", default: null)` : `${i}`}, detail: ${i % 3 ? '"ok"' : "null"}}}`).join(", ")}\nlet got: integer = choice.code\nlet detail: string = choice.detail`,
    );
    add(
      `copy-projection/${k}`,
      `${ids.map((i) => `let a${i} = {detail: {code: load("copy${i}", default: ${i})}}`).join("\n")}\nlet rows = [${ids.map((i) => `a${i}`).join(", ")}]\nlet got: integer = rows[1].detail.code`,
    );
  }
  for (const kind of ["literal", "choice"]) {
    const before = range(9).map((i) => `source + ${i}`),
      after = range(9).map((i) => `source + ${i + 9}`);
    const entries = [...before, "clear()", ...after];
    const value =
      kind === "literal"
        ? `[${entries.join(", ")}]`
        : `askChoice ${entries.map((v, i) => `{text: "item ${i}", value: ${v}}`).join(", ")}`;
    add(
      `order-within-wide/${kind}`,
      `let source: integer? = load("ordered", default: null)\nfunction clear: integer { source = null\nreturn 0 }\nif source != null { let collected = ${value}\nsay collected }`,
    );
  }

  const shapes = Object.fromEntries(names.map((family) => [family, (k) => shape(family, k)]));
  const sizes = [64, 128, 256, 512, 1024];
  const generated = semanticCases.map(({ name, source }) => [name, source]);

  // The selection controls its semantics run added: the collection-test cases of each selection.
  const tested = new Map(collectionTests);
  const captured = ["xs[0]", "xs.first", "xs.last", "xs.random()"].map((selection, i) => [
    `semantics-${i}/${i === 0 ? 15 : 14}`,
    tested.get(`collection test: ${selection}`),
  ]);
  const cases = [...generated, ...captured];
  return { sizes, shapes, cases };
})();

export const cases = [s10p2bAstraR2RetainedR1Cases, s10p2bAstraR2WheelFamilies].flatMap(expand);
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

// The commands of its queue scripts, one per line in order: scale runs over versions, wheel families, widths, both
// analysis orders and routes; semantic shards; each family's components and stops.
const WHEELS = ["literal", "computed", "copy", "selected", "option", "list", "mixed-list"].map(
  (w) => `${w}-wheel`,
);
const evidence = (script, args) => `node <evidence>/evidence/${script}.mjs <evidence> ${args}`;
const scale = (versions, widths, orders) =>
  versions.flatMap(([version, wheels, routes]) =>
    wheels.flatMap((wheel) =>
      widths.flatMap((k) =>
        orders.flatMap((order) =>
          routes.map((route) => evidence("scale", `${version} ${wheel} ${k} ${order} ${route}`)),
        ),
      ),
    ),
  );
const numbered = (script, first, commands) =>
  commands.map((command, i) => [command, `R/astra-m4-s10p2b-review-r2/${script}:${first + i}`]);
const BOTH = ["analyse", "ask"];
/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ...numbered(
      "queue-checks.sh",
      3,
      scale(
        [
          ["base", WHEELS, ["analyse"]],
          ["head", WHEELS, BOTH],
          ["r1", ["literal-wheel", "option-wheel"], ["analyse"]],
        ],
        [64, 128, 256, 512, 1024],
        [0, 1],
      ),
    ),
    ...numbered("queue-checks.sh", 237, [
      ...[0, 1, 2, 3].map((shard) => evidence("semantics", shard)),
      ...WHEELS.flatMap((wheel) => [evidence("components", wheel), evidence("stops", wheel)]),
    ]),
    [
      "node evidence/scale.mjs ROOT VERSION FAMILY K REVERSE ROUTE",
      "R/astra-m4-s10p2b-review-r2/REPRODUCE.md:7",
    ],
    ["node evidence/semantics.mjs ROOT SHARD", "R/astra-m4-s10p2b-review-r2/REPRODUCE.md:9"],
    ["node evidence/components.mjs ROOT FAMILY", "R/astra-m4-s10p2b-review-r2/REPRODUCE.md:11"],
    ["node evidence/stops.mjs ROOT FAMILY", "R/astra-m4-s10p2b-review-r2/REPRODUCE.md:12"],
    ...numbered(
      "queue-quick.sh",
      3,
      scale(
        [
          ["base", WHEELS, BOTH],
          ["r1", WHEELS, BOTH],
          ["head", WHEELS, BOTH],
        ],
        [9],
        [0],
      ),
    ),
  ],
  sources: 163,
  sha256: "4833941ef98793e016f4855016bd794b1ededdbf3d21e94a636c5d3f77316965",
};
