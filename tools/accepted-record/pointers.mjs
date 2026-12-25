// What the type inference's accepted record says of its entries in a second place, and the checks that hold it there:
//
//   node tools/accepted-record/pointers.mjs [--write]   (in the repository's top folder)
//
// An entry that changes an older one holds a paragraph of its own for each entry it changes,
//
//   **Changes [r4-N](page.md#r4-N)** for WHAT: what holds instead.
//
// and the older entry holds the same words from the other side, `**Changed by [r4-M](page.md#r4-M)** for WHAT: …`.
// The README's `## Index` holds one row for each entry, `| [entry](page.md#entry) | page | title |`, its title the
// entry's first bold words. The pairs come from the `Changes` paragraphs alone: that a `Changes` paragraph is missing,
// where only an entry's prose says that it changes another, is a reader's to see.
//
// It prints each pointer and row that is missing, doubled or in other words, each pointer with other text right under
// it, as a merge by union leaves it, and each `Changed by` paragraph whose newer entry has no `Changes` paragraph for
// it; then what a merge by union doubled (`doubledEntries`). With `--write` it writes the pointers and rows first, each
// where it stands or else at the end of its entry or of the index, and prints what is left. It takes out no words but a
// pointer that stands as it wraps one itself, no line but the last ending a sentence, for other text may have joined any
// other; it leaves a pointer that no `Changes` paragraph gives, and writes nothing while an entry is doubled.
// `check-changed --quick` runs it for a changed page; the citation lint gives the same findings.
//
// Exit status: 0 when nothing is left, 1 when something is.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

import { doubledEntries, isRecordPage, keyedEntries, RECORD } from "./entries.mjs";

const INDEX_PAGE = "README.md";
const INDEX_HEADING = "## Index";
/** The width the record's pages are filled to. */
const WIDTH = 120;
const COMMAND = "node tools/accepted-record/pointers.mjs --write";

const LINK = String.raw`\[((?:r4|section)-[\w-]+)\]\(([\w./-]*)#([\w-]+)\)`;
const CHANGES = new RegExp(String.raw`^\*\*Changes ${LINK}\*\* (\S.*)$`, "u");
const CHANGED_BY = new RegExp(String.raw`^\*\*Changed by ${LINK}\*\* (\S.*)$`, "u");
/** A paragraph that names itself one of the two; the owner's change of an entry has no newer entry to name. */
const EITHER = /^\*\*Change(?:s|d by)\b(?! the owner\b)/u;
/** The label of an entry's part, inside its asterisks. */
const PART = String.raw`(?:Rule|Reason|Source)\.\*|Bounded by\b|Change(?:s|d by)\b`;
/** An entry's first bold words, where they are no part's label. */
const TITLE = new RegExp(String.raw`^\*\*(?!${PART})(.+?)\*\*`, "u");
const LABEL = new RegExp(String.raw`^\*\*(?:${PART})`, "u");
const ROW = /^\| \[([^\]]+)\]\(/u;

const flat = (lines) => lines.join(" ").replace(/\s+/gu, " ").trim();

/** `text`'s links as they read on page `to`, where `from` holds them. */
const relinked = (text, from, to) =>
  text.replace(/\]\(([\w./-]*)#([\w-]+)\)/gu, (whole, file, anchor) => {
    if (file.startsWith("../")) return whole;
    const page = file === "" ? from : file;
    return `](${page === to ? "" : page}#${anchor})`;
  });

