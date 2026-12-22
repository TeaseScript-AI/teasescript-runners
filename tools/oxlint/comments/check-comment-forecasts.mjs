// A comment says what the code does now and never forecasts later work (IMPLEMENTATION-AND-REVIEW.md "Code that does
// not mislead", #1977). Its comment rules read comments only, never strings or code, in the linted files and in `.vue`
// files' `<script>` blocks. A citation of a repository record matches no form: a bare `#N`, a completed stage, `PR N`,
// "(as) before #N". The old design record is not in the repository (#1977), so a reference to it is no citation: a
// line of any file Git lists, documents, strings and code included, that names it and then a revision or a section, on
// it or the next line, is refused (`citingLines`, #2372); a revision number written as `r4.N` names the accepted
// record's entry `r4-N`, so outside the record's own pages one with no such entry is refused (#2393), and on them a
// second heading of one number, or an entry's second Rule, Reason or Source line, is refused (#5350); a section
// number stands right after a document's name, outside the paths `outsideSectionRule` names (`unnamedSectionsIn`,
// #2404); and the forms of `COUNTED_CITATIONS` have each file's exact count in comments in `comment-citations.json`,
// which may only fall. A comment that points at the accepted record
// (`docs/specifications/type-inference-accepted-record/<page>.md#<anchor>`, #2089) names an anchor of a record page
// Git lists, read and slugged as the doc-links check reads them (#2422); that check reads Markdown only and never sees
// a comment. A label of the port plan or the research design (`S9b`,
// `C9`, `AD-1`) in a comment of the type core's modules, or in printed test text (`printedTexts`: a test's title, a
// `measures` or `authority` value, #2423), has a row in the record's glossary. Test titles and source comments outside
// `docs/` describe behavior, not the review that found it. For titles the rule reads literal parts, including fixed
// template text, not interpolations or data supplying a title, such as object keys or map values. A bare `(R2)` or
// `(R2.1)` is not a review reference by itself: those shapes also name accepted requirements. The review rule skips
// backtick code spans in comments, not in printed titles.
// `comment-forecasts-allowed.json` lists the forecasts this check accepts, and every entry must still be found.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { entryHeadings, isRecordPage, RECORD } from "../../accepted-record/entries.mjs";
import { headingAnchors, markdownProcessor } from "../../repository-checks/markdown.mjs";
import { ts } from "ts-morph";
import { checkedFiles, commentGroups, fileComments, scriptsOf } from "./comments.mjs";

