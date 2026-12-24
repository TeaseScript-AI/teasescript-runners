// The comparison of `base-head-play.mjs`, whose header gives what it prints and fails on: per case, each tree's
// record (`{ diagnostics, built, refusal, ways }`, `ways` each way's play) against the case's answer and the other's.
import { WAYS } from "./base-head-play-tree.mjs";

/** The fields of a play the trees' plays are compared by, in this order; `counts` only in a counted case. */
const PLAY_FIELDS = [
  "said",
  "warnings",
  "status",
  "failure",
  "end",
  "buttons",
  "offered",
  "counts",
  "save",
];

/** The lines `play` prints for the cases and the trees' records by case name, and whether a case fails. */
export function comparePlays(cases, base, head) {
  const failures = [];
  const others = [];
  const work = [];
  let moved;
  let differ = 0;
  let failed = 0;
  for (const c of cases) {
    const [x, y] = [base.get(c.name), head.get(c.name)];
    // [fails, way or null, text]
    const found = [...buildDifferences(x, y)];
    if (y.ways !== null) found.push(...answerDifferences(c, y.ways, "head", true));
    if (x.ways !== null) found.push(...answerDifferences(c, x.ways, "base", false));
    if (x.ways !== null && y.ways !== null) {
      for (const way of WAYS) {
        const [a, b, numbers] = savesAlike(x.ways[way], y.ways[way]);
        moved ??= numbers;
        for (const text of fieldChanges(a, b)) found.push([c.want === null, way, text]);
      }
    }
    if (c.count && x.ways !== null && y.ways !== null)
      for (const way of WAYS)
        work.push([way, `${countText(x.ways[way])} → ${countText(y.ways[way])}`, c.name]);
    if (found.length === 0) continue;
    differ += 1;
    if (found.some(([fails]) => fails)) failed += 1;
    for (const [fails, text, ways] of grouped(found))
      (fails ? failures : others).push(`${json(c.name)}${ways}: ${text}`);
  }
  const counted = [...Map.groupBy(work, ([, text, name]) => json([name, text])).values()].map(
    (group) =>
      `${json(group[0][2])} [${group.map(([way]) => way).join(" / ")}]: member-index work ${group[0][1]}`,
  );
  return {
    lines: [
      ...(moved === undefined
        ? []
        : [
            `the generator's number moved, ${moved}: saves are compared without it and their checksum`,
          ]),
      ...failures,
      ...others,
      ...counted,
      `${differ} of ${cases.length} cases differ or miss their answer, ${failed} fail`,
    ],
    failed: failed > 0,
  };
}

