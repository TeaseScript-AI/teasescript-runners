import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { isolateGit } from "../fixture-git.mjs";
import { MESSAGE } from "./em-dashes.mjs";

isolateGit();

const tool = fileURLToPath(new URL("./em-dashes.mjs", import.meta.url));

test("each line of a listed text file that holds an em dash is refused with the owner's message", () => {
  const folder = mkdtempSync(join(tmpdir(), "em-dashes-"));
  const outside = mkdtempSync(join(tmpdir(), "em-dashes-outside-"));
  const run = (cwd) => spawnSync(process.execPath, [tool], { cwd, encoding: "utf8" });
  try {
    execFileSync("git", ["init", "-q"], { cwd: folder });
    mkdirSync(join(folder, "docs"));
    writeFileSync(join(folder, "docs/notes.md"), "One.\nTwo \u2014 three.\r\nFour\u2014five.\n");
    // (the escape a test writes passes)
    writeFileSync(join(folder, "data.mjs"), 'export const dash = "\\u2014";\n');
    // (a binary file: a NUL byte before the dash's bytes)
    writeFileSync(join(folder, "image.bin"), Buffer.from([0, 0xe2, 0x80, 0x94]));
    execFileSync("git", ["add", "."], { cwd: folder });
    // (a file Git does not list: an ignored one)
    writeFileSync(join(folder, ".gitignore"), "draft.md\n");
    writeFileSync(join(folder, "draft.md"), "\u2014\n");

    const refused = run(folder);
    assert.deepEqual(
      [refused.status, refused.stdout],
      [1, `docs/notes.md:2: ${MESSAGE}\ndocs/notes.md:3: ${MESSAGE}\n`],
    );

    writeFileSync(join(folder, "docs/notes.md"), "One.\nTwo (three).\n");
    const clean = run(folder);
    assert.deepEqual([clean.status, clean.stdout], [0, ""]);
    assert.equal(run(outside).status, 2);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
