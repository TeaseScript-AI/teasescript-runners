import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { actionRefs, checkoutFindings, mutableRefs, report } from "./workflows.mjs";

const pin = "d23441a48e516b6c34aea4fa41551a30e30af803";

test("a uses: is read in a block entry and in a one-line flow mapping, unquoted and without its comment", () => {
  const text = `      - uses: 'actions/checkout@${pin}' # v6\n        uses: "a/b@${pin}"\n      - {name: Flow, uses: c/d@${pin}, with: {ref: x}}\n`;
  assert.deepEqual(
    actionRefs(text).map(({ ref }) => ref),
    [`actions/checkout@${pin}`, `a/b@${pin}`, `c/d@${pin}`],
  );
});

test("a uses: not pinned to a commit SHA is refused, in each form; a local workflow passes", () => {
  for (const mutable of [
    '        uses: "actions/checkout@main"',
    "    uses: example/repository/.github/workflows/reusable.yml@main",
    "      - {uses: actions/checkout@v6}",
  ])
    assert.equal(
      mutableRefs(`        uses: actions/checkout@${pin}\n${mutable}\n`).length,
      1,
      mutable,
    );
  assert.deepEqual(mutableRefs("    uses: ./.github/workflows/reusable.yml\n"), []);
});

const checkoutWorkflow = (jobPermissions, step, workflowPermissions = "permissions: {}") =>
  [
    workflowPermissions,
    "jobs:",
    "  job:",
    "    runs-on: ubuntu-24.04",
    ...jobPermissions,
    "    steps:",
    `      - ${step}`,
    "",
  ].join("\n");
const checkout = `uses: actions/checkout@${pin}`;

test("a checkout job passes only where its or the workflow's permissions grant contents, or neither sets any", () => {
  assert.deepEqual(
    checkoutFindings(checkoutWorkflow(["    permissions:", "      contents: read"], checkout)),
    [],
  );
  assert.deepEqual(
    checkoutFindings(checkoutWorkflow([], checkout, "permissions:\n  contents: read")),
    [],
  );
  assert.deepEqual(checkoutFindings(checkoutWorkflow([], checkout, "name: CI")), []);
  // (a job's own permissions replace the workflow's)
  assert.deepEqual(
    checkoutFindings(
      checkoutWorkflow(
        ["    permissions:", "      issues: write"],
        checkout,
        "permissions:\n  contents: read",
      ),
    ),
    ["checkout job job cannot read contents"],
  );
  // (a job's last line at the end of the file, with no line end, is read as the archived check read it: a grant
  // there is not seen, so the workflow's decides)
  const atEnd = (workflowPermissions, jobPermissions) =>
    checkoutFindings(
      `${workflowPermissions}\njobs:\n  job:\n    steps:\n      - ${checkout}\n${jobPermissions}`,
    );
  assert.deepEqual(atEnd("permissions:\n  contents: read", "    permissions: read-all"), []);
  assert.deepEqual(atEnd("permissions: {}", "    permissions:\n      contents: read"), [
    "checkout job job cannot read contents",
  ]);
  for (const jobPermissions of [
    [],
    ["    permissions:", "      issues: write"],
    ["    permissions:", "      # contents: read", "      issues: write"],
    ["    permissions: # contents: read", "      issues: write"],
  ])
    assert.deepEqual(
      checkoutFindings(checkoutWorkflow(jobPermissions, checkout)),
      ["checkout job job cannot read contents"],
      jobPermissions.join(" "),
    );
  assert.deepEqual(checkoutFindings(checkoutWorkflow([], `run: echo actions/checkout@${pin}`)), []);
});

test("a job header the check cannot read is refused, so that no checkout job escapes it", () => {
  const commented = checkoutWorkflow([], checkout).replace("  job:\n", "  job: # main job\n");
  assert.deepEqual(checkoutFindings(commented), ["checkout job job cannot read contents"]);
  assert.deepEqual(checkoutFindings(commented.replace("  job:", '  "job":')), [
    'unsupported job header:   "job": # main job',
  ]);
});

test("the report names each finding by file and line, and refuses to pass workflows that use no action", () => {
  const root = mkdtempSync(join(tmpdir(), "workflows-"));
  try {
    // (a missing folder holds no workflow)
    mkdirSync(join(root, ".forgejo/workflows"), { recursive: true });
    writeFileSync(
      join(root, ".forgejo/workflows/ci.yml"),
      "jobs:\n  job:\n    steps:\n      - run: true\n",
    );
    assert.throws(() => report(root), /no workflow uses an action/u);
    mkdirSync(join(root, ".github/workflows"), { recursive: true });
    writeFileSync(
      join(root, ".github/workflows/ci.yml"),
      checkoutWorkflow([], "uses: actions/checkout@v6"),
    );
    assert.deepEqual(report(root), [
      ".github/workflows/ci.yml:6: actions/checkout@v6 is not pinned to a commit SHA",
      ".github/workflows/ci.yml: checkout job job cannot read contents",
    ]);
    // (CRLF line ends read as the archived check read them)
    writeFileSync(
      join(root, ".github/workflows/ci.yml"),
      checkoutWorkflow(["    permissions:", "      contents: read"], checkout).replaceAll(
        "\n",
        "\r\n",
      ),
    );
    assert.deepEqual(report(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
