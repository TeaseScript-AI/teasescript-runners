import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { deflateSync } from "node:zlib";
import {
  APPROVED,
  changedRows,
  inputKey,
  listAt,
  mayChangePictures,
  screensLine,
  splitName,
  touchesApproved,
} from "./approved.mjs";
import { alike, differences, pixelHash, readPng, writePng } from "./png.mjs";
import {
  PICTURES_COMMAND,
  compareRun,
  gitIn,
  jobOf,
  landingPage,
  mergedTree,
  outstanding,
  picturesIn,
  readResult,
  recordRows,
  runToRecord,
  setRows,
} from "./screens.mjs";

const TEMP = mkdtempSync(join(tmpdir(), "screens-"));
after(() => rmSync(TEMP, { recursive: true, force: true }));
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Builder",
  GIT_AUTHOR_EMAIL: "builder@test",
  GIT_COMMITTER_NAME: "Builder",
  GIT_COMMITTER_EMAIL: "builder@test",
};
const sh = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

/** A 2 × 1 picture: its left pixel `left`, its right one white. */
const picture = (left) => ({
  width: 2,
  height: 1,
  rgba: Buffer.from([...left, 255, 255, 255, 255, 255]),
});

test("a picture shows the same screen with every pixel at most 4 off, or a few further off, and another with a faint line", () => {
  // a grey picture of 100 × 10 whose first `count` pixels are lighter by `off`
  const lighter = (off, count = 1000) => {
    const rgba = Buffer.alloc(4000, 100);
    for (let i = 0; i < count * 4; i++) if (i % 4 !== 3) rgba[i] += off;
    return { width: 100, height: 10, rgba };
  };
  const same = (off, count) => alike(lighter(0), lighter(off, count));
  assert.deepEqual([same(4), same(5), same(8, 64), same(8, 65)], [true, false, true, false]);
  // (one pixel over the most, and a line one pixel high over the whole width)
  assert.deepEqual([same(9, 1), same(10, 100)], [false, false]);
});

test("the pixels of a PNG file are read under each of its five line filters", () => {
  // 2 × 5 RGB, line N filtered with type N; under the last line's right pixel the Paeth predictor takes the left one
  const rows = [
    [10, 20, 30, 40, 60, 80],
    [5, 15, 25, 35, 45, 55],
    [200, 100, 0, 50, 150, 250],
    [100, 100, 100, 100, 100, 100],
    [50, 60, 70, 80, 90, 100],
  ];
  const lines = [];
  let above = [0, 0, 0, 0, 0, 0];
  // the Paeth predictor, as the PNG specification defines it
  const paeth = (a, b, c) => {
    const [pa, pb, pc] = [a, b, c].map((x) => Math.abs(a + b - c - x));
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (const [type, pixels] of rows.entries()) {
    const filtered = pixels.map((value, i) => {
      const left = i >= 3 ? pixels[i - 3] : 0;
      const corner = i >= 3 ? above[i - 3] : 0;
      const add = [0, left, above[i], (left + above[i]) >> 1, paeth(left, above[i], corner)][type];
      return (value - add) & 255;
    });
    lines.push(type, ...filtered);
    above = pixels;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(5, 4);
  header.set([8, 2, 0, 0, 0], 8);
  // the reader checks no chunk's CRC, so zeros stand for them here
  const chunk = (type, body) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return Buffer.concat([length, Buffer.from(type), body, Buffer.alloc(4)]);
  };
  const file = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(lines))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const read = readPng(file);
  const opaque = (row) => [...row.slice(0, 3), 255, ...row.slice(3), 255];
  assert.deepEqual([...read.rgba], rows.flatMap(opaque));
  assert.equal(pixelHash(readPng(writePng(read))), pixelHash(read));
});

test("the differences mark each differing pixel and the box around them, and none for the same pixels", () => {
  const same = differences(picture([0, 0, 0, 255]), picture([0, 0, 0, 255]));
  assert.deepEqual([same.count, same.box], [0, null]);
  const other = differences(picture([0, 0, 0, 255]), picture([255, 255, 255, 255]));
  assert.deepEqual([other.count, other.box], [1, { left: 0, top: 0, right: 0, bottom: 0 }]);
  assert.deepEqual([...other.picture.rgba.subarray(0, 4)], [255, 127, 255, 255]);
});

