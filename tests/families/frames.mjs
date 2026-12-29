// long-comment -- what the records claim, and the one rule for their opaque values, which every reader is held to
// The comparison's records (#3304): a header `{ <kind>: { frame, … } }`, the rows, the closing line (`KINDS`) and
// `{ end: { rows, digest, differences } }`. A record that decodes was ended by its writer: the end binds every byte
// before it, the row count and the work header's `--out` file, and the closing line is `tally`'s of the rows. Each
// writer (`framer`, `outFile`) checks a line against its position's form (`frame-forms.mjs`) before it appends it, and
// every field a reader reads is formed. Not claimed: that a record which decodes is one a writer could have written.
// An opaque value's form is another module's: `IDENTITY` (`baseline-key.mjs`' `identityOf`, or a MANIFEST's),
// `GLOBALS` (an area generator's, `sources.mjs`) and a reason's `binding` (the oracle library's `PlaceId`). A reader may
// pass one on, print it or compare it whole, never read a field of it for a count, a verdict or a selection.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { COUNTS, FORMS, FRAME, KINDS, SIDE } from "./frame-forms.mjs";

export { FORMS, FRAME, KINDS, SIDE };
export { partsApart } from "./frame-forms.mjs";

export const FAULTS = [
  "missing",
  "line",
  "header",
  "form",
  "torn",
  "digest",
  "rows",
  "tally",
  "sidecar",
];

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const only = (line, key) => isObject(line) && Object.keys(line).length === 1 && key in line;
const fault = (kind, why) => ({ fault: kind, why });

const TOKENS = {
  n: (value) => Number.isInteger(value) && value >= 0,
  "n+": (value) => Number.isInteger(value) && value > 0,
  int: Number.isInteger,
  num: (value) => typeof value === "number",
  t: (value) => typeof value === "string",
  "t+": (value) => typeof value === "string" && value !== "",
  bool: (value) => typeof value === "boolean",
  null: (value) => value === null,
  // (opaque: the header's rule)
  object: isObject,
  any: () => true,
};

const shapeOf = (form) => (form?.$ === "such" ? shapeOf(form.form) : form);
/** How many of `shape`'s literal fields `value` holds as given, or -1 where it holds one otherwise. */
const matched = (shape, value) => {
  let count = 0;
  for (const [field, of] of Object.entries(shape)) {
    const key = field.endsWith("?") ? field.slice(0, -1) : field;
    if (of?.$ !== "lit" || !Object.hasOwn(value, key)) continue;
    if (value[key] !== of.value) return -1;
    count += 1;
  }
  return count;
};
const isShape = (form) => isObject(form) && form.$ === undefined;
const requiredOf = (shape) => Object.keys(shape).filter((field) => !field.endsWith("?"));

/** Why `value` is not of `form`, at `at` (its path, for the message), else `undefined`. */
export function misfit(value, form, at) {
  if (typeof form === "string") return TOKENS[form](value) ? undefined : `${at}: no ${form}`;
  switch (form.$) {
    case "lit":
      return value === form.value ? undefined : `${at}: not ${JSON.stringify(form.value)}`;
    case "text":
      return typeof value === "string" && form.pattern.test(value)
        ? undefined
        : `${at}: no ${form.name}`;
    case "such":
      return misfit(value, form.form, at) ?? (form.holds(value) ? undefined : `${at}: ${form.why}`);
    case "oneOf": {
      const each = form.forms.map((one) => misfit(value, one, at));
      if (each.includes(undefined)) return undefined;
      const near = form.forms
        .map((one, index) => ({ shape: shapeOf(one), why: each[index] }))
        .filter(({ shape }) => isShape(shape) && isObject(value) && matched(shape, value) >= 0)
        .map((one) => ({
          ...one,
          lacking: requiredOf(one.shape).filter((field) => !Object.hasOwn(value, field)).length,
          matching: matched(one.shape, value),
        }))
        .sort((a, b) => a.lacking - b.lacking || b.matching - a.matching);
      const [best, next] = near;
      return best !== undefined &&
        (next === undefined || next.lacking > best.lacking || next.matching < best.matching)
        ? best.why
        : `${at}: of none of its ${form.forms.length} forms`;
    }
    case "list":
    case "tuple": {
      if (!Array.isArray(value)) return `${at}: no list`;
      const fixed = form.$ === "tuple" ? form.of : null;
      if (
        fixed === null
          ? value.length < form.min || value.length > form.max
          : value.length !== fixed.length
      )
        return `${at}: a list of ${value.length}`;
      for (const [index, item] of value.entries()) {
        const why = misfit(item, fixed === null ? form.of : fixed[index], `${at}[${index}]`);
        if (why !== undefined) return why;
      }
      return undefined;
    }
    case "keyed": {
      if (!isObject(value)) return `${at}: no object`;
      const keys = Object.keys(value);
      if (keys.length < form.min || keys.length > form.max) return `${at}: ${keys.length} fields`;
      for (const key of keys) {
        if (form.keys !== null && !form.keys.includes(key))
          return `${at}.${key}: no field of its form`;
        const why = misfit(value[key], form.of, `${at}.${key}`);
        if (why !== undefined) return why;
      }
      return undefined;
    }
    default: {
      if (!isObject(value)) return `${at}: no object`;
      for (const key of Object.keys(value))
        if (key.endsWith("?") || !(Object.hasOwn(form, key) || Object.hasOwn(form, `${key}?`)))
          return `${at}.${key}: no field of its form`;
      for (const [field, of] of Object.entries(form)) {
        const key = field.endsWith("?") ? field.slice(0, -1) : field;
        if (!Object.hasOwn(value, key)) {
          if (key === field) return `${at}.${key}: missing`;
          continue;
        }
        const why = misfit(value[key], of, `${at}.${key}`);
        if (why !== undefined) return why;
      }
      return undefined;
    }
  }
}

