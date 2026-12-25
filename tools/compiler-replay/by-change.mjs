// `apart <prefix> --owner <owner> --by-change …` (Q-749): at which change of a landing's stack each differing source
// moves. The changes are the first-parent commits between the replay's base and head, as `integration.mjs assemble`
// stacks them (a branch's own commits, for the replay of one change), each named by the `(#N)` its title ends in.
//
// It makes the sources that `apart` selects, with the runs `apart` makes of them, on the base and on every change: one
// queue job each, of `changes-<prefix>`, on that commit's built tree (`apart-compile.mjs`, a hash of each part). It
// tries every change instead of halving: a tree is built in about a minute and a source compiled in a fraction of a second,
// while each step of a halving waits for its place in the queue (45 minutes on 2026-12-24), and would not see a source
// that moves twice.
//
// It prints per change how many sources move there, by part of the replay, by what moves (`apart`'s names; `diagnostics`
// only where the errors and warnings stay; a run that ends otherwise, as `declined → errors`, under `outcome`, its new
// errors not counted) and by how their runs end; then the sources that move at more than one change, by those changes,
// and those that move at none. `--json` has each source's moves. The plan's version field is left out. A set source is
// compared in its route alone, as the replay has it. One run stands for the modes that the replay recorded alike on
// both ends, as in `apart`: whether they move at one change is not checked.
//
// Where a change has no result, a move is laid at it, the next or both, `#A and/or #B`; before the first result none is
// seen. The first line counts the sources not made everywhere apart. Its jobs can outlast the one wait: the `--jobs`
// command it prints first reads them all once they have ended.
//
// Exit 0 where each source moves at one change or more and each was made everywhere, whole; 1 where one was not or moves
// at none, or threw on one tree alone in the replay; 2 on a usage error; 3 where a job did not end, or not well, or a
// part of the replay did not run whole.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { queueBatch } from "./base-records.mjs";
import { Usage, git, inTemporaryFolder, printDry } from "./common.mjs";
import { lines } from "./results.mjs";

/** The most sources: 592 took 73 seconds of processor time a change, of 26 (2026-12-24). */
const MOST = 3000;
/** The sources of one process, and how many a line names. */
const [AT_ONCE, NAMED] = [50, 12];

