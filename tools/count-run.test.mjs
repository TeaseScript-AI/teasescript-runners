import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  keptEntry,
  keptKey,
  keptReport,
  manifestDiffers,
  packagesDigest,
} from "./count-run-kept.mjs";
import { merge, reportOf } from "./count-run.mjs";

/** A stand-in tool whose `compare` prints every row of both sides' folders, sorted, after its arguments. */
const COMPARE = `import { readdirSync, readFileSync } from "node:fs";
const [, , , ...args] = process.argv;
const [base, head] = args.slice(-2);
const rows = (folder) => readdirSync(folder).sort().flatMap((file) =>
  readFileSync(folder + "/" + file, "utf8").split("\\n").filter(Boolean));
console.log(JSON.stringify({ args: args.slice(0, -2), base: rows(base).sort(), head: rows(head).sort() }));
`;

test("count-run: the merge compares every shard's rows, and refuses a shard that failed, was cut short or is another run's", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "count-run-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tool = path.join(root, "tool.mjs");
  writeFileSync(tool, COMPARE);
  const rows = (shard, side = "base") => [
    `{"name":"p${shard}a","side":"${side}"}`,
    `{"name":"p${shard}b","side":"${side}"}`,
  ];
  /**
   * A merge job's inputs: per shard, its result as a shard job writes it, changed by `change`; `kept` the kept base's
   * rows, where given.
   */
  const merged = (name, change = () => {}, kept = undefined) => {
    const inputs = path.join(root, name, "in");
    const out = path.join(root, name, "out");
    mkdirSync(out, { recursive: true });
    for (const shard of [0, 1]) {
      const folder = path.join(inputs, `s${shard}`, "out");
      mkdirSync(folder, { recursive: true });
      const record = {
        run: "token",
        shard,
        shards: 2,
        rows: { base: 2, head: 2 },
        base: "counted",
      };
      for (const side of ["base", "head"])
        writeFileSync(path.join(folder, `${side}.jsonl`), `${rows(shard, side).join("\n")}\n`);
      writeFileSync(path.join(folder, "shard.json"), JSON.stringify(record));
      change(shard, folder, record);
    }
    const keptRows = kept === undefined ? undefined : path.join(root, name, "kept.jsonl");
    if (kept !== undefined) writeFileSync(keptRows, kept.map((row) => `${row}\n`).join(""));
    const status = merge({
      tool,
      token: "token",
      shards: 2,
      packages: "/packages",
      keptRows,
      compared: ["--modes", "--packages", "{packages}"],
      inputs,
      scratch: path.join(root, name, "scratch"),
      out,
    });
    const compared = path.join(out, "compare.txt");
    return { status, compared: existsSync(compared) ? readFileSync(compared, "utf8") : null };
  };
  const whole = (side) => [...rows(0, side), ...rows(1, side)].sort();
  assert.deepEqual(merged("whole"), {
    status: 0,
    compared: `${JSON.stringify({ args: ["--modes", "--packages", "/packages"], base: whole("base"), head: whole("head") })}\n`,
  });
  // (shard 1 reuses the kept base: its base rows are the kept rows of its head rows' names)
  const reuses = (shard, folder, record) => {
    if (shard !== 1) return;
    rmSync(path.join(folder, "base.jsonl"));
    writeFileSync(
      path.join(folder, "shard.json"),
      JSON.stringify({ ...record, base: "kept", rows: { head: 2 } }),
    );
  };
  assert.deepEqual(merged("kept", reuses, [...rows(1), '{"name":"p9"}', rows(0, "kept")[0]]), {
    status: 0,
    compared: `${JSON.stringify({ args: ["--modes", "--packages", "/packages"], base: whole("base"), head: whole("head") })}\n`,
  });
  // (a shard without a package: no empty file, which the compare would say is cut short)
  const empty = (shard, folder, record) => {
    if (shard !== 1) return;
    for (const side of ["base", "head"]) writeFileSync(path.join(folder, `${side}.jsonl`), "");
    const none = { ...record, rows: { base: 0, head: 0 } };
    writeFileSync(path.join(folder, "shard.json"), JSON.stringify(none));
  };
  assert.equal(merged("empty", empty).status, 0);
  for (const side of ["base", "head"])
    assert.deepEqual(readdirSync(path.join(root, "empty", "scratch", side)), ["s0.jsonl"]);
  const cases = {
    // (a shard job that failed or was cut short at its timeout fails the merge job unrun; one whose result is there
    // without both counts ended, or with fewer rows than it counted, is refused here)
    "a shard without its record": (shard, folder) =>
      shard === 1 && rmSync(path.join(folder, "shard.json")),
    "a shard cut short": (shard, folder) =>
      shard === 1 && writeFileSync(path.join(folder, "head.jsonl"), `${rows(1)[0]}\n`),
    "a shard cut within its last row": (shard, folder) =>
      shard === 1 &&
      writeFileSync(path.join(folder, "head.jsonl"), `${rows(1)[0]}\n${rows(1)[1].slice(0, 5)}`),
    "a shard of another run": (shard, folder, record) =>
      shard === 1 &&
      writeFileSync(path.join(folder, "shard.json"), JSON.stringify({ ...record, run: "other" })),
    "a shard missing": (shard, folder) =>
      shard === 1 && rmSync(path.dirname(folder), { recursive: true }),
    // (every shard there, and one of them again)
    "a shard twice": (shard, folder) =>
      shard === 1 &&
      cpSync(path.dirname(folder), path.join(path.dirname(folder), "..", "s2"), {
        recursive: true,
      }),
    "a shard outside the run's": (shard, folder, record) =>
      shard === 1 &&
      writeFileSync(path.join(folder, "shard.json"), JSON.stringify({ ...record, shard: 2 })),
    "a shard that reuses a kept base the merge was not given": reuses,
  };
  for (const [name, change] of Object.entries(cases))
    assert.deepEqual(
      merged(name.replaceAll(" ", "-"), change),
      { status: 3, compared: null },
      name,
    );
  for (const [name, kept] of Object.entries({
    "kept rows that lack one of the head's": [rows(1)[0]],
    "kept rows that hold one twice": [...rows(1), rows(1)[0]],
  }))
    assert.deepEqual(
      merged(name.replaceAll(" ", "-"), reuses, kept),
      { status: 3, compared: null },
      name,
    );

  // the report of a merge job that did not end done: incomplete, with no comparison, its shards named
  const results = path.join(root, "results");
  const job = (id, meta) => {
    mkdirSync(path.join(results, "c", id, "out"), { recursive: true });
    writeFileSync(path.join(results, "c", id, "meta.json"), JSON.stringify(meta));
  };
  job("aaaaaaaaaaaaa1", { outcome: "failed", exit: 1, submitted: 1 });
  job("aaaaaaaaaaaaa2", { outcome: "failed", submitted: 2, in_result: { s0: "aaaaaaaaaaaaa1" } });
  // (its comparison written, as by a job cut at its timeout after it: still no comparison taken)
  writeFileSync(path.join(results, "c", "aaaaaaaaaaaaa2", "out", "merged.json"), '{"status":0}');
  writeFileSync(path.join(results, "c", "aaaaaaaaaaaaa2", "out", "compare.txt"), "counts\n");
  writeFileSync(path.join(results, "c", "aaaaaaaaaaaaa2", "out", "compare.err"), "");
  const report = reportOf(results, "aaaaaaaaaaaaa2");
  assert.deepEqual([report.out, report.status], ["", 3]);
  assert.match(report.err, /incomplete, no comparison: .*aaaaaaaaaaaaa1 failed/u);
  // (one a failed shard ended unrun has no results at all)
  assert.deepEqual(
    [reportOf(results, "aaaaaaaaaaaaa3").out, reportOf(results, "aaaaaaaaaaaaa3").status],
    ["", 3],
  );
});

