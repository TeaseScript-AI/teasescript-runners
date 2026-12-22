// F1 (`cases.mjs`): forward and local projections, their work shapes and the programs of its auxiliary drivers.
import { cases as f1 } from "./mixed-field-nested-and-local-copy-projections.mjs";

export const sizes = [8, 16, 64, 128]; // probe.mjs's recorded work runs (work-small-0, work-0, work-1)
const fieldsOf = (width, prefix, value) =>
  Array.from({ length: width }, (_, i) => `${prefix}${i}:${value}`).join(",");
// forest-disjoint-stores at a width, with its first `stores` stores and `reads` reads
const disjointStores = (width, stores, reads) =>
  [
    "let t:integer=1",
    `let root={${fieldsOf(width, "f", "t")},${fieldsOf(width, "g", "1")}}`,
    "let a=root",
    ...Array.from({ length: stores }, (_, i) => `a.g${i}=2`),
    ...Array.from({ length: reads }, (_, i) => `let c${i}=a.f${i}`),
    "exit\n",
  ].join("\n");
const outputs = (() => {
  const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const source = (...lines) => lines.flat(Infinity).join("\n") + "\nexit\n";
  const fields = (n, value = "t", prefix = "f") =>
    rows(n, (i) => `${prefix}${i}:${value}`).join(",");
  function cases() {
    const all = [];
    const add = (name, text) => all.push({ name, files: [{ path: "main.tease", source: text }] });
    const types = [
      ["integer", "7"],
      ["integer?", "null"],
      ["integer | string", "7"],
      ["string", '"ok"'],
      ["null", "null"],
    ];
    const values = ["8", "2.5", '"bad"', "null", "hostValue"];
    const shapes = {
      "forward-projection": (v) => [
        "let box={left:root}",
        "let twin={right:box.left}",
        "let a=twin.right",
        `a.nest.n=${v}`,
        "let out={selected:a.nest}",
        "repeat out.selected.n {}",
      ],
      "local-above": (v) => [
        "let a=root",
        "let b=a",
        `a.nest={n:${v},keep:1}`,
        "let c={p:a}",
        "let d=c.p",
        "let out=[b,d]",
        "repeat out[0].nest.n {}",
      ],
      "local-below": (v) => [
        "let a=root",
        `a.nest.n=${v}`,
        "let b=a",
        "b.n=8",
        "let c={p:b}",
        "let out=[root,c.p]",
        "repeat out[0].nest.n {}",
      ],
      "two-root-forward": (v) => [
        `let other={n:${v},nest:{n:${v},keep:1},spare:1}`,
        "let left={a:root}",
        "let right={b:other}",
        "let a=left.a",
        "let b=right.b",
        "a=b",
        "let out=a",
        "repeat out.nest.n {}",
      ],
      "whole-cycle-local": (v) => [
        "let a=root",
        "let b=a",
        "let c=b",
        "b=c",
        "a=b",
        `c.nest.n=${v}`,
        "let out={p:a}",
        "repeat out.p.nest.n {}",
      ],
      "path-cycle-local": (v) => [
        "let a=root",
        "let wrap={slot:a}",
        "a=wrap.slot",
        `wrap.slot.nest.n=${v}`,
        "let out=wrap.slot",
        "repeat out.nest.n {}",
      ],
      "two-fed-cycle": (v) => [
        `let other={n:${v},nest:{n:${v},keep:1},spare:1}`,
        "let a=root",
        "let b=a",
        "a=b",
        "b=other",
        "let out=[a,b]",
        "repeat out[0].n {}",
      ],
      "guarded-replacement": (v) => [
        "let a=root",
        `if hostValue != null { a.nest.n=${v} }`,
        "let b={x:a}",
        "let c=b.x",
        "if c != null { let out=[root,c]\nrepeat out[0].nest.n {} }",
      ],
      "guarded-join": (v) => [
        `let other={n:${v},nest:{n:${v},keep:1},spare:1}`,
        "let a=root",
        "if other != null { a=other }",
        "let b=a",
        "repeat b.n {}",
      ],
      "snapshot-local": (v) => [
        "let a=root",
        "let old=a.nest",
        `a.nest.n=${v}`,
        "let fresh=a.nest",
        "let out=[old,fresh]",
        "repeat out[0].n {}",
      ],
      "list-copy": (v) => [
        "let a=[root]",
        "let b=a",
        `b[0].nest.n=${v}`,
        "let c={list:b}",
        "let out=c.list",
        "repeat out[0].nest.n {}",
      ],
      "local-then-landing": (v) => [
        `let plain={n:1,nest:{n:1,keep:1},spare:1}`,
        "let a=plain",
        `a.nest.n=${v}`,
        "let b=a",
        "let out=root",
        "out=b",
        "repeat out.nest.n {}",
      ],
      duplicates: (v) => [
        `let other={n:${v},nest:{n:${v},keep:1},spare:1}`,
        "let a=[root,root,other,root]",
        "let b=[root,other,root,root]",
        "let out=[a,b]",
        "repeat out[0][0].n {}",
      ],
      defaults: (v) => [
        `function make(arg=root) { let a=arg\na.nest.n=${v}\nreturn a }`,
        "let out=make()",
        "repeat out.nest.n {}",
      ],
      "default-null-word": (v) => [
        "function make(arg=null) { let a=arg\na=root\nreturn a }",
        "let out=make()",
        `out.nest.n=${v}`,
        "let z=out.nest.n otherwise 1",
        "repeat z {}",
      ],
      "read-operation": (v) => [
        "let a=root",
        "let b={p:a}",
        `b.p.nest.n=${v}`,
        "let out=[b.p,root].get(0, default: root)",
        "repeat out.nest.n {}",
      ],
    };
    for (const [type, init] of types)
      for (const value of values)
        for (const [name, shape] of Object.entries(shapes)) {
          add(
            `${name}/${type}/${value}`,
            source(
              `let t:${type}=${init}`,
              "let root={n:t,nest:{n:t,keep:1},spare:t}",
              shape(value),
            ),
          );
        }
    for (const count of [2, 3, 5])
      for (const plain of [false, true]) {
        const refs = rows(count, (i) => `r${i}`);
        add(
          `dedup/${count}/${plain}`,
          source(
            "let t:integer=1",
            rows(count, (i) => `let r${i}={same:t,nest:{same:t}}`),
            "let raw={same:1,nest:{same:hostValue}}",
            `let a=[${[...refs, ...refs, ...(plain ? ["raw"] : [])].join(",")}]`,
            `let b=[${[...refs, ...(plain ? ["raw"] : [])].reverse().join(",")}]`,
            "repeat a[0].nest.same {}",
            "repeat b[0].nest.same {}",
          ),
        );
      }
    all.push({
      name: "project-file-order",
      files: [
        { path: "z.tease", source: source("let z:integer=hostValue", "repeat hostValue {}") },
        { path: "a.tease", source: source("let a:integer=hostValue", "repeat hostValue {}") },
        { path: "main.tease", source: source("let m:integer=hostValue", "repeat hostValue {}") },
      ],
    });
    return all;
  }
  const workShapes = {
    "forest-disjoint-stores": (n) => disjointStores(n, n, n),
    "forest-nested-projections": (n) =>
      source(
        "let t:integer=1",
        `let root={${rows(n, (i) => `f${i}:{leaf:t}`).join(",")},${fields(n, "1", "g")}}`,
        "let a=root",
        rows(n, (i) => `a.g${i}=2`),
        rows(n, (i) => `let c${i}={p:a.f${i}}\nlet d${i}=[c${i}.p,root.f${i}]`),
      ),
    "diamond-local-fit": (n) =>
      source(
        "let t:integer=1",
        `let root={${fields(n)}}`,
        rows(
          n,
          (i) =>
            `let a${i}=root\na${i}.f${i}=2\nlet b${i}={slot:a${i}}\nlet c${i}=[b${i}.slot,root]`,
        ),
      ),
    "guarded-whole-chain": (n) =>
      source(
        "let t:integer=1",
        `let root={${fields(n)}}`,
        "let a0=root",
        rows(n - 1, (i) => `let a${i + 1}=a${i}\nif hostValue != null { a${i + 1}=root }`),
      ),
    "projected-twice-disjoint": (n) =>
      source(
        "let t:integer=1",
        rows(n, (i) => `let r${i}={left:{f${i}:t},right:{f${i}:t}}`),
        `let a=[${rows(n, (i) => `r${i}.left`).join(",")}]`,
        `let b=[${rows(n, (i) => `r${i}.right`).join(",")}]`,
      ),
    // Reproductions of the noted shapes (`r8-*`), separate from the independent cases above.
    "r8-prefix-paths": (n) =>
      source(
        "let t:integer=1",
        `let root={${fields(n)}}`,
        rows(n, (i) => rows(2, (j) => `let c${i}_${j}={p${i}:root,z:root}`)),
      ),
    "r8-mix-landed": (n) =>
      source(
        "let t:integer=1",
        rows(n, (i) => `let r${i}={f${i}:t}`),
        `let wide={${fields(n)}}`,
        `let a=[${rows(n, (i) => `r${i}`).join(",")},wide]`,
        `let b=[${rows(n, (i) => `r${i}`).join(",")}]`,
      ),
    "r8-direct-locals-misfits": (n) =>
      source(
        "let t:integer=1",
        `let root={${fields(n)}}`,
        `let plain={${fields(n, "1")}}`,
        rows(n, (i) => [
          `let local${i}=plain`,
          `local${i}.f${i}="bad"`,
          `let c${i}=root`,
          `c${i}=local${i}`,
        ]),
      ),
  };
  const __fixedG171_0 = cases();
  const cases0 = (() => {
    return __fixedG171_0.map((c, i) => [c.name ?? c.id ?? String(i), c.files]);
  })();
  const shapes1 = (() => {
    return {
      "forest-disjoint-stores": (n) => workShapes["forest-disjoint-stores"](n),
      "forest-nested-projections": (n) => workShapes["forest-nested-projections"](n),
      "diamond-local-fit": (n) => workShapes["diamond-local-fit"](n),
      "guarded-whole-chain": (n) => workShapes["guarded-whole-chain"](n),
      "projected-twice-disjoint": (n) => workShapes["projected-twice-disjoint"](n),
      "r8-prefix-paths": (n) => workShapes["r8-prefix-paths"](n),
      "r8-mix-landed": (n) => workShapes["r8-mix-landed"](n),
      "r8-direct-locals-misfits": (n) => workShapes["r8-direct-locals-misfits"](n),
    };
  })();
  return { cases0, shapes1 };
})();
const generated = [...outputs.cases0];
export const shapes = Object.fromEntries(
  Object.entries(outputs.shapes1).map(([name, make]) => ["shapes1/" + name, make]),
);
export const checks = ["publication"];

