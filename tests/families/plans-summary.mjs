// The plans comparison's `summary` (`node tests/families/plans.mjs summary <records>...`), as `plans.mjs`'s header
// states it.
import { decode, partsApart } from "./frames.mjs";

/** The parts that make a publication: what a compile emits, as against what it asks and charges. */
const OUTPUT = new Set(["plan", "diagnostics", "error"]);

/**
 * A difference's one class, by precedence: `publication` where the output differs (whatever else does), else
 * `questions`, else `work`.
 */
export function classOf(parts) {
  if (parts.some((part) => OUTPUT.has(part))) return "publication";
  return parts.includes("questions") ? "questions" : "work";
}

/**
 * A demand row as #2341 reads it: its parts apart, its class, and for each tree the parts in which its compile at the
 * allowance differs from that tree's own unstopped compile in the mode (`natural`), so that which tree the allowance
 * stops, by its output, is a fact of the record: `base`, `head`, `both` or `neither`.
 */
function demandRow(d, natural) {
  const parts = partsApart(d.base, d.head);
  const own = { base: partsApart(natural.base, d.base), head: partsApart(natural.head, d.head) };
  const stops = (side) => own[side].some((part) => OUTPUT.has(part));
  const stopped =
    stops("base") && stops("head")
      ? "both"
      : stops("base")
        ? "base"
        : stops("head")
          ? "head"
          : "neither";
  return { parts, kind: classOf(parts), own, stopped };
}

/**
 * What differs between two trees' settled stops (`stops.base`, `stops.head`, #2340) by phase: `added` on the head
 * alone, `removed` on the base alone, `moved` on both at other allowances, each with both trees' allowances there,
 * ascending (a null last). Known limit: a stop changing phase over overlapping allowances reads as removed and added.
 */
function stopMoves({ base, head }) {
  const byPhase = (list) => {
    const phases = new Map();
    for (const stop of list) {
      if (!phases.has(stop.phase)) phases.set(stop.phase, []);
      phases.get(stop.phase).push(stop.allowance);
    }
    for (const allowances of phases.values())
      allowances.sort((x, y) => (x === null) - (y === null) || x - y);
    return phases;
  };
  const [b, h] = [byPhase(base), byPhase(head)];
  return [...new Set([...b.keys(), ...h.keys()])].flatMap((phase) => {
    const [was, is] = [b.get(phase) ?? [], h.get(phase) ?? []];
    if (JSON.stringify(was) === JSON.stringify(is)) return [];
    const kind = was.length === 0 ? "added" : is.length === 0 ? "removed" : "moved";
    return [{ phase, kind, base: was, head: is }];
  });
}

/** Allowances in the list's order as runs, each increasing by exactly 1 (`5..7, 9`, `0.5..2.5`), or `none`. */
const runsOf = (allowances) => {
  const runs = [];
  for (const allowance of allowances) {
    const last = runs.at(-1);
    if (last !== undefined && allowance === last[1] + 1) last[1] = allowance;
    else runs.push([allowance, allowance]);
  }
  return runs.length === 0
    ? "none"
    : runs.map(([low, high]) => (low === high ? `${low}` : `${low}..${high}`)).join(", ");
};

