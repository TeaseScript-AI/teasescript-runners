// #1303: its own cases (`probes.mjs`). Its fixture run (`manifest.json:10`) compiled the repository's type-core fixture
// (`tests/fixtures/type-core/cells.jsonl`; every one of those sources is unchanged on `main`), which the corpus does
// not copy.
export const cases = (() => {
  const cases = [];
  const add = (id, body) => cases.push([id, body + "\nexit\n"]);
  for (const member of ["first", "last", "random()"]) {
    add(`direct-${member}`, `let xs: list[integer] = hostValue\nlet out = xs.${member}`);
    add(
      `test-${member}`,
      `let xs = hostValue\nif xs is list[integer] {\nlet out = xs.${member}\n}`,
    );
    add(
      `nested-${member}`,
      `let rows: list[list[integer]] = hostValue\nlet out = rows.${member}.${member}`,
    );
    add(
      `dict-${member}`,
      `let rows: dict[string, list[integer]] = hostValue\nlet xs = rows["chosen"]\nlet out = xs.${member}`,
    );
    add(
      `set-${member}`,
      `let rows: set[list[integer]] = hostValue\nlet out = rows.${member}.${member}`,
    );
    add(`store-${member}`, `let xs: list[integer] = [1]\nxs = hostValue\nlet out = xs.${member}`);
    add(`nonempty-${member}`, `let xs: list[integer] = [1]\nlet out = xs.${member}`);
    add(`host-element-${member}`, `let xs = [hostValue]\nlet out = xs.${member}`);
  }
  add(
    "dict-values",
    "let d: dict[string, integer] = hostValue\nlet xs = d.values\nlet out = xs.first",
  );
  add(
    "dict-keys",
    "let d: dict[string, integer] = hostValue\nlet xs = d.keys\nlet out = xs.random()",
  );
  add(
    "dict-values-nested",
    "let d: dict[string, list[integer]] = hostValue\nlet xs = d.values.first\nlet out = xs.last",
  );
  add(
    "gather-copy",
    "let xs: list[integer] = hostValue\nlet wrapped = [xs]\nlet out = wrapped.first.last",
  );
  add(
    "property-copy",
    "let xs: list[integer] = hostValue\nlet box = {bag: {items: xs}}\nlet copy = box\nlet out = copy.bag.items.random()",
  );
  add("property-store", "let box = {items: [1]}\nbox.items = hostValue\nlet out = box.items.last");
  add(
    "host-property-written",
    "let raw = hostValue\nlet xs: list[integer] = raw.items\nlet out = xs.first",
  );
  add(
    "host-deep-copy",
    "let a = hostValue\nlet b = a\nlet c = b\nlet xs: list[integer] = c.items.rows[0]\nlet out = xs.random()",
  );
  add(
    "get-inner",
    "let rows: list[list[integer]] = hostValue\nlet xs = rows.get(0, default: [1])\nlet out = xs.first",
  );
  add(
    "loop-set",
    "let rows: set[list[integer]] = hostValue\nfor xs in rows {\nlet out = xs.random()\n}",
  );
  add(
    "loop-dict-values",
    "let rows: dict[string, list[integer]] = hostValue\nfor xs in rows.values {\nlet out = xs.first\n}",
  );
  add(
    "loop-two-levels",
    "let rows: list[list[list[integer]]] = hostValue\nfor group in rows {\nfor xs in group {\nlet out = xs.last\n}\n}",
  );
  add(
    "loop-tested",
    "let rows = hostValue\nif rows is list[list[integer]] {\nfor xs in rows {\nlet out = xs.last\n}\n}",
  );
  add(
    "loop-writes",
    "let src: list[integer] = hostValue\nlet xs: list[integer] = []\nfor value in src { xs.add(value) }\nlet out = xs.random()",
  );
  add(
    "parameter-projection",
    "function pick(rows: list[list[integer]]) { return rows.first.last }\nlet out = pick(hostValue)",
  );
  add(
    "return-copy",
    "function identity(xs: list[integer]) { return xs }\nlet values = identity(hostValue)\nlet out = values.first",
  );
  add(
    "interpolation-copy",
    'let xs: list[string] = hostValue\nlet box = {items: xs}\nsay "${box.items}"',
  );
  add(
    "interpolation-loop",
    'let rows: list[list[string]] = hostValue\nfor xs in rows {\nsay "${xs}"\n}',
  );
  add("interpolation-store", 'let xs: list[string] = ["ok"]\nxs = hostValue\nsay "${xs}"');
  add(
    "interpolation-parameter",
    'function show(xs: list[string]) { say "${xs}" }\nshow(hostValue)',
  );
  add("typed-add", "let xs: list[integer] = hostValue\nxs.add(1)\nlet out = xs.first");
  add("empty-literal", "let xs: list[integer] = []\nlet out = xs.first");
  add("overwrite-literal", "let xs: list[integer] = hostValue\nxs = [1]\nlet out = xs.first");
  add("nonempty-inner", "let rows = [[hostValue]]\nlet out = rows.first.first");
  add("loop-known", "let rows = [[1]]\nfor xs in rows { let out = xs.first }");
  add("interpolation-known", 'let xs: list[string] = hostValue\nxs = ["yes"]\nsay "${xs}"');
  add(
    "opaque-store",
    'let text = "bbb"\nlet xs: list[string] = []\nxs = text.findAll(/a/)\nlet out = xs.first',
  );
  add(
    "opaque-loop",
    'let text = "bbb"\nlet xs: list[string] = []\nxs = text.findAll(/a/)\nlet ys: list[string] = []\nfor value in xs { ys.add(value) }\nlet out = ys.first',
  );
  add("json", "let xs: list[integer] = fromJson(hostValue, default: [1])\nlet out = xs.random()");
  add(
    "load-literal",
    'let xs: list[integer] = load("choice", default: [1])\nlet out = xs.random()',
  );
  const key = "let key: string = hostValue\n";
  for (const gather of [false, true]) {
    const pre =
      key +
      (gather
        ? "let all = [load(key, default: {items: [1], n: 2}), load(key, default: {items: [2], n: 3})]\nlet raw = all.first\n"
        : "let raw = load(key, default: {items: [1], n: 2})\n");
    for (const rev of [false, true]) {
      const scalar = "let n: integer = raw.n";
      const list = "let xs: list[integer] = raw.items\nlet out = xs.random()";
      add(`computed-${gather}-${rev}`, pre + (rev ? list + "\n" + scalar : scalar + "\n" + list));
    }
  }
  add(
    "computed-loop",
    key +
      "let raw = load(key, default: [[1]])\nfor row in raw {\nlet xs: list[integer] = row\nlet out = xs.first\n}",
  );
  add(
    "computed-interpolation",
    key + 'let xs: list[string] = load(key, default: ["yes"])\nsay "${xs}"',
  );
  add("gap-1320-list", 'let xs = hostValue\nif xs is list[string] { say "${xs}" }');
  add("gap-1320-scalar", 'let xs = hostValue\nif xs is string { say "${xs}" }');
  add(
    "gap-1321-written",
    'let s = "bbb"\nlet xs: list[string] = s.findAll(/a/)\nlet out = xs.first',
  );
  add(
    "gap-1321-test",
    'let s = "bbb"\nlet xs = s.findAll(/a/)\nif xs is list[string] { let out = xs.first }',
  );
  return cases;
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node <evidence>/probes.mjs own", "R/astra-m4-i1303-review-evidence/manifest.json:9"],
  ],
  sources: 64,
  sha256: "9e99eb4dc32439f1138341b3663e351abb41704129141c9880552ef2638155ca",
};
