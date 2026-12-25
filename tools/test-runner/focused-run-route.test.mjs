import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import {
  checkChangedRoute,
  focusedRunEnvironment,
  focusedRunFor,
  handOff,
  heavyToolRoute,
  queuedLine,
  smokeRefusal,
  timeoutLeft,
  waitOptions,
} from "./focused-run-route.mjs";

/** A temporary folder holding a stand-in `focused-run` file, removed after `t`. */
function lxcFolder(t) {
  const folder = mkdtempSync(join(tmpdir(), "focused-run-route-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, "focused-run"), "");
  return { folder, command: join(folder, "focused-run") };
}

// (cgroup v2 lines of a run focused-run started, of the LXC's CI runner, and of an agent's shell)
const FOCUSED =
  "0::/user.slice/user-1000.slice/user@1000.service/focused.slice/agent-heavy-normal-1-2.scope\n";
const RUNNER = "0::/system.slice/forgejo-runner-gather.service\n";
const SHELL = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/t3.service\n";
// (what a caller can set, none of which keeps a run here; FOCUSED_RUN_INSIDE apart)
const SET = { SX_JOB: "7", FOCUSED_RUN_LOCAL: "1", FOCUSED_RUN_COMMAND: "/absent", CI: "true" };

test("check-changed on the LXC goes through focused-run, --quick too, whatever its caller sets, unless focused-run or the CI runner started it, by its cgroup; FOCUSED_RUN_INSIDE outside focused.slice refuses; any --help or -h prints its usage here", (t) => {
  const { folder, command } = lxcFolder(t);
  const route = (env, argv, cgroup = SHELL, at = command) =>
    checkChangedRoute(env, argv, at, cgroup);
  const handOff = { handOff: command };
  for (const argv of [[], ["--quick"], ["--quick", "--fix"], ["--quick", "--text", "--print-base"]])
    assert.deepEqual(route(SET, argv), handOff, JSON.stringify(argv));
  // (any --help or -h prints the usage here, beside other arguments too, whatever the caller sets, and with no
  // focused-run)
  for (const [env, argv, at] of [
    [SET, ["--help"], command],
    [SET, ["--quick", "--help", "--fix"], command],
    [{ FOCUSED_RUN_INSIDE: "1" }, ["--quick", "-h"], command],
    [{}, ["--help"], join(folder, "absent")],
  ])
    assert.deepEqual(route(env, argv, SHELL, at), { usage: true }, JSON.stringify([env, argv]));
  // (CI only where its cgroup agrees, and the cgroup alone is no marker)
  assert.deepEqual(route({ CI: "true" }, [], FOCUSED), handOff);
  assert.deepEqual(route({ CI: "false" }, [], RUNNER), handOff);
  assert.deepEqual(route({}, [], `${FOCUSED}${RUNNER}`), handOff);
  for (const [env, argv, cgroup, at] of [
    [{ FOCUSED_RUN_INSIDE: "1" }, ["--quick"], FOCUSED, command],
    [{ CI: "true" }, [], RUNNER, command],
    [{}, ["--print-base"], SHELL, command],
    [{}, ["--quick"], SHELL, join(folder, "absent")],
  ])
    assert.deepEqual(route(env, argv, cgroup, at), {}, JSON.stringify([env, argv, cgroup]));
  // (a run focused-run started that landed outside its slice, as under AGENT_HEAVY_CLASS=light, hands off no more)
  for (const cgroup of [SHELL, RUNNER])
    assert.deepEqual(route({ ...SET, FOCUSED_RUN_INSIDE: "1" }, ["--quick"], cgroup), {
      refusal: `check-changed: FOCUSED_RUN_INSIDE is set, but this process's cgroup (${cgroup.slice(3, -1)}) is not under focused-run's focused.slice; not run, nor handed to focused-run again, whose lane its caller may hold`,
    });
});

test("a heavy tool started directly on the LXC goes through focused-run; in its run, a queue job or CI's it runs there", (t) => {
  const { folder, command } = lxcFolder(t);
  assert.equal(heavyToolRoute({}, command, SHELL), command);
  assert.equal(heavyToolRoute({ CI: "true", FOCUSED_RUN_LOCAL: "1" }, command, SHELL), command);
  for (const [env, cgroup, at] of [
    [{ FOCUSED_RUN_INSIDE: "1" }, SHELL, command],
    [{ SX_JOB: "7" }, SHELL, command],
    [{ CI: "true" }, RUNNER, command],
    [{}, SHELL, join(folder, "absent")],
  ])
    assert.equal(heavyToolRoute(env, at, cgroup), undefined, JSON.stringify([env, cgroup]));
});

test("the browser smoke refuses on the LXC, naming the queue command, and runs where focused-run is absent", (t) => {
  const { folder, command } = lxcFolder(t);
  assert.match(
    smokeRefusal(command) ?? "",
    /^player-browser-smoke: on this host it runs only as a queue job: sx-job submit .* -- bash -c 'cd "\$SX_CHECKOUT" && node tools\/player-browser-smoke\.mjs'/u,
  );
  assert.equal(smokeRefusal(join(folder, "absent")), undefined);
});

test("a check focused-run refuses prints as its queue job on the LXC and in a job, whose output is read there, and plainly elsewhere", (t) => {
  const { folder, command } = lxcFolder(t);
  const absent = join(folder, "absent");
  const job = `sx-job submit --owner <you> --wait --worktree-onto abc -- bash -c 'cd "$SX_CHECKOUT" && node x.mjs'`;
  assert.equal(queuedLine("node x.mjs", "abc", {}, command), job);
  assert.equal(queuedLine("node x.mjs", "abc", { SX_JOB: "1" }, absent), job);
  assert.equal(queuedLine("node x.mjs", "abc", {}, absent), "node x.mjs");
  assert.equal(
    queuedLine("node x.mjs --part {i1}/{n}", "abc", {}, command, { name: "x", parts: 3 }),
    `sx-job submit --owner <you> --campaign x --shards 3 --wait --worktree-onto abc -- bash -c 'cd "$SX_CHECKOUT" && node x.mjs --part {i1}/{n}'`,
  );
  // (on the merge with the base branch, the change is counted from the merged base alone)
  assert.equal(
    queuedLine("node x.mjs --base abc", "abc", {}, command, { mergedWith: "next/a" }),
    `sx-job submit --owner <you> --wait --worktree-onto abc --merged-with next/a -- bash -c 'cd "$SX_CHECKOUT" && node x.mjs --base "$SX_MERGED_BASE"'`,
  );
  assert.equal(
    queuedLine("node x.mjs --base abc", "abc", {}, absent, { mergedWith: "main" }),
    "node x.mjs --base abc",
  );
  // (a quoted file name stays one word in the job's shell)
  const quoted = queuedLine("node 'a b.mjs'", "abc", {}, command);
  assert.ok(quoted.endsWith(String.raw` && node '\''a b.mjs'\'''`), quoted);
});

test(
  "a hand-off runs the script through focused-run with --wait, unless FOCUSED_RUN_WITHIN, without a package script's variables, and ends with its status",
  { skip: process.platform === "win32" },
  async (t) => {
    const { folder } = lxcFolder(t);
    const command = join(folder, "stand-in");
    const seen = join(folder, "seen");
    writeFileSync(
      command,
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${seen}'\nenv | grep -c '^npm_' >> '${seen}'\n[ -z "$DIE" ] || kill -TERM $$\nexit 7\n`,
    );
    chmodSync(command, 0o755);
    const env = { PATH: process.env.PATH ?? "", npm_lifecycle_event: "check" };
    const lines = () => readFileSync(seen, "utf8").trimEnd().split("\n");
    // (no `timeout` above, whatever this suite runs under)
    const waits = waitOptions(env, null);
    const quick = ["/w/tools/check-changed.mjs", ["--quick"], env, folder, waits];
    assert.equal(await handOff(command, ...quick), 7);
    assert.deepEqual(lines(), [
      "--wait",
      process.execPath,
      "/w/tools/check-changed.mjs",
      "--quick",
      "0",
    ]);
    const within = { ...env, FOCUSED_RUN_WITHIN: "300", DIE: "1" };
    assert.equal(await handOff(command, "/w/s.mjs", [], within, folder), 128 + 15);
    assert.deepEqual(lines(), [process.execPath, "/w/s.mjs", "0"]);
    assert.equal(await handOff(join(folder, "absent"), "/w/s.mjs", [], env, folder), 2);
  },
);

test(
  "a `timeout` around a hand-off bounds focused-run's wait to the time it leaves, through a shell and past its options too, so that it does not end the run and its queue job (#8111)",
  { skip: process.platform === "win32" },
  () => {
    const route = pathToFileURL(join(import.meta.dirname, "focused-run-route.mjs")).href;
    const probe = `import(${JSON.stringify(route)}).then((m) => console.log(m.waitOptions({}).join(" ")))`;
    const waits = (...before) => {
      const [command, ...rest] = [...before, process.execPath, "-e", probe];
      const ran = spawnSync(command, rest, { encoding: "utf8" });
      const [option, seconds] = ran.stdout.trim().split(" ");
      assert.equal(option, "--within", ran.stdout + ran.stderr);
      return Number(seconds);
    };
    // (100 s: less than a `timeout` around this suite; what ran before the probe looked is off, up to a minute on a
    // loaded worker)
    for (const before of [
      ["timeout", "100"],
      ["timeout", "-k", "5", "--signal=INT", "1e2", "nice"],
      ["timeout", "-vk", "5", "--kill-after", "7", "100s"],
      ["timeout", "7200", "sh", "-c", 'timeout 100 "$@"; exit $?', "sh"],
      ["timeout", "100", "timeout", "2h"],
    ]) {
      const seconds = waits(...before);
      assert.ok(seconds <= 100 && seconds > 40, `${before.join(" ")}: ${seconds}`);
    }
    assert.deepEqual(waitOptions({ FOCUSED_RUN_WITHIN: "300" }, 5), []);
    assert.deepEqual(waitOptions({}, null), ["--wait"]);
    // (init, above which nothing runs)
    assert.equal(timeoutLeft(1), null);
  },
);

test(
  "a hand-off passes a signal it gets on to focused-run, and ends with the status focused-run ends with",
  { skip: process.platform === "win32" },
  async (t) => {
    const { folder } = lxcFolder(t);
    const command = join(folder, "stand-in");
    writeFileSync(
      command,
      `#!/bin/sh\ntrap 'echo got > "${folder}/seen"; exit 5' TERM\ntouch "${folder}/on"\nfor _ in $(seq 300); do kill -0 $PPID 2>/dev/null || exit 8; sleep 0.1; done\nexit 9\n`,
    );
    chmodSync(command, 0o755);
    // (unless the signal ends it, the stand-in ends once the driver is gone, or after 30 s with exit 9)
    const route = pathToFileURL(join(import.meta.dirname, "focused-run-route.mjs")).href;
    // (the driver signals itself once the stand-in is ready but before `spawn` returns: the window that would explain
    // the SIGTERM ends seen on loaded workers; it exits 3 if the stand-in never gets ready)
    const driver = join(folder, "driver.mjs");
    writeFileSync(
      driver,
      `import { existsSync } from "node:fs";
import { subscribe } from "node:diagnostics_channel";
const [route, command, folder] = process.argv.slice(2);
const { handOff } = await import(route);
const pause = new Int32Array(new SharedArrayBuffer(4));
subscribe("tracing:child_process.spawn:end", ({ process: child }) => {
  if (child.spawnfile !== command) return;
  const deadline = Date.now() + 10000;
  while (!existsSync(folder + "/on") && Date.now() < deadline) Atomics.wait(pause, 0, 0, 5);
  if (!existsSync(folder + "/on")) process.exit(3);
  process.kill(process.pid, "SIGTERM");
});
process.exitCode = await handOff(command, "/w/s.mjs", [], { PATH: process.env.PATH }, folder);
`,
    );
    const run = spawn(process.execPath, [driver, route, command, folder], { stdio: "ignore" });
    const ended = new Promise((done) => run.on("close", (code, signal) => done({ code, signal })));
    const outcome = await ended;
    assert.notEqual(outcome.code, 3, "the stand-in never got ready");
    assert.deepEqual(outcome, { code: 5, signal: null });
    assert.equal(readFileSync(join(folder, "seen"), "utf8"), "got\n");
  },
);

test("the whole suite, a folder or more than 5 test files go through focused-run on the LXC, unless the run is a queue job's, CI's or inside focused-run; asking local keeps none here", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "focused-run-route-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const command = join(folder, "focused-run");
  writeFileSync(command, "");
  mkdirSync(join(folder, "tests"));
  const files = ["a", "b", "c", "d", "e", "f"].map((name) => `${name}.test.js`);
  const lxc = { FOCUSED_RUN_COMMAND: command };
  const route = (env, run) => focusedRunFor(env, { whole: false, paths: [], ...run });
  for (const run of [{ whole: true }, { paths: files }, { paths: [join(folder, "tests")] }])
    assert.equal(route(lxc, run), command, JSON.stringify(run));
  // (an override is a path, from the working directory)
  const relativeCommand = { FOCUSED_RUN_COMMAND: relative(process.cwd(), command) };
  assert.equal(route(relativeCommand, { whole: true }), command);
  // (CI=false asks nothing, and FOCUSED_RUN_LOCAL keeps no larger run here: focused-run reads it)
  for (const env of [{ FOCUSED_RUN_LOCAL: "1" }, { FOCUSED_RUN_LOCAL: "0" }, { CI: "false" }])
    assert.equal(route({ ...lxc, ...env }, { whole: true }), command, JSON.stringify(env));
  for (const [env, run] of [
    [lxc, { paths: files.slice(0, 5) }],
    [{ ...lxc, SX_JOB: "7" }, { whole: true }],
    [{ ...lxc, CI: "true" }, { whole: true }],
    [{ ...lxc, FOCUSED_RUN_INSIDE: "1" }, { whole: true }],
    [{ FOCUSED_RUN_COMMAND: join(folder, "absent") }, { whole: true }],
  ])
    assert.equal(route(env, run), undefined, JSON.stringify([env, run]));
});

test("the run focused-run gets lacks a package script's variables and TEST_FULL_OUTPUT", () => {
  const script = {
    npm_lifecycle_event: "test",
    npm_config_user_agent: "npm/11",
    PNPM_PACKAGE_NAME: "teasescript",
    INIT_CWD: "/w",
    NODE: "/bin/node",
    TEST_FULL_OUTPUT: "1",
  };
  // (with no pnpm behind the run, NODE_OPTIONS and NODE_PATH are the caller's)
  const kept = {
    HOME: "/home/a",
    NODE_OPTIONS: "--import=data:text/javascript,0",
    NODE_PATH: "/w/x",
  };
  assert.deepEqual(focusedRunEnvironment({ ...script, ...kept }, process.cwd()), { env: kept });
});

/** `focusedRunEnvironment` of a real `pnpm exec` run's environment, from HOME, PATH and `variables`. */
function underPnpm(variables) {
  const base = { HOME: process.env.HOME ?? "/", PATH: process.env.PATH ?? "", ...variables };
  const route = pathToFileURL(join(import.meta.dirname, "focused-run-route.mjs")).href;
  // (a queue job's checkout links another's node_modules, which fails pnpm's check of the install, #4828; pnpm exec
  // gives its child pnpm_config_verify_deps_before_run=false and the same variables either way)
  const shown = spawnSync(
    "pnpm",
    [
      "--config.verify-deps-before-run=false",
      "exec",
      "node",
      "-e",
      "import(process.argv[1]).then(({ focusedRunEnvironment }) => process.stdout.write(JSON.stringify(focusedRunEnvironment(process.env, process.cwd()))))",
      route,
    ],
    { cwd: join(import.meta.dirname, "../.."), encoding: "utf8", env: base },
  );
  assert.equal(shown.status, 0, `${shown.error ?? ""}${shown.stderr}`);
  return { base, given: JSON.parse(shown.stdout) };
}

test(
  "of what pnpm exec adds to an environment, NODE_OPTIONS and NODE_PATH included, nothing is left for focused-run",
  { skip: process.platform === "win32" },
  () => {
    const { base, given } = underPnpm({});
    assert.equal(given.problem, undefined);
    // (a shell's own names, as CI's pnpm sets PWD, and mise's shim's `__MISE_*` ones: focused-run counts them as a
    // plain shell's)
    const shell = new Set(["PWD", "OLDPWD", "SHLVL", "_"]);
    const left = Object.keys(given.env).filter(
      (name) => !Object.hasOwn(base, name) && !shell.has(name) && !name.startsWith("__MISE_"),
    );
    assert.deepEqual(left, []);
  },
);

test(
  "a caller's inline import that reads NODE_PATH stays in NODE_OPTIONS under pnpm exec",
  { skip: process.platform === "win32" },
  () => {
    const own = "--import=data:text/javascript,globalThis.seen=process.env.NODE_PATH";
    const { given } = underPnpm({ NODE_OPTIONS: own });
    assert.equal(given.env?.NODE_OPTIONS, own, JSON.stringify(given));
  },
);
