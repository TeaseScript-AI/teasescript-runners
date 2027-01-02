// The made-up reports that `landing-compare.mjs` gives the landing read-out (`readOut`, `landing.mjs`) of two commits:
// small ones, of few names, so that a batch's places, packages and jobs often meet a ledger's. The same seed gives the
// same reports. A new kind of line in the read-out gets what brings it about here, and its words in `SAID`.

/** Words of each kind of line the read-out has. */
export const SAID = [
  "differs from the one submitted",
  "no ledger can hold: jobs ",
  "short: ",
  " uncompared",
  "cut by memory",
  " unparsed: ",
  "name meant so",
  " stalled, ",
  "without a usable comparison",
  "stalls not judged",
  "stalls: ",
  "differences are unread",
  "differing sources without facts",
  "fact lines unread",
  "below makes it",
  "below says what",
  "questions alone, as this",
  "head threw",
  "can hold: aside ",
  "packages not run",
  " malformed",
  "in no ledger: ",
  "another class in its ledger",
  "another difference in its ledger",
  "in no packages ledger",
  "- given no ledger: ",
  ": given no ledger, and no difference found in",
  ": given no ledger, and no difference found where",
  "but the remainder names some",
  "expected, none found in",
  "expected, none found where",
  "; no packages were read",
  "; no set ledger read",
  "capped at",
  "the plan's version moved",
  "the package folders",
  "packages without a plan",
  "Packages, the base against",
  "Reruns (",
  " apart p ",
  " apart-packages ",
  "Left out by name",
  "; first apart at",
  "held at a smaller size",
  "in its replay alone",
  "newly answered",
  " stands; not ",
  "; +",
];

const AREAS = ["copies", "joins"];
const CLASSES = [
  "k1",
  "k2",
  "k1 | today x",
  "base plan | head plan",
  "base plan | head threw RangeError",
  "base tree not made (no room) | head plan",
  "base failed (sx-tree c) | head plan",
  "skipped (time)",
];
const PLACES = [
  ...["a", "b", "grow@4", "grow@8", "grow@16"].flatMap((name) =>
    ["1", "2"].map((digit) => JSON.stringify(["g.mjs", name, digit.repeat(64)])),
  ),
  "elsewhere",
];
/** More places than a line of the remainder names. */
const MANY = [
  ...PLACES,
  ...Array.from({ length: 14 }, (_, n) => JSON.stringify(["h.mjs", `u${n}`, "6".repeat(64)])),
];
const LABELS = ["aaa", "bbb", "ccc", "ddd"];
const MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];

/** Random choices by `seed`, a whole number above 0 (xorshift32). */
function choices(seed) {
  let x = seed;
  const below = (n) => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x % n;
  };
  const oneIn = (n) => below(n) === 0;
  return {
    below,
    oneIn,
    pick: (of) => of[below(of.length)],
    upTo: (max, make) => Array.from({ length: below(max + 1) }, make),
    /** `{ [name]: value }` with `value`'s in one of `n` cases, else nothing: for a field a report can lack. */
    maybe: (n, name, value) => (oneIn(n) ? { [name]: value() } : {}),
    /** An object of those of `keys` that one in `n` takes. */
    some: (n, keys, make) =>
      Object.fromEntries(keys.filter(() => oneIn(n)).map((key) => [key, make(key)])),
  };
}

