import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";

const BATTERY =
  "AC powered: true\nUSB powered: false\nWireless powered: false\nstatus: 5\nlevel: 100\ntemperature: 236\n";
const portOf = (url) => `tcp:${new URL(url).port}`;

/**
 * A stand-in for the phone, its Chrome and the host's adb server, one state behind one HTTP server: `/json/*` is
 * DevTools, `/adb` an adb command. As the real adb server does, it ends (`serverEnded`) when a reverse is removed that an
 * open tab still uses. A closed tab is still listed once. `tabs` are open beside the earlier one, and `late` opens at the
 * first close. `unlisted`: the first `adb reverse --list` fails.
 */
async function standInPhone({
  devtools = true,
  stoppable = true,
  tabs = [],
  late = [],
  unlisted = false,
} = {}) {
  const phone = {
    tabs: [{ id: "earlier", type: "page", url: "http://localhost:1111/" }, ...tabs],
    reverses: ["tcp:1111"],
    serverEnded: false,
  };
  const adb = (args) => {
    const line = args.slice(2).join(" ");
    if (phone.serverEnded) return { status: 1, stdout: "" };
    if (line === "shell dumpsys battery") return { status: 0, stdout: BATTERY };
    if (line === "shell am force-stop com.android.chrome") {
      if (!stoppable) return { status: 1, stdout: "" };
      phone.tabs = [];
    }
    if (line === "reverse --list" && unlisted) {
      unlisted = false;
      return { status: 1, stdout: "" };
    }
    if (line === "reverse --list")
      return {
        status: 0,
        stdout: phone.reverses.map((port) => `host-1 ${port} ${port}\n`).join(""),
      };
    if (args[2] === "reverse" && args[3] === "--remove") {
      phone.serverEnded = phone.tabs.some(({ url }) => portOf(url) === args[4]);
      phone.reverses = phone.reverses.filter((port) => port !== args[4]);
    } else if (args[2] === "reverse") phone.reverses.push(args[3]);
    return { status: 0, stdout: "" };
  };
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    const [, area, action, id] = pathname.split("/");
    if (area === "adb") return response.end(JSON.stringify(adb(searchParams.getAll("arg"))));
    // What COMMAND does to Chrome, by an intent or its own connection.
    if (area === "open") {
      phone.tabs = phone.tabs.filter((tab) => tab.id !== searchParams.get("id"));
      phone.tabs.push({ id: searchParams.get("id"), type: "page", url: searchParams.get("url") });
      return response.end();
    }
    if (!devtools) return request.socket.destroy();
    if (action === "list") {
      response.end(JSON.stringify(phone.tabs));
      phone.tabs = phone.tabs.filter((tab) => !tab.closing);
      return;
    }
    phone.tabs = phone.tabs.map((tab) => (tab.id === id ? { ...tab, closing: true } : tab));
    phone.tabs.push(...late.splice(0));
    response.end("Target is closing");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { phone, server, address: `http://127.0.0.1:${server.address().port}` };
}

