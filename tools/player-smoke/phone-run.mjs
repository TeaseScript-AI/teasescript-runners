// One run on the test phone that keeps the phone bench's rules (`~/opt/phone-bench/README.md`, which binds whole), with
// a change's own measuring script as COMMAND:
//
//   flock -o ~/opt/phone-bench/phone.lock node tools/player-smoke/phone-run.mjs OUT [--minutes N] -- COMMAND [ARG...]
//
// The lock is the caller's, held for this one run. In order, writing into the folder OUT:
// 1. connects through the bench's `connect.sh` (its message in `connect.err`) and writes the serial, the screen's size
//    and settings and Chrome's version to `phone.txt`;
// 2. reads the battery (`phone-battery.mjs`) into `battery.txt`: under 25 % it stops there with a `STOP` line naming
//    the level; otherwise the run goes on, on battery too, with a `LOW` line under 60 % and a `NOT CHARGING` line where
//    the phone takes no power, each also printed, which the caller tells the owner's assistant; under 60 % also the
//    port's input current (`usb/input_current_now`, µA), since the state can read charging while it gives next to none;
// 3. starts Chrome and forwards its DevTools to 127.0.0.1:9222, then runs COMMAND in the caller's working directory
//    with `PIXEL_SERIAL`, `PHONE_OUT` (OUT) and `PLAYWRIGHT_PACKAGE` (the bench's) set, its output and exit in
//    `probe.log`; after N minutes (default 15) its process group gets SIGTERM, and SIGKILL once COMMAND has exited or
//    10 s later;
// 4. removes each `adb reverse` COMMAND left behind, as a stopped one does, naming it in `probe.log`, or says there that
//    it removed none because adb gave no list before or after COMMAND; lists `/data/local/tmp` into `data-local-tmp.txt`
//    and `adb reverse` into `reverse-after.txt` (`not read` where adb gives no list), and reads the battery again, with
//    the same `LOW` and `NOT CHARGING` lines, whatever COMMAND did.
// It installs nothing and keeps no picture; what COMMAND writes is its own.
// Exit status: 0 when COMMAND exited 0 in time; 1 when it failed or ran out of time, whatever its exit; 2 for usage;
// 3 when the phone did not connect; 4 when the battery was under 25 % before the run; 5 when the battery could not be
// read before it.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  batteryLine,
  batteryWarnings,
  LOW_LEVEL,
  mayStart,
  readBattery,
} from "./phone-battery.mjs";

const USAGE =
  "usage: node tools/player-smoke/phone-run.mjs OUT [--minutes N] -- COMMAND [ARG...]\n";
const BENCH = join(homedir(), "opt", "phone-bench");

const split = process.argv.indexOf("--", 2);
let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2, split === -1 ? undefined : split),
    allowPositionals: true,
    options: { minutes: { type: "string", default: "15" } },
  });
} catch (error) {
  if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
  process.stderr.write(`${error.message}\n${USAGE}`);
  process.exit(2);
}
const { values, positionals } = parsed;
const command = split === -1 ? [] : process.argv.slice(split + 1);
const minutes = Number(values.minutes);
// Whole milliseconds that a timer can hold (at most 2^31 - 1).
const limit = Math.round(minutes * 60_000);
if (positionals.length !== 1 || command.length === 0 || !(limit >= 1 && limit <= 2 ** 31 - 1)) {
  process.stderr.write(USAGE);
  process.exit(2);
}
const out = resolve(positionals[0]);
mkdirSync(out, { recursive: true });

const connected = spawnSync(join(BENCH, "connect.sh"), { encoding: "utf8" });
writeFileSync(join(out, "connect.err"), connected.stderr ?? "");
const serial = connected.status === 0 ? connected.stdout.trim() : "";
if (serial === "") {
  process.stderr.write(
    connected.stderr ||
      `${join(BENCH, "connect.sh")}: ${connected.error?.message ?? "no serial"}\n`,
  );
  process.exit(3);
}
const adb = (...args) => spawnSync("adb", ["-s", serial, ...args], { encoding: "utf8" });
const shell = (...args) => (adb("shell", ...args).stdout ?? "").trim();

