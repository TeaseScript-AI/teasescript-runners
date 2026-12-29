// The gate's records in its state folder: `events.jsonl`, one line per decision (no text); `refused/`, each refused
// text whole, kept 7 days; `starts.jsonl`, which agent was started or restarted for which issue or pull request. Each
// line is one append, so concurrent gates do not interleave within a line.

import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const KEEP_REFUSED_MS = 7 * 24 * 3600 * 1000;

/** The state folder: `BRIEF_GATE_STATE`, or `~/.local/state/brief-gate`. */
export const stateFolder = (env) =>
  env.BRIEF_GATE_STATE || join(homedir(), ".local", "state", "brief-gate");

const append = (folder, name, record) => {
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, name), `${JSON.stringify(record)}\n`);
};

const lines = (folder, name) => {
  let text;
  try {
    text = readFileSync(join(folder, name), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return text
    .split("\n")
    .filter((line) => line !== "")
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
};

export const appendEvent = (folder, event) => append(folder, "events.jsonl", event);
export const appendStart = (folder, start) => append(folder, "starts.jsonl", start);

/** The issue or pull request the last start of `target` was for, or undefined. */
export function itemOf(folder, target) {
  return lines(folder, "starts.jsonl").findLast((start) => start.target === target)?.item;
}

/** Whether a start of `target` by thread `sender` is recorded. */
export function startedBy(folder, target, sender) {
  return (
    typeof sender === "string" &&
    lines(folder, "starts.jsonl").some(
      (start) => start.target === target && start.sender === sender,
    )
  );
}

/** Keeps a refused text under `refused/` and removes those older than 7 days; returns the kept file's name. */
export function keepRefused(folder, text, now) {
  const kept = join(folder, "refused");
  mkdirSync(kept, { recursive: true });
  for (const name of readdirSync(kept)) {
    const time = Date.parse(name.slice(0, 24));
    if (Number.isFinite(time) && now - time > KEEP_REFUSED_MS) unlinkSync(join(kept, name));
  }
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 12);
  const name = `${new Date(now).toISOString()}-${hash}.txt`;
  writeFileSync(join(kept, name), text);
  return name;
}

/** `6h`, `30m` or `2d` in milliseconds, or undefined. */
export function duration(text) {
  const parts = /^([1-9][0-9]*)([mhd])$/u.exec(text ?? "");
  if (parts === null) return undefined;
  return Number(parts[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[parts[2]];
}

/** The decisions since `since` (ms since the epoch), counted by outcome and reason, by sender and by mode. */
export function summary(folder, since) {
  const events = lines(folder, "events.jsonl").filter((event) => Date.parse(event.time) >= since);
  const count = (keyOf) => {
    const counts = new Map();
    for (const event of events)
      for (const key of keyOf(event)) counts.set(key, (counts.get(key) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  };
  const section = (title, rows) => [title, ...rows.map(([key, n]) => `  ${n}  ${key}`)];
  const isRefused = (event) => event.outcome !== "allowed";
  return [
    `${events.length} decisions since ${new Date(since).toISOString()}`,
    ...section(
      "By outcome:",
      count((event) => [event.outcome]),
    ),
    ...section(
      "Refused or would refuse, by reason:",
      count((event) => (isRefused(event) ? event.codes : [])),
    ),
    ...section(
      "By sender and tool:",
      count((event) => [`${event.sender} ${event.tool}`]),
    ),
    ...section(
      "By mode:",
      count((event) => [event.mode]),
    ),
    "Refused texts:",
    ...events
      .filter((event) => isRefused(event) && event.refused)
      .map((event) => `  refused/${event.refused}`),
  ].join("\n");
}
