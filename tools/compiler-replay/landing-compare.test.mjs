// landing-compare's verdict on two trees: one that reads as the base does, and one that says something else.
import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ROOT } from "./common.mjs";
import { compareTrees } from "./landing-compare.mjs";

test("landing-compare passes where both trees read a replay and every report alike, names a replay that neither reads, and fails at one exit status of a recorded replay or one line of a made-up report that differs, with both read-outs kept (#9875)", async () => {
  const root = mkdtempSync(join(tmpdir(), "landing-compare-test-"));
  const home = process.env.HOME;
  try {
    process.env.HOME = root;
    const write = (file, value) => writeFileSync(join(root, file), JSON.stringify(value));
    write("cases.json", [{ name: "s", files: [{ path: "main.tease", source: "exit\n" }] }]);
    write("list.json", { branch: "integration/x", changes: [{ pull: 1 }] });
    const replay = { prefix: "p", batch: "b", main: "m", digest: "d", evidence: null };
    for (const [name, prefix, list] of [
      ["replay", "p", "list.json"],
      ["still-running", "q", "list.json"],
      ["without-its-list", "p", "gone.json"],
    ]) {
      mkdirSync(join(root, "recorded", name), { recursive: true });
      const replays = [{ ...replay, prefix, cases: join(root, "cases.json") }];
      write(join("recorded", name, "landing-replay.json"), {
        list: join(root, list),
        owner: "o",
        replays,
      });
      write(join("recorded", name, "collect.json"), { status: 0 });
      write(join("recorded", name, "reading.json"), {
        lines: ["Ledgers:", "#1: no difference expected; markdown ledger not named", ""],
      });
    }
    writeFileSync(
      join(root, "sx-job"),
      `#!/bin/sh\ncase "$*" in *q-*) echo '[{"state":"running"}]';; *) echo '[]';; esac\n`,
      { mode: 0o755 },
    );
    // (a head that ends 0 whatever the remainder, and names one kind of note otherwise)
    const other = join(root, "other");
    cpSync(join(ROOT, "tools"), join(other, "tools"), { recursive: true });
    symlinkSync(join(ROOT, "tests"), join(other, "tests"));
    const landing = join(other, "tools", "compiler-replay", "landing.mjs");
    let text = readFileSync(landing, "utf8");
    for (const [from, to] of [
      ["return reading.remainder > 0 ? 1 : 0;", "return 0;"],
      [" stands; not ", " stands, not "],
    ]) {
      assert.equal(text.split(from).length, 2, from);
      text = text.replace(from, to);
    }
    writeFileSync(landing, text);
    const compare = (head, name) => {
      mkdirSync(join(root, name));
      return compareTrees({
        base: ROOT,
        head,
        recorded: join(root, "recorded"),
        into: join(root, name),
        out: join(root, `${name}-out`),
        env: { ...process.env, SX_JOB: join(root, "sx-job") },
      });
    };
    const [same, apart] = await Promise.all([compare(ROOT, "same"), compare(other, "apart")]);
    const [running, unread, ...counts] = same.lines;
    assert.match(running, /^NOT READ by either \S+\/still-running: 1 of 1 jobs have not ended/u);
    assert.match(
      unread,
      /^NOT READ by either \S+\/without-its-list: Usage: LIST \S+\/gone\.json: ENOENT/u,
    );
    assert.deepEqual(counts, [
      "recorded landing replays: 1 of 3 the same",
      "made-up reports: 8000 of 8000 the same",
    ]);
    assert.equal(same.exit, 0);

    assert.equal(apart.exit, 1);
    const at = apart.lines.indexOf("  base: exit 1");
    assert.match(apart.lines[at - 1], /^DIFFERS \S+\/recorded\/replay: first at line \d+:$/u);
    assert.equal(apart.lines[at + 1], "  head: exit 0");
    assert.match(readFileSync(join(root, "apart-out", "0-head.txt"), "utf8"), /^exit 0$/mu);
    const made = apart.lines.findIndex((line) => line.includes(" made-up reports of seed 1: "));
    assert.match(apart.lines[made + 1], /^ {2}base: .* stands; not /u);
    assert.match(apart.lines[made + 2], /^ {2}head: .* stands, not /u);
    assert.equal(apart.lines.at(-2), "recorded landing replays: 0 of 3 the same");
  } finally {
    process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
});
