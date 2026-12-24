// How the type inference's accepted record's entries are read, by the citation lint and by `entry-numbers.mjs`.

import { headingText, markdownProcessor } from "../repository-checks/markdown.mjs";

/** The accepted record's folder of pages. */
export const RECORD = "docs/specifications/type-inference-accepted-record";

/** Whether `file`, a path from the repository's top folder, is one of the record's pages. */
export const isRecordPage = (file) =>
  file.startsWith(`${RECORD}/`) && /\.(?:md|markdown)$/u.test(file);

/** The parts each entry has once, as the line that begins each. */
export const PARTS = ["**Rule.**", "**Reason.**", "**Source.**"];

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