/** Reads the battery as `when`, writes its line and the rules' lines to `battery.txt`, and prints them. */
function battery(when) {
  const reading = readBattery(adb("shell", "dumpsys", "battery").stdout ?? "");
  const lines = [batteryLine(when, reading), ...batteryWarnings(when, reading)];
  if (reading.level < LOW_LEVEL)
    lines.push(
      `input current: ${shell("cat", "/sys/class/power_supply/usb/input_current_now") || "unread"} µA`,
    );
  appendFileSync(join(out, "battery.txt"), `${lines.join("\n")}\n`);
  process.stdout.write(`${lines.join("\n")}\n`);
  return reading;
}

writeFileSync(
  join(out, "phone.txt"),
  [
    `serial: ${serial}`,
    shell("wm", "size"),
    `user_rotation: ${shell("settings", "get", "system", "user_rotation")}`,
    `screen_off_timeout: ${shell("settings", "get", "system", "screen_off_timeout")}`,
    `stay_on_while_plugged_in: ${shell("settings", "get", "global", "stay_on_while_plugged_in")}`,
    /versionName=\S+/u.exec(shell("dumpsys", "package", "com.android.chrome"))?.[0] ??
      "versionName unknown",
  ].join("\n") + "\n",
);
let before;
try {
  before = battery("before");
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(5);
}
if (!mayStart(before)) process.exit(4);

adb("shell", "am", "start", "-n", "com.android.chrome/com.google.android.apps.chrome.Main");
await new Promise((done) => setTimeout(done, 3000));
adb("forward", "tcp:9222", "localabstract:chrome_devtools_remote");
/** What `adb reverse` forwards now, a line `<transport> <phone's port> <host's port>` each; null where adb gives no list. */
const reverseList = () => {
  const { status, stdout } = adb("reverse", "--list");
  return status === 0 ? stdout : null;
};
/** The phone's ports in `reverseList`'s text. */
const reversed = (list) => list.split("\n").flatMap((line) => line.split(" ")[1] ?? []);
const reverseBefore = reverseList();
const log = openSync(join(out, "probe.log"), "a");
const probe = spawn(command[0], command.slice(1), {
  stdio: ["ignore", log, log],
  detached: true,
  env: {
    ...process.env,
    PIXEL_SERIAL: serial,
    PHONE_OUT: out,
    PLAYWRIGHT_PACKAGE: join(BENCH, "package.json"),
  },
});
/** Signals COMMAND's process group, which also holds what a shell it runs starts. */
function signal(name) {
  if (probe.pid === undefined) return;
  try {
    process.kill(-probe.pid, name);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
// COMMAND has its own process group, so a signal to this run is passed on.
const passOn = (name) => signal(name);
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, passOn);
let late = false;
const stop = setTimeout(() => {
  late = true;
  signal("SIGTERM");
}, limit);
const kill = setTimeout(() => signal("SIGKILL"), limit + 10_000);
const ended = await new Promise((done) => {
  probe.once("error", (error) => done(error.message));
  probe.once("exit", (status, name) => done(status ?? name));
});
clearTimeout(stop);
clearTimeout(kill);
if (late) signal("SIGKILL");
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(name, passOn);
appendFileSync(
  join(out, "probe.log"),
  late ? `probe ended after ${minutes} min (exit ${ended})\n` : `probe exit ${ended}\n`,
);
const reverseAfter = reverseList();
if (reverseBefore === null || reverseAfter === null)
  appendFileSync(
    join(out, "probe.log"),
    "adb reverse gave no list: none that COMMAND left is removed\n",
  );
else {
  const before = reversed(reverseBefore);
  for (const port of reversed(reverseAfter).filter((each) => !before.includes(each))) {
    const { status } = adb("reverse", "--remove", port);
    appendFileSync(
      join(out, "probe.log"),
      `left by COMMAND: adb reverse ${port}, ${status === 0 ? "removed" : "not removed"}\n`,
    );
  }
}

writeFileSync(
  join(out, "data-local-tmp.txt"),
  adb("shell", "ls", "-la", "/data/local/tmp").stdout ?? "",
);
writeFileSync(join(out, "reverse-after.txt"), reverseList() ?? "not read\n");
try {
  battery("after");
} catch (error) {
  process.stderr.write(`after the run: ${error.message}\n`);
}
process.exit(!late && ended === 0 ? 0 : 1);
