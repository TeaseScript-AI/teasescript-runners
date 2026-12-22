// A traced play's events per photo turn, as `trace-figures.mjs` reads and prints them (its header gives each figure).
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { missedSlots } from "./slots.mjs";

const ms = (us) => us / 1000;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length
    ? sorted.length % 2
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2
    : NaN;
};
const STATES = [
  "STATE_DROPPED",
  "STATE_PRESENTED_PARTIAL",
  "STATE_PRESENTED_ALL",
  "STATE_NO_UPDATE_DESIRED",
];
const PAINT = new Set(["PrePaint", "Paint", "Layerize"]);
const DECODE = new Set(["Decode Image", "ImageDecodeTask"]);
const TASKS = new Set(["RunTask", "ThreadPool_RunTask", "ThreadControllerImpl::RunTask"]);

/** The trace's events, one per line as Chrome streams them, the metadata's closing line left out. */
export async function loadTrace(dir) {
  const plain = join(dir, "browser-trace.json");
  const file = existsSync(plain) ? plain : `${plain}.gz`;
  const input = file.endsWith(".gz")
    ? createReadStream(file).pipe(createGunzip())
    : createReadStream(file);
  const events = [];
  for await (const raw of createInterface({ input, crlfDelay: Infinity })) {
    const line = raw.trim().replace(/,$/u, "");
    if (!line.startsWith("{") || line.startsWith('{"traceEvents"')) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // The closing line, with the metadata.
    }
  }
  return events;
}

