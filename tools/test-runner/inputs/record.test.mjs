import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fitting, recorderEnvironment, recordOf, testEnvironment } from "./record.mjs";

const linux = { skip: process.platform !== "linux" };

/** Each test file by its name: its code, and why it gets no record, where it gets none. */
const TESTS = {
  reads: ['fs.readFileSync("data/a.txt"); fs.existsSync("data/none.txt");'],
  imports: ['await import("../../lib.js");'],
  lists: ['fs.readdirSync("data", { withFileTypes: true });'],
  size: ['fs.statSync("data/size.txt").size;'],
  link: ['fs.readlinkSync("link");'],
  through: ['fs.readFileSync("alias/../m");'],
  // (a link on the way, or in the place of a file or a folder, may lead elsewhere the next time)
  way: ['fs.readFileSync("alias/x");'],
  current: ['fs.readFileSync("current");'],
  listing: ['fs.readdirSync("alias");'],
  real: ['fs.realpathSync.native("dir/sub/x");'],
  folder: ['process.chdir("gone-into");'],
  // (a child keeps the recorder in an environment of the test's own, and so does a worker)
  child: [
    'cp.spawnSync(process.execPath, ["-e", "fs.readFileSync(\\"data/b.txt\\")"], { env: {} });',
  ],
  worker: [
    'await new Promise((end) => new Worker("require(\\"fs\\").readFileSync(\\"data/c.txt\\")", { eval: true }).on("exit", end));',
  ],
  // (its own files outside the checkout are no inputs, but what a link in them leads to is one)
  own: [
    'const own = fs.mkdtempSync(os.tmpdir() + "/own-"); fs.symlinkSync(process.cwd() + "/data", own + "/d"); fs.existsSync(own + "/d/d.txt"); fs.rmSync(own, { recursive: true });',
  ],
  modules: ['fs.readFileSync("data/node_modules/m.js");'],
  fails: ['throw new Error("wanted");', "failed"],
  writes: [
    'fs.writeFileSync("dir/new.txt", ""); fs.rmSync("dir/new.txt");',
    /^it changed dir\/new\.txt in the checkout$/u,
  ],
  asks: [
    'await new Promise((end) => net.connect(9, "192.0.2.1").on("error", end).setTimeout(20, function () { end(this.destroy()); }));',
    /^it asked 192\.0\.2\.1$/u,
  ],
  sends: [
    'await new Promise((end) => { const s = dgram.createSocket("udp4"); s.send("x", 9, "192.0.2.1", () => end(s.close())); });',
    /^it asked 192\.0\.2\.1$/u,
  ],
  program: ['cp.spawnSync("/bin/cat", ["data/a.txt"]);', /^it started \S*\/cat$/u],
  absent: ['cp.spawnSync("/no/such/program");', /did not (?:see )?begin/u],
  machine: ['fs.readFileSync("/proc/filesystems");', /^it read \/proc\/filesystems$/u],
  network: ['fs.existsSync("/etc/resolv.conf");', /^it read \/etc\/resolv\.conf$/u],
  running: ['fs.existsSync("/run/own.conf");', /^it read \/run\/own\.conf$/u],
  // (what it read is no longer there to hash)
  overtaken: ['fs.readFileSync("late.txt");', /late\.txt changed during the run$/u],
};
const HEAD = `import { test } from "node:test"; import fs from "node:fs"; import os from "node:os";
import cp from "node:child_process"; import net from "node:net"; import dgram from "node:dgram"; import { Worker } from "node:worker_threads";
`;

