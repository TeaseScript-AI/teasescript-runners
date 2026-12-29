// A sitting on the test phone (#5473): several builds' page-timed passes in turn, and their table.
//
//   flock -o ~/opt/phone-bench/phone.lock node tools/player-smoke/phone-run.mjs OUT --minutes 45 -- \
//     node tools/player-smoke/page-timed/sitting.mjs run [--browser-trace] [--package DIR] [--timer]
//       [--preference LABEL:KEY=VALUE]... LABEL=TREE...
//     as `phone-run.mjs`' COMMAND, from a checkout holding these tools: closes every Chrome tab over DevTools, then plays
//     each TREE (a built checkout with its `node_modules`, as `sx-job lay COMMIT DIR` makes one; checked before the
//     first play) in turn into OUT/<n>-<LABEL> with `pass.mjs --frames` (no debugger attached) or `--browser-trace`
//     (tracing attached), the battery read before and after each into its `battery.txt`, 10 s apart; then counts the
//     tabs left into OUT/tabs.json. `sitting.log` says what ran. Name `main` first and last to see the sitting's drift.
//     `--package DIR`, `--timer` and each play's `--preference KEY=VALUE` (`LABEL:KEY=VALUE`, every play of that label)
//     go to its `pass.mjs`, and to its `play.txt`.
//   node tools/player-smoke/page-timed/sitting.mjs table RUN
//     per play folder of RUN (`<n>-<label>`): over its photo turns, the missed callback slots in the 500 ms after the
//     release (`slots.mjs`), interior gaps and whole window, median (least–greatest), and how many windows lack a stamp
//     on both sides (the whole window "not usable" where more than half do); in ms after the release, median
//     (least–greatest), the first reaction (the earliest frame callback after the answer, next row or photo changed)
//     and the effect (the frame callback after the photo changed), as `figures.mjs` has them but with no 2.5 s window
//     and unrounded; the late turns (effect more than 50 ms over the play's median: `#turn +ms (the photo's address
//     change, ms after the release)`); the battery before and after. A play whose `pass.json` names a failure (such as
//     `spoiled`) gets that failure in place of its figures. Each figure is as its play was made: no debugger on the
//     phone's plain play, tracing attached on a traced one, a DevTools session for a dry play's touches.
// The bench's rules (`~/opt/phone-bench/README.md`) bind whole; `phone-run.mjs` keeps them around the COMMAND.
// Exit status: `run` 0 when every pass played, 1 otherwise; 2 for a usage error.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { treeServer } from "./serve.mjs";
import { plays, table, withPreferences } from "./sitting-table.mjs";

const DEVTOOLS = "http://127.0.0.1:9222";

async function chromePages() {
  const list = await (await fetch(`${DEVTOOLS}/json/list`)).json();
  return list.filter((target) => target.type === "page");
}

async function run(list, trace, packageDir, timer) {
  const out = process.env.PHONE_OUT;
  const serial = process.env.PIXEL_SERIAL;
  if (!out || !serial)
    throw new Error("PHONE_OUT and PIXEL_SERIAL are not set: run under phone-run.mjs");
  const log = (line) =>
    appendFileSync(join(out, "sitting.log"), `${new Date().toISOString().slice(11, 19)} ${line}\n`);
  const battery = (dir, moment) => {
    const text = execFileSync("adb", ["-s", serial, "shell", "dumpsys", "battery"], {
      encoding: "utf8",
    });
    const field = (name) => new RegExp(`\\b${name}: (\\S+)`, "u").exec(text)?.[1] ?? "?";
    const line = `${moment}: status ${field("status")} (2 charging), level ${field("level")} %, temperature ${Number(field("temperature")) / 10} °C, AC ${field("AC powered")}`;
    appendFileSync(join(dir, "battery.txt"), `${line}\n`);
    log(`${dir.split("/").at(-1)} battery ${line}`);
  };
  const before = await chromePages();
  for (const page of before) await fetch(`${DEVTOOLS}/json/close/${page.id}`);
  log(`closed ${before.length} Chrome tabs over DevTools`);
  let failed = 0;
  for (const [index, { label, tree, preferences }] of list.entries()) {
    const dir = join(out, `${index + 1}-${label}`);
    mkdirSync(dir);
    const options = [
      ...(packageDir ? ["--package", packageDir] : []),
      ...(timer ? ["--timer"] : []),
      ...preferences.flatMap((preference) => ["--preference", preference]),
    ];
    writeFileSync(
      join(dir, "play.txt"),
      `tree ${tree}\n${trace ? "tracing attached" : "no debugger"}\n${options.length ? `${options.join(" ")}\n` : ""}`,
    );
    battery(dir, "before");
    log(`${label}: pass.mjs on ${tree}`);
    const code = await new Promise((done) => {
      const child = spawn(
        process.execPath,
        [
          join(import.meta.dirname, "pass.mjs"),
          tree,
          trace ? "--browser-trace" : "--frames",
          ...options,
        ],
        { stdio: "inherit", env: { ...process.env, PHONE_OUT: dir } },
      );
      child.on("exit", (status) => done(status));
    });
    log(`${label}: pass exited ${code}`);
    if (code !== 0) failed += 1;
    battery(dir, "after");
    await new Promise((done) => setTimeout(done, 10_000));
  }
  const after = await chromePages();
  writeFileSync(
    join(out, "tabs.json"),
    `${JSON.stringify({ closedBefore: before.length, after: after.map((page) => page.url) }, null, 2)}\n`,
  );
  log(`tabs after: ${after.length}`);
  return failed ? 1 : 0;
}

async function main(argv) {
  const usage =
    "usage: node tools/player-smoke/page-timed/sitting.mjs run [--browser-trace] [--package DIR] [--timer] [--preference LABEL:KEY=VALUE]... LABEL=TREE... | table RUN\n";
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "browser-trace": { type: "boolean", default: false },
        package: { type: "string" },
        timer: { type: "boolean", default: false },
        preference: { type: "string", multiple: true, default: [] },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    process.stderr.write(`${error.message}\n${usage}`);
    return 2;
  }
  const [command, ...rest] = parsed.positionals;
  if (command === "table" && rest.length === 1 && !parsed.values["browser-trace"]) {
    process.stdout.write(`${table(rest[0])}\n`);
    return 0;
  }
  if (command === "run" && rest.length > 0) {
    let list;
    try {
      list = withPreferences(plays(rest), parsed.values.preference);
      for (const { tree } of list) await treeServer(tree);
    } catch (error) {
      process.stderr.write(`${error.message}\n${usage}`);
      return 2;
    }
    return run(list, parsed.values["browser-trace"], parsed.values.package, parsed.values.timer);
  }
  process.stderr.write(usage);
  return 2;
}

process.exitCode = await main(process.argv.slice(2));
