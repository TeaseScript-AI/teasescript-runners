// What an issue's title and body must be (docs/DEVELOPMENT-WORKFLOW.md#issue-sizing), as `create-issue.mjs` checks and
// writes them.

const RULE =
  "a title has no prefix and states the problem or the goal in plain words, as a reader meets it " +
  "(docs/DEVELOPMENT-WORKFLOW.md#issue-sizing)";
// The longest lead-in before `: ` that counts as a prefix ("V2 compiler:", "Player Debug UI:"); a longer one is taken as
// part of the sentence ("Decide seven V30 simplifications: …"). The coordinators' definition of the prefix test.
const PREFIX_WORDS = 3;

/** The index where a run of `length` backticks starts at or after `from`; -1 when none. */
function closingRun(title, from, length) {
  for (let index = from; index < title.length;) {
    if (title[index] !== "`") {
      index++;
      continue;
    }
    let run = 1;
    while (title[index + run] === "`") run++;
    if (run === length) return index;
    index += run;
  }
  return -1;
}

/**
 * The index of the first `:` followed by whitespace or the end, outside a code span; -1 when none. A code span is a run
 * of backticks up to the next run of the same length, as CommonMark has it; a run with no such closer, or a backtick
 * after an unescaped backslash, is literal text. A backslash escapes the next backslash or backtick, so `\\` before a
 * backtick leaves the backtick unescaped; before anything else, an escaped colon included, it is a plain character.
 */
function leadColon(title) {
  for (let index = 0; index < title.length;) {
    if (title[index] === "\\" && (title[index + 1] === "`" || title[index + 1] === "\\")) {
      index += 2;
      continue;
    }
    if (title[index] === "`") {
      let run = 1;
      while (title[index + run] === "`") run++;
      const close = closingRun(title, index + run, run);
      index = close === -1 ? index + run : close + run;
      continue;
    }
    if (title[index] === ":" && (index + 1 === title.length || /\s/u.test(title[index + 1])))
      return index;
    index++;
  }
  return -1;
}

/**
 * Why a text read for a body or a comment is none to write, or undefined when it is one: empty, more often a missing
 * heredoc than a wish to clear the body, or only "null" or "undefined", a failed read's output that would replace it.
 */
export function textRefusal(text) {
  const trimmed = text.trim();
  if (trimmed === "") return "the text is empty";
  if (trimmed === "null" || trimmed === "undefined")
    return `the text is only "${trimmed}", a failed read's output, not a text`;
  return undefined;
}

/**
 * Why a title breaks the title rule, one sentence each; empty when it passes. It refuses an empty or multi-line title,
 * a leading bracketed tag (`[Docs] …`) and a lead-in of at most three words before `: ` (`V2 compiler: …`). Whether the
 * rest is plain words as a reader meets them is the author's to judge: no program decides it.
 */
export function titleRefusals(title) {
  const text = title.trim();
  if (text === "") return ["the title is empty"];
  if (/[\r\n]/u.test(text)) return ["the title has more than one line"];
  const bracket = /^\[[^\]]*\]/u.exec(text);
  if (bracket)
    return [
      `the title starts with the tag "${bracket[0]}": ${RULE}; drop the tag, the labels carry it`,
    ];
  const colon = leadColon(text);
  if (colon > 0) {
    const lead = text.slice(0, colon).trim();
    if (lead.split(/\s+/u).length <= PREFIX_WORDS)
      return [
        `the title starts with the prefix "${lead}:": ${RULE}; drop the prefix or make it part of the sentence`,
      ];
  }
  return [];
}

// CommonMark's fences: an opener is up to three spaces and three or more backticks or tildes, with an info string that
// for backticks holds none; a closer is the opener's character, at least as many, and nothing after but spaces or tabs.
const FENCE_OPEN = /^ {0,3}(?:(`{3,})[^`]*|(~{3,})[\s\S]*)$/u;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;
const HEADING = /^### +(.*?)[ \t]*(?:#+[ \t]*)?$/u;

/**
 * `{ body, refusals }` for `form` (a forge issue template) from `text`, whose sections open with `### <heading>`, a
 * field's label in any case or its id. The body: each non-empty field as `### <label>`, in the form's order, then
 * `Filed by: <filedBy>`. Refused: text before the first heading, an unknown or repeated heading, an empty required
 * field, a `Filed by:` line of the text's own (at the line's start; indented, it is code), an unclosed fence.
 */
export function issueBody(form, text, filedBy) {
  const fields = (form.body ?? []).filter(
    (field) => field.type === "textarea" || field.type === "input",
  );
  const byKey = new Map();
  for (const field of fields) {
    byKey.set(field.id.toLowerCase(), field);
    byKey.set(field.attributes.label.toLowerCase(), field);
  }
  const refusals = [];
  const contents = new Map();
  let started = false;
  let preface = false;
  let current = null;
  let lines = [];
  let fence = null;
  let filedByLine = false;
  const close = () => {
    // Only blank lines go: the first and last lines' spaces are part of their content (an indented code block).
    const content = lines
      .join("\n")
      .replace(/^(?:[ \t]*\n)+/u, "")
      .replace(/(?:\n[ \t]*)+$/u, "");
    if (current !== null) contents.set(current, /^[ \t]*$/u.test(content) ? "" : content);
    lines = [];
  };
  for (const line of text.replace(/\r\n?/gu, "\n").split("\n")) {
    let heading = null;
    if (fence !== null) {
      const closer = FENCE_CLOSE.exec(line)?.[1];
      if (closer !== undefined && closer[0] === fence[0] && closer.length >= fence.length)
        fence = null;
    } else {
      const opener = FENCE_OPEN.exec(line);
      if (opener) fence = opener[1] ?? opener[2];
      else {
        heading = HEADING.exec(line);
        filedByLine ||= /^Filed by:/iu.test(line);
      }
    }
    if (heading) {
      close();
      started = true;
      const field = byKey.get(heading[1].toLowerCase());
      current = null;
      if (field === undefined) refusals.push(`unknown heading "### ${heading[1]}"`);
      else if (contents.has(field))
        refusals.push(`the heading "${field.attributes.label}" appears twice`);
      else current = field;
      continue;
    }
    if (!started) preface ||= line.trim() !== "";
    else if (current !== null) lines.push(line);
  }
  close();
  if (preface) refusals.unshift("there is text before the first heading");
  for (const field of fields)
    if (field.validations?.required && !contents.get(field))
      refusals.push(`the required field "${field.attributes.label}" is empty`);
  if (refusals.some((refusal) => refusal.startsWith("unknown heading")))
    refusals.push(
      `the headings of the form "${form.name}": ${fields.map((field) => field.attributes.label).join(", ")}`,
    );
  if (filedBy.trim() === "" || /[\r\n]/u.test(filedBy))
    refusals.push("--filed-by is empty or has more than one line");
  if (filedByLine)
    refusals.push('the text has a "Filed by:" line: drop it; --filed-by writes the closing one');
  if (fence !== null)
    refusals.push(
      `a code fence (${fence}) is not closed, so the closing "Filed by:" line would fall inside it`,
    );
  const sections = fields
    .filter((field) => contents.get(field))
    .map((field) => `### ${field.attributes.label}\n\n${contents.get(field)}`);
  return { body: [...sections, `Filed by: ${filedBy.trim()}`].join("\n\n"), refusals };
}