test("a line names the head at a line's start in either form; another head or a line in a sentence is none", () => {
  const head = "0123456789abcdef0123456789abcdef01234567";
  const repair = "Screens: visibly broken on main, repaired at";
  assert.equal(screensLine(`${repair} 0123456789ab`, head), "repair");
  assert.equal(screensLine("**Owner decision:** screens approved at 01234567.", head), "owner");
  assert.equal(screensLine("Owner decision: screens approved at `0123456789ab`.", head), "owner");
  assert.equal(screensLine("`Owner decision: screens approved at 0123456789ab`", head), undefined);
  assert.equal(screensLine(`${repair} 01234568`, head), undefined);
  assert.equal(screensLine(`${repair} 0123456`, head), undefined);
  // (the coordinator's line until 2026-12-23)
  assert.equal(screensLine("Screens: small, pairs after landing at 0123456789ab", head), undefined);
  assert.equal(
    screensLine("He said Owner decision: screens approved at 0123456789ab", head),
    undefined,
  );
  assert.equal(screensLine(`Not yet: ${repair} 0123456789ab`, head), undefined);
  // (the coordinator's for a pictured script's spelling gives the address of the owner's decision, which it needs)
  const at = "http://forge.test/owner/repo/pulls/1#issuecomment-2";
  const spelled = (by, sha = "0123456789ab") =>
    screensLine(`Screens: script text only, by ${by}, at ${sha}`, head);
  assert.equal(spelled(at), at);
  assert.equal(
    spelled("http://forge.test/owner/repo/issues/3"),
    "http://forge.test/owner/repo/issues/3",
  );
  for (const by of ["the owner", "http://forge.test/owner/repo/pulls/1"])
    assert.equal(spelled(by), undefined, by);
  assert.equal(spelled(at, "01234568"), undefined);
});

test("a picture touches an approved one where the commit's parent or main has it, so one that an earlier change of the landing removed is not new", () => {
  const [row, other] = [
    { hash: "a", approval: "x" },
    { hash: "b", approval: "x" },
  ];
  const main = new Map([["page-1x1", row]]);
  const removed = new Map();
  const restored = new Map([
    ["page-1x1", other],
    ["new-1x1", row],
  ]);
  assert.deepEqual(touchesApproved(changedRows(main, removed), main, main), ["page-1x1"]);
  const changed = changedRows(removed, restored);
  assert.deepEqual(changed, ["new-1x1", "page-1x1"]);
  assert.deepEqual(touchesApproved(changed, removed, main), ["page-1x1"]);
  // (the first set of a repository without one)
  assert.deepEqual(touchesApproved(changedRows(null, restored), null, null), []);
});

test("a change to documents, tests or other tools shows in no picture; one to the Playroom, its packages or the pictures does", () => {
  for (const path of [
    "docs/ui/X.md",
    "tests/runtime/a.test.ts",
    "tools/issues/forge.mjs",
    `${APPROVED}/start-page.tsv`,
  ])
    assert.equal(mayChangePictures(path), false, path);
  for (const path of [
    "player/vue/src/App.vue",
    "src/runtime/a.ts",
    "tests/fixtures/packages/broken/main.tease",
    "tools/player-pictures/journeys.mjs",
    "tools/player-smoke/server.mjs",
    "package.json",
    "something-new.json",
  ])
    assert.equal(mayChangePictures(path), true, path);
});

/** A picture of `width` × 1 pixels: its left pixel `left`, the rest white. */
const wide = (left, width) => ({
  width,
  height: 1,
  rgba: Buffer.from([...left, ...Array((width - 1) * 4).fill(255)]),
});

/**
 * A repository whose `main` has the approved set `set` makes of a-2x1, b-2x1 and b-3x1, and a head that changes the
 * Playroom, with its pictures in `out`: a and b-3x1 within rendering noise of main's, b-2x1 another, c-2x1 new.
 */
