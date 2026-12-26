import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { faultOf, FORMS } from "./forms.mjs";
import { tool } from "./test-fixtures.mjs";

const MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];

/** A stand-in compiler: change `n` warns at each `<n>:<words>` of a source, and `dies` ends the process on it. */
const compiler = (
  n,
) => `export function compileProjectWithBackend([{ source }], { globals }, backend) {
  if (globals.join() !== "hostValue,hostOther,hostInit" || backend !== "core") throw new Error("another compile");
  if (${n} === 2 && source.includes("dies")) process.exit(3);
  if (source.includes("grows")) for (const held = []; ; ) held.push(new Array(1e5).fill(held.length));
  if (source.includes("hangs")) for (;;);
  if (${n} === 2 && source.includes("refused")) throw Object.assign(new Error("no"), { name: "CandidateOutsideSlice" });
  const diagnostics = [...source.matchAll(/(\\d):(\\w+)/g)].filter(([, k]) => k <= ${n}).map(([, , message], line) =>
    ({ severity: "warning", code: "TSV078", path: "main.tease", span: { start: { line, column: 0 } }, message: message + (globalThis.reversed && source.includes("twoways") ? "R" : "") }));
  return { plan: {}, diagnostics };
}
`;

test("a packages shard's last step compiles each package whose diagnostics' hashes differ once for its modes alike, on every tree, and tells what is new, gone and reworded between base and head and at each change; it says what it cannot make or makes otherwise (Q-833)", () => {
  const home = mkdtempSync(join(tmpdir(), "package-messages-"));
  const write = (file, text) => {
    mkdirSync(dirname(join(home, file)), { recursive: true });
    writeFileSync(join(home, file), text);
  };
  try {
    for (const n of [0, 1, 2]) {
      write(`t${n}/package.json`, '{"type":"module"}\n');
      write(`t${n}/dist/src/compiler.js`, compiler(n));
      write(
        `t${n}/dist/src/type-inference/core/backend.js`,
        'export const CORE_BACKEND = "core";\n',
      );
      write(
        `t${n}/dist/tests/helpers/type-core-held-host.js`,
        `export const HELD_MODES = ${JSON.stringify(MODES)}.map((name) => ({ name, run: (f) => {
  globalThis.reversed = name.startsWith("reversed"); try { return f(); } finally { globalThis.reversed = false; } } }));\n`,
      );
    }
    const told = (message, line) => ({
      severity: "warning",
      code: "TSV078",
      path: "main.tease",
      span: { start: { line, column: 0 } },
      message,
    });
    const hash = (...words) =>
      createHash("sha256")
        .update(JSON.stringify(words.map(told)))
        .digest("hex")
        .slice(0, 16);
    const record = (name, source, hashes) => {
      write(`k/${name}/main.tease`, source);
      const modes = MODES.map((mode) => {
        const [base, head] = hashes(mode);
        return {
          mode,
          base: { compile: { diagnostics: base } },
          head: { compile: { diagnostics: head } },
        };
      });
      return { name, root: 0, modes };
    };
    const rows = [
      record("alike", "0:a", () => [hash("a"), hash("a")]),
      record("moves twice", "0:a 1:b 2:c", () => [hash("a"), hash("a", "b", "c")]),
      record("by mode", "0:a 2:twoways", (mode) =>
        mode.startsWith("reversed")
          ? [hash("aR"), hash("aR", "twowaysR")]
          : [hash("a"), hash("a", "twoways")],
      ),
      record("refused", "0:refused", () => [hash("refused"), null]),
      record("otherwise", "0:a", () => [hash("a"), hash("b")]),
      record("dies", "0:dies", () => [hash("dies"), hash("x")]),
      // (a package whose process ended has no modes)
      { name: "incomplete", root: 0, incomplete: "exit 1" },
    ];
    write("packages.jsonl", rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
    const step = (...trees) => stepWith([], {}, ...trees);
    const stepWith = (more, env, ...trees) =>
      spawnSync(
        process.execPath,
        [
          tool,
          "package-messages",
          join(home, "packages.jsonl"),
          "--root",
          join(home, "k"),
          ...trees.flatMap((tree) => ["--tree", tree]),
          ...more,
        ],
        { encoding: "utf8", env: { ...process.env, ...env } },
      );
    const ran = step(`base=${home}/t0`, `#1=${home}/t1`, `#2=${home}/t2`);
    assert.equal(ran.status, 0, ran.stderr);
    const made = ran.stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    for (const row of made) assert.equal(faultOf(FORMS["package messages"], row).fault, null);
    const text = (message, line) => `warning TSV078 main.tease:${line}:1 ${message}`;
    const entry = (change, fields = {}) => ({
      change,
      new: [],
      gone: [],
      reworded: [],
      ended: null,
      other: false,
      ...fields,
    });
    const twoWays = (modes, end) => {
      const added = { new: [text(`twoways${end}`, 2)] };
      return { modes, unlike: [], at: [entry(null, added), entry("#2", added)] };
    };
    // (a compile that gives no messages has not lost those of the base)
    const refused = { ended: ["plan", "declined"] };
    assert.deepEqual(made, [
      {
        name: "moves twice",
        root: 0,
        runs: [
          {
            modes: MODES,
            unlike: [],
            at: [
              entry(null, { new: [text("b", 2), text("c", 3)] }),
              entry("#1", { new: [text("b", 2)] }),
              entry("#2", { new: [text("c", 3)] }),
            ],
          },
        ],
      },
      {
        name: "by mode",
        root: 0,
        runs: [twoWays([MODES[0], MODES[2]], ""), twoWays([MODES[1], MODES[3]], "R")],
      },
      {
        name: "refused",
        root: 0,
        runs: [{ modes: MODES, unlike: [], at: [entry(null, refused), entry("#2", refused)] }],
      },
      { name: "otherwise", root: 0, runs: [{ modes: MODES, unlike: ["head"], at: [entry(null)] }] },
      { name: "dies", root: 0, failed: "its process ended with 3" },
    ]);
    // (a shard's own step: the base against the head alone)
    const [two] = step(`base=${home}/t0`, `head=${home}/t2`).stdout.split("\n", 1);
    assert.deepEqual(
      JSON.parse(two).runs[0].at.map(({ change }) => change),
      [null],
    );
    assert.equal(step(`base=${home}/t0`).status, 2);
    // (a package the job has no time or no memory left for is told as that, and the step ends as well as ever)
    const late = "its job had no time left for it";
    const kept = (more, env, ...own) => {
      write("packages.jsonl", own.map((row) => `${JSON.stringify(row)}\n`).join(""));
      const { status, stdout } = stepWith(more, env, `base=${home}/t0`, `head=${home}/t2`);
      return [
        status,
        ...stdout
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line).failed),
      ];
    };
    const [hangs, grows] = ["hangs", "grows"].map((name) => record(name, name, () => ["a", "b"]));
    assert.deepEqual(kept(["--within", "1"], {}, hangs, rows[1]), [0, late, late]);
    assert.deepEqual(kept(["--within", "-5"], {}, rows[1]), [0, late]);
    assert.deepEqual(kept([], { SX_MEM_MIB: "160" }, grows, rows[1]), [
      0,
      "it needs a heap over 120 MB",
      undefined,
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
