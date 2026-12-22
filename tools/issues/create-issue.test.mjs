import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { run } from "./create-issue.mjs";
import { fakeForge, FORGE_ENV, output } from "./fake-forge.mjs";
import { readLabelList } from "./label-list.mjs";

// The file's case folders go in one folder that is removed when the file ends, failed cases too.
const TEMP = mkdtempSync(join(tmpdir(), "create-issue-"));
after(() => rmSync(TEMP, { recursive: true, force: true }));

const LABELS = [
  { name: "area:runtime", color: "0e8a16", description: "The engine" },
  { name: "area:compiler", color: "5319e7", description: "Checking" },
  { name: "area:tooling", color: "1d76db", description: "The tools" },
  { name: "needs triage", color: "c5c5c5", description: "New" },
  { name: "owner: input", color: "fbca04", description: "A question" },
  { name: "spare capacity", color: "8250df", description: "Can wait" },
  { name: "friction", color: "c5def5", description: "A filed friction line" },
  { name: "task", color: "0052cc", description: "Planned work" },
  { name: "decision", color: "d876e3", description: "A question the owner must decide" },
];

const FORMS = [
  {
    name: "Task",
    file_name: ".github/ISSUE_TEMPLATE/task.yml",
    labels: ["task", "needs triage"],
    body: [
      {
        type: "textarea",
        id: "goal",
        attributes: { label: "Goal" },
        validations: { required: true },
      },
      { type: "textarea", id: "scope", attributes: { label: "Scope" } },
    ],
  },
  {
    name: "Decision",
    file_name: ".github/ISSUE_TEMPLATE/decision.yml",
    labels: ["decision", "needs triage", "owner: input"],
    body: [
      {
        type: "textarea",
        id: "question",
        attributes: { label: "Question" },
        validations: { required: true },
      },
    ],
  },
];

const MILESTONES = [
  { id: 21, title: "Switch: V2 type checker" },
  { id: 22, title: "Switch: generated JavaScript" },
];

function listFile(list) {
  const file = join(mkdtempSync(join(TEMP, "list-")), "labels.json");
  writeFileSync(file, JSON.stringify(list));
  return file;
}

const LABEL_FILE = listFile(LABELS);

async function create(
  argv,
  {
    body = "### Goal\nShip it.\n",
    forge = fakeForge({ labels: LABELS, forms: FORMS, milestones: MILESTONES }),
    env = FORGE_ENV,
    labelFile = LABEL_FILE,
  } = {},
) {
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv,
    env,
    fetch: forge.fetch,
    stdout,
    stderr,
    readBody: () => body,
    labelFile,
  });
  return { status, stdout: stdout.text, stderr: stderr.text, forge };
}

// Every required option but the area and who can meet the problem.
const UNMET = [
  "--form",
  "task",
  "--title",
  "Keep the engine's stores in one place",
  "--filed-by",
  "orchestrator 2 (runtime)",
  "--body-file",
  "-",
];
const BASE = [...UNMET, "--met-by", "builder"];

test("an issue is created with its form's labels, its area, further labels and a milestone", async () => {
  const result = await create([
    ...BASE,
    "--area",
    "runtime",
    "--label",
    "owner: input",
    "--milestone",
    "Switch: generated JavaScript",
  ]);
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.equal(result.stdout, "#3000 http://forge.test/owner/repo/issues/3000\n");
  const ids = new Map(result.forge.state.labels.map((label) => [label.name, label.id]));
  assert.deepEqual(result.forge.state.writes, [
    {
      method: "POST",
      path: "/issues",
      body: {
        title: "Keep the engine's stores in one place",
        body: "### Goal\n\nShip it.\n\nFiled by: orchestrator 2 (runtime)",
        labels: [
          ids.get("task"),
          ids.get("needs triage"),
          ids.get("area:runtime"),
          ids.get("owner: input"),
        ],
        milestone: 22,
      },
    },
  ]);
});

