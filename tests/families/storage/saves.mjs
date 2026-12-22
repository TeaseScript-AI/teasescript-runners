// A save of a literal or computed storage key against its key's loads: the loads (none, one, declared, two that
// agree, a record, a list, external data) and the save at each position against each saved value (ADR 0021 rules 6.4
// and 6.5; reach 4b-3, #3006, its families run).
const LOADS = {
  none: "",
  integer: 'let a = load("k", default: 0)',
  declared: 'let a: integer = load("k", default: 0)',
  agreeing: 'let a = load("k", default: 1.5)\nlet b = load("k", default: 0)',
  object: 'let a = load("k", default: { n: 0 })',
  "declared-object": 'let a: object = load("k", default: { n: 0 })',
  list: 'let a = load("k", default: [0])',
  host: 'let a = load("k", default: hostValue)',
};
const POSITIONS = ["after", "before", "function", "handler", "other-file"];
const SAVED = {
  integer: '2 as "k"',
  number: '2.5 as "k"',
  string: '"t" as "k"',
  null: 'null as "k"',
  object: '{ n: "t" } as "k"',
  list: '[2] as "k"',
  host: 'hostValue as "k"',
  "computed-key": "hostValue as key",
};

const indented = (code) => code.replace(/^/gm, "  ");

export const cases = (() => {
  const cases = [];
  for (const [loads, loading] of Object.entries(LOADS))
    for (const position of POSITIONS)
      for (const [kind, saved] of Object.entries(SAVED)) {
        const save = `${kind === "computed-key" ? 'let key = "k"\n' : ""}save ${saved}\nsay "saved"`;
        const name = `${loads}-${position}-${kind}`;
        const source =
          position === "after"
            ? `${loading}\n${save}\nexit\n`
            : position === "before"
              ? `${save}\n${loading}\nexit\n`
              : position === "function"
                ? `${loading}\nexit\nfunction f {\n${indented(save)}\n}\n`
                : position === "handler"
                  ? `${loading}\ntimer async 10 s {\n${indented(save)}\n}\nexit\n`
                  : [
                      { path: "main.tease", source: `${save}\nexit\n` },
                      { path: "other.tease", source: `${loading}\nexit\n` },
                    ];
        cases.push([name, source]);
      }
  const expected = Object.keys(LOADS).length * POSITIONS.length * Object.keys(SAVED).length;
  if (cases.length !== expected) throw new Error(`saves.mjs: ${cases.length} of ${expected} cases`);
  return cases;
})();
export const checks = ["publication", "stops"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'node tests/families/run.mjs "$SX_CHECKOUT_head/tests/families/storage" "$SX_CHECKOUT_base" "$SX_CHECKOUT_head" --work "$SX_OUT/storage.work.jsonl" --out "$SX_OUT/storage.out.jsonl"',
      "<evidence>/i3006/runs/storage-area.sh:3",
    ],
  ],
  sources: 320,
  sha256: "8a0aa569a00bcb641fe0c4e84bc8ffbec8bb0d96d8148902fcd5b51eb503383e",
};
