import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  FAULTS,
  FORMS,
  KINDS,
  SIDE,
  decode,
  decodeBytes,
  misfit,
  tally,
} from "../../tests/families/frames.mjs";
import { filled, framed, mode } from "./test-fixtures.mjs";

const shapeIn = (form, value) =>
  form.$ === "oneOf"
    ? shapeIn(
        form.forms.find((one) => misfit(value, one, "") === undefined),
        value,
      )
    : form.$ === "such"
      ? shapeIn(form.form, value)
      : form;
const wrongFor = (form) =>
  [{}, [], "x", -1, 1.5, true, null].find((value) => misfit(value, form, "") !== undefined);
const twice = (value) => {
  const [key] = Object.keys(value);
  return `{${JSON.stringify(key)}:${JSON.stringify(value[key])},${JSON.stringify(value).slice(1)}`;
};

test("a record reads whole, or gives one fault of the closed list naming it; its form faults come from the forms themselves (#3304)", () => {
  const folder = mkdtempSync(join(tmpdir(), "compiler-replay-frames-"));
  try {
    const at = (name) => join(folder, name);
    const line = {
      generator: "g",
      source: "s",
      files: [{ path: "main.tease", source: "x" }],
      globals: [],
      mode: "src-on",
      check: "publication",
      base: "a".repeat(16),
      head: "b".repeat(16),
    };
    const row = {
      generator: "g",
      source: "s",
      runs: [{ ms: [1, 2] }],
      counts: { runs: 1, differences: 1 },
    };
    const setRow = {
      set: "corpus",
      name: "n",
      key: "0".repeat(64),
      runs: 1,
      differing: 0,
      modes: [mode(0)],
    };
    const asideRow = {
      part: "set",
      place: '["n","k"]',
      mode: "src-on",
      planEqual: true,
      textEqual: false,
      asideEqual: true,
      checks: [1, 1],
    };
    const made = {
      work: filled("work", { out: "differences" }, [row], {}),
      set: filled("set", {}, [setRow], {}),
      aside: filled("aside", {}, [asideRow], {}),
    };
    const sides = { work: [line], set: null, aside: null };
    /** A record of `kind` written as lines `lines` (texts where given), with its --out file of lines or text `side`. */
    const record = (kind, lines, side = sides[kind]) => {
      writeFileSync(
        at("case"),
        lines.map((one) => (typeof one === "string" ? one : `${JSON.stringify(one)}\n`)).join(""),
      );
      if (side !== null)
        writeFileSync(
          at("differences"),
          typeof side === "string" ? side : side.map((one) => `${JSON.stringify(one)}\n`).join(""),
        );
      return kind;
    };
    const framedOf = (kind, changed = {}, side = sides[kind]) => {
      const { header, rows, closing } = { ...made[kind], ...changed };
      return framed(kind, header, rows, closing, side, { raw: true });
    };
    record("work", framedOf("work"));
    const whole = decode(at("case"), "work");
    assert.deepEqual(
      [whole.rows, whole.closing, whole.sidecar],
      [made.work.rows, made.work.closing, [line]],
    );
    // (each kind's positions: where its payload is in a record's lines, and how a payload goes back there)
    const positions = (kind) => ({
      header: [0, (lines) => lines[0][kind], (value) => ({ [kind]: value })],
      row: [1, (lines) => lines[1], (value) => value],
      [KINDS[kind]]: [
        -2,
        (lines) => lines.at(-2)[KINDS[kind]],
        (value) => ({ [KINDS[kind]]: value }),
      ],
      end: [-1, (lines) => lines.at(-1).end, (value) => ({ end: value })],
    });
    const forms = (kind) => ({
      header: FORMS[kind].header,
      row: FORMS[kind].row,
      [KINDS[kind]]: FORMS[kind].closing,
      end: FORMS[kind].end,
    });
    /** For a payload `value` of form `form` at `name`: a required field missing, one outside, one of another type. */
    const faultsOf = (name, form, value) => {
      const shape = shapeIn(form, value);
      const field = Object.keys(shape).find(
        (one) => !one.endsWith("?") && one !== "frame" && !["any", "object"].includes(shape[one]),
      );
      const { [field]: _gone, ...missing } = value;
      return [
        [`${name}.${field}: missing`, missing],
        [`${name}.outside: no field of its form`, { ...value, outside: 1 }],
        [`${name}.${field}: `, { ...value, [field]: wrongFor(shape[field]) }],
      ];
    };
    const rows = [];
    for (const kind of Object.keys(KINDS)) {
      const lines = framedOf(kind);
      for (const [name, [index, payloadOf, lineOf]] of Object.entries(positions(kind))) {
        // (the aside end's form is the set end's)
        if (kind === "aside" && name === "end") continue;
        const place = index < 0 ? lines.length + index : index;
        for (const [why, value] of faultsOf(name, forms(kind)[name], payloadOf(lines)))
          rows.push(["form", why, () => record(kind, lines.with(place, lineOf(value)))]);
      }
      const tallied = Object.keys(tally[kind].start(made[kind].header)).find(
        (field) => typeof made[kind].closing[field] === "number",
      );
      rows.push([
        "tally",
        `(${tallied})`,
        () =>
          record(
            kind,
            framedOf(kind, {
              closing: { ...made[kind].closing, [tallied]: made[kind].closing[tallied] + 1 },
            }),
          ),
      ]);
    }
    // (the --out file's line, by `SIDE`: of no form, and not its own serialization, each bound by the end)
    for (const [why, value] of faultsOf("line", SIDE, line))
      rows.push(["sidecar", why, () => record("work", framedOf("work", {}, [value]), [value])]);
    rows.push([
      "sidecar",
      "1: not its own JSON serialization",
      () => record("work", framedOf("work", {}, `${twice(line)}\n`), `${twice(line)}\n`),
    ]);
    // (a line that is not its own serialization, read before its kind and position: the byte rule, once)
    const work = framedOf("work");
    rows.push([
      "line",
      "2: not its own JSON serialization",
      () => record("work", work.with(1, `${twice(work[1])}\n`)),
    ]);
    const text = framedOf("work").map((one) => `${JSON.stringify(one)}\n`);
    const { end } = framedOf("work").at(-1);
    // (the rest of the closed list, each the record's own: gone, of another frame, cut, other bytes, other count; its
    // --out file gone, other than the end names, or without the line a row counts)
    rows.push(
      ["missing", "no file", () => {}],
      [
        "header",
        "no work header of frame 2",
        () => record("work", framedOf("work", { header: { ...made.work.header, frame: 1 } })),
      ],
      [
        "torn",
        "does not end with a whole line",
        () => record("work", [text.join("").slice(0, -1)]),
      ],
      ["torn", "ends without its total and end lines", () => record("work", text.slice(0, 2))],
      [
        "digest",
        "bytes are not those its end line names",
        () => record("work", [text.join("").replace('"source":"s"', '"source":"t"')]),
      ],
      [
        "rows",
        "holds 1 rows, its end line 2",
        () => record("work", [...text.slice(0, -1), { end: { ...end, rows: 2 } }]),
      ],
      [
        "sidecar",
        "no file",
        () => {
          record("work", text);
          rmSync(at("differences"));
        },
      ],
      ["sidecar", "is not the --out file", () => record("work", text, [line, line])],
      ["sidecar", "not those its rows count", () => record("work", framedOf("work", {}, []), [])],
    );
    assert.deepEqual([...new Set(rows.map(([fault]) => fault))].sort(), [...FAULTS].sort());
    for (const [fault, why, make] of rows) {
      rmSync(at("case"), { force: true });
      const read = decode(at("case"), make() ?? "work");
      assert.equal(read.fault, fault, `${fault} (${why}): ${read.why}`);
      assert.ok(read.why.includes(why), `${why}: ${read.why}`);
      assert.ok(read.why.includes(at(fault === "sidecar" ? "differences" : "case")), read.why);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a work row a retry past the safety net names reads whole with no --out line, which no retry has, and its closing counts the retried rows (#5429)", () => {
  const folder = mkdtempSync(join(tmpdir(), "compiler-replay-frames-"));
  try {
    const retried = { head: "src-on publication" };
    const row = {
      generator: "g",
      source: "s",
      runs: [{ ms: [1, 2] }],
      counts: { runs: 1 },
      retried,
    };
    const line = { generator: "g", source: "s", files: [], globals: [], retried };
    let made = filled("work", { out: "differences" }, [row], {});
    const read = (side) => {
      const lines = framed("work", made.header, made.rows, made.closing, side, { raw: true });
      writeFileSync(join(folder, "case"), lines.map((one) => `${JSON.stringify(one)}\n`).join(""));
      writeFileSync(
        join(folder, "differences"),
        side.map((one) => `${JSON.stringify(one)}\n`).join(""),
      );
      return decode(join(folder, "case"), "work");
    };
    const whole = read([]);
    assert.equal(whole.fault, undefined, whole.why);
    assert.equal(read([line]).fault, "sidecar");
    // (its total counts the retried rows: another count is refused, also where no row was retried)
    made.closing = { ...made.closing, retried: 2 };
    assert.equal(read([]).fault, "tally");
    const { retried: _retried, ...plain } = row;
    made = filled("work", { out: "differences" }, [plain], { retried: 1 });
    assert.equal(read([]).fault, "tally");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a set record's closing line counts its rows' runs apart from their modes, not their own count, and an ended set holds a source (#3304)", () => {
  const row = { set: "corpus", name: "n", key: "0".repeat(64), runs: 1, differing: 0 };
  const agreed = { ...row, modes: [mode(0)] };
  const made = filled("set", {}, [agreed], {});
  const read = (rows, closing) =>
    decodeBytes(
      Buffer.from(
        framed("set", made.header, rows, closing, null, { raw: true })
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(""),
      ),
      "set",
      "plans.jsonl",
    );
  // (a row that says 4 apart where its one mode agrees: its closing line counts none)
  const claimed = { ...agreed, differing: 4 };
  assert.equal(read([claimed], made.closing).fault, undefined);
  assert.equal(read([claimed], { ...made.closing, differing: 4 }).fault, "tally");
  // (16 ended shards of no source each read as equal before)
  const empty = read([], { ...made.closing, sources: 0, runs: 0 });
  assert.equal(empty.fault, "form");
  assert.match(empty.why, /summary\.sources: /);
});