/** The forms of a forecast, #1977's list, each one pattern over a comment's text. */
export const FORECASTS = [
  { form: "until #N", pattern: /\buntil #\d+/iu },
  {
    form: "until a package or stage",
    pattern: /\buntil (?:L\d[a-z]?(?:\.\d+)?|activation|stage \S+)/iu,
  },
  { form: "once #N", pattern: /\bonce #\d+/iu },
  {
    form: "when or after #N lands or merges",
    pattern: /\b(?:when|after) #\d+ (?:lands|merges|is merged)\b/iu,
  },
  { form: "will be replaced", pattern: /\bwill be replaced\b/iu },
  { form: "which replaces this", pattern: /\bwhich replaces this\b/iu },
  { form: "TODO or its kin", pattern: /\b(?:TODO|FIXME|XXX|HACK)\b/u },
];

/** The old design record's name, as a whole word: no letter or digit on either side. */
const RECORD_NAME = /(?<![\p{L}\p{N}])TABLE(?![\p{L}\p{N}])/gu;

/** The old record's whole-word revision 4 marker or a section mark. */
const REVISION_OR_SECTION = /(?<![\p{L}\p{N}])r4(?![\p{L}\p{N}])|§/u;

/**
 * The lines of `text` that cite the old design record, each as its 0-based index and where its first name stands: a
 * line that holds the record's name and later a revision or a section, or whose next line holds one anywhere, a
 * citation wrapped over a line break. What stands between does not count, markup and words alike, so no spelling
 * between the two escapes. Its cost: a line that names the old record together with a revision or a section on it or
 * the next line is refused, in prose too. A citation over three or more lines, in another letter case, or inside a
 * longer word is outside this rule. One pass over the lines.
 */
function citingLines(text) {
  const lines = text.split("\n");
  const found = [];
  for (const [index, line] of lines.entries()) {
    const at = line.search(RECORD_NAME);
    // (from the name's second letter: a revision as a whole word cannot start inside it)
    if (
      at !== -1 &&
      (REVISION_OR_SECTION.test(line.slice(at + 1)) ||
        (index + 1 < lines.length && REVISION_OR_SECTION.test(lines[index + 1])))
    )
      found.push({ index, at, line });
  }
  return found;
}

/** The one file whose text holds such citations on purpose: this check's own test, whose fixtures must be ones. */
export const CITATION_FIXTURES = "tools/oxlint/comments/check-comment-forecasts.test.mjs";

/** The citations whose count per file in comments may only shrink, each counted in a comment's text. */
const COUNTED_CITATIONS = {
  // (the revision rule's own token, so the lint has one reading of a revision number)
  "bare r4.N": (text) => text.match(REVISION_NUMBER)?.length ?? 0,
  // (each occurrence of the record's name on a line that cites nothing; a citing line the text check refuses)
  "other TABLE": (text) => {
    const citing = new Set(citingLines(text).map(({ index }) => index));
    return text
      .split("\n")
      .reduce(
        (n, line, index) => (citing.has(index) ? n : n + (line.match(RECORD_NAME)?.length ?? 0)),
        0,
      );
  },
};

/** The type core's modules, whose comments' labels the record's glossary defines. */
const CORE = "src/type-inference/core/";

/**
 * A port-plan or research label: a step, an id, a checkpoint, the plan or a plan document. A section number (`V30 §3`)
 * is not a label.
 */
const LABEL =
  /\b(?:S\d-[A-Z]+(?:-[A-Z]+)*|S\d{1,2}[a-z]?|[A-Z]{1,2}\d{1,3}[a-z]?|AD-\d|PLAN|checkpoint \d+)\b/gu;
const ISSUE_RULE = /#\d+\s+(R\d+)\b(?!-)/dgu;

const REVIEWERS = "Codex|Astra|Sol|Fable|Opus";
const NUMBERED_ROUND = String.raw`[Rr]ound\s+\d+\b`;
const REVIEW_REFERENCE = new RegExp(
  String.raw`\b(?:${REVIEWERS})(?:['’]s)?\s+(?:(?:code|design|final|recheck)\s+)?(?:reviews?\b|${NUMBERED_ROUND}|r\d+\b)|\b(?:${REVIEWERS})(?:['’]s)?\s+[A-Z]{1,2}\d{1,3}[a-z]?\b|\b[Rr]eviews?[\s,:]+${NUMBERED_ROUND}|\b${NUMBERED_ROUND}[\s,:]+[Rr]eviews?\b|\br\d+\b(?![.-]\w)|\bR\d+-\d{2}\b` +
    String.raw`|\b(?:[Tt]he\s+(?:lead|coordinator)['’]s\s+ruling|[Rr]uled\s+by\s+the\s+(?:lead|coordinator))\b`,
  "u",
);
/**
 * A reference into a plan that no repository document defines, reserved in comments and test titles wherever it
 * stands: a plan's stage (`session split S2`), its head (`HEAD 0`; `docs/ORCHESTRATION.md` defines the term, and
 * documents are not read) or an owner question's answer (`Q1 B`, its letter alone, so `Q1 Budget` passes). Text in a
 * comment's code spans is not read.
 */
const PLAN_REFERENCE = /\b[Ss]ession\s+split\s+S\d+\b|\bHEAD\s+0\b|\bQ\d+\s+[A-Z](?![\p{L}\p{N}])/u;
/**
 * The same, with a step named by a letter and a number after an issue or a plan's word (`#1963 L4`, `#2831's slice B2`,
 * `decision D7`). An issue's rule (`#1072 R26`, as `ISSUE_RULE` reads it) and a name of `NO_LABELS` pass; a step
 * without a word or an issue before it (`S2`) is not read.
 */
const STEP_REFERENCE = new RegExp(
  String.raw`${PLAN_REFERENCE.source}|(?:#\d+(?:['’]s)?\s+(?:(?:slice|stage|step|decision|limit)\s+)?(?!R\d)|\b(?:slice|stage|step|decision|limit)\s+)(?!(?:V30|V8|RE2)(?![\p{L}\p{N}]))[A-Z]\d+[a-z]?(?:\.\d+[a-z]?)*(?![\p{L}\p{N}])`,
  "u",
);
/**
 * The runtime and Playroom side's folders and files (`docs/ORCHESTRATION.md`; of `tests/helpers/`, its folders).
 */
const RUNTIME_SIDE =
  /^(?:(?:src\/runtime|player|playground|examples|benchmarks|tests\/(?:player|bridge|runtime|generated-play|playground|helpers\/(?:player|bridge|generated-play))|tools\/(?:player-gate|player-smoke|generated-build|generated-comparison|deep-save-route))\/|tools\/(?:player-[^/]*|benchmark-runtime|session-work-census|activation-work-checks|debug-export)\.mjs$)/u;
/** The plan references blanked in `fileName`'s printed text before its glossary labels are read. */
const glossaryMaskIn = (fileName) =>
  RUNTIME_SIDE.test(fileName) ? STEP_REFERENCE : PLAN_REFERENCE;

/**
 * A reviewer, round, pull request (for example #1422 or #1027), owner's review or step's review right before an ID
 * makes it a finding reference, not a glossary label. A more distant ID or a decision ID still counts.
 */
const REVIEWED =
  /(?:(?:\b(?:Codex|Astra|Sol|Fable|Opus)(?:'s)?(?:\s+(?:recheck\s+)?(?:r\d+(?:[–-]r\d+)?|round \d+|reviews?|final))?(?:'s)?|\br\d+(?:'s)?|\bround \d+)\s+(?:[A-Z]{1,2}\d{1,3}[a-z]?(?:\/|, | and ))*|(?:#\d+(?:'s)?|\bowner's (?:reviewer's|review)|\bS\d{1,2}[a-z]?'s)\s+(?:[A-Z]{1,2}\d{1,3}[a-z]?(?:\/| and ))*|\b[A-Z]{1,2}\d{1,3}[a-z]?-)$/u;

/** A named review or compact round suffix after an ID also identifies a finding reference. */
const REVIEWED_AFTER = new RegExp(String.raw`^(?: of (?:${REVIEWERS})'s review|-r\d)`, "u");

/** Names that are no labels: a repository document (`V30`), an engine (`V8`) and a regex library (`RE2`). */
const NO_LABELS = new Set(["V30", "V8", "RE2"]);

/**
 * Each glossary label with its offset, excluding known names and numbered issue-rule citations, and, in a printed
 * value (`reviewed`), an id a review reference stands around; a title's and a comment's are still read.
 */
function labelsInText(text, reviewed = false) {
  const found = [];
  const citedRules = new Set(Array.from(text.matchAll(ISSUE_RULE), (match) => match.indices[1][0]));
  for (const match of text.matchAll(LABEL)) {
    const before = text.slice(Math.max(0, match.index - 60), match.index).replace(/\s+/gu, " ");
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 30);
    if (reviewed && (REVIEWED.test(before) || REVIEWED_AFTER.test(after))) continue;
    if (NO_LABELS.has(match[0]) || citedRules.has(match.index)) continue;
    found.push({ index: match.index, label: match[0] });
  }
  return found;
}

/** Each label in `text`'s comments, with its line. */
export function labelsIn(fileName, text) {
  return fileComments(fileName, text).flatMap((comment) =>
    labelsInText(comment.text).map(({ index, label }) => ({
      line: comment.line + comment.text.slice(0, index).split("\n").length - 1,
      label,
    })),
  );
}

/** The callees whose first argument is a test's title, alone or before `.skip`, `.only` or `.todo`. */
const TEST_CALLEES = new Set(["test", "it", "describe", "suite"]);

/** The properties whose value is printed text: a work family's `measures`, a shadow group's `authority`. */
const PRINTED_PROPERTIES = new Set(["measures", "authority"]);

/**
 * The printed text of `text`, the whole of file `fileName`: each literal part, with its first line, of a test's title
 * (the first argument of a call to `test`, `it`, `describe` or `suite`, or to a property of those names, before
 * `.skip`, `.only` or `.todo` or not) and of a `measures` or `authority` property's value. A part is a string, a
 * template's text (not its `${}` expressions), either side of a `+`, inside parentheses or what TypeScript erases (an
 * `as` or angle-bracket assertion, `satisfies`, a non-null assertion), or what an arrow function's expression body
 * gives; any other expression is not read. A property is an object's or a class's, named by an
 * identifier, a string, or a string in brackets (`["measures"]`). Names and parts are read with their escapes
 * resolved; a part with an escape reports its first line.
 */
export function printedTexts(fileName, text) {
  // A file with none of the names, and no backslash that could spell one, has none of these positions.
  if (!/\\|\b(?:test|it|describe|suite|measures|authority)\b/u.test(text)) return [];
  const parts = [];
  for (const { source, text: script, lineOffset } of scriptsOf(fileName, text)) {
    const part = (node, from, to, title) => {
      const start = node.getStart(source) + from;
      parts.push({
        title,
        line: source.getLineAndCharacterOfPosition(start).line + 1 + lineOffset,
        text: script.slice(start, node.end - to).includes("\\")
          ? node.text.replace(/\r\n?|[\n\u2028\u2029]/gu, " ")
          : node.text,
      });
    };
    const read = (node, title) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
        part(node, 1, 1, title);
      else if (ts.isTemplateExpression(node)) {
        part(node.head, 1, 2, title);
        for (const span of node.templateSpans)
          part(span.literal, 1, ts.isTemplateTail(span.literal) ? 1 : 2, title);
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusToken
      ) {
        read(node.left, title);
        read(node.right, title);
      } else if (
        ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isTypeAssertionExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isNonNullExpression(node)
      )
        read(node.expression, title);
      else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) read(node.body, title);
    };
    const isTestCallee = (callee) => {
      const named = (node) =>
        (ts.isIdentifier(node) && TEST_CALLEES.has(node.text)) ||
        (ts.isPropertyAccessExpression(node) && TEST_CALLEES.has(node.name.text));
      return (
        named(callee) ||
        (ts.isPropertyAccessExpression(callee) &&
          ["skip", "only", "todo"].includes(callee.name.text) &&
          named(callee.expression))
      );
    };
    const propertyName = (name) =>
      ts.isComputedPropertyName(name)
        ? ts.isStringLiteralLike(name.expression)
          ? name.expression.text
          : undefined
        : ts.isIdentifier(name) || ts.isStringLiteral(name)
          ? name.text
          : undefined;
    const visit = (node) => {
      if (ts.isCallExpression(node) && node.arguments.length > 0 && isTestCallee(node.expression))
        read(node.arguments[0], true);
      if (
        (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
        node.initializer &&
        PRINTED_PROPERTIES.has(propertyName(node.name))
      )
        read(node.initializer, false);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return parts;
}

/** Each glossary label in a printed part, with its line. */
export function printedLabelsIn(part) {
  return labelsInText(part.text, !part.title).map(({ index, label }) => ({
    line: part.line + part.text.slice(0, index).split("\n").length - 1,
    label,
  }));
}

/** The glossary's rows in the record's `README.md`: each label of its `## Labels` table, with its line. */
export function glossaryRows(readme) {
  const lines = readme.split("\n");
  const start = lines.findIndex((line) => line === "## Labels");
  const rows = new Map();
  if (start === -1) return rows;
  for (let index = start + 1; index < lines.length && !lines[index].startsWith("## "); index++) {
    const row = /^\| `([^`]+)` \|/u.exec(lines[index]);
    if (row) rows.set(row[1], index + 1);
  }
  return rows;
}

/**
 * Each carried label (`carried`, with its file and line: the core's comments' labels, and every file's printed text's,
 * those marked `printed`) that the glossary has no row for.
 */
export function glossaryFindings(carried, glossary) {
  return carried
    .filter(({ label }) => !glossary.has(label))
    .map(({ fileName, line, label, printed }) => ({
      fileName,
      line,
      column: 1,
      message: `${printed ? "a test's title or a measures or authority string" : "a comment"} carries the label ${label}, which the accepted record's glossary does not define (${RECORD}/README.md, Labels)`,
    }));
}