test("a decision gets owner: input from its form, and an area given in full is accepted", async () => {
  const result = await create(
    [
      "--form",
      "decision",
      "--area",
      "area:compiler",
      "--met-by",
      "creator",
      "--title",
      "Decide how a store is checked",
      "--filed-by",
      "me",
      "--body-file",
      "-",
    ],
    { body: "### question\nWhich one?" },
  );
  assert.equal(result.status, 0, result.stderr);
  const ids = new Map(result.forge.state.labels.map((label) => [label.name, label.id]));
  const [write] = result.forge.state.writes;
  assert.deepEqual(write.body.labels, [
    ids.get("decision"),
    ids.get("needs triage"),
    ids.get("owner: input"),
    ids.get("area:compiler"),
  ]);
  assert.equal(write.body.milestone, undefined);
});

test("a dry run prints what it would send and writes nothing", async () => {
  const result = await create([...BASE, "--area", "tooling", "--dry-run"]);
  assert.equal(result.status, 0);
  assert.equal(
    result.stdout,
    "title: Keep the engine's stores in one place\nlabels: task, needs triage, area:tooling\nmilestone: none\n\n" +
      "### Goal\n\nShip it.\n\nFiled by: orchestrator 2 (runtime)\n",
  );
  assert.deepEqual(result.forge.state.writes, []);
});

test("every refusal is printed at once and nothing is created", async () => {
  const result = await create(
    [
      "--form",
      "task",
      "--title",
      "Runtime: keep the stores",
      "--filed-by",
      "me",
      "--body-file",
      "-",
      "--area",
      "runtimes",
      "--area",
      "compiler",
      "--label",
      "area:runtime",
      "--label",
      "platform",
      "--label",
      "spare capacity",
      "--met-by",
      "maker",
      "--milestone",
      "Runtime 9",
    ],
    { body: "### Goal\n\n### Scope\nall" },
  );
  assert.equal(result.status, 2);
  const lines = result.stderr.trim().split("\n");
  assert.match(lines[0], /prefix "Runtime:"/u);
  assert.deepEqual(lines.slice(1), [
    "more than one area: area:runtimes, area:compiler; an issue has one area label",
    '"area:runtimes" is no area label; the areas: area:runtime, area:compiler, area:tooling',
    '--met-by "maker" is not one of player, creator, builder, nobody: who can meet the problem: player or ' +
      "creator (a product defect in a case a creator can write), builder (a tool or test problem builders meet) " +
      "or nobody (only a test, a check or a tool is weaker than it should be)",
    '"area:runtime" is an area label: give it as --area',
    '"platform" is not in .github/labels.json',
    '"spare capacity" is set at filing only by --met-by nobody, and never on a problem a player or creator meets ' +
      "(docs/DEVELOPMENT-WORKFLOW.md#issue-sizing)",
    'the required field "Goal" is empty',
    'no open milestone "Runtime 9"; the open ones: "Switch: V2 type checker", "Switch: generated JavaScript"',
  ]);
  assert.deepEqual(result.forge.state.writes, []);
});

test("an unknown form, a missing area or --met-by and a label the forge lacks are refused; .yml is optional", async () => {
  const missing = await create(UNMET);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /^missing: --area, --met-by\n/u);
  assert.deepEqual(missing.forge.state.writes, []);
  const unknownForm = await create(["--form", "bug", ...BASE.slice(2), "--area", "runtime"]);
  assert.equal(unknownForm.status, 2);
  assert.match(unknownForm.stderr, /no form "bug"; the forms: task, decision/u);
  const suffixed = await create([
    "--form",
    "task.yml",
    ...BASE.slice(2),
    "--area",
    "runtime",
    "--dry-run",
  ]);
  assert.equal(suffixed.status, 0, suffixed.stderr);
  const forge = fakeForge({
    labels: LABELS.filter((label) => label.name !== "needs triage"),
    forms: FORMS,
  });
  const unsynced = await create([...BASE, "--area", "runtime"], { forge });
  assert.equal(unsynced.status, 2);
  assert.match(unsynced.stderr, /the forge has no label "needs triage"/u);
  assert.deepEqual(forge.state.writes, []);
});

