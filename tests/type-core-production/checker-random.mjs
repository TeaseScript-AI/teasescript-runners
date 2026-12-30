// V30 §§11-13. Independently generated programs and a final store that contradicts a settled type.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { appendFileSync } from "node:fs";
import { createContext, Script } from "node:vm";
import { parse } from "../../dist/src/parser.js";
import { checkerBackend } from "../../dist/src/type-inference/checker/index.js";
import { Flow } from "../../dist/src/type-inference/checker/flow.js";
import { orders } from "./checker-orders.mjs";
import { random } from "./checker-laws.mjs";

export function messages(source) {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, [], source);
  const request = { files: [{ program, path: "main.tease", source }], options: {} };
  const [said] = checkerBackend.analyze(request).checked.diagnostics;
  assert.ok(
    said.every((d) => d.severity !== "error" || d.code === "TSV041"),
    source,
  );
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

// V30 §§5, 11, 13. These scripts have independent answers even when the judge
// declines a value that the host and a helper can both supply.
export function* helperCases(seed) {
  const pick = random(seed);
  const amount = pick([3, 5, 8, 12]);
  const cost = pick([1, 2, 4]);
  const byArgument = pick([true, false]);
  const call = byArgument ? `reset(${amount})` : "reset()";
  const host = [
    "let points = page",
    `function reset${byArgument ? "(n)" : ""} { if askBoolean("Reset?") { points = ${byArgument ? "n" : amount} } }`,
    ...(pick([true, false]) ? [`function apply { ${call} }`, "apply()"] : [call]),
    `say points - ${cost}, instant`,
  ];
  const globals = { page: pick(["free", false, null]) };
  for (const answer of ["Yes", "No"]) {
    yield {
      source: [...host, "exit"].join("\n"),
      globals,
      answers: [answer],
      messages: [{ severity: "warning", lines: [host.length] }],
      played:
        answer === "Yes"
          ? { said: [String(amount - cost)], stops: null }
          : { said: [], stops: host.length, column: 5, code: "TSR027" },
    };
  }
  const depth = pick([1, 2, 3]);
  const list = (item) => "[".repeat(depth) + item + "]".repeat(depth);
  const read = "xs" + "[0]".repeat(depth);
  const pause = pick(["", "wait 1 s\n"]);
  for (const item of [amount, null]) {
    const lines = [
      `let xs = ${list(item)}`,
      `function copy { xs = ${list(read)} }`,
      `function relay { ${pause}copy() }`,
      "relay()",
      `say ${read} + ${cost}, instant`,
    ].join("\n");
    const line = lines.split("\n").length;
    for (const later of ["", "copy()\n"]) {
      yield {
        source: lines + "\n" + later + "exit",
        globals: {},
        answers: [],
        messages: item === null ? [{ severity: "error", lines: [line] }] : [],
        played: item === null ? null : { said: [String(item + cost)], stops: null },
      };
    }
  }
}

// A diagnostic can meet one need. Where the body and its call are both allowed,
// reserve a disputed line for the message with no alternative.
export function matchMessages(needs, diagnostics) {
  const claimed = new Map();
  function take(need, visited) {
    for (const d of diagnostics) {
      if (
        visited.has(d) ||
        (need.code !== "*" && d.code !== (need.code ?? "TSV041")) ||
        !need.severity.split("|").includes(d.severity) ||
        !need.lines.includes(d.span.start.line + 1)
      )
        continue;
      visited.add(d);
      if (!claimed.has(d) || take(claimed.get(d), visited)) {
        claimed.set(d, need);
        return true;
      }
    }
    return false;
  }
  const missing = needs.filter((m) => !take(m, new Set()));
  const rest = diagnostics.filter((d) => !claimed.has(d) && d.severity !== "info");
  return { missing, rest };
}