/** The forecasts in `text`'s comments: each comment line's form and text. */
export function forecastsIn(fileName, text) {
  return forecastsInComments(fileComments(fileName, text));
}

function forecastsInComments(comments) {
  const found = [];
  for (const comment of comments) {
    // A forecast can span the lines of a block comment, so each comment is read whole, joined by spaces.
    const whole = comment.text
      .replace(/^\/\/|^\/\*+|\*+\/$/gu, "")
      .replace(/\s*\n\s*\*?\s*/gu, " ");
    for (const { form, pattern } of FORECASTS) {
      const match = pattern.exec(whole);
      if (match) found.push({ line: comment.line, form, text: match[0] });
    }
  }
  return found;
}

/** The first match of `pattern` in `text`, as a finding that `subject` carries a `kind`; `instead` says what to write. */
function referenceFinding(pattern, kind, instead, fileName, text, line, subject) {
  const match = pattern.exec(text);
  if (!match) return undefined;
  return {
    fileName,
    line: line + text.slice(0, match.index).split(/\r\n|[\r\n\u2028\u2029]/u).length - 1,
    column: 1,
    message: `${subject} carries the ${kind} "${match[0].replace(/\s+/gu, " ")}": ${instead}`,
  };
}
const reviewFinding = (...found) =>
  referenceFinding(
    REVIEW_REFERENCE,
    "review reference",
    "describe the behavior, not which review found it",
    ...found,
  );
