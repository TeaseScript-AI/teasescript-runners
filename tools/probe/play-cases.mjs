// Reads a cases file of `probe.mjs --play` (`play.mjs`' header gives its form) without a build.

/** The words whose value is JSON, and whether that is a list or an object. */
const JSON_WORDS = new Map([
  ["answers", "list"],
  ["storage", "list"],
  ["images", "list"],
  ["profile", "object"],
  ["media", "object"],
  ["globals", "object"],
  ["hostFunctions", "object"],
]);
const TEXT_WORDS = new Set(["clock", "zone", "locale"]);
const FLAG_WORDS = new Set(["time", "checks"]);

/**
 * The cases of `text`, the contents of the file `path`, and `faults`, each line that is not as the header says. A case is
 * its `name`, its `expect` lines, its project's `files` and the value of each other `@@` word it gives.
 */
export function readCases(text, path) {
  const cases = [];
  const faults = [];
  let one;
  let file;
  for (const [index, line] of text.split("\n").entries()) {
    const fault = (why) => faults.push(`${path}:${index + 1} ${why}`);
    if (line.startsWith("=== ")) {
      file = { path: "main.tease", lines: [] };
      one = { name: line.slice(4).trim(), expect: [], files: [file] };
      cases.push(one);
    } else if (one === undefined) {
      if (line.trim() !== "" && !line.startsWith("#")) fault("text before the first ===");
    } else if (!line.startsWith("@@ ")) file.lines.push(line);
    else {
      const [, word, rest] = /^@@ (\S*)\s*(.*?)\s*$/.exec(line);
      if (word === "file") {
        file = { path: rest, lines: [] };
        one.files.push(file);
        if (rest === "") fault("@@ file needs a path");
      } else setWord(one, word, rest, fault);
    }
  }
  if (cases.length === 0) faults.push(`${path}: no case: a case begins with "=== its name"`);
  for (const each of cases) each.files = projectOf(each.files);
  return { cases, faults };
}

/** The compile options of the case `one` (`readCases`); `@@ globals auto` gives none, as only a compile finds its names. */
export function optionsOf(one) {
  return {
    ...(one.images ? { images: one.images } : {}),
    ...(one.globals && one.globals !== "auto" ? { globals: Object.keys(one.globals) } : {}),
    ...(one.hostFunctions ? { builtins: Object.keys(one.hostFunctions) } : {}),
    ...(one.workLimit ? { typeAnalysisWorkLimit: one.workLimit } : {}),
  };
}

function setWord(one, word, rest, fault) {
  if (word === "expect") one.expect.push(rest);
  else if (FLAG_WORDS.has(word)) one[word] = true;
  else if (word === "media" && rest === "") one.media = {};
  else if (word === "globals" && rest === "auto") one.globals = "auto";
  else if (word === "workLimit") {
    one.workLimit = Number(rest);
    if (!(one.workLimit > 0)) fault(`@@ workLimit takes a number above 0, not ${rest}`);
  } else if (TEXT_WORDS.has(word)) {
    one[word] = rest;
    if (word === "clock" && Number.isNaN(Date.parse(rest)))
      fault(`@@ clock takes a date and time such as 2026-10-04T18:30:00Z, not ${rest}`);
  } else if (JSON_WORDS.has(word)) {
    try {
      one[word] = JSON.parse(rest);
    } catch (error) {
      return fault(`@@ ${word}: ${error.message}`);
    }
    const form = Array.isArray(one[word]) ? "list" : one[word] === null ? "null" : typeof one[word];
    if (form !== JSON_WORDS.get(word))
      fault(`@@ ${word} takes a JSON ${JSON_WORDS.get(word)}, not ${rest}`);
  } else fault(`unknown @@ ${word}`);
}

/** The files as a project's sources; an empty main.tease before a `@@ file` line is none. */
function projectOf(files) {
  return files
    .map(({ path, lines }) => ({ path, source: `${lines.join("\n").replace(/\n+$/, "")}\n` }))
    .filter(({ source }, index) => index > 0 || files.length === 1 || source.trim() !== "");
}
