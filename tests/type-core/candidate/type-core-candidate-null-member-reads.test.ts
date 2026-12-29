import assert from "node:assert/strict";
import test from "node:test";

import { nullReads } from "../../helpers/type-core/null-member-reads.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

// A property read of a value that may be `null` (#4579): untested, ADR 0021 rule 1.9's compile error at the value,
// which names the check (in words where the route proves no code for it) and a fallback where one fits; a `null` stored
// on one way makes the place optional (rule 1.2); tested, the read plans (rule 5).

/** The route in the four modes, one publication. */
function route(source: string) {
  const each = MODES.map((mode) =>
    inMode(mode, () => publishedRoute([{ path: "main.tease", source }], ["hostValue"])),
  );
  assert.ok(
    each.every((one) => one.text === each[0]!.text),
    `the four modes publish apart: ${source}`,
  );
  return each[0]!;
}

test("every listed member read of a possible null gives rule 1.9's error with its check at the value untested, and plans tested", () => {
  const failures: string[] = [];
  for (const read of nullReads()) {
    const answer = route(read.text);
    const errors = answer.diagnostics.filter((d) => d.severity === "error");
    const got =
      answer.plan === "outside"
        ? `refused: ${answer.outside}`
        : errors.map((d) => `${d.code}@${d.span.start.offset}: ${d.message}`).join(" | ") || "plan";
    const message = errors[0]?.message ?? "";
    const holds =
      read.test === "none"
        ? errors.length === 1 &&
          errors[0]!.code === "TSV043" &&
          errors[0]!.span.start.offset === read.at &&
          message.startsWith("'p' must be checked for null before it is used here") &&
          message.includes("Check that 'p' is not null first") &&
          // (a message handle has no value to write as a fallback)
          message.includes("otherwise") === (read.family !== "messageHandle") &&
          answer.plan === null
        : answer.plan !== "outside" && answer.plan !== null && errors.length === 0;
    if (!holds) failures.push(`${read.name}: ${got}`);
  }
  assert.deepEqual(failures, []);
  const photo = route('let p = takePhoto()\nlet n = p.length\nsay "${n}"\nexit\n');
  assert.deepEqual(
    photo.diagnostics.map((d) => d.message),
    [
      "'p' must be checked for null before it is used here: 'takePhoto' on line 1 can give null. Check that 'p' is not null first, or give a fallback, as in '(p otherwise \"\")'.",
    ],
  );
});

test("a receiver of no one family of known kinds beside null, or a read the analysis does not prove null at, gets no plan in each mode: the checker's error, or another gate's refusal", () => {
  // (each row's answer: its errors, `CODE@text`, at the first span `text` has in the source, its other diagnostics at
  // the read too (`warned`), or the refusal of another gate, `refused@text`)
  const choice =
    'askChoice { text: "Date", value: getDate() }, { text: "DateTime", value: getDateTime() }, { text: "None", value: null }';
  const rows: Readonly<
    Record<string, readonly [source: string, answer: readonly string[], warned?: string]>
  > = {
    "only null": ["let p = null\nsay p.length\nexit\n", ["TSV043@p.length"]],
    "two families beside null that both read the member": [
      `let p = ${choice}\nsay p.year\nexit\n`,
      // (the choice's answer of two types beside null in a place without a written type: V30 §19's error)
      [`TSV044@${choice}`, "TSV043@p.year"],
    ],
    "a family without the member beside null": [
      "let p = 1\nif hostValue == 1 {\n  p = null\n}\nsay p.length\nexit\n",
      ["TSV043@p.length"],
    ],
    "outside data beside null": [
      "let p = hostValue\nif hostValue == 1 {\n  p = null\n}\nsay p.length\nexit\n",
      ["TSV043@p.length"],
    ],
    // (the error at the read's span is the store's into `q`, rule 1.9 at `q`; the read itself is only warned)
    "a store's null error at the read's span": [
      'let p = [[takePhoto()]]\nif askBoolean("Discard it?") { p[0] = null }\nlet q: string = p[0].first\nsay q\nexit\n',
      ["TSV041@p[0].first"],
    ],
    // (the outer read `….length` has its own null error, which starts where the inner read does)
    "an inner read the analysis only warns at, inside a read it errs at": [
      'let p = [[takePhoto()]]\nif askBoolean("Discard it?") { p[0] = null }\nsay p[0].first.length\nexit\n',
      ["TSV043@p[0].first.length"],
      "p[0].first",
    ],
  };
  const at = (source: string, text: string) =>
    `${source.indexOf(text)}:${source.indexOf(text) + text.length}`;
  for (const [name, [source, answer, warned]] of Object.entries(rows)) {
    const expected = answer.map((one) => {
      const cut = one.indexOf("@");
      return `${one.slice(0, cut)}@${at(source, one.slice(cut + 1))}`;
    });
    for (const mode of MODES) {
      const got = inMode(mode, () =>
        publishedRoute([{ path: "main.tease", source }], ["hostValue"]),
      );
      // (the read's gate is passed beside the checker's own diagnostic there, ruling 81957 on #5691: its error stands,
      // with no plan)
      assert.deepEqual(
        got.plan === "outside"
          ? [`${got.outside}@${got.at?.start}:${got.at?.end}`]
          : [
              ...(got.plan === null ? [] : ["a plan"]),
              ...got.diagnostics
                .filter((d) => d.severity === "error")
                .map((d) => `${d.code}@${d.span.start.offset}:${d.span.end.offset}`),
            ],
        expected,
        `${name}, ${JSON.stringify(mode)}`,
      );
      if (warned !== undefined)
        assert.ok(
          got.diagnostics.some(
            (d) =>
              d.severity === "warning" &&
              `${d.span.start.offset}:${d.span.end.offset}` === at(source, warned),
          ),
          `${name}, ${JSON.stringify(mode)}: a warning at ${warned}`,
        );
    }
  }
});