const planFinding = (what, fileName, ...found) =>
  referenceFinding(
    STEP_REFERENCE,
    "plan reference",
    `it names a plan's step or an owner's answer the repository does not hold, so say what ${what}; if the words mean something else, reword them`,
    fileName,
    ...found,
  );
/** A plan reference's text blanked, so that a glossary label inside it (`S2`) is not reported a second time. */
const withoutPlanReferences = (fileName, text) =>
  text.replace(new RegExp(glossaryMaskIn(fileName).source, "gu"), (match) =>
    " ".repeat(match.length),
  );

/** Each counted citation's number of occurrences in `text`'s comments. */
export function citationCounts(fileName, text) {
  const counts = {};
  for (const comment of fileComments(fileName, text))
    for (const [citation, count] of Object.entries(COUNTED_CITATIONS)) {
      const n = count(comment.text);
      if (n > 0) counts[citation] = (counts[citation] ?? 0) + n;
    }
  return counts;
}

/**
 * Each record page's anchors by its path under the record's folder (`sharing.md`, `nested/entry.markdown`): `pages`
 * maps that path to the page's text, read as the doc-links check reads it (`headingAnchors`).
 */
export function recordAnchors(pages) {
  const markdown = markdownProcessor();
  return new Map([...pages].map(([page, text]) => [page, headingAnchors(markdown.parse(text))]));
}

