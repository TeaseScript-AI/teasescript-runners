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
// 4. cleans up what COMMAND left, whatever its end, each step named in `probe.log`: first closes the Chrome tabs it
//    opened, and any other on a port it left an `adb reverse` for, until Chrome lists none, or stops Chrome where that
//    fails; only then removes each `adb reverse` it left, since one removed under an open tab ends the host's adb server
//    (`phone-tabs.mjs`). It removes none where Chrome could not be stopped either, or adb gave no list before or after
//    COMMAND. So COMMAND leaves its reverses to this step. A page in another app than Chrome is not seen: COMMAND closes
//    that itself;
// 5. lists `/data/local/tmp` into `data-local-tmp.txt` and `adb reverse` into `reverse-after.txt` (`not read` where adb
//    gives no list), and reads the battery again, with the same `LOW` and `NOT CHARGING` lines.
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
import { chromePages, closePages } from "./phone-tabs.mjs";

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
// A call that hangs would hold the caller's lock on the phone.
const adb = (...args) =>
  spawnSync("adb", ["-s", serial, ...args], { encoding: "utf8", timeout: 30_000 });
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
const tabsBefore = await chromePages().then(
  (pages) => new Set(pages.map(({ id }) => id)),
  () => null,
);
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
const note = (line) => appendFileSync(join(out, "probe.log"), `${line}\n`);
note(late ? `probe ended after ${minutes} min (exit ${ended})` : `probe exit ${ended}`);

const reverseAfter = reverseList();
const listed = reverseBefore !== null && reverseAfter !== null;
const ports = listed
  ? reversed(reverseAfter).filter((port) => !reversed(reverseBefore).includes(port))
  : [];

/** Closes the tabs COMMAND left and those on `ports`, or stops Chrome; whether none can use a reverse any more. */
async function closeTabsLeft() {
  try {
    if (tabsBefore === null) throw new Error("Chrome's tabs were not read before COMMAND");
    const closed = await closePages(
      ({ id, url }) => !tabsBefore.has(id) || ports.includes(`tcp:${URL.parse(url)?.port}`),
    );
    for (const url of closed) note(`left by COMMAND: tab ${url}, closed`);
    return true;
  } catch (error) {
    const { status } = adb("shell", "am", "force-stop", "com.android.chrome");
    note(
      `COMMAND's tabs not closed (${error.message}): Chrome ${status === 0 ? "stopped" : "not stopped"}`,
    );
    return status === 0;
  }
}
const tabsGone = await closeTabsLeft();
if (!listed) note("adb reverse gave no list: none that COMMAND left is removed");
else
  for (const port of ports) {
    const removed = tabsGone && adb("reverse", "--remove", port).status === 0;
    note(`left by COMMAND: adb reverse ${port}, ${removed ? "removed" : "not removed"}`);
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
