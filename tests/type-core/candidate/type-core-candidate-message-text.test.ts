// A literal stored as a message's `text` where only message handles receive it, on the candidate route (#4478): V30 §37
// checks its markup colours as a say's text.

import assert from "node:assert/strict";
import test from "node:test";

import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { coreGates } from "../../../src/type-inference/core/backend.js";

const main = (source: string) => [{ path: "main.tease", source: `${source}\nexit\n` }];
const L = 'let line = say "A", instant';

/** The route's answer, compact: refused, or the codes and the checks' fields and types (with `places`, the place), each at its line. */
function answer(source: string, places = false): string {
  const { plan, diagnostics, outside } = publishedRoute(main(source), ["hostValue"]);
  if (plan === "outside") return `refused: ${outside}`;
  const codes = diagnostics.map((d) => `${d.severity} ${d.code}`).join(", ");
  if (plan === null) return `errors: ${codes}`;
  const checks = planCheckList(plan).map((c) =>
    `${c.field} ${c.type ?? ""}${places ? ` ${c.place ?? ""}` : ""}@${c.line}`.trim(),
  );
  return `plan: [${codes}] checks [${checks.join(", ")}]`;
}

// #6684: each answer is the one V30 gives the same value stored into `let s: string` (V30 §37: "`text` takes only
// text"; "Compile errors, warnings, and checks when the script runs")
test("a store into a message's text gets the answer of the same value stored into a written string", () => {
  for (const [store, expected] of [
    // a receiver whose place holds message handles alone
    [`${L}\nline.text = hostValue`, "plan: [warning TSV041] checks [typeCheck string@2]"],
    // a value derived through a call, whose result's check the store keeps
    [
      `function id(x) { return x }\n${L}\nline.text = id(hostValue)`,
      "plan: [warning TSV041] checks [typeCheck string@3]",
    ],
    // through a call whose result is a local copy of its argument, which the store checks as a written place's
    [
      `function forward(v) {\n let held = v\n return held\n}\n${L}\nline.text = forward(hostValue)`,
      "plan: [warning TSV041] checks [typeCheck string@6]",
    ],
    // through a parameter that another call gives an object, under the guard that narrows it to a handle
    [
      `function put(h) {\n if h is messageHandle { h.text = hostValue }\n}\nput(say("A", instant))\nput({ text: "x" })`,
      "plan: [warning TSV041] checks [typeCheck string@2]",
    ],
    // through parameters without a type, every call bringing a handle and a number
    [
      `function setText(message, text) {\n message.text = text\n}\n${L}\nsetText(line, 5)`,
      "errors: error TSV041",
    ],
    // through a call's result
    [
      `function getMsg(h: messageHandle) { return h }\n${L}\n(getMsg(line)).text = hostValue`,
      "plan: [warning TSV041] checks [typeCheck string@3]",
    ],
  ] as const)
    assert.equal(answer(store), expected, store);
});

// #6815: a store r4-524 judges through a receiver no declaration holds, which admission refused, gets its variable's
// answer (V30 §4, §37)
test("a store into a message's text through a receiver no declaration holds gets the variable's answer", () => {
  const getMsg = "function getMsg(h: messageHandle) { return h }";
  for (const [store, expected] of [
    [
      `${getMsg}\n${L}\n(getMsg(line)).text += hostValue`,
      "plan: [warning TSV043] checks [typeCheck string@3]",
    ],
    ['(say("B", instant)).text += hostValue', "plan: [warning TSV043] checks [typeCheck string@1]"],
    [
      `${L}\nlet maybeMsg: messageHandle? = null\n(maybeMsg otherwise line).text += hostValue`,
      "plan: [warning TSV043] checks [typeCheck string@3]",
    ],
    [
      'let hs = [say("B", instant)]\n(hs.removeFirst()).text += hostValue',
      "plan: [warning TSV043] checks [typeCheck string@2]",
    ],
    [
      'function holder { return { m: say("B", instant) } }\n(holder()).m.text += hostValue',
      "plan: [warning TSV043] checks [typeCheck string@2]",
    ],
    // (a loop's item: no check at the store, as through a variable; `+` stops another kind, TSR009)
    [
      `${getMsg}\n${L}\nfor item in [hostValue] {\n (getMsg(line)).text += item\n}`,
      "plan: [warning TSV043] checks []",
    ],
    // (an `=` of a sum over a fallback, which brings kinds of its own: the variable's warnings and check)
    [
      `${getMsg}\n${L}\nlet v = hostValue\n(getMsg(line)).text = (v otherwise "X") + v`,
      "plan: [warning TSV041, warning TSV043, warning TSV043] checks [typeCheck string@4]",
    ],
    // (what V30 calls wrong stays a compile error)
    [`${getMsg}\n${L}\n(getMsg(line)).text += 5`, "errors: error TSV043"],
    [`${getMsg}\n${L}\n(getMsg(line)).text -= hostValue`, "errors: error TSV041"],
  ] as const)
    assert.equal(answer(store), expected, store);
});