/** `shardJob` run in a job's variables (`SX_OUT`, `SX_TREE_base`, `SX_IN`, `TMPDIR`) with `args`: its status. */
const shardJobIn = (env, args) =>
  spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `process.exitCode = (await import(${JSON.stringify(new URL("count-run.mjs", import.meta.url).href)})).shardJob(${JSON.stringify(args)})`,
    ],
    { encoding: "utf8", env: { ...process.env, ...env } },
  );

test("count-run: a shard reuses the kept base only where every file its count loaded, a child's too, is the same", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "count-run-shard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // (a stand-in tool whose count prints one package's row from a child that loads a module of the head's tree)
  const head = path.join(root, "head");
  mkdirSync(path.join(head, "tools"), { recursive: true });
  writeFileSync(path.join(head, "helper.mjs"), "export const mark = 1;\n");
  writeFileSync(
    path.join(head, "tools", "tool.mjs"),
    `import { fork } from "node:child_process";
if (process.argv[2] === "child") {
  const { mark } = await import("../helper.mjs");
  process.send({ mark });
} else {
  const tree = process.argv[process.argv.indexOf("--tree") + 1];
  const child = fork(new URL(import.meta.url).pathname, ["child"]);
  const { mark } = await new Promise((done) => child.once("message", done));
  child.kill();
  console.log(JSON.stringify({ name: "a", mark, tree }));
}
`,
  );
  const base = path.join(root, "base");
  mkdirSync(base);
  const packages = path.join(root, "packages");
  mkdirSync(path.join(packages, "one"), { recursive: true });
  writeFileSync(path.join(packages, "one", "main.tease"), 'say "a"\n');
  const run = (name, kept) => {
    const out = path.join(root, name);
    mkdirSync(out);
    const env = { SX_OUT: out, SX_TREE_base: base, SX_IN: root, TMPDIR: out };
    const ran = shardJobIn(env, [head, "tools/tool.mjs", "token", "0", "1", packages, kept, "--x"]);
    assert.equal(ran.status, 0, ran.stderr);
    const read = (file) =>
      existsSync(path.join(out, file)) ? readFileSync(path.join(out, file), "utf8") : null;
    return {
      shard: JSON.parse(read("shard.json")),
      loads: JSON.parse(read("loads.json")),
      base: read("base.jsonl"),
    };
  };
  const first = run("first", "-");
  assert.deepEqual(first.shard, {
    run: "token",
    shard: 0,
    shards: 1,
    rows: { base: 1, head: 1 },
    base: "counted",
  });
  assert.equal(first.base, `{"name":"a","mark":1,"tree":"${base}"}\n`);
  assert.deepEqual(
    first.loads.files.map(([where, name]) => `${where} ${name}`),
    ["head helper.mjs", "head tools/tool.mjs"],
  );
  assert.equal(first.loads.processes, 2);
  writeFileSync(path.join(root, "kept-manifest"), JSON.stringify(first.loads));
  assert.deepEqual(run("same", "offered"), {
    shard: { run: "token", shard: 0, shards: 1, rows: { head: 1 }, base: "kept" },
    loads: null,
    base: null,
  });
  // (a module only the counts' children load, changed: the shard counts the base itself, and says why)
  writeFileSync(path.join(head, "helper.mjs"), "export const mark = 2;\n");
  const changed = run("changed", "offered");
  assert.equal(changed.shard.base, "counted");
  assert.equal(changed.shard.why, "helper.mjs, which the kept base's count loaded, differs here");
  // (each other input the manifest names, changed alone: the packages here, the head's install, the Node)
  writeFileSync(path.join(packages, "one", "main.tease"), 'say "b"\n');
  const repackaged = run("repackaged", "offered");
  assert.equal(repackaged.shard.why, "the packages here differ from those the kept base counted");
  // (the install pnpm records in the head's tree, as a patched checkout keeps its commit's, changed alone)
  writeFileSync(path.join(root, "kept-manifest"), JSON.stringify(repackaged.loads));
  mkdirSync(path.join(head, "node_modules", ".pnpm"), { recursive: true });
  writeFileSync(path.join(head, "node_modules", ".pnpm", "lock.yaml"), "lockfileVersion: '9.0'\n");
  assert.match(run("reinstalled", "offered").shard.why, /^the head's install/u);
  const now = { node: changed.loads.node, packages: "p", install: "i" };
  assert.match(
    manifestDiffers({ ...changed.loads, ...now, node: "x" }, head, now),
    /^the kept base was counted on Node x, this shard runs v/u,
  );
});

