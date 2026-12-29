// long-comment -- the contract of `probe.mjs --compare-route`: what it reads, compares, fails on and prints
// `tools/probe.mjs --compare-route <base> <head>` (its header gives the exit statuses): two outputs of `probe.mjs
// --route [--run] [--at …]` for one case file, base and head, one record per line (`probe-route.mjs`' header).
// Per case and held mode it lists what differs: the outcome (plan, errors, refused, threw) or the refusal's or error's
// text; each diagnostic lost or added (`-`/`+`, by severity, code and place), or kept with another message or span
// text; each plan check lost or added (every field of `planCheckList`'s entry), an outcome without them holding none;
// per run of two plans, matched by its input (label or index) and, where the output gives them (`--every-path`,
// `--stepped`), its build and continuation, each field that differs (its first differing event);
// `--at`'s items; and the case's declared globals, host functions and work limit. It fails on these, listed first: the head does
// not plan a mode the base plans (refused, errors or threw); a mode refused on both with any field of its refusal
// changed (`what`, the route's sentence, `at`, `text`, `limit`): the refusal moved; with `reasons` (`--reasons`) its
// `because` too, which is otherwise not compared, so an output written without reasons compares with one written with
// them; a mode with errors at the base that is a plan at the head; the head loses a check; a run's `status`, `summary`
// (its `, script time N ms` aside) or `threw` changed; a case, a mode or a run that one output holds and the other does
// not. A run's other fields, `scriptTimeMs` among them, are listed only. `byOutcome` (`--by-outcome`) keeps a moved
// refusal and an error turned plan among the other differences, for a caller that compares refused cases by their
// outcome only. Then the other differences, then `N of M cases differ, K fail`. A line is `"<case>" [<modes>]: <what>`,
// the modes that give it joined by ` / `. The diagnostics beside a refusal on both (`shown`) are listed as an answer's
// own and fail nothing; where one output is from before the probe gave them, they are not compared.
// `--compare-route --plans-kept <base> <head>` (`plansKept`) counts the case-modes the base plans that the head keeps
// identical: a line for each it does not keep, of what moved, every difference above that a plan can show (outcome,
// diagnostics, checks, runs, `--at`'s items; a list's entries paired whatever their order), `only in base` where the
// head lacks it; then `N case-modes the base plans: K kept at head, M moved`, which fails where M is above 0. It reads
// no other base outcome beyond its form, so a refusal that moved or became a plan, and a case only the head holds,
// neither count nor fail.
// `--compare-route --pairs <pairs.json> <output>` (`comparePairs`) compares pairs of cases within one output, such as a
// grouped form and its ungrouped twin, and `--pairs <pairs.json> <base> <head>` each pair's first case in one output
// with its second in another, such as a row at the head with its twin at the base: the first case of each pair as the
// base, the second as the head, with the same lines and failures, a line's case written `"<first>" ~ "<second>"`, a
// case without its record failing as `only in the first` or `the second` (both without: `in neither`), and the last
// line `N of M pairs differ, K fail`. The pairs file is a JSON array of `["<first>", "<second>"]`, or `["<first>",
// "<second>", <shift>]`, the second's source longer by that many characters (shorter where negative): a check's
// `offset` and `end` each match moved by 0 or the shift, its `end` too where its `offset` moved; a place
// `path:line:column` (a diagnostic's, a refusal's) by its column so; of equal checks or diagnostics, as many are kept
// as any pairing allows. Text is compared as is. Or `["<first>", "<second>", { "places": { "<path>:<line>":
// "<path>:<line>", … } }]`, a twin that moves code: the checks alone are paired across it, a check of the first at a
// place named there with one of the second at the place it gives, at a place named on neither side with one at the
// same place, by every field but `path`, `line`, `offset` and `end`, as many of equal ones as any pairing allows; each
// check left without a partner fails, lost (`-`) or added (`+`), and so does one at a place with no counterpart (a
// first place given only as a second's, a second named only as a first's), by name. The rest (outcome, refusal,
// diagnostics, runs) is compared as with no shift, so a moved refusal fails and a moved diagnostic is listed.
// A record, an answer or a field this module does not read, a case named twice, or runs or items in one output only,
// refuses the outputs (`UnreadableOutput`), so that no difference goes unread; a record's `modes` follows from its
// answers and is not read. Nothing is judged beyond the failures. `lostAtHead` gives `--compare-route --judge`
// (`judge-join.mjs`' header) what a head's plan lacks of a base's, paired as above, and `retypedAtHead` the checks it
// keeps with another type; `pairedDiagnostics` gives `--compare-route --warnings` (`warnings.mjs`' header) the pairing
// of diagnostics.

