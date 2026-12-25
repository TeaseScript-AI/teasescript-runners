// How the type inference's accepted record's entries are read, by the citation lint and by `entry-numbers.mjs`, and what
// a merge by union (`.gitattributes`) makes of them without a conflict. In the repository's top folder,
//
//   node tools/accepted-record/entries.mjs
//
// prints what stands twice on the record's pages (`doubledEntries`): exit 1 for a finding (`check-changed --quick` runs
// it for a changed page; the citation lint refuses the same in the whole lint).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { headingText, markdownProcessor } from "../repository-checks/markdown.mjs";
import { RECORD } from "./lines-back.mjs";

export { RECORD };

/** Whether `file`, a path from the repository's top folder, is one of the record's pages. */
export const isRecordPage = (file) =>
  file.startsWith(`${RECORD}/`) && /\.(?:md|markdown)$/u.test(file);

/** The parts each entry has once, as the beginning of the line that begins each. */
export const PARTS = ["**Rule.**", "**Reason.**", "**Source.**", "**Bounded by"];

/**
 * The entries of one record page's `text`, each `{ number, line, body, parts }`: a level-3 `r4-N` heading as the
 * doc-links check's Markdown reading parses it (`headingText`); `body`, the trimmed source up to the next heading of
 * level 3 or above; `parts`, each of `PARTS` to its body lines outside code blocks. An entry has one line of each part,
 * and a union merge keeps each line in which the two sides differ.
 */
export function entryHeadings(text) {
  const headings = [];
  const code = new Set();
  const visit = (node) => {
    if (node.type === "heading" && node.depth <= 3) headings.push(node);
    if (node.type === "code")
      for (let line = node.position.start.line; line <= node.position.end.line; line++)
        code.add(line);
    for (const child of node.children ?? []) visit(child);
  };
  visit(markdownProcessor().parse(text));
  const lines = text.split("\n");
  const entries = [];
  headings.forEach((node, index) => {
    const entry = node.depth === 3 && /^r4-(\d+)$/u.exec(headingText(node));
    if (!entry) return;
    const line = node.position.start.line;
    const end = headings[index + 1]?.position.start.line ?? lines.length + 1;
    const parts = Object.fromEntries(PARTS.map((part) => [part, []]));
    for (let at = line + 1; at < end; at++)
      for (const part of PARTS)
        if (!code.has(at) && lines[at - 1].startsWith(part)) parts[part].push(at);
    entries.push({
      number: entry[1],
      line,
      body: lines
        .slice(line, end - 1)
        .join("\n")
        .trim(),
      parts,
    });
  });
  return entries;
}

/**
 * What stands twice in the entries of `pages`, whose texts `read` gives, as diagnostics (`findings`, each with its
 * entry's `number`): each second entry heading of one number, and each entry's second line of a part. `numbers` holds
 * the entries' numbers.
 */
export function doubledEntries(pages, read) {
  const findings = [];
  const first = new Map();
  for (const fileName of pages)
    for (const { number, line, parts } of entryHeadings(read(fileName))) {
      for (const [part, [, second]] of Object.entries(parts))
        if (second !== undefined)
          findings.push({
            number,
            fileName,
            line: second,
            column: 1,
            message: `r4-${number} holds a second line that begins ${part}, as a union merge makes of two versions of one paragraph, or of two entries of one number: keep the version that holds, or give one entry the number node tools/accepted-record/entry-numbers.mjs prints`,
          });
      const earlier = first.get(number);
      if (earlier === undefined) first.set(number, `${fileName}:${line}`);
      else
        findings.push({
          number,
          fileName,
          line,
          column: 1,
          message: `r4-${number} heads a second entry of the accepted record (the first at ${earlier}), so a revision number would name two: give this entry the number node tools/accepted-record/entry-numbers.mjs prints`,
        });
    }
  return { findings, numbers: new Set(first.keys()) };
}

if (import.meta.main) {
  const pages = execFileSync("git", ["ls-files", "-z", "--", RECORD], { encoding: "utf8" })
    .split("\0")
    .filter(isRecordPage);
  const { findings } = doubledEntries(pages, (file) => readFileSync(file, "utf8"));
  for (const { fileName, line, message } of findings)
    console.log(`${fileName}:${line}: ${message}`);
  if (findings.length > 0) process.exitCode = 1;
}
