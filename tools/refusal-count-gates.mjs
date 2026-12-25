// The gates' counts of `tools/refusal-count.mjs` (its header gives the rows' `gates`): per gate, per pair of the first
// held gate and a gate the route meets after it, each gate's held sites apart, and in `compare` both sides' counts of
// every gate, the gates a refusal lifted at the head uncovers and the sites whose `lift` differs. Counts alone: a key is
// a sentence and its stage, never a site. They read only rows whose gates carry the marks (`marksLacking`), which the
// reader checks.

/** A gate's key: its sentence and its stage. */
const keyOf = (gate) => `${gate.sentence} (${gate.stage})`;

/** Whether the route holds the script at a gate. */
const held = (gate) => gate.lift === "held";

const LIFTS = new Set(["held", "checked", "named", "unowed"]);

/**
 * The marks a row's gates lack, by name (`lift`, `order`, and `first`: exactly one, on the held gate lowest in
 * `order`, where a gate is held, else none), none for a row without gates: a row counted before #5952 lacks them, and
 * is counted again, never read.
 */
export function marksLacking(row) {
  const met = Array.isArray(row.gates?.met) ? row.gates.met : [];
  const lowest = met
    .filter(held)
    .reduce((a, gate) => (a === null || gate.order < a.order ? gate : a), null);
  const firsts = met.filter((gate) => gate.first === true);
  return [
    ...(met.some((gate) => !LIFTS.has(gate.lift)) ? ["lift"] : []),
    ...(met.some((gate) => !Number.isInteger(gate.order)) ? ["order"] : []),
    ...((lowest === null ? firsts.length === 0 : firsts.length === 1 && firsts[0] === lowest)
      ? []
      : ["first"]),
  ];
}

/** A row's gates where it has a list of them, else `null`. */
const gatesOf = (row) => (Array.isArray(row.gates?.met) ? row.gates : null);

const add = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);

/**
 * Packages and sites per gate, all and held, packages per pair (the first held gate → a gate the route meets after
 * it), and the packages whose gates were cut or missing.
 */
export function gatesTally(rows) {
  const tally = {
    listed: 0,
    without: 0,
    ends: new Map(),
    packages: new Map(),
    sites: new Map(),
    heldPackages: new Map(),
    heldSites: new Map(),
    pairs: new Map(),
  };
  for (const row of rows) {
    if (row.reached === false) continue;
    const gates = gatesOf(row);
    if (gates === null) {
      tally.without += 1;
      continue;
    }
    tally.listed += 1;
    if (gates.end !== null) add(tally.ends, gates.end);
    for (const gate of gates.met) add(tally.sites, keyOf(gate));
    for (const key of new Set(gates.met.map(keyOf))) add(tally.packages, key);
    for (const gate of gates.met) if (held(gate)) add(tally.heldSites, keyOf(gate));
    for (const key of new Set(gates.met.filter(held).map(keyOf))) add(tally.heldPackages, key);
    const first = gates.met.find((gate) => gate.first === true);
    if (first === undefined) continue;
    const behind = new Set(gates.met.filter((gate) => gate.order > first.order).map(keyOf));
    for (const key of behind) add(tally.pairs, `${keyOf(first)} → ${key}`);
  }
  return tally;
}

const sorted = (map) => [...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));

/** The tally as `summary` prints it, and its JSON part. */
export function printGates(tally) {
  console.log(
    `\n## the gates, each the analysis meets (${tally.listed} packages listed, ${tally.without} without a list; ended before the analysis's end: ${
      sorted(tally.ends)
        .map(([end, n]) => `${end} ${n}`)
        .join(", ") || "none"
    }): packages | sites | of them held: packages | sites | sentence (stage)`,
  );
  for (const [key, n] of sorted(tally.packages))
    console.log(
      `${[n, tally.sites.get(key), tally.heldPackages.get(key) ?? 0, tally.heldSites.get(key) ?? 0]
        .map((count) => String(count).padStart(6))
        .join(" | ")} | ${key}`,
    );
  console.log(
    `\n## the first held gate and a gate the route meets after it: packages | first → behind`,
  );
  for (const [key, n] of sorted(tally.pairs)) console.log(`${String(n).padStart(6)} | ${key}`);
  const object = (map) => Object.fromEntries(sorted(map));
  return {
    listed: tally.listed,
    without: tally.without,
    ends: object(tally.ends),
    packages: object(tally.packages),
    sites: object(tally.sites),
    heldPackages: object(tally.heldPackages),
    heldSites: object(tally.heldSites),
    pairs: object(tally.pairs),
  };
}

/** A gate's site, with its sentence and stage. */
const siteOf = (gate) => `${keyOf(gate)} @${gate.path}:${gate.start}:${gate.end}`;

/** Whether `gates` holds (`held`) a gate of `gate`'s sentence and stage at its site. */
const holds = (gates, gate) =>
  gates.met.some((other) => held(other) && siteOf(other) === siteOf(gate));

/**
 * The held gates of the rows `was` and `is` (a package's on each side): how many each side holds, and per sentence and
 * stage those `left`, at a site the base alone holds them at, and `came`; `null` where a side lists no gates.
 */
export function heldMoved(was, is) {
  const [from, to] = [was, is].map((row) => (row === undefined ? null : gatesOf(row)));
  if (from === null || to === null) return null;
  const [before, after] = [from, to].map((gates) => gates.met.filter(held));
  const apart = (these, those) => {
    const rest = those.map(siteOf);
    const moved = new Map();
    for (const gate of these) {
      const at = rest.indexOf(siteOf(gate));
      if (at < 0) add(moved, keyOf(gate));
      else rest.splice(at, 1);
    }
    return moved;
  };
  return {
    base: before.length,
    head: after.length,
    left: apart(before, after),
    came: apart(after, before),
  };
}

