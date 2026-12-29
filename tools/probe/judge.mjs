// long-comment -- the contract of `probe.mjs --judge`: the expected answers' form, what it judges and what it prints
// `tools/probe.mjs --judge <expected.json> [<records.jsonl> | -]` (its header gives the exit statuses): an output of
// `probe.mjs --route [--run]`, read as `--compare-route` reads one (`compare.mjs`), judged per case and held mode
// against answers written before the run. The expected file is a JSON object of each case's answer by its name:
// - `{ "refused": "<sentence>" }`: refused by that sentence of the route (`refusal.what`); `{ "refused": "any" }`:
//   refused by any sentence;
// - `{ "errors": ["<code>", …], "warnings"?: ["<code>", …] }`: errors, with these error codes and no other, repeats and
//   order aside; `{ "errors": "any" }`: errors of any codes. An entry `<code> at <path>:<line>[:<column>]` (the place
//   written as `fail any at` writes one) fits a diagnostic of that code at that place alone, a code alone one at any
//   place; a list with such an entry passes where each diagnostic of its severity fits an entry and each entry is fitted
//   by one, its line naming, after a wrong outcome where there is one, each entry none fits (`no error <entry>`, or
//   `error <entry> is a warning` where one of the other severity does) and each diagnostic that fits none (`error <code>
//   at <place> not expected`), whichever outcome gave the diagnostics, a refusal's `shown` included; with `warnings`,
//   its warnings the same way, which
//   are otherwise not judged. An entry `{ "code": "<code>[ at <place>]", "says"?: "<text>", "saysNot"?: "<text>" }`, one
//   text at least, fits a diagnostic of that code and place whose message holds `says` and does not hold `saysNot`,
//   each a text as written, its letters' case included; it is judged as an entry at a place is, and the line gives the
//   message of a diagnostic that fits none where an entry of its code judges one;
// - `{ "plan": true, "warnings"?: ["<code>", …], "checks"?: { "<path>:<line>": [{ "field", "type"?, "place"?, "part"?
//   }, …] }, "runs"?: { "<input>": ["<event>", …] } }`: a plan; with `warnings`, these warnings as `errors` reads its
//   entries; with `checks`, at each place named, the plan's checks (`planCheckList`'s entries of that `path` and
//   `line`, the place written as `--compare-route` writes a check's, `null:null` for the stored types a save must fit)
//   are these and no other, repeats and order aside: a check fits an entry that gives each of its fields as it has
//   them, its place in the source aside, but `place` and `part`, which an entry may leave out (`type` is left out only
//   where the check names none); an empty list, no check there;
//   with `runs`, a run per input (its label, else index) and no other, an input two runs share failing, each with
//   these events in order, or `["threw <error>"]` for a run that threw; or `{ "events": [<event>, …], "storage":
//   [{ "key", "value" }, …] }`, these events and, after the run, these stored keys with these values (in the
//   runtime's encoding, an object's field order aside) and no other, their order aside, also after a run that
//   failed, a run whose storage the output does not give (`null`: the probe stopped it, or generated code did not
//   admit it) failing; or, for an input V30 lets end more than one way, `{ "anyOf": [<run's answer>, …] }`, the
//   admissible answers of those two forms, at least one, each written before the play: the run passes on any of
//   them, and its line names which. Where the output plays each input on several paths (`--every-path`, `--stepped`), an
//   input's answer is each of its runs', one run a path, so a path that differs fails; `{ "paths": { "<build>
//   <continuation>": <run's answer, or its anyOf>, … } }` gives each path its own, every path the output plays named, a
//   line naming a run `<input> (<build> <continuation>)`;
//   Each kind of the runtime's events (`GeneratedEvent`) is written: `say` (a message, an ask's question included) as
//   `say: <text>`, or `say at <time> ms: <text>` where the output has times (`--message-times`), `messageUpdated` as
//   `message updated: <text>`, `developerWarning` as `warning <code>`,
//   `runtimeFailure` as `fail <code>`, or as `fail any at <path>:<line>[:<column>]` for a stop there whatever its code
//   (V30 names a stop's place, not its code), which fails on a run that does not stop there or stops elsewhere, a stop
//   without a place included; `playerTranscript` (an answer the chat shows as the player's text, such as an ask's),
//   `messageRemoved`, `permanentButtonPressed` and `scriptStorageEdited` as their kind; `actionRequested`,
//   `actionCompleted` and `exit` (a wait's request and completion, and the end) are left out.
// - `{ "anyOf": [<answer>, …] }`: for a case V30 lets end more than one way (a compile error, or a warning and a
//   run-time stop), its admissible answers of the forms above, at least one, each written before the play: a mode passes
//   on any of them, and its line names which. A list of answers is read from the expected file alone, never from an
//   output.
// It prints a line per case and group of modes with one verdict, in the records' order: `"<case>" [<modes>]: as
// expected`, then `(answer N of M)` where a case's `anyOf` passed and `([<input>] answer N of M)` for each run's, or
// what differs (a line break written `\n`; of a case's `anyOf`, `wanted one of M answers: (1) <what differs>; (2) …`;
// a run's stored entries `with storage {"<key>": <value>, …}` in key order, or `with no storage read`);
// `"<case>": no expected answer` for a record the file does not name, its modes counted as not as expected;
// `"<case>": no record` per expected case without one; then `N case-modes as expected, K not; E expected cases without
// a record`. It fails where K or E is above 0.
import { PATHS, STEPPED_PATHS } from "../probe-route.mjs";
import { FAILURE, recordsOf, retypedAtHead, runName, UnreadableOutput } from "./compare.mjs";

