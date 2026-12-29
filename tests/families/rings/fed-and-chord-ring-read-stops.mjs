// i1339-many-fed/conflict-read-4, i1339-chord/quiet-read-4 and related fixed cases; #1394.
export const cases = (() => {
  const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const reads = (k) => rows(k, (i) => `say "\${a${i}.p0}"`);
  const manyFed = (k, other, read) =>
    [
      "let good = {p0: 1}",
      `let other = {p0: ${other}}`,
      "let a0 = good",
      ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
      `a0 = a${k - 1}`,
      ...rows(k - 1, (i) => `a${i + 1} = other`),
      ...(read ? reads(k) : []),
      "exit",
    ].join("\n");
  const chord = (k, other, read) => {
    const fields = (v) => rows(k, (i) => `p${i}: ${v}`).join(", ");
    return [
      `let source = {${fields("1")}}`,
      `let other = {${fields(other)}}`,
      "let a0 = source",
      ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
      `a0 = a${k - 1}`,
      ...rows(k, (i) => `a${i} = a${(i + 2) % k}`),
      `a${k - 1} = other`,
      ...(read ? reads(k) : []),
      "exit",
    ].join("\n");
  };
  const fieldsOf = (n) => rows(n, (i) => `f${i}:typed`).join(",");
  const recon = (...x) => x.flat(Infinity).join("\n") + "\nexit\n";
  const ringMemberStores = (n) =>
    recon(
      "let typed:integer=1",
      `let root={${fieldsOf(n)},extra:1}`,
      rows(n, (i) => `let a${i}=${i ? `a${i - 1}` : "root"}\na${i}.f${i}=2`),
      `a0=a${n - 1}`,
    );
  const axisRing = (k, width, second, order, read) => {
    const fields = (v) => rows(width, (i) => `p${i}: ${v}`).join(", ");
    const seconds = {
      none: () => [],
      empty: (i) => [`a${i} = {}`],
      same: (i) => [`a${i} = good`],
      conflicting: (i) => [`a${i} = bad`],
    };
    const tail = rows(k - 1, (i) => seconds[second](i + 1)).flat();
    const before = read === "before" ? reads(k) : [];
    const after = read === "after" ? reads(k) : [];
    return [
      `let good = {${fields("1")}}`,
      `let bad = {${fields('"x"')}}`,
      "let a0 = good",
      ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
      `a0 = a${k - 1}`,
      ...before,
      ...(order === "late" ? [...tail, "a0 = bad"] : ["a0 = bad", ...tail]),
      ...after,
      "exit",
    ].join("\n");
  };
  const singleStops = (k) => {
    const ring = (feed) => [
      `let a0 = ${feed}`,
      ...rows(k - 1, (i) => `let a${i + 1} = a${i}`),
      `a0 = a${k - 1}`,
    ];
    const tail = [`a${k - 1} = bad`, ...reads(k)];
    const head = ["let good = {p0: 1}", 'let bad = {p0: "x"}'];
    return {
      // b's two stores reach the same stop through the links
      "two-copies-one-stop": [
        ...head,
        ...ring("good"),
        "let b = a1",
        "b = a2",
        "a0 = b",
        ...tail,
        "exit",
      ].join("\n"),
      // a parameter no call reaches: its copy adds no entry
      uncalled: [
        ...head,
        "function f(x) {",
        ...ring("x").map((l) => `  ${l}`),
        `  a0 = good`,
        ...tail.map((l) => `  ${l}`),
        "}",
        "exit",
      ].join("\n"),
    };
  };
  const stops = singleStops(3);
  return [
    ["i1339-many-fed/conflict-read-4", manyFed(4, '"x"', true)],
    ["i1339-chord/quiet-read-4", chord(4, "2", true)],
    ["ring-member-stores-4", ringMemberStores(4)],
    ["a2-axis-same-4", axisRing(4, 4, "same", "late", "unread")],
    ["single-stops/two-copies-one-stop-3", stops["two-copies-one-stop"]],
    ["single-stops/uncalled-3", stops.uncalled],
  ];
})();
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node ring-stop.mjs (no command recorded: its run without arguments)",
      "R/astra-m4-g5-5a-review-r2-evidence/builder-tools/ring-stop.mjs",
    ],
  ],
  sources: 6,
  sha256: "05a21df046b99aadc022cf0342793120e1140101d3b9b32b3ec5f3640f807a5a",
};