/** A work record's trees: its roots, and with `--baseline` the stored base before them. */
const treesOf = (header) => header.roots.length + (header.baseline === undefined ? 0 : 1);

/** Why `value`, at `position` of a record of `kind` whose header is `header`, is of no form there, else `undefined`. */
function positionMisfit(kind, position, value, header) {
  const name = position === "closing" ? KINDS[kind] : position;
  const why = misfit(value, FORMS[kind][position], name);
  if (why !== undefined || kind !== "work") return why;
  if (position === "row") {
    const trees = treesOf(header);
    for (const [at, run] of value.runs.entries())
      for (const part of ["work", "allowance", "ms", "questions", "peak"])
        if (run[part] !== undefined && run[part].length !== trees)
          return `row.runs[${at}].${part}: ${run[part].length} trees, its record's ${trees}`;
  }
  if (position === "end" && (value.differences === null) !== (header.out === null))
    return "end.differences: not as its header's out names an --out file";
  return undefined;
}

/** Per kind, a closing line's tallied fields: `start(header)`, then `add(into, row)` for each row. */
export const tally = {
  work: {
    start: (header) => ({
      area: header.area,
      sources: 0,
      ...Object.fromEntries(COUNTS.map((count) => [count, 0])),
      crashed: { base: 0, head: 0 },
      nearCap: { base: 0, head: 0 },
      units: header.units,
      timeout: header.timeout,
      memory: header.memory,
      heapLimit: header.heapLimit,
      capabilities: header.capabilities,
    }),
    add(into, row) {
      into.sources += 1;
      for (const [count, n] of Object.entries(row.counts)) into[count] += n;
      // (a total from before #5429 holds no `retried`: tallied only where a row was retried)
      if (row.retried !== undefined) into.retried = (into.retried ?? 0) + 1;
      for (const tree of ["base", "head"]) {
        if (row.crashed?.[tree] === true) into.crashed[tree] += 1;
        if (row.nearCap?.some((near) => near.tree === tree)) into.nearCap[tree] += 1;
      }
    },
  },
  set: {
    start: () => ({
      sources: 0,
      runs: 0,
      differing: 0,
      workOnly: 0,
      unitsMoved: 0,
      unitsUp: 0,
      stalled: 0,
      uncharged: 0,
    }),
    add(into, row) {
      into.sources += 1;
      countSet(into, row);
    },
  },
  aside: {
    start: () => ({ rows: 0, agreed: 0 }),
    add(into, row) {
      into.rows += 1;
      if (row.planEqual && row.asideEqual) into.agreed += 1;
    },
  },
};

const differingOf = (row) =>
  row.modes.reduce(
    (sum, { same, demands = [], stops, questions }) =>
      sum +
      (same ? 0 : 1) +
      demands.length +
      (stops?.sameSet === false ? 1 : 0) +
      (stops?.differ?.length ?? 0) +
      (questions === undefined
        ? 0
        : (questions.analysis === questions.analysisHead ? 0 : 1) + questions.differ.length),
    0,
  );

/**
 * A set row into `summary`'s counts. Its runs apart come from its modes (`differingOf`); its runs are the row's, as its
 * modes omit the demand runs that agreed.
 */