test("--met-by nobody adds the spare capacity label, and with area:tooling it is refused", async () => {
  const spare = await create([...UNMET, "--area", "runtime", "--met-by", "nobody", "--dry-run"]);
  assert.equal(spare.status, 0, spare.stderr);
  assert.match(spare.stdout, /^labels: task, needs triage, area:runtime, spare capacity$/mu);
  // The label given as well is no second refusal: with nobody it is the one the option sets.
  const hypothetical = await create([
    ...UNMET,
    "--area",
    "tooling",
    "--met-by",
    "nobody",
    "--label",
    "spare capacity",
  ]);
  assert.equal(hypothetical.status, 2);
  assert.equal(
    hypothetical.stderr,
    "--met-by nobody with area:tooling: a tool problem no builder meets is not filed, it is closed " +
      "(owner's rule, docs/DEVELOPMENT-WORKFLOW.md#issue-sizing)\n",
  );
  assert.deepEqual(hypothetical.forge.state.writes, []);
});

test("a missing token is refused before any request, and a forge error exits 1 with its message", async () => {
  let requests = 0;
  const noToken = await create([...BASE, "--area", "runtime"], {
    env: {},
    forge: {
      fetch: () => {
        requests += 1;
        return new Response(null, { status: 401 });
      },
    },
  });
  assert.equal(noToken.status, 2);
  assert.match(noToken.stderr, /FORGEJO_TOKEN is not set/u);
  assert.equal(requests, 0, "requests before missing-token refusal");
  const wrongToken = await create([...BASE, "--area", "runtime"], {
    env: { ...FORGE_ENV, FORGEJO_TOKEN: "other" },
  });
  assert.equal(wrongToken.status, 1);
  assert.equal(wrongToken.stderr, "GET /issue_templates: 401 token is required\n");
  assert.doesNotMatch(wrongToken.stderr, /other/u);
});