/** The route's stages in the order it meets them (`GateStage`, `backend.ts`). */
const STAGES = [
  "capture",
  "answers",
  "publication",
  "outside data",
  "copy cycles",
  "literal cells",
  "stores",
];

/**
 * Whether the head's list shows a gate of the base lifted: it met the gate's stage whole (it ran to its end, or ended in
 * a later stage), and holds no gate of its sentence and stage anywhere, since a construct lists its first refused part;
 * a gate the head lists lifted is not held.
 */
const lifts = (gates, gate) =>
  (gates.end === null || STAGES.indexOf(gate.stage) < STAGES.indexOf(gates.endedIn)) &&
  !gates.met.some((other) => held(other) && keyOf(other) === keyOf(gate));

/** Each site's lifts in a list, by site (several gates of one sentence and stage can share a site). */
function liftsBySite(gates) {
  const sites = new Map();
  for (const gate of gates.met) {
    const site = siteOf(gate);
    if (!sites.has(site)) sites.set(site, { key: keyOf(gate), lifts: [] });
    sites.get(site).lifts.push(gate.lift);
  }
  return sites;
}

/**
 * Per site both lists name, the lifts that moved: identical lifts cancel as a multiset; the rest pair up where both
 * sides keep as many and either side's rest is one lift value, else the site's remaining gates count as ambiguous.
 */
function movesOf(was, is, moved) {
  let ambiguous = 0;
  const heads = liftsBySite(is);
  for (const [site, { key, lifts: from }] of liftsBySite(was)) {
    const to = [...(heads.get(site)?.lifts ?? [])];
    const left = [];
    for (const lift of from) {
      const at = to.indexOf(lift);
      if (at === -1) left.push(lift);
      else to.splice(at, 1);
    }
    if (left.length === 0 || to.length === 0) continue;
    if (left.length === to.length && (new Set(left).size === 1 || new Set(to).size === 1))
      left.forEach((lift, at) => add(moved, `${key} | ${lift} → ${to[at]}`));
    else ambiguous += left.length;
  }
  return ambiguous;
}

/**
 * Both sides' tallies where they differ, then whole; of the packages whose base's first gate, held, the head lifts
 * (`lifts`), the packages per gate the head holds; a head that still holds it elsewhere, or whose list cannot tell, is
 * undecided; and the sites both sides list with another `lift`, per sentence and stage and the pair of lifts.
 */
export function compareGates(base, head) {
  const [b, h] = [gatesTally(base), gatesTally(head)];
  console.log(
    `\n## gates: packages listed base ${b.listed}, head ${h.listed}; without a list base ${b.without}, head ${h.without}`,
  );
  console.log(
    "\n### per gate: packages base | head | sites base | head | sentence (stage), held apart",
  );
  const keys = [...new Set([...b.sites.keys(), ...h.sites.keys()])].sort();
  const countsOf = (key) => [
    [b.packages, h.packages, b.sites, h.sites].map((map) => map.get(key) ?? 0),
    [b.heldPackages, h.heldPackages, b.heldSites, h.heldSites].map((map) => map.get(key) ?? 0),
  ];
  const line = (counts, key) => `${counts.map((n) => String(n).padStart(6)).join(" | ")} | ${key}`;
  for (const key of keys) {
    const [counts, heldCounts] = countsOf(key);
    if (counts[0] !== counts[1] || counts[2] !== counts[3]) console.log(line(counts, key));
    if (heldCounts[0] !== heldCounts[1] || heldCounts[2] !== heldCounts[3])
      console.log(line(heldCounts, `${key}, held`));
  }
  // (a gate in neither list is 0 on both sides)
  console.log(
    "\n### every gate, both sides: packages base | head | sites base | head | sentence (stage), held apart",
  );
  for (const key of keys) {
    const [counts, heldCounts] = countsOf(key);
    console.log(line(counts, key));
    if (heldCounts.some((n) => n > 0)) console.log(line(heldCounts, `${key}, held`));
  }
  console.log("\n### packages per pair: base | head | first → behind");
  for (const key of [...new Set([...b.pairs.keys(), ...h.pairs.keys()])].sort()) {
    const [x, y] = [b.pairs.get(key) ?? 0, h.pairs.get(key) ?? 0];
    if (x !== y) console.log(`${String(x).padStart(6)} | ${String(y).padStart(6)} | ${key}`);
  }
  const heads = new Map(head.map((row) => [row.name, gatesOf(row)]));
  const uncovered = new Map();
  const moved = new Map();
  let [lifted, undecided, ambiguous] = [0, 0, 0];
  for (const row of base) {
    const [was, is] = [gatesOf(row), heads.get(row.name) ?? null];
    if (was !== null && is !== null) ambiguous += movesOf(was, is, moved);
    const first = was?.met.find((gate) => gate.first === true);
    if (first === undefined) continue;
    if (is !== null && holds(is, first)) continue;
    if (is === null || !lifts(is, first)) {
      undecided += 1;
      continue;
    }
    lifted += 1;
    for (const key of new Set(is.met.filter(held).map(keyOf))) add(uncovered, key);
  }
  console.log(
    `\n### uncovered at the head: of the ${lifted} packages whose base's first refusal the head lifts (holds its sentence and stage nowhere, its list through that stage), packages per gate the head holds; undecided: ${undecided}: count | sentence (stage)`,
  );
  for (const [key, n] of sorted(uncovered)) console.log(`${String(n).padStart(6)} | ${key}`);
  console.log(
    `\n### sites both sides list with another lift (identical lifts at a site cancel): count | sentence (stage) | base → head; ambiguous sites' gates: ${ambiguous}`,
  );
  for (const [key, n] of sorted(moved)) console.log(`${String(n).padStart(6)} | ${key}`);
}
