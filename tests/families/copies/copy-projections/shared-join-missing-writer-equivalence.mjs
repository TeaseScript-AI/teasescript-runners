// #1323: with the sharing on, a group read's F11 `missing` names what the unshared join names. Table rows: shapes and
// 21 siblings (`siblings/`), nested arguments and elements (`nested/`), projections, own steps, `.get`, compositions,
// selections, references, empties (`cases/`, `extra/`), solver lifecycle (`cycles/`, `extra/cycle-fresh`), root folds
// (`root-cases/`), growth (`extra/fresh-growth`), stop witnesses (`untyped-cases/`, `stops-cases/`).
const main = (source) => [{ path: "main.tease", source }];
const repeated = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
// a projection's read of a missing field: each path, the projected element first or second, with one or two peers
const PROJECTIONS = [
  ["root", "", "{}"],
  [".q", ".q", "{q:{}}"],
  ["[0]", "[0]", "[{}]"],
  ["[0].q", "[0].q", "[{q:{}}]"],
].flatMap(([label, path, value]) =>
  [
    ["missing", true, (x) => [x, "{}"]],
    ["missing", false, (x) => ["{}", x]],
    ["several-missing", false, (x) => [x, "{q:1}"]],
    ["several-missing", true, (x) => [x, "{q:1}", "{}"]],
  ].map(([kind, flag, peers]) => {
    const list = (noise) => `[${peers(`{noise:${noise},p:${value}}`).join(",")}][0].p`;
    return [
      `cases/projection-${kind}-${label}-${flag ? "True" : "False"}`,
      main(
        `function read(x:object) { let alias=x${path}\nalias.extra=1\nreturn 0 }\nlet result=read((${list(`read((${list("0")}))`)}))\nexit\n`,
      ),
    ];
  }),
);
// a list of 1 to 3 elements read once or twice
const LIST_WIDTHS = [1, 2, 3].flatMap((width) =>
  [1, 2].map((reads) => {
    const p = `[${Array(width).fill("{f0:1.5}").join(",")}]`;
    const body = repeated(reads, (i) => `let alias${i}=x.p[0]\nalias${i}.extra=1`);
    return [
      `cases/list-${width}-reads-${reads}`,
      main(
        `function read(x:object) { ${body}\nreturn 0 }\nlet result=read({noise:read({noise:0,p:${p}}),p:${p}})\nexit\n`,
      ),
    ];
  }),
);
// a read whose result becomes the list's only element (`xs=[box]`) before `.get` reads it again (`cycle-get` with a
// literal noise, `cycle-fresh` with a host one): each returned form and path, the element holding the field or not
const getCycles = (family, noise) =>
  ["x", "x.p", "[x]"].flatMap((returned) =>
    ["p.q", "p.element.q", "p.p.q"].flatMap((path) =>
      [false, true].map((missing) => [
        `${family}/${returned}/${path}/${missing ? "True" : "False"}`,
        main(
          `let xs=[${missing ? "{}" : "{q:{}}"}]\nfunction read(x:object) { let alias=x.${path}\nalias.extra=1\nreturn ${returned} }\nlet box=read({${noise.box}p:xs.get(0, default:{})})\nxs=[box]\nlet other=read({noise:${noise.other},p:xs.get(0, default:{})})\nexit\n`,
        ),
      ]),
    ),
  );
// a read through 1, 2 or 4 layers that store the box back, unguarded and guarded
const LAYERS = [1, 2, 4].flatMap((n) =>
  [false, true].map((guard) => {
    const read = "let alias=box.p.q\nalias.extra=1";
    return [
      `cases/layers/${n}/guard${guard ? "True" : "False"}`,
      main(
        `let a={}\nlet b={q:{}}\nlet box={p:a}\nbox={p:b}\n${repeated(n, (i) => `let layer${i}={p:box}\nlayer${i}.p=box\nbox=layer${i}.p`)}\n${guard ? `if hostValue != null {\n${read}\n}` : read}\nexit\n`,
      ),
    ];
  }),
);
// a width of fields read by as many calls, sharing one object or each given an empty one
const growth = (family, widths, noise) =>
  widths.flatMap((n) =>
    [false, true].map((empty) => [
      `${family}/${n}/${empty ? "True" : "False"}`,
      main(
        `let shared={${repeated(n, (i) => `f${i}:1`).replaceAll("\n", ",")}}\nfunction read(x:object) {\n${repeated(n, (i) => `let got${i}=x.p.f${i}`)}\nreturn 0 }\n${repeated(n, (i) => `let r${i}=read({noise:${noise(i)},p:${empty ? "{}" : "shared"}})`)}\nexit\n`,
      ),
    ]),
  );
