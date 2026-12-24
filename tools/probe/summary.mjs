// long-comment -- the contract of `probe.mjs --summary`: the two record forms and the line
// `tools/probe.mjs --summary` (its header gives the usage and the exit statuses): a short form of the route's records
// (#5247), one line per case and group of agreeing answers, as a builder reads a base against a head.
// It reads either record form, one JSON object per line:
// - `tools/probe.mjs --route`'s lines (`probe-route.mjs`' header): each group of `modes`;
// - `tests/families/differential.mjs`' records (`tests/families/README.md`, "Differential records"): the candidate
//   route's and the core's modes, each grouped by equal answers.
// A record written before #5759 also holds the published compile's answer (`today`, `checker`), which no line shows; a
// summary written then holds its line (`"<case>" | today | …`, `checker` alike), which is read and dropped.
// Each line is `"<case>" | <side> | <answer>`, the case's name as a JSON string. A side is `route <modes>` or
// `core <modes>`, a group of modes by name in their order, `/` between them. An answer is its outcome, the diagnostics
// (severity, code, place), the plan's checks (place, field, type, the place's name, a part check's part), the runs (an
// input, with `(<build> <continuation>)` where the record plays it on paths, its end, its failure's code and place, on
// a `--route` line also its message, `«<message>»`, and `said ` and the lines it said, joined by ` + ` and cut after
// 200 characters with `…`), and `--at`'s items where given. A refusal reads `refused: <what>`, on a `--route` line
// `refused: <what> at <place> «<text>»`, then `, because <because>` where the record gives the refusal's reason, and
// the diagnostics beside the refusal (`shown`) where it has any, as `shown beside it <severity> <code> <place>`, and an
// answer that threw `threw: <error>`. Diagnostics' messages are left out.
// A line break in a side or an answer is written `\n` (and `\` as `\\`), so each line is one line. It judges nothing.

import { runName } from "./compare.mjs";

const SEPARATOR = " | ";
const SAID_LENGTH = 200;
const LINE = /^("(?:[^"\\]|\\.)*") \| ((?:route|core)(?: [^|]+)?) \| (.*)$/u;
const RETIRED = /^"(?:[^"\\]|\\.)*" \| (?:today|checker) \| /u;

/** The summary lines of one record, of either form; it throws on a record of neither. */
export function summaryOf(record) {
  const name = JSON.stringify(record.name);
  const line = (side, text) => `${name}${SEPARATOR}${oneLine(side)}${SEPARATOR}${oneLine(text)}`;
  if (isRouteRecord(record)) {
    return record.modes.map((group) =>
      line(`route ${group.join(" / ")}`, answerText(record.route[group[0]])),
    );
  }
  if (!isDifferentialRecord(record)) throw new TypeError("neither record form");
  const lines = [];
  for (const [part, of] of [
    ["route", record.candidate],
    ["core", record.core],
  ]) {
    if (of === undefined) continue;
    if (of.threw !== undefined || of.unparsed === true) {
      lines.push(line(part, of.threw !== undefined ? `threw: ${of.threw}` : "unparsed"));
      continue;
    }
    const text = part === "core" ? coreText : recordText;
    for (const [said, modes] of Map.groupBy(listOf(of.modes), (mode) => text(mode)))
      lines.push(line(`${part} ${modes.map(({ mode }) => mode).join(" / ")}`, said));
  }
  return lines;
}

function isRouteRecord(record) {
  return (
    typeof record.name === "string" &&
    isObject(record.route) &&
    Array.isArray(record.modes) &&
    record.modes.every(
      (group) =>
        Array.isArray(group) &&
        group.length > 0 &&
        group.every((mode) => typeof mode === "string" && isObject(record.route[mode])),
    )
  );
}