test("a friction issue gets its label and its two first lines from --friction and --files", async () => {
  const result = await create([
    ...BASE,
    "--area",
    "runtime",
    "--friction",
    " misleading code ",
    "--files",
    "tools/issues/forge.mjs",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const [write] = result.forge.state.writes;
  assert.equal(
    write.body.body,
    "Friction class: misleading code\nFiles: tools/issues/forge.mjs\n\n### Goal\n\nShip it.\n\n" +
      "Filed by: orchestrator 2 (runtime)",
  );
  const ids = new Map(result.forge.state.labels.map((label) => [label.name, label.id]));
  assert.ok(write.body.labels.includes(ids.get("friction")));

  const label = await create([...BASE, "--area", "runtime", "--label", "friction"]);
  assert.equal(label.status, 2);
  assert.match(label.stderr, /give a friction issue as --friction and --files/u);
  const half = await create([...BASE, "--area", "runtime", "--friction", "structure"]);
  assert.equal(half.status, 2);
  assert.match(half.stderr, /--friction and --files go together/u);
});

test("no message carries the token: a malformed one is refused unquoted, and the forge's text is redacted", async () => {
  const malformed = await create([...BASE, "--area", "runtime"], {
    env: { ...FORGE_ENV, FORGEJO_TOKEN: "secret-value\nsecond-line" },
  });
  assert.equal(malformed.status, 2);
  assert.doesNotMatch(malformed.stderr, /secret-value/u);

  const echo = {
    fetch: async (_url, options) =>
      new Response(JSON.stringify({ message: `bad ${options.headers.Authorization}` }), {
        status: 500,
      }),
  };
  const echoed = await create([...BASE, "--area", "runtime"], { forge: echo });
  assert.equal(echoed.status, 1);
  assert.equal(echoed.stderr, "GET /issue_templates: 500 bad token <token>\n");

  const thrower = {
    fetch: async (_url, options) => {
      throw new TypeError(`invalid header ${options.headers.Authorization}`);
    },
  };
  const thrown = await create([...BASE, "--area", "runtime"], { forge: thrower });
  assert.equal(thrown.status, 1);
  assert.equal(thrown.stderr, "GET /issue_templates: invalid header token <token>\n");
});

test("a friction label a form gives needs --friction and --files too", async () => {
  const forms = [{ ...FORMS[0], labels: ["needs triage", "friction"] }];
  const forge = fakeForge({ labels: LABELS, forms });
  const result = await create([...BASE, "--area", "runtime"], { forge });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /give a friction issue as --friction and --files/u);
  assert.deepEqual(forge.state.writes, []);
});

test("the token is replaced in everything the tool prints, a reply's address and a failed read included", async () => {
  const token = FORGE_ENV.FORGEJO_TOKEN;
  const forge = fakeForge({ labels: LABELS, forms: FORMS });
  const echo = {
    fetch: async (url, options) => {
      if (options.method !== "POST") return forge.fetch(url, options);
      return new Response(
        JSON.stringify({ number: 42, html_url: `http://forge.test/issues/42?${token}` }),
      );
    },
  };
  const created = await create([...BASE, "--area", "runtime"], { forge: echo });
  assert.equal(created.status, 0);
  assert.equal(created.stdout, "#42 http://forge.test/issues/42?<token>\n");

  const failing = {
    fetch: async () => ({
      ok: true,
      headers: new Headers(),
      text: async () => {
        throw new Error(`body failed ${token}`);
      },
    }),
  };
  const failed = await create([...BASE, "--area", "runtime"], { forge: failing });
  assert.equal(failed.status, 1);
  assert.equal(failed.stderr, "GET /issue_templates: body failed <token>\n");
});

const KINDS = ["bug", "feature", "task", "decision"];

test("each issue form gives exactly its own kind label, and the label list has every kind", () => {
  for (const kind of KINDS) {
    const form = readFileSync(
      new URL(`../../.github/ISSUE_TEMPLATE/${kind}.yml`, import.meta.url),
      "utf8",
    );
    const block = /^labels:\n((?: {2}- .*\n)+)/mu.exec(form)?.[1] ?? "";
    const labels = block
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.replace(/^ {2}- /u, "").replace(/^(["'])(.*)\1$/u, "$2"));
    assert.deepEqual(
      labels.filter((label) => KINDS.includes(label)),
      [kind],
      kind,
    );
  }
  const listed = readLabelList().map((label) => label.name);
  for (const kind of KINDS) assert.ok(listed.includes(kind), kind);
});

test("a kind label is the form's to set: --label with one is refused, its form on the forge or not", async () => {
  for (const kind of KINDS.filter((kind) => kind !== "bug")) {
    const result = await create([...BASE, "--area", "runtime", "--label", kind]);
    assert.equal(result.status, 2, kind);
    assert.match(result.stderr, new RegExp(`"${kind}" is a kind label: the form sets it`, "u"));
    assert.deepEqual(result.forge.state.writes, [], kind);
  }
  const forge = fakeForge({
    labels: [...LABELS, { name: "bug", color: "d73a4a", description: "x" }],
    forms: FORMS,
  });
  const labelFile = listFile([...LABELS, { name: "bug", color: "d73a4a", description: "x" }]);
  for (const mode of [[], ["--dry-run"]]) {
    const result = await create([...BASE, "--area", "runtime", "--label", "bug", ...mode], {
      forge,
      labelFile,
    });
    assert.equal(result.status, 2, mode.join(" "));
    assert.match(result.stderr, /"bug" is a kind label: the form sets it/u);
    assert.deepEqual(forge.state.writes, []);
  }
});

test("a label list whose problem quotes the token is reported with the token replaced", async () => {
  const token = FORGE_ENV.FORGEJO_TOKEN;
  const labelFile = listFile([{ ...LABELS[0], [token]: true }]);
  const result = await create([...BASE, "--area", "runtime"], { labelFile });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /label 1 has unknown fields: <token>/u);
  assert.doesNotMatch(result.stderr, new RegExp(token, "u"));
  assert.deepEqual(result.forge.state.writes, []);
});
