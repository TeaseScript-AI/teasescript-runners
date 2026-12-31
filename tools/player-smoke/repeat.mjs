// One scenario of the browser smoke played several times, each in a fresh browser: `PLAYER_SMOKE_TIMES`, whose contract
// `tools/player-browser-smoke.mjs` holds. Each play is a run of the smoke of its own, one after another.
import { spawnSync } from "node:child_process";

/**
 * The scenario and its count that `PLAYER_SMOKE_TIMES` in `env` asks for, or null where it is unset or empty. Throws
 * where it is no whole number from 1, where `env` does not name one scenario, or with an option of a run of several.
 */
export function repeatOption(env) {
  const times = env.PLAYER_SMOKE_TIMES ?? "";
  if (times === "") return null;
  if (!/^[1-9]\d*$/u.test(times))
    throw new Error(`PLAYER_SMOKE_TIMES takes a whole number from 1, not ${JSON.stringify(times)}`);
  const names = (env.PLAYER_SMOKE_ONLY ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length !== 1)
    throw new Error("PLAYER_SMOKE_TIMES needs the one scenario it plays in PLAYER_SMOKE_ONLY");
  for (const other of ["PLAYER_SMOKE_PART", "PLAYER_SMOKE_STOP_AT_FIRST"])
    if (env[other]) throw new Error(`PLAYER_SMOKE_TIMES takes no ${other}`);
  return { scenario: names[0], times: Number(times) };
}

/** One run of the smoke at `path` for `env`, its output held back: its exit status and what it printed. */
export function playOnce(path, env) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [path], {
    env: { ...env, PLAYER_SMOKE_TIMES: "" },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return { status, stdout: stdout ?? "", stderr: stderr ?? "" };
}

/**
 * Plays `scenario` `times` times through `play()`, printing each play as it ends with the count so far, which a job cut
 * short leaves (#9545), then every failure's text and the count; whether every play passed. A play that neither passes
 * nor names a failed scenario (an unknown name, no Chromium, a browser that did not start) ends the run, its output
 * printed: its result is no answer about the scenario.
 */
export function playTimes({ scenario, times }, play, print = console.log) {
  const say = (line) => print(`player-browser-smoke: ${line}`);
  const failures = [];
  for (let number = 1; number <= times; number++) {
    const { status, stdout, stderr } = play();
    // The smoke's own lines: one for each failed scenario, before the one that counts them.
    const failed = [...stdout.matchAll(/^player-browser-smoke: FAIL (\w+: .*)$/gmu)].map(
      ([, text]) => text,
    );
    if (failed.length > 0) {
      failures.push(`play ${number}: ${failed.join("; ")}`);
      say(`FAIL ${failures.at(-1)}`);
      const kept = /failure artifacts retained at .*$/mu.exec(stderr);
      if (kept !== null) say(`play ${number}: ${kept[0]}`);
    } else if (status !== 0 || !/^player-browser-smoke: PASS /mu.test(stdout)) {
      print(`${stdout}${stderr}`.trimEnd());
      say(
        `FAIL play ${number} of ${times} gave no result for ${scenario} (exit status ${status}, its output above); of the ${number - 1} before it ${failures.length} failed`,
      );
      return false;
    }
    say(`${number - failures.length} of ${number} plays passed so far, of ${times}`);
  }
  if (failures.length > 1) for (const failure of failures) say(failure);
  say(
    `${failures.length === 0 ? "PASS" : "FAIL"} ${scenario} failed ${failures.length} of ${times} plays, each in a fresh browser`,
  );
  return failures.length === 0;
}