/** An input is not one `--compare-route` or `--judge` reads whole: a `--route` output, or `--judge`'s answers. */
export class UnreadableOutput extends Error {}

const RECORD_FIELDS = new Set(["name", "globals", "hostFunctions", "workLimit", "route", "modes"]);
/** Each outcome's own fields, beside `outcome`, `items` (--at) and, for a plan, `runs` (--run). */
const OUTCOME_FIELDS = new Map([
  ["plan", ["diagnostics", "checks"]],
  ["errors", ["diagnostics"]],
  ["refused", ["refusal"]],
  ["threw", ["error"]],
]);
const LISTS = ["diagnostics", "checks", "runs", "shown"];
/** A run's fields whose change fails, beside one output's run alone. */
const RUN_OUTCOME = ["status", "summary", "threw"];

/** The lines `--compare-route` prints for two outputs' texts, and whether one is a failure. */
export function compareRoute(baseText, headText, byOutcome = false, reasons = false) {
  const base = recordsOf(baseText, "base");
  const head = recordsOf(headText, "head");
  const names = [...new Set([...base.keys(), ...head.keys()])];
  const how = { byOutcome, reasons, shift: 0, sides: ["base", "head"] };
  return report(
    names.map((name) => [json(name), recordDifferences(base.get(name), head.get(name), how)]),
    "cases",
  );
}

/**
 * The lines `--compare-route --pairs` prints for a pairs file's text and an output's text, each pair's second case read
 * from `headText` where given (the header).
 */
export function comparePairs(
  pairsText,
  outputText,
  byOutcome = false,
  reasons = false,
  headText = undefined,
) {
  const pairs = pairsOf(pairsText);
  const [firsts, seconds] =
    headText === undefined
      ? Array(2).fill(recordsOf(outputText, "output"))
      : [recordsOf(outputText, "base"), recordsOf(headText, "head")];
  return report(
    pairs.map(([first, second, how = 0]) => [
      `${json(first)} ~ ${json(second)}`,
      recordDifferences(firsts.get(first), seconds.get(second), {
        byOutcome,
        reasons,
        shift: typeof how === "number" ? how : 0,
        places: typeof how === "number" ? undefined : how.places,
        sides: ["the first", "the second"],
      }),
    ]),
    "pairs",
  );
}

/** The printed lines of each `[label, found]` (`recordDifferences`), failures first, and whether one fails. */
function report(compared, noun) {
  const failures = [];
  const others = [];
  let differ = 0;
  let failed = 0;
  for (const [label, found] of compared) {
    if (found.length === 0) continue;
    differ += 1;
    if (found.some(([fails]) => fails)) failed += 1;
    for (const [fails, line] of grouped(label, found)) (fails ? failures : others).push(line);
  }
  return {
    lines: [
      ...failures,
      ...others,
      `${differ} of ${compared.length} ${noun} differ, ${failed} fail`,
    ],
    failed: failed > 0,
  };
}

/** One case's [fails, mode or null, text] as [fails, line], a line per text with the modes that give it. */
function grouped(label, found) {
  return [...Map.groupBy(found, ([fails, , text]) => json([fails, text])).values()].map((group) => {
    const [fails, , text] = group[0];
    const modes = group.map(([, mode]) => mode).filter((mode) => mode !== null);
    return [fails, `${label}${modes.length === 0 ? "" : ` [${modes.join(" / ")}]`}: ${text}`];
  });
}

