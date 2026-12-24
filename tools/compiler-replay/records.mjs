// The one normalisation of the runners' records for the evidence report (#2796): each runner's record file read into one
// table, a field mapping that decides nothing. Each record is checked against its raw form's closed description
// (`forms.mjs`) before one field of it is projected. It exports the two table readers and the JSON-line parser, which the
// report's loader (`evidence-inputs.mjs`) alone calls.
//
// A row of the table is one record, one source:
//   id       the source's id: the set's `[name, key]` (names repeat, #2254), a package's `[root, name]`, as JSON
//   name     how the report names it; a package's the loader replaces by its label (`packageLabels`)
//   invalid  why the record matches none of its raw forms (the first field that does not), else null: such a record's
//            source is malformed, none of its fields read
//   input    a package's input digest (`inputOf`), which the report holds against the one submitted; the set's none
//   failed   `{ reason, bound }` where the record says the infrastructure failed the source (a stall, a kill, the
//            safety net: `bound` where the time bound was reached), else null
//   modes    each mode the record holds, in its order: `{ mode, facts, apart, fields, work }`, a package's other runs
//            beside its analysis in `beside`, by role: `compile`, a creator's, and `route`, the research route's, each
//            `{ facts, apart, fields }`; a route that one tree alone ran has none, its compiles' move saying why
// In a mode, `facts` is each tree's (`[base, head]`), as `outcome.mjs`'s header names them; `apart` the recorded part
// the two trees' digests are apart at (`apartAt`), or null; `fields` every recorded part the trees are apart in, and the
// charged units, the units and the questions with whether the head has fewer or more; `work` each tree's charged units
// and allowance. A package file's line that is no JSON throws, and so does a set shard's file the decoder refuses
// (`frames.mjs`), a missing one included: the loader names it.
import { readFileSync } from "node:fs";
import { decode } from "../../tests/families/frames.mjs";
import { FORMS, faultOf } from "./forms.mjs";
import { ROLES, apartAt } from "./outcome.mjs";

/** `text`'s JSON lines, blank ones aside; a line that is no JSON throws, numbered among those. */
export const jsonLinesOf = (text) =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, at) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`line ${at + 1} is no JSON`);
      }
    });

/** A file's JSON lines, or none where it cannot be read (a package shard's records). */
function linesOf(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return jsonLinesOf(text);
}

/** How many questions a run asked, the count its `questions` begins with, or the units it charged. */
const COUNTED = {
  questions: (run) => Number.parseInt(run.questions, 10),
  units: (run) => run.units,
};
/** What two runs in `role` differ in: `apart` and `fields`, as the header names them. */
function compared(base, head, role) {
  const differing = [...ROLES[role], "units"].filter(
    (field) => JSON.stringify(base[field]) !== JSON.stringify(head[field]),
  );
  const fields = differing.map((field) => {
    const [was, is] = [base, head].map(COUNTED[field] ?? (() => 0));
    return `${field}${is < was ? " (fewer)" : is > was ? " (more)" : ""}`;
  });
  return { apart: apartAt(role, (part) => differing.includes(part)), fields };
}
const work = (t) => ({ units: t.units, allowance: t.allowance });
const nameOf = (r) =>
  typeof r?.name === "string" && r.name !== "" ? r.name : "a record without a name";

/**
 * `r` checked against `form`: its row from `read` where it matches, else a row naming why not; a package's without the
 * value found there, which could hold its text.
 */
function rowOf(form, r, id, name, read) {
  const { fault } = faultOf(FORMS[form], r);
  const invalid =
    form === "package record" ? (fault?.replace(/ is .*, not /su, " is not ") ?? null) : fault;
  if (fault !== null) return { id, name, invalid, input: null, failed: null, modes: [] };
  return { id, name, invalid: null, ...read(r) };
}

// The set's record (`plans.mjs`), one compile per mode and tree.
const setFacts = (c) => ({
  stopped: c.stopped,
  refusal: c.outside,
  place: c.thrown,
  analysed: c.analysed,
  result: c.plan != null,
});
const setRow = (r) =>
  rowOf("set record", r, JSON.stringify([r?.name, r?.key]), nameOf(r), () => ({
    input: undefined,
    failed:
      r.stalled !== undefined || r.uncharged !== undefined
        ? { reason: r.stalled ?? r.uncharged, bound: r.uncharged !== undefined }
        : null,
    modes: (r.modes ?? []).map((m) => ({
      mode: m.mode,
      facts: [setFacts(m.base), setFacts(m.head)],
      ...compared(m.base, m.head, "set"),
      work: [work(m.base), work(m.head)],
    })),
  }));

// A package's record (`packages.mjs`): per mode and tree, the core's analysis, a creator's compile and the research
// route's.
const analysisFacts = (a) => ({
  stopped: a.stopped,
  refusal: null,
  place: a.error,
  analysed: a.analysed,
  result: a.answers !== undefined,
});
// (a route's refusal is its outcome, never also its throw; whether the checker saw the package is its compile's fact, as
// the analysis has no request for some that do reach it, or its analysis's where no compile is recorded)
const routeFacts = (route, analysed) => ({
  stopped: route.stopped,
  refusal: route.outside,
  place: route.outside === null ? route.error : null,
  analysed,
  result: route.plan !== null,
});
/** A package's `role`, its facts from a run by `read`, where both trees of the mode `m` ran it. */
const besideOf = (m, role, read) =>
  m.base[role] === undefined || m.head[role] === undefined
    ? {}
    : {
        [role]: {
          facts: [read(m.base), read(m.head)],
          ...compared(m.base[role], m.head[role], role),
        },
      };
const packageRow = (r) =>
  rowOf(
    "package record",
    r,
    JSON.stringify([r?.root, r?.name]),
    r?.root === 0 || !Number.isInteger(r?.root) ? nameOf(r) : `${nameOf(r)} (folder ${r.root + 1})`,
    () => ({
      input: r.input,
      failed:
        r.incomplete === undefined
          ? null
          : { reason: r.incomplete, bound: r.incomplete.startsWith("safety net") },
      modes: (r.modes ?? []).map((m) => ({
        mode: m.mode,
        facts: [analysisFacts(m.base.analysis), analysisFacts(m.head.analysis)],
        ...compared(m.base.analysis, m.head.analysis, "analysis"),
        beside: {
          ...besideOf(m, "compile", ({ compile }) => routeFacts(compile, compile.analysed)),
          ...besideOf(m, "route", ({ route, compile, analysis }) =>
            routeFacts(route, (compile ?? analysis).analysed),
          ),
        },
        work: [work(m.base.analysis), work(m.head.analysis)],
      })),
    }),
  );

export function readSet(file, admit = () => undefined) {
  const read = decode(file, "set");
  if (read.fault !== undefined) throw new Error(read.why);
  const fault = admit(read.header);
  if (fault !== undefined) throw new Error(fault);
  return read.rows.map(setRow);
}
/** A package shard's records (`packages.jsonl`) as the table. */
export const readPackages = (file) => linesOf(file).map(packageRow);
