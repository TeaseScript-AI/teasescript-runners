// V30 §§11-13. Independently generated programs and a final store that contradicts a settled type.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { appendFileSync } from "node:fs";
import { parse } from "../../dist/src/parser.js";
import { checker } from "../../dist/src/type-inference/checker/index.js";
import { orders } from "./checker-orders.mjs";

import { random } from "./checker-laws.mjs";
export { random };
export function messages(source) {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, [], source);
  const request = { files: [{ program, path: "main.tease", source }], options: {} };
  const [said] = checker.analyze(request).checked.diagnostics;
  assert.ok(!said.some((d) => d.code === "TSC014" || d.code === "TSC012"), source);
  return said.filter((d) => d.severity === "error").map((d) => d.span.start.line + 1);
}

export function established(seed, count) {
  const pick = random(seed);
  const kinds = [
    ["1", "integer"],
    ['"x"', "string"],
    ["true", "boolean"],
  ];
  let asked = 0,
    rewritten = 0;
  while (asked < count) {
    const text = ["function pass(v) { return v }"];
    const checks = [];
    const wrap = (v, n) => "[".repeat(n) + v + "]".repeat(n);
    const copy = (v) => pick([v, "pass(" + v + ")", "[" + v + "][0]"]);
    for (let i = 0; i < 3; i++) {
      const [x, t] = pick(kinds);
      const n = pick([0, 1, 1, 2, 2, 3]);
      const name = "item" + i;
      const literal = wrap(x, n);
      const written = t + "[]".repeat(n);
      const bad = wrap(x === "1" ? '"wrong"' : "2", n);
      const mode = pick(["written", "inline", "null", "empty", "returned"]);
      text.push(
        "let " +
          name +
          (mode === "written" ? ": " + written : "") +
          " = " +
          (mode === "null"
            ? "null"
            : mode === "empty" && n
              ? "[]"
              : mode === "returned"
                ? copy(literal)
                : literal),
      );
      if (mode === "null" || mode === "empty") {
        if (i === 1)
          text.push(
            "function put" + i + "(v) { " + name + " = v }",
            "put" + i + "(" + literal + ")",
          );
        else text.push(name + " = " + literal);
      }
      if (n && pick([true, false])) {
        if (mode !== "written" && pick([true, false])) text.push(name + " = null");
        text.push(
          pick([
            name + " = []",
            name + " = " + wrap("[]", n - 1),
            'if askBoolean("Empty?") { ' + name + " = [] }",
            "function clear" + i + " { " + name + " = [] }\nclear" + i + "()",
          ]),
        );
      }
      const other = "saved" + i;
      text.push("let " + other + " = " + copy(name));
      checks.push(name + " = " + bad, other + " = " + bad);
    }
    const script = text.join("\n");
    const plain = script.replaceAll(/: (?:integer|string|boolean)(?:\[\])*/g, "");
    const right = script + "\nexit";
    assert.deepEqual(messages(right), [], right);
    if (plain !== script) {
      assert.deepEqual(messages(plain + "\nexit"), [], plain);
      rewritten++;
    }
    for (const store of checks) {
      const wrong = script + "\n" + store + "\nexit";
      assert.deepEqual(messages(wrong), [wrong.split("\n").length - 1], wrong);
      asked++;
    }
  }
  console.log({ established: asked, rewritten });
}