/**
 * The lines `--compare-route --plans-kept` prints for two outputs' texts (the header): each case-mode the base plans
 * that the head does not keep, with what moved, then the count; and whether one moved.
 */
export function plansKept(baseText, headText) {
  const base = recordsOf(baseText, "base");
  const head = recordsOf(headText, "head");
  const how = { byOutcome: false, reasons: false, shift: 0, sides: ["base", "head"] };
  const lines = [];
  let planned = 0;
  let moved = 0;
  for (const [name, x] of base) {
    const found = [];
    for (const [mode, a] of Object.entries(x.route)) {
      if (a.outcome !== "plan") continue;
      planned += 1;
      const route = head.get(name)?.route;
      const each =
        route === undefined || !Object.hasOwn(route, mode)
          ? [[true, "only in base"]]
          : answerDifferences(a, route[mode], how);
      if (each.length > 0) moved += 1;
      for (const [, text] of each) found.push([true, mode, text]);
    }
    lines.push(...grouped(json(name), found).map(([, line]) => line));
  }
  return {
    lines: [
      ...lines,
      `${planned} case-modes the base plans: ${planned - moved} kept at head, ${moved} moved`,
    ],
    failed: moved > 0,
  };
}

/**
 * What differs between two records (`how`: `byOutcome`, `reasons`, `shift`, `places`, `sides`), each as [fails, mode or
 * null, text].
 */
function recordDifferences(x, y, how) {
  if (x === undefined && y === undefined) return [[true, null, "in neither"]];
  if (x === undefined || y === undefined) return [[true, null, onlyIn(x, how)]];
  const found = [];
  if (json(x.globals) !== json(y.globals))
    found.push([false, null, `globals ${json(x.globals)} → ${json(y.globals)}`]);
  const [p, q] = [x, y].map((record) => json(record.hostFunctions ?? []));
  if (p !== q) found.push([false, null, `host functions ${p} → ${q}`]);
  if (x.workLimit !== y.workLimit)
    found.push([false, null, `work limit ${x.workLimit ?? "none"} → ${y.workLimit ?? "none"}`]);
  for (const mode of new Set([...Object.keys(x.route), ...Object.keys(y.route)])) {
    const [a, b] = [x.route, y.route].map((route) =>
      Object.hasOwn(route, mode) ? route[mode] : undefined,
    );
    const each =
      a === undefined || b === undefined ? [[true, onlyIn(a, how)]] : answerDifferences(a, b, how);
    for (const [fails, text] of each) found.push([fails, mode, text]);
  }
  return found;
}

const onlyIn = (inBase, { sides }) => `only in ${inBase === undefined ? sides[1] : sides[0]}`;

