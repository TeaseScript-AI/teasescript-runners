import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { commandStart, minutesLeft, releaseAfterCheck } from "./turn.mjs";

test("a command starts when its session's leader started, read from /proc past a name with spaces and parentheses, and has the rest of its 55 minutes left (#6932)", () => {
  // (pid 7, in process group 6 of the session that 5 leads, started 1234 clock ticks after the boot)
  const ticks = Number(spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout);
  const proc = {
    "/proc/7/stat": "7 (node (a) b) S 6 6 5 0 -1 0 0 0 0 0 1 1 0 0 20 0 1 0 9999 0 0",
    "/proc/6/stat": "6 (bash) S 5 6 5 0 -1 0 0 0 0 0 1 1 0 0 20 0 1 0 5678 0 0",
    "/proc/5/stat": "5 (bash) S 1 5 5 0 -1 0 0 0 0 0 1 1 0 0 20 0 1 0 1234 0 0",
    "/proc/stat": "cpu  1 2 3\nbtime 1700000000\nprocesses 9\n",
  };
  const read = (path) => {
    if (!(path in proc)) throw new Error(`no ${path}`);
    return proc[path];
  };
  const start = commandStart(7, read);
  assert.equal(start, (1_700_000_000 + 1234 / ticks) * 1000);
  assert.equal(minutesLeft(start, start + 10 * 60_000), 45);
  // (a leader that has ended: no start, for the caller to count from its own)
  delete proc["/proc/5/stat"];
  assert.equal(commandStart(7, read), undefined);
});

test("a wait's turn is released by turn.sh's own answer, also where the caller's next command in the line holds it again by then (#7677)", () => {
  const folder = mkdtempSync(join(tmpdir(), "turn-"));
  try {
    const turn = join(folder, "turn.sh");
    // (each reading shows the name's next command as the holder)
    writeFileSync(
      turn,
      '#!/bin/sh\n[ "$1" != release ] || exit "$RELEASED"\necho "holder=O2#9 main=m written=1 by=O2#9"\n',
    );
    chmodSync(turn, 0o755);
    const release = (RELEASED) =>
      releaseAfterCheck(
        { ...process.env, FORGEJO_TURN: turn, RELEASED },
        "O2#9",
        { status: 0, why: "exited 0" },
        { write: () => {} },
      );
    // (released, and no longer the name's)
    assert.deepEqual(["0", "3"].map(release), [0, 0]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
