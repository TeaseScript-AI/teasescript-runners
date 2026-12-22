// long-comment -- the contract of `probe.mjs --matrix`: what it joins, what a cell's code says, what it refuses
// `tools/probe.mjs --matrix ROWS:COLUMNS --cases <file.json> [<output.jsonl> | -]` (its header gives the exit
// statuses): an output of `probe.mjs --route [--run]` laid out by its case file's `axes` (`probe-route.mjs`' header),
// each case's record joined to it by name, with no build. ROWS and COLUMNS each name one or more axes, `,` between
// them; a row per value of the row axes, a column per value of the column axes, each in the case file's order of first
// appearance, as a Markdown table, `/` between a label's parts, each name or value written as a JSON string where it is
// empty or holds a space, line break, `"`, `\`, `/` or `|`. Every other axis a case gives is laid out within a cell: a
// code per value of those axes, in that order, a space between them, `-` where no case has it. A case's code is its
// modes' codes, one where they agree, else one per mode, `/` between them, in the order the records first give the
// modes, `-` for a mode its record lacks. A mode's code: `E<n>` errors, the n-th set of its error diagnostics' codes
// (warnings' not) met in the table's order, `W` a plan with a warning, `P` a plan with none, `R<n>` the n-th refusal
// sentence (`what`) met in that order, `T` threw; after a plan, `!` where a run failed or threw and `~` where one
// neither ended nor waits (stopped by the probe, or not admitted). `?` is a case with no record. Under the table: the
// codes' key (its `En` written `E` where no mode errors), the within-cell order and the modes' order where each
// applies, each code set (sorted, `, ` between, `no error code` for none) and refusal sentence by its code,
// `"<case>": <code>, left out: no axis <axis>, …` for each case the table leaves out, `"<case>": no case` for a record
// of no case, and a count. A case is left out where it lacks a ROWS or COLUMNS axis, or another axis a case that gives
// those all gives, as a file's plain controls beside its crossed grid do. It refuses (`fail`) two cases in the table
// with equal axes, and a ROWS:COLUMNS that does not name each axis at most once. It judges nothing.
import { recordsOf } from "./compare.mjs";
import { caseList } from "../probe-route.mjs";