/**
 * Each pointer at the accepted record in `text`'s comments whose anchor is none of the page it names, with its line;
 * `anchors` maps a page's path under the record's folder to its anchors (`recordAnchors`). A pointer names its page by
 * that path, nested folders and either extension included; a pointer at the record's old single page names none. A
 * mention of the record in another form (its folder, a page without an anchor) is not read.
 */
export function unresolvedPointers(fileName, text, anchors) {
  const pointer = new RegExp(
    `${RECORD.replaceAll(".", "\\.")}(?:/([\\w-]+(?:/[\\w-]+)*\\.(?:md|markdown))|\\.md)#([\\w-]+)`,
    "gu",
  );
  const found = [];
  for (const comment of fileComments(fileName, text))
    for (const [, page, anchor] of comment.text.matchAll(pointer))
      if (!anchors.get(page)?.has(anchor)) found.push({ line: comment.line, page, anchor });
  return found;
}

/** A dotted revision 4 entry number in text names the accepted record's hyphenated entry anchor. */
const REVISION_NUMBER = /(?<![\p{L}\p{N}.])r4\.(\d+)(?!\p{N})/gu;

/** The accepted record's entries by number (`entryHeadings`); `pages` holds the pages' texts. */
export function recordEntries(pages) {
  return new Set(pages.flatMap((page) => entryHeadings(page).map(({ number }) => number)));
}

/**
 * A range's short second end right after a revision number (the `–66` after a number 63): a dash, then digits that
 * no letter, digit or `.` and digit follows. A spaced dash or `to` makes no range.
 */
const SHORT_END = /[–-](\d+)(?![\p{L}\p{N}]|\.\p{N})/uy;

/**
 * Each revision number in `text`, the whole of file `fileName`, that names no entry of `entries`, with its line. Each
 * end of a range is a number of its own, a short second end (`SHORT_END`) included. The record's own pages, which name revisions an entry superseded, and the
 * lint's test are outside the rule; it proves that the entry exists, not that it carries the claim.
 */
export function unresolvedRevisionsIn(fileName, text, entries) {
  if (fileName === CITATION_FIXTURES || isRecordPage(fileName)) return [];
  const found = [];
  let line = 1;
  let counted = 0;
  for (const match of text.matchAll(REVISION_NUMBER)) {
    // (read from the number's end in the whole text, so the end's digits and the edge after them are its own)
    SHORT_END.lastIndex = match.index + match[0].length;
    const short = SHORT_END.exec(text);
    const missing = [match[1], short?.[1]].filter(
      (number) => number !== undefined && !entries.has(number),
    );
    if (missing.length === 0) continue;
    for (
      let at = text.indexOf("\n", counted);
      at !== -1 && at < match.index;
      at = text.indexOf("\n", at + 1)
    )
      line += 1;
    counted = match.index;
    for (const number of missing) found.push({ line, number });
  }
  return found;
}

/**
 * A section number: `§` or `§§`, then spaces or tabs, then a digit; a `§` before anything else (a test source's
 * cursor mark) is none. The one reading of a section number, for `unnamedSectionsIn`, which any other count of them
 * calls. The old record's rule reads a wider set on purpose (`REVISION_OR_SECTION`: any `§` beside its name), so a
 * line that names the old record and then a section number gets a finding from each rule.
 */
