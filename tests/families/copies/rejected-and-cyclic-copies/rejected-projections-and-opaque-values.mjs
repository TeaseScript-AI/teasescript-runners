// #1188: the rejected and opaque candidate families (`probe/shapes.mjs`, `matrix.json`) as its frozen matrix, its
// series rows and its rejection, witness and follow-up runs had them.
const outputs = (() => {
  const ids = (n) => Array.from({ length: n }, (_, i) => i);
  const record = (n, value, prefix = "f") =>
    `{${ids(n)
      .map((i) => `${prefix}${i}:${value}`)
      .join(",")}}`;
  const end = (lines) => lines.join("\n") + "\nexit\n";
  const shapes = {
    "rejected-nested-projections": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "unit")}`,
        ...ids(n).flatMap((i) => [
          `let sack${i}=[{box:{f0:"bad"}},{box:wide}]`,
          `let clone${i}=sack${i}`,
          `let final${i}=[clone${i}.first.box,wide]`,
        ]),
      ]),
    "opaque-fitting-parameters": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "unit")}`,
        ...ids(n).flatMap((i) => [
          `function use${i}(arg) { let copy=wide\ncopy=arg }`,
          `use${i}(wide)`,
        ]),
      ]),
    "opaque-fitting-object-result": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "unit")}`,
        ...ids(n).flatMap((i) => [
          `function give${i}(arg):object { return wide }`,
          `let a${i}=wide`,
          `a${i}=give${i}(${i})`,
        ]),
      ]),
    "opaque-nested-fold": (n) =>
      end([
        "let unit:integer=7",
        ...ids(n).flatMap((i) => [`let h${i}=hostValue`, `h${i}=h${i}`, `let w${i}={box:h${i}}`]),
        `let bag=[${ids(n)
          .map((i) => `w${i}.box`)
          .join(",")},{inner:{flag:unit}}]`,
      ]),
    "opaque-nested-fixed": (n) =>
      end([
        "let unit:integer=7",
        "let h=hostValue",
        "h=h",
        ...ids(n).map((i) => `let w${i}={box:h}`),
        `let bag=[${ids(n)
          .map((i) => `w${i}.box`)
          .join(",")},{inner:{flag:unit}}]`,
      ]),
    "rejected-transit-fan": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "unit")}`,
        'let text={f0:"bad"}',
        "let bad=[text,wide]",
        "let parcel={box:bad}",
        "let carry=parcel",
        ...ids(n).flatMap((i) => [`let hop${i}=carry`, `let bowl${i}=[hop${i}.box.first,text]`]),
      ]),
    "seeded-ring-place": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "unit")}`,
        `let other=${record(n, "unit", "g")}`,
        ...ids(n).flatMap((i) => [
          `let a${i}=wide`,
          `let b${i}=a${i}`,
          `let c${i}=b${i}`,
          `a${i}=c${i}`,
          `c${i}.f${i}=unit`,
          `let parcel${i}={box:b${i}}`,
          `let join${i}=parcel${i}.box`,
          `join${i}=other`,
        ]),
      ]),
    "seeded-ring-literal": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "unit")}`,
        `let other=${record(n, "unit", "g")}`,
        ...ids(n).flatMap((i) => [
          `let a${i}=wide`,
          `let b${i}=a${i}`,
          `let c${i}=b${i}`,
          `a${i}=c${i}`,
          `c${i}.f${i}=unit`,
          `let parcel${i}={box:b${i}}`,
          `let join${i}=[parcel${i}.box,other]`,
        ]),
      ]),
    "cold-meetings": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "1.25")}`,
        `let narrow=${record(n, "unit")}`,
        "let mix=wide",
        "mix=narrow",
        ...ids(n).flatMap((i) => [`let copy${i}=mix`, `copy${i}=narrow`]),
      ]),
    "cold-meetings-fixed-width": (n) =>
      end([
        "let unit:integer=7",
        "let wide={f0:1.25}",
        "let narrow={f0:unit}",
        "let mix=wide",
        "mix=narrow",
        ...ids(n).flatMap((i) => [`let copy${i}=mix`, `copy${i}=narrow`]),
      ]),
    "cold-meetings-literals": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "1.25")}`,
        `let narrow=${record(n, "unit")}`,
        "let mix=wide",
        "mix=narrow",
        ...ids(n).map((i) => `let copy${i}=[mix,narrow]`),
      ]),
    "opaque-fitting-functions": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "unit")}`,
        ...ids(n).flatMap((i) => [
          `function source${i}(unused) { return wide }`,
          `let opaque${i}=source${i}(${i})`,
          `let copy${i}=wide`,
          `copy${i}=opaque${i}`,
        ]),
      ]),
    "opaque-fitting-read-cycle": (n) =>
      end([
        "let unit:integer=7",
        `let wide=${record(n, "unit")}`,
        ...ids(n).flatMap((i) => [
          `let wrap${i}={box:wide}`,
          `let opaque${i}=wrap${i}.box`,
          `wrap${i}.box=opaque${i}`,
          `let copy${i}=wide`,
          `copy${i}=opaque${i}`,
        ]),
      ]),
    "residual-private": (n) =>
      end([
        "let unit:integer=7",
        ...ids(n).map((i) => `let root${i}=${record(n, "unit", `p${i}f`)}`),
        ...ids(n).flatMap((i) =>
          ids(n)
            .filter((j) => j > i)
            .map((j) => `let pair${i}x${j}={nest:[root${i},root${j}]}`),
        ),
      ]),
    "residual-same": (n) =>
      end([
        "let unit:integer=7",
        ...ids(n).map((i) => `let root${i}=${record(n, "unit")}`),
        ...ids(n).flatMap((i) =>
          ids(n)
            .filter((j) => j > i)
            .map((j) => `let pair${i}x${j}={nest:[root${i},root${j}]}`),
        ),
      ]),
  };
  function cases() {
    const out = [];
    // Same small state space via different receiving paths: flat, nested, list projection,
    // a copy ring, and a guard. Values include a written union and a soft/null start.
    const routes = [
      ["flat", "let mirror=landing\nlet transit=mirror", "transit"],
      [
        "nested",
        "let parcel={inside:{payload:landing}}\nlet mirror=parcel\nlet transit=mirror.inside",
        "transit.payload",
      ],
      ["list", "let parcel=[landing]\nlet mirror=parcel\nlet transit=mirror.first", "transit"],
      ["ring", "let mirror=landing\nlet transit=mirror\nmirror=transit", "transit"],
    ];
    const domains = [
      ["integer", "7"],
      ["number", "1.25"],
      ["integer | string", "7"],
      ["integer?", "null"],
    ];
    for (const [domain, init] of domains)
      for (const bad of ['"wrong"', "2.5", "hostValue"])
        for (const [route, setup, read] of routes)
          for (const guarded of [false, true]) {
            const intro = `let anchor:${domain}=${init}\nlet typed={f:anchor}\nlet rival={f:${bad}}\nlet landing=typed\n${guarded ? "if hostValue { landing=rival }" : "landing=rival"}\n${setup}\n`;
            for (const sink of ["literal", "store", "nested-literal"]) {
              const tail =
                sink === "literal"
                  ? `let bowl=[${read},{f:"tail"}]`
                  : sink === "store"
                    ? `let bowl=${read}\nbowl={f:"tail"}`
                    : `let bowl=[{nest:${read}},{nest:{f:"tail"}}]`;
              out.push([
                `dead/${domain}/${bad}/${route}/${guarded}/${sink}`,
                intro + tail + "\nexit\n",
              ]);
            }
          }
    for (const first of ["fraction", "integer", "union"])
      for (const route of routes)
        for (const sequence of [0, 1])
          for (const shape of ["list", "place", "boxed", "union-tail"]) {
            const intro = `let small:integer=7\nlet either:integer | string=7\nlet a={f:${first === "fraction" ? "1.25" : first === "integer" ? "small" : "either"}}\nlet b={f:${first === "fraction" ? "small" : "1.25"}}\nlet landing=${sequence ? "b" : "a"}\nlanding=${sequence ? "a" : "b"}\n${route[1]}\n`;
            const x = route[2];
            const tail =
              shape === "list"
                ? `let result=[b,${x}]`
                : shape === "place"
                  ? `let result=b\nresult=${x}`
                  : shape === "boxed"
                    ? `let result=[{box:b},{box:${x}}]`
                    : `let result=[${x},{f:"tail"},{f:either}]`;
            out.push([
              `decider/${first}/${route[0]}/${sequence}/${shape}`,
              intro + tail + "\nexit\n",
            ]);
          }
    for (const [name, fn] of Object.entries(shapes))
      for (const n of [2, 3]) out.push([`scale/${name}/${n}`, fn(n)]);
    return out;
  }
  return { cases0: cases(), shapes1: shapes };
})();
// the frozen matrix had the opaque fitting parameters and object result at 2 and 4 only
const unfrozen = new Set([
  "scale/opaque-fitting-parameters/3",
  "scale/opaque-fitting-object-result/3",
]);
// the sizes its runs compiled each shape at: the matrix's 2, 3 and 4 and the series rows' 32, 64 and 128; the residual
// shapes at 8 and 16 instead of 64 and 128, the nested projections also at 1
const sizesOf = (name) =>
  name.startsWith("residual-")
    ? [2, 3, 4, 8, 16, 32]
    : name.startsWith("opaque-fitting-parameters") ||
        name.startsWith("opaque-fitting-object-result")
      ? [2, 4]
      : name === "rejected-nested-projections"
        ? [1, 2, 3, 4, 32, 64, 128]
        : [2, 3, 4, 32, 64, 128];
const generated = [
  ...outputs.cases0.filter(([name]) => !unfrozen.has(name)),
  ...Object.entries(outputs.shapes1).flatMap(([name, make]) =>
    sizesOf(name).map((n) => [`shapes1/${name}@${n}`, make(n)]),
  ),
];
export const checks = ["publication"];

// The rejection run's nested inputs: each projection of the rejected element, the list copied or not, the element used
// or not; [projection, the inner list, the read of its first element]
const nested = [
  ["direct", '[{f:"bad"},wide]', ".first"],
  ["field", '[{box:{f:"bad"}},{box:wide}]', ".first.box"],
  ["double", '[{extra:{box:{f:"bad"}}},{extra:{box:wide}}]', ".first.extra.box"],
  ["list", '[[{f:"bad"}],[wide]]', ".first.first"],
].flatMap(([projection, inner, read]) =>
  [false, true].flatMap((copied) =>
    [false, true].map((used) => [
      `nested/${projection}/${copied}/${used}`,
      [
        "let unit:integer=7",
        "let wide={f:unit}",
        `let inner=${inner}`,
        ...(copied ? ["let alias=inner"] : []),
        ...(used ? [`let result=[${copied ? "alias" : "inner"}${read},wide]`] : []),
        "exit\n",
      ].join("\n"),
    ]),
  ),
);
// The inputs of its rejection, union-rejection, final-witness and focused follow-up runs, as their results record them.
const captured = [
  ...nested,
  [
    "union-rejection",
    "let unit:integer | string=7\nlet wide={f:unit}\nlet inner=[{f:true},wide]\nlet result=[inner.first,wide]\nexit\n",
  ],
  [
    "union-rejection-reversed",
    "let unit:integer | string=7\nlet wide={f:unit}\nlet inner=[{f:true},wide]\nlet result=[wide,inner.first]\nexit\n",
  ],
  [
    "place",
    "let unit:integer | string=7\nlet wide={f:unit}\nlet inner=[{f:true},wide]\nlet result=inner.first\nresult=wide\nexit\n",
  ],
  [
    "copy2",
    "let unit:integer | string=7\nlet wide={f:unit}\nlet inner=[{f:true},wide]\nlet c1=inner\nlet c2=c1\nlet result=[c2.first,wide]\nexit\n",
  ],
  [
    "nested",
    "let unit:integer | string=7\nlet wide={f:unit}\nlet inner=[{f:true},wide]\nlet pack={body:inner}\nlet result=[pack.body.first,wide]\nexit\n",
  ],
  [
    "control",
    "let unit:integer | string=7\nlet wide={f:unit}\nlet inner=[{f:true},wide]\nlet result=[{f:true},wide]\nexit\n",
  ],
  [
    "integer-ring-extra",
    "let small:integer=7\nlet a={f:small}\nlet b={f:1.25}\nlet landing=a\nlanding=b\nlet mirror=landing\nlet transit=mirror\nmirror=transit\nlet result=[b,transit]\nexit\n",
  ],
  [
    "union-offense",
    "let u:integer | string=7\nlet src={f:u}\nlet yes={f:true}\nlet out=[src,yes]\nexit\n",
  ],
  [
    "integer-offense",
    'let u:integer=7\nlet src={f:u}\nlet yes={f:"text"}\nlet out=[src,yes]\nexit\n',
  ],
];
// the run's input with the default globals its capture adds
const captured2 = [
  [
    "union-rejection",
    "let unit:integer | string=7\nlet wide={f:unit}\nlet inner=[{f:true},wide]\nlet result=[inner.first,wide]\nexit\n",
    ["hostValue"],
  ],
];
export const cases = [...generated, ...captured, ...captured2];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node evidence/probe/run.mjs astra-r2-base file evidence/probe/matrix.json none evidence/out/matrix-base.jsonl",
      "R/astra-m4-i1188-design-recheck-evidence/REPRODUCE.md:26",
    ],
    [
      "node evidence/probe/run.mjs astra-r2-proto file evidence/probe/matrix.json none evidence/out/matrix-proto.jsonl",
      "R/astra-m4-i1188-design-recheck-evidence/REPRODUCE.md:27",
    ],
    [
      "node evidence/probe/run.mjs astra-r2-pr1 file evidence/probe/matrix.json none evidence/out/matrix-pr1.jsonl",
      "R/astra-m4-i1188-design-recheck-evidence/REPRODUCE.md:28",
    ],
    [
      "node evidence/probe/run.mjs astra-r2-proto series SHAPES SIZES evidence/out/series-new.jsonl",
      "R/astra-m4-i1188-design-recheck-evidence/REPRODUCE.md:45",
    ],
    [
      "node evidence/probe/raw.mjs . evidence/probe/union-rejection.json union-rejection",
      "R/astra-m4-i1188-design-recheck-evidence/REPRODUCE.md:39",
    ],
    [
      "node probe/run.mjs <build> file probe/rejection.json none <out>",
      "R/astra-m4-i1188-design-recheck-evidence/out/rejection-proto.jsonl:1 (its result's header)",
    ],
    [
      "node probe/run.mjs <build> file probe/union-rejection.json none <out>",
      "R/astra-m4-i1188-design-recheck-evidence/out/union-proto.jsonl:1 (its result's header)",
    ],
    [
      "node probe/run.mjs <build> file probe/final-witnesses.json none <out>",
      "R/astra-m4-i1188-design-recheck-evidence/out/final-witnesses-proto.jsonl:1 (its result's header)",
    ],
    [
      "node probe/run.mjs <build> file probe/focused.json none <out>",
      "R/astra-m4-i1188-design-recheck-evidence/out/focused-proto.jsonl:1 (its result's header)",
    ],
  ],
  sources: 493,
  sha256: "94c142a77a00db6df6b98a5cb17fb1ad3655ea733463817d72ddaaedfe46fa6b",
};