const ANSWERS = new Map([
  ["refused", new Set(["refused"])],
  ["errors", new Set(["errors", "warnings"])],
  ["plan", new Set(["plan", "warnings", "checks", "runs"])],
]);
const CHECK_FIELDS = new Set(["field", "type", "place", "part"]);
const ENTRY_FIELDS = new Set(["code", "says", "saysNot"]);
/** A check's place in the source, which `checks` names by its key; and the fields an expected entry may leave out. */
const PLACED = new Set(["path", "line", "offset", "end"]);
const UNWRITTEN = new Set(["place", "part"]);
const UNJUDGED = new Set(["actionCompleted", "exit"]);
const RUN_FIELDS = new Set(["events", "storage"]);
const PATH_NAMES = new Set(
  [...PATHS, ...STEPPED_PATHS].map(({ build, continuation }) => `${build} ${continuation}`),
);
/** A place an answer writes (`<path>:<line>[:<column>]`); the header's `fail any at <place>` and `<code> at <place>`. */
const PLACE = String.raw`.+:[1-9]\d*(?::[1-9]\d*)?`;
const ANY_STOP = new RegExp(`^fail any at (${PLACE})$`, "u");
const PLACED_CODE = new RegExp(`^(\\S+) at (${PLACE})$`, "u");

/** The lines `--judge` prints for an expected file's text and an output's text, and whether something fails. */
export function judgeRoute(expectedText, recordsText) {
  const expected = expectedOf(expectedText);
  const records = recordsOf(recordsText, "records");
  const lines = [];
  let pass = 0;
  let fail = 0;
  for (const [name, record] of records) {
    const want = expected.get(name);
    const modes = Object.keys(record.route);
    if (want === undefined) {
      fail += modes.length;
      lines.push(`${JSON.stringify(name)}: no expected answer`);
      continue;
    }
    const verdicts = Map.groupBy(modes, (mode) =>
      JSON.stringify(verdictOf(want, record.route[mode])),
    );
    for (const [verdict, group] of verdicts) {
      const { problem, chosen } = JSON.parse(verdict);
      if (problem === null) pass += group.length;
      else fail += group.length;
      const said =
        problem === null
          ? ["as expected", ...chosen.map((which) => `(${oneLine(which)})`)].join(" ")
          : oneLine(problem);
      lines.push(`${JSON.stringify(name)} [${group.join(" / ")}]: ${said}`);
    }
  }
  const missing = [...expected.keys()].filter((name) => !records.has(name));
  for (const name of missing) lines.push(`${JSON.stringify(name)}: no record`);
  lines.push(
    `${pass} case-modes as expected, ${fail} not; ${missing.length} expected cases without a record`,
  );
  return { lines, failed: fail > 0 || missing.length > 0 };
}