function repository() {
  const root = mkdtempSync(join(TEMP, "repo-"));
  sh(root, "init", "-q", "-b", "main");
  const store = { folder: join(root, ".store"), url: "http://pictures.test" };
  // a whole pictures.mjs output folder of the pictures `lefts` gives, by name
  const pictured = (folder, lefts) => {
    const out = join(root, folder);
    mkdirSync(out);
    for (const [name, left] of Object.entries(lefts))
      writeFileSync(join(out, `${name}.png`), writePng(wide(left, Number(name.at(-3)))));
    const outcomes = Object.keys(lefts).map((name) => ({
      ...splitName(name),
      outcome: "pictured",
    }));
    const expected = Object.keys(lefts);
    writeFileSync(
      join(out, "pictures.json"),
      JSON.stringify({ browser: "chromium 1", expected, whole: true, outcomes }),
    );
    return out;
  };
  const grey = (value) => [value, value, value, 255];
  const base = pictured(".main", { "a-2x1": grey(1), "b-2x1": grey(2), "b-3x1": grey(5) });
  assert.equal(setRows(root, picturesIn(base).files, "http://approved/1", store), 2);
  writeFileSync(join(root, ".gitignore"), ".store\n.main\n.out\n");
  sh(root, "add", ".");
  sh(root, "commit", "-q", "-m", "Start");
  const main = sh(root, "rev-parse", "HEAD");
  mkdirSync(join(root, "player"));
  writeFileSync(join(root, "player/b.css"), "b { color: red }\n");
  sh(root, "add", ".");
  sh(root, "commit", "-q", "-m", "Recolour b");
  const head = sh(root, "rev-parse", "HEAD");
  const out = pictured(".out", {
    "a-2x1": grey(4),
    "b-2x1": [99, 9, 9, 255],
    "b-3x1": grey(8),
    "c-2x1": grey(3),
  });
  return { root, store, out, main, head, git: gitIn(root), pictured };
}

test("a run's page shows what differs from main's set beyond rendering noise, once per job; what is left to record follows the rows judged, and recording changes only those rows", () => {
  const repo = repository();
  const first = compareRun({ ...repo, commit: repo.head, job: "job1", pull: 7 });
  assert.deepEqual(first.changed, { differ: ["b-2x1"], added: ["c-2x1"], gone: [], failed: [] });
  const page = join(repo.store.folder, "runs", "job1", "index.html");
  assert.match(readFileSync(page, "utf8"), /<h2>Changed: 1<\/h2>/u);
  assert.match(readFileSync(page, "utf8"), /<h2>New screens, not approved before: 1<\/h2>/u);
  assert.ok(existsSync(join(repo.store.folder, "runs", "job1", "diff", "b-2x1.png")));
  // a job's page is written once
  assert.deepEqual(compareRun({ ...repo, out: "/nowhere", commit: repo.head, job: "job1" }), first);
  const before = listAt(repo.git, "HEAD");
  // from a folder below the root too
  assert.deepEqual(listAt(gitIn(join(repo.root, "player")), "HEAD"), before);
  assert.equal(inputKey(gitIn(join(repo.root, "player")), "HEAD"), first.inputs);
  const left = outstanding(repo.store, first, before);
  assert.deepEqual(left, { names: ["b-2x1", "c-2x1"], failed: [] });
  assert.deepEqual(
    recordRows(repo.root, left.names, first.pictures, before, "http://forge/pulls/7"),
    ["b", "c"],
  );
  const approved = (state) => readFileSync(join(repo.root, APPROVED, `${state}.tsv`), "utf8");
  assert.equal(
    approved("b"),
    `2x1\t${first.pictures["b-2x1"]}\thttp://forge/pulls/7\n${listAt(repo.git, repo.main).get("b-3x1").hash.replace(/^/u, "3x1\t")}\thttp://approved/1\n`,
  );
  sh(repo.root, "add", APPROVED);
  sh(repo.root, "commit", "-q", "-m", "Record b and c");
  // recording changes no picture input: the commit keeps the run's result
  assert.equal(readResult(repo.store, inputKey(repo.git, "HEAD")).job, "job1");
  assert.deepEqual(outstanding(repo.store, first, listAt(repo.git, "HEAD")).names, []);
  // the same pictures judged against main's rows again: b and c are left to record once more
  assert.deepEqual(outstanding(repo.store, first, listAt(repo.git, repo.main)).names, [
    "b-2x1",
    "c-2x1",
  ]);
});

