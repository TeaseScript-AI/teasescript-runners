import assert from "node:assert/strict";
import { test } from "node:test";

import { issueBody, titleRefusals } from "./issue-text.mjs";

// Titles of open issues on 2026-11-17 that carry a prefix, which the title rule removes
// (docs/DEVELOPMENT-WORKFLOW.md#issue-sizing).
const PREFIXED = [
  "V2 compiler: answer an open part of a written parameter (an object's members, an untyped list's elements)",
  "[ADR 0018] Complete vertical acceptance coverage and implementation status",
  "Firefox for Android: the composer takes the focus after Start and raises the keyboard by itself",
];

// Titles of open issues on the same day without one, a colon inside the sentence included.
const PLAIN = [
  "An unsettled budget stop drops a cyclic list read's TSV041 compile error",
  "Decide seven V30 simplifications: say modifiers, same-file goto, spaces before parentheses and more",
  "`load` with an object default drops stored extra fields and fails on a missing one",
];

test("a title with a prefix is refused, with the rule and how to reword", () => {
  for (const title of PREFIXED) {
    const refusals = titleRefusals(title);
    assert.equal(refusals.length, 1, title);
    assert.match(refusals[0], /no prefix .* plain words/u, title);
    assert.match(refusals[0], /drop the (prefix|tag)/u, title);
  }
  assert.match(titleRefusals("Tracker:")[0], /prefix "Tracker:"/u);
  assert.match(titleRefusals("  Core:\tthe read")[0], /prefix "Core:"/u);
});

test("a title without a prefix passes, also with a colon after four words or inside code", () => {
  for (const title of PLAIN) assert.deepEqual(titleRefusals(title), [], title);
  assert.deepEqual(titleRefusals("`load(key, default: 1)` drops stored extra fields"), []);
  assert.deepEqual(titleRefusals("``a`: b`` keeps its text"), []);
  assert.deepEqual(titleRefusals("Retry once at 10:30 when the queue is full"), []);
});

test("a backtick without its closing run, or after a backslash, opens no code span", () => {
  assert.match(titleRefusals("`Runtime`: A value vanishes")[0], /prefix "`Runtime`:"/u);
  assert.match(titleRefusals("Runtime`: A value vanishes")[0], /prefix "Runtime`:"/u);
  assert.match(titleRefusals("Runtime\\`: A value has `suffix`")[0], /prefix "Runtime\\`:"/u);
  assert.match(titleRefusals("Core ``: x` y")[0], /prefix "Core ``:"/u);
  assert.match(titleRefusals("Runtime\\: a value vanishes")[0], /prefix "Runtime\\:"/u);
});

test("a backslash escapes the next backslash, so the backtick after both opens a span", () => {
  assert.match(
    titleRefusals("Runtime\\\\``: A value suffix` vanishes")[0],
    /prefix "Runtime\\\\``:"/u,
  );
  assert.deepEqual(titleRefusals("\\\\`key: value` loses its value"), []);
  assert.deepEqual(titleRefusals("\\\\\\`a`: b` keeps its text"), []);
});

test("an empty or multi-line title is refused", () => {
  assert.deepEqual(titleRefusals("  "), ["the title is empty"]);
  assert.deepEqual(titleRefusals("A first line\nand a second"), [
    "the title has more than one line",
  ]);
});

// The bug form as `GET …/issue_templates` lists it, shortened to the shapes the body depends on.
const BUG = {
  name: "Bug",
  file_name: ".github/ISSUE_TEMPLATE/bug.yml",
  labels: ["needs triage"],
  body: [
    {
      type: "textarea",
      id: "what-happened",
      attributes: { label: "What happened" },
      validations: { required: true },
    },
    { type: "textarea", id: "steps", attributes: { label: "Steps to reproduce" } },
    { type: "textarea", id: "impact", attributes: { label: "Impact" } },
    { type: "textarea", id: "cause", attributes: { label: "Cause" } },
    { type: "textarea", id: "proposed-fix", attributes: { label: "Proposed fix" } },
  ],
};