// a chain of 1 to 8 lists the read's source is moved along, the function declared after or before them
const CYCLIC_CHAINS = [1, 2, 4, 8].flatMap((n) =>
  [false, true].flatMap((first) =>
    ["{}", "{q:{}}"].map((element) => {
      const read = "function read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn x }";
      const lists = `${repeated(n, (i) => `let ys${i}=[]`)}\nlet xs=ys0`;
      return [
        `cycles/cyclic-chain/${n}/${first ? "True" : "False"}/${element}`,
        main(
          `${first ? `${read}\n${lists}` : `${lists}\n${read}`}\nlet box=read({noise:hostValue,p:xs.get(0, default:{})})\n${repeated(n - 1, (i) => `ys${i}=ys${i + 1}`)}${n > 1 ? "\n" : ""}ys${n - 1}=[${element},box]\nlet other=read({noise:hostValue,p:xs.get(0, default:{})})\nexit\n`,
        ),
      ];
    }),
  ),
);
// an outer read around 2 to 4 nested reads, each storing 1, 2 or 4 fields at the root or at `p`
const ROOT_FOLDS = [2, 3, 4].flatMap((depth) =>
  [1, 2, 4].flatMap((stores) =>
    [true, false].map((root) => {
      let argument = "0";
      for (let i = 0; i <= depth; i++) argument = `read({noise:${argument},p:{}})`;
      return [
        `root-cases/root-fold/${depth}/${stores}/${root ? "True" : "False"}`,
        main(
          `function read(x:object) { let alias=${root ? "x" : "x.p"}\n${repeated(stores, (i) => `alias.extra${i}=1`)}\nreturn 0 }\nlet result=${argument}\nexit\n`,
        ),
      ];
    }),
  ),
);
// an object's selection at each path, the projected field after or before the noise
const OBJECT_SELECTIONS = ["", "p", "p.q"].flatMap((path) =>
  ["[0]", ".first", ".random"].flatMap((selection) =>
    [false, true].map((last) => {
      const noise = `noise:read({noise:0,p:{q:{}}}${selection})`;
      const fields = last ? `p:{q:{}},${noise}` : `${noise},p:{q:{}}`;
      return [
        `extra/object-selection/${path}/${selection}/${last ? "True" : "False"}`,
        main(
          `function read(x:object) { let alias=x${path ? `.${path}` : ""}\nalias.extra=1\nreturn 0 }\nlet result=read(({${fields}})${selection})\nexit\n`,
        ),
      ];
    }),
  ),
);
const rows = [
  ...PROJECTIONS,
  [
    "cases/different-at-property",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.q\nalias.extra=1\nreturn 0 }\nlet result=read(({a:{q:{}},b:{q:{}},noise:read(({a:{q:{}},b:{q:{}},noise:0}).a)}).b)\nexit\n",
      },
    ],
  ],
  [
    "cases/different-at-list",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.q\nalias.extra=1\nreturn 0 }\nlet result=read(([{a:{q:{}},b:{q:{}},noise:read(([{a:{q:{}},b:{q:{}},noise:0}][0].a))}][0].b))\nexit\n",
      },
    ],
  ],
  [
    "cases/different-at-different-length",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.q\nalias.extra=1\nreturn 0 }\nlet result=read(([{a:{q:{}},noise:read(({a:{q:{}},noise:0}).a)}][0].a))\nexit\n",
      },
    ],
  ],
  [
    "cases/gather-value-True",
    [
      {
        path: "main.tease",
        source:
          "let shared=[{}, {q:{}}]\nfunction read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:shared[0]}),p:shared[0]})\nexit\n",
      },
    ],
  ],
  [
    "cases/gather-value-False",
    [
      {
        path: "main.tease",
        source:
          "let shared=[{}, {q:{}}]\nfunction read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({p:shared[0],noise:read({noise:0,p:shared[0]})})\nexit\n",
      },
    ],
  ],
  [
    "cases/gather-get-True",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:[{}, {q:{}}].get(0, default:{})}),p:[{}, {q:{}}].get(0, default:{})})\nexit\n",
      },
    ],
  ],
  [
    "cases/gather-get-False",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({p:[{}, {q:{}}].get(0, default:{}),noise:read({noise:0,p:[{}, {q:{}}].get(0, default:{})})})\nexit\n",
      },
    ],
  ],
  [
    "cases/gather-call-True",
    [
      {
        path: "main.tease",
        source:
          "function take(x:object) { return x }\nfunction read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:take({q:{}})}),p:take({q:{}})})\nexit\n",
      },
    ],
  ],
  [
    "cases/gather-call-False",
    [
      {
        path: "main.tease",
        source:
          "function take(x:object) { return x }\nfunction read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({p:take({q:{}}),noise:read({noise:0,p:take({q:{}})})})\nexit\n",
      },
    ],
  ],
  [
    "cases/gather-reference-True",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:player}),p:player})\nexit\n",
      },
    ],
  ],
  [
    "cases/gather-reference-False",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({p:player,noise:read({noise:0,p:player})})\nexit\n",
      },
    ],
  ],
  ...LIST_WIDTHS,
  [
    "cases/list-minimal",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p[0]\nalias0.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:[{}]}),p:[{}]})\nexit\n",
      },
    ],
  ],
  [
    "cases/list-deep-empty",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p[0][0]\nalias0.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:[[]]}),p:[[]]})\nexit\n",
      },
    ],
  ],
  [
    "cases/reference",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p.q\nalias0.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:/x/}),p:/x/})\nexit\n",
      },
    ],
  ],
  [
    "cases/empty-before-object",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p[0]\nalias0.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:[]}),p:[]})\nexit\n",
      },
    ],
  ],
  [
    "cases/selection-object",
    [
      {
        path: "main.tease",
        source:
          'function read(x:object) { let alias0=askChoice [x.p]\nalias0.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{text:"a",value:{f0:1.5}}}),p:{text:"a",value:{f0:1.5}}})\nexit\n',
      },
    ],
  ],
  [
    "cases/selection-list",
    [
      {
        path: "main.tease",
        source:
          'function read(x:object) { let alias0=askChoice x.p\nalias0.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:[{text:"a",value:{f0:1.5}}]}),p:[{text:"a",value:{f0:1.5}}]})\nexit\n',
      },
    ],
  ],
  [
    "cases/first-object-has-step",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p[0]\nalias0.extra=1\nreturn 0 }\nlet result=read({p:[{extra:1,noise:read({p:[{extra:1,noise:0},{f0:1.5}]})},{f0:1.5}]})\nexit\n",
      },
    ],
  ],
  [
    "cases/deepest-differs-lacking",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p[0].q\nalias0.extra=1\nreturn 0 }\nlet result=read({p:[{f0:1.5,noise:read({p:[{f0:1.5,noise:0},{q:{f0:1.5}}]})},{q:{f0:1.5}}]})\nexit\n",
      },
    ],
  ],
  [
    "cases/projected-list-({wrap:INNER}).wrap",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p[0]\nalias0.extra=1\nreturn 0 }\nlet result=read(({wrap:{noise:read(({wrap:{noise:0,p:[{f0:1.5}]}}).wrap),p:[{f0:1.5}]}}).wrap)\nexit\n",
      },
    ],
  ],
  [
    "cases/projected-list-[INNER][0]",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p[0]\nalias0.extra=1\nreturn 0 }\nlet result=read([{noise:read([{noise:0,p:[{f0:1.5}]}][0]),p:[{f0:1.5}]}][0])\nexit\n",
      },
    ],
  ],
  [
    "cases/projected-list-({wrap:[INNER]}).wrap[0]",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias0=x.p[0]\nalias0.extra=1\nreturn 0 }\nlet result=read(({wrap:[{noise:read(({wrap:[{noise:0,p:[{f0:1.5}]}]}).wrap[0]),p:[{f0:1.5}]}]}).wrap[0])\nexit\n",
      },
    ],
  ],
  [
    "cases/nested-same-callee-p-True-typed",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nreturn 0 }\nlet result=read({p:{f0:1.5},noise:read({noise:0,p:{f0:1.5}})})\nexit\n",
      },
    ],
  ],
  [
    "cases/nested-same-callee-p-False-typed",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{f0:1.5}}),p:{f0:1.5}})\nexit\n",
      },
    ],
  ],
  [
    "cases/nested-same-callee-p.q-True-typed",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({p:{q:{f0:1.5}},noise:read({noise:0,p:{q:{f0:1.5}}})})\nexit\n",
      },
    ],
  ],
  [
    "cases/nested-same-callee-p.q-False-typed",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{f0:1.5}}}),p:{q:{f0:1.5}}})\nexit\n",
      },
    ],
  ],
  [
    "cases/three-deep-after",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nreturn 0 }\nlet result=read({noise:read({noise:read({noise:0,p:{f0:1.5}}),p:{f0:1.5}}),p:{f0:1.5}})\nexit\n",
      },
    ],
  ],
  [
    "cases/three-deep-before",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nreturn 0 }\nlet result=read({p:{f0:1.5},noise:read({p:{f0:1.5},noise:read({noise:0,p:{f0:1.5}})})})\nexit\n",
      },
    ],
  ],
  [
    "cases/nested-other-callee",
    [
      {
        path: "main.tease",
        source:
          "function look(x:object) { return 0 }\nfunction read(x:object) { let alias=x.p\nalias.extra=1\nreturn 0 }\nlet result=read({noise:look({p:{f0:2.5}}),p:{f0:1.5}})\nlet other=read({noise:0,p:{f0:1.5}})\nexit\n",
      },
    ],
  ],
  ...getCycles("cases/cycle-get", { box: "", other: "0" }),
  ...LAYERS,
  ...growth("cases/growth", [8, 16, 32], (i) => i),
  ...CYCLIC_CHAINS,
  ...ROOT_FOLDS,
  [
    "decision-cases/decision-0",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nalias={extra:1}\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-1",
    [
      {
        path: "main.tease",
        source:
          'function read(x:object) { let alias=x.p\nalias.extra=1\nalias.extra="x"\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n',
      },
    ],
  ],
  [
    "decision-cases/decision-2",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nlet checked:integer=alias.extra\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-3",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nalias=hostValue\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-4",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nx.p.extra=hostValue\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-5",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p\nalias.extra=1\nlet box={p:alias}\nbox.p={extra:1}\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-6",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nalias={extra:1}\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-7",
    [
      {
        path: "main.tease",
        source:
          'function read(x:object) { let alias=x.p.q\nalias.extra=1\nalias.extra="x"\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n',
      },
    ],
  ],
  [
    "decision-cases/decision-8",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nlet checked:integer=alias.extra\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-9",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nalias=hostValue\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-10",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nx.p.extra=hostValue\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "decision-cases/decision-11",
    [
      {
        path: "main.tease",
        source:
          "function read(x:object) { let alias=x.p.q\nalias.extra=1\nlet box={p:alias}\nbox.p={extra:1}\nreturn 0 }\nlet result=read({noise:read({noise:0,p:{q:{}}}),p:{q:{}}})\nexit\n",
      },
    ],
  ],
  [
    "stops-cases/formed-boundary",
    [
      {
        path: "main.tease",
        source:
          'let root = {f0: hostValue}\nroot = {f0: hostOther}\nsay "BEFORE"\nrepeat root.f0 {say "ok"}\nsay "AFTER"\nexit\n',
      },
    ],
  ],
  ...growth("extra/fresh-growth", [8, 16, 32, 64], () => "hostValue"),
  ...getCycles("extra/cycle-fresh", { box: "noise:hostValue,", other: "hostValue" }),
  ...OBJECT_SELECTIONS,
  [
    "siblings/sibling-1",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet b={f0:1.5}\nlet a={f0:1.5}\nlet container=a\ncontainer=b\nlet alias0=container\nalias0.extra0=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-2",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet b={f0:typed}\nlet a={f0:1.5}\nlet container=a\ncontainer=b\nlet alias0=container\nalias0.extra0=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-3",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet b={f0:1.5}\nlet a={f0:typed}\nlet container=a\ncontainer=b\nlet alias0=container\nalias0.extra0=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-4",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet b={f0:1.5}\nlet a={f0:1.5}\nlet container=a\ncontainer=b\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-5",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet b={f0:typed}\nlet a={f0:1.5}\nlet c={f0:1.5}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-6",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet c={f0:1.5}\nlet b={f0:typed}\nlet a={f0:1.5}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-7",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet c={f0:2.5}\nlet b={f0:typed}\nlet a={f0:1.5}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-8",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet c={f0:2}\nlet b={f0:typed}\nlet a={f0:1.5}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-9",
    [
      {
        path: "main.tease",
        source:
          'let typed:integer=17\nlet c={f0:"x"}\nlet b={f0:typed}\nlet a={f0:"y"}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n',
      },
    ],
  ],
  [
    "siblings/sibling-10",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet c={f0:[1]}\nlet b={f0:typed}\nlet a={f0:[2]}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-11",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet c={f0:{g:1}}\nlet b={f0:typed}\nlet a={f0:{g:2}}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-12",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet c={f0:1.5,f1:1}\nlet b={f0:typed}\nlet a={f0:1.5,f1:2}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-13",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet b={f0:typed,g1:1,g2:1,g3:1,g4:1,g5:1,g6:1,g7:1,g8:1,g9:1}\nlet a={f0:1.5,g1:1,g2:1,g3:1,g4:1,g5:1,g6:1,g7:1,g8:1,g9:1}\nlet container=a\ncontainer=b\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-14",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet b={f0:typed}\nlet a={f0:1.5}\nlet container=a\ncontainer=b\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-15",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet c={f0:2.5,p:2}\nlet b={f0:typed}\nlet a={f0:1.5,p:1}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nlet alias2=container\nlet got:integer=alias2.p\nlet alias3=container\nalias3.p=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-16",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet c={f0:2.5,p:2}\nlet d={f0:typed,p:typed}\nlet b={f0:typed}\nlet a={f0:1.5,p:1}\nlet container=a\ncontainer=d\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nlet alias2=container\nlet got:integer=alias2.p\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-17",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet a={f0:1.5,k:[{f0:typed}][0]}\nlet container=a.k\ncontainer=a\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-18",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet a={f0:1.5,k:[{f0:typed}].get(0, default: {f0:typed})}\nlet container=a.k\ncontainer=a\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-19",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet a={f0:1.5,k:{f0:typed}}\nlet container=a.k\ncontainer=a\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-20",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet b={f0:typed}\nlet a={f0:1.5,k:[b][0]}\nlet container=a\ncontainer=a.k\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nexit\n",
      },
    ],
  ],
  [
    "siblings/sibling-21",
    [
      {
        path: "main.tease",
        source:
          'let typed:integer=17\nlet c={f0:typed,p:1.5}\nlet b={f0:1.5,p:typed}\nlet a={f0:"x",p:2.5}\nlet container=a\ncontainer=b\ncontainer=c\nlet alias0=container\nalias0.extra0=typed\nlet alias1=container\nalias1.extra1=typed\nlet alias2=container\nlet got:integer=alias2.p\nexit\n',
      },
    ],
  ],
  [
    "untyped-cases/untyped-projection-missing-root-False",
    [
      {
        path: "main.tease",
        source:
          "function read(x) { let alias=x\nalias.extra=1\nreturn 0 }\nlet result=read(([{},{noise:read(([{},{noise:0,p:{}}][0].p)),p:{}}][0].p))\nexit\n",
      },
    ],
  ],
  [
    "untyped-cases/untyped-gather-get-False",
    [
      {
        path: "main.tease",
        source:
          "function read(x) { let alias=x.p.q\nalias.extra=1\nreturn 0 }\nlet result=read({p:[{}, {q:{}}].get(0, default:{}),noise:read({noise:0,p:[{}, {q:{}}].get(0, default:{})})})\nexit\n",
      },
    ],
  ],
  [
    "untyped-cases/untyped-nested-same-callee-p-True-typed",
    [
      {
        path: "main.tease",
        source:
          "function read(x) { let alias=x.p\nalias.extra=1\nreturn 0 }\nlet result=read({p:{f0:1.5},noise:read({noise:0,p:{f0:1.5}})})\nexit\n",
      },
    ],
  ],
  [
    "untyped-cases/issue1323",
    [
      {
        path: "main.tease",
        source:
          "let typed:integer=17\nlet exact={f0:typed}\nlet fraction={f0:1.5}\nlet container=fraction\ncontainer=exact\nlet alias0=container\nalias0.extra0=typed\nexit\n",
      },
    ],
  ],
  [
    "untyped-cases/global-fold",
    [
      {
        path: "main.tease",
        source:
          "let box={noise:hostValue,p:{q:{}}}\nbox={noise:hostValue,p:{q:{}}}\nlet alias=box.p.q\nalias.extra=1\nexit\n",
      },
    ],
  ],
];
export const cases = rows;
export const checks = ["publication"];
export const globals = ["hostValue", "hostInit", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "sx-job submit … --commit base=<main dff711474> --commit head=<#1323's head> --in job.sh --in gen2cases.mjs --in pub2.mjs -- bash job.sh",
      "<evidence>/i1323-fold-siblings/dff711474d398ba442470ddf221efbf7c385a7b4/job.sh",
    ],
  ],
  sources: 198,
  sha256: "f8e33939d2dce52228752ba4fa37ba6a0ab6d789ee175941d2a93a6d08688ba2",
};