/**
 * What `answer` gives that `want` does not (`problem`, `null` where it gives `want`), and for a case's or a run's
 * `anyOf` that passed, which of its answers (`chosen`).
 */
export function verdictOf(want, answer) {
  const answers = want.anyOf ?? [want];
  const problems = [];
  for (const [index, each] of answers.entries()) {
    const chosen = [];
    const problem = problemOf(each, answer, chosen);
    if (problem === null) {
      if (want.anyOf !== undefined) chosen.unshift(`answer ${index + 1} of ${answers.length}`);
      return { problem, chosen };
    }
    problems.push(problem);
  }
  return {
    problem:
      want.anyOf === undefined
        ? problems[0]
        : `wanted one of ${answers.length} answers: ${problems.map((each, at) => `(${at + 1}) ${each}`).join("; ")}`,
    chosen: [],
  };
}

/** What `answer` gives that `want` does not, or `null` where it gives `want`; `chosen` takes each `anyOf` it passed. */
function problemOf(want, answer, chosen) {
  const texts = partsOf(want, answer, chosen)
    .map(({ text }) => text)
    .filter((text) => text !== "");
  return texts.length === 0 ? null : texts.join("; ");
}

/**
 * Each part of `problemOf`'s problem: its text (`""` where another part's says it) and its key, what it judges:
 * `outcome`, `checks at <place>`, `<severity> <entry>` (none fits), `<severity> <code> at <place>` (none expected),
 * by code `no <severity> <code>` and `<severity> <code> not expected` beside the text (key `null`), `runs` (none
 * played), `[<input>]` or `run <run>`.
 */
function partsOf(want, answer, chosen) {
  const outcome = (text) => [{ key: "outcome", text }];
  // (a refused answer's diagnostics are those `shown` beside the refusal, where the output holds them)
  const given = answer.diagnostics === undefined ? answer.shown : answer.diagnostics;
  const parts = (severity, wanted) =>
    given === undefined
      ? []
      : diagnosticsParts(severity, wanted, { ...answer, diagnostics: given });
  if (want.refused !== undefined)
    return answer.outcome === "refused" &&
      (want.refused === "any" || answer.refusal.what === want.refused)
      ? []
      : outcome(
          `wanted refused ${want.refused === "any" ? "by any sentence" : JSON.stringify(want.refused)}, got ${said(answer)}`,
        );
  if (want.errors !== undefined) {
    const any = want.errors === "any";
    const apart = !any && want.errors.some(isApart);
    const listed = any
      ? "of any codes"
      : apart
        ? want.errors.map(entryText).join(", ")
        : codes(want.errors).join(",");
    return [
      ...(answer.outcome !== "errors" ||
      (!any && !apart && !sameCodes(codesOf(answer, "error"), want.errors))
        ? outcome(`wanted errors ${listed}, got ${said(answer)}`)
        : []),
      ...(apart ? parts("error", want.errors) : []),
      ...(want.warnings === undefined ? [] : parts("warning", want.warnings)),
    ];
  }
  if (answer.outcome !== "plan")
    return [
      ...outcome(`wanted a plan, got ${said(answer)}`),
      ...(want.warnings?.some(isApart) ? parts("warning", want.warnings) : []),
    ];
  const problems = [];
  if (want.warnings !== undefined) problems.push(...parts("warning", want.warnings));
  if (want.checks !== undefined) {
    const got = Map.groupBy(answer.checks, (check) => `${check.path}:${check.line}`);
    for (const [at, wanted] of Object.entries(want.checks)) {
      const here = got.get(at) ?? [];
      if (
        !here.every((check) => wanted.some((entry) => fits(check, entry))) ||
        !wanted.every((entry) => here.some((check) => fits(check, entry)))
      )
        problems.push({
          key: `checks at ${at}`,
          text: `checks at ${at} wanted ${checksText(wanted)}; got ${checksText(here)}`,
        });
    }
  }
  if (want.runs !== undefined) judgeRuns(want.runs, answer, problems, chosen);
  return problems;
}

