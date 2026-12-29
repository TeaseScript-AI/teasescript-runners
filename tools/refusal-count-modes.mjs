// The comparison of `tools/refusal-count.mjs compare --modes` (its header gives the rows' `modes` and what the
// comparison counts): every owed package in every owed mode, each side's answer or why it has none, counted by fixed
// categories alone (answers, the route's sentences, diagnostic severities and codes, check fields), and the pairs
// whose work moved beyond a factor, each package by `hashOf` its name.
import { createHash } from "node:crypto";

/** A package as printed without `--names`: the first 12 hex digits of its name's SHA-256. */
export const hashOf = (name) => createHash("sha256").update(name).digest("hex").slice(0, 12);

/** `--work-factor`'s value as a number above 1, else `null`. */
export const workFactorOf = (text) => {
  const factor = Number(text);
  return text !== "" && Number.isFinite(factor) && factor > 1 ? factor : null;
};

/** A package's digest: the compile's options, and its files' paths and texts in their order. */
export const packageDigest = (files, options) =>
  createHash("sha256")
    .update(JSON.stringify([options, files.map(({ path, source }) => [path, source])]))
    .digest("hex");

/** A refusal's sentence: the route's words, each quoted name replaced by `(name)`. */
export const sentence = (what) => what.replace(/'[^']*'/g, "(name)");

/** A text with each run of white space one space, as `warningSentence` compares a message with the sources. */
export const oneSpaced = (text) => text.replaceAll(/\s+/gu, " ");

/**
 * A warning's first sentence, each quoted part `(name)`, each number `N`. A quoted part is source text (`sources`, each
 * `oneSpaced`) and may hold quotes: an odd one stays unpaired in the message, and words between two stand between quotes
 * in a source too. There, or where a file is named, no words are shown; judged before the cut at a period, which such a
 * text may hold.
 */
export function warningSentence(message, sources) {
  const masked = oneSpaced(message).replaceAll(/(?<=^|[ (])'[^']*'(?=$|[ .,:;)])/gu, "\0");
  const [first] = masked.split(". ");
  const hidden =
    /\.tease|(?<![a-z])'|'(?![a-z])/iu.test(masked) ||
    /["`]/u.test(first) ||
    masked
      .split("\0")
      .slice(1, -1)
      .some((words) => sources.some((source) => source.includes(`'${words}'`)));
  return hidden
    ? "(its words hold package text)"
    : first.replace(/\.$/u, "").replaceAll(/\d+/gu, "N").replaceAll("\0", "(name)");
}

/** A value as JSON with each object's keys sorted, so that two records alike but for key order are one text. */
const canonical = (value) =>
  JSON.stringify(value, (_, each) =>
    each !== null && typeof each === "object" && !Array.isArray(each)
      ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : 1)))
      : each,
  );

const ANSWERED = new Set(["plan", "errors"]);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isOffset = (value) => Number.isInteger(value) && value >= 0;
/**
 * The forms of the categories `compare` prints: a severity, a diagnostic's code, a check's field. Each field a check
 * here reads is of its JSON type before it is tested or used as a key, which would read another value as text (#7095).
 */
const SEVERITIES = new Set(["error", "warning", "info"]);
const CODE = /^TS[A-Z]\d{3}$/;
const FIELD = /^[A-Za-z]+(\.[A-Za-z]+)?$/;
const isText = (value, form) => typeof value === "string" && form.test(value);
const isDiagnostics = (list) =>
  Array.isArray(list) &&
  list.every(
    (each) =>
      isObject(each) &&
      SEVERITIES.has(each.severity) &&
      isText(each.code, CODE) &&
      typeof each.path === "string" &&
      isOffset(each.start) &&
      isOffset(each.end),
  );
const isPlan = (plan) =>
  isObject(plan) &&
  typeof plan.hash === "string" &&
  Array.isArray(plan.checks) &&
  plan.checks.every((check) => isObject(check) && isText(check.field, FIELD));
const isRefusal = (refusal) =>
  isObject(refusal) &&
  typeof refusal.what === "string" &&
  refusal.sentence === sentence(refusal.what) &&
  (refusal.stage === "syntax" || refusal.stage === "answers") &&
  typeof refusal.path === "string" &&
  isOffset(refusal.start) &&
  isOffset(refusal.end);
/** The answers a mode records, each with the fields the comparison reads; any other value is malformed. */
const ANSWERS = {
  plan: (answer) => isDiagnostics(answer.diagnostics) && isPlan(answer.plan),
  errors: (answer) => isDiagnostics(answer.diagnostics) && answer.plan === undefined,
  refused: (answer) => isRefusal(answer.refusal),
  limit: (answer) => isDiagnostics(answer.diagnostics),
  "internal error": (answer) => typeof answer.cause === "string",
};

