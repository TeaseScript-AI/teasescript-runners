// #1188: the admission matrix as frozen for its differential and premise runs (`out/matrix.json`, 148 entries).
export const cases = (() => {
  const { shapes } = (() => {
    const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    const fields = (n, value = "t", prefix = "f") =>
      rows(n, (i) => `${prefix}${i}:${value}`).join(",");
    const source = (...s) => s.flat(Infinity).join("\n") + "\nexit\n";
    const T = "let t:integer=1";
    const shapes = {
      "nested-diamonds": (n) =>
        source(
          T,
          `let root={${fields(n)}}`,
          `let peer={${fields(n, "t", "g")}}`,
          rows(n, (i) => [
            `let x${i}={left:{cell:root},right:{cell:root}}`,
            `let y${i}=x${i}`,
            `y${i}.left.cell={h${i}:t}`,
            `let z${i}=[y${i}.left.cell,peer]`,
            `let w${i}=[y${i}.right.cell,peer]`,
          ]),
        ),
      "rejected-projections": (n) =>
        source(
          T,
          `let root={${fields(n)}}`,
          `let peer={${fields(n, "1")}}`,
          rows(n, (i) => [
            `let x${i}=root`,
            `x${i}.f0="bad"`,
            `let box${i}={cell:x${i}}`,
            `let copy${i}=box${i}.cell`,
            `let again${i}=copy${i}`,
            `let pair${i}=[again${i},peer]`,
          ]),
        ),
      "guarded-mixed-fan": (n) =>
        source(
          T,
          `let root={${fields(n)}}`,
          `let peer={${fields(n, "1")}}`,
          rows(n, (i) => [
            `let x${i}=root`,
            `if hostValue { x${i}={extra${i}:t} }`,
            `let y${i}={slot:x${i},direct:{own${i}:t}}`,
            `let z${i}=y${i}.slot`,
          ]),
          `let bag=[peer,${rows(n, (i) => `z${i}`).join(",")}]`,
        ),
      "fed-cycle-fan": (n) =>
        source(
          T,
          `let root={${fields(n)}}`,
          `let peer={${fields(n, "t", "g")}}`,
          rows(n, (i) => [
            `let a${i}=root`,
            `let b${i}=a${i}`,
            `a${i}=b${i}`,
            `b${i}.extra${i}=t`,
            `let c${i}={nest:b${i}}`,
            `let pair${i}=[c${i}.nest,peer]`,
          ]),
        ),
      "opaque-bag": (n) =>
        source(
          "function make(x) { return hostValue }",
          rows(n, (i) => `let u${i}=make(${i})`),
          `let bag=[${rows(n, (i) => `u${i}`).join(",")}]`,
        ),
      "opaque-projected-bag": (n) =>
        source(
          T,
          "function make(x) { return hostValue }",
          rows(n, (i) => `let u${i}={cell:make(${i})}`),
          `let bag=[${rows(n, (i) => `u${i}.cell`).join(",")},{x:t}]`,
        ),
      "sparse-pairs": (n) =>
        source(
          T,
          rows(n, (i) => `let r${i}={${fields(n, "t", `p${i}k`)}}`),
          rows(n, (i) => rows(n, (j) => (i < j ? `let pair${i}x${j}=[r${i},r${j}]` : []))),
        ),
      "equal-pairs": (n) =>
        source(
          T,
          rows(n, (i) => `let r${i}={${fields(n)}}`),
          rows(n, (i) => rows(n, (j) => (i < j ? `let pair${i}x${j}=[r${i},r${j}]` : []))),
        ),
    };
    shapes["opaque-distinct-functions"] = (n) =>
      source(
        T,
        rows(n, (i) => [`function make${i}(x) { return hostValue }`, `let u${i}=make${i}(0)`]),
        `let bag=[${rows(n, (i) => `u${i}`).join(",")},{x:t}]`,
      );
    shapes["opaque-cyclic-elements"] = (n) =>
      source(
        T,
        rows(n, (i) => [`let u${i}=hostValue`, `u${i}=u${i}`]),
        `let bag=[${rows(n, (i) => `u${i}`).join(",")},{x:t}]`,
      );
    shapes["fed-cycle-plain"] = (n) =>
      source(
        T,
        `let root={${fields(n)}}`,
        `let peer={${fields(n, "t", "g")}}`,
        rows(n, (i) => [
          `let a${i}=root`,
          `let b${i}=a${i}`,
          `a${i}=b${i}`,
          `let c${i}={nest:b${i}}`,
          `let pair${i}=[c${i}.nest,peer]`,
        ]),
      );
    shapes["acyclic-plain"] = (n) =>
      source(
        T,
        `let root={${fields(n)}}`,
        `let peer={${fields(n, "t", "g")}}`,
        rows(n, (i) => [
          `let a${i}=root`,
          `let b${i}=a${i}`,
          `let c${i}={nest:b${i}}`,
          `let pair${i}=[c${i}.nest,peer]`,
        ]),
      );
    return { shapes };
  })();
  const cases = [];
  const add = (name, lines) => cases.push({ name, source: lines.join("\n") + "\nexit\n" });
  for (const [name, fn] of Object.entries(shapes))
    for (const n of [1, 3, 7]) cases.push({ name: `${name}-${n}`, source: fn(n) });
  const changes = [
    [],
    ['copy.f="bad"'],
    ['if hostValue { copy.f="bad" }'],
    ["if hostValue { copy.f=2 }"],
    ['copy={f:"bad"}'],
    ["copy=hostValue"],
    ["copy=copy"],
    ["let twice=copy", "copy=twice"],
  ];
  for (const [type, init] of [
    ["integer", "1"],
    ["number", "1"],
    ["(integer | string)", "1"],
    ["integer?", "null"],
    ["string", '"x"'],
  ])
    for (const [i, change] of changes.entries())
      for (const order of [0, 1]) {
        const pair = order ? "[other,again]" : "[again,other]";
        add(`${type}-${i}-${order}`, [
          `let t:${type}=${init}`,
          "let root={f:t,g:t}",
          "let copy=root",
          ...change,
          "let box={inner:copy}",
          "let again=box.inner",
          'let other={f:1,g:"text"}',
          `let xs=${pair}`,
          'let ys=[xs.first,{f:2,g:"x"}]',
          "let read=ys.first.f",
        ]);
      }
  for (const domain of [
    "list[integer]",
    "list[number]",
    "list[integer | string]",
    "list[integer?]",
  ])
    for (const body of ["[1]", '["bad"]', "hostValue", "[1.5]"])
      for (const projected of [false, true]) {
        add(`written-${domain}-${body}-${projected}`, [
          `let a:${domain}=[1]`,
          `a=${body}`,
          "let b=a",
          "let c=b",
          projected ? 'let xs=[{f:c},{f:["x"]}]' : 'let xs=[c,["x"]]',
        ]);
      }
  return cases.map((c, i) => [c.name ?? c.id ?? String(i), c.source]);
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node probe/differential.mjs base prototype out/matrix.json out/matrix-result.json",
      "R/astra-m4-i1188-design-review-evidence/REPRODUCE.md:30",
    ],
    [
      "node probe/premise.mjs premise out/matrix.json out/premise-result.json",
      "R/astra-m4-i1188-design-review-evidence/REPRODUCE.md:56",
    ],
    [
      "node probe/premise.mjs premise out/matrix.json out/premise-used.json",
      "R/astra-m4-i1188-design-review-evidence/REPRODUCE.md:58",
    ],
  ],
  sources: 148,
  sha256: "8a71a275882de1182e40c300ffa5464c5ac6c5da4803288a27c4983585e7525c",
};
