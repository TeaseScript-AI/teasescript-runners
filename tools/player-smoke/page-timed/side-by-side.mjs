// The phone turn measure's figures beside the page's own, for the same kinds of turn of the page-timed fixture (#6757):
//
//   flock -o ~/opt/phone-bench/phone.lock node tools/player-smoke/phone-run.mjs OUT -- \
//     node tools/player-smoke/page-timed/side-by-side.mjs run
//     from a built checkout: the page-timed pass (`pass.mjs`: no debugger, real touches) into OUT/page, with the
//     phone's `phone.txt` and the battery read before and after it, so that OUT/page is a measurement folder as
//     `baseline.mjs` reads one; then `phone-turns.mjs play` over the same fixture with `--page-timing` (DevTools attached,
//     synthetic touches, the page also timing itself) into OUT/tool; then the table.
//   node tools/player-smoke/page-timed/side-by-side.mjs table OUT
//     prints the table of the passes in OUT.
//
// The table, into OUT/side-by-side.md as well: per kind, the median (least–greatest) in ms from the release of
// - the page's figure (`figures.mjs`): when the frame callback after the change ran, the moment that frame starts to be
//   made; with no debugger, and in the tool's pass with it attached;
// - the tool's drawn time (`phone-turns-measures.mjs`' `changeDrawn` and `effectDrawn`): that frame's end, for each of
//   the attached column's turns, found by their release's timestamp.
// Each pass must have played (`pass.json` without a failure; `phone-turns.log` without an `ERROR` line, and in `run` each
// exiting 0), each set of the page's turns must pass `figures.mjs`' `turnsOutcome`, and each of the attached column's
// turns needs its two drawn times; where one does not, the table is not given: its lines name each failure instead,
// exit status 1.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { batteryLine, readBattery } from "../phone-battery.mjs";
import { figuresOf, turnsOf } from "../phone-turns-measures.mjs";
import { KINDS, spread, turnsOutcome } from "./figures.mjs";
import { FIXTURES, PACKAGE } from "./serve.mjs";

const USAGE =
  "usage: node tools/player-smoke/page-timed/side-by-side.mjs run\n" +
  "       node tools/player-smoke/page-timed/side-by-side.mjs table OUT\n";

const notesOf = (dir) =>
  existsSync(join(dir, "page-timing.jsonl"))
    ? readFileSync(join(dir, "page-timing.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];

/** The tool's figures of its pass in `dir`, each with its turn's release. */
function toolTurns(dir) {
  if (!existsSync(join(dir, "turns.json"))) return [];
  const figures = [];
  for (const { record, inputs } of JSON.parse(readFileSync(join(dir, "turns.json"), "utf8"))
    .documents) {
    const turns = turnsOf(record, inputs);
    figuresOf(record, turns).forEach((figure, i) =>
      figures.push({ release: turns[i].release, ...figure }),
    );
  }
  return figures;
}

const cell = (values) => {
  const s = spread(values);
  return s === null ? "-" : `${Math.round(s.median)} (${Math.round(s.min)}–${Math.round(s.max)})`;
};

/** The table of the passes in `out`, or the lines naming why it is not given; `failed` says which. */
export function table(out) {
  const read = (file) =>
    existsSync(join(out, file)) ? readFileSync(join(out, file), "utf8") : null;
  const pass = JSON.parse(read("page/pass.json") ?? "null");
  const toolError = /^ERROR .*$/mu.exec(
    read("tool/phone-turns.log") ?? "ERROR no phone-turns.log",
  )?.[0];
  const page = turnsOutcome(notesOf(join(out, "page")));
  const attached = turnsOutcome(notesOf(join(out, "tool")));
  const tool = toolTurns(join(out, "tool"));
  const drawn = attached.turns.map((figure) => ({
    figure,
    drawn: tool.find((t) => Math.abs(t.release - figure.release) < 1),
  }));
  const failures = [
    pass === null && "page, no debugger: the pass wrote no pass.json",
    pass?.failure && `page, no debugger: the pass: ${pass.failure.reason}: ${pass.failure.detail}`,
    toolError && `the tool's pass: ${toolError}`,
    page.failure && `page, no debugger: ${page.failure.reason}: ${page.failure.detail}`,
    attached.failure &&
      `page, tool attached: ${attached.failure.reason}: ${attached.failure.detail}`,
    ...drawn
      .filter(({ drawn: t }) => t?.changeDrawn == null || t.effectDrawn == null)
      .map(
        ({ figure }) =>
          `tool's drawn time: none for the ${figure.label} turn at ${Math.round(figure.release)} ms`,
      ),
  ].filter(Boolean);
  if (failures.length > 0)
    return { failed: true, text: `${failures.map((line) => `FAILED ${line}`).join("\n")}\n` };
  const lines = [
    "| kind | page, no debugger: n, reaction / effect | page, tool attached: n, reaction / effect | tool's drawn time: n, reaction / effect |",
    "| --- | --- | --- | --- |",
  ];
  for (const kind of new Set(Object.values(KINDS))) {
    const own = page.turns.filter((figure) => figure.kind === kind);
    const theirs = drawn.filter(({ figure }) => figure.kind === kind);
    lines.push(
      `| ${kind} | ${own.length}: ${cell(own.map((f) => f.reaction))} / ${cell(own.map((f) => f.effect))} | ` +
        `${theirs.length}: ${cell(theirs.map(({ figure }) => figure.reaction))} / ${cell(theirs.map(({ figure }) => figure.effect))} | ` +
        `${theirs.length}: ${cell(theirs.map(({ drawn: t }) => t.changeDrawn))} / ${cell(theirs.map(({ drawn: t }) => t.effectDrawn))} |`,
    );
  }
  return { failed: false, text: `${lines.join("\n")}\n` };
}

/** Plays both passes into `out`; returns whether both exited 0. */
function run(out) {
  const pass = (dir, command) =>
    spawnSync(process.execPath, command, {
      stdio: "inherit",
      env: { ...process.env, PHONE_OUT: dir },
    }).status;
  const page = join(out, "page");
  const tool = join(out, "tool");
  mkdirSync(page, { recursive: true });
  mkdirSync(tool, { recursive: true });
  const battery = (when) =>
    `${batteryLine(when, readBattery(execFileSync("adb", ["-s", process.env.PIXEL_SERIAL, "shell", "dumpsys", "battery"], { encoding: "utf8" })))}\n`;
  copyFileSync(join(out, "phone.txt"), join(page, "phone.txt"));
  writeFileSync(join(page, "battery.txt"), battery("before"));
  const paged = pass(page, [resolve(import.meta.dirname, "pass.mjs"), process.cwd()]);
  writeFileSync(join(page, "battery.txt"), battery("after"), { flag: "a" });
  const tooled = pass(tool, [
    resolve(import.meta.dirname, "../phone-turns.mjs"),
    "play",
    FIXTURES,
    PACKAGE,
    "--page-timing",
    "--minutes",
    "5",
  ]);
  return paged === 0 && tooled === 0;
}

const [mode, dir, ...rest] = process.argv.slice(2);
if (
  rest.length > 0 ||
  !((mode === "run" && dir === undefined) || (mode === "table" && dir !== undefined))
) {
  process.stderr.write(USAGE);
  process.exit(2);
}
const out = mode === "run" ? process.env.PHONE_OUT : resolve(dir);
if (!out) throw new Error("PHONE_OUT is not set: run under phone-run.mjs");
const played = mode === "run" ? run(out) : true;
const { failed, text } = table(out);
writeFileSync(join(out, "side-by-side.md"), text);
process.stdout.write(text);
process.exit(failed || !played ? 1 : 0);
