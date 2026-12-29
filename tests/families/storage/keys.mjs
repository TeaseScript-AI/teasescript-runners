// The loads of one literal storage key: a declaring load (or none) at each position against another load's default
// of each kind (ADR 0021 rules 6.2 and 6.3; reach 4b-1, #2709, its families run).
const DECLARATIONS = {
  none: 'let a = load("k", default: 1)',
  let: 'let a: integer = load("k", default: 0)',
  global: 'global a: integer = load("k", default: 0)',
  assignment: 'let a: integer = 0\na = load("k", default: 0)',
  computed: 'let key = "k"\nlet a: integer = load(key, default: 0)',
};
const TOP_LEVEL = new Set(["global"]);
const POSITIONS = ["before", "after", "other-file", "function", "handler"];
const DEFAULTS = {
  integer: "2",
  number: "2.5",
  string: '"t"',
  list: "[2]",
  object: "{ n: 2 }",
  null: "null",
  host: "hostValue",
  "typed-variable": "d",
};

const indented = (code) => code.replace(/^/gm, "  ");

export const cases = (() => {
  const cases = [];
  for (const [declaration, declaring] of Object.entries(DECLARATIONS))
    for (const position of POSITIONS) {
      if (TOP_LEVEL.has(declaration) && (position === "function" || position === "handler"))
        continue;
      for (const [kind, value] of Object.entries(DEFAULTS)) {
        const tested = `${kind === "typed-variable" ? "let d: number = 1\n" : ""}let b = load("k", default: ${value})\nsay b`;
        const name = `${declaration}-${position}-${kind}`;
        const source =
          position === "before"
            ? `${declaring}\n${tested}\nexit\n`
            : position === "after"
              ? `${tested}\n${declaring}\nexit\n`
              : position === "function"
                ? `${tested}\nexit\nfunction f {\n${indented(declaring)}\n}\n`
                : position === "handler"
                  ? `${tested}\ntimer async 10 s {\n${indented(declaring)}\n}\nexit\n`
                  : [
                      { path: "main.tease", source: `${tested}\nexit\n` },
                      { path: "other.tease", source: `${declaring}\nexit\n` },
                    ];
        cases.push([name, source]);
      }
    }
  // (every declaration at every position its statement may take, against every default kind)
  const expected =
    (Object.keys(DECLARATIONS).length * POSITIONS.length - TOP_LEVEL.size * 2) *
    Object.keys(DEFAULTS).length;
  if (cases.length !== expected) throw new Error(`keys.mjs: ${cases.length} of ${expected} cases`);
  return cases;
})();
export const checks = ["publication", "stops"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'node tests/families/run.mjs "$SX_CHECKOUT_head/tests/families/storage" "$SX_CHECKOUT_base" "$SX_CHECKOUT_head" --work "$SX_OUT/storage.work.jsonl" --out "$SX_OUT/storage.out.jsonl"',
      "<evidence>/reach-4b/4b-1/runs/storage-area.sh:3",
    ],
  ],
  sources: 184,
  sha256: "4934034f24abd079e73c1a4de4ee85bc4aa662be1db465479d0b2bda1ef65175",
};