/** A small checkout holding `TESTS`, with `write` to change it, removed when `t` ends. */
function checkout(t) {
  // (the temporary folder holds it, yet it is no test's own)
  const root = realpathSync(mkdtempSync(join(tmpdir(), "test-inputs-tree-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  write("package.json", '{"type":"module"}');
  write("lib.js", "export const x = 1;");
  for (const name of ["a.txt", "b.txt", "c.txt", "d.txt", "size.txt", "node_modules/m.js"])
    write(`data/${name}`, "1");
  for (const name of ["pnpm-lock.yaml", "late.txt", "m", "pointed", "gone-into/x"])
    write(name, "1");
  for (const name of ["dir/m", "dir/sub/x", "dir/other/x"]) write(name, "1");
  symlinkSync("pointed", join(root, "current"));
  symlinkSync("dir/sub", join(root, "alias"));
  symlinkSync("lib.js", join(root, "link"));
  for (const [name, [code]] of Object.entries(TESTS))
    write(`dist/tests/${name}.test.js`, `${HEAD}test("t", async () => { ${code} });`);
  return { root, write };
}

const env = { PATH: process.env.PATH, HOME: process.env.HOME };
const run = (root, recorder, name, more = {}) =>
  spawnSync(process.execPath, [`dist/tests/${name}.test.js`], {
    cwd: root,
    env: { ...env, ...more, ...recorder },
    encoding: "utf8",
  });

test("a test file fits a tree only while everything it took in is the same there", linux, (t) => {
  const { root, write } = checkout(t);
  const recorder = recorderEnvironment();
  const passed = Object.keys(TESTS).filter((name) => run(root, recorder, name).status === 0);
  assert.deepEqual(
    Object.keys(TESTS).filter((name) => !passed.includes(name)),
    ["fails"],
  );
  writeFileSync(join(root, "late.txt"), "2");
  const names = passed.map((name) => `${name}.test.js`);
  const record = recordOf(recorder.INPUTS_TO, new Set(names), { root, env });
  for (const [name, [, why]] of Object.entries(TESTS))
    if (why === undefined) assert.equal(record.unclear[`${name}.test.js`], undefined, name);
    else if (why !== "failed") assert.match(record.unclear[`${name}.test.js`] ?? "", why, name);

  const all = names.filter((name) => name in record.tests).map((name) => name.split(".")[0]);
  const fits = (given = env) =>
    fitting(record, names, { root, env: given }).fits.map((name) => name.split(".")[0]);
  assert.deepEqual(fits(), all);
  assert.equal(all.length, 15);

  const path = (name) => join(root, name);
  const again = mkdtempSync(join(tmpdir(), "test-inputs-start-"));
  t.after(() => rmSync(again, { recursive: true, force: true }));
  cpSync(root, again, { recursive: true, verbatimSymlinks: true });
  for (const [what, change, changed] of [
    ["a file read", () => write("data/a.txt", "2"), ["reads"]],
    ["its mode", () => chmodSync(path("data/a.txt"), 0o600), ["reads"]],
    ["a module imported", () => write("lib.js", "export const x = 2;"), ["imports", "link"]],
    ["the size alone", () => write("data/size.txt", "11"), ["size"]],
    ["a file made that was looked for", () => write("data/none.txt", ""), ["reads", "lists"]],
    [
      "a link in a file's place",
      () => {
        rmSync(path("data/size.txt"));
        symlinkSync("a.txt", path("data/size.txt"));
      },
      ["lists", "size"],
    ],
    [
      "a link's text",
      () => {
        rmSync(path("link"));
        symlinkSync("./lib.js", path("link"));
      },
      ["link"],
    ],
    ["the file `alias/..` leads to", () => write("dir/m", "2"), ["through"]],
    [
      "where a link leads, all it led to being as it was",
      () => {
        for (const [name, to] of [
          ["alias", "dir/other"],
          ["current", "m"],
        ]) {
          rmSync(path(name));
          symlinkSync(to, path(name));
        }
      },
      ["through", "way", "current", "listing"],
    ],
    ["another of that name", () => write("m", "2"), []],
    [
      "a folder on the way that a link to one like it replaces",
      () => {
        renameSync(path("dir/sub"), path("dir/moved"));
        symlinkSync("moved", path("dir/sub"));
      },
      ["real"],
    ],
    ["a folder gone into", () => rmSync(path("gone-into"), { recursive: true }), ["folder"]],
    ["what a child reads", () => write("data/b.txt", "2"), ["child"]],
    ["what a worker reads", () => write("data/c.txt", "2"), ["worker"]],
    ["what a test's own link leads to", () => write("data/d.txt", "2"), ["own"]],
    ["a fixture's node_modules", () => write("data/node_modules/m.js", "2"), ["modules"]],
    ["the test file itself", () => write("dist/tests/size.test.js", ""), ["size"]],
    ["the lockfile", () => write("pnpm-lock.yaml", "2"), all],
    ["a file nobody reads", () => write("docs/other.md", ""), []],
  ]) {
    change();
    assert.deepEqual(
      fits(),
      all.filter((name) => !changed.includes(name)),
      what,
    );
    rmSync(root, { recursive: true });
    cpSync(again, root, { recursive: true, verbatimSymlinks: true });
    assert.deepEqual(fits(), all, `${what}, changed back`);
  }
  assert.deepEqual(fits({ ...env, MORE: "1" }), [], "another environment");

  for (const runs of [
    [],
    [[1, 0]],
    [-1],
    [[0, 1e6]],
    [[0, 1, 2]],
    "0",
    undefined,
    record.tests["size.test.js"].slice(1),
  ])
    assert.deepEqual(
      fitting({ ...record, tests: { "size.test.js": runs } }, names, { root, env }).fits,
      [],
      `a record of ${JSON.stringify(runs)}`,
    );
});

test("the shards of one run compare, whatever GitHub calls their jobs", linux, (t) => {
  const { root } = checkout(t);
  const shard = (job, record) => {
    const given = testEnvironment({
      ...env,
      JOB: job,
      RECORD: record,
      JOB_OUT: job,
      GITHUB_RUN_ID: record,
      HCA_CLOUD_PROVIDER: job,
    });
    const recorder = recorderEnvironment();
    assert.equal(run(root, recorder, "reads", given).status, 0);
    return recordOf(recorder.INPUTS_TO, new Set(["reads.test.js"]), { root, env: given });
  };
  assert.deepEqual(shard("shard-1-of-4", ""), shard("shard-2-of-4", "0123abc"));
});

test("a job that gets fewer of the machine's cores for a while still compares", linux, () => {
  // (as our queue's load control does by a quota, which it sets anew while a job runs)
  const code = `import { fitting } from ${JSON.stringify(new URL("record.mjs", import.meta.url).href)};
console.log(fitting({ states: [["job machine", ""]], tests: {} }, []).shared);`;
  const machine = (command, ...given) =>
    execFileSync(command, [...given, "--input-type=module", "-e", code], { encoding: "utf8" });
  assert.equal(machine("taskset", "-c", "0", process.execPath), machine(process.execPath));
});

test(
  "a test file sees nothing of the recorder, and passes where its log cannot be kept",
  linux,
  (t) => {
    const { root, write } = checkout(t);
    write(
      "dist/tests/size.test.js",
      `${HEAD}const seen = () => Object.keys(process.env).join();
test("t", (t) => { t.assert.doesNotMatch(seen(), /LD_PRELOAD|INPUTS_/);
t.assert.equal(cp.spawnSync(process.execPath, ["-p", "Object.keys(process.env).length"], { env: {} }).stdout.toString(), "0\\n"); });`,
    );
    const recorder = recorderEnvironment();
    assert.equal(run(root, recorder, "size").status, 0, run(root, recorder, "size").stdout);
    rmSync(recorder.INPUTS_TO, { recursive: true });
    assert.equal(run(root, recorder, "size").status, 0);
  },
);

/** What Node takes from libc that names no file, starts no program and reaches no other machine, though it sounds so. */
const HARMLESS = new Set(
  `bind bind_textdomain_codeset bindtextdomain dladdr epoll_pwait fdopen fileno freeaddrinfo fstat fstatfs64 iconv_open
  openlog pthread_attr_setdetachstate pthread_mutexattr_destroy pthread_mutexattr_init pthread_mutexattr_settype recvfrom
  recvmmsg sem_destroy sem_init sem_post sem_timedwait sem_trywait sem_wait sendfile shmat shmdt tmpfile64
  closedir dirfd dl_iterate_phdr dlclose dlerror dlopen dlsym epoll_create1 epoll_ctl epoll_wait fchdir fchmod
  fchown fork fsetxattr ftruncate ftruncate64 futimens getgrgid_r getgrnam_r getgrouplist getgroups gethostname getpwnam
  getpwnam_r getpwuid_r inotify_init1 inotify_rm_watch mktime mmap mmap64 poll posix_spawn_file_actions_adddup2
  posix_spawn_file_actions_destroy posix_spawn_file_actions_init posix_spawnattr_destroy posix_spawnattr_init
  posix_spawnattr_setflags posix_spawnattr_setpgroup posix_spawnattr_setsigdefault pthread_rwlock_rdlock readdir readdir64
  recv recvmsg rewinddir send sendfile64 socket socketpair sync_file_range tmpfile __fxstat __fxstat64 __register_atfork
  __res_init endmntent getmntent_r hasmntopt __poll_chk __ppoll_chk __recv_chk __recvfrom_chk`.split(
    /\s+/u,
  ),
);
const SOUNDS =
  /exec|spawn|fork|clone|send|recv|socket|bind|connect|addrinfo|open|dir|stat|link|file|path|glob|mk|tmp|access|mount|inotify|poll|mmap|^dl|ftw|utim|chown|chmod|trunc|xattr|res_|getpw|getgr|gethost|getnet|shm|sem_|mq_|ptrace|syscall|system|rename|mnt|root/u;

test("the recorder covers each way Node has to a file, a program or another machine", linux, () => {
  const says = (command, ...given) =>
    execFileSync(command, given, { encoding: "utf8", maxBuffer: 2 ** 28 }).split("\n");
  // (the C++ library reaches files for it, by calls of its own to libc)
  const libraries = says("ldd", process.execPath).flatMap(
    (line) => /=> (\S+\/lib(?:stdc|gcc|atomic)\S*)/u.exec(line)?.[1] ?? [],
  );
  const taken = [process.execPath, ...libraries]
    .flatMap((path) => says("nm", "-D", path))
    .flatMap((line) => /^ +U ([^@\s]+)/u.exec(line)?.[1] ?? [])
    .filter((name) => !name.startsWith("_Z") && SOUNDS.test(name));
  const code = readFileSync(join(import.meta.dirname, "recorder.c"), "utf8");
  const covers = (name) =>
    new RegExp(`(?:^|[\\s*(])${name}(?:\\([a-z_]+ |, \\(|\\)$)`, "mu").test(code);
  assert.ok(taken.length > 60, `${taken.length} names`);
  assert.deepEqual(
    taken.filter((name) => !HARMLESS.has(name) && !covers(name)),
    [],
  );
});
