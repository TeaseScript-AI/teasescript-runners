// #1394 (`g5-families.mjs`): the cut-equivalence family, rings of whole copies over the cut's axes, as pub.mjs
// ran it (families:400:cut): seeds 0 to 399, each ring 2 + seed % 5 long, spot.mjs's twenty among them.

const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// The cut-equivalence family (G5 5a): rings of whole copies over the cut's axes. Each member has its own stores, so a
// member reading another member's cut (its stores, writers, holders) would publish other candidates, writers or sites.
function lcg(seed) {
  let s = (seed * 2654435761 + 1013904223) >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}
const FEEDS = [
  "none",
  "good",
  "bad",
  "empty",
  "host",
  "own",
  "written",
  "wobj",
  "null",
  "speaker",
  "other-place",
];
function cutCase(seed, k) {
  const r = lcg(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const topo = pick(["ring", "reverse", "chord", "two-rings", "self", "tail", "links"]);
  const list = r() < 0.15;
  const out = [];
  const val = (v) => (list ? `[${v}]` : `{p0: ${v}, p1: ${v}}`);
  out.push(`let good = ${val("1")}`, `let bad = ${val('"x"')}`, "let host = hostValue");
  if (!list)
    out.push(
      "let wint: integer = 1",
      "let wnull: integer? = null",
      "let written = {p0: wint, p1: wnull}",
      "let wobj: object? = {p0: 1}",
    );
  out.push("speaker vera { p0: 1 }");
  // declarations in a permuted order, each from an earlier member or a source
  const order = rows(k, (i) => i);
  if (r() < 0.5) order.reverse();
  const declared = [];
  for (const i of order) {
    const from =
      declared.length > 0 && r() < 0.6
        ? `a${pick(declared)}`
        : pick(["good", "bad", ...(list ? [] : ["written"])]);
    out.push(`let a${i} = ${from}`);
    declared.push(i);
  }
  const edges = [];
  if (topo === "ring" || topo === "chord" || topo === "tail" || topo === "links")
    edges.push(...rows(k, (i) => [(i + 1) % k, i]));
  if (topo === "reverse") edges.push(...rows(k, (i) => [i, (i + 1) % k]));
  if (topo === "chord") edges.push(...rows(k, (i) => [i, (i + 2) % k]));
  if (topo === "two-rings") {
    const half = Math.max(1, Math.floor(k / 2));
    const rest = k - half + 1;
    edges.push(
      ...rows(half, (i) => [(i + 1) % half, i]),
      ...rows(rest, (i) => [half - 1 + ((i + 1) % rest), half - 1 + i]),
    );
  }
  if (topo === "self") edges.push(...rows(k, (i) => [i, i]), ...rows(k - 1, (i) => [i + 1, i]));
  const guardedAt = r() < 0.3 ? Math.floor(r() * edges.length) : -1;
  if (r() < 0.2 && edges.length > 0) edges.push(edges[0]);
  for (const [index, [to, from]] of edges.entries()) {
    if (index === guardedAt) out.push(`if a${from} != null {\n  a${to} = a${from}\n}`);
    else out.push(`a${to} = a${from}`);
  }
  if (topo === "tail") out.push(`let x = a${k - 1}`, "let y = x", "a0 = y");
  for (let i = 0; i < k; i += 1) {
    const feed = topo === "links" && i > 0 ? "none" : pick(FEEDS);
    const v = {
      none: null,
      good: "good",
      bad: "bad",
      empty: list ? "[]" : "{}",
      host: "host",
      own: val(`${i}`),
      written: list ? null : "written",
      wobj: list ? null : "wobj",
      null: "null",
      speaker: list ? null : "vera",
      "other-place": `a${(i + 1) % k}`,
    }[feed];
    if (v !== null && v !== undefined) out.push(`a${i} = ${v}`);
    if (!list && r() < 0.3) out.push(`a${i}.p1 = ${pick(["2", '"y"', "null"])}`);
    if (list && r() < 0.3) out.push(`a${i}.add(${pick(["2", '"y"'])})`);
    if (r() < 0.5) out.push(list ? `say "\${a${i}.first}"` : `say "\${a${i}.p0}"`);
  }
  if (r() < 0.3)
    out.push(
      `let reader = a${Math.floor(r() * k)}`,
      list ? 'say "${reader.first}"' : 'say "${reader.p1}"',
    );
  return out.join("\n") + "\nexit\n";
}
export const cases = rows(400, (seed) => [`s${seed}`, cutCase(seed, 2 + (seed % 5))]);
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node builder-tools/pub.mjs <mutant>/dist families:400:cut mutant-cut.jsonl",
      "R/astra-m4-g5-5a-review-evidence/README.md:27",
    ],
    [
      "node spot.mjs spot-cases.json (twenty of the seeds)",
      "R/astra-m4-g5-5a-review-evidence/README.md:23",
    ],
    [
      "node builder-tools/pub.mjs <build>/dist spot-cases.json spot-<tree>.jsonl",
      "R/astra-m4-g5-5a-review-evidence/README.md:24",
    ],
  ],
  sources: 400,
  sha256: "62e807446a411269b100cba676d22a89a368334de82ac3c9c065569cd35dd85c",
};