export function countSet(summary, row) {
  if (row.stalled !== undefined) summary.stalled += 1;
  else if (row.uncharged !== undefined) summary.uncharged += 1;
  else {
    const differing = differingOf(row);
    summary.runs += row.runs;
    summary.differing += differing;
    const work = row.modes.filter(
      ({ same, base: b, head: h }) =>
        !same &&
        b.plan === h.plan &&
        b.diagnostics === h.diagnostics &&
        b.error === h.error &&
        b.questions === h.questions,
    );
    if (differing === 0 || work.length !== differing) return 0;
    summary.workOnly += 1;
    for (const { base: b, head: h } of work) {
      summary.unitsMoved += h.units - b.units;
      if (h.units > b.units) summary.unitsUp += 1;
    }
    return work.length;
  }
  return 0;
}

/** Where a closing line `closing` is not `tally` of its rows `into` holds (the fields apart), else `undefined`. */
function tallyApart(kind, into, closing) {
  const apart = Object.keys(into).filter(
    (field) => !isDeepStrictEqual(into[field], closing[field]),
  );
  if (kind === "work" && into.retried === undefined && (closing.retried ?? 0) !== 0)
    apart.push("retried");
  if (kind === "set" && closing.resumed > closing.sources) apart.push("resumed");
  return apart.length === 0 ? undefined : apart.join(", ");
}

const sourceOf = (line) => JSON.stringify([line.generator, line.source]);
/** What an `--out` line counts of its source (`SIDE`'s forms, by the field each alone holds). */
const sideCount = (line) =>
  "stalled" in line
    ? "stalled"
    : "uncharged" in line
      ? "uncharged"
      : "thrown" in line
        ? "exceptions"
        : "uncompared" in line
          ? "uncompared"
          : "nearCap" in line
            ? "nearCap"
            : "head" in line
              ? "differences"
              : "unanswered";
const SIDE_COUNTS = ["stalled", "uncharged", "exceptions", "unanswered", "differences"];

/**
 * Where an `--out` file's lines are not what the rows count, by generator and source name (not by key), else `undefined`.
 */
function sidecarApart(rows, side) {
  const counted = new Map();
  const of = (line) => {
    const key = sourceOf(line);
    if (!counted.has(key))
      counted.set(key, {
        rows: {
          ...Object.fromEntries(SIDE_COUNTS.map((c) => [c, 0])),
          uncompared: [0, 0],
          nearCap: 0,
        },
        side: {
          ...Object.fromEntries(SIDE_COUNTS.map((c) => [c, 0])),
          uncompared: [0, 0],
          nearCap: 0,
        },
      });
    return counted.get(key);
  };
  for (const row of rows) {
    const { rows: into } = of(row);
    for (const count of SIDE_COUNTS) into[count] += row.counts[count] ?? 0;
    if (row.counts.uncompared !== undefined)
      into.uncompared = [into.uncompared[0] + 1, into.uncompared[1] + row.counts.uncompared];
    if (row.nearCap !== undefined) into.nearCap += 1;
  }
  for (const line of side) {
    const { side: into } = of(line);
    const count = sideCount(line);
    if (count === "uncompared")
      into.uncompared = [into.uncompared[0] + 1, into.uncompared[1] + line.uncompared.length];
    else into[count] += 1;
  }
  const apart = [...counted].find(([, { rows: r, side: s }]) => !isDeepStrictEqual(r, s));
  return apart === undefined ? undefined : `its lines of ${apart[0]} are not those its rows count`;
}

/** `value` as a record's line: its `JSON.stringify` and a line end. */
const lineOf = (value) => `${JSON.stringify(value)}\n`;

/**
 * An `--out` file's writer through `append(text)`: `put(line)` appends a line once it is of `SIDE`'s form, else ends
 * the run (`refused`); `counted()` is its lines' count and sha256 as written, which the work record's end names.
 */
export function outFile(append, refused) {
  const digest = createHash("sha256");
  let rows = 0;
  return {
    put(value) {
      const text = lineOf(value);
      const why = misfit(JSON.parse(text), SIDE, "line");
      if (why !== undefined) refused(`--out file: would write a line of no form (${why})`);
      digest.update(text);
      rows += 1;
      append(text);
    },
    counted: () => ({ rows, digest: digest.copy().digest("hex") }),
  };
}

/**
 * A framed record's writer of `kind` through `append(text)`, which adds text to its file (the writer's own write, so
 * that a stored baseline's tools write only where their gate shows, `writes.mjs`); the file already holds `prefix`, the
 * bytes of a header (`header`, its payload) and the rows `rows` (a resumed record's; none for a new one). A line of no
 * form at its position, or a closing line other than `tally`'s of the rows, ends the run (`refused`), never written.
 */
