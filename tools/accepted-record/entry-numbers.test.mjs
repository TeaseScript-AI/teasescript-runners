import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { fakeForge, FORGE_ENV, output } from "../issues/fake-forge.mjs";
import { RECORD } from "./entries.mjs";
import { run } from "./entry-numbers.mjs";

test("the next number is above main's and every open head's, and a number two sides add as different entries is named", async () => {
  const root = mkdtempSync(join(tmpdir(), "entry-numbers-"));
  try {
    // (a folder name that ends in a space, which the checkout's top keeps)
    const work = join(root, "work ");
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: work,
        encoding: "utf8",
      }).trim();
    execFileSync("git", ["init", "-q", "--bare", join(root, "origin.git")]);
    mkdirSync(join(work, RECORD), { recursive: true });
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", join(root, "origin.git"));
    const page = join(work, RECORD, "a.md");
    const entry = (number, summary, rule = summary) =>
      `\n### r4-${number}\n\n**${summary}**\n\n**Rule.** ${rule}\n`;
    const add = (number, summary, rule, message = `r4-${number}`) => {
      appendFileSync(page, entry(number, summary, rule));
      git("commit", "-qam", message);
      return git("rev-parse", "HEAD");
    };
    writeFileSync(page, "# A\n");
    git("add", "-A");
    git("commit", "-qm", "page");
    git("push", "-q", "origin", "main");
    const none = output();
    assert.equal(
      await run({
        env: FORGE_ENV,
        fetch: fakeForge({ pulls: [] }).fetch,
        stdout: output(),
        stderr: none,
        cwd: work,
      }),
      2,
    );
    assert.match(none.text, /^main \([0-9a-f]+\) holds no .+ entry\n$/u);
    add(1, "One.");
    const old = add(2, "Two.");
    const heads = {};
    const branch = (number, from, ...entries) => {
      git("switch", "-q", "--detach", from);
      for (const [n, summary, rule] of entries) heads[number] = add(n, summary, rule);
    };
    branch(10, old, [3, "Three."]);
    branch(11, heads[10], [4, "Four."]);
    // #10 rewords its r4-3 after #11 stacked on it: still one entry, held at their merge base
    git("switch", "-q", "--detach", heads[10]);
    writeFileSync(page, readFileSync(page, "utf8").replaceAll("Three.", "Three, reworded."));
    git("commit", "-qam", "reword");
    heads[10] = git("rev-parse", "HEAD");
    branch(12, old, [3, "Another three."]);
    branch(13, old, [5, "Five."], [6, "Six."]);
    branch(14, old, [5, "Five.", "Another rule under #13's summary."]);
    git("switch", "-q", "main");
    add(5, "Five.", undefined, "Squash-land #13's r4-5: the same entry, another commit");
    git(
      "push",
      "-q",
      "origin",
      "main",
      ...Object.entries(heads).map(([n, sha]) => `${sha}:refs/pull/${n}/head`),
    );
    const pulls = Object.entries(heads).map(([number, sha]) => ({
      number: Number(number),
      head: { sha },
    }));
    const stdout = output();
    const stderr = output();
    const status = await run({
      env: FORGE_ENV,
      fetch: fakeForge({ pulls }).fetch,
      stdout,
      stderr,
      cwd: work,
    });
    assert.equal(stderr.text, "");
    assert.equal(status, 0);
    assert.equal(git("for-each-ref", "refs/entry-numbers/"), ""); // (its own refs removed)
    assert.deepEqual(stdout.text.split("\n"), [
      "next: r4-7",
      "#10 and #12 each add r4-3 (a.md, a.md)",
      "#11 and #12 each add r4-3 (a.md, a.md)",
      "#13 and #14 each add r4-5 (a.md, a.md)",
      "#14 adds r4-5 (a.md), which main holds as another entry (a.md)",
      "",
    ]);

    // #10 moves on to r4-9 after the forge listed it: its ref's commit is read, not the listed one still at hand; run
    // from the record's own folder
    branch(10, heads[10], [9, "Nine."]);
    git("push", "-q", "origin", `${heads[10]}:refs/pull/10/head`);
    const moved = output();
    const listed = [{ number: 10, head: { sha: pulls[0].head.sha } }];
    assert.equal(
      await run({
        env: FORGE_ENV,
        fetch: fakeForge({ pulls: listed }).fetch,
        stdout: moved,
        stderr: output(),
        cwd: join(work, RECORD),
      }),
      0,
    );
    assert.equal(moved.text, "next: r4-10\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