/**
 * What `head` newly misses where the base's plan `base` is right: its plan's parts (`partsOf`) whose key the base lacks,
 * but `null`, `runs`, `[<input>]` and a run the base did not play, and `retypedWrong`'s checks where the base misses
 * their line; with no plan, each run of a named input the base passes. Under each plan answer `want` admits, the first
 * with the fewest; none where one shows none.
 */
export function newAtHead(want, base, head) {
  let fewest = null;
  for (const each of want.anyOf ?? [want]) {
    if (each.plan !== true) continue;
    const had = new Set(partsOf(each, base, []).map(({ key }) => key));
    const played = new Set(
      (base.runs ?? [])
        .filter((run) => Object.hasOwn(each.runs ?? {}, String(run.input)))
        .map((run) => `run ${runName(run)}`),
    );
    const found =
      head.outcome === "plan"
        ? [
            ...partsOf(each, head, []).filter(
              ({ key }) =>
                key !== null &&
                key !== "runs" &&
                !key.startsWith("[") &&
                !had.has(key) &&
                (!key.startsWith("run ") || played.has(key)),
            ),
            ...retypedWrong(each, base, head)
              .filter(({ was }) => had.has(`checks at ${was.path}:${was.line}`))
              .map(({ text }) => ({ key: text, text: "" })),
          ]
        : [...played].filter((key) => !had.has(key)).map((key) => ({ key, text: "" }));
    if (fewest === null || found.length < fewest.length) fewest = found;
  }
  return fewest ?? [];
}

/**
 * Whether all the plan `head` misses of an answer `want` admits that gives `runs`, the plan `base` misses too, each run
 * the same in every field, those the answer does not judge included, but an event's words the judge leaves out, as a
 * warning's (`judge-join.mjs`' header: a check the head lost then changed no run for the worse).
 */
export function sameMisses(want, base, head) {
  if (base.runs === undefined || head.runs === undefined) return false;
  return (want.anyOf ?? [want]).some((each) => {
    if (each.runs === undefined) return false;
    const missed = new Set(partsOf(each, base, []).map(({ text }) => text));
    const same = (run) => JSON.stringify({ ...run, events: eventsOf(run) });
    const played = new Set(base.runs.map(same));
    const misses = partsOf(each, head, []);
    const keys = new Set(misses.map(({ key }) => key));
    return (
      misses.every(({ text }) => missed.has(text)) &&
      head.runs.every((run) => !keys.has(`run ${runName(run)}`) || played.has(same(run)))
    );
  });
}

/**
 * The checks the head has with another type (`retypedAtHead`) at a place `want.checks` names, that fitted an entry there
 * and now fit none, or leave one they fitted to no check.
 */
const retypedWrong = (want, base, head) =>
  retypedAtHead(base, head).filter(({ was, is }) => {
    const wanted = want.checks?.[`${was.path}:${was.line}`] ?? [];
    const fitted = wanted.filter((entry) => fits(was, entry));
    const here = head.checks.filter(({ path, line }) => path === was.path && line === was.line);
    return (
      fitted.length > 0 &&
      (!wanted.some((entry) => fits(is, entry)) ||
        !fitted.every((entry) => here.some((check) => fits(check, entry))))
    );
  });