const SECTION_NUMBER = /§§?[ \t]*[0-9]/gu;

/**
 * The section lists a section number may stand in, a closed set: a document's name, one space, `§` or `§§` and a
 * whole number (dotted parts, a letter, a range), then any further `, §N`, ` and §N`, `, and §N` or ` or §N`, on one
 * line.
 * `V30` and `ADR NNNN` are the repository's documents; a section of any other document, the port plan's (`S3`,
 * `S6-CARRIERS`) included, is outside the repository.
 */
const NAMED_SECTIONS = (() => {
  // (a number ends where no letter or digit follows, and no `.`, `–` or `-` before a digit)
  const number = String.raw`\d+(?:\.\d+)*[a-z]?(?:[–-]\d+(?:\.\d+)*[a-z]?)?(?![\p{L}\p{N}]|[.–-]\p{N})`;
  return new RegExp(
    String.raw`(?<![\p{L}\p{N}])(?:V30|ADR \d{4}) §§?${number}(?:(?:, | and |, and | or )§${number})*`,
    "gu",
  );
})();

/**
 * The files outside the section rule: documents, whose bare section numbers name their own sections; `src/`, whose
 * comments #2209 rewrites; the expectation set's cell ids inside recorded data whose bytes `MANIFEST.md` fixes; and
 * this lint's test.
 */
const outsideSectionRule = (file) =>
  file.startsWith("docs/") ||
  file.startsWith("src/") ||
  file === "tests/fixtures/type-core/cells.jsonl" ||
  file === CITATION_FIXTURES;

/**
 * Each section number in `text`, the whole of file `fileName`, that stands in no section list after a document's
 * name (`NAMED_SECTIONS`), with its line and the number as written. It proves the form, not that the section exists
 * or carries the sentence's claim.
 */
export function unnamedSectionsIn(fileName, text) {
  if (outsideSectionRule(fileName) || !text.includes("§")) return [];
  const named = new Set();
  for (const list of text.matchAll(NAMED_SECTIONS))
    for (const mark of list[0].matchAll(/§§?/gu)) named.add(list.index + mark.index);
  const found = [];
  let line = 1;
  let counted = 0;
  for (const match of text.matchAll(SECTION_NUMBER)) {
    if (named.has(match.index)) continue;
    for (
      let at = text.indexOf("\n", counted);
      at !== -1 && at < match.index;
      at = text.indexOf("\n", at + 1)
    )
      line += 1;
    counted = match.index;
    found.push({
      line,
      section: /§§?[ \t]*[\d.]*\d/uy.exec(text.slice(match.index))[0].replace(/[ \t]+/gu, " "),
    });
  }
  return found;
}

/**
 * Each line of `text`, the whole of file `fileName`, that cites the old design record (`citingLines`), with its
 * 1-based line and its text from the record's name.
 */
export function tableCitationsIn(fileName, text) {
  if (fileName === CITATION_FIXTURES || !text.includes("TABLE")) return [];
  return citingLines(text).map(({ index, at, line }) => ({
    line: index + 1,
    text: line.slice(at).trim(),
  }));
}

/**
 * The files Git lists in `root` (tracked, and untracked but not ignored) that are regular files, as `doc-links.mjs`
 * reads them. A name is decoded whole, a leading byte order mark kept; a failed `git` throws, and so does a listed name
 * that is not UTF-8, which could not be read unchanged.
 */
export function listedFiles(root) {
  const listing = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"],
    { cwd: root, maxBuffer: 1 << 28 },
  );
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const files = [];
  for (let start = 0, end; (end = listing.indexOf(0, start)) !== -1; start = end + 1) {
    const bytes = listing.subarray(start, end);
    let file;
    try {
      file = utf8.decode(bytes);
    } catch {
      throw new Error(
        `git lists a file whose name is not UTF-8 (${JSON.stringify(bytes.toString("latin1"))}): rename it, so the citation checks can read it`,
      );
    }
    if (lstatSync(resolve(root, file), { throwIfNoEntry: false })?.isFile()) files.push(file);
  }
  return files;
}

/**
 * The diagnostics of the two rules that read `text`, the whole of file `fileName`, alone: each citation of the old
 * design record (`tableCitationsIn`) and each section number outside a section list (`unnamedSectionsIn`). A file with
 * a NUL byte is binary: neither reads it.
 */
