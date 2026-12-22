// The work of a literal storage key's index and agreement as its loads grow (ADR 0021 rules 6.2 and 6.3): n loads of
// one key of one type, and of two types; n keys of one load; n distinct object types that no comparison proves or
// disproves to accept one another; n types after one that each conflicts with; and of the save check (#3006): n saves
// of one key, n keys of one load and one save, n deletions under a key of n fields, and a save of an object of n fields.
export const sizes = [16, 64, 256, 1024];
const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
export const shapes = {
  "identical-loads": (n) => `${lines(n, (i) => `let v${i} = load("k", default: 0)`)}\nexit\n`,
  "two-types": (n) =>
    `${lines(n, (i) => `let v${i} = load("k", default: ${i % 2 === 0 ? "0" : "1.5"})`)}\nexit\n`,
  "keys-of-one-load": (n) => `${lines(n, (i) => `let v${i} = load("k${i}", default: 0)`)}\nexit\n`,
  "comparable-readers": (n) =>
    `${lines(n, (i) => `let v${i} = load("k", default: { f${i}: 0 })`)}\nexit\n`,
  "conflicting-readers": (n) =>
    `let v = load("k", default: { f: 0 })\n${lines(n, (i) => `let v${i} = load("k", default: { f: "t", g${i}: 0 })`)}\nexit\n`,
  "saves-of-one-key": (n) =>
    `let v = load("k", default: 0)\n${lines(n, (i) => `save ${i} as "k"`)}\nexit\n`,
  "keys-of-one-save": (n) =>
    `${lines(n, (i) => `let v${i} = load("k${i}", default: 0)\nsave ${i} as "k${i}"`)}\nexit\n`,
  "wide-key-deletions": (n) => {
    const fields = Array.from({ length: n }, (_, i) => `f${i}: ${i}`).join(", ");
    return `let v = load("k", default: { ${fields} })\n${lines(n, () => 'save null as "k"')}\nexit\n`;
  },
  "object-save": (n) => {
    const fields = Array.from({ length: n }, (_, i) => `f${i}: ${i}`).join(", ");
    return `let v = load("k", default: { ${fields} })\nsave { ${fields} } as "k"\nexit\n`;
  },
};

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      'node tests/families/run.mjs "$SX_CHECKOUT_head/tests/families/storage" "$SX_CHECKOUT_base" "$SX_CHECKOUT_head" --work "$SX_OUT/storage.work.jsonl" --out "$SX_OUT/storage.out.jsonl"',
      "<evidence>/i3006/runs/storage-area.sh:3",
    ],
  ],
  sources: 36,
  sha256: "f8d27cc7cd91d6865df8b36100673d0a9a3e940048d9a228f95314d75bdfd965",
};