/**
 * Whether `answer`, a plan, runs as an answer `want` admits that is a plan says: one without `runs`, or one whose `runs`
 * its runs give, its other fields aside (`--compare-route --judge`, `judge-join.mjs`' header).
 */
export function runsAdmitted(want, answer) {
  return (want.anyOf ?? [want]).some((each) => {
    if (each.plan !== true) return false;
    if (each.runs === undefined) return true;
    const problems = [];
    judgeRuns(each.runs, answer, problems, []);
    return problems.length === 0;
  });
}

/** Adds to `problems` the parts (`partsOf`) `answer`'s runs give that a plan's `runs` (the header's) do not. */
function judgeRuns(wantedRuns, answer, problems, chosen) {
  if (answer.runs === undefined) {
    problems.push({ key: "runs", text: "wanted runs, got none (no --run)" });
    return;
  }
  const got = Map.groupBy(answer.runs, (run) => String(run.input));
  for (const [input, wanted] of Object.entries(wantedRuns)) {
    const runs = got.get(input) ?? [];
    if (runs.length === 0) problems.push({ key: `[${input}]`, text: `[${input}] no runs` });
    const byPath = Map.groupBy(runs, pathOf);
    for (const [path, those] of byPath) {
      const named =
        wanted.paths === undefined
          ? wanted
          : Object.hasOwn(wanted.paths, path)
            ? wanted.paths[path]
            : undefined;
      const key = `run ${runName(those[0])}`;
      if (those.length > 1)
        problems.push({ key, text: `[${runName(those[0])}] ${those.length} runs` });
      else if (named === undefined)
        problems.push({ key, text: `[${runName(those[0])}] no expected run` });
      else judgeRun(those[0], named, problems, chosen);
    }
    for (const path of Object.keys(wanted.paths ?? {}))
      if (!byPath.has(path))
        problems.push({ key: `[${input}]`, text: `[${input} (${path})] no runs` });
  }
  for (const input of got.keys())
    if (!Object.hasOwn(wantedRuns, input))
      problems.push({ key: `[${input}]`, text: `[${input}] no expected run` });
}

/** A run's path as an expected `paths` names it, `""` for a run played on none. */
const pathOf = (run) => (run.build === undefined ? "" : `${run.build} ${run.continuation}`);

/** Adds to `problems` what `run` gives that `wanted` (a run's answer, or its `anyOf`) does not, to `chosen` its pick. */
function judgeRun(run, wanted, problems, chosen) {
  const judged = eventsOf(run);
  const answers = (wanted.anyOf ?? [wanted]).map((each) =>
    Array.isArray(each) ? { events: each } : each,
  );
  const stored = run.storage === undefined ? null : run.storage;
  const index = answers.findIndex(
    (each) =>
      sameEvents(judged, each.events) &&
      (each.storage === undefined || sameStorage(stored, each.storage)),
  );
  const placed = answers.some((each) => each.events.some((event) => ANY_STOP.test(event)));
  if (index === -1)
    problems.push({
      key: `run ${runName(run)}`,
      text: `[${runName(run)}] wanted ${answers.map(runText).join(" or ")}; got ${runText({
        events: judged.map(({ text, place }) =>
          placed && place !== undefined ? `${text} at ${place}` : text,
        ),
        ...(answers.some((each) => each.storage !== undefined) ? { storage: stored } : {}),
      })}`,
    });
  else if (wanted.anyOf !== undefined)
    chosen.push(`[${runName(run)}] answer ${index + 1} of ${answers.length}`);
}

/** Whether a run's judged events give `wanted`'s, a `fail any at` fitting a failure at its place (the header). */
function sameEvents(judged, wanted) {
  if (judged.length !== wanted.length) return false;
  return judged.every(({ text, place }, at) => {
    const stop = ANY_STOP.exec(wanted[at]);
    if (stop === null) return text === wanted[at];
    return atPlace(place, stop[1]);
  });
}