export function framer(
  kind,
  append,
  { prefix = Buffer.alloc(0), header = null, rows = [], refused },
) {
  const digest = createHash("sha256").update(prefix);
  let ran = header;
  let into = header === null ? null : tally[kind].start(header);
  for (const row of rows) tally[kind].add(into, row);
  let count = rows.length;
  /** `line` appended once its payload, as it reads back, is of the form at `position`, with `apart` too if given. */
  const put = (position, line, payloadOf, apart = () => undefined) => {
    const text = lineOf(line);
    const payload = payloadOf(JSON.parse(text));
    const why = positionMisfit(kind, position, payload, ran) ?? apart(payload);
    if (why !== undefined) refused(`${kind} record: would write a line of no form (${why})`);
    digest.update(text);
    append(text);
    return payload;
  };
  return {
    header(value) {
      ran = JSON.parse(lineOf(value));
      into = tally[kind].start(ran);
      put("header", { [kind]: value }, (line) => line[kind]);
    },
    row(value) {
      tally[kind].add(
        into,
        put("row", value, (line) => line),
      );
      count += 1;
    },
    close(value) {
      put(
        "closing",
        { [KINDS[kind]]: value },
        (line) => line[KINDS[kind]],
        (closing) => {
          const apart = tallyApart(kind, into, closing);
          return apart === undefined ? undefined : `${KINDS[kind]}: not its rows' tally (${apart})`;
        },
      );
    },
    /** The end line, with the `--out` file's `counted()` (`outFile`), or `null` where there is none. */
    end(differences) {
      const end = { rows: count, digest: digest.digest("hex"), differences };
      const why = positionMisfit(kind, "end", end, ran);
      if (why !== undefined) refused(`${kind} record: would write a line of no form (${why})`);
      append(lineOf({ end }));
    },
  };
}

function objectsOf(bytes, name) {
  const parsed = [];
  for (let from = 0, at = 1; from < bytes.length; at += 1) {
    const to = bytes.indexOf(0x0a, from);
    const line = bytes.subarray(from, to);
    let value;
    try {
      value = JSON.parse(line.toString("utf8"));
    } catch {
      return fault("line", `${name}:${at}: no JSON object`);
    }
    if (!isObject(value)) return fault("line", `${name}:${at}: no JSON object`);
    // (one rule for its bytes: UTF-8, each key once, no space, the line end alone, as `JSON.stringify` writes it; a value
    // too deep for the serializer's stack is no line a writer wrote)
    let text;
    try {
      text = JSON.stringify(value);
    } catch {
      text = undefined;
    }
    if (text === undefined || !Buffer.from(text).equals(line))
      return fault("line", `${name}:${at}: not its own JSON serialization`);
    parsed.push({ value, start: from });
    from = to + 1;
  }
  return { parsed };
}

function wholeLines(bytes, name) {
  if (bytes.length === 0) return { parsed: [] };
  if (bytes.at(-1) !== 0x0a) return fault("torn", `${name} does not end with a whole line`);
  return objectsOf(bytes, name);
}

/** Whether `value` is a header line of `kind` of this frame (its payload's form apart). */
const headerLine = (value, kind) =>
  only(value, kind) && isObject(value[kind]) && value[kind].frame === FRAME;

/** Where the rows `rows` (from line 2 on) of a record whose header is `header` are of no row form, else `undefined`. */
function rowsMisfit(kind, rows, header, name) {
  for (const [at, row] of rows.entries()) {
    const why = positionMisfit(kind, "row", row, header);
    if (why !== undefined) return `${name}:${at + 2}: ${why}`;
  }
  return undefined;
}

