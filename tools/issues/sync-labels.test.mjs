import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { fakeForge, FORGE_ENV, output } from "./fake-forge.mjs";
import { labelListProblems, readLabelList } from "./label-list.mjs";
import { run } from "./sync-labels.mjs";

// The file's case folders go in one folder that is removed when the file ends, failed cases too.
const TEMP = mkdtempSync(join(tmpdir(), "sync-labels-"));
after(() => rmSync(TEMP, { recursive: true, force: true }));

test("the repository's label list is well formed and has the area labels", () => {
  const list = readLabelList();
  assert.ok(list.some((label) => label.name === "needs triage"));
  assert.ok(list.filter((label) => label.name.startsWith("area:")).length > 0);
});

test("a malformed label list names each problem", () => {
  assert.deepEqual(labelListProblems({}), ["the label list is not a JSON list"]);
  assert.deepEqual(
    labelListProblems([
      { name: "a", color: "00ff00", description: "d" },
      { name: "a", color: "#00FF00", description: " " },
      { name: " b,c", color: "00ff00", description: "d", exclusive: true },
      "x",
    ]),
    [
      'label 2: "a" is listed twice',
      "label 2: the color is not six lowercase hex digits",
      "label 2: the description is empty",
      "label 3 has unknown fields: exclusive",
      "label 3: the name is not a non-empty string without commas or outer spaces",
      "label 4 is not an object",
    ],
  );
});

function listFile(list) {
  const file = join(mkdtempSync(join(TEMP, "list-")), "labels.json");
  writeFileSync(file, typeof list === "string" ? list : JSON.stringify(list));
  return file;
}

async function sync(forge, list, argv = []) {
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv,
    env: FORGE_ENV,
    fetch: forge.fetch,
    stdout,
    stderr,
    file: listFile(list),
  });
  return { status, stdout: stdout.text, stderr: stderr.text };
}

const LIST = [
  { name: "area:runtime", color: "0e8a16", description: "The engine" },
  { name: "needs triage", color: "c5c5c5", description: "New; no coordinator has taken it yet." },
  { name: "friction", color: "c5def5", description: "A filed friction line" },
];

test("the sync creates, updates and deletes until the forge's labels equal the list", async () => {
  const forge = fakeForge({
    labels: [
      { name: "area:runtime", color: "0E8A16", description: "The engine" },
      {
        name: "needs triage",
        color: "c5c5c5",
        description: "New; not yet assigned to an orchestrator.",
      },
      { name: "unused", color: "000000", description: "" },
    ],
  });
  const result = await sync(forge, LIST);
  assert.deepEqual(result, {
    status: 0,
    stdout: 'created "friction"\nupdated "needs triage" (description)\ndeleted "unused"\n',
    stderr: "",
  });
  assert.deepEqual(
    forge.state.labels.map(({ name, color, description }) => ({ name, color, description })),
    [LIST[0], LIST[1], LIST[2]],
  );
  const again = await sync(forge, LIST);
  assert.deepEqual(again, { status: 0, stdout: "", stderr: "" });
});

test("a label items carry is kept and fails the run after the other changes", async () => {
  const forge = fakeForge({
    labels: [
      { name: "platform", color: "1d76db", description: "The platform orchestrator's work." },
    ],
    issues: [
      { number: 1, labels: ["platform"] },
      { number: 2, labels: ["platform", "friction"] },
    ],
  });
  const result = await sync(forge, LIST);
  assert.equal(result.status, 1);
  assert.equal(
    result.stdout,
    'created "area:runtime"\ncreated "needs triage"\ncreated "friction"\n',
  );
  assert.match(result.stderr, /^kept "platform": 2 issues and pull requests carry it\n/u);
  assert.match(result.stderr, /rename it on the forge first/u);
  assert.ok(forge.state.labels.some((label) => label.name === "platform"));
  assert.ok(!forge.state.writes.some((write) => write.method === "DELETE"));
});

test("a dry run reads and reports but writes nothing", async () => {
  const forge = fakeForge({ labels: [{ name: "unused", color: "000000", description: "x" }] });
  const result = await sync(forge, LIST, ["--dry-run"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^would have created "area:runtime"\n/u);
  assert.match(result.stdout, /would have deleted "unused"\n$/u);
  assert.deepEqual(forge.state.writes, []);
});

test("a malformed list or a missing token stops before any request", async () => {
  let requests = 0;
  const fetch = () => {
    requests += 1;
    return Response.json([]);
  };
  const malformed = await sync({ fetch }, [{ name: "x", color: "red", description: "x" }]);
  assert.equal(malformed.status, 2);
  assert.match(malformed.stderr, /label 1: the color is not six lowercase hex digits/u);
  const notJson = await sync({ fetch }, "[");
  assert.equal(notJson.status, 2);
  const stderr = output();
  const status = await run({
    argv: [],
    env: {},
    fetch,
    stdout: output(),
    stderr,
    file: listFile(LIST),
  });
  assert.equal(status, 2);
  assert.match(stderr.text, /FORGEJO_TOKEN is not set/u);
  assert.equal(requests, 0, "requests before local refusal");
});

test("a count that is no whole number refuses the delete", async () => {
  for (const count of ["not-a-count", "-1", "", "1.5"]) {
    const forge = fakeForge({ labels: [{ name: "legacy", color: "000000", description: "x" }] });
    const fetch = async (url, options) => {
      const reply = await forge.fetch(url, options);
      if (!url.includes("/issues?")) return reply;
      return new Response(await reply.text(), { status: 200, headers: { "X-Total-Count": count } });
    };
    const stderr = output();
    const status = await run({
      argv: [],
      env: FORGE_ENV,
      fetch,
      stdout: output(),
      stderr,
      file: listFile([]),
    });
    assert.equal(status, 1, count);
    assert.match(stderr.text, /is no whole number/u, count);
    assert.ok(
      forge.state.labels.some((label) => label.name === "legacy"),
      count,
    );
  }
});

test("a forge that cuts pages below the asked size is still read to its end", async () => {
  const many = Array.from({ length: 61 }, (_, index) => ({
    name: `label ${index}`,
    color: "000000",
    description: "x",
  }));
  const forge = fakeForge({ labels: many, cap: 30 });
  const result = await sync(forge, many);
  assert.deepEqual(result, { status: 0, stdout: "", stderr: "" });
  assert.deepEqual(forge.state.writes, []);
});

test("a kept label's name that holds the token is printed with the token replaced", async () => {
  const token = FORGE_ENV.FORGEJO_TOKEN;
  const name = `x ${token}`;
  const forge = fakeForge({
    labels: [{ name, color: "000000", description: "x" }],
    issues: [{ number: 1, labels: ["NAME"] }],
  });
  // The fake refuses its token anywhere in a URL; the name in the count's filter is stood in for.
  const fetch = (url, options) =>
    forge.fetch(url.replace(encodeURIComponent(name), "NAME"), options);
  const stderr = output();
  const status = await run({
    argv: [],
    env: FORGE_ENV,
    fetch,
    stdout: output(),
    stderr,
    file: listFile([]),
  });
  assert.equal(status, 1);
  assert.match(stderr.text, /^kept "x <token>": 1 issues/u);
  assert.doesNotMatch(stderr.text, new RegExp(token, "u"));
});