const peerOrder = (name) => f1.find((c) => c[0] === name)[1][0].source;
// The programs its auxiliary drivers built from this library (scan-count.mjs, axes.mjs, trace.mjs, reproduce.mjs and
// order.mjs), as their results record them.
const captured = [
  // axes.mjs: forest-disjoint-stores at width 32, then at 128 with each count of stores and reads of 0, 64 and 128
  // but both 128
  ["440", disjointStores(32, 32, 32)],
  ...[0, 64, 128]
    .flatMap((stores) => [0, 64, 128].map((reads) => [stores, reads]))
    .filter(([stores, reads]) => stores + reads < 256)
    .map(([stores, reads], i) => [String(441 + i), disjointStores(128, stores, reads)]),
  // order.mjs: F1's first peer order, reversed, then as recorded
  ["449", peerOrder("order/r1-reverse")],
  ["450", peerOrder("order/r1-original")],
  [
    "451",
    'let t:string="ok"\nlet root={n:t,spare:t}\nlet other={n:null,spare:1}\nlet a=[root,root,other,root]\nexit\n',
  ],
  [
    "452",
    'let t:string="ok"\nlet root={n:t,spare:t}\nlet other={n:null,spare:1}\nlet a=[root,other]\nexit\n',
  ],
  ["453", 'let t:string="ok"\nlet root={spare:t}\nlet a=[root,{spare:1}]\nexit\n'],
  ["454", 'let t="ok"\nlet root={spare:t}\nlet other={spare:1}\nlet a=[root,other]\nexit\n'],
  [
    "455",
    'let t:string="ok"\nlet root={spare:t}\nlet other={spare:"yes"}\nlet a=[root,other]\nexit\n',
  ],
  [
    "456",
    'let t:integer=1\nlet root={spare:t}\nlet other={spare:"bad"}\nlet a=[root,other]\nexit\n',
  ],
  [
    "457",
    'let t:string="ok"\nlet root={p:{spare:t}}\nlet other={p:{spare:1}}\nlet a=[root,other]\nexit\n',
  ],
  [
    "458",
    'let t:string="ok"\nlet root={spare:t}\nlet other={spare:1}\nlet a=root\na=other\nexit\n',
  ],
];
export const cases = [...generated, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node probe.mjs --mode=answers; --mode=work at 8 and 16 (work-small-0) and at 64 and 128 (work-0, work-1); and its auxiliary drivers scan-count.mjs, axes.mjs, trace.mjs, reproduce.mjs and order.mjs",
      "R/astra-m4-f1-review-evidence/ (each run's results)",
    ],
  ],
  sources: 458,
  sha256: "c9e1a75be035c623602a3095b772e3ef90cc5f8d2b8f38414a0b1ac8b85cec1e",
};