test("the body has the form's headings in its order, without empty ones, and ends with Filed by", () => {
  const text = [
    "",
    "### proposed-fix",
    "Copy every stored key.",
    "### IMPACT",
    "",
    "### What happened",
    "",
    "A `load` drops `b`.",
    "",
    "```text",
    "### inside a fence",
    "```",
    "#### A sub-heading stays",
    "### Cause ###",
    "Hypothesis: the planner copies only the default's keys.",
  ].join("\n");
  const { body, refusals } = issueBody(BUG, text, " orchestrator 2 (runtime) ");
  assert.deepEqual(refusals, []);
  assert.equal(
    body,
    [
      "### What happened",
      "",
      "A `load` drops `b`.",
      "",
      "```text",
      "### inside a fence",
      "```",
      "#### A sub-heading stays",
      "",
      "### Cause",
      "",
      "Hypothesis: the planner copies only the default's keys.",
      "",
      "### Proposed fix",
      "",
      "Copy every stored key.",
      "",
      "Filed by: orchestrator 2 (runtime)",
    ].join("\n"),
  );
});

test("a Filed by line of the text's own is refused, naming --filed-by; in code it is content", () => {
  const own = issueBody(BUG, "### What happened\nA `load` drops `b`.\n\nFiled by: me\n", "me");
  assert.deepEqual(own.refusals, [
    'the text has a "Filed by:" line: drop it; --filed-by writes the closing one',
  ]);
  for (const code of [
    "### What happened\n```text\nFiled by: a quoted line\n```\n",
    "### What happened\nAn example:\n\n    Filed by: Example\n",
    "### What happened\n100. Example\n\n     ```text\n     Filed by: Example\n     ```\n",
  ])
    assert.deepEqual(issueBody(BUG, code, "me").refusals, [], code);
  assert.match(
    issueBody(BUG, "### What happened\n```text\nnever closed\n", "me").refusals.join("\n"),
    /code fence \(```\) is not closed/u,
  );
});

test("a fence of tildes or a longer fence closes only on its own kind", () => {
  const text =
    "### What happened\n~~~~\n```\n### still code\n~~~\n### also code\n~~~~\n### Impact\nslow";
  const { body, refusals } = issueBody(BUG, text, "me");
  assert.deepEqual(refusals, []);
  assert.match(body, /### still code\n~~~\n### also code\n~~~~\n\n### Impact\n\nslow/u);
});

test("a fence closes only on a line of its marker alone, and an inline span opens none", () => {
  const closer =
    "### What happened\n```text\n```still-code\n### a line of code\n```\n### Impact\nslow";
  const first = issueBody(BUG, closer, "me");
  assert.deepEqual(first.refusals, []);
  assert.match(first.body, /```still-code\n### a line of code\n```\n\n### Impact\n\nslow/u);
  const tildes =
    "### What happened\n~~~\n~~~ not a closer\n### a line of code\n~~~\n### Impact\nslow";
  assert.deepEqual(issueBody(BUG, tildes, "me").refusals, []);
  const inline = "### What happened\n```literal```\n### Cause\nA hypothesis.";
  const spans = issueBody(BUG, inline, "me");
  assert.deepEqual(spans.refusals, []);
  assert.match(spans.body, /### What happened\n\n```literal```\n\n### Cause\n\nA hypothesis\./u);
});

test("a section keeps its first line's indentation; only blank lines around it go", () => {
  const text = '### What happened\n\n    say "one"\n    say "two"\n   \n### Impact\n  \t\n';
  const { body, refusals } = issueBody(BUG, text, "me");
  assert.deepEqual(refusals, []);
  assert.equal(body, '### What happened\n\n    say "one"\n    say "two"\n\nFiled by: me');
});

test("the last line keeps its trailing spaces, and a tilde fence's info string may hold any character", () => {
  const trailing = issueBody(BUG, "### What happened\n    literal  \u00a0\n  \n\n", "me");
  assert.equal(trailing.body, "### What happened\n\n    literal  \u00a0\n\nFiled by: me");
  const info = issueBody(BUG, "### What happened\n~~~text\u2028more\n### code\n~~~", "me");
  assert.deepEqual(info.refusals, []);
});

test("the body refuses text before the first heading, unknown and repeated headings and an empty required field", () => {
  const { refusals } = issueBody(
    BUG,
    "Some words first.\n### Root cause\nx\n### Impact\na\n### impact\nb\n### What happened\n\n",
    "\n",
  );
  assert.deepEqual(refusals, [
    "there is text before the first heading",
    'unknown heading "### Root cause"',
    'the heading "Impact" appears twice',
    'the required field "What happened" is empty',
    'the headings of the form "Bug": What happened, Steps to reproduce, Impact, Cause, Proposed fix',
    "--filed-by is empty or has more than one line",
  ]);
});