test("count-run: report keeps the base every shard counted, under a key that any change of base, packages or options moves", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "count-run-keep-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packages = path.join(root, "packages");
  mkdirSync(path.join(packages, "one"), { recursive: true });
  writeFileSync(path.join(packages, "one", "main.tease"), 'say "a"\n');
  const tool = { name: "tool", valued: ["--deadline"] };
  const options = { base: "a".repeat(40), packages, counted: ["--modes"] };
  const { key, packages: digest } = keptKey(tool, options);
  for (const [change, other] of [
    ["another base", { ...options, base: "b".repeat(40) }],
    ["other options", { ...options, counted: ["--modes", "--deadline", "60"] }],
  ])
    assert.notEqual(keptKey(tool, other).key, key, change);
  writeFileSync(path.join(packages, "one", "main.tease"), 'say "b"\n');
  const changed = keptKey(tool, options).key;
  assert.notEqual(changed, key, "a package's file changed");
  mkdirSync(path.join(packages, "two"));
  assert.notEqual(keptKey(tool, options).key, changed, "an empty package added");
  assert.deepEqual(keptKey(tool, { ...options, base: "main" }), {
    why: "--base is no full commit SHA",
  });
  cpSync(path.join(packages, "one"), path.join(root, "outside"), { recursive: true });
  symlinkSync(path.join(root, "outside"), path.join(packages, "link"));
  assert.equal(packagesDigest(packages), null);

  // the shards' results, each having counted the base and recorded its loads
  const shards = [0, 1].map((shard) => {
    const folder = path.join(root, "results", `s${shard}`);
    mkdirSync(path.join(folder, "out"), { recursive: true });
    writeFileSync(path.join(folder, "out", "base.jsonl"), `{"name":"p${shard}"}\n`);
    const loads = {
      node: "v1",
      packages: digest,
      install: "i",
      processes: 2,
      files: [["head", "tools/tool.mjs", "f".repeat(64)]],
    };
    writeFileSync(path.join(folder, "out", "loads.json"), JSON.stringify(loads));
    return { folder, record: { shard, base: "counted", rows: { base: 1, head: 1 } } };
  });
  const store = path.join(root, "store");
  const merged = { key, packages: digest };
  const cutShort = ({ cut }) => (cut === undefined ? [] : [cut]);
  // (a shard whose results the queue removed, or one that counted other packages than the key's: nothing kept)
  assert.match(
    keptReport(store, { merged, shards: shards.slice(1), expected: 2 }, cutShort),
    /not kept: a shard's results are gone/u,
  );
  assert.match(
    keptReport(store, { merged: { ...merged, packages: "other" }, shards, expected: 2 }, cutShort),
    /not kept: shard 0 counted other packages than the run's key names/u,
  );
  // (a row that a crash cut is no answer: not kept, Q-791)
  const rowsFile = path.join(shards[1].folder, "out", "base.jsonl");
  writeFileSync(rowsFile, '{"name":"p1","cut":"exit SIGABRT"}\n');
  assert.match(
    keptReport(store, { merged, shards, expected: 2 }, cutShort),
    /; not kept: a crash or a deadline cut 1 of its rows short \(exit SIGABRT\); the next run counts the base again\n$/u,
  );
  assert.equal(existsSync(store), false);
  writeFileSync(rowsFile, '{"name":"p1"}\n');
  const kept = keptReport(store, { merged, shards, expected: 2 }, cutShort);
  const entry = keptEntry(store, key, cutShort);
  assert.equal(kept, `count-run: the base: counted by every shard; kept as entry ${entry.name}\n`);
  assert.equal(
    readFileSync(path.join(entry.folder, "rows.jsonl"), "utf8"),
    '{"name":"p0"}\n{"name":"p1"}\n',
  );
  assert.deepEqual(JSON.parse(readFileSync(path.join(entry.folder, "manifest.json"), "utf8")), {
    node: "v1",
    packages: digest,
    install: "i",
    files: [["head", "tools/tool.mjs", "f".repeat(64)]],
  });
  assert.equal(keptEntry(store, "other", cutShort), null);
  // (nor offered where it was kept before that, though newer)
  const earlier = path.join(store, key, "earlier");
  cpSync(entry.folder, earlier, { recursive: true });
  writeFileSync(
    path.join(earlier, "rows.jsonl"),
    '{"name":"p0","cut":"deadline"}\n{"name":"p1"}\n',
  );
  const soon = new Date(Date.now() + 60_000);
  utimesSync(earlier, soon, soon);
  assert.equal(keptEntry(store, key, cutShort).name, entry.name);
  rmSync(earlier, { recursive: true });
  const reused = shards.map((shard) => ({ ...shard, record: { ...shard.record, base: "kept" } }));
  assert.equal(
    keptReport(
      store,
      { merged: { ...merged, entry: entry.name }, shards: reused, expected: 2 },
      cutShort,
    ),
    `count-run: the base: reused from the kept entry ${entry.name} by every shard\n`,
  );
  // (a shard whose children did not record their loads: nothing kept)
  writeFileSync(
    path.join(shards[1].folder, "out", "loads.json"),
    '{"node":"v1","processes":1,"files":[]}',
  );
  assert.match(
    keptReport(store, { merged: { ...merged, key: "k2" }, shards, expected: 2 }, cutShort),
    /not kept: shard 1 recorded the loads of fewer processes/u,
  );
  // (an entry unused for more than its days is removed)
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  utimesSync(entry.folder, old, old);
  assert.equal(keptEntry(store, key, cutShort), null);
  assert.equal(existsSync(path.join(store, key)), false);
});

