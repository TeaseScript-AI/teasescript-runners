// The table of a sitting's plays (`sitting.mjs`, whose header gives its columns), from their folders.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { missedSlots } from "./slots.mjs";

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const cell = (values) =>
  values.length
    ? `${Math.round(median(values))} (${Math.round(Math.min(...values))}–${Math.round(Math.max(...values))})`
    : "–";

/** The plays `LABEL=TREE` name, in order; throws on one that names no label or tree. */
export function plays(args) {
  return args.map((arg) => {
    const match = /^([\w-]+)=(.+)$/u.exec(arg);
    if (!match) throw new Error(`not LABEL=TREE: ${arg}`);
    return { label: match[1], tree: match[2] };
  });
}

/**
 * Each play with the Playroom preferences `LABEL:KEY=VALUE` give it (`pass.mjs --preference KEY=VALUE`, which checks the
 * pair); throws on one that names no label of the plays.
 */
export function withPreferences(list, entries) {
  const preferences = list.map(() => []);
  for (const entry of entries) {
    const match = /^([\w-]+):(.+)$/u.exec(entry);
    const labelled = match
      ? list.flatMap((play, index) => (play.label === match[1] ? [index] : []))
      : [];
    if (labelled.length === 0) throw new Error(`not LABEL:KEY=VALUE of a play: ${entry}`);
    for (const index of labelled) preferences[index].push(match[2]);
  }
  return list.map((play, index) => ({ ...play, preferences: preferences[index] }));
}

/** `table`'s row for one play folder's photo turns (`page-timing.jsonl` notes) and battery lines. */
export function tableRow(play, notes, batteryLines) {
  const turns = notes.filter(
    (note) => note.kind === "turn" && (note.label === "Near" || note.label === "Far"),
  );
  const withFrames = turns.filter((turn) => Array.isArray(turn.frames));
  const slots = withFrames.map(missedSlots);
  const flagged = slots.filter((s) => !s.bracketed).length;
  const interior = withFrames.length ? cell(slots.map((s) => s.interior)) : "– (no loop)";
  const whole = !withFrames.length
    ? "– (no loop)"
    : flagged > withFrames.length / 2
      ? "not usable"
      : cell(slots.map((s) => s.whole));
  const effects = turns.filter((t) => t.photo?.ran != null).map((t) => t.photo.ran - t.release);
  const reactions = turns
    .map((t) =>
      Math.min(
        ...["answer", "nextRow", "photo"]
          .map((field) => t[field]?.ran)
          .filter((x) => x != null)
          .map((x) => x - t.release),
      ),
    )
    .filter(Number.isFinite);
  const typical = median(effects);
  const late = turns
    .map((t, i) => ({
      i: i + 1,
      effect: t.photo?.ran - t.release,
      before: t.photo?.at - t.release,
    }))
    .filter((t) => t.effect - typical > 50)
    .map((t) => `#${t.i} +${Math.round(t.effect - typical)} (${Math.round(t.before)})`);
  const battery = batteryLines.length
    ? batteryLines
        .map(
          (line) =>
            /level (\d+) %, temperature ([\d.]+)/u.exec(line)?.slice(1).join(" %, ") + " °C",
        )
        .join(" → ")
    : "–";
  return `| ${play} | ${interior} | ${whole} | ${withFrames.length ? `${flagged} of ${withFrames.length}` : "–"} | ${cell(reactions)} | ${cell(effects)} | ${late.join(", ") || "none"} | ${battery} |`;
}

/** The table of the play folders in `run` (`sitting.mjs table`). */
export function table(run) {
  const lines = [
    "| play | slots, interior gaps | slots, whole window | flagged | photo first reaction | photo effect | late turns (+ms over median; before the change) | battery before → after |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const play of readdirSync(run)
    .filter((name) => /^\d+-/u.test(name))
    .sort((a, b) => parseInt(a) - parseInt(b))) {
    const dir = join(run, play);
    const failure = existsSync(join(dir, "pass.json"))
      ? JSON.parse(readFileSync(join(dir, "pass.json"), "utf8")).failure
      : null;
    if (failure) {
      lines.push(`| ${play} | no figures: ${failure.reason}, ${failure.detail} | | | | | | |`);
      continue;
    }
    if (!existsSync(join(dir, "page-timing.jsonl"))) {
      lines.push(`| ${play} | no notes | | | | | | |`);
      continue;
    }
    const notes = readFileSync(join(dir, "page-timing.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const battery = existsSync(join(dir, "battery.txt"))
      ? readFileSync(join(dir, "battery.txt"), "utf8").split("\n").filter(Boolean)
      : [];
    lines.push(tableRow(play, notes, battery));
  }
  return lines.join("\n");
}
