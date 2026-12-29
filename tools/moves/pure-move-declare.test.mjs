import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { helper, main, moveOf, split, splitFamily } from "./pure-move-check-fixture.mjs";

const tool = fileURLToPath(new URL("./pure-move-declare.mjs", import.meta.url));

test(
  "each unadmitted line gets its file's reason, and the check then passes; a refusal leaves OUT as it was",
  { timeout: 60_000 },
  () => {
    const move = moveOf(
      { "a.ts": main },
      { ...split, "b.ts": `export ${helper("weighted", " + 1")}\n` },
    );
    try {
      const declare = (...reasons) =>
        spawnSync(process.execPath, [tool, "HEAD~1", "declare.json", ...reasons], {
          cwd: move.root,
          encoding: "utf8",
        });
      const missing = declare("a.ts=the old sum");
      assert.equal(missing.status, 2, missing.stdout);
      assert.match(missing.stderr, /^pure-move-declare: b\.ts: unadmitted lines and no reason$/mu);
      assert.equal(existsSync(join(move.root, "declare.json")), false);
      // (an OUT whose temporary name beside it is too long to create: OUT keeps its bytes)
      const long = `${"o".repeat(230)}.json`;
      writeFileSync(join(move.root, long), "previous\n");
      const failed = spawnSync(
        process.execPath,
        [tool, "HEAD~1", long, "a.ts=the old sum", "b.ts=the sum counts one more"],
        { cwd: move.root, encoding: "utf8" },
      );
      assert.equal(failed.status, 2, failed.stdout);
      assert.match(failed.stderr, /^pure-move-declare: cannot write o+\.json: /mu);
      assert.equal(readFileSync(join(move.root, long), "utf8"), "previous\n");
      const written = declare("a.ts=the old sum", "b.ts=the sum counts one more");
      assert.equal(written.status, 0, written.stderr);
      const entries = JSON.parse(readFileSync(join(move.root, "declare.json"), "utf8"));
      const reasons = { "a.ts": "the old sum", "b.ts": "the sum counts one more" };
      assert.ok(
        entries.every((entry) => entry.reason === reasons[entry.file]),
        written.stdout,
      );
      assert.ok(entries.some((entry) => entry.text === "  return total + values.length + 1;"));
      const checked = move.command(
        "--declare",
        "declare.json",
        "--renames",
        move.renames(splitFamily),
      );
      assert.equal(checked.status, 0, checked.out);
    } finally {
      move.done();
    }
  },
);

test(
  "with --declare KEPT, OUT holds KEPT's entries and the lines still unadmitted, and the check then passes (#5167)",
  { timeout: 60_000 },
  () => {
    const draw = "export interface Draw {\n  next(): number;\n}\n";
    const move = moveOf(
      { "a.ts": `${helper("kept")}\n`, "c.ts": draw },
      { "a.ts": `import type { Draw } from "./c.js";\n${helper("kept", " + 1")}\n`, "c.ts": draw },
    );
    try {
      const binding = {
        side: "added",
        binding: { kind: "import", target: "file:c.ts", name: "Draw", as: "Draw", typeOnly: true },
        reason: "the ruled new type",
      };
      // (the line KEPT declares is not written again)
      const kept = [
        binding,
        {
          file: "a.ts",
          side: "removed",
          text: "  return total + values.length;",
          reason: "the old sum",
        },
      ];
      writeFileSync(join(move.root, "kept.json"), JSON.stringify(kept));
      const declare = (out) =>
        spawnSync(
          process.execPath,
          [tool, "HEAD~1", out, "--declare", "kept.json", "a.ts=the sum counts one more"],
          { cwd: move.root, encoding: "utf8" },
        );
      // (OUT through a link to its folder names KEPT)
      symlinkSync(".", join(move.root, "alias"));
      const same = declare("alias/kept.json");
      assert.equal(same.status, 2, same.stdout);
      assert.match(same.stderr, /^pure-move-declare: alias\/kept\.json: OUT is KEPT/mu);
      const written = declare("declare.json");
      assert.equal(written.status, 0, written.stderr);
      assert.match(
        written.stdout,
        /^a\.ts: 1 lines\n2 kept: kept\.json\n3 declarations: declare\.json$/mu,
      );
      const entries = JSON.parse(readFileSync(join(move.root, "declare.json"), "utf8"));
      assert.deepEqual(entries.slice(0, 2), kept);
      const checked = move.command("--declare", "declare.json");
      assert.equal(checked.status, 0, checked.out);
    } finally {
      move.done();
    }
  },
);