/** `phone-run.mjs` with `script` as COMMAND against the stand-in: its exit status, `probe.log` and the state it left. */
async function run(t, script, options) {
  const { phone, server, address } = await standInPhone(options);
  const home = mkdtempSync(join(tmpdir(), "phone-run-"));
  t.after(() => {
    server.close();
    rmSync(home, { recursive: true });
  });
  const bench = join(home, "opt", "phone-bench");
  mkdirSync(bench, { recursive: true });
  const executable = { mode: 0o755 };
  writeFileSync(join(bench, "connect.sh"), "#!/bin/sh\necho stand-in\n", executable);
  writeFileSync(
    join(home, "adb"),
    `#!${process.execPath}
const query = process.argv.slice(2).map((each) => "arg=" + encodeURIComponent(each)).join("&");
fetch("${address}/adb?" + query).then((reply) => reply.json()).then(({ status, stdout }) => {
  process.stdout.write(stdout);
  process.exitCode = status;
});
`,
    executable,
  );
  // DevTools' fixed address, which a phone on this machine may hold, sent to the stand-in.
  const redirect = `const real = fetch; globalThis.fetch = (url, init) => real(url.replace("http://127.0.0.1:9222", "${address}"), init);`;
  const command = `const { execFileSync } = await import("node:child_process");
const adb = (...args) => execFileSync("adb", ["-s", process.env.PIXEL_SERIAL, ...args]);
const open = (id, url) => fetch("${address}/open?id=" + id + "&url=" + encodeURIComponent(url));
${script}`;
  const child = spawn(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(redirect)}`,
      join(import.meta.dirname, "phone-run.mjs"),
      join(home, "out"),
      "--",
      process.execPath,
      "--input-type=module",
      "-e",
      command,
    ],
    {
      stdio: "ignore",
      env: { ...process.env, HOME: home, PATH: `${home}${delimiter}${process.env.PATH}` },
    },
  );
  const status = await new Promise((done) => child.once("exit", done));
  return { ...phone, status, log: readFileSync(join(home, "out", "probe.log"), "utf8") };
}

const FAILS_HALF_WAY = `adb("reverse", "tcp:2222", "tcp:2222");
await open("own", "http://localhost:2222/player/");
throw new Error("half-way");`;

describe("what a failed COMMAND leaves on the phone", { concurrency: true }, () => {
  test("its tabs are closed before its reverse is removed, and what was there before it stays", async (t) => {
    const left = await run(t, FAILS_HALF_WAY);
    assert.equal(left.status, 1);
    assert.equal(left.serverEnded, false);
    assert.deepEqual(
      left.tabs.map(({ id }) => id),
      ["earlier"],
    );
    assert.deepEqual(left.reverses, ["tcp:1111"]);
    assert.match(
      left.log,
      /probe exit 1\nleft by COMMAND: tab http:\/\/localhost:2222\/player\/, closed\nleft by COMMAND: adb reverse tcp:2222, removed\n$/u,
    );
  });

  test("every other tab on its port is closed too: one it sent there, one that stood there before it, one that opens during the cleaning", async (t) => {
    const onItsPort = (id) => ({ id, type: "page", url: "http://localhost:2222/" });
    const left = await run(t, FAILS_HALF_WAY.replace('"own"', '"earlier"'), {
      tabs: [onItsPort("before")],
      late: [onItsPort("late")],
    });
    assert.equal(left.serverEnded, false);
    assert.deepEqual(left.tabs, []);
    assert.deepEqual(left.reverses, ["tcp:1111"]);
  });

  test("without a list of the reverses before it, its own tab is closed and every reverse and earlier tab stays", async (t) => {
    const left = await run(t, FAILS_HALF_WAY, { unlisted: true });
    assert.deepEqual(
      left.tabs.map(({ id }) => id),
      ["earlier"],
    );
    assert.deepEqual(left.reverses, ["tcp:1111", "tcp:2222"]);
  });

  test("Chrome is stopped first where DevTools does not answer", async (t) => {
    const left = await run(t, FAILS_HALF_WAY, { devtools: false });
    assert.equal(left.serverEnded, false);
    assert.deepEqual(left.reverses, ["tcp:1111"]);
    assert.match(left.log, /COMMAND's tabs not closed \(.+\): Chrome stopped\n/u);
  });

  test("a reverse stays, and is named, where Chrome cannot be stopped either", async (t) => {
    const left = await run(t, FAILS_HALF_WAY, { devtools: false, stoppable: false });
    assert.equal(left.serverEnded, false);
    assert.deepEqual(left.reverses, ["tcp:1111", "tcp:2222"]);
    assert.match(
      left.log,
      /Chrome not stopped\nleft by COMMAND: adb reverse tcp:2222, not removed\n$/u,
    );
  });
});