/** The changes between `base` and `head`, each `{ commit, name }`: its pull request's number, its commit, or both where several have one number. */
export function changesOf({ base, head }) {
  const log = git("log", "--first-parent", "--reverse", "--format=%H %P\t%s", `${base}..${head}`);
  const changes = log.split("\n").map((line) => {
    const [commits, title] = line.split("\t");
    const [commit, parent] = commits.split(" ");
    return { commit, parent, number: /\((#\d+)\)$/u.exec(title)?.[1] };
  });
  if (changes[0].parent !== base)
    throw new Usage(`--by-change: ${base} is not the commit that the changes of ${head} stand on`);
  return changes.map(({ commit, number }) => {
    const alone = changes.filter((each) => each.number === number).length === 1;
    const name = [number, ...(number && alone ? [] : [commit.slice(0, 10)])];
    return { commit, name: name.filter(Boolean).join(" ") };
  });
}

/** Queues one job for the base and each change: their ids, in that order, or null where `dry` only prints them. */
export function queuedByChange(campaign, commits, sources, text, { dry, submissions }) {
  if (sources.length > MOST)
    throw new Usage(
      `--by-change: ${sources.length} sources, over ${MOST}: choose by --part, --class or --sources`,
    );
  return inTemporaryFolder((folder) => {
    const file = path.join(folder, "sources.jsonl");
    writeFileSync(file, text);
    const jobs = commits.flatMap((cut, k) =>
      submissions(campaign, { cut }, sources, file, sources.length, AT_ONCE).map(
        ([option, , ...rest]) => [option, `change-${k}of${commits.length - 1}`, ...rest],
      ),
    );
    if (dry) {
      printDry(jobs);
      return null;
    }
    return queueBatch(jobs, (said) => process.stderr.write(said));
  });
}

export const word = (outcome) => outcome.split(":", 1)[0];

/** What moves between a source's runs on two trees: the parts, and how the runs that end otherwise ended. */
function movedIn(before, after) {
  const [parts, ends] = [new Set(), new Set()];
  for (const [i, was] of before.entries()) {
    const is = after[i];
    if (was.outcome !== is.outcome) {
      parts.add("outcome");
      ends.add(`${word(was.outcome)} → ${word(is.outcome)}`);
    }
    for (const name of Object.keys(was.parts))
      if (name in is.parts && was.parts[name] !== is.parts[name]) parts.add(name);
  }
  if (parts.has("errors and warnings")) parts.delete("diagnostics");
  return { parts: [...parts], ends: [...ends] };
}

/**
 * Each source's moves, `{ part, place, moves, missing, unasked }`: `rows` holds the lines of each tree's job, by source,
 * the base's first, undefined for a job without any. `missing` names the changes (or `base`) with no result of it, and
 * the first with one where the base has none, as a move there is not seen; `unasked` those not compared whole.
 */
export function movesOf(changes, sources, rows) {
  const names = ["base", ...changes.map(({ name }) => name)];
  return sources.map(({ part, place }) => {
    const at = rows.map((made) => made?.get(JSON.stringify([part, place]))?.runs);
    const [moves, missing, unasked] = [[], [], []];
    let last = -1;
    for (const [k, runs] of at.entries()) {
      if (runs === undefined || (last === -1 && k > 0)) missing.push(names[k]);
      if (runs === undefined) continue;
      if (runs.some((run) => run.unasked !== undefined)) unasked.push(names[k]);
      const moved = last === -1 ? { parts: [] } : movedIn(at[last], runs);
      if (moved.parts.length > 0)
        moves.push({ change: names.slice(last + 1, k + 1).join(" and/or "), ...moved });
      last = k;
    }
    return { part, place, moves, missing, unasked };
  });
}

/** `values` counted, the most first: `a 3, b 1`. */
export function counted(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts]
    .sort(([, a], [, b]) => b - a)
    .map(([value, n]) => `${value} ${n}`)
    .join(", ");
}

const some = (rows) =>
  rows
    .slice(0, NAMED)
    .map(({ part, place }) => `\n  ${part} ${place}`)
    .join("") + (rows.length > NAMED ? `\n  and ${rows.length - NAMED} more (--json has all)` : "");

/** Those of `rows` that move at one change, at more and at none. */
const byMoves = (rows) =>
  [1, 2, 0].map((n) => rows.filter(({ moves }) => Math.min(moves.length, 2) === n));

/** What `rows` (`movesOf`) say, as lines; `absent` names the changes (or `base`) whose job gave no result. */
export function linesByChange(prefix, changes, rows, absent) {
  const [whole, partly] = [true, false].map((all) =>
    rows.filter(({ missing }) => (missing.length === 0) === all),
  );
  const [one, more, none] = byMoves(whole);
  const seen = byMoves(partly).map((of) => of.length);
  const by = Map.groupBy(
    rows.flatMap(({ part, moves }) => moves.map((move) => ({ part, ...move }))),
    ({ change }) => change,
  );
  const order = (change) => changes.findIndex(({ name }) => change.endsWith(name));
  const twice = Map.groupBy(byMoves(rows)[1], ({ moves }) =>
    moves.map(({ change }) => change).join(", then "),
  );
  const own = rows.map(({ missing, ...row }) => {
    return { ...row, missing: missing.filter((name) => !absent.includes(name)) };
  });
  const unmade = absent.includes("base") ? [] : own.filter(({ missing }) => missing.length > 0);
  const unasked = rows.filter((row) => row.unasked.length > 0);
  return [
    `${rows.length} sources of ${prefix} at its ${changes.length} changes: ${one.length} move at one, ${more.length} at more than one, ${none.length} at none` +
      (partly.length > 0
        ? `; NOT MADE EVERYWHERE ${partly.length}: seen to move once ${seen[0]}, more than once ${seen[1]}, not at all ${seen[2]}`
        : ""),
    ...(absent.length > 0
      ? [
          `NO RESULT of ${absent.join(", ")}: their jobs have not ended, or not well` +
            (absent.includes("base")
              ? "; without the base, no move is seen up to the first result"
              : ""),
        ]
      : []),
    ...[...by]
      .sort(([a], [b]) => order(a) - order(b))
      .map(([change, moves]) => {
        const ends = counted(moves.flatMap((move) => move.ends));
        return (
          `${change}: ${moves.length} (${counted(moves.map(({ part }) => part))}): ` +
          `${counted(moves.flatMap(({ parts }) => parts))}${ends === "" ? "" : `; ${ends}`}`
        );
      }),
    ...[...twice].map(([changed, of]) => `MORE THAN ONCE: at ${changed}: ${of.length}:${some(of)}`),
    ...(none.length > 0 ? [`AT NONE: ${none.length}:${some(none)}`] : []),
    ...(unmade.length > 0
      ? [
          `NOT MADE in a job that ended: ${unmade.length} (${counted(unmade.flatMap(({ missing }) => missing))}):${some(unmade)}`,
        ]
      : []),
    ...(unasked.length > 0
      ? [
          `NOT COMPARED WHOLE, nodes unanswered: ${unasked.length} (${counted(unasked.flatMap((row) => row.unasked))}):${some(unasked)}`,
        ]
      : []),
  ];
}

/** The lines of a job's file, by source: those of a source whose process failed left out. */
export const madeIn = (job) =>
  job === undefined
    ? undefined
    : new Map(
        lines(path.join(job.out, "apart.jsonl"))
          .filter(({ failed }) => failed === undefined)
          .map((row) => [JSON.stringify([row.part, row.place]), row]),
      );