/** A function that gives the next of `seed`'s reports, each what `readOut` takes. */
export function reportsOf(seed) {
  const { below, oneIn, pick, upTo, maybe, some } = choices(seed);
  const place = () => pick(oneIn(3) ? MANY : PLACES);

  const areaDifference = () => ({
    area: pick(AREAS),
    place: place(),
    ...pick([
      {},
      { check: "publication", part: 0, route: "apart" },
      { check: "publication", part: "route" },
      { refused: { base: null } },
      { check: "work" },
    ]),
  });
  const setDifference = () => ({
    place: place(),
    what: pick(["work", "questions", "plan", "diagnostics only"]),
    mode: pick(["forward", "reversed"]),
    ...(oneIn(4)
      ? {}
      : { fields: ["plan", "questions", "trace", "diagnostics"].filter(() => oneIn(2)) }),
  });

  /** A `collect` report of up to `most` differences a part; with `all`, every place of `MANY` in one class. */
  const collected = (most, all) => ({
    status: pick([0, 1, 3]),
    reasons: upTo(2, () => pick(["r1", "r2"])),
    areas: some(2, AREAS, () => ({
      ...some(
        4,
        ["exceptions", "unanswered", "uncompared", "uncharged", "memoryCut"],
        () => 1 + below(2),
      ),
      unparsed: oneIn(2) ? 0 : below(4),
    })),
    set: {
      stalled: oneIn(6) ? 1 : 0,
      uncharged: oneIn(6) ? 2 : 0,
      differences: upTo(most, setDifference),
    },
    coverage: some(2, [...AREAS, "set"], () => ({
      unresolved: upTo(3, () => ({
        place: place(),
        why: pick(["unparsed", "thrown", "stalled", "uncharged"]),
      })),
    })),
    stalls: {
      unread: oneIn(4) ? "no file" : null,
      ...some(6, ["stalled", "candidate", "unknown", "unavailable"], () => 1),
    },
    unread: oneIn(5) ? ["r"] : [],
    facts: some(3, [...AREAS, "set"], () => ({
      without: oneIn(5) ? 1 : 0,
      unread: oneIn(5) ? 1 : 0,
      classes: Object.fromEntries(upTo(3, () => [pick(CLASSES), 1 + below(3)])),
    })),
    aside: oneIn(4)
      ? upTo(2, () => ({
          part: pick(AREAS),
          place: place(),
          mode: "src-on",
          planEqual: oneIn(2),
          asideEqual: oneIn(2),
        }))
      : [],
    newly: some(4, AREAS, () => ({ sources: below(2) })),
    differences: all
      ? MANY.map((each) => ({ area: "copies", place: each }))
      : upTo(most, areaDifference),
    classed: all
      ? { copies: Object.fromEntries(MANY.map((each) => [each, "k1"])) }
      : some(2, [...AREAS, "set"], () =>
          Object.fromEntries(upTo(14, () => [place(), pick(CLASSES)])),
        ),
    attempts: upTo(3, () => ({
      shard: pick(["s1", "s2"]),
      attempts: ["j1", "j2", "j3"].filter(() => oneIn(2)).map((id) => ({ id, stands: oneIn(3) })),
    })),
    ...maybe(6, "leftOut", () => ({
      copies: upTo(2, () => ({ generator: "g.mjs", name: "big", why: "w" })),
    })),
    ...maybe(6, "capped", () => ({
      size: 256,
      apart: { copies: { first: 36, last: 63, of: 64 } },
      daily: {
        copies: [{ generator: "g.mjs", size: 256, check: "publication", sources: 2, runs: 8 }],
      },
    })),
    ...maybe(6, "planVersion", () => pick([null, "the plan's version moved"])),
  });

  const packageLine = () =>
    `package ${pick(LABELS)}: ${pick(MODES)}: ${pick(["answers", "questions"])}`;
  const packagesPart = () => ({
    ...maybe(2, "uncompiled", () => below(2)),
    ...maybe(2, "compiles", () => some(2, LABELS, () => ({ forward: [pick("PSD"), pick("PSD")] }))),
    ...maybe(2, "labelInputs", () =>
      Object.fromEntries(
        LABELS.filter(() => oneIn(2)).map((label) => [`package ${label}`, `i${below(3)}`]),
      ),
    ),
    ...maybe(3, "messages", () => ({
      changes: [],
      packages: [
        {
          package: "package aaa",
          at: [{ change: null, new: { "warning T": 2 }, gone: {}, reworded: {}, ended: [] }],
        },
      ],
      missing: {},
      notByChange: {},
      unlike: [],
    })),
  });
  const evidence = () => ({
    status: pick([0, 1, 3]),
    reasons: upTo(3, () =>
      pick([`packages: differs: ${packageLine()}`, "set: nothing completed", "packages: moved: x"]),
    ),
    notRun: oneIn(4) ? ["set: owed 16 of 17 listed"] : [],
    parts: some(2, ["packages", "set"], (part) => ({
      ...some(2, ["moved", "differences", "asked"], () => upTo(4, packageLine)),
      ...some(4, ["malformed", "unavailable"], () => upTo(2, () => "m")),
      ...(part === "packages" ? packagesPart() : {}),
    })),
    work: oneIn(3) ? ["work: w"] : [],
  });

  /** A batch's reports with no difference and no fault. */
  const clean = () => ({
    batch: { status: 0, reasons: [], coverage: { copies: {}, set: {} }, differences: [] },
    evidence: oneIn(2) ? null : { status: 0, parts: { packages: {} } },
    jobs: [],
  });
  const any = (most, all) => ({
    batch: collected(most, all),
    evidence: oneIn(3) ? null : evidence(),
    jobs: upTo(4, () => ({
      id: pick(["j1", "j2", "j3", "j4"]),
      campaign: pick(["p-areas", "p-set", "p-evidence"]),
      name: pick(["n1", "n2"]),
      state: pick(["done", "failed", "cancelled"]),
      exit: below(2),
      outcome: pick([null, "timeout"]),
    })),
  });
  /** A change's own report, in half the cases with most of the batch's differences too. */
  const ledger = (batch, most, all) => {
    const own = collected(most, all);
    if (oneIn(2)) return own;
    return {
      ...own,
      differences: [...own.differences, ...batch.differences],
      classed: oneIn(3) ? own.classed : batch.classed,
      set: {
        ...own.set,
        differences: [...own.set.differences, ...(batch.set?.differences ?? []).slice(1)],
      },
    };
  };

  return () => {
    const changes = pick([[1], [1, 2], [3, 1, 2]]);
    const most = pick([0, 0, 2, 6, 30]);
    const all = oneIn(6);
    const { batch, evidence: of, jobs } = oneIn(3) ? clean() : any(most, all);
    const given = (n, make) =>
      new Map(changes.filter(() => oneIn(n)).map((pull) => [pull, make(pull)]));
    const ledgers = given(2, () => ledger(batch, most, all));
    const packageLedgers = given(3, evidence);
    return {
      replay: {
        prefix: "p",
        batch: "b",
        main: "m",
        cases: "/c",
        digest: "d",
        evidence: "p-evidence",
      },
      owner: "o",
      changes,
      digest: oneIn(5) ? "other" : "d",
      jobs,
      batch,
      evidence: of,
      ledgers,
      packageLedgers,
      same: changes.filter((pull) => !ledgers.has(pull) && !packageLedgers.has(pull) && oneIn(2)),
      sources: {
        ledger: given(2, () => "o/l"),
        packages: given(2, () => "o/e"),
        notes: given(2, () => "/l.md"),
      },
      unread: { set: oneIn(4) ? ["#1 (x)"] : [], packages: oneIn(4) ? ["#2 (y)"] : [] },
      meant: new Set(
        AREAS.flatMap((area) =>
          (batch.coverage?.[area]?.unresolved ?? [])
            .filter(() => oneIn(3))
            .map((each) => `${area}\t${each.place}`),
        ),
      ),
      ...maybe(3, "folders", () => "the package folders"),
    };
  };
}