/** What a save's text (`save-envelope.ts`) holds before its generator's number, and that number. */
const GENERATOR =
  /^(\{"format":"teasescript-save","version":\d+,"code":\{"plan":"[^"]*","generator":)(\d+)/u;
const CHECKSUM = /,"checksum":"sha256:[0-9a-f]{64}"\}$/u;

/**
 * The plays `a` and `b` of two trees; where their saves name two generators, without that number and the checksum taken
 * over it, and with `N → M`, the two numbers: every save moves with it, whatever the change does.
 */
function savesAlike(a, b) {
  const numbers = [a, b].map(({ save }) => GENERATOR.exec(save ?? "")?.[2]);
  if (numbers.includes(undefined) || numbers[0] === numbers[1]) return [a, b, undefined];
  const without = ({ save, ...play }) => ({
    ...play,
    save: save.replace(GENERATOR, "$1N").replace(CHECKSUM, ""),
  });
  return [without(a), without(b), numbers.join(" → ")];
}

/** Each [fails, text, ways] of `found`, one per text, with the ways that give it as ` [plain / forked]`. */
function grouped(found) {
  return [...Map.groupBy(found, ([fails, , text]) => json([fails, text])).values()].map((group) => {
    const ways = group.map(([, way]) => way).filter((way) => way !== null);
    return [group[0][0], group[0][2], ways.length === 0 ? "" : ` [${ways.join(" / ")}]`];
  });
}

/** What differs in building the case: a tree that does not build it; of two builds, each diagnostic lost or added. */
function* buildDifferences(x, y) {
  if (x.built && !y.built) yield [true, null, `the head does not build it: ${notBuilt(y)}`];
  if (!x.built && !y.built) yield [true, null, `neither tree builds it; head: ${notBuilt(y)}`];
  if (!x.built && y.built) yield [false, null, `only the head builds it; base: ${notBuilt(x)}`];
  if (!x.built || !y.built) return;
  // (as a multiset: a diagnostic given once more or once less is lost or added)
  const [a, b] = [x.diagnostics, y.diagnostics].map((list) => Map.groupBy(list, diagnosticText));
  for (const text of new Set([...a.keys(), ...b.keys()])) {
    const more = (b.get(text)?.length ?? 0) - (a.get(text)?.length ?? 0);
    for (let n = 0; n < Math.abs(more); n += 1)
      yield [false, null, `${more < 0 ? "-" : "+"} diagnostic ${text}`];
  }
}

const diagnosticText = (d) => `${d.severity} ${d.code} ${d.at} «${d.message}»`;

/** Why a tree's record holds no build: its errors' texts, or the generator's or the build load's refusal. */
export function notBuilt(record) {
  if (record.refusal !== null) return record.refusal;
  const errors = record.diagnostics.filter((d) => d.severity === "error");
  return errors.length === 0 ? "no plan" : errors.map(diagnosticText).join("; ");
}

/**
 * Where a play misses the case's answer, threw or ended early, a failure at the head (`head`); there also where a
 * restored or forked play differs from the plain one, its save and member-index work apart.
 */
function* answerDifferences(c, ways, side, head) {
  for (const way of WAYS) {
    const p = ways[way];
    if (p.threw !== undefined) yield [head, way, `the ${side}'s play threw: ${p.threw}`];
    else {
      if (p.end !== null) yield [head, way, `the ${side}'s play ended at ${p.end}`];
      const missed = missedAnswer(c, p);
      if (missed !== null) yield [head, way, `the ${side} misses the answer: ${missed}`];
    }
    if (head && way !== "plain")
      for (const text of fieldChanges(ways.plain, p, ["save", "counts"]))
        yield [true, way, `the head's play differs from its plain play: ${text}`];
  }
}

/** How a play misses the case's `want` and `wantFailure`, or `null`. */
function missedAnswer(c, p) {
  const missed = [];
  if (c.want !== null && json(p.said) !== json(c.want))
    missed.push(`said ${json(p.said)}, want ${json(c.want)}`);
  const code = p.failure?.code ?? null;
  const want = c.wantFailure ?? null;
  if (want === "any" ? code === null : code !== want)
    missed.push(
      `ends ${endText(p)}, want ${want === null ? "no failure" : want === "any" ? "a failure" : want}`,
    );
  return missed.length === 0 ? null : missed.join("; ");
}

const endText = (p) =>
  p.failure === null ? p.status : `${p.status} ${p.failure.code}: ${p.failure.message}`;

/**
 * Each play field that differs between `a` and `b`, but those `skip` names: of a list, its first differing entry;
 * of the save, its first differing character with the text around it; a play that threw as its text.
 */
function fieldChanges(a, b, skip = []) {
  if (a.threw !== undefined || b.threw !== undefined)
    return json(a.threw) === json(b.threw)
      ? []
      : [`threw ${json(a.threw) ?? "no"} → ${json(b.threw) ?? "no"}`];
  const changes = [];
  for (const field of PLAY_FIELDS) {
    if (skip.includes(field)) continue;
    const [x, y] = [a[field], b[field]];
    if (json(x) === json(y)) continue;
    if (field === "save") changes.push(`save ${textChange(x, y)}`);
    else if (field === "counts")
      changes.push(
        `member-index work ${countText(a)} → ${countText(b)}, key ${entryChange(x.keys, y.keys)}`,
      );
    else if (Array.isArray(x) && Array.isArray(y)) changes.push(`${field} ${entryChange(x, y)}`);
    else changes.push(`${field} ${json(x) ?? "none"} → ${json(y) ?? "none"}`);
  }
  return changes;
}

/** Two lists' first differing entry, as `N <base's> → <head's>`, `none` past a list's end. */
function entryChange(x, y) {
  const first = x.findIndex((entry, index) => json(entry) !== json(y[index]));
  const at = first === -1 ? x.length : first;
  return `${at + 1} ${json(x[at]) ?? "none"} → ${json(y[at]) ?? "none"}`;
}

/** Where two texts first differ: `at character N «…» → «…»`, 30 characters on either side. */
function textChange(x, y) {
  let at = 0;
  while (at < x.length && x[at] === y[at]) at += 1;
  const around = (text) => json(text.slice(Math.max(0, at - 30), at + 30));
  return `at character ${at + 1} ${around(x)} → ${around(y)}`;
}

/** A counted play's member-index work: its counts, and its number of keys found or added. */
function countText(p) {
  if (p.counts === undefined) return p.threw === undefined ? "none" : "threw";
  const { find, add, has, keys } = p.counts;
  return `find ${find}, add ${add}, has ${has}, ${keys.length} keys`;
}

const json = (value) => JSON.stringify(value);