export function generated(pick, union) {
  const literal = () => pick(["1", "2.5", "false", '"blue"', "null"]);
  const value = () =>
    pick([
      literal(),
      "[" + literal() + "]",
      "[]",
      "x",
      "y",
      "keep(x)",
      "keep(y)",
      "x[0]",
      "keep(1) + 1",
      "[x]",
    ]);
  const store = () => pick(["x", "y"]) + " = " + value();
  const lines = ["function keep(p) { return p }"];
  if (union)
    lines.push("let x: (integer | string)[] = [" + pick(["1", '"one"', '1, "two"', ""]) + "]");
  else lines.push("let x = " + pick([literal(), "[]", "[1]", "[null]"]));
  lines.push("let y = " + pick(["null", "keep(x)", literal(), "[]", "[1]"]));
  for (let n = pick([1, 2, 3, 5]); n; n--) {
    const action = pick([
      "if",
      "button",
      "while",
      "store",
      "helper",
      "for",
      "test",
      "repeat",
      "copy",
    ]);
    const s = store();
    if (action === "if") lines.push('if askBoolean("Now?") {', s, "} else {", store(), "}");
    if (action === "button") lines.push('showPermanentButton "Set" { ' + s + " }", 'say "Ready"');
    if (action === "while") lines.push('while askBoolean("Again?") { ' + s + " }");
    if (action === "store") lines.push(s);
    if (action === "helper")
      lines.push("function put" + n + "(v) { y = v }", "put" + n + "(" + value() + ")");
    if (action === "for") lines.push("for item in [1, 2] { x = item }");
    if (action === "test") lines.push("if x != null { " + s + " }");
    if (action === "repeat") lines.push("repeat " + pick(["0", "1", "2"]) + " { " + s + " }");
    if (action === "copy")
      lines.push("let saved" + n + " = " + value(), "saved" + n + " = " + literal());
  }
  lines.push("say y, instant", "exit");
  return lines.join("\n");
}

export async function comparisons(seed, count, play) {
  const { judge } = await import(
    resolve(process.env.SX_TREE_second ?? ".", "dist/tests/helpers/second-checker/judge.js")
  );
  const answers = Array.from({ length: 16 }, () => "No");
  let judged = 0,
    played = 0,
    different = 0,
    open = 0;
  const pick = random(seed);
  const record = (name, text) => {
    if (process.env.SX_OUT) appendFileSync(resolve(process.env.SX_OUT, name), text + "\n");
    else if (name === "disagreements.txt") console.error(text);
  };
  for (let i = 0; i < count; i++) {
    const source = generated(pick, i % 4 === 0);
    try {
      const answer = judge(source, new Map(), answers);
      const result = orders(source, { typeAnalysisWorkLimit: 500000 }, 5);
      if (!answer.judged || answer.messages.some((m) => m.severity === "open")) {
        record("comparisons.jsonl", JSON.stringify({ seed, i, source, answer, actual: result }));
        open++;
        continue;
      }
      const left = result.filter((d) => d.severity === "error" || d.severity === "warning");
      const missing = [];
      for (const message of answer.messages) {
        if (message.severity === "maybe") continue;
        const index = left.findIndex(
          (d) => d.severity === message.severity && message.lines.includes(d.span.start.line + 1),
        );
        if (index < 0) missing.push(message);
        else left.splice(index, 1);
      }
      const extra = left.filter((d) => d.severity === "error");
      let failed;
      if (!missing.length && !extra.length && answer.played && !answer.played.waiting && play) {
        try {
          await play(source, answers, answer.played);
          played++;
        } catch (e) {
          failed = e.message;
        }
      }
      const actual = result.map((d) => [d.severity, d.span.start.line + 1, d.message]);
      record("comparisons.jsonl", JSON.stringify({ seed, i, source, answer, actual, failed }));
      if (missing.length || extra.length || failed) {
        different++;
        const details = { seed, i, missing, extra, failed, messages: answer.messages, actual };
        const text =
          "=== " + seed + "-" + i + "\n" + source + "\n" + JSON.stringify(details) + "\n";
        record("disagreements.txt", text);
      }
      judged++;
    } catch (error) {
      const failed = error.stack.slice(0, 600);
      record("comparisons.jsonl", JSON.stringify({ seed, i, source, failed }));
      record(
        "disagreements.txt",
        "=== " + seed + "-" + i + "\n" + source + "\n" + JSON.stringify({ failed }),
      );
      different++;
    }
  }
  console.log({ seed, judged, open, played, different });
  assert.equal(different, 0);
}

if (import.meta.main) {
  established(700, 600);
  await comparisons(850, 400);
}
