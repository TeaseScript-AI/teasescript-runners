// #1188: the written projection's siblings (`b1-siblings.mjs`: 27 forms, the plain or the landed store first), run by
// `b1.mjs b1-siblings.json`.
const T = 'let t:string="ok"\nlet root={spare:t}\n';
// [form, its program up to `exit` with the peer list at `%`, the peers in the plain-first order]; the landed-first
// order swaps the first two peers, local-beside-text's reverses its three
const forms = [
  ["rejected-third", T + "let other={spare:1}\nlet more={spare:2}\nlet a=[%]", "other,root,more"],
  ["rejected-root-store", T + "root.spare=5\nlet other={spare:1}\nlet a=[%]", "other,root"],
  ["rejected-read-after", T + "let other={spare:1}\nlet a=[%]\nlet x=a[0].spare", "other,root"],
  [
    "guarded-literal",
    T + "let other={spare:1}\nlet a=[root]\nif hostValue == 1 { a=[%] }",
    "other,root",
  ],
  [
    "guarded-field",
    T + "let other={spare:hostValue}\nif other.spare == 1 { let a=[%] }",
    "other,root",
  ],
  [
    "guarded-root",
    T + 'if hostValue == 1 { root.spare = "x" }\nlet other={spare:1}\nlet a=[%]',
    "other,root",
  ],
  ["copied-root", T + "let b=root\nlet other={spare:1}\nlet a=[%]", "other,b"],
  ["copied-chain", T + "let b=root\nlet c=b\nlet other={spare:1}\nlet a=[%]", "other,c"],
  [
    "copied-local",
    'let t:string="ok"\nlet root={spare:t,extra:1}\nlet b=root\nb.extra=2\nlet other={spare:1}\nlet a=[%]',
    "other,b",
  ],
  ["copied-other", T + "let other={spare:1}\nlet c=other\nlet a=[%]", "c,root"],
  ["projected", T + "let x={p:root}\nlet y={p:{spare:1}}\nlet a=[%]", "y.p,x.p"],
  ["nested-literals", T + "let other={spare:1}\nlet a=[%]", "{p:other},{p:root}"],
  [
    "nested-field",
    'let t:string="ok"\nlet root={q:{spare:t}}\nlet other={q:{spare:1}}\nlet a=[%]',
    "other,root",
  ],
  [
    "two-written",
    'let t:string="ok"\nlet n:integer=1\nlet root={spare:t}\nlet other={spare:n}\nlet a=[%]',
    "other,root",
  ],
  [
    "union-written",
    'let t:integer|string="ok"\nlet root={spare:t}\nlet other={spare:1}\nlet a=[%]',
    "other,root",
  ],
  [
    "union-written-int",
    'let t:integer|string=1\nlet root={spare:t}\nlet other={spare:"x"}\nlet a=[%]',
    "other,root",
  ],
  [
    "local-beside",
    'let t:string="ok"\nlet n:integer=1\nlet root={spare:t}\nlet base={keep:n}\nlet b=base\nb.spare=1\nlet a=[%]',
    "b,root",
  ],
  [
    "local-beside-text",
    'let t:integer|string=1\nlet n:integer=1\nlet root={spare:t}\nlet base={keep:n}\nlet b=base\nb.spare="y"\nlet other={spare:2}\nlet a=[%]',
    "other,b,root",
  ],
  ["call", T + "function make {\nreturn {spare:1}\n}\nlet a=[%]", "make(),root"],
  ["host", T + "let a=[%]", "hostValue,root"],
  ["host-field", T + "let other={spare:hostValue}\nlet a=[%]", "other,root"],
  ["plain-pair", T + 'let o1={spare:1}\nlet o2={spare:"x"}\nlet a=[root]\na=[%]', "o1,o2"],
  ["read-binding", T + "let v=1\nlet other={spare:v}\nlet a=[%]", "other,root"],
  ["same-type", T + 'let other={spare:"yes"}\nlet a=[%]', "other,root"],
  ["plain-roots", 'let t="ok"\nlet root={spare:t}\nlet other={spare:1}\nlet a=[%]', "other,root"],
  ["inline", T + "let a=[%]", "{spare:1},root"],
];
const landedFirst = (form, peers) =>
  form === "local-beside-text" ? peers.toReversed() : [peers[1], peers[0], ...peers.slice(2)];
export const cases = ["plain-first", "landed-first"].flatMap((order) =>
  forms.map(([form, text, list]) => {
    const peers = list.split(",");
    const ordered = order === "plain-first" ? peers : landedFirst(form, peers);
    return [
      `small::b1-siblings::${form}/${order}`,
      `${text.replace("%", ordered.join(","))}\nexit\n`,
    ];
  }),
);

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node b1.mjs b1-siblings.json $H/main-c1d $H/proto9", "<evidence>/design-r1.md:438"]],
  sources: 54,
  sha256: "4c927ad54dcf8153c175bdd6396db27f0aabb828d2b5b72648435d95dea03d94",
  dropped: [
    [
      "878ec4ca57bad06b5b3480564038b0903a9f1a40b8725c28234805784f32f7be",
      "the object type annotation 'let root:{spare:string}', which main does not parse (TSP021): experimental syntax in a case about a written root, not about the parse",
    ],
    [
      "bf65233a41f42f38f5eaa9d5726547a40044acbf4f78b88e454e4e3176992379",
      "the object type annotation 'let root:{spare:string}', which main does not parse (TSP021): experimental syntax in a case about a written root, not about the parse",
    ],
  ],
};