export function decodeBytes(bytes, kind, file) {
  const lines = wholeLines(bytes, file);
  if (lines.fault !== undefined) return lines;
  const parsed = lines.parsed.map(({ value }) => value);
  if (!headerLine(parsed[0], kind))
    return fault(
      "header",
      `${file} opens with no ${kind} header of frame ${FRAME} (a record written before #3304: read it with the collector of its campaign's submitting commit)`,
    );
  const header = parsed[0][kind];
  const last = parsed.at(-1);
  if (parsed.length < 3 || !only(last, "end") || !only(parsed.at(-2), KINDS[kind]))
    return fault("torn", `${file} ends without its ${KINDS[kind]} and end lines`);
  const rows = parsed.slice(1, -2);
  const closing = parsed.at(-2)[KINDS[kind]];
  const why =
    positionMisfit(kind, "header", header, header) ??
    rowsMisfit(kind, rows, header, file) ??
    positionMisfit(kind, "closing", closing, header) ??
    positionMisfit(kind, "end", last.end, header);
  if (why !== undefined) return fault("form", why.startsWith(file) ? why : `${file}: ${why}`);
  if (last.end.digest !== sha(bytes.subarray(0, lines.parsed.at(-1).start)))
    return fault("digest", `${file}'s bytes are not those its end line names`);
  if (last.end.rows !== rows.length)
    return fault("rows", `${file} holds ${rows.length} rows, its end line ${last.end.rows}`);
  const into = tally[kind].start(header);
  for (const row of rows) tally[kind].add(into, row);
  const apart = tallyApart(kind, into, closing);
  if (apart !== undefined)
    return fault("tally", `${file}: its ${KINDS[kind]} is not its rows' tally (${apart})`);
  const read = { header, rows, closing, end: last.end, sidecar: null };
  if (kind !== "work" || header.out === null) return read;
  const named = last.end.differences;
  const sidecar = path.resolve(path.dirname(file), header.out);
  let side;
  try {
    side = readFileSync(sidecar);
  } catch {
    return fault("sidecar", `${sidecar}: no file, which ${file} names`);
  }
  if (named.rows !== lineCount(side) || named.digest !== sha(side))
    return fault("sidecar", `${sidecar} is not the --out file ${file} ended with`);
  const of = sideLines(side, sidecar);
  if (of.fault !== undefined) return fault("sidecar", of.why);
  const differ = sidecarApart(rows, of.parsed);
  return differ === undefined
    ? { ...read, sidecar: of.parsed }
    : fault("sidecar", `${sidecar}: ${differ}, ${file}'s`);
}

const lineCount = (bytes) => bytes.reduce((n, byte) => n + (byte === 0x0a ? 1 : 0), 0);

function sideLines(bytes, name) {
  const read = wholeLines(bytes, name);
  if (read.fault !== undefined) return read;
  const parsed = read.parsed.map(({ value }) => value);
  if (Object.keys(KINDS).some((kind) => only(parsed[0], kind)))
    return fault("header", `${name} is a framed record, which is read whole: give it as one`);
  for (const [at, line] of parsed.entries()) {
    const why = misfit(line, SIDE, "line");
    if (why !== undefined) return fault("form", `${name}:${at + 1}: ${why}`);
  }
  return { parsed };
}

export function decode(file, kind) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    return fault("missing", `${file}: no file`);
  }
  return decodeBytes(bytes, kind, file);
}

export function kindOf(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    return null;
  }
  const end = bytes.indexOf(0x0a);
  let first;
  try {
    first = JSON.parse(bytes.subarray(0, end === -1 ? bytes.length : end).toString("utf8"));
  } catch {
    return null;
  }
  return Object.keys(KINDS).find((kind) => only(first, kind)) ?? null;
}

/**
 * What a record of `kind` holds for a run that goes on with it (`plans.mjs`'s resume). Its header is not compared with
 * the run's (#3366).
 */
export function resumable(bytes, kind, name) {
  if (bytes.length === 0) return { prefix: Buffer.alloc(0), header: null, rows: [] };
  const ended = decodeBytes(bytes, kind, name);
  if (ended.fault === undefined) {
    const kept = objectsOf(bytes, name).parsed;
    return { prefix: bytes.subarray(0, kept.at(-2).start), header: ended.header, rows: ended.rows };
  }
  if (ended.fault !== "torn") return ended;
  const whole = bytes.subarray(0, bytes.lastIndexOf(0x0a) + 1);
  const read = objectsOf(whole, name);
  if (read.fault !== undefined) return read;
  const kept = [...read.parsed];
  if (kept.length === 0) return { prefix: Buffer.alloc(0), header: null, rows: [] };
  if (!headerLine(kept[0].value, kind))
    return fault(
      "header",
      `${name} opens with no ${kind} header of frame ${FRAME}: give a new file`,
    );
  const header = kept[0].value[kind];
  const last = kept.at(-1).value;
  // (the writer's closing line and its end are two writes: a cut after the first leaves the closing line, dropped)
  if (
    kept.length > 1 &&
    only(last, KINDS[kind]) &&
    positionMisfit(kind, "closing", last[KINDS[kind]], header) === undefined
  )
    kept.pop();
  const rows = kept.slice(1).map(({ value }) => value);
  const why =
    positionMisfit(kind, "header", header, header) ?? rowsMisfit(kind, rows, header, name);
  if (why !== undefined) return fault("form", why.startsWith(name) ? why : `${name}: ${why}`);
  const end = kept.length === read.parsed.length ? whole.length : read.parsed[kept.length].start;
  return { prefix: whole.subarray(0, end), header, rows };
}

export function sidecarOf(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    return fault("missing", `${file}: no file`);
  }
  return sideLines(bytes, file);
}