const json = JSON.stringify;
/** A label part written as it is: any other is written as a JSON string. */
const PLAIN = /^[^\s"\\/|]+$/u;
/** The run statuses that add no mark: ended, or waiting for the player. */
const SETTLED = new Set(["halted", "waiting"]);

/**
 * The lines `probe.mjs --matrix` prints for `spec` (ROWS:COLUMNS), a case file's and an output's texts; `fail(message)`
 * ends the probe with exit 2. It throws `UnreadableOutput` where the output is of another form.
 */
export function matrixOf(spec, casesText, outputText, fail) {
  const [rows, columns] = axesAsked(spec, fail);
  const cases = caseList(casesText, fail);
  const records = recordsOf(outputText, "output");
  const asked = [...rows, ...columns];
  const lacking = (each, axes) => axes.filter((axis) => !Object.hasOwn(each.axes ?? {}, axis));
  const within = [
    ...new Set(
      cases
        .filter((each) => lacking(each, asked).length === 0)
        .flatMap((each) => Object.keys(each.axes)),
    ),
  ].filter((axis) => !asked.includes(axis));
  const named = [...asked, ...within];
  const laid = cases.filter((each) => lacking(each, named).length === 0);
  const placed = new Map();
  for (const each of laid) {
    const key = json(named.map((axis) => each.axes[axis]));
    if (placed.has(key))
      fail(
        `--matrix: the cases ${json(placed.get(key).name)} and ${json(each.name)} give equal axes.`,
      );
    placed.set(key, each);
  }
  const valuesOf = (axes) => {
    const values = new Map(
      laid.map((each) => axes.map((axis) => each.axes[axis])).map((v) => [json(v), v]),
    );
    return [...values.values()];
  };
  const [rowValues, columnValues, withinValues] = [rows, columns, within].map(valuesOf);
  const modes = [...new Set([...records.values()].flatMap((record) => Object.keys(record.route)))];

  const errorSets = new Map();
  const refusals = new Map();
  let disagree = false;
  const codeOf = (answer) => {
    if (answer.outcome === "errors") {
      const errors = answer.diagnostics.filter((d) => d.severity === "error");
      const set = [...new Set(errors.map((d) => String(d.code)))].sort().join(", ");
      if (!errorSets.has(set)) errorSets.set(set, `E${errorSets.size + 1}`);
      return errorSets.get(set);
    }
    if (answer.outcome === "threw") return "T";
    if (answer.outcome === "refused") {
      const what = String(answer.refusal.what);
      if (!refusals.has(what)) refusals.set(what, `R${refusals.size + 1}`);
      return refusals.get(what);
    }
    if (answer.outcome !== "plan") throw new TypeError(`no code for the outcome ${answer.outcome}`);
    const runs = answer.runs ?? [];
    const failed = runs.some((run) => run.threw !== undefined || run.status === "failed");
    const unsettled = runs.some(
      (run) => run.threw === undefined && run.status !== "failed" && !SETTLED.has(run.status),
    );
    const warned = answer.diagnostics.some((d) => d.severity === "warning");
    return `${warned ? "W" : "P"}${failed ? "!" : ""}${unsettled ? "~" : ""}`;
  };
  const caseCode = (each) => {
    if (each === undefined) return "-";
    const record = records.get(each.name);
    if (record === undefined) return "?";
    const codes = modes.map((mode) =>
      Object.hasOwn(record.route, mode) ? codeOf(record.route[mode]) : "-",
    );
    if (codes.every((code) => code === codes[0])) return codes[0] ?? "-";
    disagree = true;
    return codes.join("/");
  };
  const cellOf = (row, column) =>
    (within.length === 0 ? [[]] : withinValues)
      .map((inner) => caseCode(placed.get(json([...row, ...column, ...inner]))))
      .join(" ");

  const label = (parts) => parts.map((part) => (PLAIN.test(part) ? part : json(part))).join("/");
  const cellText = (parts) => label(parts).replaceAll("|", "\\|");
  const table = rowValues.map(
    (row) =>
      `| ${cellText(row)} | ${columnValues.map((column) => cellOf(row, column)).join(" | ")} |`,
  );
  // (after the table's, so that a left-out case's codes continue its numbering)
  const leftOut = cases
    .filter((each) => !laid.includes(each))
    .map(
      (each) =>
        `${json(each.name)}: ${caseCode(each)}, left out: no axis ${lacking(each, named)
          .map((axis) => label([axis]))
          .join(", ")}`,
    );
  const lines = [
    `| ${cellText(rows)} \\ ${cellText(columns)} | ${columnValues.map(cellText).join(" | ")} |`,
    `|${" --- |".repeat(columnValues.length + 1)}`,
    ...table,
    "",
    `${errorSets.size === 0 ? "E errors" : "En errors of a code set below"}, W a plan with a warning, P a plan with ` +
      "none, Rn a refusal below, T threw; after a plan, ! a run failed or threw, ~ a run neither ended nor waits; " +
      "? no record, - no case.",
  ];
  if (within.length > 0)
    lines.push(`In a cell, a code per ${label(within)}: ${withinValues.map(label).join(" ")}.`);
  if (disagree) lines.push(`Where modes disagree, a code per mode: ${modes.join(" / ")}.`);
  for (const [set, code] of errorSets) lines.push(`${code}: ${set === "" ? "no error code" : set}`);
  for (const [what, code] of refusals) lines.push(`${code}: ${what}`);
  lines.push(...leftOut);
  const names = new Set(cases.map((each) => each.name));
  const strays = [...records.keys()].filter((name) => !names.has(name));
  for (const name of strays) lines.push(`${json(name)}: no case`);
  const unrecorded = cases.filter((each) => !records.has(each.name)).length;
  lines.push(
    `${laid.length} cases in ${rowValues.length} rows and ${columnValues.length} columns; ${leftOut.length} left out; ${unrecorded} without a record; ${strays.length} records without a case`,
  );
  return lines;
}

/** The row and column axes `spec` names, or `fail`'s end where it is no ROWS:COLUMNS naming each axis at most once. */
function axesAsked(spec, fail) {
  const sides = spec.split(":").map((side) => side.split(","));
  const all = sides.flat();
  if (sides.length !== 2 || all.some((axis) => axis === "") || new Set(all).size !== all.length)
    fail(`--matrix takes ROWS:COLUMNS, axes' names with "," between them, each once, not ${spec}.`);
  return sides;
}