/** What differs between two answers of one mode, each as [fails, text]. */
function answerDifferences(a, b, how) {
  const { byOutcome, reasons, shift } = how;
  const out = [];
  if ((a.items === undefined) !== (b.items === undefined))
    throw new UnreadableOutput("One output has --at's items and the other has none.");
  if (a.outcome !== b.outcome) {
    const planned = !byOutcome && a.outcome === "errors" && b.outcome === "plan";
    out.push([a.outcome === "plan" || planned, `${said(a)} → ${said(b)}`]);
  } else if (a.outcome === "refused") {
    const compared = (refusal) => {
      const { because: _because, ...rest } = refusal;
      return reasons ? refusal : rest;
    };
    const changed = fieldChanges(
      compared(a.refusal),
      movedBack(compared(b.refusal), compared(a.refusal), shift),
    );
    if (changed !== "") out.push([!byOutcome, `refusal: ${changed}`]);
  } else if (json(a.error) !== json(b.error))
    out.push([false, `error ${json(a.error)} → ${json(b.error)}`]);
  // (an outcome without diagnostics or checks holds none, so a changed outcome lists each one lost or added)
  const key = (d) => `${d.severity} ${d.code} ${d.at}`;
  const beside = a.shown !== undefined && b.shown !== undefined;
  const diagnostics = beside
    ? pairedDiagnostics({ diagnostics: a.shown }, { diagnostics: b.shown }, shift)
    : pairedDiagnostics(a, b, shift);
  for (const d of diagnostics.lost) out.push([false, `- diagnostic ${key(d)}`]);
  for (const d of diagnostics.added) out.push([false, `+ diagnostic ${key(d)}`]);
  for (const [d, e] of diagnostics.kept) {
    const changed = fieldChanges(d, movedBack(e, d, shift));
    if (changed !== "") out.push([false, `diagnostic ${key(d)}: ${changed}`]);
  }
  const [p, q] = [a.checks ?? [], b.checks ?? []];
  out.push(
    ...(how.places === undefined ? checkDifferences(p, q, shift) : movedChecks(p, q, how.places)),
  );
  if (a.outcome === "plan" && b.outcome === "plan") {
    if ((a.runs === undefined) !== (b.runs === undefined))
      throw new UnreadableOutput("One output has --run's runs and the other has none.");
    const runs = pairedRuns(a, b);
    for (const run of runs.lost) out.push([true, `run ${runName(run)}: ${onlyIn(run, how)}`]);
    for (const run of runs.added)
      out.push([true, `run ${runName(run)}: ${onlyIn(undefined, how)}`]);
    for (const [r, s] of runs.kept) {
      // (a summary's script time is `scriptTimeMs`, listed only)
      const outcomeOf = (run) =>
        Object.fromEntries(
          RUN_OUTCOME.map((field) => [
            field,
            field === "summary" ? run.summary?.replace(/, script time \d+ ms/u, "") : run[field],
          ]),
        );
      const failing = fieldChanges(outcomeOf(r), outcomeOf(s));
      if (failing !== "") out.push([true, `run ${runName(r)}: ${failing}`]);
      const listed = fieldChanges({ ...r, ...outcomeOf(r) }, { ...s, ...outcomeOf(r) });
      if (listed !== "") out.push([false, `run ${runName(r)}: ${listed}`]);
    }
  }
  if (json(a.items) !== json(b.items))
    out.push([false, `items ${json(a.items)} → ${json(b.items)}`]);
  return out;
}

/**
 * What the head's plan `b` lacks of the base's plan `a`: each check and warning `a` has and `b` has not, but a check
 * `b` has with another type (`retypedAtHead`), each run of `a` that `b` lacks, and each stop of a run of `a` (its
 * runtime failure's code and place) that `b`'s run of its input and path does not make; one line for an input's runs
 * alike, their paths named unless they are all its runs.
 */
export function lostAtHead(a, b) {
  const lost = [
    ...differingChecks(a, b).lost.map((c) => `check ${checkText(c)}`),
    ...pairedDiagnostics(a, b, 0)
      .lost.filter((d) => d.severity === "warning")
      .map((d) => `warning ${d.code} at ${d.at}`),
  ];
  const runs = pairedRuns(a, b);
  const ended = [
    ...runs.lost.map((run) => [run, ""]),
    ...runs.kept
      .filter(([r, s]) => stopOf(r) !== null && stopOf(r) !== stopOf(s))
      .map(([r]) => [r, `: stop ${stopOf(r)}`]),
  ];
  const inputOf = (run) => json(run.input);
  const counts = Map.groupBy(a.runs ?? [], inputOf);
  for (const group of Map.groupBy(ended, ([run, change]) =>
    json([inputOf(run), change]),
  ).values()) {
    const [run, change] = group[0];
    const paths =
      group.length === counts.get(inputOf(run)).length || run.build === undefined
        ? ""
        : ` (${group.map(([each]) => `${each.build} ${each.continuation}`).join(" / ")})`;
    lost.push(`run ${run.input}${paths}${change}`);
  }
  return lost;
}

/** Each check `was` of the base's plan `a` that the head's plan `b` has with another type (`is`), and its line's text. */
export const retypedAtHead = (a, b) =>
  differingChecks(a, b).kept.map(([was, is]) => ({
    was,
    is,
    text: `check ${checkText({ ...was, type: `${was.type} → ${is.type}` })}`,
  }));

