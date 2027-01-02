// typed-first, nullable-first and related fixed cases; #1303.
export const cases = (() => {
  const cases = [];
  for (const selection of ["first", "last", "random()"])
    for (const [name, carrier] of [
      ["typed", "let xs: list[integer] = hostValue"],
      ["nullable", "let xs: list[integer?] = hostValue"],
      ["copy", "let source: list[integer] = hostValue\nlet xs = source"],
      ["nested", "let rows: list[list[integer]] = hostValue\nlet xs = rows[0]"],
      ["stored", "let xs: list[integer] = [1]\nxs = hostValue"],
      ["untyped", "let xs = hostValue"],
    ])
      cases.push([
        `${name}-${selection}`,
        `${carrier}\nsay "BEFORE"\nlet out = xs.${selection}\nsay "AFTER"\nexit\n`,
      ]);
  cases.push(
    [
      "nested-empty-outer",
      'let rows: list[list[integer]] = hostValue\nsay "BEFORE"\nlet xs = rows[0]\nlet out = xs.first\nsay "AFTER"\nexit\n',
    ],
    [
      "guarded",
      'let xs = hostValue\nif xs is list[integer] {\nsay "BEFORE"\nlet out = xs.first\nsay "AFTER"\n}\nexit\n',
    ],
    [
      "interpolation",
      'let xs: list[string] = hostValue\nsay "BEFORE"\nsay "${xs}"\nsay "AFTER"\nexit\n',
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
  sha256: "56f0255e652921d8f560c0d1c3d4807b5677f645b06e1f5430d86c73e1d124ef",
};