/** Whether `at` (`path:line:column`, `undefined` where unknown) is at a place an answer writes (`path:line[:column]`). */
const atPlace = (at, place) => at !== undefined && (at === place || at.startsWith(`${place}:`));
const isPlaced = (entry) => PLACED_CODE.test(entry);
/** Whether an entry is judged by itself, against each diagnostic, and not by its code among the answer's codes. */
const isApart = (entry) => typeof entry !== "string" || isPlaced(entry);
/** An entry as a verdict line writes it. */
const entryText = (entry) =>
  typeof entry === "string"
    ? entry
    : [
        entry.code,
        ...(entry.says === undefined ? [] : [`saying ${JSON.stringify(entry.says)}`]),
        ...(entry.saysNot === undefined ? [] : [`not saying ${JSON.stringify(entry.saysNot)}`]),
      ].join(" ");
/**
 * The parts (`partsOf`) of what `answer`'s diagnostics of `severity` give that `wanted` (the header's entries, each a
 * code alone, at a place or with its message's texts) does not: by codes, repeats and order aside, where each entry is
 * a code alone, else per entry and diagnostic.
 */
function diagnosticsParts(severity, wanted, answer) {
  const got = answer.diagnostics.filter((d) => d.severity === severity);
  if (!wanted.some(isApart)) {
    const have = codes(got.map((d) => d.code));
    return sameCodes(have, wanted)
      ? []
      : [
          {
            key: null,
            text: `wanted ${severity}s ${codes(wanted).join(",")}, got ${have.join(",") || "none"}`,
          },
          ...codes(wanted)
            .filter((code) => !have.includes(code))
            .map((code) => ({ key: `no ${severity} ${code}`, text: "" })),
          ...have
            .filter((code) => !wanted.includes(code))
            .map((code) => ({ key: `${severity} ${code} not expected`, text: "" })),
        ];
  }
  const entries = wanted.map((entry) => {
    const { code: written, says, saysNot } = typeof entry === "string" ? { code: entry } : entry;
    const [, code = written, place] = PLACED_CODE.exec(written) ?? [];
    return { text: entryText(entry), code, place, says, saysNot };
  });
  const fitsEntry = (d, { code, place, says, saysNot }) =>
    d.code === code &&
    (place === undefined || atPlace(d.at, place)) &&
    (says === undefined || d.message.includes(says)) &&
    (saysNot === undefined || !d.message.includes(saysNot));
  const readsMessage = ({ says, saysNot }) => says !== undefined || saysNot !== undefined;
  const problems = [];
  for (const each of entries) {
    if (got.some((d) => fitsEntry(d, each))) continue;
    const other = answer.diagnostics.find((d) => d.severity !== severity && fitsEntry(d, each));
    problems.push({
      key: `${severity} ${each.text}`,
      text:
        other === undefined
          ? `no ${severity} ${each.text}`
          : `${severity} ${each.text} is ${/^[aeiou]/u.test(other.severity) ? "an" : "a"} ${other.severity}`,
    });
  }
  for (const d of got)
    if (!entries.some((each) => fitsEntry(d, each)))
      problems.push({
        key: `${severity} ${d.code} at ${d.at}`,
        text: `${severity} ${d.code} at ${d.at} ${
          entries.some((each) => each.code === d.code && readsMessage(each))
            ? `saying ${JSON.stringify(d.message)} `
            : ""
        }not expected`,
      });
  return problems;
}

/** An answer's outcome, with its refusal or error, or its diagnostics' codes and places. */
function said(answer) {
  if (answer.outcome === "refused")
    return `refused ${JSON.stringify(answer.refusal.what)} at ${answer.refusal.at}`;
  if (answer.outcome === "threw") return `threw ${answer.error}`;
  const diagnostics = answer.diagnostics.map((d) => `${d.code}@${d.at}`);
  return diagnostics.length === 0 ? answer.outcome : `${answer.outcome} ${diagnostics.join(",")}`;
}

