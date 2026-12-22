// #1188: its collision cases (`collision.py`), a second set of them (`cases/collision2.json`), its own cases
// (`cases/own.json`) and a reduction (`reduce.py`), as its case files hold them; each analysed by `probe/keptseq2.mjs`.
const lines = (...parts) => [...parts, "exit", ""].join("\n");
const wrapped = (value, depth) => "{x:".repeat(depth) + value + "}".repeat(depth);
// each pair of the first and second list's contributor: integer (`i`) or the conflicting text (`s`)
const PAIRS = ["is", "si", "ii", "ss"];
const placed = (value, last) => (last ? `peer,${value}` : `${value},peer`);
// `collision.py`: at depth 1 and 2, each pair through a call, a fallback and a call in an object
const COLLISIONS = [1, 2].flatMap((depth) =>
  PAIRS.flatMap((pair) => {
    const value = (kind) => wrapped(kind === "i" ? "1" : '"bad"', depth);
    const make = (kind) => `make${kind.toUpperCase()}()`;
    return [
      ["call", (kind) => `[${make(kind)},peer]`],
      ["fallback", (kind) => `[(hostValue otherwise ${value(kind)}),peer]`],
      ["object-call", (kind) => `[{payload:${make(kind)}},{payload:peer}]`],
    ].map(([form, list]) => [
      `apr-collision::collision/${depth}/${pair}/${form}`,
      lines(
        "let t:integer=7",
        `let peer=${wrapped("t", depth)}`,
        `function makeI {return ${value("i")}}`,
        `function makeS {return ${value("s")}}`,
        `let first=${list(pair[0])}`,
        `let second=${list(pair[1])}`,
      ),
    ]);
  }),
);
// `collision2.json`: at depth 1 and 2, each pair through a fallback, an alias's fallback, a load and a fromJson
// default, the contributor first or last
const COLLISIONS2 = [1, 2].flatMap((depth) =>
  PAIRS.flatMap((pair) =>
    [
      ["fallback-named", (name) => `hostValue otherwise ${name}`],
      ["fallback-alias", (name) => `hostValue otherwise ${name}Alias`],
      ["load-named", (name) => `load("key", default:${name})`],
      ["fromJson-named", (name) => `fromJson(hostValue, default:${name}, files:false)`],
    ].flatMap(([form, value]) =>
      [0, 1].map((last) => {
        const list = (kind) => `[${placed(value(kind === "i" ? "good" : "bad"), last)}]`;
        return [
          `apr-collision2::collision2/${depth}/${pair}/${form}/${last}`,
          lines(
            "let t:integer=7",
            `let peer=${wrapped("t", depth)}`,
            `let good=${wrapped("1", depth)}`,
            `let bad=${wrapped('"bad"', depth)}`,
            "let goodAlias=good",
            "let badAlias=bad",
            `let first=${list(pair[0])}`,
            `let second=${list(pair[1])}`,
          ),
        ];
      }),
    ),
  ),
);
// its own F1 cases: each typed seed at depth 0, 1 and 3, the rejected first element stored into a variable, a nested
// slot or a copy's slot
const F1 = [
  ["integer", "43"],
  ["integer | boolean", "43"],
  ["integer?", "43"],
  ["number", "2.5"],
].flatMap(([type, seed]) =>
  [0, 1, 3].flatMap((depth) => {
    const nest = (value) => "{p:".repeat(depth) + `{v:${value}}` + "}".repeat(depth);
    return [
      ["variable", ["let target=original", "target=rejected.first"]],
      ["nested", ["let target={slot:original}", "target.slot=rejected.first"]],
      ["copy", ["let source={slot:original}", "let target=source", "target.slot=rejected.first"]],
    ].map(([target, store]) => [
      `apr-own::own/f1/${type}/${depth}/${target}`,
      lines(
        `let seed:${type}=${seed}`,
        `let original=${nest("seed")}`,
        `let rejected=[${nest('"no"')},original]`,
        ...store,
      ),
    ]);
  }),
);
// `reduce.py`: a load or fromJson default beside a peer in a list, a set or a dict, first or last: both contributors
// (the fitting one, then the bad one), the bad one only, both fitting, or the bad one first
const REDUCED = ["load", "fromJson"].flatMap((source) =>
  [
    ["list", (a, b) => `[${a},${b}]`],
    ["set", (a, b) => `set[${a},${b}]`],
    ["dict", (a, b) => `dict{a:${a},b:${b}}`],
  ].flatMap(([container, collect]) =>
    [false, true].flatMap((last) => {
      const read = (key, value) =>
        source === "load"
          ? `load("${key}", default:${value})`
          : `fromJson(hostValue, default:${value}, files:false)`;
      const list = (name, key, value) =>
        `let ${name}=${last ? collect("peer", read(key, value)) : collect(read(key, value), "peer")}`;
      const first = list("first", "one", "good");
      return [
        ["both", [first, list("second", "two", "bad")]],
        ["only-bad", [list("second", "two", "bad")]],
        ["both-fit", [first, list("second", "two", "good")]],
        ["swapped", [list("second", "two", "bad"), first]],
      ].map(([outcome, body]) => [
        `apr-reduced::reduced/${source}/${container}/${last ? "True" : "False"}/${outcome}`,
        lines("let t:integer=7", "let peer={x:t}", "let good={x:1}", 'let bad={x:"bad"}', ...body),
      ]);
    }),
  ),
);
export const cases = [
  ...COLLISIONS,
  ...COLLISIONS2,
  ...F1,
  [
    "apr-own::own/two-scc/1/False/False",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{v:n}}\nlet b={p:{v:s}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet result=[aa,bb]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/1/False/True",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{v:n}}\nlet b={p:{v:s}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet uncertain=hostValue\nlet result=[aa,bb,uncertain]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/1/True/False",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{v:n}}\nlet b={p:{v:s}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet result=[bb,aa]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/1/True/True",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{v:n}}\nlet b={p:{v:s}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet uncertain=hostValue\nlet result=[bb,aa,uncertain]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/2/False/False",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{p:{v:n}}}\nlet b={p:{p:{v:s}}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet result=[aa,bb]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/2/False/True",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{p:{v:n}}}\nlet b={p:{p:{v:s}}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet uncertain=hostValue\nlet result=[aa,bb,uncertain]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/2/True/False",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{p:{v:n}}}\nlet b={p:{p:{v:s}}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet result=[bb,aa]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/2/True/True",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{p:{v:n}}}\nlet b={p:{p:{v:s}}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet uncertain=hostValue\nlet result=[bb,aa,uncertain]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/3/False/False",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{p:{p:{v:n}}}}\nlet b={p:{p:{p:{v:s}}}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet result=[aa,bb]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/3/False/True",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{p:{p:{v:n}}}}\nlet b={p:{p:{p:{v:s}}}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet uncertain=hostValue\nlet result=[aa,bb,uncertain]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/3/True/False",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{p:{p:{v:n}}}}\nlet b={p:{p:{p:{v:s}}}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet result=[bb,aa]\nexit\n',
  ],
  [
    "apr-own::own/two-scc/3/True/True",
    'let n:integer=53\nlet s:string="blue"\nlet a={p:{p:{p:{v:n}}}}\nlet b={p:{p:{p:{v:s}}}}\nlet aa=a\nlet bb=b\na=aa\naa=a\nb=bb\nbb=b\na=b\nb=a\nlet uncertain=hostValue\nlet result=[bb,aa,uncertain]\nexit\n',
  ],
  [
    "apr-own::own/forms/integer/first/False",
    "let unit:integer=43\nlet base={v:unit}\nlet other={v:unit}\nlet inner=[{v:false},base]\nlet outer=[inner.first,other]\nexit\n",
  ],
  [
    "apr-own::own/forms/integer/first/True",
    "let unit:integer=43\nlet base={v:unit}\nlet other={v:unit}\nlet inner=[{v:false},base]\nlet outer=[other,inner.first]\nexit\n",
  ],
  [
    "apr-own::own/forms/integer/last/False",
    "let unit:integer=43\nlet base={v:unit}\nlet other={v:unit}\nlet inner=[{v:false},base]\nlet outer=[inner.last,other]\nexit\n",
  ],
  [
    "apr-own::own/forms/integer/last/True",
    "let unit:integer=43\nlet base={v:unit}\nlet other={v:unit}\nlet inner=[{v:false},base]\nlet outer=[other,inner.last]\nexit\n",
  ],
  [
    "apr-own::own/forms/integer | string/first/False",
    "let unit:integer | string=43\nlet base={v:unit}\nlet other={v:unit}\nlet inner=[{v:false},base]\nlet outer=[inner.first,other]\nexit\n",
  ],
  [
    "apr-own::own/forms/integer | string/first/True",
    "let unit:integer | string=43\nlet base={v:unit}\nlet other={v:unit}\nlet inner=[{v:false},base]\nlet outer=[other,inner.first]\nexit\n",
  ],
  [
    "apr-own::own/forms/integer | string/last/False",
    "let unit:integer | string=43\nlet base={v:unit}\nlet other={v:unit}\nlet inner=[{v:false},base]\nlet outer=[inner.last,other]\nexit\n",
  ],
  [
    "apr-own::own/forms/integer | string/last/True",
    "let unit:integer | string=43\nlet base={v:unit}\nlet other={v:unit}\nlet inner=[{v:false},base]\nlet outer=[other,inner.last]\nexit\n",
  ],
  [
    "apr-own::own/control/numeric",
    "let seed:integer=43\nlet original={meta:{v:seed}}\nlet incoming={meta:{v:2.25}}\nlet target=original\ntarget=incoming\nexit\n",
  ],
  [
    "apr-own::own/control/union",
    'let seed:integer | string=43\nlet original={meta:{v:seed}}\nlet incoming={meta:{v:"ok"}}\nlet target=original\ntarget=incoming\nexit\n',
  ],
  [
    "apr-own::own/control/nullable",
    "let seed:integer?=43\nlet original={meta:{v:seed}}\nlet incoming={meta:{v:null}}\nlet target=original\ntarget=incoming\nexit\n",
  ],
  [
    "apr-own::own/control/plain",
    "let seed:integer=43\nlet original={meta:{v:seed}}\nlet incoming={meta:{v:43}}\nlet target=original\ntarget=incoming\nexit\n",
  ],
  [
    "apr-own::own/live-union/False/False",
    "let n:integer | string=3\nlet item={score:n}\nlet inner=[{rows:[{score:false}]},{rows:[item]}]\nlet result=[inner.first.rows.first,{score:n}]\nexit\n",
  ],
  [
    "apr-own::own/live-union/False/True",
    "let n:integer | string=3\nlet item={score:n}\nlet inner=[{rows:[{score:false}]},{rows:[item]}]\nlet result=[{score:n},inner.first.rows.first]\nexit\n",
  ],
  [
    "apr-own::own/live-union/True/False",
    "let n:integer | string=3\nlet item={score:n}\nlet inner=[{rows:[{score:false}]},{rows:[item]}]\nlet result=[inner.first.rows.first,item]\nexit\n",
  ],
  [
    "apr-own::own/live-union/True/True",
    "let n:integer | string=3\nlet item={score:n}\nlet inner=[{rows:[{score:false}]},{rows:[item]}]\nlet result=[item,inner.first.rows.first]\nexit\n",
  ],
  ...REDUCED,
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "env REVIEW_MODES=<mode> TOUCH_ORACLE=<0|1> node probe/keptseq2.mjs <tree> cases/<phase>.json out/<label>.jsonl (phase collision, collision2, own, reduced)",
      "R/astra-m4-i1188-pr-review-evidence/full-evidence.tar.gz!queue.py:14",
    ],
  ],
  sources: 200,
  sha256: "db198b06dc0383ec48efe35dbc07946cb16ba3e2cfaa594265361ad40820052e",
};
