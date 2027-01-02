// complete position/value matrix, including declarations and consumers; #1165 (`matrix.mjs`).
const corpus = (() => {
  // Every consumer position against every value shape, each program one case. The composed selections are literals
  // whose child is a selection of an inferred list, a place admission decides lazily.
  const prefix = "let count: integer = 2\nlet base: list[integer] = [1]\nlet src = [1, 2]\n";
  const values = {
    scalar: ["integer", "9"],
    list: ["list[integer]", "[1]"],
    object: ["object", "{n: 1}"],
  };
  const shapes = {
    "mixed-list": '[count, "bad"]',
    "mixed-set": 'set[count, "bad"]',
    "mixed-dict": 'dict{a: count, b: "bad"}',
    "mixed-nested": '{items: [[count, "bad"]]}',
    "plain-list": "[1, 2]",
    // (a literal with one named element, no mixed kinds: its composed questions are the children's reads)
    "named-list": "[count]",
    "named-set": "set[count]",
    "named-dict": "dict{a: count}",
    "named-object": "{n: count}",
    "named-union": ["let pick: integer | boolean = 3\n", "[pick]"],
    "named-nullable": ["let maybe: integer? = 3\n", "{n: maybe}"],
    "named-retained": ["let kept = 8.0\nlet observed: number = kept\n", "[kept]"],
    "named-copy": ["let copied = base\n", "{n: copied}"],
    "lazy-list": ["let basket = [2, 4]\n", "[basket.first]"],
    "lazy-nested": ["let basket = [2, 4]\n", "{outer: {inner: basket.first}}"],
    "lazy-copy": ["let basket = [2, 4]\nlet mirror = basket\n", "set[mirror.first]"],
    "ingress-scalar": "hostValue",
    "ingress-list": "[hostValue]",
    "ingress-object": "{n: hostValue}",
    "copy-written": "base",
    "copy-inferred": "src",
  };
  for (const [call, open] of [
    ["parse", "fromJson(hostValue"],
    ["load", 'load("key"'],
  ])
    for (const [kind, [type, literal]] of Object.entries(values)) {
      const name = `${call}-${kind}`;
      shapes[name] = `${open}, default: ${literal})`;
      shapes[`${name}-written`] = [
        `let fallback: ${type} = ${literal}\n`,
        `${open}, default: fallback)`,
      ];
      shapes[`${name}-inferred`] = [`let fallback = ${literal}\n`, `${open}, default: fallback)`];
      shapes[`${name}-call`] = [
        `function fallback { return ${literal} }\n`,
        `${open}, default: fallback())`,
      ];
    }
  const positions = {
    "store-inferred": (x) => `let v = ${x}\nsay v`,
    "store-written": (x) => `let v: list[integer | string] = [1]\nv = ${x}\nsay v`,
    direct: (x) => `say ${x}`,
    "argument-single": (x) => `function f(p) { say p }\nf(${x})`,
    "argument-multi": (x) => `function f(p) { say p }\nf(${x})\nf(${x})`,
    return: (x) => `function make { return ${x} }\nsay make()`,
    condition: (x) => `if ${x} != null { say "set" }`,
    "selection-first": (x) => `say ${x}.first`,
    "selection-get": (x) => `say ${x}.get(0, default: 3)`,
  };
  const matrix = [];
  for (const [p, place] of Object.entries(positions))
    for (const [s, shape] of Object.entries(shapes)) {
      const [declarations, value] = typeof shape === "string" ? ["", shape] : shape;
      matrix.push([`m-${p}-${s}`, `${prefix}${declarations}${place(value)}\nsay "DONE"\nexit`]);
    }

  return { cases: matrix.map(([name, source]) => [name, source]) };
})();
export const cases = corpus.cases;

export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'node "$p/sweep.mjs" "$name" "$mode"',
      "D/1165/c4866420d9bf0dc376ae373aebee812815e5912c/generators/jobs/matrix.sh:6",
    ],
    [
      'node "$p/sweep.mjs" "$name" 0',
      "D/1165/c4866420d9bf0dc376ae373aebee812815e5912c/generators/jobs/job-mainsweep.sh:7",
    ],
    [
      'node "$p/sweep.mjs" list-object $m',
      "D/1165/c4866420d9bf0dc376ae373aebee812815e5912c/generators/jobs/job-mainlo.sh:6",
    ],
  ],
  sources: 405,
  sha256: "5a5fed9da3498e06c20e55a268f138518d7a51ddbe7de2397afdc2abff07ef59",
};