function textCitationFindings(fileName, text) {
  if (text.includes("\0")) return [];
  return [
    ...tableCitationsIn(fileName, text).map(({ line, text: citation }) => ({
      fileName,
      line,
      column: 1,
      message: `"${citation.length > 60 ? `${citation.slice(0, 60)}…` : citation}": a line that names the old design record and then a revision or a section of it cites a record that is not in the repository; state the fact, or point at the accepted record, an issue or a merged pull request, and in prose about the old record keep any revision or section off its line and the next`,
    })),
    ...unnamedSectionsIn(fileName, text).map(({ line, section }) => ({
      fileName,
      line,
      column: 1,
      message: `"${section}": a section number without a repository document's name right before it (written "V30 §N" or "ADR NNNN §N") names a document outside the repository; state the fact, write the name before it, or point at the accepted record, an issue or a merged pull request`,
    })),
  ];
}

/**
 * Each second entry heading of one number, or entry with a part's line twice, on the record pages Git lists; then each
 * citation of the old design record, revision number with no entry (`unresolvedRevisionsIn`) and section number outside
 * a section list (`unnamedSectionsIn`) in `files` (default `listedFiles(root)`), as diagnostics. A file with a NUL byte
 * is binary: the revision rule reads it too, the other two do not.
 */
export function listedTextFindings(root, files = listedFiles(root)) {
  const read = (file) => readFileSync(resolve(root, file), "utf8");
  const findings = [];
  const first = new Map();
  for (const file of files.filter(isRecordPage))
    for (const { number, line, parts } of entryHeadings(read(file))) {
      for (const [part, [, second]] of Object.entries(parts))
        if (second !== undefined)
          findings.push({
            fileName: file,
            line: second,
            column: 1,
            message: `r4-${number} holds a second line that begins ${part}, as a union merge of two entries of one number makes: give one entry the number node tools/accepted-record/entry-numbers.mjs prints`,
          });
      const earlier = first.get(number);
      if (earlier === undefined) first.set(number, `${file}:${line}`);
      else
        findings.push({
          fileName: file,
          line,
          column: 1,
          message: `r4-${number} heads a second entry of the accepted record (the first at ${earlier}), so a revision number would name two: give this entry the number node tools/accepted-record/entry-numbers.mjs prints`,
        });
    }
  const entries = new Set(first.keys());
  for (const file of files) {
    const text = read(file);
    for (const { line, number } of unresolvedRevisionsIn(file, text, entries))
      findings.push({
        fileName: file,
        line,
        column: 1,
        message: `revision ${number} names no entry of the accepted record (${RECORD}, headings r4-N): state the fact, or point at an entry, an issue or a merged pull request`,
      });
    findings.push(...textCitationFindings(file, text));
  }
  return findings;
}

/** This check's JSON file `name`, beside it. */
const readJson = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));

/**
 * The diagnostics of the rules that read file `fileName`'s `comments` (`fileComments` of its `text`) alone, in this
 * order: outside `docs/`, a review reference in a comment and a plan reference in a comment group; then each forecast
 * that no entry of `allowed` accepts. An entry of the same file, form and text whose index `used` does not hold accepts
 * one, and its index joins `used`.
 */
function commentFindings(fileName, text, comments, allowed, used) {
  const findings = [];
  if (!fileName.startsWith("docs/")) {
    for (const comment of comments) {
      const prose = comment.text
        .replace(/^([^\S\r\n\u2028\u2029]*)\*(?!\/)/gmu, "$1 ")
        .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/gu, (span) =>
          span.replace(/[^\r\n\u2028\u2029]/gu, "\0"),
        );
      const finding = reviewFinding(fileName, prose, comment.line, "a comment");
      if (finding) findings.push(finding);
    }
    // A plan reference is read per comment group, so that one wrapped across consecutive `//` lines is seen whole.
    for (const group of commentGroups(fileName, text)) {
      const prose = group.raw
        .replace(/^([ \t]*)(?:\/\/+|\*(?!\/))/gmu, "$1 ")
        .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/gu, (span) =>
          span.replace(/[^\r\n]/gu, "\0"),
        );
      const plan = planFinding("the line relies on", fileName, prose, group.line, "a comment");
      if (plan) findings.push(plan);
    }
  }
  for (const forecast of forecastsInComments(comments)) {
    const entry = allowed.findIndex(
      (item, index) =>
        !used.has(index) &&
        item.file === fileName &&
        item.form === forecast.form &&
        item.text === forecast.text,
    );
    if (entry !== -1) used.add(entry);
    else
      findings.push({
        fileName,
        line: forecast.line,
        column: 1,
        message: `a comment forecasts later work ("${forecast.text}", form "${forecast.form}"): say what holds now, and keep the plan in its issue`,
      });
  }
  return findings;
}