/** Whether `answer` is of an answer's shape (`ANSWERS`). */
const wellFormed = (answer) =>
  isObject(answer) &&
  typeof answer.answer === "string" &&
  Object.hasOwn(ANSWERS, answer.answer) &&
  ANSWERS[answer.answer](answer);

/**
 * The sites a mode's answer names, each `[path, start, what]`: a refusal's, by its sentence, else each diagnostic's,
 * by severity and code (an internal error's where they are of their shape); `null` for a malformed answer.
 */
export function answerSites(answer) {
  if (!wellFormed(answer)) return null;
  if (answer.answer === "refused")
    return [[answer.refusal.path, answer.refusal.start, `refused: ${answer.refusal.sentence}`]];
  if (!isDiagnostics(answer.diagnostics)) return [];
  return answer.diagnostics.map((one) => [one.path, one.start, `${one.severity} ${one.code}`]);
}

/** One side's state of a package in a mode: its answer, or why it has none (`no row`, a cut, …). */
function stateOf(row, digest, mode) {
  if (row === undefined) return { state: "no row" };
  if (row.modes === null || typeof row.modes !== "object") return { state: "no mode" };
  if (row.digest !== digest) return { state: "input apart" };
  if (!Object.hasOwn(row.modes, mode))
    return {
      state:
        row.modesCut === undefined ? "no mode" : row.modesCut === "deadline" ? "deadline" : "crash",
    };
  const answer = row.modes[mode];
  return wellFormed(answer) ? { state: answer.answer, answer } : { state: "malformed" };
}

const add = (map, key, n = 1) => (map[key] = (map[key] ?? 0) + n);

const isUnits = (value) => Number.isInteger(value) && value >= 0;

/**
 * How many times one side's work is the other's, the larger over the smaller: `Infinity` from 0, `NaN` for 0 and 0. A
 * quotient of two integers, so that a factor's decimal (1.14) compares as written, where a product rounds below it.
 */
const ratioOf = ({ base, head }) => Math.max(base, head) / Math.min(base, head);

/** A pair's work where both sides answered: counted unmeasured where a side has none, listed past the factor. */
function workApart(work, hash, mode, base, head) {
  if (!isUnits(base) || !isUnits(head)) {
    work.unmeasured += 1;
    return;
  }
  work.measured += 1;
  if (ratioOf({ base, head }) > work.factor) work.beyond.push({ package: hash, mode, base, head });
}

/** The diagnostics apart at each site, where both sides answered. */
function sitesApart(counts, base, head) {
  const at = (answer) => {
    const sites = new Map();
    for (const { severity, code, path, start, end } of answer.diagnostics) {
      const site = JSON.stringify([path, start, end]);
      if (!sites.has(site)) sites.set(site, []);
      sites.get(site).push(`${severity} ${code}`);
    }
    return sites;
  };
  const [before, after] = [at(base), at(head)];
  for (const site of new Set([...before.keys(), ...after.keys()])) {
    const [was, is] = [before.get(site) ?? [], after.get(site) ?? []].map((each) => each.sort());
    if (was.join() === is.join()) continue;
    add(counts.sites, `${was.join(", ") || "none"} → ${is.join(", ") || "none"}`);
    const has = (list, severity) => list.some((each) => each.startsWith(`${severity} `));
    if (has(was, "warning") && !has(was, "error") && has(is, "error")) counts.warningToError += 1;
  }
}

/** The checks one plan has more of than the other, by field, where both sides planned. */
function checksApart(counts, base, head) {
  const bag = (answer) => {
    const checks = new Map();
    for (const check of answer.plan.checks) {
      const key = canonical(check);
      checks.set(key, { field: check.field, n: (checks.get(key)?.n ?? 0) + 1 });
    }
    return checks;
  };
  const [before, after] = [bag(base), bag(head)];
  let apart = false;
  for (const [side, from, to] of [
    ["lost", before, after],
    ["gained", after, before],
  ])
    for (const [key, { field, n }] of from) {
      const more = n - (to.get(key)?.n ?? 0);
      if (more <= 0) continue;
      apart = true;
      add(counts.checks, `${side} | ${field}`, more);
    }
  if (!apart && base.plan.hash !== head.plan.hash) add(counts.checks, "plan apart, checks alike");
}

/**
 * Every pair of the owed packages (`manifest`, each name to its digest) and `owed` modes: its transition from the
 * base's state to the head's, for an answer apart, what moved, and where both answered, whether the work moved past
 * `factor`, each package there by its `hash` of its name; and `unreached`, the pairs of answers neither of which reached
 * the analysis, there only where there are any: a transition of its own, neither alike nor apart, its work not compared.
 */
