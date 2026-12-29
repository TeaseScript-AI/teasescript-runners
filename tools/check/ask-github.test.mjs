import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";

import { staysHere, verdictOf } from "./ask-github.mjs";
import { failureOf, filesCounted, suiteOf, testCounts } from "./github-job.mjs";

const REQUEST = { base: "b", head: "h", branch: "integration/o2-1", pull: "1" };

/** The verdict, the log and the request where a driver answers `talk(socket)`. */
async function asked(talk, bounds = {}) {
  let request = "";
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (data) => {
      request = String(data);
      talk(socket);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const log = [];
  const verdict = await verdictOf(REQUEST, {
    port: server.address().port,
    print: (line) => log.push(line),
    answerMs: 2000,
    silenceMs: 2000,
    limitMs: 5000,
    ...bounds,
  });
  await new Promise((resolve) => server.close(resolve));
  return { verdict, log, request };
}

const lines = (...messages) => messages.map((message) => `${JSON.stringify(message)}\n`).join("");

test("the driver's verdict is taken as it is, its lines and logs printed, however they arrive", async () => {
  const text = lines({ say: "asked" }, {}, { log: "✖ a test\n  its place" }, { failed: "ran: x" });
  const { verdict, log, request } = await asked((socket) => {
    // (cut inside a character)
    const bytes = Buffer.from(text);
    const at = bytes.indexOf("✖") + 1;
    socket.write(bytes.subarray(0, at));
    setTimeout(() => socket.write(bytes.subarray(at)), 50);
  });
  assert.deepEqual(verdict, { failed: "ran: x" });
  assert.match(log[0], /^\d\d:\d\d:\d\dZ asked$/u);
  assert.deepEqual(log.slice(1), ["✖ a test\n  its place"]);
  assert.deepEqual(JSON.parse(request), REQUEST);
  const passed = await asked((socket) => socket.end(lines({ passed: "all of it" })));
  assert.deepEqual(passed.verdict, { passed: "all of it" });
});

test("anything but a verdict leaves the run to our own runners, with the reason", async () => {
  const beat = (socket) => {
    const timer = setInterval(() => socket.write(lines({})), 20);
    socket.on("close", () => clearInterval(timer));
  };
  for (const [talk, bounds, reason] of [
    [() => {}, { answerMs: 50 }, /said nothing for 0\.05 s/u],
    [(socket) => socket.write(lines({ say: "x" })), { silenceMs: 50 }, /said nothing for 0\.05 s/u],
    [beat, { limitMs: 200, silenceMs: 150 }, /no verdict after/u],
    [(socket) => socket.end(lines({ say: "x" })), {}, /ended without a verdict/u],
    [(socket) => socket.end('{"passed": "cut o'), {}, /ended without a verdict/u],
    [(socket) => socket.write("passed\n"), {}, /no message/u],
    [(socket) => socket.write(lines({ here: "the switch" })), {}, /^the switch$/u],
  ]) {
    const { verdict } = await asked(talk, bounds);
    assert.deepEqual(Object.keys(verdict), ["here"]);
    assert.match(verdict.here, reason);
  }
  const gone = await verdictOf(REQUEST, { port: 1, print: () => {} });
  assert.match(gone.here, /^no driver: /u);
});

test("only a pull request's full run may go, and none whose regression cases need the real history", () => {
  const change = { ...REQUEST, path: "full", event: "pull_request", branch: "fix/x" };
  const git = (source) => (command) =>
    ({ diff: "tests/a.test.ts\0src/regression.ts\0", show: source })[command] ?? "";
  assert.equal(staysHere(change, git("test()")), undefined);
  assert.match(staysHere(change, git("regressionCase()")), /regression cases/u);
  assert.equal(
    staysHere({ ...change, branch: REQUEST.branch }, git("regressionCase()")),
    undefined,
  );
  assert.match(staysHere({ ...change, path: "short" }, git("")), /short path/u);
  assert.match(staysHere({ ...change, event: "workflow_dispatch" }, git("")), /workflow_dispatch/u);
  const broken = () => {
    throw new Error("no such commit\nmore");
  };
  assert.equal(staysHere(change, broken), "the change cannot be read: no such commit");
});

test("a failed part's failure is its failing tests, or its whole output without any", () => {
  const failing = "✖ failing tests:\n\ntest at dist/tests/a.test.js:1:1\n✖ a (2ms)\n";
  assert.equal(failureOf(`✖ a (2ms)\nℹ fail 1\n\n${failing}`), failing);
  assert.equal(failureOf("src/a.ts(1,1): error TS1\n"), "src/a.ts(1,1): error TS1\n");
});

test("a shard's counts are its last summary's, and the suite's names are those of the compiled files", () => {
  // (`printf 'a/b.test.js\nc.test.js' | sha256sum`, as the driver hashes the files that ran)
  assert.deepEqual(suiteOf(["c.test.ts", "a/b.test.ts"]), {
    suite: 2,
    names: "b686984b41bd4e4bd204e830ff9d3e6318eff343c849a7fad97d56789be56843",
  });
  assert.deepEqual(
    testCounts("ℹ tests 1\nℹ fail 1\nx ℹ tests 9\nℹ tests 30\nℹ pass 30\nℹ fail 0\n"),
    { tests: 30, pass: 30, fail: 0 },
  );
});

test("a survey's files are those the filter counts, and one fails by a failed or cancelled test, outside its tests or without any", () => {
  const line = (name, counts) => `ℹ dist/tests/type-core/${name}.test.js: ${counts}\n`;
  assert.deepEqual(
    filesCounted(
      line("work/f", "8 passed, 1 skipped, 1 todo") +
        line("e", "2 passed, 1 failed") +
        line("d", "0 passed, 1 cancelled") +
        line("c", "0 passed; the file failed outside any test") +
        line("b", "0 passed; it ran no test, which fails the run") +
        "ℹ tests 14\n",
    ),
    {
      files: ["b", "c", "d", "e", "work/f"].map((name) => `type-core/${name}.test.js`),
      failed: ["b", "c", "d", "e"].map((name) => `type-core/${name}.test.js`),
    },
  );
});