const codes = (list) => [...new Set(list)].sort();
const sameCodes = (a, b) => JSON.stringify(codes(a)) === JSON.stringify(codes(b));
export const oneLine = (text) =>
  text.replaceAll("\\", "\\\\").replaceAll("\r", "\\r").replaceAll("\n", "\\n");
const codesOf = (answer, severity) =>
  codes(answer.diagnostics.filter((d) => d.severity === severity).map((d) => d.code));

/** Whether a plan's check fits an expected entry (the header's `checks`); a field this module does not name fits none. */
const fits = (check, entry) =>
  Object.entries(check).every(
    ([key, value]) =>
      PLACED.has(key) ||
      (UNWRITTEN.has(key) && !Object.hasOwn(entry, key)) ||
      (Object.hasOwn(entry, key) && json(entry[key]) === json(value)),
  ) &&
  Object.entries(entry).every(
    ([key, value]) => Object.hasOwn(check, key) && json(check[key]) === json(value),
  );
const checksText = (list) =>
  list.length === 0
    ? "none"
    : list
        .map((check) =>
          Object.entries(check)
            .filter(([key]) => !PLACED.has(key))
            .map(([, value]) => (typeof value === "string" ? value : json(value)))
            .join(" "),
        )
        .join(", ");
const json = (value) => JSON.stringify(value);

/** A run's judged events (the header's list), each as its `text` and, for a runtime failure, its `place` where named. */
function eventsOf(run) {
  if (run.threw !== undefined) return [{ text: `threw ${run.threw}` }];
  return (run.events ?? [])
    .filter((event) => !UNJUDGED.has(event) && !event.startsWith("requested: "))
    .map((event) => {
      const failure = FAILURE.exec(event);
      if (failure !== null) return { text: `fail ${failure[1]}`, place: failure[2] };
      const warning = /^warning (\S+)/u.exec(event);
      return { text: warning === null ? event : `warning ${warning[1]}` };
    });
}