export function compareModes(base, head, manifest, owed, factor, hash = hashOf) {
  const counts = {
    packages: manifest.size,
    modes: owed.length,
    pairs: 0,
    undecided: 0,
    foreign: {},
    transitions: {},
    answeredToRefused: {},
    refusedToAnswered: {},
    refusedToRefused: {},
    sites: {},
    warningToError: 0,
    checks: {},
    work: { factor, measured: 0, unmeasured: 0, beyond: [] },
  };
  const sides = [base, head].map((rows) => new Map(rows.map((row) => [row.name, row])));
  for (const [side, rows] of [
    ["base", base],
    ["head", head],
  ])
    counts.foreign[side] = rows.filter((row) => !manifest.has(row.name)).length;
  for (const [name, digest] of manifest)
    for (const mode of owed) {
      const [was, is] = sides.map((rows) => stateOf(rows.get(name), digest, mode));
      counts.pairs += 1;
      const transition = `${was.state} → ${is.state}`;
      if (was.answer === undefined || is.answer === undefined) {
        counts.undecided += 1;
        add(counts.transitions, transition);
        continue;
      }
      const alike = canonical(was.answer) === canonical(is.answer);
      if (was.answer.reached === false && is.answer.reached === false) {
        counts.unreached = (counts.unreached ?? 0) + 1;
        add(counts.transitions, `${transition}, analysed on neither side`);
        continue;
      }
      workApart(
        counts.work,
        hash(name),
        mode,
        sides[0].get(name).work?.[mode],
        sides[1].get(name).work?.[mode],
      );
      add(
        counts.transitions,
        was.state === is.state ? `${transition}, ${alike ? "alike" : "apart"}` : transition,
      );
      if (alike) continue;
      if (ANSWERED.has(was.state) && is.state === "refused")
        add(counts.answeredToRefused, is.answer.refusal.sentence);
      if (was.state === "refused" && ANSWERED.has(is.state))
        add(counts.refusedToAnswered, `${was.answer.refusal.sentence} → ${is.state}`);
      if (was.state === "refused" && is.state === "refused")
        add(
          counts.refusedToRefused,
          `${was.answer.refusal.sentence} → ${is.answer.refusal.sentence}`,
        );
      if (ANSWERED.has(was.state) && ANSWERED.has(is.state)) {
        sitesApart(counts, was.answer, is.answer);
        if (was.state === "plan" && is.state === "plan") checksApart(counts, was.answer, is.answer);
      }
    }
  counts.work.beyond.sort(
    (a, b) =>
      ratioOf(b) - ratioOf(a) ||
      (a.package < b.package ? -1 : a.package > b.package ? 1 : a.mode < b.mode ? -1 : 1),
  );
  return counts;
}

/** The comparison's counts as `compare` prints them: a table per part, then one JSON line. */
export function printModes(counts) {
  console.log(
    `\n## modes: ${counts.packages} packages × ${counts.modes} modes = ${counts.pairs} pairs, ${counts.undecided} undecided; rows of no package of the folder: base ${counts.foreign.base}, head ${counts.foreign.head}`,
  );
  const parts = [
    ["every pair, by the base's and the head's answer", counts.transitions],
    ["answered to refused, by the head's sentence", counts.answeredToRefused],
    ["refused to answered, by the base's sentence and the head's answer", counts.refusedToAnswered],
    ["refused to refused, apart, by the base's and the head's sentence", counts.refusedToRefused],
    [
      `sites whose diagnostics differ where both answered (warning to error: ${counts.warningToError})`,
      counts.sites,
    ],
    ["checks apart where both planned, by field", counts.checks],
  ];
  for (const [title, map] of parts) {
    console.log(`\n### ${title}: count | what`);
    for (const [key, n] of Object.entries(map).sort(
      (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
    ))
      console.log(`${String(n).padStart(6)} | ${key}`);
  }
  const { factor, measured, unmeasured, beyond } = counts.work;
  console.log(
    `\n### work, the most units one analysis of the mode's compile charged, where both sides answered: ${measured} pairs measured, ${unmeasured} with a side unmeasured; past ×${factor} either way: package (hash) | mode | base → head | head ÷ base`,
  );
  for (const { package: hash, mode, base, head } of beyond)
    console.log(
      `${hash} | ${mode} | ${base} → ${head} | ${base === 0 ? "from 0" : `×${(head / base).toFixed(2)}`}`,
    );
  console.log(JSON.stringify({ modes: counts }));
}