/** The checks that only one of two plans has, paired where their types alone differ; one without a type pairs with none. */
function differingChecks(a, b) {
  const { lost, added } = pairedChecks(a.checks, b.checks, 0);
  return paired(lost, added, ({ type, ...rest }) =>
    json([type === undefined, json(rest, Object.keys(rest).sort())]),
  );
}

/** A runtime failure's event: its code, and its place where named (`runtime failure CODE at PATH:LINE:COLUMN: …`). */
export const FAILURE = /^runtime failure (\S+)(?: at (.+?:\d+:\d+): )?/su;

/** A run's stop, its runtime failure's code and place (`CODE at PLACE`, the code alone without one), `null` for none. */
function stopOf(run) {
  for (const event of run.events ?? []) {
    const failure = FAILURE.exec(event);
    if (failure !== null)
      return failure[2] === undefined ? failure[1] : `${failure[1]} at ${failure[2]}`;
  }
  return null;
}

/** Two answers' diagnostics paired by severity, code and line, their columns 0 or `shift` apart (the header). */
export const pairedDiagnostics = (a, b, shift) =>
  paired(
    a.diagnostics ?? [],
    b.diagnostics ?? [],
    (d) => `${d.severity} ${d.code} ${lineOf(d.at)}`,
    (d, e) => samePlace(d.at, e.at, shift),
  );

/** Two plans' runs paired by input, its label or index, and its path, the same input's runs in their order. */
const pairedRuns = (a, b) =>
  paired(a.runs ?? [], b.runs ?? [], (run) => json([run.input, run.build, run.continuation]));

/** Two lists of checks paired by every field, a span moved by `shift` or not at all (the header). */
function pairedChecks(a = [], b = [], shift) {
  const unplaced = (c) => {
    const { offset: _offset, end: _end, ...rest } = c;
    return json(rest, Object.keys(rest).sort());
  };
  return paired(a, b, unplaced, (c, d) => {
    const [moved, ended] = [d.offset - c.offset, d.end - c.end];
    return (moved === 0 || moved === shift) && (ended === shift || (ended === 0 && moved === 0));
  });
}

/** What differs between two lists of checks, a span moved by `shift` or not at all (the header), each as [fails, text]. */
function checkDifferences(a, b, shift) {
  const checks = pairedChecks(a, b, shift);
  return [
    ...checks.lost.map((c) => [true, `- check ${checkText(c)}`]),
    ...checks.added.map((c) => [false, `+ check ${checkText(c)}`]),
  ];
}

/**
 * What differs between two lists of checks paired at the places a pair's `places` makes correspond (the header), each
 * as [fails, text]: every check without a partner fails.
 */
function movedChecks(a, b, places) {
  const named = new Map(Object.entries(places));
  const given = new Set(named.values());
  const placeOf = (c) => `${c.path}:${c.line}`;
  const there = (c) => named.get(placeOf(c)) ?? (given.has(placeOf(c)) ? null : placeOf(c));
  const here = (c) => (given.has(placeOf(c)) || !named.has(placeOf(c)) ? placeOf(c) : null);
  const out = [];
  const keyed = (list, at, sign, other) =>
    list.flatMap((c) => {
      const place = at(c);
      if (place === null) {
        out.push([true, `${sign} check ${checkText(c)}: no place in ${other} corresponds`]);
        return [];
      }
      const { path: _path, line: _line, offset: _offset, end: _end, ...rest } = c;
      return [{ c, place, key: json([place, json(rest, Object.keys(rest).sort())]) }];
    });
  const checks = paired(
    keyed(a, there, "-", "the second"),
    keyed(b, here, "+", "the first"),
    ({ key }) => key,
  );
  for (const { c, place } of checks.lost)
    out.push([true, `- check ${checkText(c)}${place === placeOf(c) ? "" : `, none at ${place}`}`]);
  for (const { c } of checks.added) out.push([true, `+ check ${checkText(c)}`]);
  return out;
}

