import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  baselineKey,
  baselines,
  FILLABLE,
  framedRecord,
  LEDGER,
  plannedArgs,
  runner,
  SRC,
  stalls,
  storable,
  unitsLibrary,
  writeSrc,
  writeLibrary,
} from "../helpers/families-runner/families-runner-stand-ins.js";

test("`baselines.mjs state` takes a tree's commit from its `.sha`, else from the HEAD of the checkout it is the top of, and a written state of a tree with neither is refused", () => {
  const directory = mkdtempSync(join(tmpdir(), "families-runner-"));
  try {
    // a plain checkout's tree: built, but without `sx-tree`'s `.sha`
    const tree = join(directory, "tree");
    mkdirSync(join(tree, "dist", "tests", "helpers"), { recursive: true });
    writeFileSync(join(tree, "package.json"), '{ "type": "module" }\n');
    writeFileSync(join(tree, "package-lock.json"), "{}\n");
    writeLibrary(tree, storable(false));
    writeSrc(tree);
    mkdirSync(join(tree, "tests", "families", "area"), { recursive: true });
    writeFileSync(
      join(tree, "tests", "families", "area", "a.mjs"),
      'export const cases = [["same", "same"]];\n',
    );
    const root = join(directory, "baselines");
    const manifest = join(root, SRC, "MANIFEST");
    const state = (...more: string[]) =>
      spawnSync(process.execPath, [baselines, "state", tree, root, ...more], { encoding: "utf8" });
    const commits = () =>
      readFileSync(manifest, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("commit "));
    const git = (folder: string, ...args: string[]) =>
      spawnSync("git", ["-C", folder, ...args], { encoding: "utf8" });
    const commit = (folder: string) => {
      assert.equal(git(folder, "init", "-q").status, 0);
      const committed = git(
        folder,
        "-c",
        "user.name=families",
        "-c",
        "user.email=families@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "tree",
      );
      assert.equal(committed.status, 0, committed.stderr);
      return git(folder, "rev-parse", "HEAD").stdout.trim();
    };
    // (the tree inside another checkout, whose HEAD is not the tree's commit)
    commit(directory);

    // read only, the commit is not read (a `.sha` that is no file is never opened); written, a tree with no commit is
    // refused before its baseline is made
    mkdirSync(join(tree, ".sha"));
    const read = state("--read-only");
    assert.notEqual(read.status, 2, read.stderr);
    assert.match(read.stdout, /"area":"area"[^\n]*"state":"absent"/u);
    assert.equal(existsSync(root), false);
    rmSync(join(tree, ".sha"), { recursive: true });
    const refused = state();
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /has no \.sha and is no checkout's top/u);
    assert.equal(existsSync(root), false);

    // the HEAD of the checkout the tree is the top of, then a `.sha` before it
    const head = commit(tree);
    const fromHead = state();
    assert.notEqual(fromHead.status, 2, fromHead.stderr);
    assert.deepEqual(commits(), [`commit ${head} ${tree}`]);
    writeFileSync(join(tree, ".sha"), `${"1".repeat(40)}\n`);
    assert.notEqual(state().status, 2);
    assert.deepEqual(commits(), [`commit ${head} ${tree}`, `commit ${"1".repeat(40)} ${tree}`]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the corpus runner stores a tree in the baseline of its src/ tree, verified shard by shard, which judges a head as the base tree beside it does", async () => {
  const directory = mkdtempSync(join(tmpdir(), "families-runner-"));
  try {
    // the base as two commits with one `src/` tree and built oracle library, one with another library, and the head
    const tree = (name: string, sha: string, library = "", extra = "") => {
      const folder = join(directory, name);
      mkdirSync(join(folder, "dist", "tests", "helpers"), { recursive: true });
      writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
      writeFileSync(join(folder, "package-lock.json"), "{}\n");
      writeLibrary(folder, storable(name === "head") + library);
      writeFileSync(join(folder, ".sha"), `${sha.repeat(40)}\n`);
      writeSrc(folder, extra);
      mkdirSync(join(folder, "tests", "families", "area"), { recursive: true });
      writeFileSync(join(folder, "tests", "families", "area", "stored.mjs"), generator(names));
      return folder;
    };
    const names = ["same", "changed", "throws", "stopped", "ends", "alike"];
    const generator = (order: string[]) =>
      `export const cases = ${JSON.stringify(order.map((name) => [name, name]))};\n`;
    const base = tree("base", "1");
    const alias = tree("alias", "2");
    const other = tree("other", "3", "// another oracle library\n");
    const head = tree("head", "4");
    const area = join(base, "tests", "families", "area");
    const root = join(directory, "baselines");
    const baseline = join(root, SRC, "area");
    // a store runs as `baseline.sh compute` runs it where `sx-sandbox` is found (#1542): only its tree's baseline and its
    // scratch writable, every write elsewhere failing (EROFS); else as is
    const scratch = join(directory, "scratch");
    const sandboxed =
      spawnSync("sx-sandbox", ["--write", scratch, "--", "true"], { stdio: "ignore" }).status === 0;
    const { identityOf } = await import(pathToFileURL(baselineKey).href);
    const store = (from: string, ...args: string[]) => {
      const command = [runner, args[0]!, from, "--store", ...args.slice(1)];
      const writable = join(args[1]!, identityOf(from).src);
      return sandboxed
        ? spawnSync(
            "sx-sandbox",
            ["--write", writable, "--write", scratch, "--", process.execPath, ...command],
            { encoding: "utf8", env: { ...process.env, TMPDIR: scratch } },
          )
        : spawnSync(process.execPath, command, { encoding: "utf8" });
    };
    const into = (from: string, shard: string, ...more: string[]) =>
      store(from, area, root, "--shard", shard, ...more);
    const state = (from: string, folder = root) =>
      spawnSync(process.execPath, [baselines, "state", from, folder, "--read-only"], {
        encoding: "utf8",
      });
    const states = (result: { stdout: string }) =>
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter(({ area: name }) => name !== undefined)
        .map(({ area: name, state: what, verified: count }) => `${name} ${what} ${count}`);
    const out = join(directory, "out.jsonl");
    const run = (...args: string[]) => {
      const result = spawnSync(process.execPath, [runner, area, ...args, "--out", out], {
        encoding: "utf8",
      });
      const total = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
      const kept = readFileSync(out, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .map(({ files: _files, globals: _globals, ...line }) => line);
      return { status: result.status, total, kept };
    };
    const counts = ({ total }: { total: Record<string, number> }) =>
      [
        "sources",
        "stalled",
        "exceptions",
        "unanswered",
        "unansweredAlike",
        "uncompared",
        "runs",
        "differences",
      ].map((key) => total[key]);

    // one shard from one commit, the other from the other: while a running writer claims it, the second is left to
    // it; a writer that ended (another start time) claims it no longer, and its temporary file goes
    assert.equal(into(base, "0/2").status, 1);
    assert.deepEqual(readdirSync(baseline).sort(), ["0of2.runs.jsonl", "PLAN"]);
    // (a stored shard's total line holds no peak, nor the heap limit or what the runner read of the tree, #2068)
    const storedTotal = JSON.parse(
      readFileSync(join(baseline, "0of2.runs.jsonl"), "utf8").trim().split("\n").at(-1)!,
    ).total;
    for (const advisory of ["nearCap", "heapLimit", "capabilities"])
      assert.equal(advisory in storedTotal, false, advisory);
    const stat = readFileSync("/proc/self/stat", "utf8");
    const started = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    writeFileSync(join(baseline, ".1of2.claim"), `${process.pid}-${started}\n`);
    assert.match(into(alias, "1/2").stdout, /"skipped":"being stored by another writer"/);
    writeFileSync(join(baseline, ".1of2.claim"), `${process.pid}-1\n`);
    writeFileSync(join(baseline, `1of2.runs.jsonl.${process.pid}-1.tmp`), "partial\n");
    assert.equal(into(alias, "1/2").status, 1);
    const files = ["0of2.runs.jsonl", "1of2.runs.jsonl", "PLAN"];
    assert.deepEqual(readdirSync(baseline).sort(), files);
    // one baseline, named by the `src/` tree, with what its runs depend on, both commits and the area's PLAN
    const again = into(alias, "0/2");
    assert.equal(again.status, 0);
    assert.match(again.stdout, /"skipped":"stored"/);
    assert.deepEqual(readdirSync(root), [SRC]);
    const manifest = readFileSync(join(root, SRC, "MANIFEST"), "utf8").split("\n");
    assert.deepEqual(manifest.slice(0, 2), ["baseline 3", `src ${SRC}`]);
    assert.match(
      manifest.slice(2, 5).join("\n"),
      /^oracles [0-9a-f]{64}\nlock [0-9a-f]{40}\nnode v/,
    );
    assert.deepEqual(manifest.slice(5), [
      `commit ${"1".repeat(40)} ${base}`,
      `area area 2 ${createHash("sha256")
        .update(readFileSync(join(baseline, "PLAN")))
        .digest("hex")}`,
      `commit ${"2".repeat(40)} ${alias}`,
      "",
    ]);
    const complete = state(alias);
    assert.equal(complete.status, 0);
    assert.deepEqual(states(complete), ["area complete 2"]);

    // refused, nothing written: another count of shards; the same sources in another order (#1542: the second
    // writer's shard would hold the first's sources again) or with other checks; another oracle library; other than
    // the defaults; a folder this tool did not make
    assert.match(into(base, "0/3").stderr, /is planned otherwise/);
    const reordered = join(directory, "reordered", "area");
    mkdirSync(reordered, { recursive: true });
    writeFileSync(join(reordered, "stored.mjs"), generator([...names].reverse()));
    assert.equal(store(alias, reordered, root, "--shard", "1/2").status, 2);
    const checked = join(directory, "checked", "area");
    mkdirSync(checked, { recursive: true });
    writeFileSync(
      join(checked, "stored.mjs"),
      `${generator(names)}export const checks = ["stops"];\n`,
    );
    assert.match(store(alias, checked, root, "--shard", "1/2").stderr, /is planned otherwise/);
    assert.match(into(other, "0/2").stderr, /holds runs of another oracles than this tree's/);
    assert.equal(into(base, "0/2", "--timeout", "5").status, 2);
    assert.deepEqual(readdirSync(baseline).sort(), files);
    const elsewhere = join(directory, "elsewhere");
    mkdirSync(join(elsewhere, SRC, "data"), { recursive: true });
    writeFileSync(join(elsewhere, SRC, "data", "kept"), "x\n");
    assert.match(store(base, area, elsewhere).stderr, /is not this tool's/);
    // a baseline of this tool that holds a foreign path (#1542: foreign-child): writers and `state` refuse it, naming
    // the path
    const gone = tree("gone", "5", "", "gone\n");
    const foreign = tree("foreign", "6", "", "foreign\n");
    assert.equal(store(gone, area, elsewhere).status, 1);
    assert.equal(store(foreign, area, elsewhere, "--shard", "0/2").status, 1);
    const last = (result: { stdout: string }) =>
      JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    const held = join(
      elsewhere,
      readdirSync(elsewhere).find((name) =>
        existsSync(join(elsewhere, name, "area", "0of2.runs.jsonl")),
      )!,
    );
    mkdirSync(join(held, "other-agent"));
    writeFileSync(join(held, "other-agent", "data"), "x\n");
    assert.match(
      store(foreign, area, elsewhere, "--shard", "1/2").stderr,
      /foreign contents, which this tool did not write: other-agent\//,
    );
    const seen = state(foreign, elsewhere);
    assert.equal(seen.status, 2);
    assert.match(last(seen).refused, /foreign contents/);

    // a shard cut short (#1542) no longer verifies, and any writer replaces it
    const second = join(baseline, "1of2.runs.jsonl");
    writeFileSync(second, readFileSync(second, "utf8").split("\n").slice(0, -2).join("\n"));
    const damaged = state(base);
    assert.equal(damaged.status, 1);
    assert.deepEqual(states(damaged), ["area damaged 1"]);
    assert.equal(into(base, "1/2").status, 1);
    assert.deepEqual(states(state(base)), ["area complete 2"]);

    // the head against the stored base and against the base tree run beside it, `alike` unanswered alike on both
    const beside = run(base, head);
    const against = run(head, "--baseline", baseline);
    assert.deepEqual(counts(beside), [6, 1, 4, 4, 4, 0, 20, 4]);
    assert.deepEqual(counts(against), counts(beside));
    assert.equal(against.status, 1);
    // its record (#1564, #1647): the stored base's units first, then the head's, which these trees without a ledger
    // record as `null`, and each stall's trees, a stall of both trees inherited
    const record = join(directory, "against.work.jsonl");
    assert.equal(run(head, "--baseline", baseline, "--work", record).status, 1);
    const recorded = framedRecord(record).rows;
    assert.deepEqual(
      recorded.map(({ source }) => source),
      names,
    );
    for (const { runs: ran } of recorded)
      for (const { work, ms } of ran) {
        assert.deepEqual([work, ms[0]], [[null, null], null]);
        // (the head's run time, as it ran here)
        assert.ok(Number.isFinite(ms[1]) && ms[1] >= 0, String(ms[1]));
      }
    assert.deepEqual(recorded.find(({ source }) => source === "ends").stalled, {
      base: "exit 3",
      head: "exit 3",
    });
    assert.match(
      spawnSync(process.execPath, [stalls, ...plannedArgs(record)], { encoding: "utf8" }).stdout,
      /"source":"ends".*"verdict":"inherited"/,
    );
    // its index rerun on both trees: a base of the MANIFEST's identity is the stored base, one of another oracle
    // library is not (#1564)
    const index = join(directory, "index.json");
    spawnSync(process.execPath, [stalls, ...plannedArgs(record, "--index", index)]);
    const rerun = (from: string, folder: string) =>
      spawnSync(process.execPath, [stalls, "rerun", index, from, head, join(directory, folder)], {
        encoding: "utf8",
      });
    assert.match(rerun(other, "rerun-other").stderr, /is not the tree/);
    assert.equal(rerun(alias, "rerun-alias").status, 1);
    const merged = spawnSync(
      process.execPath,
      [
        stalls,
        ...plannedArgs(record, "--rerun", join(directory, "rerun-alias", "area.work.jsonl")),
      ],
      { encoding: "utf8" },
    );
    assert.equal(merged.status, 1, merged.stderr);
    const runs = ({ kept }: { kept: Record<string, unknown>[] }) =>
      kept.filter(({ mode }) => mode !== undefined).map(({ thrown: _thrown, ...line }) => line);
    assert.deepEqual(runs(against), runs(beside));
    assert.deepEqual(
      against.kept.filter(({ stalled }) => stalled !== undefined),
      [
        {
          generator: "stored.mjs",
          source: "ends",
          stalled: { base: "exit 3", head: "exit 3" },
          // (the run the head's stall cut, #1965)
          at: { tree: "head", mode: "src-on", check: "publication" },
        },
      ],
    );
    // a stored base result without its parts or its count (#1592), its shard's digest repaired: no store writes it, so
    // the comparison refuses it as every reader of a shard does (#1647), naming the line
    for (const [witness, dropped] of [
      ["no parts", "parts"],
      ["no count", "unanswered"],
    ] as const) {
      const copy = join(directory, "stripped", witness.replace(" ", "-"));
      cpSync(join(root, SRC), join(copy, SRC), { recursive: true });
      const file = join(copy, SRC, "area", "1of2.runs.jsonl");
      const [ended, ...sources] = readFileSync(file, "utf8").trim().split("\n").reverse();
      const body = sources
        .reverse()
        .map((line) => {
          const kept = JSON.parse(line);
          if (kept.source === "alike")
            for (const result of Object.values<{ value: Record<string, unknown> }>(kept.runs))
              delete result.value[dropped];
          return `${JSON.stringify(kept)}\n`;
        })
        .join("");
      const total = JSON.parse(ended!);
      total.total.lines = createHash("sha256").update(body).digest("hex");
      writeFileSync(file, `${body}${JSON.stringify(total)}\n`);
      const stripped = spawnSync(
        process.execPath,
        [runner, area, head, "--baseline", join(copy, SRC, "area")],
        { encoding: "utf8" },
      );
      assert.equal(stripped.status, 2, witness);
      assert.match(
        stripped.stderr,
        /stored\.mjs alike: its run "src-on publication" is not one a store writes/,
      );
    }

    // a source the baseline does not hold (one more of the head's): its runs uncompared, never agreement
    const more = join(directory, "more", "area");
    mkdirSync(more, { recursive: true });
    writeFileSync(join(more, "stored.mjs"), generator([...names, "added"]));
    const added = spawnSync(
      process.execPath,
      [runner, more, head, "--baseline", baseline, "--out", out],
      { encoding: "utf8" },
    );
    assert.equal(added.status, 1);
    assert.deepEqual(
      readFileSync(out, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter(({ uncompared }) => uncompared !== undefined)
        .map(({ source, uncompared }) => [source, uncompared]),
      [["added", ["src-on", "src-off", "rev-on", "rev-off"].map((mode) => `${mode} publication`)]],
    );

    // the comparison reads a baseline only through the rule status shares (#1542): a copy of the
    // complete baseline, damaged, or given a complete shard another tree stored, is refused by the comparison as by
    // status (exit 1: not complete; 2: not this tool's, or holding runs of other inputs or a foreign path), so that
    // no comparison ever judges against runs that are not this baseline's
    const another = tree("another", "7", "", "another\n");
    const anotherOracles = tree("another-oracles", "8", "// another oracle library\n", "oracles\n");
    const strangers = join(directory, "strangers");
    for (const stranger of [another, anotherOracles])
      for (const shard of ["0/2", "1/2"])
        assert.equal(store(stranger, area, strangers, "--shard", shard).status, 1);
    const strange = (from: string) =>
      join(strangers, identityOf(from).src, "area", "0of2.runs.jsonl");
    const shard = (dir: string) => join(dir, "area", "0of2.runs.jsonl");
    const witnesses: [string, number, (dir: string) => void][] = [
      [
        "a shard's footer removed",
        1,
        (dir) =>
          writeFileSync(
            shard(dir),
            readFileSync(shard(dir), "utf8").split("\n").slice(0, -2).join("\n") + "\n",
          ),
      ],
      [
        "a field its hash covers altered",
        1,
        (dir) =>
          writeFileSync(
            shard(dir),
            readFileSync(shard(dir), "utf8")
              .replace('"T"', '"U"')
              .replace(/"[0-9a-f]{64}"/, `"${"0".repeat(64)}"`),
          ),
      ],
      ["its PLAN removed", 1, (dir) => rmSync(join(dir, "area", "PLAN"))],
      ["its MANIFEST removed", 2, (dir) => rmSync(join(dir, "MANIFEST"))],
      [
        "its MANIFEST's header changed",
        2,
        (dir) =>
          writeFileSync(
            join(dir, "MANIFEST"),
            readFileSync(join(dir, "MANIFEST"), "utf8").replace(
              /^oracles \w+$/m,
              `oracles ${"0".repeat(64)}`,
            ),
          ),
      ],
      // (#1542: a header accepted only as this tool writes one, by status and by the comparison alike)
      [
        "a token added to its MANIFEST's header",
        2,
        (dir) =>
          writeFileSync(
            join(dir, "MANIFEST"),
            readFileSync(join(dir, "MANIFEST"), "utf8").replace(/^(oracles \w+)$/m, "$1 extra"),
          ),
      ],
      [
        "its MANIFEST's header lines reordered",
        2,
        (dir) =>
          writeFileSync(
            join(dir, "MANIFEST"),
            readFileSync(join(dir, "MANIFEST"), "utf8").replace(
              /^(src \w+)\n(oracles \w+)$/m,
              "$2\n$1",
            ),
          ),
      ],
      ["a complete shard of another src/ tree", 2, (dir) => cpSync(strange(another), shard(dir))],
      [
        "a complete shard of another src/ tree and oracle library",
        2,
        (dir) => cpSync(strange(anotherOracles), shard(dir)),
      ],
      ["a foreign file", 2, (dir) => writeFileSync(join(dir, "area", "z.runs.jsonl"), "{}\n")],
    ];
    for (const [witness, expected, damage] of witnesses) {
      const copy = join(directory, "copies", witness.replaceAll(" ", "-"));
      cpSync(join(root, SRC), join(copy, SRC), { recursive: true });
      damage(join(copy, SRC));
      const status = state(base, copy).status;
      const compared = spawnSync(
        process.execPath,
        [runner, area, head, "--baseline", join(copy, SRC, "area")],
        { encoding: "utf8" },
      );
      assert.deepEqual([witness, status, compared.status], [witness, expected, expected]);
      assert.doesNotMatch(compared.stdout, /"differences"/, witness);
    }
    assert.equal(state(base).status, 0);
    // (and the next writer of the area replaces a PLAN that is not the recorded one, as it replaces a shard)
    writeFileSync(join(baseline, "PLAN"), "plan 1\n");
    assert.equal(state(base).status, 1);
    assert.match(into(alias, "0/2").stdout, /"skipped":"stored"/);
    assert.equal(state(base).status, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("two finished stores, full or both capped, compare as the head's run against the base's store does, each line a store keeps, and name themselves in the record; a store missing, incomplete, of the other kind, of another tree or a base's of another oracle library than the plan's is refused, nothing compared (--computed)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "families-runner-"));
  try {
    const { identityOf } = await import(pathToFileURL(baselineKey).href);
    const node = (...args: string[]) =>
      new Promise<{ status: number; stdout: string; stderr: string }>((ended) => {
        execFile(process.execPath, args, (error, stdout, stderr) => {
          ended({ status: error === null ? 0 : Number(error.code), stdout, stderr });
        });
      });
    // (what a store does not keep: a run's milliseconds and peaks, and the run a crash cut)
    const kept = ({ runs, nearCap: _near, at, ...row }: ReturnType<typeof JSON.parse>) => ({
      ...row,
      ...(row.stalled?.head === "exit 3" ? {} : { at }),
      runs: runs
        ?.filter(({ running }: { running?: number }) => !(running && row.stalled.head === "exit 3"))
        .map(({ ms: _ms, peak: _peak, ...run }: Record<string, unknown>) => run),
    });
    const compared = async (
      kind: string,
      library: (head: boolean) => string,
      cases: string[],
      status: number,
      sizes: string[] = [],
    ) => {
      const at = (...parts: string[]) => join(directory, kind, ...parts);
      const tree = (name: string) => {
        const built = at(name);
        for (const part of ["dist/src/type-inference/core", "dist/tests/helpers"])
          mkdirSync(join(built, part), { recursive: true });
        writeFileSync(join(built, "dist/src/type-inference/core/budget.js"), LEDGER);
        writeFileSync(join(built, "package.json"), '{ "type": "module" }\n');
        writeFileSync(join(built, "package-lock.json"), "{}\n");
        writeLibrary(built, library(name === "head"));
        writeFileSync(join(built, ".sha"), `${(name === "head" ? "4" : "1").repeat(40)}\n`);
        writeSrc(built, `${name}\n`);
        mkdirSync(join(built, "tests", "families", "area"), { recursive: true });
        writeFileSync(
          join(built, "tests", "families", "area", "g.mjs"),
          `export const cases = ${JSON.stringify(cases.map((name) => [name, name]))};\n`,
        );
        return built;
      };
      const [base, head] = [tree("base"), tree("head")];
      const baseSrc: string = identityOf(base).src;
      const headSrc: string = identityOf(head).src;
      const area = join(head, "tests", "families", "area");
      await Promise.all(
        [base, head].map((built) =>
          node(runner, area, built, "--store", at("stores"), "--shard", "0/1", ...sizes),
        ),
      );
      const against = async (name: string, ...more: string[]) => {
        const args = [runner, area, head, "--baseline", at("stores", baseSrc, "area"), ...more];
        args.push("--work", at(`${name}.work.jsonl`), "--out", at(`${name}.jsonl`), ...sizes);
        const run = await node(...args);
        return {
          status: run.status,
          stderr: run.stderr,
          ...framedRecord(at(`${name}.work.jsonl`)),
        };
      };
      const [ran, read] = await Promise.all([
        against("ran"),
        against("read", "--computed", at("stores", headSrc, "area")),
      ]);
      assert.deepEqual([ran.status, read.status], [status, status], read.stderr);
      assert.deepEqual(read.rows.map(kept), ran.rows.map(kept));
      assert.deepEqual(read.sidecar!.map(kept), ran.sidecar!.map(kept));
      const { computed: ofRan, ...closed } = read.closing;
      assert.deepEqual(closed, ran.closing);
      assert.deepEqual(ofRan, { base: baseSrc, head: headSrc });
      assert.deepEqual(read.header.computed, ofRan);
      return { at, area, base, head, baseSrc, headSrc };
    };
    const [{ at, area, base, head, baseSrc, headSrc }] = await Promise.all([
      compared("ends", storable, ["same", "changed", "throws", "stopped", "ends", "alike"], 1),
      // (a run past the unit limit, which its line names as cut, on the head alone and on both trees)
      compared("units", unitsLibrary, ["same", "over", "both", "budget"], 1),
      // (a landing's, both capped: the source past the cap is in neither)
      compared("small", storable, ["same", "changed", "throws", "changed@512"], 1, ["--capped"]),
    ]);
    const refused = async (
      store: string,
      status: number,
      why: RegExp,
      tree = head,
      ...sizes: string[]
    ) => {
      const against = ["--baseline", at("stores", baseSrc, "area"), "--computed", store];
      const run = await node(runner, area, tree, ...against, ...sizes);
      assert.equal(run.status, status, run.stderr);
      assert.match(run.stderr, why);
      assert.equal(run.stdout, "");
    };
    // (a head apart from its store in the lockfile alone, whose store would have the same folder name)
    const relocked = at("relocked");
    cpSync(head, relocked, { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(relocked, "package-lock.json"), '{"other":1}\n');
    // (a base's store of the name the plan's has, of another oracle library, which a worker may hold in its place)
    const relibraried = at("relibraried");
    cpSync(base, relibraried, { recursive: true, verbatimSymlinks: true });
    writeLibrary(relibraried, storable(true));
    const plan = at("plan.json");
    const planner = resolve("tests/families/plan.mjs");
    const [planned] = await Promise.all([
      node(planner, base, head, "--out", plan, "--baseline", baseSrc, "--area", "area=1"),
      node(runner, area, relibraried, "--store", at("other"), "--shard", "0/1"),
    ]);
    assert.equal(planned.status, 0, planned.stderr);
    const byPlan = (stores: string) => {
      const two = ["--baseline", at(stores, baseSrc, "area"), "--computed"];
      const computed = at("stores", headSrc, "area");
      return node(runner, area, head, ...two, computed, "--shard", "0/1", "--plan", plan);
    };
    const [right, wrong] = await Promise.all([byPlan("stores"), byPlan("other")]);
    assert.equal(right.status, 1, right.stderr);
    assert.equal(wrong.status, 2, wrong.stderr);
    assert.match(wrong.stderr, /the base tree is not the plan's/u);
    await Promise.all([
      refused(at("none", headSrc, "area"), 2, /has no MANIFEST of this tool/u),
      refused(at("stores", baseSrc, "area"), 2, /holds runs of another src, oracles than/u),
      refused(at("stores", headSrc, "area"), 2, /holds runs of another lock than/u, relocked),
      refused(at("stores", baseSrc, "area"), 2, /are one store/u, base),
      node(runner, area, head, "--store", at("half"), "--shard", "0/2").then(() =>
        refused(at("half", headSrc, "area"), 1, /is no complete area: 1of2.* is absent/u),
      ),
      node(runner, area, head, "--store", at("capped"), "--shard", "0/1", "--capped").then(() =>
        refused(at("capped", headSrc, "area"), 2, /area is capped, this run full/u),
      ),
      refused(at("stores", headSrc, "area"), 2, /area is full, this run capped/u, head, "--capped"),
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a baseline plans copies in 64 shards where it first plans it, keeps a count it recorded, and a head of any shard count compares with it (#1826)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "families-runner-"));
  try {
    const built = join(directory, "built");
    for (const part of [
      "dist/src",
      "dist/tests/helpers",
      "src",
      "tests/families/area",
      "tests/families/copies",
    ])
      mkdirSync(join(built, part), { recursive: true });
    writeFileSync(join(built, "src", "a.ts"), "a\n");
    writeFileSync(join(built, "dist", "src", "a.js"), "compiled\n");
    mkdirSync(join(built, "dist", "src", "type-inference", "core"), { recursive: true });
    writeFileSync(join(built, "dist", "src", "type-inference", "core", "budget.js"), LEDGER);
    writeLibrary(built, FILLABLE);
    writeFileSync(join(built, "package.json"), '{ "type": "module" }\n');
    writeFileSync(join(built, "package-lock.json"), "{}\n");
    writeFileSync(join(built, ".sha"), `${"1".repeat(40)}\n`);
    for (const tool of [
      "baseline-key.mjs",
      "baselines.mjs",
      "coverage.mjs",
      "frame-forms.mjs",
      "frames.mjs",
      "run-child.mjs",
      "run-clock.mjs",
      "run-contract.mjs",
      "run-results.mjs",
      "run.mjs",
      "sources.mjs",
      "split.mjs",
    ])
      cpSync(join("tests", "families", tool), join(built, "tests", "families", tool));
    const cases = (names: string[]) =>
      `export const cases = ${JSON.stringify(names.map((name) => [name, name]))};\n`;
    writeFileSync(
      join(built, "tests", "families", "area", "g.mjs"),
      cases(["p", "q", "r", "s", "t"]),
    );
    writeFileSync(join(built, "tests", "families", "copies", "g.mjs"), cases(["x", "y"]));
    const { identityOf } = await import(pathToFileURL(baselineKey).href);
    const { planOf } = await import(pathToFileURL(baselines).href);
    const { generatorsOf } = await import(
      pathToFileURL(resolve("tests/families/sources.mjs")).href
    );
    const src: string = identityOf(built).src;
    const at = (...parts: string[]) => join(directory, ...parts);
    const tool = (...args: string[]) =>
      spawnSync(process.execPath, [baselines, ...args], { encoding: "utf8" });
    const run = (...args: string[]) => spawnSync(process.execPath, args, { encoding: "utf8" });
    const store = (root: string, area: string, shard: string) =>
      run(runner, join(built, "tests", "families", area), built, "--store", root, "--shard", shard);
    const listed = (root: string) =>
      readFileSync(at(root, "shards.tsv"), "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("\t"));

    // a seed plans copies in 64 shards, every other area in 16, and lists each shard to store
    assert.equal(tool("seed", built, at("seed")).status, 0);
    const manifest = readFileSync(at("seed", src, "MANIFEST"), "utf8");
    assert.match(manifest, /^area copies 64 [0-9a-f]{64}$/m);
    assert.match(manifest, /^area area 16 [0-9a-f]{64}$/m);
    const counts = (root: string) =>
      Object.fromEntries(
        ["area", "copies"].map((area) => {
          const lines = listed(root).filter(([name]) => name === area);
          return [area, [lines.length, new Set(lines.map(([, , n]) => n))]];
        }),
      );
    assert.deepEqual(counts("seed"), {
      area: [16, new Set(["16"])],
      copies: [64, new Set(["64"])],
    });
    // a first store of copies in another count is refused; any other area keeps the first writer's count
    mkdirSync(at("fresh"));
    const fresh = store(at("fresh"), "copies", "0/16");
    assert.equal(fresh.status, 2, fresh.stderr);
    assert.match(fresh.stderr, /planned in 64 shards where a baseline first plans it/);
    // a baseline that recorded copies in 16 shards (before #1826) keeps them: its seed lists 16, a store in 64 is
    // refused, one in 16 stores
    cpSync(at("seed"), at("old"), { recursive: true });
    const copies = await generatorsOf(join(built, "tests", "families", "copies"));
    const old = planOf("copies", copies, 16);
    const id = createHash("sha256").update(old).digest("hex");
    writeFileSync(at("old", src, "copies", "PLAN"), old);
    writeFileSync(
      at("old", src, "MANIFEST"),
      manifest.replace(/^area copies 64 [0-9a-f]{64}$/m, `area copies 16 ${id}`),
    );
    rmSync(at("old", "shards.tsv"));
    assert.equal(tool("seed", built, at("old")).status, 0);
    assert.deepEqual(counts("old"), { area: [16, new Set(["16"])], copies: [16, new Set(["16"])] });
    assert.match(store(at("old"), "copies", "0/64").stderr, /is planned otherwise/);
    assert.equal(store(at("old"), "copies", "0/16").status, 0);
    // a head compares with a baseline whatever the counts: `area` stored in 4 shards, run in 3 and by its sources
    mkdirSync(at("four"));
    for (const shard of [0, 1, 2, 3])
      assert.equal(store(at("four"), "area", `${shard}/4`).status, 0);
    const against = (...more: string[]) => {
      const result = run(
        runner,
        join(built, "tests", "families", "area"),
        built,
        "--baseline",
        at("four", src, "area"),
        ...more,
      );
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    };
    const totals = [0, 1, 2].map((shard) => against("--shard", `${shard}/3`));
    assert.deepEqual(
      [
        totals.reduce((sum, t) => sum + t.sources, 0),
        totals.reduce((sum, t) => sum + t.uncompared, 0),
      ],
      [5, 0],
    );
    const places = run(
      resolve("tests/families/items.mjs"),
      "sources",
      join(built, "tests", "families", "area"),
    );
    writeFileSync(at("area.items"), places.stdout);
    const byItems = against("--items", at("area.items"));
    assert.deepEqual([byItems.sources, byItems.uncompared, byItems.differences], [5, 0, 0]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a store gives the cases its generators name a heap for its last shard and leaves out the cases they name so, a head against it runs none left out, and a replay's plan against it slots its shards as the store does (#5561)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "families-runner-"));
  try {
    const built = join(directory, "built");
    for (const part of ["dist/src", "dist/tests/helpers", "src", "tests/families/area"])
      mkdirSync(join(built, part), { recursive: true });
    writeFileSync(join(built, "src", "a.ts"), "a\n");
    writeFileSync(join(built, "dist", "src", "a.js"), "compiled\n");
    mkdirSync(join(built, "dist", "src", "type-inference", "core"), { recursive: true });
    writeFileSync(join(built, "dist", "src", "type-inference", "core", "budget.js"), LEDGER);
    writeLibrary(built, FILLABLE);
    writeFileSync(join(built, "package.json"), '{ "type": "module" }\n');
    writeFileSync(join(built, "package-lock.json"), "{}\n");
    writeFileSync(join(built, ".sha"), `${"1".repeat(40)}\n`);
    for (const tool of [
      "baseline-key.mjs",
      "baselines.mjs",
      "coverage.mjs",
      "frame-forms.mjs",
      "frames.mjs",
      "run-child.mjs",
      "run-clock.mjs",
      "run-contract.mjs",
      "run-results.mjs",
      "run.mjs",
      "sources.mjs",
      "split.mjs",
    ])
      cpSync(join("tests", "families", tool), join(built, "tests", "families", tool));
    const folder = join(built, "tests", "families", "area");
    writeFileSync(
      join(folder, "g.mjs"),
      `export const cases = ${JSON.stringify(["p", "q", "r", "s"].map((name) => [name, name]))};\n` +
        'export const heaps = { q: 3072 };\nexport const leftOut = { s: "too large here" };\n',
    );
    const src: string = (await import(pathToFileURL(baselineKey).href)).identityOf(built).src;
    const at = (...parts: string[]) => join(directory, ...parts);
    const run = (...args: string[]) => spawnSync(process.execPath, args, { encoding: "utf8" });
    mkdirSync(at("store"));
    for (const shard of [0, 1, 2, 3]) {
      const stored = run(runner, folder, built, "--store", at("store"), "--shard", `${shard}/4`);
      assert.equal(stored.status, 0, stored.stderr);
    }
    const plan = readFileSync(at("store", src, "area", "PLAN"), "utf8");
    assert.match(plan, /^heap 3072 \["g\.mjs","q"\]\nleft \["g\.mjs","s"\]\nshard 0 /mu);
    const held = (shard: number) =>
      readFileSync(at("store", src, "area", `${shard}of4.runs.jsonl`), "utf8")
        .trim()
        .split("\n")
        .slice(0, -1)
        .map((line) => JSON.parse(line).source);
    // (every other source by its index in its generator among the first three)
    const shardSources = [0, 1, 2, 3].map(held);
    assert.deepEqual(shardSources, [["p"], [], ["r"], ["q"]]);
    const against = run(runner, folder, built, "--baseline", at("store", src, "area"));
    assert.equal(against.status, 0, against.stderr);
    const total = JSON.parse(against.stdout.trim().split("\n").at(-1)!);
    assert.deepEqual([total.sources, total.uncompared, total.differences], [3, 0, 0]);
    // (nor where a list of sources names it)
    writeFileSync(
      at("area.items"),
      run(resolve("tests/families/items.mjs"), "sources", folder).stdout,
    );
    const listed = run(
      runner,
      folder,
      built,
      "--baseline",
      at("store", src, "area"),
      "--items",
      at("area.items"),
    );
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(JSON.parse(listed.stdout.trim().split("\n").at(-1)!).sources, 3);
    // (nor shares out its shards otherwise)
    const split = run(
      runner,
      folder,
      built,
      "--baseline",
      at("store", src, "area"),
      "--shard",
      "0/4",
      "--split",
      at("costs.json"),
    );
    assert.equal(split.status, 2);
    assert.match(
      split.stderr,
      /--split shares out a replay's --shard i\/N: drop --store, --baseline/u,
    );
    const replayPlan = at("plan.json");
    const made = run(
      resolve("tests/families/plan.mjs"),
      built,
      built,
      "--out",
      replayPlan,
      "--baseline",
      src,
      "--full-sizes",
      "--area",
      "area=4",
    );
    assert.equal(made.status, 0, made.stderr);
    const [part] = JSON.parse(readFileSync(replayPlan, "utf8")).parts;
    assert.deepEqual(part.leftOut, [{ generator: "g.mjs", name: "s", why: "too large here" }]);
    assert.deepEqual(
      part.slots.map(({ places }: { places: number[] }) =>
        places.map((index) => JSON.parse(part.places[index])[1]),
      ),
      shardSources,
    );
    const slotted = run(
      runner,
      folder,
      built,
      "--baseline",
      at("store", src, "area"),
      "--shard",
      "3/4",
      "--full-sizes",
      "--plan",
      replayPlan,
    );
    assert.equal(slotted.status, 0, slotted.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the check and the baselines take one set of areas: each folder of tests/families that holds a generator, never one of data only, and the baselines the corpus fixture beside them (#1865)", async () => {
  const directory = mkdtempSync(join(tmpdir(), "families-areas-"));
  try {
    const tree = join(directory, "tree");
    const families = join(tree, "tests", "families");
    const write = (file: string, text: string) => {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, text);
    };
    const generator = 'export const cases = [["one", "say 1"]];\n';
    write(join(tree, "src", "index.js"), "export {};\n");
    write(join(tree, ".sha"), `${"0".repeat(40)}\n`);
    write(join(families, "area", "one.mjs"), generator);
    write(join(families, "data", "table.json"), "{}\n");
    write(join(families, "loose.mjs"), "export {};\n");
    mkdirSync(join(families, "empty"));
    write(join(tree, "tools", "corpus", "fixture", "cells.mjs"), generator);
    const sources = resolve("tests/families/sources.mjs");
    const { generatorFolders, holdsGenerators } = await import(pathToFileURL(sources).href);
    assert.deepEqual(generatorFolders(families), [join(families, "area")]);
    assert.deepEqual(
      ["area", "data", "empty"].map((name) => holdsGenerators(join(families, name))),
      [true, false, false],
    );
    assert.deepEqual(generatorFolders(join(tree, "absent")), []);
    // (the check, copied beside those folders, lists the area's generator alone)
    cpSync(resolve("tests/families/check.mjs"), join(families, "check.mjs"));
    cpSync(sources, join(families, "sources.mjs"));
    const listed = spawnSync(process.execPath, [join(families, "check.mjs"), "--list"], {
      encoding: "utf8",
    });
    assert.equal(listed.stderr, "");
    const generators = listed.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).generator)
      .filter((name) => name !== undefined);
    assert.deepEqual(generators, ["area/one.mjs"]);
    // (the baselines' state of that tree: the same area, then the corpus fixture)
    const root = join(directory, "baselines");
    mkdirSync(root);
    const state = spawnSync(process.execPath, [baselines, "state", tree, root, "--read-only"], {
      encoding: "utf8",
    });
    assert.notEqual(state.stdout.trim(), "", state.stderr);
    const areas = state.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).area)
      .filter((name) => name !== undefined);
    assert.deepEqual(areas, ["area", "fixture"], state.stderr);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// (each source's stops on each tree: a place that stops at another pass, one the head alone stops, one the base
// alone stops, and stops alike where the stop set differs in another field; names in no order of the property; and a
// tree whose run holds no stop list, `undefined` here: an oracle without them, or the head's unparsed run)
const stopsOf = (head: boolean) => ({
  moved: [[head ? 2 : 1, "r", "x", 2]],
  added: head
    ? [
        [1, "r", "x", 1],
        [1, "q", "y", 3],
      ]
    : [[1, "r", "x", 1]],
  removed: head
    ? [[1, "r", "x", 1]]
    : [
        [1, "r", "x", 1],
        [1, "q", "y", 3],
      ],
  fields: [[1, "r", "x", 1]],
  // (a place that stops in passes 1 and 2 on the base and in pass 2 alone on the head: the pass-1 stop removed, the
  // identical pass-2 stops paired first, never one moved and one removed)
  restarted: head
    ? [[2, "p", "z", 1]]
    : [
        [1, "p", "z", 1],
        [2, "p", "z", 1],
      ],
  "head without": head ? undefined : [[1, "r", "x", 1]],
  "base without": head ? [[1, "r", "x", 1]] : undefined,
  "head unparsed": head ? undefined : [[1, "r", "x", 1]],
});
const stopsLibrary = (head: boolean) => `
export function stopSet(files) {
  const source = files[0].source;
  if (${head} && source === "head unparsed") return null;
  const stops = ${JSON.stringify(stopsOf(head))}[source];
  return { ...(stops === undefined ? {} : { stops }), passes: 1, restarts: 0, outcome: "complete",
exhausted: null, record: ${head} && source === "fields" ? "other" : "same" };
}
`;

test("a stops run's decision stops are classified where both trees ran, never stored, and against a store unavailable, naming the base, each as collect's `apartText` reads it (#2355)", async () => {
  // (the replay's text of an area difference)
  const { apartText } = await import(
    pathToFileURL(resolve(process.cwd(), "tools/compiler-replay/collect.mjs")).href
  );
  const readBack = (kept: Record<string, unknown>[]): Record<string, string> =>
    Object.fromEntries(kept.map((record) => [record.source, apartText(record)]));
  const directory = mkdtempSync(join(tmpdir(), "families-runner-"));
  try {
    const names = [
      "moved",
      "head without",
      "added",
      "base without",
      "removed",
      "fields",
      "head unparsed",
      "restarted",
    ];
    const tree = (name: string, sha: string, head: boolean) => {
      const folder = join(directory, name);
      mkdirSync(join(folder, "dist", "tests", "helpers"), { recursive: true });
      writeFileSync(join(folder, "package.json"), '{ "type": "module" }\n');
      writeFileSync(join(folder, "package-lock.json"), "{}\n");
      writeLibrary(folder, storable(head) + stopsLibrary(head));
      writeFileSync(join(folder, ".sha"), `${sha.repeat(40)}\n`);
      writeSrc(folder, head ? "head\n" : "");
      return folder;
    };
    const [base, head] = [tree("base", "1", false), tree("head", "2", true)];
    const area = join(directory, "area");
    mkdirSync(area);
    writeFileSync(
      join(area, "stopping.mjs"),
      `export const cases = ${JSON.stringify(names.map((name) => [name, name]))};\nexport const checks = ["stops"];\n`,
    );
    const out = join(directory, "out.jsonl");
    const run = (...args: string[]) => {
      rmSync(out, { force: true });
      const result = spawnSync(process.execPath, [runner, area, ...args, "--out", out], {
        encoding: "utf8",
      });
      const kept = readFileSync(out, "utf8")
        .trim()
        .split("\n")
        .map((line): Record<string, unknown> => JSON.parse(line))
        .filter(({ mode, check }) => mode === "src-on" && check === "stops natural");
      return { status: result.status, stderr: result.stderr, kept };
    };
    const stopsBy = (kept: Record<string, unknown>[]) =>
      Object.fromEntries(kept.map(({ source, stops }) => [source, stops]));

    // (why the stops are unavailable, as run.mjs says it, for each side that holds no list)
    const baseNone =
      "the base's run holds no stop list (a stored run never does): a run of the differing sources on two trees whose oracles list stops gives it";
    const headNone = "the head's run holds no stop list";
    // both trees run: each stop by its place, on the tree that has it; a side without a list named, never equal
    const beside = run(base, head);
    assert.equal(beside.status, 1, beside.stderr);
    assert.deepEqual(stopsBy(beside.kept), {
      moved: {
        added: [],
        removed: [],
        moved: [{ label: "r", path: "x", base: [1, 2], head: [2, 2] }],
      },
      added: {
        added: [{ label: "q", path: "y", base: null, head: [1, 3] }],
        removed: [],
        moved: [],
      },
      removed: {
        added: [],
        removed: [{ label: "q", path: "y", base: [1, 3], head: null }],
        moved: [],
      },
      fields: { listsEqual: true },
      restarted: {
        added: [],
        removed: [{ label: "p", path: "z", base: [1, 1], head: null }],
        moved: [],
      },
      "head without": { unavailable: headNone },
      "base without": { unavailable: baseNone },
      "head unparsed": { unavailable: headNone },
    });
    const apart = "stops natural apart;";
    assert.deepEqual(readBack(beside.kept), {
      moved: `${apart} stops added 0; removed 0; moved 1: r:x (base pass 1 ordinal 2, head pass 2 ordinal 2)`,
      added: `${apart} stops added 1: q:y (base none, head pass 1 ordinal 3); removed 0; moved 0`,
      removed: `${apart} stops added 0; removed 1: q:y (base pass 1 ordinal 3, head none); moved 0`,
      fields: `${apart} its stop lists equal, the stop set's other fields apart`,
      restarted: `${apart} stops added 0; removed 1: p:z (base pass 1 ordinal 1, head none); moved 0`,
      "head without": `${apart} which stops: unavailable (${headNone})`,
      "base without": `${apart} which stops: unavailable (${baseNone})`,
      "head unparsed": `${apart} which stops: unavailable (${headNone})`,
    });

    // stored: no stops in any stored run (the writer checks each line as every reader does, and the head's run below
    // reads it through `storedRuns`)
    const root = join(directory, "baselines");
    const stored = spawnSync(
      process.execPath,
      [runner, area, base, "--store", root, "--shard", "0/1"],
      { encoding: "utf8" },
    );
    assert.equal(stored.status, 0, stored.stderr);
    const [src] = readdirSync(root);
    const lines = readFileSync(join(root, src!, "area", "0of1.runs.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line): { runs?: Record<string, { value: Record<string, unknown> }> } =>
        JSON.parse(line),
      );
    const values = lines.flatMap(({ runs }) => Object.values(runs ?? {}).map(({ value }) => value));
    assert.equal(values.length, names.length * 4 * 3);
    assert.ok(values.every((value) => !Object.hasOwn(value, "stops")));
    // the head against the store: a difference whose stops say the base holds no list, and the head too where it holds
    // none, never equal
    const against = run(head, "--baseline", join(root, src!, "area"));
    assert.equal(against.status, 1, against.stderr);
    const why = (name: string) =>
      name.startsWith("head ") ? `${baseNone}; ${headNone}` : baseNone;
    assert.deepEqual(
      stopsBy(against.kept),
      Object.fromEntries(names.map((name) => [name, { unavailable: why(name) }])),
    );
    assert.deepEqual(
      readBack(against.kept),
      Object.fromEntries(
        names.map((name) => [name, `${apart} which stops: unavailable (${why(name)})`]),
      ),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a tree with pnpm-lock.yaml has the central queue's pnpm lock identity, a package-lock.json beside it or not; one without, its package-lock.json's blob", async () => {
  const { identityOf } = await import(pathToFileURL(baselineKey).href);
  const directory = mkdtempSync(join(tmpdir(), "families-lock-"));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", ["-C", directory, ...args], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    git("init", "-q");
    const files: Record<string, string> = {
      "package.json": "{}\n",
      "package-lock.json": "{}\n",
      "pnpm-workspace.yaml": "nodeLinker: isolated\n",
      ".npmrc": "x=1\n",
      "patches/a@1.0.0.patch": "a\n",
      "patches/sub/b.patch": "b\n",
      // (UTF-16 order puts the second first, code point and UTF-8 order the first, as git and Python do)
      "patches/\uFF01.patch": "fullwidth\n",
      "patches/\u{1F600}.patch": "emoji\n",
      "other.txt": "not an input\n",
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(directory, file, ".."), { recursive: true });
      writeFileSync(join(directory, file), text);
    }
    // as sx-fill's pnpm_lock_id reads a commit: its inputs' blobs by `git ls-tree`, sorted by path
    const pnpmLockId = () => {
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "c");
      const listed = git(
        "ls-tree",
        "-r",
        "-z",
        "--full-tree",
        "HEAD",
        "--",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        ".npmrc",
        ".pnpmfile.cjs",
        ".pnpmfile.mjs",
        "patches",
      );
      const lines = listed
        .split("\0")
        .filter((line) => line !== "")
        .map((line) => [line.split("\t")[1]!, line.split(/\s/u)[2]!] as const)
        .sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .map(([file, blob]) => `${file} ${blob}\n`);
      // (code point order, as sx-fill's Python sorts, puts U+FF01 before U+1F600)
      const at = (name: string) => lines.findIndex((line) => line.startsWith(`patches/${name}`));
      if (at("\u{1F600}") !== -1) assert.ok(at("\uFF01") < at("\u{1F600}"), lines.join(""));
      return createHash("sha256").update(lines.join("")).digest("hex");
    };
    // without pnpm-lock.yaml: package-lock.json's blob id, as before pnpm
    assert.equal(identityOf(directory).lock, git("hash-object", "package-lock.json").trim());
    writeFileSync(join(directory, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    assert.equal(identityOf(directory).lock, pnpmLockId());
    // a patch changes it; the npm lock beside it and a file that is no input do not
    const before = identityOf(directory).lock;
    writeFileSync(join(directory, "package-lock.json"), '{ "changed": true }\n');
    writeFileSync(join(directory, "other.txt"), "changed\n");
    assert.equal(identityOf(directory).lock, before);
    writeFileSync(join(directory, "patches/sub/b.patch"), "b2\n");
    assert.equal(identityOf(directory).lock, pnpmLockId());
    assert.notEqual(identityOf(directory).lock, before);
    // a `patches` that is a file, or a link to a folder, is one input, by its own blob, as git lists it
    rmSync(join(directory, "patches"), { recursive: true });
    writeFileSync(join(directory, "patches"), "not a folder\n");
    assert.equal(identityOf(directory).lock, pnpmLockId());
    rmSync(join(directory, "patches"));
    mkdirSync(join(directory, "elsewhere"));
    writeFileSync(join(directory, "elsewhere", "c.patch"), "c\n");
    symlinkSync("elsewhere", join(directory, "patches"));
    assert.equal(identityOf(directory).lock, pnpmLockId());
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a capped store holds its areas' sources up to 256 and none of copies' heap shards, serves a capped run and never a need for the full store; a source above 256 differs in a full run alone (#5829)", () => {
  const directory = mkdtempSync(join(tmpdir(), "families-runner-"));
  try {
    // (one `src/` tree, so one baseline name: the base's library and the head's, whose `changed` publishes otherwise)
    const tree = (name: string, sha: string) => {
      const built = join(directory, name);
      for (const part of ["dist/src", "dist/tests/helpers"])
        mkdirSync(join(built, part), { recursive: true });
      writeFileSync(join(built, "dist", "src", "a.js"), "compiled\n");
      writeFileSync(join(built, "package.json"), '{ "type": "module" }\n');
      writeFileSync(join(built, "package-lock.json"), "{}\n");
      writeLibrary(built, storable(name === "head"));
      writeFileSync(join(built, ".sha"), `${sha.repeat(40)}\n`);
      writeSrc(built);
      for (const [area, cases, heaps] of [
        [
          "copies",
          [
            ["p@4", "same"],
            ["q@512", "changed"],
            ["r@8", "same"],
            ["s@16", "same"],
          ],
          { "r@8": 3072 },
        ],
        [
          "area",
          [
            ["p@4", "same"],
            ["q@512", "changed"],
          ],
          {},
        ],
      ] as const) {
        mkdirSync(join(built, "tests", "families", area), { recursive: true });
        writeFileSync(
          join(built, "tests", "families", area, "g.mjs"),
          `export const cases = ${JSON.stringify(cases)};\nexport const heaps = ${JSON.stringify(heaps)};\n`,
        );
      }
      return built;
    };
    const base = tree("base", "1");
    const head = tree("head", "4");
    const area = (name: string) => join(base, "tests", "families", name);
    const at = (...parts: string[]) => join(directory, ...parts);
    const run = (...args: string[]) => spawnSync(process.execPath, args, { encoding: "utf8" });
    const sources = (result: { stdout: string }) => {
      const total = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
      return [total.sources, total.differences];
    };
    // the capped store: copies in its 64 shards (where a baseline first plans it) but its 28 heap shards, which a
    // capped store refuses
    mkdirSync(at("capped"));
    for (let shard = 0; shard < 36; shard += 1) {
      const stored = run(
        runner,
        area("copies"),
        base,
        "--store",
        at("capped"),
        "--shard",
        `${shard}/64`,
        "--capped",
      );
      assert.equal(stored.status, 0, stored.stderr);
    }
    const apart = run(
      runner,
      area("copies"),
      base,
      "--store",
      at("capped"),
      "--shard",
      "40/64",
      "--capped",
    );
    assert.equal(apart.status, 2);
    assert.match(apart.stderr, /shard 40\/64 of copies is apart in a capped store/u);
    // (a capped comparison of it too: it would run none of its sources)
    const apartRun = run(
      runner,
      area("copies"),
      head,
      "--baseline",
      at("capped", SRC, "copies"),
      "--shard",
      "40/64",
      "--capped",
    );
    assert.equal(apartRun.status, 2);
    assert.match(apartRun.stderr, /shard 40\/64 of copies is apart in a capped store/u);
    for (const shard of [0, 1])
      assert.equal(
        run(
          runner,
          area("area"),
          base,
          "--store",
          at("capped"),
          "--shard",
          `${shard}/2`,
          "--capped",
        ).status,
        0,
      );
    assert.equal(run(baselines, "compiled", base, at("capped")).status, 0);
    const manifest = readFileSync(at("capped", SRC, "MANIFEST"), "utf8").split("\n");
    assert.equal(manifest[5], "capped 256");
    assert.match(
      readFileSync(at("capped", SRC, "copies", "PLAN"), "utf8"),
      /^cap 256\napart 36-63\nshard 0 1 [0-9a-f]{64}\nshard 1 0 /mu,
    );
    // (a capped replay's plan: the store's shards, none of its apart ones, and only the sources a capped run runs)
    const planned = run(
      resolve("tests/families/plan.mjs"),
      base,
      head,
      "--out",
      at("plan.json"),
      "--baseline",
      SRC,
      "--capped",
      "--area",
      "copies=64",
      "--area",
      "area=2",
    );
    assert.equal(planned.status, 0, planned.stderr);
    const copies = JSON.parse(readFileSync(at("plan.json"), "utf8")).parts.find(
      ({ part }: { part: string }) => part === "copies",
    );
    assert.deepEqual(copies.scope, { maxSize: 256, capped: true });
    assert.equal(copies.slots.length, 36);
    assert.deepEqual(
      copies.places.map((place: string) => JSON.parse(place)[1]),
      ["p@4", "s@16"],
    );
    // a need for the full store never takes it; a capped need does
    const full = run(baselines, "status", at("capped"), SRC);
    assert.equal(full.status, 1);
    assert.match(full.stdout, /: capped at 256, not the full store$/mu);
    const capped = run(baselines, "status", at("capped"), SRC, "--capped");
    assert.equal(capped.status, 0, capped.stdout);
    assert.match(capped.stdout, /: complete, capped at 256 \(copies apart 36-63\): /u);
    // (neither kind goes into the other: a full store's run, or a full seed, into the capped one)
    const fullInto = run(runner, area("area"), base, "--store", at("capped"), "--shard", "0/2");
    assert.equal(fullInto.status, 2);
    assert.match(fullInto.stderr, /is a capped at 256 store, not a full one/u);
    mkdirSync(at("seed"));
    assert.equal(run(baselines, "seed", base, at("seed")).status, 0);
    const seeded = run(baselines, "import", at("capped"), at("seed"));
    assert.equal(seeded.status, 2);
    assert.match(
      seeded.stdout,
      /a capped at 256 store, \S+ a full one: neither goes into the other/u,
    );
    // (a capped run is against a store or into one, at its own cap)
    for (const refused of [
      [runner, area("area"), base, head, "--capped"],
      [
        runner,
        area("area"),
        head,
        "--baseline",
        at("capped", SRC, "area"),
        "--capped",
        "--full-sizes",
      ],
      [
        resolve("tests/families/plan.mjs"),
        base,
        head,
        "--out",
        at("p.json"),
        "--capped",
        "--area",
        "copies=64",
        "--area",
        "area=2",
      ],
    ])
      assert.equal(run(...refused).status, 2, refused.join(" "));
    // it serves a capped run, which runs none of its heap cases nor a size above 256; a run that would is refused
    const served = run(
      runner,
      area("copies"),
      head,
      "--baseline",
      at("capped", SRC, "copies"),
      "--capped",
      "--work",
      at("served.work.jsonl"),
    );
    assert.equal(served.status, 0, served.stderr);
    assert.deepEqual(sources(served), [2, 0]);
    // (each row names the runs the store answered, on which alone the daily read-out names a limit)
    assert.deepEqual(
      framedRecord(at("served.work.jsonl")).rows.map(
        (row: { answeredBefore?: string[] }) => row.answeredBefore?.length,
      ),
      [4, 4],
    );
    // (a run that is not capped is refused, whichever sources its shard holds, and stores nothing)
    mkdirSync(at("fresh"));
    for (const more of [[], ["--store", at("fresh")]])
      for (const shard of ["0/2", "1/2"]) {
        const uncapped = run(
          runner,
          area("area"),
          head,
          "--baseline",
          at("capped", SRC, "area"),
          "--full-sizes",
          "--shard",
          shard,
          ...more,
        );
        assert.equal(uncapped.status, 2, `${shard} ${more}`);
        assert.match(
          uncapped.stderr,
          /is capped at 256, not the full store: run against the full store/u,
        );
      }
    assert.deepEqual(readdirSync(at("fresh")), []);
    // (a store forged into another form, its PLAN's hash anew in its MANIFEST and shards: no reader takes it)
    const forged = (
      from: string,
      name: string,
      part: string,
      plan: (text: string) => string,
      manifest: (lines: string[]) => string[] = (lines) => lines,
    ) => {
      cpSync(at(from), at(name), { recursive: true });
      const sha = (text: string) => createHash("sha256").update(text).digest("hex");
      const file = at(name, SRC, part, "PLAN");
      const old = readFileSync(file, "utf8");
      writeFileSync(file, plan(old));
      const now = sha(plan(old));
      const listed = at(name, SRC, "MANIFEST");
      writeFileSync(
        listed,
        manifest(readFileSync(listed, "utf8").replace(sha(old), now).split("\n")).join("\n"),
      );
      for (const shard of readdirSync(at(name, SRC, part)).filter((f) => f.endsWith(".jsonl"))) {
        const lines = readFileSync(at(name, SRC, part, shard), "utf8")
          .trimEnd()
          .split("\n");
        const total = JSON.parse(lines.pop()!);
        total.total.plan = now;
        writeFileSync(
          at(name, SRC, part, shard),
          `${[...lines, JSON.stringify(total)].join("\n")}\n`,
        );
      }
      const status = run(baselines, "status", at(name), SRC, "--capped");
      assert.equal(status.status, 2, name);
      return status.stdout + status.stderr;
    };
    // (a capped one without its apart line, or with a source planned in an apart shard; its last kept shard stored as
    // its first apart one)
    assert.match(
      forged("capped", "unempty", "copies", (text) =>
        text.replace(/^shard 36 0 /mu, "shard 36 1 "),
      ),
      /its entry of shard 36 is missing or out of order/u,
    );
    assert.match(
      forged("capped", "unapart", "copies", (text) => text.replace("apart 36-63\n", "")),
      /is not one this tool writes: its line \d+ is not "apart 36-63"/u,
    );
    cpSync(at("capped"), at("moved"), { recursive: true });
    cpSync(
      at("moved", SRC, "copies", "35of64.runs.jsonl"),
      at("moved", SRC, "copies", "36of64.runs.jsonl"),
    );
    // (every reader refuses it, the comparison as status)
    for (const moved of [
      run(baselines, "status", at("moved"), SRC, "--capped"),
      run(runner, area("copies"), head, "--baseline", at("moved", SRC, "copies"), "--capped"),
    ]) {
      assert.equal(moved.status, 2);
      assert.match(
        moved.stdout + moved.stderr,
        /36of64\.runs\.jsonl is apart in a capped store, which stores none of it/u,
      );
    }
    // a full store serves a capped run too; the head's change at 512 differs in a full run alone
    mkdirSync(at("full"));
    for (const shard of [0, 1])
      assert.equal(
        run(runner, area("area"), base, "--store", at("full"), "--shard", `${shard}/2`).status,
        0,
      );
    const landing = run(
      runner,
      area("area"),
      head,
      "--baseline",
      at("full", SRC, "area"),
      "--capped",
    );
    assert.equal(landing.status, 0, landing.stderr);
    assert.deepEqual(sources(landing), [1, 0]);
    // (a full one with the capped kind's lines, its source above 256 kept)
    assert.match(
      forged(
        "full",
        "uncapped",
        "area",
        (text) => text.replace(/^shard 0 /mu, "cap 256\nshard 0 "),
        (lines) => [...lines.slice(0, 5), "capped 256", ...lines.slice(5)],
      ),
      /q@512: its size is above the store's cap 256/u,
    );
    // (a MANIFEST no tool writes: every reader refuses it, state as status and the comparison)
    cpSync(at("full"), at("zero"), { recursive: true });
    const listed = readFileSync(at("zero", SRC, "MANIFEST"), "utf8").split("\n");
    writeFileSync(
      at("zero", SRC, "MANIFEST"),
      [...listed.slice(0, 5), "capped 0256", ...listed.slice(5)].join("\n"),
    );
    for (const zero of [
      run(baselines, "state", base, at("zero"), "--read-only"),
      run(runner, area("area"), head, "--baseline", at("zero", SRC, "area"), "--capped"),
    ]) {
      assert.equal(zero.status, 2, zero.stdout);
      assert.match(zero.stdout + zero.stderr, /MANIFEST is not one this tool writes/u);
    }
    const daily = run(
      runner,
      area("area"),
      head,
      "--baseline",
      at("full", SRC, "area"),
      "--full-sizes",
    );
    // (its four modes)
    assert.deepEqual(sources(daily), [2, 4]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a capped store and a capped run leave out the runs the tree's daily-runs.json names, which a full store holds, as a capped replay's stall rerun does; a stored line naming one, or a capped run that runs one its store leaves out, is refused (#7282)", async () => {
  const { generatorsOf, sourcesKey } = await import(
    pathToFileURL(resolve("tests/families/sources.mjs")).href
  );
  const directory = mkdtempSync(join(tmpdir(), "families-runner-"));
  try {
    const stops = `export function stopSet() {
  return { passes: 1, restarts: 0, outcome: "complete", exhausted: null, record: "same" };
}
`;
    const tree = (name: string, sha: string, daily: unknown, g = "g.mjs", more = {}) => {
      const built = join(directory, name);
      mkdirSync(join(built, "dist", "tests", "helpers"), { recursive: true });
      writeFileSync(join(built, "package.json"), '{ "type": "module" }\n');
      writeFileSync(join(built, "package-lock.json"), "{}\n");
      writeLibrary(built, storable(false) + stops);
      writeFileSync(join(built, ".sha"), `${sha.repeat(40)}\n`);
      writeSrc(built);
      const families = join(built, "tests", "families");
      mkdirSync(join(families, "area"), { recursive: true });
      writeFileSync(
        join(families, "area", g),
        'export const sizes = [4, 16];\nexport const shapes = { q: () => "same" };\nexport const checks = ["publication", "stops"];\n',
      );
      writeFileSync(
        join(families, "area", "h.mjs"),
        'export const cases = [["s@8", "same"], ["t@4", "same"]];\n',
      );
      for (const [file, value] of Object.entries({ "daily-runs.json": daily, ...more }))
        if (value !== undefined) writeFileSync(join(families, file), JSON.stringify(value));
      return built;
    };
    const rows = (g = "g.mjs") => ({
      area: [
        [g, 16, "stops"],
        ["h.mjs", 8, "publication"],
      ],
    });
    const base = tree("base", "1", rows());
    const whole = tree("whole", "5", undefined);
    const area = (built: string) => join(built, "tests", "families", "area");
    const at = (...parts: string[]) => join(directory, ...parts);
    const run = (...args: string[]) => spawnSync(process.execPath, args, { encoding: "utf8" });
    const totalOf = (result: { stdout: string }) =>
      JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    const stored = (store: string) =>
      readFileSync(at(store, SRC, "area", "0of1.runs.jsonl"), "utf8")
        .trimEnd()
        .split("\n")
        .slice(0, -1)
        .map((line): { source: string; key: string; runs: Record<string, unknown> } =>
          JSON.parse(line),
        );
    const runsOf = (lines: ReturnType<typeof stored>) =>
      lines.map(({ source, runs }) => [source, Object.keys(runs).length]);
    for (const [store, more] of [
      ["capped", ["--capped"]],
      ["full", []],
    ] as const) {
      mkdirSync(at(store));
      const made = run(runner, area(base), base, "--store", at(store), "--shard", "0/1", ...more);
      assert.equal(made.status, 0, made.stderr);
    }
    // (capped: q@16 without its stops, s@8 not at all, each omitted run named in the PLAN; the full store holds both)
    assert.match(
      readFileSync(at("capped", SRC, "area", "PLAN"), "utf8"),
      /^cap 256\nomit \["g\.mjs",16,"stops"\]\nomit \["h\.mjs",8,"publication"\]\nshard 0 3 /mu,
    );
    assert.deepEqual(runsOf(stored("capped")), [
      ["q@4", 16],
      ["q@16", 4],
      ["t@4", 4],
    ]);
    assert.deepEqual(runsOf(stored("full")), [
      ["q@4", 16],
      ["q@16", 16],
      ["s@8", 4],
      ["t@4", 4],
    ]);
    // the plan names each omitted run in its comparison, and a capped run against the store runs its plan
    const planned = run(
      resolve("tests/families/plan.mjs"),
      base,
      base,
      "--out",
      at("plan.json"),
      "--baseline",
      SRC,
      "--capped",
      "--area",
      "area=1",
    );
    assert.equal(planned.status, 0, planned.stderr);
    const [part] = JSON.parse(readFileSync(at("plan.json"), "utf8")).parts;
    assert.deepEqual(part.comparison.daily, [
      { generator: "g.mjs", size: 16, check: "stops", sources: 1 },
      { generator: "h.mjs", size: 8, check: "publication", sources: 1 },
    ]);
    assert.deepEqual(
      part.places.map((place: string) => JSON.parse(place)[1]),
      ["q@4", "q@16", "t@4"],
    );
    const served = run(
      runner,
      area(base),
      base,
      "--baseline",
      at("capped", SRC, "area"),
      "--capped",
      "--plan",
      at("plan.json"),
    );
    assert.equal(served.status, 0, served.stderr);
    const total = totalOf(served);
    assert.deepEqual([total.sources, total.runs, total.uncompared], [3, 24, 0]);
    // (its rows read at every size whatever --sizes selects; a renamed generator, its sources kept, keeps its rows)
    const sized = run(
      runner,
      area(base),
      base,
      "--baseline",
      at("capped", SRC, "area"),
      "--capped",
      "--sizes",
      "4",
    );
    assert.equal(sized.status, 0, sized.stderr);
    assert.deepEqual([totalOf(sized).sources, totalOf(sized).uncompared], [2, 0]);
    const [g] = (await generatorsOf(area(base))).filter(
      ({ name }: { name: string }) => name === "g.mjs",
    );
    const renamed = tree("renamed", "6", rows("n.mjs"), "n.mjs", {
      "renamed.json": { area: { "g.mjs": { id: "n.mjs", sources: sourcesKey(g.sources) } } },
    });
    const kept = run(
      runner,
      area(renamed),
      renamed,
      "--baseline",
      at("capped", SRC, "area"),
      "--capped",
    );
    assert.equal(kept.status, 0, kept.stderr);
    assert.deepEqual([totalOf(kept).sources, totalOf(kept).uncompared], [3, 0]);
    // a capped run that leaves out none of them runs q@16's stops, which the capped store does not hold
    const owed = run(
      runner,
      area(whole),
      whole,
      "--baseline",
      at("capped", SRC, "area"),
      "--capped",
    );
    assert.equal(owed.status, 2);
    assert.match(
      owed.stderr,
      /leaves g\.mjs 16 stops to the daily comparison, which this run runs: run against a store that holds it/u,
    );
    // a capped replay's stall rerun (`stalls.mjs rerun`, two trees) leaves what the replay left, and runs no source it
    // left whole
    const index = (file: string, source: string, configuration?: unknown) => {
      const { key } = stored("full").find((line) => line.source === source)!;
      const generator = source.startsWith("q") ? "g.mjs" : "h.mjs";
      writeFileSync(
        at(file),
        JSON.stringify({
          entries: [{ area: area(base), generator, source, key }],
          configurations: { area: configuration },
          // (the index of a capped replay whose plan ran whole, as `stalls.mjs --index --plan` writes it)
          plan: {
            digest: "0".repeat(64),
            coverage: { area: "complete" },
            scopes: [["area", { maxSize: 256, capped: true }]],
          },
        }),
      );
      return at(file);
    };
    const left = run(runner, area(base), base, base, "--only", index("s.json", "s@8"), "--capped");
    assert.equal(left.status, 2);
    assert.match(left.stderr, /--only names sources the area does not hold/u);
    const alone = run(
      runner,
      area(base),
      base,
      base,
      "--only",
      index("q.json", "q@16"),
      "--capped",
      "--work",
      at("alone.work.jsonl"),
    );
    assert.equal(alone.status, 0, alone.stderr);
    const { configuration } = framedRecord(at("alone.work.jsonl")).header;
    const rerun = run(
      stalls,
      "rerun",
      index("index.json", "q@16", configuration),
      base,
      base,
      at("again"),
    );
    assert.equal(rerun.status, 0, rerun.stderr);
    const again = framedRecord(at("again", "area.work.jsonl"));
    assert.deepEqual(
      [
        again.rows.map(({ runs }: { runs: unknown[] }) => runs.length),
        again.header.configuration.daily,
      ],
      [[4], part.comparison.daily],
    );
    // (a capped store's line naming a run its PLAN leaves out, as ended, at the safety net or cut by a stall: in its
    // place, the shard's hash and counts anew)
    const forged = (name: string, edit: (line: Record<string, unknown>) => void) => {
      cpSync(at("capped"), at(name), { recursive: true });
      const file = at(name, SRC, "area", "0of1.runs.jsonl");
      const lines = readFileSync(file, "utf8").trimEnd().split("\n");
      const end = JSON.parse(lines.pop()!);
      const line = JSON.parse(lines[1]!);
      edit(line);
      lines[1] = JSON.stringify(line);
      if (line.uncharged !== undefined) end.total.uncharged += 1;
      if (line.stalled !== undefined) end.total.stalled += 1;
      const body = `${lines.join("\n")}\n`;
      end.total.lines = createHash("sha256").update(body).digest("hex");
      writeFileSync(file, `${body}${JSON.stringify(end)}\n`);
      const status = run(baselines, "status", at(name), SRC, "--capped");
      assert.equal(status.status, 2, status.stdout);
      return status.stdout + status.stderr;
    };
    const full = stored("full").find(({ source }) => source === "q@16")!;
    assert.match(
      forged("ended", (line) => Object.assign(line, { runs: full.runs })),
      /g\.mjs q@16: its run src-on stops natural is one its PLAN leaves to the daily comparison/u,
    );
    assert.match(
      forged("netted", (line) => Object.assign(line, { uncharged: "src-on stops 16" })),
      /g\.mjs q@16: its run src-on stops 16 is one its PLAN leaves to the daily comparison/u,
    );
    assert.match(
      forged("cut", (line) =>
        Object.assign(line, {
          stalled: "units",
          cut: { run: "src-on stops 16", work: 2 ** 40, allowance: 16 },
        }),
      ),
      /g\.mjs q@16: its run src-on stops 16 is one its PLAN leaves to the daily comparison/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