/** Whether a run's stored entries (`null` where the output gives none) are `want`'s, the header's way. */
function sameStorage(stored, want) {
  if (!Array.isArray(stored)) return false;
  const text = (entries) =>
    JSON.stringify(
      entries
        .map(({ key, value }) => [key, canonical(value)])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  return text(stored) === text(want);
}

/** `value` with each object's fields in name order, so that two encodings compare by content. */
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;

/** A run's answer as a verdict line writes it: its events, then its storage where stated. */
const runText = ({ events, storage }) =>
  `${events.join(" | ")}${
    storage === undefined
      ? ""
      : storage === null
        ? " with no storage read"
        : ` with storage {${[...storage]
            .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            .map(({ key, value }) => `${JSON.stringify(key)}: ${JSON.stringify(canonical(value))}`)
            .join(", ")}}`
  }`;

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isTexts = (value) => Array.isArray(value) && value.every((each) => typeof each === "string");
/** Expected diagnostics, the header's form: codes, each alone or at a place, or with what its message says or not. */
const isCodes = (value) =>
  Array.isArray(value) &&
  value.every((each) =>
    isRecord(each)
      ? isCode(each.code) &&
        Object.keys(each).length > 1 &&
        Object.entries(each).every(
          ([key, text]) => ENTRY_FIELDS.has(key) && typeof text === "string" && text !== "",
        )
      : isCode(each),
  );
const isCode = (value) => typeof value === "string" && (!/\s/u.test(value) || isPlaced(value));
/** A run's expected events: texts, each `fail any` one of the header's form. */
const isEvents = (value) =>
  isTexts(value) && value.every((each) => !each.startsWith("fail any") || ANY_STOP.test(each));
/** A run's stored entries as `storage` states them: `{ key, value }` each, no key twice. */
const isStorage = (value) =>
  Array.isArray(value) &&
  value.every(
    (entry) =>
      isRecord(entry) &&
      Object.keys(entry).length === 2 &&
      typeof entry.key === "string" &&
      "value" in entry,
  ) &&
  new Set(value.map(({ key }) => key)).size === value.length;
/** One answer of a run: its events, or `{ events, storage }`. */
const isRunAnswer = (value) =>
  isEvents(value) ||
  (isRecord(value) &&
    Object.keys(value).every((key) => RUN_FIELDS.has(key)) &&
    isEvents(value.events) &&
    isStorage(value.storage));
/** A run's expected answer: one answer, or `{ anyOf }` of at least one. */
const isRunChoice = (value) =>
  isRunAnswer(value) ||
  (isRecord(value) &&
    Object.keys(value).length === 1 &&
    Array.isArray(value.anyOf) &&
    value.anyOf.length > 0 &&
    value.anyOf.every(isRunAnswer));
/** An input's expected runs: one choice for each run, or `{ paths }`, a choice for each path named. */
const isRun = (value) =>
  isRunChoice(value) ||
  (isRecord(value) &&
    Object.keys(value).length === 1 &&
    isRecord(value.paths) &&
    Object.keys(value.paths).length > 0 &&
    Object.entries(value.paths).every(([path, each]) => PATH_NAMES.has(path) && isRunChoice(each)));
/** A plan's expected checks: by place (`<path>:<line>`, either `null`), a list of `{ field, type?, place?, part? }`. */
const isChecks = (value) =>
  isRecord(value) &&
  Object.entries(value).every(
    ([at, list]) =>
      /^.+:(?:null|[1-9]\d*)$/u.test(at) &&
      Array.isArray(list) &&
      list.every(
        (entry) =>
          isRecord(entry) &&
          typeof entry.field === "string" &&
          Object.entries(entry).every(
            ([key, text]) => CHECK_FIELDS.has(key) && typeof text === "string",
          ),
      ),
  );

/** Whether `want` is one answer of the header's forms, not a case's `anyOf`. */
function isAnswer(want) {
  const kind = isRecord(want) ? [...ANSWERS.keys()].filter((key) => key in want) : [];
  const own = kind.length === 1 ? ANSWERS.get(kind[0]) : undefined;
  return (
    own !== undefined &&
    Object.keys(want).every((key) => own.has(key)) &&
    (want.refused === undefined || typeof want.refused === "string") &&
    (want.errors === undefined || want.errors === "any" || isCodes(want.errors)) &&
    (want.plan === undefined || want.plan === true) &&
    (want.warnings === undefined || isCodes(want.warnings)) &&
    (want.checks === undefined || isChecks(want.checks)) &&
    (want.runs === undefined || (isRecord(want.runs) && Object.values(want.runs).every(isRun)))
  );
}

/** The expected answers by case name; it throws `UnreadableOutput` where the file has another form. */
export function expectedOf(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new UnreadableOutput(`expected: ${error.message}`);
  }
  if (!isRecord(value)) throw new UnreadableOutput("expected: no JSON object of answers by case.");
  for (const [name, want] of Object.entries(value)) {
    const either =
      isRecord(want) &&
      Object.keys(want).length === 1 &&
      Array.isArray(want.anyOf) &&
      want.anyOf.length > 0 &&
      want.anyOf.every(isAnswer);
    if (!either && !isAnswer(want))
      throw new UnreadableOutput(
        `expected ${JSON.stringify(name)}: not one of { refused }, { errors, warnings? }, { plan, warnings?, checks?, runs? }, or { anyOf: [those] } (an error's or a warning's entry "<code>", "<code> at <path>:<line>[:<column>]" or { code: that, says?, saysNot? }, a text each and one at least; a place's checks a list of { field, type?, place?, part? }; a run's answer a list of events or { events, storage: [{ key, value }, each key once] }, or { anyOf: [those] }; an input's, that or { paths: { "<build> <continuation>": that } }).`,
      );
  }
  return new Map(Object.entries(value));
}