function isDifferentialRecord(record) {
  return (
    typeof record.name === "string" &&
    isObject(record.candidate) &&
    (record.core === undefined || isObject(record.core))
  );
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** `value` where it is an array, `[]` where it is absent; it throws on anything else. */
function listOf(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError("not a list");
  return value;
}

const oneLine = (text) =>
  String(text).replaceAll("\\", "\\\\").replaceAll("\r", "\\r").replaceAll("\n", "\\n");

/** A `--route` answer, with its `--at` items whatever its outcome. */
function answerText(answer) {
  const parts = [];
  if (answer.outcome === "refused") {
    parts.push(refusalText(answer.refusal ?? {}));
    const beside = listOf(answer.shown).map(diagnosticText);
    if (beside.length > 0) parts.push(listed("shown beside it", beside));
  } else if (answer.outcome === "threw") parts.push(`threw: ${answer.error}`);
  else {
    parts.push(answer.outcome ?? "?");
    parts.push(listed("diagnostics", listOf(answer.diagnostics).map(diagnosticText)));
    if (answer.checks !== undefined)
      parts.push(listed("checks", listOf(answer.checks).map(checkText)));
    if (answer.runs !== undefined)
      parts.push(listed("runs", listOf(answer.runs).map(routeRunText)));
  }
  if (answer.items !== undefined) parts.push(`items ${JSON.stringify(answer.items)}`);
  return parts.join("; ");
}

const diagnosticText = (d) => `${d.severity} ${d.code} ${d.at}`;

function refusalText({ what, at, text, limit, because }) {
  const reason = because === undefined ? "" : `, because ${because}`;
  return `refused: ${what} at ${at} «${text}»${limit === true ? " (a limit)" : ""}${reason}`;
}

/** A plan check of `planCheckList`: its place, field, type, name and part. */
function checkText({ path, line, field, type, place, part }) {
  return [`${path}:${line}`, field, type, place, part]
    .filter((value) => value !== undefined)
    .join(" ");
}

/** What a message's event starts with: `say: <text>`, or `say at <time> ms: <text>`, whose time stays with its text. */
const SAY = /^say(?:: | at )/u;

/**
 * A `--route --run` run: its input and path (`runName`), its end or what it threw, its failure's code, place and
 * message (`probe.mjs`' `runtime failure <code> at <place>: <message>`, the place a file path with or without its line
 * and column), and what it said.
 */
function routeRunText(run) {
  if (run.threw !== undefined) return `${runName(run)}: threw ${run.threw}`;
  const failure = [...listOf(run.events)]
    .reverse()
    .find((event) => typeof event === "string" && event.startsWith("runtime failure "));
  const found =
    failure === undefined
      ? null
      : (/^runtime failure (\S+) at (.+?:\d+:\d+): (.*)$/su.exec(failure) ??
        /^runtime failure (\S+) at ([^:]*): (.*)$/su.exec(failure) ??
        /^runtime failure (\S+)/su.exec(failure));
  const fault =
    found === null
      ? ""
      : ` ${[found[1], found[2]].filter((part) => part !== undefined && part !== "").join(" ")}${
          found[3] === undefined ? "" : ` «${found[3]}»`
        }`;
  const lines = [...listOf(run.events)]
    .filter((event) => typeof event === "string" && SAY.test(event))
    .map((event) => event.replace(SAY, ""));
  const said = lines.join(" + ");
  const characters = [...said];
  const cut =
    characters.length > SAID_LENGTH ? `${characters.slice(0, SAID_LENGTH).join("")}…` : said;
  return `${runName(run)}: ${run.summary ?? run.status}${fault}${lines.length === 0 ? "" : ` said ${cut}`}`;
}

/** A candidate mode's answer of a differential record. */
function recordText(answer) {
  if (answer === undefined) return "none";
  if (answer.threw !== undefined) return `threw: ${answer.threw}`;
  if (answer.outside !== undefined) return `refused: ${answer.outside}`;
  const parts = [answer.plan === null || answer.plan === undefined ? "no plan" : "plan"];
  parts.push(
    listed(
      "diagnostics",
      listOf(answer.diagnostics).map(
        (d) => `${d.severity} ${d.code} ${d.path}:${d.line}:${d.column}`,
      ),
    ),
  );
  if (answer.plan?.checks !== undefined)
    parts.push(listed("checks", listOf(answer.plan.checks).map(checkText)));
  if (answer.runs !== undefined) parts.push(listed("runs", listOf(answer.runs).map(recordRunText)));
  return parts.join("; ");
}

/** A differential record's run: its globals, then its end, what it said and its failure, or what it threw. */
function recordRunText(run) {
  const globals = JSON.stringify(run.globals ?? {});
  if (run.threw !== undefined) return `${globals} threw ${run.threw}`;
  const said = listOf(run.said)
    .map((s) => (typeof s === "string" ? s : s.text))
    .join(" + ");
  const failure = typeof run.failure === "string" ? run.failure : run.failure?.code;
  return `${globals} ${run.status}${said === "" ? "" : ` said ${said}`}${failure ? ` ${failure}` : ""}`;
}

/** A core mode of a differential record: its outcome and its diagnostics' classes, kinds, codes and places. */
function coreText(mode) {
  if (mode.threw !== undefined) return `threw: ${mode.threw}`;
  const diagnostics = listOf(mode.diagnostics).map((d) =>
    [d.class, d.kind, d.code, `${d.path}:${d.line}`].filter((part) => part !== undefined).join(" "),
  );
  return `${mode.outcome}; ${listed("diagnostics", diagnostics)}`;
}

const listed = (label, items) => `${label} ${items.length === 0 ? "none" : items.join(", ")}`;

/**
 * The summary lines of a file's text: its records summarized, or, where it holds lines already, those lines. `null`
 * where a row is neither a record of either form nor a whole line, or the file mixes the two.
 */
export function linesOf(text) {
  const rows = text.split("\n").filter((row) => row.trim() !== "");
  if (rows.length === 0 || !rows[0].startsWith("{")) {
    const kept = rows.filter((row) => !RETIRED.test(row));
    return kept.every((row) => LINE.test(row)) ? kept : null;
  }
  const lines = [];
  for (const row of rows) {
    try {
      const record = JSON.parse(row);
      if (!isObject(record)) return null;
      lines.push(...summaryOf(record));
    } catch {
      return null;
    }
  }
  return lines;
}