test("count-run: report's wait ends before an agent's command does, and where the jobs still run its last line is the report to run; a merge job that ended is read, whatever its exit", (t) => {
  const bin = mkdtempSync(path.join(tmpdir(), "count-run-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // (what sx-job wait says and its exit status; its arguments kept)
  const wait = (said, status) => {
    writeFileSync(
      path.join(bin, "sx-job"),
      `#!/bin/sh\n[ "$1" = wait ] || exit 0\necho "$@" > "$0.args"\necho "sx-job wait: ${said}"\nexit ${status}\n`,
    );
    chmodSync(path.join(bin, "sx-job"), 0o755);
  };
  const tool = fileURLToPath(new URL("refusal-count.mjs", import.meta.url));
  const report = () => {
    const ended = spawnSync(process.execPath, [tool, "report", "--owner", "o", "aaaaaaaaaaaaa4"], {
      encoding: "utf8",
      env: { ...process.env, HOME: bin, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    return [ended.status, ended.stdout, ended.stderr];
  };
  // (4: the command's minutes are used up)
  wait("NOT ENDED: the 50m bound ended this wait, not the jobs", 4);
  assert.deepEqual(report(), [
    3,
    "",
    "count-run: NOT ENDED, no comparison yet: the jobs go on; for the comparison, run as one background command with timeout 3300000 ms: node tools/refusal-count.mjs report --owner o aaaaaaaaaaaaa4\n",
  ]);
  assert.equal(
    readFileSync(path.join(bin, "sx-job.args"), "utf8"),
    "wait aaaaaaaaaaaaa4 --max 50m\n",
  );
  wait("all 1 ended; 1 did not succeed", 3);
  assert.deepEqual(report(), [
    3,
    "",
    "count-run: incomplete, no comparison: the merge job aaaaaaaaaaaaa4 has no results\n",
  ]);
});

test("count-run: run passes the compare's own options to the merge alone, refused before any submit where they do not fit", (t) => {
  const bin = mkdtempSync(path.join(tmpdir(), "count-run-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // (each call's arguments kept, ended by a line `@@` (a job's script holds lines); a submit queues one job, and the
  // wait reaches its limit)
  writeFileSync(
    path.join(bin, "sx-job"),
    '#!/bin/sh\nprintf "%s\\n@@\\n" "$*" >> "$0.args"\ntest "$1" = submit && echo aaaaaaaaaaaaa5\ntest "$1" = wait && echo "sx-job wait: NOT ENDED: go on" && exit 3\nexit 0\n',
  );
  chmodSync(path.join(bin, "sx-job"), 0o755);
  const tool = fileURLToPath(new URL("refusal-count.mjs", import.meta.url));
  const calls = path.join(bin, "sx-job.args");
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [tool, "run", "--owner", "o", "--campaign", "c", "--base", "b", "--head", "h"].concat([
        "--packages",
        "/packages",
        "--shards",
        "1",
        ...args,
      ]),
      {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
      },
    );
  const queued = run(
    "--modes",
    "--deadline",
    "1800",
    "--work-factor",
    "3",
    "--function",
    "sexscriptLegacy*",
    "--matching",
    "askForm|prefill:",
  );
  assert.equal(queued.status, 3, queued.stderr);
  // (said before the wait, which a bound on the command may cut off)
  assert.match(
    queued.stderr,
    /cut off, .* gives the result: node tools\/refusal-count\.mjs report --owner \S+ [0-9a-f]{14}\n[^]*NOT ENDED/u,
  );
  const [shards, merge] = readFileSync(calls, "utf8").split("\n@@\n");
  assert.match(shards, / --modes --deadline 1800 --matching askForm\|prefill:$/u);
  assert.doesNotMatch(shards, /work-factor|--function/u);
  assert.match(
    merge,
    / --modes --packages \{packages\} --work-factor 3 --function sexscriptLegacy\*$/u,
  );
  rmSync(calls);
  for (const [args, message] of [
    [["--work-factor", "3"], /run takes --work-factor with --modes/u],
    [["--modes", "--work-factor", "1"], /--work-factor is a number above 1/u],
    [["--function", "helper*"], /run takes --function with --modes or --gates/u],
    [["--gates", "--function", ","], /--function takes NAMES/u],
    [["--matching", "("], /--matching takes a regular expression/u],
  ]) {
    const refused = run(...args);
    assert.equal(refused.status, 2, args.join(" "));
    assert.match(refused.stderr, message);
    assert.equal(existsSync(calls), false, args.join(" "));
  }
  // (a folder the queue does not copy, as one of links to a part of a set: what to do instead)
  writeFileSync(
    path.join(bin, "sx-job"),
    '#!/bin/sh\necho "sx-job submit: --data $HOME holds a symbolic link" >&2\nexit 2\n',
  );
  const linked = run();
  assert.equal(linked.status, 2);
  assert.match(
    linked.stderr,
    /holds a symbolic link\n.*did not queue the shards\nto count a part of a set, give the set's own folder and --matching REGEX\n$/u,
  );
});
