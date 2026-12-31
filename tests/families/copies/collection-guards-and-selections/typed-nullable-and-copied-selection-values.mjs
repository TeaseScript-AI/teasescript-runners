// typed-first, nullable-first and related fixed cases; #1303.
export const cases = (() => {
  const cases = [];
  for (const selection of ["first", "last", "random"])
    for (const [name, carrier] of [
      ["typed", "let xs: integer[] = hostValue"],
      ["nullable", "let xs: integer?[] = hostValue"],
      ["copy", "let source: integer[] = hostValue\nlet xs = source"],
      ["nested", "let rows: integer[][] = hostValue\nlet xs = rows[0]"],
      ["stored", "let xs: integer[] = [1]\nxs = hostValue"],
      ["untyped", "let xs = hostValue"],
    ])
      cases.push([
        `${name}-${selection}`,
        `${carrier}\nsay "BEFORE"\nlet out = xs.${selection}\nsay "AFTER"\nexit\n`,
      ]);
  cases.push(
    [
      "nested-empty-outer",
      'let rows: integer[][] = hostValue\nsay "BEFORE"\nlet xs = rows[0]\nlet out = xs.first\nsay "AFTER"\nexit\n',
    ],
    [
      "guarded",
      'let xs = hostValue\nif xs is integer[] {\nsay "BEFORE"\nlet out = xs.first\nsay "AFTER"\n}\nexit\n',
    ],
    [
      "interpolation",
      'let xs: string[] = hostValue\nsay "BEFORE"\nsay "${xs}"\nsay "AFTER"\nexit\n',
    ],
  );
  return cases;
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node <evidence>/runtime.mjs", "R/astra-m4-i1303-review-evidence/manifest.json:12"]],
  sources: 21,
  sha256: "0d1c1aa9fd85213fc25d5285b59a2c21ff0d3b3cc8f3608ee28245aa5e089cbc",
};