function compare(answer, result) {
  if (
    !answer.judged ||
    answer.messages.some((m) => m.severity === "open") ||
    answer.played?.waiting
  )
    return null;
  const required = answer.messages.filter((m) => m.severity !== "maybe");
  const { missing, rest } = matchMessages(required, result);
  const extra = rest.filter((d) => d.severity === "error");
  const optional = answer.messages
    .filter((m) => m.severity === "maybe")
    .map((m) => ({ ...m, severity: "warning", code: "*" }));
  const { rest: unexpected } = matchMessages(
    optional,
    rest.filter((d) => d.severity === "warning"),
  );
  return { missing, extra, unexpected };
}

async function checkHelpers(seed, count, judge, play, record) {
  let open = 0,
    played = 0,
    failed = 0;
  for (let i = seed; i < seed + count; i++) {
    for (const one of helperCases(i)) {
      const { source, globals, answers, messages } = one;
      const row = { seed: i, ...one };
      try {
        row.answer = judge(source, new Map(Object.entries(globals)), answers);
        row.play = await play(source, answers, one.played, globals);
        if (one.played) played++;
        row.actual = orders(source, { globals: Object.keys(globals) }, 5);
        assert.deepEqual(matchMessages(messages, row.actual), { missing: [], rest: [] });
        const difference = compare(row.answer, row.actual);
        if (difference) {
          assert.deepEqual(difference, { missing: [], extra: [], unexpected: [] });
          assert.deepEqual(row.answer.played?.said, one.played?.said);
          assert.equal(row.answer.played?.stops, one.played?.stops);
        } else open++;
      } catch (error) {
        row.failed = error.stack.slice(0, 600);
        record("disagreements.txt", JSON.stringify(row));
        failed++;
      }
      record("helpers.jsonl", JSON.stringify(row));
    }
  }
  console.log({ helperSeeds: count, open, played, failed });
  return failed;
}

export async function comparisons(seed, count, play) {
  const { judge } = await import(
    resolve(process.env.SX_TREE_second ?? ".", "dist/tests/helpers/second-checker/judge.js")
  );
  const answers = Array.from({ length: 16 }, () => "No");
  let judged = 0,
    played = 0,
    different = 0,
    open = 0,
    missed = 0,
    warnings = 0;
  const pick = random(seed);
  const record = (name, text) => {
    if (process.env.SX_OUT) appendFileSync(resolve(process.env.SX_OUT, name), text + "\n");
    else if (name === "disagreements.txt") console.error(text);
  };
  // Keep the rest of the evidence if one comparison never settles.
  // As in the shared runner a timeout is a failed case.
  const context = createContext({ run: null });
  const compareOne = new Script("run()");
  const after = Flow.prototype.after;
  for (let i = 0; i < count; i++) {
    const source = generated(pick, i % 4 === 0);
    try {
      context.run = () => [
        judge(source, new Map(), answers),
        orders(source, { typeAnalysisWorkLimit: 500000 }, 5),
      ];
      const [answer, result] = compareOne.runInContext(context, { timeout: 60000 });
      assert.ok(!result.some((d) => d.code === "TSC014" || d.code === "TSC012"), "Refused");
      const difference = compare(answer, result);
      if (!difference) {
        record("comparisons.jsonl", JSON.stringify({ seed, i, source, answer, actual: result }));
        open++;
        continue;
      }
      const { missing, extra, unexpected } = difference;
      warnings += unexpected.length;
      let failed;
      if (answer.played && !result.some((d) => d.severity === "error")) {
        try {
          await play(source, answers, answer.played);
          played++;
        } catch (e) {
          failed = e.message;
        }
      }
      const actual = result.map((d) => [d.severity, d.span.start.line + 1, d.message, d.code]);
      record(
        "comparisons.jsonl",
        JSON.stringify({ seed, i, source, answer, actual, unexpected, missing, extra, failed }),
      );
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
      missed++;
    } finally {
      // Interrupting a script can also interrupt the plain walk's cleanup.
      Flow.prototype.after = after;
    }
  }
  console.log({ seed, count, judged, open, missed, played, different, warnings });
  const helpers = await checkHelpers(seed, Math.ceil(count / 100), judge, play, record);
  assert.equal(judged + open + missed, count);
  assert.equal(missed, 0);
  assert.equal(different, 0);
  assert.equal(helpers, 0);
}