/** The records' classification (`summary`): one line per set, then each difference, stall and safety net reached. */
export function summarize(files, limit) {
  const sets = new Map();
  const listed = [];
  const bump = (set, key) => {
    if (!sets.has(set))
      sets.set(set, {
        sources: 0,
        modes: 0,
        identical: 0,
        workOnly: 0,
        workLower: 0,
        workHigher: 0,
        questions: 0,
        publication: 0,
        demand: 0,
        demandPublication: 0,
        demandQuestions: 0,
        demandWork: 0,
        demandStopsBase: 0,
        demandStopsHead: 0,
        demandStopsBoth: 0,
        demandStopsNeither: 0,
        stopSet: 0,
        stopsAdded: 0,
        stopsRemoved: 0,
        stopsMoved: 0,
        stopsUnavailable: 0,
        stoppedCompile: 0,
        analysisApart: 0,
        stalled: 0,
        uncharged: 0,
      });
    sets.get(set)[key] += 1;
  };
  const rows = [];
  for (const file of files) {
    const read = decode(file, "set");
    if (read.fault !== undefined) {
      process.stderr.write(`plans.mjs summary: ${read.why} (${read.fault})\n`);
      process.exit(2);
    }
    for (const row of read.rows) rows.push(row);
  }
  for (const r of rows) {
    bump(r.set, "sources");
    if (r.stalled !== undefined || r.uncharged !== undefined) {
      const kind = r.stalled !== undefined ? "stalled" : "uncharged";
      bump(r.set, kind);
      listed.push(`${r.set} ${r.name}: ${kind} (${r[kind]}, ${JSON.stringify(r.run)})`);
      continue;
    }
    for (const m of r.modes) {
      bump(r.set, "modes");
      const { base: b, head: h } = m;
      const at = `${r.set} ${r.name} mode ${JSON.stringify(m.mode)}`;
      const kind = m.same ? "identical" : classOf(partsApart(b, h));
      if (kind === "identical") bump(r.set, "identical");
      else if (kind === "questions") {
        bump(r.set, "questions");
        listed.push(
          `${at}: questions ${b.questions} → ${h.questions}, units ${b.units} → ${h.units}`,
        );
      } else if (kind === "work") {
        bump(r.set, "workOnly");
        bump(r.set, h.units < b.units ? "workLower" : "workHigher");
        listed.push(`${at}: work ${b.units} → ${h.units}`);
      } else {
        bump(r.set, "publication");
        const sign = (x, y) => (x === y ? "=" : "≠");
        listed.push(
          `${at}: PUBLICATION plan ${sign(b.plan, h.plan)} diagnostics ${sign(b.diagnostics, h.diagnostics)} ` +
            `error ${b.error} → ${h.error}, units ${b.units} → ${h.units}`,
        );
      }
      const list = (parts) => parts.join(", ") || "none";
      for (const d of m.demands ?? []) {
        bump(r.set, "demand");
        const row = demandRow(d, m);
        bump(r.set, `demand${row.kind[0].toUpperCase()}${row.kind.slice(1)}`);
        bump(r.set, `demandStops${row.stopped[0].toUpperCase()}${row.stopped.slice(1)}`);
        const error = row.parts?.includes("error")
          ? `, error ${d.base.error} → ${d.head.error}`
          : "";
        listed.push(
          `${at}: at demand allowance ${d.demand} apart (${row.kind}): ${list(row.parts)}${error}; ` +
            `stops ${row.stopped} (against its own unstopped compile, base: ${list(row.own.base)}, head: ` +
            `${list(row.own.head)}); checks ${b.checks}/${d.base.checks} → ${h.checks}/${d.head.checks} ` +
            `(unstopped/at the allowance), units ${d.base.units} → ${d.head.units}`,
        );
      }
      if (m.stops?.unavailable !== undefined) {
        bump(r.set, "stopsUnavailable");
        listed.push(`${at}: stop set unavailable (${m.stops.unavailable})`);
      } else if (m.stops !== undefined) {
        if (!m.stops.sameSet) {
          bump(r.set, "stopSet");
          listed.push(`${at}: STOP SET apart (main ${m.stops.count} stops)`);
          const moves = stopMoves(m.stops);
          if (moves.length === 0) {
            bump(r.set, "stopsUnavailable");
            listed.push(
              `${at}: which stops moved is unavailable (the lists differ, no phase does)`,
            );
          }
          for (const move of moves) {
            bump(r.set, `stops${move.kind[0].toUpperCase()}${move.kind.slice(1)}`);
            listed.push(
              `${at}: stop phase ${JSON.stringify(move.phase)} ${move.kind}: base ${runsOf(move.base)} ` +
                `(${move.base.length}), head ${runsOf(move.head)} (${move.head.length})`,
            );
          }
        }
        for (const d of m.stops.differ) {
          bump(r.set, "stoppedCompile");
          listed.push(
            `${at}: stopped compile at ${d.allowance} (${d.phase}) apart: ${list(partsApart(d.base, d.head))}`,
          );
        }
      }
      if (m.questions !== undefined && m.questions.analysis !== m.questions.analysisHead) {
        bump(r.set, "analysisApart");
        listed.push(`${at}: analysis units ${m.questions.analysis} → ${m.questions.analysisHead}`);
      }
      for (const d of m.questions?.differ ?? []) {
        bump(r.set, "stoppedCompile");
        listed.push(
          `${at}: questions-phase compile at ${d.allowance} apart: ${list(partsApart(d.base, d.head))}`,
        );
      }
    }
  }
  for (const [set, counts] of sets) console.log(JSON.stringify({ set, ...counts }));
  for (const line of listed.slice(0, limit)) console.log(line);
  if (listed.length > limit) console.log(`… ${listed.length - limit} more`);
}