/** An answer's outcome, with a refusal's or an error's text. */
function said(answer) {
  if (answer.outcome === "refused") {
    const { what, at, text, limit } = answer.refusal;
    return `refused: ${what} at ${at} «${text}»${limit === true ? " (a limit)" : ""}`;
  }
  return answer.outcome === "threw" ? `threw: ${answer.error}` : answer.outcome;
}

/**
 * The pairs of entries of `a` and `b` of equal keys that `fits`, as many as any pairing allows, in `a`'s order (`kept`),
 * and the entries of `a` (`lost`) and of `b` (`added`) left without one.
 */
function paired(a, b, key, fits = () => true) {
  const [x, y] = [Map.groupBy(a, key), Map.groupBy(b, key)];
  const lost = [];
  const added = [];
  const kept = [];
  for (const k of new Set([...x.keys(), ...y.keys()])) {
    const [p, q] = [x.get(k) ?? [], y.get(k) ?? []];
    // (a maximum matching by augmenting paths: an entry takes the first free entry that fits it, else another's
    // partner where that one finds another, so equal entries keep their order)
    const partner = q.map(() => -1);
    const match = (i, seen) => {
      const free = q.findIndex((other, j) => partner[j] === -1 && !seen[j] && fits(p[i], other));
      const j =
        free !== -1
          ? free
          : q.findIndex((other, at) => {
              if (seen[at] || !fits(p[i], other)) return false;
              seen[at] = true;
              return match(partner[at], seen);
            });
      if (j === -1) return false;
      partner[j] = i;
      return true;
    };
    const taken = p.map((_, i) =>
      match(
        i,
        q.map(() => false),
      ),
    );
    for (const [i, entry] of p.entries())
      if (taken[i]) kept.push([entry, q[partner.indexOf(i)]]);
      else lost.push(entry);
    added.push(...q.filter((_, j) => partner[j] === -1));
  }
  return { lost, added, kept };
}

/** A place `path:line:column`'s `path:line`, or the value where it is no place. */
const lineOf = (at) => (typeof at === "string" ? at.replace(/:\d+$/u, "") : json(at));

/** Whether two places are on one line with their columns 0 or `shift` apart (the header), or are equal. */
function samePlace(x, y, shift) {
  if (x === y) return true;
  const [p, q] = [x, y].map((at) => (typeof at === "string" ? /^(.*):(\d+)$/u.exec(at) : null));
  return p !== null && q !== null && p[1] === q[1] && Number(q[2]) - Number(p[2]) === shift;
}

/** `moved` with `at` read as `kept`'s where the two places are the same place moved by `shift`. */
const movedBack = (moved, kept, shift) =>
  samePlace(kept.at, moved.at, shift) ? { ...moved, at: kept.at } : moved;

/** Each field of two objects that differs, as `field <base> → <head>`; of `events`, the first event that differs. */
function fieldChanges(a, b) {
  const changes = [];
  for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[field], b[field]];
    if (json(x) === json(y)) continue;
    if (field === "events" && Array.isArray(x) && Array.isArray(y)) {
      const index = x.findIndex((event, at) => json(event) !== json(y[at]));
      const at = index === -1 ? x.length : index;
      changes.push(`event ${at + 1} ${json(x[at]) ?? "none"} → ${json(y[at]) ?? "none"}`);
    } else changes.push(`${field} ${json(x) ?? "none"} → ${json(y) ?? "none"}`);
  }
  return changes.join("; ");
}

/** A plan check: its place, field and other values, and its offsets. */
function checkText({ path, line, field, offset, end, ...rest }) {
  const values = Object.values(rest).map((value) =>
    typeof value === "string" ? value : json(value),
  );
  return [`${path}:${line}`, field, ...values, `(${offset}-${end})`].join(" ");
}