/** The play's photo turns from its `page-timing.jsonl`. */
export function photoTurns(dir) {
  return readFileSync(join(dir, "page-timing.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((note) => note.kind === "turn" && (note.label === "Near" || note.label === "Far"));
}

/** The release marks by name, and the page's renderer (`pid`) and main thread (`tid`). */
function page(events) {
  const marks = new Map(
    events.filter((e) => e.name?.startsWith("turn-release-")).map((e) => [e.name, e]),
  );
  const any = marks.values().next().value;
  if (!any)
    throw new Error(
      "no release mark in the trace: was the play traced with pass.mjs --browser-trace?",
    );
  return { marks, pid: any.pid, tid: any.tid };
}

/** A turn's window in trace µs, `at` mapping page ms to them; null without its mark. */
function window(turn, marks) {
  const mark = turn.mark && marks.get(turn.mark.name);
  if (!mark) return null;
  const offset = mark.ts - turn.mark.at * 1000;
  const at = (pageMs) => pageMs * 1000 + offset;
  return { at, from: at(turn.release), to: at(turn.release) + 500_000 };
}

/** The turns' window figures: the summary line, a line per commit and the figures per turn (`window`). */
export function windowFigures(events, turns) {
  const { marks, pid, tid } = page(events);
  const main = events.filter((e) => e.pid === pid && e.tid === tid && e.ph === "X");
  const renderer = events.filter((e) => e.pid === pid && e.ph === "X");
  const reporters = events.filter(
    (e) => e.pid === pid && e.name === "PipelineReporter" && e.ph === "b",
  );
  const rank = (state) => (STATES.includes(state) ? STATES.indexOf(state) : -1);
  const results = [];
  const frameLines = [];
  for (const [index, turn] of turns.entries()) {
    const span = window(turn, marks);
    if (span === null) {
      results.push({ turn: index + 1, missing: "mark" });
      continue;
    }
    const { from, to } = span;
    const inside = (e) => e.ts >= from && e.ts < to;
    const sum = (list, names) =>
      list.filter((e) => names.has(e.name) && inside(e)).reduce((s, e) => s + (e.dur ?? 0), 0);
    const styles = main.filter((e) => e.name === "UpdateLayoutTree" && inside(e));
    const bySequence = new Map();
    for (const e of reporters.filter(inside)) {
      const report = e.args?.frame_reporter ?? e.args?.chrome_frame_reporter ?? {};
      const seq = report.frame_sequence;
      const state = report.state ?? "unknown";
      const known = bySequence.get(seq);
      if (!known || rank(state) < rank(known.state))
        bySequence.set(seq, { begin: ms(e.ts - from), seq, state });
    }
    const frames = [...bySequence.values()];
    const count = (state) => frames.filter((f) => f.state === state).length;
    const slots = missedSlots(turn);
    results.push({
      turn: index + 1,
      label: turn.label,
      style: ms(styles.reduce((s, e) => s + e.dur, 0)),
      styleCount: styles.length,
      elements: styles.reduce((s, e) => s + (e.args?.elementCount ?? 0), 0),
      elementsMax: Math.max(0, ...styles.map((e) => e.args?.elementCount ?? 0)),
      layout: ms(sum(main, new Set(["Layout"]))),
      paint: ms(sum(main, PAINT)),
      commit: ms(sum(main, new Set(["Commit"]))),
      raster: ms(sum(renderer, new Set(["RasterTask"]))),
      decode: ms(sum(renderer, DECODE)),
      presented: count("STATE_PRESENTED_ALL") + count("STATE_PRESENTED_PARTIAL"),
      partial: count("STATE_PRESENTED_PARTIAL"),
      dropped: count("STATE_DROPPED"),
      noUpdate: count("STATE_NO_UPDATE_DESIRED"),
      other: frames.filter((f) => !/PRESENTED|DROPPED|NO_UPDATE/u.test(f.state)).length,
      interior: slots.interior,
      whole: slots.whole,
      bracketed: slots.bracketed,
      effect: turn.photo?.ran != null ? turn.photo.ran - turn.release : null,
    });
    const commits = main
      .filter((e) => e.name === "Commit" && inside(e))
      .sort((a, b) => a.ts - b.ts);
    let last = from;
    for (const commit of commits) {
      const since = (e) => e.ts >= last && e.ts < commit.ts;
      const part = (names) =>
        ms(main.filter((e) => names.has(e.name) && since(e)).reduce((s, e) => s + e.dur, 0));
      const elements = main
        .filter((e) => e.name === "UpdateLayoutTree" && since(e))
        .reduce((s, e) => s + (e.args?.elementCount ?? 0), 0);
      const state = frames.find((f) => f.seq === commit.args?.frameSeqId)?.state ?? "–";
      frameLines.push(
        `turn ${index + 1} frame ${commit.args?.frameSeqId} commit +${ms(commit.ts - from).toFixed(1)} ms: style ${part(new Set(["UpdateLayoutTree"])).toFixed(1)} ms (${elements} elements), layout ${part(new Set(["Layout"])).toFixed(1)}, paint ${part(PAINT).toFixed(1)}, commit ${ms(commit.dur).toFixed(1)}; ${state}`,
      );
      last = commit.ts + commit.dur;
    }
  }
  const ok = results.filter((r) => !r.missing);
  const cell = (key, digits = 0) => {
    const values = ok.map((r) => r[key]).filter((x) => x != null);
    return values.length
      ? `${median(values).toFixed(digits)} (${Math.min(...values).toFixed(digits)}–${Math.max(...values).toFixed(digits)})`
      : "–";
  };
  const summary = `turns ${ok.length} of ${turns.length}; style ms ${cell("style", 1)}, recalculations ${cell("styleCount")}, elements ${cell("elements")}, largest ${cell("elementsMax")}; layout ms ${cell("layout", 1)}; paint ms ${cell("paint", 1)}; commit ms ${cell("commit", 1)}; raster ms ${cell("raster", 1)}; decode ms ${cell("decode", 1)}; frames presented ${cell("presented")} (partially ${cell("partial")}), dropped ${cell("dropped")}, no update ${cell("noUpdate")}, other ${cell("other")}; slots interior ${cell("interior")}, whole ${cell("whole")}; effect ms ${cell("effect")}`;
  return { summary, frameLines, results };
}

/** Per turn, the window split at the photo's frame callback: `{ turn, at, before, after }`, null for a turn unmarked. */
function splitRows(events, turns) {
  const { marks, pid, tid } = page(events);
  const main = events.filter((e) => e.pid === pid && e.tid === tid && e.ph === "X");
  const renderer = events.filter((e) => e.pid === pid && e.ph === "X");
  const reporters = events.filter(
    (e) => e.pid === pid && e.name === "PipelineReporter" && e.ph === "b",
  );
  const frameStates = (from, to) => {
    const bySequence = new Map();
    for (const e of reporters.filter((r) => r.ts >= from && r.ts < to)) {
      const report = e.args?.frame_reporter ?? e.args?.chrome_frame_reporter ?? {};
      const known = bySequence.get(report.frame_sequence);
      if (!known || STATES.indexOf(report.state) < STATES.indexOf(known))
        bySequence.set(report.frame_sequence, report.state);
    }
    const counts = {};
    for (const state of bySequence.values()) {
      const short = state.replace("STATE_", "").toLowerCase();
      counts[short] = (counts[short] ?? 0) + 1;
    }
    return counts;
  };
  const sum = (list, names, from, to) =>
    list
      .filter((e) => names.includes(e.name) && e.ts >= from && e.ts < to)
      .reduce((s, e) => s + (e.dur ?? 0), 0) / 1000;
  const part = (from, to) => {
    const styles = main.filter((e) => e.name === "UpdateLayoutTree" && e.ts >= from && e.ts < to);
    return {
      styleMs: +(styles.reduce((s, e) => s + e.dur, 0) / 1000).toFixed(1),
      elements: styles.reduce((s, e) => s + (e.args?.elementCount ?? 0), 0),
      paintMs: +sum(main, [...PAINT], from, to).toFixed(1),
      rasterMs: +sum(renderer, ["RasterTask"], from, to).toFixed(1),
      decodeMs: +sum(renderer, [...DECODE], from, to).toFixed(1),
      gcMs: +sum(
        main,
        ["MinorGC", "MajorGC", "V8.GC_SCAVENGER", "BlinkGC.AtomicPhase"],
        from,
        to,
      ).toFixed(1),
      frames: frameStates(from, to),
    };
  };
  return turns.map((turn) => {
    const span = window(turn, marks);
    if (span === null) return null;
    const { at, from, to } = span;
    const photo = turn.photo?.ran != null ? Math.min(Math.max(at(turn.photo.ran), from), to) : to;
    const split = Number(((photo - from) / 1000).toFixed(0));
    return { turn, at: split, before: part(from, photo), after: part(photo, to) };
  });
}

/** `split`'s lines, its heading first. */
export function splitLines(events, turns) {
  return [
    "1. per turn, the window before | after the photo's frame",
    ...splitRows(events, turns).map((row, index) =>
      row === null
        ? `turn ${index + 1}: no mark`
        : `turn ${index + 1} ${row.turn.label}, photo's frame callback +${row.at} ms: ${JSON.stringify(row.before)} | ${JSON.stringify(row.after)}`,
    ),
  ];
}

/** `split --medians`' two lines, before and after the photo's frame, each figure's median over the marked turns. */
export function splitMedians(events, turns, label) {
  const rows = splitRows(events, turns).filter((row) => row !== null);
  const at = (side, figure) =>
    median(
      rows.map((row) => (typeof figure === "function" ? figure(row[side]) : row[side][figure])),
    ).toFixed(1);
  const frames = (state) => (part) => part.frames[state] ?? 0;
  return ["before", "after"].map((side) =>
    [
      label.padEnd(5),
      side === "before" ? "before" : "after ",
      `photo frame +${median(rows.map((row) => row.at))}`,
      ...[
        ["style", "styleMs"],
        ["el", "elements"],
        ["paint", "paintMs"],
        ["raster", "rasterMs"],
        ["decode", "decodeMs"],
        ["gc", "gcMs"],
        ["dropped", frames("dropped")],
        ["partial", frames("presented_partial")],
        ["all", frames("presented_all")],
        ["noupd", frames("no_update_desired")],
      ].flatMap(([name, figure]) => [name, at(side, figure)]),
    ].join(" "),
  );
}

/** The 20 busiest threads over the turns' windows (with `names`, those events' time instead): `threads`' lines. */
export function threadLines(events, turns, names = []) {
  const { marks, pid } = page(events);
  const processes = new Map(
    events.filter((e) => e.name === "process_name").map((e) => [e.pid, e.args.name]),
  );
  const threads = new Map(
    events.filter((e) => e.name === "thread_name").map((e) => [`${e.pid}/${e.tid}`, e.args.name]),
  );
  const windows = turns
    .map((turn) => window(turn, marks))
    .filter((span) => span !== null)
    .map(({ from, to }) => [from, to]);
  const wanted = names.length ? new Set(names) : TASKS;
  const byThread = new Map();
  for (const e of events)
    if (e.ph === "X" && wanted.has(e.name)) {
      const key = `${e.pid}/${e.tid}`;
      if (!byThread.has(key)) byThread.set(key, []);
      byThread.get(key).push(e);
    }
  const rows = [];
  for (const [key, list] of byThread) {
    list.sort((a, b) => a.ts - b.ts);
    const outer = [];
    let end = -Infinity;
    for (const e of list)
      if (names.length || e.ts >= end) {
        outer.push(e);
        end = Math.max(end, e.ts + e.dur);
      }
    const sums = windows.map(
      ([a, b]) => outer.filter((e) => e.ts >= a && e.ts < b).reduce((s, e) => s + e.dur, 0) / 1000,
    );
    const [owner] = key.split("/").map(Number);
    rows.push({
      name: `${owner === pid ? "page renderer" : (processes.get(owner) ?? owner)} / ${threads.get(key) ?? key}`,
      median: median(sums),
      min: Math.min(...sums),
      max: Math.max(...sums),
    });
  }
  return rows
    .filter((r) => r.max >= 1)
    .sort((a, b) => b.median - a.median)
    .slice(0, 20)
    .map((r) => `${r.median.toFixed(1)} (${r.min.toFixed(1)}–${r.max.toFixed(1)}) ms  ${r.name}`);
}
