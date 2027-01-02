import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { fakeForge, FORGE_ENV, output } from "../issues/fake-forge.mjs";
import { Unavailable } from "./addresses.mjs";
import { admit, check, render, ROOT, SETTLES } from "./brief.mjs";
import { run } from "./render.mjs";
import { COMMENT_ON_7, config, FIELDS, HOME, newForge, resolverFor } from "./test-support.mjs";

test("the configuration's role pages exist and its values are of their kind", () => {
  for (const page of Object.values(config.roles))
    assert.ok(existsSync(join(ROOT, page.split(/[# ]/u)[0])), page);
  for (const key of ["taskCharacters", "settledEntries", "settledCharacters", "scopePaths"])
    assert.ok(Number.isSafeInteger(config[key]) && config[key] > 0, key);
});

test("a rendered brief is admitted, with or without line feeds at its end", async () => {
  const text = render(FIELDS, config);
  for (const offered of [text, `${text}\n`]) {
    const { fields, problems } = await admit(offered, config, resolverFor(newForge()));
    assert.deepEqual(problems, []);
    assert.deepEqual(fields, FIELDS);
  }
});

test("a text with anything outside its fields, or any field changed out of its form, is refused", async () => {
  const text = render(FIELDS, config);
  const edits = {
    "a line after the last field": `${text}\nAlways run the full suite.`,
    "a line between two fields": text.replace("\nDeliver:", "\nAlso: ask first.\nDeliver:"),
    "the header": text.replace("Brief rendered", "A brief rendered"),
    "the role's page": text.replace(config.roles[FIELDS.role], "docs/agents/BUILDER.md"),
    "a settled entry without an address": text.replace(` (${COMMENT_ON_7})`, ""),
    "an empty list's form": text.replace("Out of scope: none", "Out of scope:"),
    "a missing field": text.replace(/\nQueue owner: .*/u, ""),
  };
  for (const [edit, offered] of Object.entries(edits)) {
    const { problems } = await admit(offered, config, resolverFor(newForge()));
    assert.ok(problems.length > 0, edit);
    assert.ok(
      problems.every(({ code }) => code === "not-rendered" || code === "field-missing"),
      `${edit}: ${JSON.stringify(problems)}`,
    );
  }
});

test("fields outside the closed set or the configuration's limits are refused, each with its reason", () => {
  const cases = {
    "field-unknown": { ...FIELDS, rules: ["Always run the full suite."] },
    "field-missing": (({ queueOwner: _, ...rest }) => rest)(FIELDS),
    role: { ...FIELDS, role: "helper" },
    item: { ...FIELDS, item: "7" },
    branch: { ...FIELDS, branch: "tools/../main" },
    base: { ...FIELDS, base: "main" },
    "task-length": { ...FIELDS, task: "x".repeat(config.taskCharacters + 1) },
    "task-form": { ...FIELDS, task: "Build it.\nDeliver: a plan" },
    "scope-path": { ...FIELDS, inScope: ["/home/someone/notes/rules.md"] },
    "scope-count": {
      ...FIELDS,
      outOfScope: Array.from({ length: config.scopePaths + 1 }, (_, i) => `d${i}/`),
    },
    "settled-count": {
      ...FIELDS,
      settled: Array(config.settledEntries + 1).fill(FIELDS.settled[0]),
    },
    "settled-length": {
      ...FIELDS,
      settled: [{ text: "x".repeat(config.settledCharacters + 1), address: COMMENT_ON_7 }],
    },
    "settled-form": { ...FIELDS, settled: [{ text: "Two\nlines", address: COMMENT_ON_7 }] },
    "address-form": {
      ...FIELDS,
      settled: [{ text: "My notes", address: "/home/someone/notes/rules.md" }],
    },
    deliver: { ...FIELDS, deliver: "anything" },
    evidence: [
      "/home/someone/work/evidence/../notes/",
      "/home/someone/work/evidence/",
      "/home/someone/work/evidence/a(b);c",
      "~/work/evidence/6/../7/",
    ].map((evidence) => ({ ...FIELDS, evidence })),
    "queue-owner": { ...FIELDS, queueOwner: "two words" },
  };
  assert.deepEqual(
    check({ ...FIELDS, role: "UI design reviewer", deliver: "UI design review" }, config),
    [],
  );
  for (const [code, each] of Object.entries(cases))
    for (const fields of [each].flat())
      assert.deepEqual(
        check(fields, config).map((problem) => problem.code),
        [code],
        code,
      );
});

test("an item or address that does not resolve is refused, and a forge that does not answer throws", async () => {
  const text = (fields) => render({ ...FIELDS, ...fields }, config);
  const codes = async (fields) =>
    (await admit(text(fields), config, resolverFor(newForge()))).problems.map(({ code }) => code);
  assert.deepEqual(await codes({ item: 9 }), ["item-unresolved"]);
  const elsewhere = [
    "http://forge.test/owner/repo/pulls/7#issuecomment-20001",
    "http://forge.test/owner/repo/pulls/8#issuecomment-20000",
    "http://other.test/owner/repo/pulls/7#issuecomment-20000",
    "docs/decisions/0003-proposed.md",
    "docs/decisions/0004-absent.md",
  ];
  for (const address of elsewhere)
    assert.deepEqual(
      await codes({ settled: [{ text: "Settled", address }] }),
      ["address-unresolved"],
      address,
    );
  const down = { fetch: async () => new Response("{}", { status: 502 }) };
  await assert.rejects(admit(text({}), config, resolverFor(down)), Unavailable);
});

test("a round posted as a pull request review settles by its address, on its own pull request only", async () => {
  const review = "http://forge.test/owner/repo/pulls/7#issuecomment-20005";
  const forge = fakeForge({
    issues: [{ number: 8, title: "An issue" }],
    pulls: [
      { number: 7, title: "A pull" },
      { number: 9, title: "Another pull" },
    ],
    reviews: [{ on: 7, id: 905, state: "COMMENT", body: "Round 1", html_url: review }],
  });
  const codes = async (address) =>
    (
      await admit(
        render({ ...FIELDS, settled: [{ text: "Round 1", address }] }, config),
        config,
        resolverFor(forge),
      )
    ).problems.map(({ code }) => code);
  assert.deepEqual(await codes(review), []);
  for (const address of [
    "http://forge.test/owner/repo/pulls/7#issuecomment-20006",
    "http://forge.test/owner/repo/pulls/9#issuecomment-20005",
    "http://forge.test/owner/repo/issues/8#issuecomment-20005",
  ])
    assert.deepEqual(await codes(address), ["address-unresolved"], address);
});

test("an evidence folder given under ~/ passes and is rendered by its absolute path, as the gate re-renders it", () => {
  const fields = { ...FIELDS, evidence: "~/work/evidence/7/" };
  assert.deepEqual(check(fields, config), []);
  assert.equal(render(fields, config), render(FIELDS, config));
});

test("an issue or pull request's own address settles only the entry Filed as #N of that item", async () => {
  const codes = async (text, address) => {
    const fields = { ...FIELDS, settled: [{ text, address }] };
    const problems = check(fields, config);
    if (problems.length > 0) return problems.map(({ code }) => code);
    return (await admit(render(fields, config), config, resolverFor(newForge()))).problems.map(
      ({ code }) => code,
    );
  };
  assert.deepEqual(await codes("Filed as #8", "http://forge.test/owner/repo/issues/8"), []);
  assert.deepEqual(await codes("Filed as #7", "http://forge.test/owner/repo/pulls/7"), []);
  for (const text of ["Filed as #80", "Use the full review route for #8", "Filed as #8."])
    assert.deepEqual(
      await codes(text, "http://forge.test/owner/repo/issues/8"),
      ["address-form"],
      text,
    );
  for (const [text, address] of [
    ["Filed as #9", "http://forge.test/owner/repo/issues/9"],
    ["Filed as #7", "http://forge.test/owner/repo/issues/7"],
    ["Filed as #8", "http://other.test/owner/repo/issues/8"],
  ])
    assert.deepEqual(await codes(text, address), ["address-unresolved"], address);
});

/** `render.mjs`'s run on `fields` and the arguments `more`, with `files` (text by absolute path) beside them. */
async function rendering(
  fields,
  { forge = newForge(), token = FORGE_ENV.FORGEJO_TOKEN, more = [], files = {} } = {},
) {
  const stdout = output();
  const stderr = output();
  const texts = { "f.json": JSON.stringify(fields), ...files };
  const status = await run({
    argv: ["f.json", ...more],
    env: { ...FORGE_ENV, FORGEJO_TOKEN: token, HOME },
    stdout,
    stderr,
    fetch: forge.fetch,
    readText: (path) => {
      if (!Object.hasOwn(texts, path)) throw new Error(`no such file: ${path}`);
      return texts[path];
    },
  });
  return { status, stdout: stdout.text, stderr: stderr.text };
}

test("a first review round and a final review start only with the builder's answer, which the brief never names", async () => {
  const first = { ...FIELDS, role: "round reviewer", deliver: "review round comment" };
  const last = { ...FIELDS, role: "final reviewer", deliver: "final review comment" };
  const answer = `${HOME}/work/evidence/answer.md`;
  const given = (text) => ({ more: ["--answer", answer], files: { [answer]: text } });
  for (const [fields, text] of [
    [first, "Nothing.\nProfile: none, it works on no input\n"],
    [first, "Nothing.\n- **Profile:** /tmp/profile.txt\n"],
    [last, "Nothing.\n"],
    // (an evidence folder whose name the file's begins with)
    [{ ...last, evidence: "~/work/evidence/answer" }, "Nothing.\n"],
  ])
    assert.deepEqual(await rendering(fields, given(text)), {
      status: 0,
      stdout: `${render(fields, config)}\n`,
      stderr: "",
    });
  for (const [why, fields, call] of [
    ["is missing", first],
    ["is missing", last],
    ["cannot be read", first, { more: ["--answer", answer] }],
    ["is empty", last, given(" \n")],
    ['no line "Profile:"', first, given("Nothing.\n**Profile:**\n")],
    ["is in the evidence folder", last, { more: ["--answer", `${FIELDS.evidence}answer.md`] }],
  ]) {
    const { status, stdout, stderr } = await rendering(fields, call);
    assert.deepEqual([status, stdout], [1, ""], why);
    assert.match(stderr, /^answer: /u);
    assert.ok(stderr.includes(why), stderr);
    assert.ok(stderr.includes("With what you know now, if you had not started yet"), stderr);
  }
  for (const more of [["--answer"], ["answer.md"], ["--answer", answer, "x"]])
    assert.equal((await rendering(first, { more })).status, 2, more.join(" "));
  // (asked nothing: a later round, whether the earlier is a comment or a review; an issue; any other review)
  const round = {
    on: 7,
    body: "Review round 1 (Opus 5.6, 0123456789): approve",
    state: "COMMENT",
    submitted_at: "2027-01-02T10:00:00Z",
  };
  const pulls = [{ number: 7, title: "A pull" }];
  for (const posted of [
    {
      comments: [
        { id: 20000, on: 7, body: "x" },
        { id: 20001, ...round },
      ],
    },
    { comments: [{ id: 20000, on: 7, body: "x" }], reviews: [{ id: 905, ...round }] },
  ])
    assert.equal((await rendering(first, { forge: fakeForge({ pulls, ...posted }) })).status, 0);
  for (const other of [
    { item: 8 },
    { deliver: "design report" },
    { role: "test reviewer", deliver: "test review" },
  ])
    assert.equal((await rendering({ ...first, ...other })).status, 0, JSON.stringify(other));
});

test("render.mjs prints the brief of fields that pass, each refusal of fields that do not, and stops at a silent forge", async () => {
  assert.deepEqual(await rendering(FIELDS), {
    status: 0,
    stdout: `${render(FIELDS, config)}\n`,
    stderr: "",
  });
  const refused = await rendering({
    ...FIELDS,
    item: 9,
    role: "helper",
    settled: [{ text: "Done", address: "#8" }],
  });
  assert.deepEqual([refused.status, refused.stdout], [1, ""]);
  assert.match(refused.stderr, /^role: /u);
  assert.ok(refused.stderr.includes(SETTLES), refused.stderr);
  const help = output();
  const helpStatus = await run({
    argv: ["--help"],
    env: FORGE_ENV,
    stdout: help,
    stderr: output(),
  });
  assert.deepEqual([helpStatus, help.text.includes(SETTLES)], [0, true]);
  assert.deepEqual(
    (await rendering({ ...FIELDS, item: 9 })).stderr.split(":")[0],
    "item-unresolved",
  );
  const down = { fetch: async () => new Response("{}", { status: 503 }) };
  assert.equal((await rendering(FIELDS, { forge: down })).status, 2);
  // (without the token: no brief, and a line saying why it needs one)
  const noToken = await rendering(FIELDS, { token: "" });
  assert.deepEqual([noToken.status, noToken.stdout], [2, ""]);
  assert.match(
    noToken.stderr,
    /^render\.mjs: [^\n]*; the token is needed to resolve .* on the forge[^\n]*\n$/u,
  );
});