// #6984, r4-534: outside data a type test proves text still owes its boundary, checked against `string` at the receiver
// as written wherever only message handles receive it (V30 §13, §37)
test("a store into a message's text of a host value a type test proves text gets the string check at the receiver as written", () => {
  const tested = (store: string) => `if hostValue is string {\n ${store}\n}`;
  const put = (calls: string) => `function put(m) {\n ${tested("m.text = hostValue")}\n}\n${calls}`;
  for (const [source, expected] of [
    // (a receiver no declaration holds)
    [
      `function getMsg(h: messageHandle) { return h }\n${L}\n${tested("(getMsg(line)).text += hostValue")}`,
      "plan: [] checks [typeCheck string '(getMsg(line)).text'@4]",
    ],
    [
      tested('(say("B", instant)).text = hostValue'),
      `plan: [] checks [typeCheck string '(say("B", instant)).text'@2]`,
    ],
    // (a parameter without a written type, its function called with a message alone)
    [put('put(say("B", instant))'), "plan: [] checks [typeCheck string 'm.text'@3]"],
    // (a declaration holds the receiver: the receiver as written too)
    [
      `let ms = [say("B", instant)]\n${tested("ms[0].text += hostValue")}`,
      "plan: [] checks [typeCheck string 'ms[0].text'@3]",
    ],
    // (a parameter's value a type test proves text owes nothing at the store: no check is kept for it)
    [
      `function put(m, v) {\n if v is string {\n  m.text = v\n }\n}\nput(say("B", instant), hostValue)`,
      "plan: [] checks []",
    ],
    // (a receiver another kind may be stays refused, #2768, #7033)
    [
      put('put(say("B", instant))\nput({ text: "o" })'),
      "refused: a check or a diagnostic at a function's parameter or result without a written type",
    ],
  ] as const)
    assert.equal(answer(source, true), expected, source);
});

// (#6984: a refusal for want of a declaration says why, as the census and the listed run read it)
test("a store refused for want of a declaration names the place's kind and the obligation that asked", () => {
  const source =
    "let xs = [{ n: 1 }]\nif hostValue is integer {\n (xs.removeFirst()).n = hostValue\n}";
  const request = coreRequest(main(source), ["hostValue"])!;
  assert.deepEqual(
    coreGates(request)
      .gates.filter(
        (gate) =>
          gate.refusal.what === "a store into a place that no declaration of the slice holds",
      )
      .map((gate) => gate.because?.()),
    ["a value place, outside data against integer @assignmentStatement obligation"],
  );
});

// (V30 §37: the message's own check words a value of another type; the compile error says the same of the same store)
test("a store of a value that is no text into a message's text is worded as the message's own check words it", () => {
  const { diagnostics } = publishedRoute(main(`${L}\n(say("B", instant)).text = 5`), []);
  assert.deepEqual(
    diagnostics.map((d) => d.message),
    [
      "'(say(\"B\", instant)).text' holds text (string), so it cannot be set to a whole number (integer). Use text, such as '\"Done\"'.",
    ],
  );
  // (a value that may be another kind: the receiver as written, and the test that lets the compiler check it)
  const warned = publishedRoute(main(`${L}\n(say("B", instant)).text = hostValue`), ["hostValue"]);
  assert.equal(warned.diagnostics.length, 1);
  assert.match(
    warned.diagnostics[0]!.message,
    /^'\(say\("B", instant\)\)\.text' holds text \(string\), but 'hostValue' may be .* Check that 'hostValue' is text \(string\) first\./,
  );
  // (a value of another kind that another call of the function brings: the message's own fix)
  const put = "function put(h, v) {\n if h is messageHandle { h.text = v }\n}\n";
  const perCall = publishedRoute(main(`${put}${L}\nput({ text: 1 }, 9)\nput(line, hostValue)`), [
    "hostValue",
  ]);
  assert.ok(
    perCall.diagnostics.some((d) =>
      /may be a whole number \(integer\) here\. .* Use text, such as '"Done"'\./.test(d.message),
    ),
  );
});

// (V30 §4, §37: a `-=` into a message's text is the operator's error, as into `let s: string`; no store is judged)
test("a subtraction from a message's text gives its twin's answer", () => {
  assert.equal(answer(`${L}\nline.text -= 5`), answer('let s: string = "A"\ns -= 5'));
});

// (an object's member called `text` is its own place: V30 §12 lets it take what its first store decides)
test("a store into an object's text is not judged as a message's", () => {
  assert.equal(
    answer("let o = { text: 1 }\no.text = 2\nsay o.text, instant"),
    "plan: [] checks []",
  );
});

// (#6668 round 3, r4-524: a store the base plans keeps the base's answer, the message's own check when the script runs)
test("a store of a value the analysis shows to be text keeps its answer, with no check at the store", () => {
  const source = [
    "function readBack(h) { return h.text }",
    "function forward(v) {",
    " let held = v",
    " return held",
    "}",
    'let msg = say "A", instant',
    "let obj = { text: hostValue }",
    "say readBack(msg), instant",
    "msg.text = forward(readBack(obj))",
    "say msg.text, instant",
  ].join("\n");
  assert.equal(answer(source), "plan: [] checks []");
});

test("a literal stored as a message's text has its colours checked, as a say's text has (V30 §37)", () => {
  for (const receiver of ["line", '(say("A", instant))']) {
    const { plan, diagnostics } = publishedRoute(
      main(`${L}\n${receiver}.text = "[color=not-a-color]x[/color]"`),
      [],
    );
    assert.equal(plan, null, receiver);
    assert.deepEqual(
      diagnostics.map((d) => d.code),
      ["TSC008"],
      receiver,
    );
  }
});