test("a set cut short, or of part of the journeys or sizes, is no set", () => {
  const out = mkdtempSync(join(TEMP, "set-"));
  const pictures = (whole, outcomes) =>
    writeFileSync(
      join(out, "pictures.json"),
      JSON.stringify({ expected: ["a-2x1"], whole, outcomes }),
    );
  pictures(false, [{ state: "a", size: "2x1", outcome: "pictured" }]);
  assert.throws(() => picturesIn(out), /is no whole set of pictures \(cut short/u);
  pictures(true, []);
  assert.throws(() => picturesIn(out), /no outcome for a-2x1/u);
});

test("a run's pictures record a head only where its merge with the run's main has the picture inputs pictured", () => {
  const repo = repository();
  // main moves in a picture input; the run pictures the head merged with that main
  sh(repo.root, "checkout", "-q", "-b", "next", repo.main);
  mkdirSync(join(repo.root, "player"), { recursive: true });
  writeFileSync(join(repo.root, "player/a.css"), "a { color: blue }\n");
  sh(repo.root, "add", ".");
  sh(repo.root, "commit", "-q", "-m", "Main moves");
  const main = sh(repo.root, "rev-parse", "HEAD");
  const commit = sh(
    repo.root,
    "commit-tree",
    mergedTree(repo.git, main, repo.head),
    "-p",
    main,
    "-m",
    "Pictures",
  );
  compareRun({ ...repo, main, commit, head: repo.head, job: "job2" });
  assert.equal(runToRecord(repo.git, repo.store, repo.head).result.job, "job2");
  // another head on that main, with the head's picture inputs of its own: its merge lacks main's move
  sh(repo.root, "rm", "-q", "player/a.css");
  mkdirSync(join(repo.root, "player"), { recursive: true });
  writeFileSync(join(repo.root, "player/b.css"), "b { color: red }\n");
  sh(repo.root, "add", ".");
  sh(repo.root, "commit", "-q", "-m", "Undo the move, recolour b");
  const other = sh(repo.root, "rev-parse", "HEAD");
  assert.equal(inputKey(repo.git, other), inputKey(repo.git, repo.head));
  assert.throws(
    () => runToRecord(repo.git, repo.store, other),
    /run job2 pictured \w+ on main \w+, whose merge's picture inputs are not those of \w+ merged with it/u,
  );
});

test("a queue job is a run to compare only where it pictured one commit: its checkout, or the commit its patch is", () => {
  const listed = join(TEMP, "job.json");
  const queue = join(TEMP, "sx-job");
  writeFileSync(queue, `#!/bin/sh\ncat '${listed}'\n`, { mode: 0o755 });
  const [main, commit] = ["a".repeat(40), "b".repeat(40)];
  const status = (fields) =>
    writeFileSync(
      listed,
      JSON.stringify([
        { id: "j1", state: "done", checkouts: { "": main }, command: PICTURES_COMMAND, ...fields },
      ]),
    );
  const env = { ...process.env, SX_JOB: queue };
  status({
    patch_from_commit: { "": commit },
    patches: { "": "patch-main.diff" },
    merged_with: {},
  });
  assert.deepEqual([jobOf("j1", env).main, jobOf("j1", env).commit], [main, commit]);
  for (const own of [
    { patches: { "": "mine.diff" } },
    { merged_with: { "": commit } },
    { worktree_onto: { "": { worktree: "/w/x", head: commit } } },
  ]) {
    status(own);
    assert.throws(
      () => jobOf("j1", env),
      /pictured a patch, a merge or a worktree's changes \(--worktree-onto\)/u,
    );
  }
});

test("compare reads the head and main from its queue job, and takes neither as an option", () => {
  for (const option of ["--head", "--main"]) {
    const ran = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "screens.mjs"), "compare", "--job", "j1", option, "a".repeat(40)],
      { encoding: "utf8", env: { ...process.env, SX_JOB: "/nonexistent/sx-job" } },
    );
    assert.deepEqual(
      [ran.status, ran.stderr],
      [
        2,
        "screens: compare reads the head and main from the queue job: it takes no --head or --main\n",
      ],
    );
  }
});