/** `text` in lines of at most `WIDTH`, none of which begins as a list, a heading or a quote does. */
function filled(text) {
  const lines = [];
  for (const word of text.split(" ")) {
    const line = lines.at(-1);
    const begins = /^(?:[-+*>|]|#+|\d+[.)])$/u.test(word);
    if (line !== undefined && (begins || line.length + 1 + word.length <= WIDTH))
      lines[lines.length - 1] = `${line} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/**
 * A page's entries, each with its title and its `Changes` and `Changed by` paragraphs, `from` and `to` 0-based. A
 * paragraph ends at an empty line, a code block or the next part's label, and not at other bold words, with which any
 * line of it can begin.
 */
function readPage(page, text) {
  const lines = text.split("\n");
  const { entries, code } = keyedEntries(text);
  return entries.map(({ key, line, end }) => {
    const paragraphs = [];
    for (let at = line; at < end - 1; at++) {
      if (lines[at].trim() === "" || code.has(at + 1)) continue;
      const from = at;
      while (
        at + 1 < end - 1 &&
        lines[at + 1].trim() !== "" &&
        !code.has(at + 2) &&
        !LABEL.test(lines[at + 1])
      )
        at++;
      paragraphs.push({ from, to: at + 1, text: flat(lines.slice(from, at + 1)) });
    }
    return {
      key,
      page,
      line,
      end: end - 1,
      title: TITLE.exec(paragraphs[0]?.text ?? "")?.[1] ?? null,
      marked: paragraphs.filter(({ text: said }) => EITHER.test(said)),
    };
  });
}

/**
 * What stands wrong in `pages` (each page's name in the record's folder to its text), as `findings`, each `{ page, line,
 * message }`; and `written`, the pages with every pointer and row that `--write` gives.
 */
export function pointers(pages) {
  const entries = [...pages].flatMap(([page, text]) => readPage(page, text));
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const findings = [];
  const say = (page, line, message) => findings.push({ page, line, message });
  /** The edits of each page: the lines `from` up to `to` replaced by `lines`. */
  const edits = new Map([...pages.keys()].map((page) => [page, []]));

  /** For each entry, the newer entries that change it, each to the pointer's paragraph. */
  const owed = new Map(entries.map(({ key }) => [key, new Map()]));
  for (const { key, page, marked } of entries)
    for (const { from, text } of marked) {
      if (text.startsWith("**Changed by")) continue;
      const [, older, file, anchor, said] = CHANGES.exec(text) ?? [];
      const target = byKey.get(older);
      if (
        target === undefined ||
        older === key ||
        anchor !== older ||
        (file || page) !== target.page
      )
        say(
          page,
          from + 1,
          `${key} holds a "Changes" paragraph that is not "**Changes [ENTRY](PAGE.md#ENTRY)** for WHAT: what holds instead", with an entry of the record`,
        );
      else if (owed.get(older).has(key))
        say(
          page,
          from + 1,
          `${key} holds a second "Changes" paragraph for ${older}: make them one`,
        );
      else {
        const link = page === target.page ? `#${key}` : `${page}#${key}`;
        const words = relinked(said, page, target.page);
        owed.get(older).set(key, `**Changed by [${key}](${link})** ${words}`);
      }
    }
  for (const { key, page, line, end, marked } of entries) {
    const lines = pages.get(page).split("\n");
    const missing = new Map(owed.get(key));
    const met = new Set();
    for (const { from, to, text } of marked) {
      if (!text.startsWith("**Changed by")) continue;
      const newer = CHANGED_BY.exec(text)?.[1];
      const pointer = owed.get(key).get(newer);
      const stands = lines.slice(from, to).join("\n");
      const wrapped = pointer === undefined ? [] : filled(pointer);
      const below = from + wrapped.length;
      const doubled = met.has(newer);
      if (pointer === undefined)
        say(
          page,
          from + 1,
          `${key} holds a "Changed by" paragraph that no "Changes" paragraph gives: write "**Changes [${key}](…)** …" in the newer entry, one for each, and run ${COMMAND}; or take this one out, where that entry has another number now`,
        );
      else if (
        !doubled &&
        below < end &&
        lines[below].trim() !== "" &&
        lines.slice(from, below).join("\n") === wrapped.join("\n")
      ) {
        say(
          page,
          below + 1,
          `${key} has text right under the pointer to ${newer}, without an empty line between them: run ${COMMAND}, or take that text out first where it is the pointer's own old words`,
        );
        edits.get(page).push({ from: below, to: below, lines: [""] });
      } else if (doubled || text !== pointer) {
        const wrong = doubled
          ? `${key} says twice that ${newer} changed it`
          : `${key} says in other words than ${newer} what that changed`;
        const own =
          stands === filled(text).join("\n") &&
          !lines.slice(from, to - 1).some((above) => /[.!?]$/u.test(above));
        say(
          page,
          from + 1,
          `${wrong}: ${own ? "" : "take this pointer's words out by hand, with any other text under it kept as a paragraph of its own, and "}run ${COMMAND}`,
        );
        if (own) edits.get(page).push({ from, to, lines: doubled ? [] : wrapped });
      }
      met.add(newer);
      missing.delete(newer);
    }
    if (missing.size === 0) continue;
    for (const newer of missing.keys())
      say(page, line, `${key} does not say that ${newer} changed it: run ${COMMAND}`);
    let from = end;
    while (lines[from - 1].trim() === "") from--;
    const added = [...missing.values()].flatMap((pointer) => ["", ...filled(pointer)]);
    // (an entry that a merge left without an empty line below it gets one)
    edits.get(page).push({ from, to: from, lines: end === from ? [...added, ""] : added });
  }

  const index = pages.get(INDEX_PAGE)?.split("\n") ?? [];
  const heading = index.indexOf(INDEX_HEADING);
  const rows = new Map();
  let last = heading;
  for (
    let at = heading + 1;
    heading !== -1 && at < index.length && !index[at].startsWith("## ");
    at++
  ) {
    if (!index[at].startsWith("|")) continue;
    last = at;
    const key = ROW.exec(index[at])?.[1];
    if (key === undefined) continue;
    const drop = { from: at, to: at + 1, lines: [] };
    if (rows.has(key))
      say(INDEX_PAGE, at + 1, `the index holds a second row of ${key}: run ${COMMAND}`);
    else if (!byKey.has(key))
      say(INDEX_PAGE, at + 1, `the index holds a row of ${key}, which is no entry: run ${COMMAND}`);
    else {
      rows.set(key, at);
      continue;
    }
    edits.get(INDEX_PAGE).push(drop);
  }
  const added = [];
  for (const { key, page, line, title } of entries) {
    if (title === null) {
      say(page, line, `${key} has no title: begin it with a sentence in bold that says its rule`);
      continue;
    }
    const cell = title.replace(/(?<!\\)\|/gu, "\\|");
    const row = `| [${key}](${page}#${key}) | ${page.replace(/\.\w+$/u, "")} | ${cell} |`;
    const at = rows.get(key);
    if (at === undefined) {
      say(page, line, `${key} has no row in the index: run ${COMMAND}`);
      added.push(row);
    } else if (index[at] !== row) {
      say(
        INDEX_PAGE,
        at + 1,
        `the index's row of ${key} is not its page and title: run ${COMMAND}`,
      );
      edits.get(INDEX_PAGE).push({ from: at, to: at + 1, lines: [row] });
    }
  }
  if (added.length > 0 && heading !== -1)
    edits.get(INDEX_PAGE).push({ from: last + 1, to: last + 1, lines: added });

  const written = new Map(
    [...pages].map(([page, text]) => {
      const lines = text.split("\n");
      // (from the page's end; at one line, what replaces it before what goes above it)
      const ordered = edits.get(page).sort((a, b) => b.from - a.from || b.to - a.to);
      for (const { from, to, lines: now } of ordered) {
        // (a paragraph taken out takes the empty line above it along)
        const start = now.length === 0 && lines[from - 1]?.trim() === "" ? from - 1 : from;
        lines.splice(start, to - start, ...now);
      }
      return [page, lines.join("\n")];
    }),
  );
  return { findings, written };
}

/** `pointers`' findings as the lint's diagnostics, on the pages in the record's folder. */
export const pointerFindings = (pages) =>
  pointers(pages).findings.map(({ page, line, message }) => ({
    fileName: `${RECORD}/${page}`,
    line,
    column: 1,
    message,
  }));

if (import.meta.main) {
  const files = execFileSync("git", ["ls-files", "-z", "--", RECORD], { encoding: "utf8" })
    .split("\0")
    .filter(isRecordPage);
  const read = () =>
    new Map(files.map((file) => [file.slice(RECORD.length + 1), readFileSync(file, "utf8")]));
  const { findings: doubled } = doubledEntries(files, (file) => readFileSync(file, "utf8"));
  if (process.argv[2] === "--write" && doubled.length === 0) {
    const pages = read();
    for (const [page, text] of pointers(pages).written)
      if (text !== pages.get(page)) writeFileSync(`${RECORD}/${page}`, text);
  }
  const findings = [...doubled, ...pointerFindings(read())];
  for (const { fileName, line, message } of findings)
    console.log(`${fileName}:${line}: ${message}`);
  if (findings.length > 0) process.exitCode = 1;
}
