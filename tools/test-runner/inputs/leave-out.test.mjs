import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { carried } from "./record.mjs";

const filter = join(import.meta.dirname, "..", "..", "test-output-filter.mjs");
const SUITE = {
  "reads.test.js": 'readFileSync("data/a.txt");',
  "other.test.js": 'readFileSync("data/b.txt");',
  "third.test.js": 'readFileSync("data/c.txt");',
  "fails.test.js": 'throw new Error("wanted");',
  // (a program other than Node: it has no record)
  "program.test.js": 'spawnSync("/bin/cat", ["data/a.txt"]);',
};

test(
  "a shard leaves out its own test files that an earlier run passed with the same inputs, where it is asked to",
  { skip: process.platform !== "linux" },
  (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "leave-out-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    // (the modes of a checkout on GitHub's machines)
    const umask = process.umask(0o022);
    t.after(() => process.umask(umask));
    chmodSync(cwd, 0o755);
    const write = (name, text) => {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), text);
    };
    write("package.json", '{"type":"module"}');
    for (const name of ["a", "b", "c"]) write(`data/${name}.txt`, "1");
    for (const [name, code] of Object.entries(SUITE))
      write(
        `dist/tests/${name}`,
        `import { test } from "node:test"; import { readFileSync } from "node:fs"; import { spawnSync } from "node:child_process";\ntest("ran ${name}", () => { ${code} });\n`,
      );
    // (here on the LXC too, where a shard would go through focused-run: as inside one focused-run started)
    // (and with Node options as long as `pnpm run` sets, which Node's runner puts before a test file's name)
    const environment = {
      ...process.env,
      FOCUSED_RUN_INSIDE: "1",
      NODE_OPTIONS: `--import=data:text/javascript,/*${"x".repeat(9000)}*/`,
    };
    delete environment.NODE_TEST_CONTEXT;
    /** One shard: the files it ran, those it left out, and its record with what it left out taken along. */
    const shard = (which, earlier, more = {}) => {
      const [seconds, fits, inputs] = ["seconds", "fits", "inputs"].map((name) =>
        join(cwd, `${name}.json`),
      );
      for (const file of [seconds, fits, inputs]) rmSync(file, { force: true });
      if (earlier !== undefined) write("earlier.json", JSON.stringify({ run: 7, ...earlier }));
      const result = spawnSync(process.execPath, [filter, `--shard=${which}`], {
        cwd,
        encoding: "utf8",
        input: "",
        env: {
          ...environment,
          TEST_FILE_SECONDS: seconds,
          TEST_INPUTS: inputs,
          ...(earlier === undefined
            ? {}
            : { TEST_RECORD: join(cwd, "earlier.json"), TEST_FITS: fits }),
          ...more,
        },
      });
      assert.ok(existsSync(seconds), result.stderr);
      const read = (file) => JSON.parse(readFileSync(file, "utf8"));
      const left = existsSync(fits) ? read(fits).left : [];
      const own = read(inputs);
      return {
        ran: Object.keys(read(seconds).seconds).sort(),
        left,
        record: earlier === undefined ? own : carried(own, earlier, left),
        output: result.stdout + result.stderr,
      };
    };
    const all = Object.keys(SUITE).sort();
    const first = shard("1/1");
    assert.deepEqual(first.ran, all);
    assert.deepEqual(
      Object.keys(first.record.tests).sort(),
      ["other.test.js", "reads.test.js", "third.test.js"],
      `why each other file has no record: ${JSON.stringify(first.record.unclear)}\n${first.output}`,
    );

    assert.deepEqual(shard("1/1", first.record).ran, all, "not asked to leave any out");
    const asked = { TEST_LEAVE_OUT: "1" };
    write("data/a.txt", "2");
    const halves = ["1/2", "2/2"].map((which) => shard(which, first.record, asked));
    assert.deepEqual(halves.flatMap(({ ran }) => ran).sort(), [
      "fails.test.js",
      "program.test.js",
      "reads.test.js",
    ]);
    assert.deepEqual(halves.flatMap(({ left }) => left).sort(), ["other.test.js", "third.test.js"]);
    assert.match(halves[0].output, /by the record of run 7; left out: \d of this shard's \d/u);

    // (the next run judges by what this one passed and what it took along, and by nothing older)
    const next = shard("1/1", shard("1/1", first.record, asked).record, asked);
    assert.deepEqual(next.ran, ["fails.test.js", "program.test.js"]);
    write("data/a.txt", "1");
    write("data/b.txt", "2");
    assert.deepEqual(shard("1/1", next.record, asked).left, ["third.test.js"]);

    assert.deepEqual(shard("1/1", { tests: {} }, asked).ran, all, "a record that is none");
    const other = { ...asked, SOMETHING: "else" };
    assert.match(
      shard("1/1", first.record, other).output,
      /left out: 0 of this shard's 5; none can fit, as this differs for all: job environment \(/u,
    );

    // (a record of GitHub's jobs on a machine of ours: another environment and other modes, but the same tree)
    const ours = { ...other, TEST_RECORD_THERE: "1" };
    chmodSync(join(cwd, "data/c.txt"), 0o444);
    assert.deepEqual(shard("1/1", next.record, asked).left, [], "elsewhere a mode counts");
    assert.deepEqual(shard("1/1", next.record, ours).left, ["third.test.js"]);
    chmodSync(join(cwd, "data/c.txt"), 0o755);
    assert.deepEqual(shard("1/1", next.record, ours).left, [], "whether it is a program counts");
    chmodSync(join(cwd, "data/c.txt"), 0o644);
    write("package.json", '{"type":"module","private":true}');
    assert.match(
      shard("1/1", next.record, ours).output,
      /left out: 0 of this shard's 5; none can fit, as this differs for all: job install \(/u,
    );
  },
);

test("what is taken along of an earlier record names the same inputs, but none in another state", () => {
  const earlier = {
    states: [["at x", "1"], ["at y", "1"], ["at z", "1"]], // prettier-ignore
    tests: { a: [[0, 1]], b: [[1, 2]], c: [0] },
  };
  const own = { states: [["at z", "2"], ["at x", "1"]], tests: { d: [[0, 1]] }, unclear: {} }; // prettier-ignore
  assert.deepEqual(carried(own, earlier, ["a", "b"]), {
    states: [["at z", "2"], ["at x", "1"], ["at y", "1"]], // prettier-ignore
    tests: { d: [[0, 1]], a: [[1, 2]] },
    unclear: {},
  });
});