test("a landing's page shows what lands against the set of the main it lands on, whichever set a run was compared with", () => {
  const folder = mkdtempSync(join(TEMP, "pairs-"));
  const store = { folder, url: "http://pictures.test" };
  const grey = (value) => ({ width: 1, height: 1, rgba: Buffer.from([value, value, value, 255]) });
  mkdirSync(join(folder, "pictures"));
  for (const value of [10, 20])
    writeFileSync(join(folder, "pictures", `${pixelHash(grey(value))}.png`), writePng(grey(value)));
  const name = "start-page-360x667";
  const result = { job: "job1", inputs: "i".repeat(64), pictures: { [name]: pixelHash(grey(20)) } };
  const set = (value) => new Map([[name, { hash: pixelHash(grey(value)), approval: "x" }]]);
  // an earlier main that approved the new picture already: nothing to show
  const earlier = landingPage(store, result, set(20), "a".repeat(40));
  const now = landingPage(store, result, set(10), "b".repeat(40));
  assert.notEqual(now.page, earlier.page);
  const shown = readFileSync(join(folder, now.page.slice(store.url.length), "index.html"), "utf8");
  for (const value of [10, 20]) assert.ok(shown.includes(`pictures/${pixelHash(grey(value))}.png`));
  assert.doesNotMatch(
    readFileSync(join(folder, earlier.page.slice(store.url.length), "index.html"), "utf8"),
    /<h2>Changed/u,
  );
});
test("run submits a head's pictures ahead of other work under a campaign of its own; where they have not ended by its wait's bound, it and compare exit 3 with the command that goes on", () => {
  const [queue, calls] = [join(TEMP, "sx-job-waits"), join(TEMP, "calls")];
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: import.meta.dirname,
    encoding: "utf8",
  }).trim();
  const job = JSON.stringify([
    // (as the queue gives a job that has not ended)
    {
      id: "j1",
      state: "pending",
      result_dir: null,
      checkouts: { "": head },
      command: PICTURES_COMMAND,
    },
  ]);
  writeFileSync(
    queue,
    `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$1" in\n  submit) echo j1 ;;\n  wait) exit 3 ;;\n  status) echo '${job}' ;;\nesac\n`,
    { mode: 0o755 },
  );
  const identity = { GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@test" };
  const env = { ...process.env, SX_JOB: queue, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@test" };
  const screens = (...args) =>
    spawnSync(process.execPath, [join(import.meta.dirname, "screens.mjs"), ...args], {
      encoding: "utf8",
      env: { ...env, ...identity },
    });
  const goOn =
    "\nsx-job wait j1 --max 50m; node tools/player-pictures/screens.mjs compare --job j1";
  const ran = screens("run", "--head", head, "--main", head, "--owner", "o");
  assert.deepEqual([ran.status, ran.stderr], [3, ""]);
  assert.match(ran.stdout, /^queue job j1 has not ended \(pending\)\. That is no failure/mu);
  assert.ok(ran.stdout.endsWith(`${goOn}\n`), ran.stdout);
  const name = `screens-${head.slice(0, 12)}`;
  assert.ok(
    readFileSync(calls, "utf8").startsWith(
      `submit --host desktop --owner o --campaign ${name} --name ${name} --timeout 45m --for review `,
    ),
  );
  const again = screens("compare", "--job", "j1", "--pull", "7", "--approved", "HEAD^{tree}");
  assert.deepEqual([again.status, again.stderr], [3, ""]);
  assert.ok(again.stdout.endsWith(`${goOn} --pull 7 --approved 'HEAD^{tree}'\n`), again.stdout);
});