/**
 * A printed part's (`printedTexts`) review reference and, outside `docs/`, its plan reference, each `undefined` when
 * it has none; only a test's title has them.
 */
function titleFindings(fileName, part) {
  if (!part.title) return [undefined, undefined];
  return [
    reviewFinding(fileName, part.text, part.line, "a test's title"),
    fileName.startsWith("docs/")
      ? undefined
      : planFinding("the test shows", fileName, part.text, part.line, "a test's title"),
  ];
}

/**
 * The diagnostics of this check's rules that read file `fileName` alone, its `text` and the allowed list, which
 * `run.mjs --files` runs: the rules that read other files (unfound allowed entries, citation counts, the accepted
 * record's anchors, entries and glossary) are `checkCommentForecasts`'s alone.
 */
export function oneFileFindings(fileName, text) {
  const findings = commentFindings(
    fileName,
    text,
    fileComments(fileName, text),
    readJson("./comment-forecasts-allowed.json"),
    new Set(),
  );
  for (const part of printedTexts(fileName, text))
    findings.push(...titleFindings(fileName, part).filter(Boolean));
  return [...findings, ...textCitationFindings(fileName, text)];
}

/**
 * Every forecast not in the allowlist, every allowlist entry no longer found, every file whose citation counts
 * differ from `comment-citations.json`'s, and every citation of the old design record or revision number with no
 * entry in a file Git lists, as diagnostics.
 * @returns {{ fileName: string, line: number, column: number, message: string }[]}
 */
export function checkCommentForecasts(root) {
  const allowed = readJson("./comment-forecasts-allowed.json");
  const recorded = readJson("./comment-citations.json");
  const files = listedFiles(root);
  const pages = new Map(
    files
      .filter(isRecordPage)
      .map((file) => [file.slice(RECORD.length + 1), readFileSync(resolve(root, file), "utf8")]),
  );
  const anchors = recordAnchors(pages);
  const glossary = glossaryRows(pages.get("README.md") ?? "");
  const carried = [];
  const diagnostics = [];
  const used = new Set();
  const counted = {};
  for (const file of checkedFiles(root)) {
    const text = readFileSync(resolve(root, file), "utf8");
    diagnostics.push(...commentFindings(file, text, fileComments(file, text), allowed, used));
    for (const { line, page, anchor } of unresolvedPointers(file, text, anchors))
      diagnostics.push({
        fileName: file,
        line,
        column: 1,
        message: `a comment points at ${RECORD}${page ? `/${page}` : ".md"}#${anchor}, which is no anchor of an accepted-record page Git lists`,
      });
    if (file.startsWith(CORE))
      for (const found of labelsIn(file, text)) carried.push({ fileName: file, ...found });
    for (const part of printedTexts(file, text)) {
      const [review, plan] = titleFindings(file, part);
      if (review) diagnostics.push(review);
      else
        for (const found of printedLabelsIn({
          ...part,
          text: withoutPlanReferences(file, part.text),
        }))
          carried.push({ fileName: file, ...found, printed: true });
      if (plan) diagnostics.push(plan);
    }
    const counts = citationCounts(file, text);
    if (Object.keys(counts).length > 0) counted[file] = counts;
  }
  diagnostics.push(...glossaryFindings(carried, glossary));
  diagnostics.push(...listedTextFindings(root, files));
  for (const [index, item] of allowed.entries())
    if (!used.has(index))
      diagnostics.push({
        fileName: "tools/oxlint/comments/comment-forecasts-allowed.json",
        line: 1,
        column: 1,
        message: `${item.file}: the allowed forecast "${item.text}" is no longer found; remove its entry`,
      });
  for (const file of new Set([...Object.keys(recorded), ...Object.keys(counted)]))
    for (const citation of Object.keys(COUNTED_CITATIONS)) {
      const [was, now] = [recorded[file]?.[citation] ?? 0, counted[file]?.[citation] ?? 0];
      if (now > was)
        diagnostics.push({
          fileName: file,
          line: 1,
          column: 1,
          message: `"${citation}" occurs ${now} times in comments, more than the ${was} that comment-citations.json allows`,
        });
      else if (now < was)
        diagnostics.push({
          fileName: "tools/oxlint/comments/comment-citations.json",
          line: 1,
          column: 1,
          message: `${file}: "${citation}" now occurs ${now} times; lower its count from ${was}`,
        });
    }
  return diagnostics;
}
