import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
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
import { PART_RECORD, partCommand } from "./smoke-parts.mjs";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

/**
 * The tool beside a queue, a git and a landing tool that only log their calls: `queued` holds the job ids the queue
 * gives, in order, and `job(id, …)` leaves a job's results as the queue does.
 */
function beside(context, scripts, queued) {
  const home = mkdtempSync(join(tmpdir(), "queue-smoke-"));
  context.after(() => rmSync(home, { recursive: true }));
  const calls = join(home, "calls");
  writeFileSync(calls, "");
  writeFileSync(join(home, "ids"), queued.map((id) => `${id}\n`).join(""));
  const give = `if [ "$1" = submit ]; then head -n 1 "${home}/ids"; sed -i 1d "${home}/ids"; fi`;
  for (const [name, script] of Object.entries({ "sx-job": give, ...scripts }))
    writeFileSync(join(home, name), `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${script}\n`, {
      mode: 0o755,
    });
  return {
    job(id, commit, command, { stdout = "", record, stop } = {}) {
      const folder = join(home, "jobs/results/o/c", id);
      mkdirSync(join(folder, "out/player-browser-smoke-1"), { recursive: true });
      const meta = { command, exit: 0, revisions: { SX_CHECKOUT: { commit } } };
      writeFileSync(join(folder, "meta.json"), JSON.stringify(meta));
      appendFileSync(join(folder, "stdout"), stdout);
      if (record) writeFileSync(join(folder, "out", PART_RECORD), JSON.stringify(record));
      if (stop)
        writeFileSync(join(folder, "out/player-browser-smoke-1/stop.json"), JSON.stringify(stop));
      return folder;
    },
    run(...args) {
      const tool = join(import.meta.dirname, "queue-smoke.mjs");
      const env = { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}` };
      const all = [tool, "--owner", "o", "--campaign", "c", ...args];
      const { status, stdout } = spawnSync(process.execPath, all, { env, encoding: "utf8" });
      return { status, stdout, calls: readFileSync(calls, "utf8").trim().split("\n") };
    },
  };
}

test("a landing list's smoke plays what it would land as, on a branch that a pass deletes", (context) => {
  const [id, alone] = ["000000000001", "000000000002"];
  const branch = `smoke/${HEAD.slice(0, 12)}`;
  const scripts = {
    node: `echo "${HEAD} on main ${BASE}, 2 commits"`,
    git: `if [ "$1" = ls-remote ]; then echo "${HEAD}	refs/heads/${branch}"; fi`,
  };
  const smoke = beside(context, scripts, [id, alone]);
  const record = { tree: HEAD, all: ["a"], ran: ["a"], failed: [], leftOut: [] };
  smoke.job(id, HEAD, partCommand(1, 1), { record });
  const { status, stdout, calls } = smoke.run("--parts", "1", "--list", "list.json");
  assert.equal(status, 0, stdout);
  assert.match(stdout, /PASS 1 of 1 scenarios passed in 1 parts at bbbbbbbbbb\n$/u);
  assert.match(calls[0], /^node .*tools\/issues\/integration\.mjs assemble list\.json --local$/u);
  assert.equal(calls[1], `git push --quiet origin ${HEAD}:refs/heads/${branch}`);
  assert.match(calls[2], new RegExp(`^sx-job submit .* --checkout ${HEAD} -- `, "u"));
  assert.equal(calls.at(-1), `git push --quiet origin --delete ${branch}`);

  const partial = smoke.run("--parts", "2", "--list", "list.json");
  assert.equal(partial.status, 1);
  assert.match(partial.calls.at(-1), /^sx-job submit /u, "the job it took still needs the branch");
});

test("a comparison plays each scenario alone on both commits, and its table holds every play or says what lacks", (context) => {
  const ids = ["000000000001", "000000000002", "000000000003"];
  const smoke = beside(context, {}, ids);
  const times = ["bash", "-c", "… PLAYER_SMOKE_ONLY=card PLAYER_SMOKE_TIMES=$(( … )) node …"];
  const count = (failed) => `… card failed ${failed} of 2 plays, each in a fresh browser\n`;
  const error =
    "Error: No card\n    at poll (file:///x/tools/player-smoke/driver.mjs:9:1)\n" +
    "    at async card (file:///x/tools/player-smoke/scenarios/stage.mjs:12:3)";
  smoke.job(ids[0], BASE, times, { stdout: count(0) });
  smoke.job(ids[1], HEAD, times, {
    stdout: count(1),
    stop: { failed: [{ scenario: "card", error }] },
  });
  const asked = ["--times", "2", "--only", "card", "--compare", BASE, HEAD];
  const { status, stdout, calls } = smoke.run(...asked);
  assert.equal(status, 0, stdout);
  for (const [index, commit] of [BASE, HEAD].entries())
    assert.match(
      calls[index],
      new RegExp(
        `--shards 1 .* --checkout ${commit} -- .*PLAYER_SMOKE_ONLY=card PLAYER_SMOKE_TIMES=`,
        "u",
      ),
    );
  assert.deepEqual(stdout.trim().split("\n").slice(1), [
    "| scenario | passed at aaaaaaaaaa | passed at bbbbbbbbbb | what threw |",
    "| --- | --- | --- | --- |",
    "| card | 2 of 2 | 1 of 2 | bbbbbbbbbb, 1×: Error: No card (scenarios/stage.mjs:12) |",
    "player-browser-smoke: COMPARED 2 and 2 plays of 1 scenarios, 1 of which failed in a play",
  ]);

  const cut = smoke.job(ids[2], HEAD, times, {
    stdout: "player-browser-smoke: 3 of 3 plays passed so far, of 8\n",
  });
  const lacking = smoke.run("--compare", "--wait", ids[0], ids[0], ids[2]);
  assert.equal(lacking.status, 1);
  assert.match(lacking.stdout, new RegExp(`ended after 3 of its 8 plays: ${cut}\n`, "u"));
  assert.match(lacking.stdout, /\| card \| 2 of 2 \| 3 of 3 \| {2}\|\n.*INCOMPLETE/u);
});

test("a comparison of a whole part lists each scenario that failed, and says which a play did not reach", (context) => {
  const smoke = beside(context, {}, []);
  const [base, head, broken] = ["000000000001", "000000000002", "000000000003"];
  const part = ["bash", "-c", "… PLAYER_SMOKE_PART=1/2 node …"];
  const record = { all: ["a", "b", "c"], ran: ["a", "c"], failed: [], leftOut: [] };
  smoke.job(base, BASE, part, { record: { ...record, tree: BASE, failed: ["c"] } });
  smoke.job(head, HEAD, part, { record: { ...record, tree: HEAD } });
  const { status, stdout } = smoke.run("--compare", "--wait", base, head);
  assert.equal(status, 0, stdout);
  assert.deepEqual(stdout.trim().split("\n").slice(2), [
    "| c | 0 of 1 | 1 of 1 |  |",
    "player-browser-smoke: COMPARED 1 and 1 plays of 2 scenarios, 1 of which failed in a play",
  ]);

  smoke.job(broken, HEAD, part, { record: { ...record, tree: HEAD, ran: ["a"] } });
  const lacking = smoke.run("--compare", "--wait", base, broken);
  assert.equal(lacking.status, 1);
  assert.match(lacking.stdout, /a job did not play c: .*\n.*\n.*\n\| c \| 0 of 1 \| 0 of 0 \|/u);
});
