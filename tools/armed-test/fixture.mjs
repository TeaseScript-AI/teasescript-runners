// Holds a file of scripts to the stops it lists (`../armed-test.mjs`' header gives the form).
import { readFileSync } from "node:fs";

import { readCases } from "../probe/play-cases.mjs";
import { nameOf, newCounts } from "./look.mjs";

const LISTED = /^((?:store|untold) \S+|read \S+ .+) \((#\d+(?:, #\d+)*)\)$/;

/** The scripts of `text`, with the stops each lists, by name; a line that is not of the form is a fault. */
function listedScripts(text, path) {
  const { cases, faults } = readCases(text, path);
  const scripts = cases.map(({ name, expect, files, ...inputs }) => {
    const stops = expect.map((line) => {
      const listed = LISTED.exec(line);
      if (listed === null) faults.push(`${path}: ${name}: no stop and its issue: ${line}`);
      return listed?.[1] ?? line;
    });
    return { name, files, inputs, stops };
  });
  return { scripts, faults };
}

/**
 * What is wrong where the file at `path` is held to its list: a stop it does not list, a listed one that no run shows, a
 * script that was not played whole, or that nothing was watched. Its lines, `[]` where all is as listed.
 */
export function heldToList(look, path, text = readFileSync(path, "utf8")) {
  const counts = newCounts();
  const { scripts, faults } = listedScripts(text, path);
  for (const { name, files, inputs, stops } of scripts) {
    const { finds, missed } = look(files, inputs, { counts });
    for (const what of missed) faults.push(`${name}: not played whole: ${what}`);
    const shown = finds.map(nameOf);
    for (const [index, stop] of shown.entries())
      if (!stops.includes(stop)) faults.push(`${name}: NEW: ${stop}: ${finds[index].why}`);
    for (const stop of missed.length === 0 ? stops : [])
      if (!shown.includes(stop)) faults.push(`${name}: listed, but stops no more: ${stop}`);
  }
  return [...faults, ...unwatched(counts)];
}

/** Each of the things a run must have watched, of which it watched none. */
export const unwatched = (counts) =>
  ["played", "stores", "stores reached", "reads", "reads reached"]
    .filter((what) => counts[what] === 0)
    .map((what) => `NOTHING WAS WATCHED: ${what}: 0`);