const json = (value, keys) => JSON.stringify(value, keys);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** One output's records by case name, in its order; it throws `UnreadableOutput` where a line is of another form. */
export function recordsOf(text, side) {
  const records = new Map();
  for (const [index, row] of text.split("\n").entries()) {
    if (row.trim() === "") continue;
    const at = `${side}, line ${index + 1}`;
    let record;
    try {
      record = JSON.parse(row);
    } catch (error) {
      throw new UnreadableOutput(`${at}: ${error.message}`);
    }
    if (
      !isRecord(record) ||
      typeof record.name !== "string" ||
      !Array.isArray(record.globals) ||
      (record.hostFunctions !== undefined && !Array.isArray(record.hostFunctions)) ||
      (record.workLimit !== undefined &&
        !(Number.isSafeInteger(record.workLimit) && record.workLimit > 0)) ||
      !isRecord(record.route) ||
      Object.keys(record).some((field) => !RECORD_FIELDS.has(field))
    )
      throw new UnreadableOutput(`${at}: not a record of probe.mjs --route.`);
    if (records.has(record.name))
      throw new UnreadableOutput(`${at}: the case ${json(record.name)} a second time.`);
    for (const [mode, answer] of Object.entries(record.route)) readable(answer, `${at}, ${mode}`);
    records.set(record.name, record);
  }
  return records;
}

/** A pairs file's pairs (the header); it throws `UnreadableOutput` where the file has another form. */
function pairsOf(text) {
  let pairs;
  try {
    pairs = JSON.parse(text);
  } catch (error) {
    throw new UnreadableOutput(`pairs: ${error.message}`);
  }
  const place = (text) => typeof text === "string" && /^.+:(?:null|[1-9]\d*)$/u.test(text);
  const moved = (how) =>
    isRecord(how) &&
    Object.keys(how).length === 1 &&
    isRecord(how.places) &&
    Object.keys(how.places).length > 0 &&
    Object.entries(how.places).every(([from, to]) => place(from) && place(to)) &&
    new Set(Object.values(how.places)).size === Object.keys(how.places).length;
  const pair = (each) =>
    Array.isArray(each) &&
    (each.length === 2 ||
      (each.length === 3 && (Number.isSafeInteger(each[2]) || moved(each[2])))) &&
    typeof each[0] === "string" &&
    typeof each[1] === "string";
  if (!Array.isArray(pairs) || !pairs.every(pair))
    throw new UnreadableOutput(
      'pairs: no JSON array of ["<first>", "<second>"], ["<first>", "<second>", <shift>] or ["<first>", "<second>", { "places": { "<path>:<line>": "<path>:<line>", … } }], each place given once.',
    );
  return pairs;
}

/** Throws `UnreadableOutput` where `answer` is not an answer of the outcomes and fields this module reads. */
function readable(answer, at) {
  const own = isRecord(answer) ? OUTCOME_FIELDS.get(answer.outcome) : undefined;
  if (own === undefined)
    throw new UnreadableOutput(`${at}: no outcome of ${[...OUTCOME_FIELDS.keys()].join(", ")}.`);
  const fields = new Set([
    "outcome",
    "items",
    ...own,
    ...(answer.outcome === "plan" ? ["runs"] : []),
    ...(answer.outcome === "refused" ? ["shown"] : []),
  ]);
  const problems = [
    ...Object.keys(answer)
      .filter((field) => !fields.has(field))
      .map((field) => `a field ${field} this comparison does not read`),
    ...own.filter((field) => answer[field] === undefined).map((field) => `no ${field}`),
  ];
  if (problems.length > 0) throw new UnreadableOutput(`${at}: ${problems.join(", ")}.`);
  for (const field of LISTS)
    if (
      answer[field] !== undefined &&
      !(Array.isArray(answer[field]) && answer[field].every(isRecord))
    )
      throw new UnreadableOutput(`${at}: ${field} is no list of objects.`);
  if (answer.outcome === "refused" && !isRecord(answer.refusal))
    throw new UnreadableOutput(`${at}: refusal is no object.`);
}

/** A run as the readers' lines name it: its input, then `(<build> <continuation>)` where it has a path. */
export const runName = (run) =>
  run.build === undefined ? `${run.input}` : `${run.input} (${run.build} ${run.continuation})`;
