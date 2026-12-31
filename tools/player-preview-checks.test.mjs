import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("a run goes on after a group that fails, names every failed group last, also where the browser does not close, and exits with an error (#9582)", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "preview-checks-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (stands for the browser: it fails the groups whose source it is given under these names)
  const cli = join(folder, "playwright-cli");
  writeFileSync(
    cli,
    `#!${process.execPath}\n` +
      "if (process.argv[3] === 'close') process.exit(Number(process.env.CLOSE));\n" +
      "const code = process.argv[4] ?? '';\n" +
      "const fails = /async function (?:toolsMenuChecks|sidebarShortcutChecks)\\(/u.test(code);\n" +
      "console.log(fails ? '### Error\\nplanted' : '### Result\\n\"PASS it\"');\n",
  );
  chmodSync(cli, 0o755);
  const checkout = realpathSync(join(import.meta.dirname, ".."));
  const server = createServer((_request, response) =>
    response.setHeader("content-type", "text/plain").end(checkout),
  ).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  for (const CLOSE of ["0", "1"]) {
    const run = spawn(
      process.execPath,
      [
        join(import.meta.dirname, "player-preview-checks.mjs"),
        `http://127.0.0.1:${server.address().port}/player/`,
      ],
      { env: { ...process.env, PATH: `${folder}:${process.env.PATH}`, SX_OUT: folder, CLOSE } },
    );
    let out = "";
    for (const stream of [run.stdout, run.stderr]) stream.on("data", (chunk) => (out += chunk));
    const [status] = await once(run, "close");
    assert.equal(status, 1, out);
    assert.equal(out.match(/: PASS it$/gmu).length, 9);
    assert.match(out, /: failed groups: toolsMenuChecks, sidebarShortcutChecks\n$/u);
  }
});
