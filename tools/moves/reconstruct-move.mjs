// Whether a move's new files are the old file's lines, by whole lines: the proof that a file split, or a block moved
// out of a file, carries every line once, unchanged and in its order. It is `pure-move-check.mjs`'s complement for one
// file: that one admits each added or removed line of a change by Git's moved-line detection (a heuristic that reads a
// short moved block, or a moved line break, as added and removed) and by the forms it names; this one rebuilds the old
// file's body from the new files and reports every line that does not fit.
//
//   node tools/moves/reconstruct-move.mjs BASE OLD NEW… [--edit NEW:A-B=OLD:C-D]…
//
// BASE is a commit; OLD the moved file's path in it, read from Git; each NEW a file of the working tree, read as it is
// (OLD may be one of them: a split that keeps the original file). Paths are relative to the current directory, which is
// inside the repository.
//
// The invariant: the check discards only what TypeScript's parse of the file shows to be layout, and compares all else
// as text; what it cannot show to be layout fails, or is declared with --edit.
//
// The body of a file is its lines after its header. The header is a closed list of lines, OLD's and NEW's alike: the
// file's leading `//` lines, then blank lines and the import declarations that open the file as TypeScript parses them,
// each starting at the left margin with nothing after it on its last line but a `//` comment. The first other line (a
// shebang, a block comment, code) starts the body. A later top-level import declaration that starts and ends so is
// header too, wherever it stands, on both sides: OLD's need not be taken, NEW's need no OLD line, and no run holds one
// (a comment above it stays body). Import lines are not compared: their bindings are `pure-move-check`'s rule, a set
// over all the change's files whose key holds no importing file, and the compiler's where a name is used. An import
// dropped from a file that uses none of its names, or carried twice, is seen by neither: a reconstructed move is not a
// proof of its imports. OLD's leading `//` lines (a pin mark, a description) are content: each is carried byte for byte
// by exactly one NEW file, among the leading `//` lines it opens with, before its own and in OLD's order (repeated
// texts are taken by the NEW files in their argument order); one dropped, changed, carried twice or after the file's
// own fails. A NEW file's other leading `//` lines are its own (the split's description of it). A line break inside a
// token (a string, a template literal's part, a comment) is the token's content; a blank line is layout only when its
// line break lies outside every token. Then:
//   - every line of a NEW body that is not a layout blank is a line of OLD's body, equal byte for byte, or, for a line
//     outside tokens that declares at the left margin (`function`, `function*`, `async function`, `async function*`,
//     `const`, `let`, `var`, `class`, `abstract class`, `interface`, `type`, `enum`, `declare`), that line with
//     `export ` put before it (a declaration a sibling now reads, listed);
//   - each OLD body line that is not a layout blank is taken once;
//   - a run of lines is taken whole, longest first, never across a layout blank followed by a line at the left margin
//     (one declaration's boundary);
//   - a bare line (outside tokens, of brackets, `;`, `,` and whitespace only: `}`, `);`) has no identity of its own, so
//     it is not matched by its text where the longest run from it holds only bare lines and layout blanks and continues
//     no declared edit (a layout blank starts no run). After every file's runs, it takes the first untaken OLD line it
//     equals between the OLD lines of the units before and after it in its NEW file, the bare line whose span ends
//     first first (ties by file name, then line), so the files' argument order does not decide; where none is left,
//     the longest run, as above;
//   - a line whose line break lies inside a token goes with the line before it, on both sides: in one unit (a run, a
//     declared edit or an admitted group), or in two runs or edits that follow each other in its NEW file and in OLD
//     alike (never an admitted group, whose text is compared after normalizing).
// What is left over is the residue: OLD lines no run or edit took, and NEW lines no OLD line matched. It is admitted
// only as Prettier's rewrap of a declaration that gained `export `: each group of consecutive left-over NEW lines
// starts with `export ` before such a declaration, breaks only after `(`, `,`, `=>` or `{`, or before `)` (where a
// break cannot end a statement: none after `return`), and has the tokens of one run of consecutive left-over OLD lines,
// as TypeScript scans them: comments and literals by their exact text, whitespace between tokens dropped, and a
// trailing comma (with comments not counted, one before a closing bracket and after an element; never an elision,
// `tokensOf`) dropped. A group holding a template literal or a `/` is no rewrap (a scan without context cannot tell a
// regular expression from a division): such a move is declared with --edit. A rewrap's closing line that another OLD
// line repeats (`);`, `): boolean {`) is first taken by a run of its own: a one-line run right after a group that is no
// rewrap is held out of the runs and the check run again, and stays held only while its group is then admitted (the OLD
// line it took must still be taken by another unit). Last, within each NEW file its runs, declared edits and admitted
// groups follow OLD's order. Anything else fails.
//
// This check does not prove scope or brace ownership; compilation rejects malformed or ill-typed results, while
// behavior requires separate tests or review.
//
// A line ends at `\n` only: an input holding a carriage return or a line or paragraph separator (U+2028, U+2029, which
// end a line in JavaScript and could end a `//` header line early) cannot run, nor can a file TypeScript reports a
// syntax error in (where tokens span lines is read from its parse).
//
// --edit NEW:A-B=OLD:C-D declares one changed passage: NEW's lines A to B are one unit that takes OLD's lines C to D
// whole (file line numbers, 1-based, all in each file's body and none an import line of its header; the counts may
// differ). Nothing in it is compared or discarded: both sides are printed whole, so a reviewer reads each edit. The
// unit counts in the order check and in keeping a token's lines together as a run does: an edit may take part of a
// token's lines (one line of a doc comment) only where the run or edit before it and the one after it are its
// neighbours in NEW and in OLD alike. `OLD:` may be left out (given, it is OLD's path as given; a path holding both `:`
// and `=` is spelled without it), and `-B` or `-D` for a range of one line: `NEW:LINE=OLDLINE` is one line on each
// side. An edit that names no body line of a NEW file or of OLD, an empty range, one that holds an import line of the
// header, or one that overlaps another edit on either side cannot run; a run never takes a declared line, and the runs
// it cuts are matched as if its lines matched: a run that meets it at its OLD start, or starts after it, keeps to the
// OLD lines around it.
//
// Its own controls, run whenever every line is accounted for: the check again on the NEW files with one line dropped,
// with that line duplicated in place, and with it and the next line swapped, each of which must fail. The line is the
// first, in the NEW files' order, of two adjacent lines of one run, neither a layout blank, whose texts OLD holds once
// each (a repeated text could be matched elsewhere, and a swap with a layout blank changes nothing the check reads). A
// move with no such pair builds no control and cannot be judged.
//
// Output: a summary line (`old body lines: N, taken: N; runs: N; export added: N; residue: N old, N new; edits: N`),
// then each `export` added, each OLD header line carried, each edit, the residue with its verdict, each failure, and
// the three controls (`control: dropped|duplicated|swapped FILE:LINE, failed`). A run that prints neither the summary
// nor, when it passes, the three control lines has not run, whatever its exit status. A NEW line that OLD holds, every
// copy of which another line took, is reported with those lines (one of them is the line carried twice). Exit status: 0
// when every line is accounted for and each control failed; 1 when a line is not (a line not in OLD, out of order, an
// OLD line not taken or header line not carried, a residue that is no rewrap, a token's lines apart); 2 when it cannot
// run (usage, an unreadable file or commit, a line separator other than `\n`, a syntax error, a malformed, unmatched or
// overlapping --edit) or cannot judge (a control that passed, or none built).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ts } from "ts-morph";

const USAGE =
  "usage: node tools/moves/reconstruct-move.mjs BASE OLD NEW… [--edit NEW:A-B=OLD:C-D]…";

function linesOf(text) {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * A file as the check reads it: its lines, its parse (`source`, with `parses` false where TypeScript reports a syntax
 * error), and per line whether the line break before it lies inside a token: a string, a template literal's part, a
 * comment or another token TypeScript's parse spans across lines. Such a break is the token's content, never layout.
 */
function structureOf(file, text) {
  const lines = linesOf(text);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const spans = [];
  // (the comments before a token, and those after it on its line)
  const comments = (node) => {
    for (const range of [
      ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(text, node.end) ?? []),
    ])
      spans.push([range.pos, range.end]);
  };
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
      return;
    const children = node.getChildren(source);
    if (children.length === 0) {
      comments(node);
      spans.push([node.getStart(source), node.end]);
    }
    for (const child of children) visit(child);
  };
  visit(source);
  const inToken = Array.from({ length: lines.length }, () => false);
  for (const [start, end] of spans)
    for (let at = text.indexOf("\n", start); at !== -1 && at < end; at = text.indexOf("\n", at + 1))
      inToken[source.getLineAndCharacterOfPosition(at).line + 1] = true;
  return { lines, source, inToken, parses: source.parseDiagnostics.length === 0 };
}

/** Whether line `i` of a file is a blank line of layout: empty, and not inside a token. */
const layoutBlank = (structure, i) => structure.lines[i] === "" && !structure.inToken[i];

function leadingComments(lines) {
  let at = 0;
  while (at < lines.length && lines[at].startsWith("//")) at += 1;
  return at;
}

/**
 * The header: leading `//` lines, then blank lines and the opening imports, each at the left margin and ending its line,
 * a `//` comment after it allowed. The first other line (a shebang, a block comment, code, an import not so) is body
 * (`start`).
 * `imports` holds the lines of every top-level import so written: header lines wherever they stand.
 */
function headerOf({ lines, source }) {
  let at = leadingComments(lines);
  let opening = true;
  const imports = new Set();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) {
      opening = false;
      continue;
    }
    const start = source.getLineAndCharacterOfPosition(statement.getStart(source));
    const end = source.getLineAndCharacterOfPosition(statement.end);
    const rest = lines[end.line].slice(end.character).trim();
    const whole = start.character === 0 && (rest === "" || rest.startsWith("//"));
    if (whole) for (let line = start.line; line <= end.line; line += 1) imports.add(line);
    if (!opening) continue;
    while (at < start.line && lines[at] === "") at += 1;
    if (at === start.line && whole) at = end.line + 1;
    else opening = false;
  }
  return { start: at, imports };
}

/** The declarations a moved line may gain `export` on: one at the left margin that a module can export. */
const EXPORTABLE =
  /^(?:async function\*?|function\*?|const|let|var|class|abstract class|interface|type|enum|declare) /u;

/**
 * A comma is trailing when, comments not counted, the token after it closes a bracket and the token before it neither
 * opens one nor is a comma: in a file that parses, that comma ends a list after its last element (an array's, an
 * object's, a call's, a parameter list's, an import's, a type's), which it does not change; a comma after an opening
 * bracket or another comma is an elision, an array's hole.
 */
function tokensOf(text) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    text,
  );
  const tokens = [];
  const kinds = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.WhitespaceTrivia || kind === ts.SyntaxKind.NewLineTrivia) continue;
    if (
      kind === ts.SyntaxKind.SlashToken ||
      kind === ts.SyntaxKind.SlashEqualsToken ||
      kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
      kind === ts.SyntaxKind.TemplateHead ||
      kind === ts.SyntaxKind.BacktickToken
    )
      return null;
    tokens.push(scanner.getTokenText());
    kinds.push(kind);
  }
  // (a comma's neighbours, comments not counted: a comment is no element)
  const comment = (i) =>
    kinds[i] === ts.SyntaxKind.SingleLineCommentTrivia ||
    kinds[i] === ts.SyntaxKind.MultiLineCommentTrivia;
  const neighbour = (i, step) => {
    let at = i + step;
    while (comment(at)) at += step;
    return tokens[at];
  };
  return tokens.filter(
    (token, i) =>
      !(
        token === "," &&
        [")", "]", "}"].includes(neighbour(i, 1)) &&
        !["(", "[", "{", ","].includes(neighbour(i, -1))
      ),
  );
}

/** Whether a line break after `line` and before `next` cannot end a statement. */
const safeBreak = (line, next) =>
  /(?:\(|,|=>|\{)$/u.test(line.trimEnd()) || next.trimStart().startsWith(")");

/** Whether `group` (new lines) is Prettier's rewrap of `run` (old lines) after the declaration gained `export`. */
function rewraps(group, run) {
  if (!group[0].startsWith("export ") || !EXPORTABLE.test(run[0])) return false;
  if (!group.every((text, n) => n === 0 || safeBreak(group[n - 1], text))) return false;
  const before = tokensOf(run.join("\n"));
  const after = tokensOf(group.join("\n").slice("export ".length));
  return before !== null && after !== null && before.join("\0") === after.join("\0");
}

const spelled = ({ file, from, to, oldFrom, oldTo }) => `${file}:${from}-${to}=${oldFrom}-${oldTo}`;

/**
 * OLD's leading `//` lines (`old`), each carried by one NEW file (`unitsOf`): taken in OLD's order, byte for byte, by the
 * leading `//` lines a NEW file opens with, before its own. Returns each carried line (`carried`) and the failures: an
 * OLD line no file carries, and one among a NEW file's own leading lines (carried twice, or after the file's own).
 */
function carriedHeader(old, unitsOf) {
  const lead = leadingComments(old);
  const texts = new Set(old.slice(0, lead));
  const taken = new Set();
  const carried = [];
  const failures = [];
  for (const [file, { shape }] of unitsOf) {
    const own = leadingComments(shape.lines);
    let k = 0;
    for (let o = 0; k < own; k += 1) {
      while (o < lead && (taken.has(o) || old[o] !== shape.lines[k])) o += 1;
      if (o === lead) break;
      taken.add(o);
      carried.push(`${file}:${k + 1} <- old ${o + 1}`);
    }
    for (; k < own; k += 1)
      if (texts.has(shape.lines[k]))
        failures.push(
          `${file}:${k + 1}: an old header line among the file's own: ${shape.lines[k]}`,
        );
  }
  for (let o = 0; o < lead; o += 1)
    if (!taken.has(o))
      failures.push(`old ${o + 1}: header line not carried: ${old[o].slice(0, 100)}`);
  return { carried, failures };
}

/**
 * Places the declared edits before any run, each one unit (`place`): its OLD lines in `taken`, its NEW lines in its
 * file's `unit` map, so no run takes them on either side. Returns a message when an edit names no body lines of a NEW
 * file (`unitsOf`) and of OLD (`oldShape`, its body from index `start`), holds an import line of a header, or overlaps
 * another.
 */
function declareEdits(edits, oldShape, start, unitsOf, taken, place) {
  const oldLength = oldShape.lines.length;
  for (const edit of edits) {
    const target = unitsOf.get(edit.file);
    if (
      target === undefined ||
      edit.from > edit.to ||
      edit.oldFrom > edit.oldTo ||
      edit.from <= target.first ||
      edit.to > target.shape.lines.length ||
      edit.oldFrom <= start ||
      edit.oldTo > oldLength
    )
      return `--edit ${spelled(edit)} names no body lines of a NEW file and of OLD`;
    for (let o = edit.oldFrom - 1; o < edit.oldTo; o += 1)
      if (oldShape.imports.has(o))
        return `--edit ${spelled(edit)} holds OLD's import line ${o + 1}`;
    for (let k = edit.from - 1; k < edit.to; k += 1)
      if (target.shape.imports.has(k))
        return `--edit ${spelled(edit)} holds the import line ${edit.file}:${k + 1}`;
    const id = place({
      edit: true,
      file: edit.file,
      line: edit.from,
      end: edit.to - 1,
      first: edit.oldFrom - 1,
      last: edit.oldTo - 1,
    });
    for (let o = edit.oldFrom - 1; o < edit.oldTo; o += 1) {
      if (taken.has(o)) return `--edit ${spelled(edit)} overlaps another edit`;
      taken.set(o, { file: edit.file, unit: id });
    }
    for (let k = edit.from - 1; k < edit.to; k += 1) {
      if (target.unit.has(k)) return `--edit ${spelled(edit)} overlaps another edit`;
      target.unit.set(k, id);
    }
  }
  return undefined;
}

/**
 * The failures of where the units lie (`places`, by number; `taken`, OLD's lines by unit; `unitsOf`, each NEW file's
 * lines by unit): a token's lines apart, and a NEW file's units out of OLD's order.
 */
function placementFailures(oldShape, start, taken, unitsOf, places) {
  const failures = [];
  // A token's lines stay together: a line whose break lies inside a token goes with the line before it, in one unit
  // (run, edit or admitted group) or in two runs or edits that follow each other in its NEW file and in OLD alike. An
  // admitted group joins no other unit: its text is compared after normalizing, which a token's content never is.
  const together = (a, b) => {
    if (a === undefined || b === undefined) return false;
    const [before, after] = [places.get(a), places.get(b)];
    return (
      a === b ||
      (!before.rewrap &&
        !after.rewrap &&
        before.file === after.file &&
        before.end + 1 === after.line - 1 &&
        before.last + 1 === after.first)
    );
  };
  for (let o = start + 1; o < oldShape.lines.length; o += 1)
    if (oldShape.inToken[o] && taken.has(o) && !together(taken.get(o - 1)?.unit, taken.get(o).unit))
      failures.push(`old ${o + 1}: a token's line taken apart from the line before it`);
  for (const [file, { shape, unit, first }] of unitsOf)
    for (let k = first; k < shape.lines.length; k += 1)
      if (
        shape.inToken[k] &&
        unit.has(k) &&
        (k === first || !together(unit.get(k - 1), unit.get(k)))
      )
        failures.push(`${file}:${k + 1}: a token's line placed apart from the line before it`);
  // The old order within each NEW file, over its runs, its edits and its rewrapped declarations alike.
  for (const [file, entries] of Map.groupBy(places.values(), (entry) => entry.file)) {
    entries.sort((a, b) => a.line - b.line);
    for (let i = 1; i < entries.length; i += 1)
      if (entries[i].first <= entries[i - 1].last)
        failures.push(
          `${file}:${entries[i].line}: out of the old file's order (old ${entries[i].first + 1} after ${entries[i - 1].last + 1})`,
        );
  }
  return failures;
}

/** A line with no identity of its own: outside tokens, only brackets, `;`, `,` and whitespace (`}`, `);`). */
const bare = (shape, k) => !shape.inToken[k] && /^[\s()[\]{};,]+$/u.test(shape.lines[k]);

/**
 * The matching of one NEW file (`file`; its `shape`, its `unit` map, its `first` body line) against OLD (`taken`,
 * `place`, `places`, `exported` and `unmatched` shared with the other units): `runs` places its runs, each the longest
 * stretch of lines equal to untaken OLD lines from where it starts, and returns the bare lines that would start a run
 * of bare lines only, for `windows` and `within`, then `rest`, to place.
 */
function matcher(context, file, { shape, unit, first, held }) {
  const { oldShape, start, taken, places, place, exported, unmatched } = context;
  const old = oldShape.lines;
  const { lines } = shape;
  // (a layout blank only against a layout blank; `export ` only before a declaration line that starts outside tokens)
  // (an import line of the header, on either side, is in no run)
  const fits = (o, k) =>
    !oldShape.imports.has(o) &&
    !shape.imports.has(k) &&
    layoutBlank(oldShape, o) === layoutBlank(shape, k) &&
    (old[o] === lines[k] ||
      (!oldShape.inToken[o] &&
        !shape.inToken[k] &&
        EXPORTABLE.test(old[o]) &&
        `export ${old[o]}` === lines[k]));
  // (a run is scored as reaching through a declared edit it meets at the edit's own old start, and a run that
  // starts after an edit, past layout blanks only, is the one that continues the edit's old lines: as if the
  // edit's lines matched, so that an edit does not cut the run it sits in loose from its place in OLD)
  const extent = (o, j) => {
    let n = 0;
    while (
      j + n < lines.length &&
      o + n < old.length &&
      !taken.has(o + n) &&
      !unit.has(j + n) &&
      !held.has(j + n) &&
      fits(o + n, j + n) &&
      !(n > 0 && layoutBlank(shape, j + n - 1) && !/^(?:$|\s)/u.test(lines[j + n]))
    )
      n += 1;
    return n;
  };
  const reach = (o, j) => {
    const n = extent(o, j);
    const edit = places.get(unit.get(j + n));
    if (edit?.edit !== true || edit.line - 1 !== j + n || edit.first !== o + n) return n;
    return n + edit.end - edit.line + 2 + reach(edit.last + 1, edit.end + 1);
  };
  const take = (best, length, k) => {
    const id = place({
      file,
      line: k + 1,
      end: k + length - 1,
      first: best,
      last: best + length - 1,
    });
    for (let n = 0; n < length; n += 1) {
      taken.set(best + n, { file, unit: id });
      unit.set(k + n, id);
      if (old[best + n] !== lines[k + n])
        exported.push(`${file}:${k + n + 1} <- old ${best + n + 1}`);
    }
    return length;
  };
  /** The longest run from line `k`: its OLD start (`best`, -1 for none), `length`, and whether it continues an edit. */
  const search = (k) => {
    let before = k - 1;
    while (before >= first && layoutBlank(shape, before) && !unit.has(before)) before -= 1;
    const previous = places.get(unit.get(before));
    const continues = previous?.edit === true ? previous.last + k - previous.end : -1;
    let best = -1;
    let length = 0;
    let score = 0;
    for (let o = start; o < old.length; o += 1) {
      if (taken.has(o) || !fits(o, k)) continue;
      const reached = o === continues ? Infinity : reach(o, k);
      if (reached > score) [best, length, score] = [o, extent(o, k), reached];
    }
    return { best, length, continued: best !== -1 && best === continues };
  };
  const leftOver = (k) => unmatched.push({ file, line: k + 1, text: lines[k] });
  return {
    runs() {
      const deferred = [];
      for (let k = first; k < lines.length; k += 1) {
        if (layoutBlank(shape, k) || unit.has(k) || shape.imports.has(k)) continue;
        if (held.has(k)) {
          leftOver(k);
          continue;
        }
        const { best, length, continued } = search(k);
        if (best === -1) leftOver(k);
        else if (
          !continued &&
          lines
            .slice(k, k + length)
            .every((_, n) => bare(shape, k + n) || layoutBlank(shape, k + n))
        ) {
          for (let n = 0; n < length; n += 1) if (!layoutBlank(shape, k + n)) deferred.push(k + n);
          k += length - 1;
        } else k += take(best, length, k) - 1;
      }
      return deferred;
    },
    // The OLD lines each `deferred` line may take and keep its file's order: after those of the unit before it, before
    // those of the unit after it (layout blanks, imports and the other deferred lines between are no units).
    windows(deferred) {
      const found = new Map(deferred.map((k) => [k, { lo: start - 1, hi: old.length }]));
      let lo = start - 1;
      for (let k = first; k < lines.length; k += 1)
        if (unit.has(k)) lo = places.get(unit.get(k)).last;
        else if (found.has(k)) found.get(k).lo = lo;
        else if (!layoutBlank(shape, k) && !shape.imports.has(k)) lo = start - 1;
      let hi = old.length;
      for (let k = lines.length - 1; k >= first; k -= 1)
        if (unit.has(k)) hi = places.get(unit.get(k)).first;
        else if (found.has(k)) found.get(k).hi = hi;
        else if (!layoutBlank(shape, k) && !shape.imports.has(k)) hi = old.length;
      return found;
    },
    /** Takes for line `k` the first untaken OLD line it fits from `from` on, below `hi`; returns it, or -1. */
    within(k, from, hi) {
      for (let o = from; o < hi; o += 1)
        if (!taken.has(o) && fits(o, k)) {
          take(o, 1, k);
          return o;
        }
      return -1;
    },
    rest(k) {
      if (unit.has(k)) return;
      const { best, length } = search(k);
      if (best === -1) leftOver(k);
      else take(best, length, k);
    },
  };
}

/**
 * Reconstructs OLD (`oldFile`: `{ file, text }`) from `files` (each `{ file, text }`), with `edits` (each `{ file,
 * from, to, oldFrom, oldTo }`: NEW file `file`'s lines `from` to `to` take OLD's lines `oldFrom` to `oldTo`, 1-based
 * and inclusive). A held line is a left-over line like any other, admitted only by the rewrap rule, and the OLD line
 * its run took must still be taken by another unit.
 */
export function reconstruct(oldFile, files, edits = []) {
  let result = attempt(oldFile, files, edits, new Map());
  if (result.refused !== undefined) return result;
  const key = (file, line) => `${file}:${line}`;
  let held = new Set();
  for (const { group, run } of result.residue) {
    if (run !== null) continue;
    // (a group's lines are consecutive, so no run lies between two of them)
    const after = group.lines.at(-1).line + 1;
    for (const unit of result.runs)
      if (unit.file === group.file && unit.end === unit.line - 1 && unit.line === after)
        held.add(key(unit.file, unit.line));
  }
  while (held.size > 0) {
    const byFile = new Map(files.map(({ file }) => [file, new Set()]));
    for (const entry of held) {
      const at = entry.lastIndexOf(":");
      byFile.get(entry.slice(0, at)).add(Number(entry.slice(at + 1)) - 1);
    }
    result = attempt(oldFile, files, edits, byFile);
    const rewrapped = new Set(
      result.residue
        .filter(({ run }) => run !== null)
        .flatMap(({ group }) => group.lines.map((entry) => key(group.file, entry.line))),
    );
    const kept = new Set([...held].filter((entry) => rewrapped.has(entry)));
    if (kept.size === held.size) break;
    held = kept;
    if (held.size === 0) result = attempt(oldFile, files, edits, new Map());
  }
  return result;
}

/** One reconstruction, with the NEW lines `held` (per file, 0-based) held out of the runs. */
function attempt(oldFile, files, edits, held) {
  const oldShape = structureOf(oldFile.file, oldFile.text);
  const old = oldShape.lines;
  const { start, imports } = headerOf(oldShape);
  oldShape.imports = imports;
  /** Each OLD line taken: its NEW file, and the run, edit or admitted group (`unit`) that took it. */
  const taken = new Map();
  const failures = [];
  const exported = [];
  const unmatched = [];
  /** Per NEW file, the unit each body line belongs to. */
  const unitsOf = new Map();
  /**
   * Each unit (a run, a declared edit or an admitted group) by its number: its NEW file, its first new line (`line`,
   * 1-based) and its last (`end`, 0-based), and its first and last old line (0-based).
   */
  const places = new Map();
  const place = (entry) => {
    places.set(places.size + 1, entry);
    return places.size;
  };
  for (const { file, text } of files) {
    const shape = structureOf(file, text);
    const { start: first, imports } = headerOf(shape);
    shape.imports = imports;
    unitsOf.set(file, { shape, unit: new Map(), first, held: held.get(file) ?? new Set() });
  }
  const header = carriedHeader(old, unitsOf);
  failures.push(...header.failures);
  const refused = declareEdits(edits, oldShape, start, unitsOf, taken, place);
  if (refused !== undefined) return { refused };
  const context = { oldShape, start, taken, places, place, exported, unmatched };
  const matchers = files.map(({ file }) => matcher(context, file, unitsOf.get(file)));
  // (bare lines after every file's runs: the window that closes first takes its first fitting OLD line first, which
  // places as many as can keep their files' order, whichever file is given first; the rest take the longest run)
  const deferred = matchers.map((match) => match.runs());
  const bareLines = matchers.flatMap((match, i) =>
    [...match.windows(deferred[i])].map(([k, span]) => ({
      match,
      k,
      file: files[i].file,
      ...span,
    })),
  );
  bareLines.sort(
    (a, b) =>
      a.hi - b.hi || a.lo - b.lo || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.k - b.k),
  );
  // (per window start and text, the OLD line the last one took: every fitting line before it is taken)
  const resume = new Map();
  for (const { match, k, lo, hi, file } of bareLines) {
    const key = `${lo}\0${unitsOf.get(file).shape.lines[k]}`;
    const at = match.within(k, Math.max(lo + 1, (resume.get(key) ?? -1) + 1), hi);
    if (at !== -1) resume.set(key, at);
  }
  matchers.forEach((match, i) => deferred[i].forEach((k) => match.rest(k)));
  const runs = places.size - edits.length;
  const order = new Map(files.map(({ file }, i) => [file, i]));
  unmatched.sort((a, b) => order.get(a.file) - order.get(b.file) || a.line - b.line);
  const wanted = [];
  for (let o = start; o < old.length; o += 1)
    if (!layoutBlank(oldShape, o) && !oldShape.imports.has(o)) wanted.push(o);
  const missing = wanted.filter((o) => !taken.has(o));

  // The residue: groups of consecutive left-over new lines against runs of consecutive left-over old lines.
  const groups = [];
  for (const entry of unmatched) {
    const group = groups.at(-1);
    if (group && group.file === entry.file && group.lines.at(-1).line === entry.line - 1)
      group.lines.push(entry);
    else groups.push({ file: entry.file, lines: [entry] });
  }
  const oldRuns = [];
  for (const o of missing) {
    const run = oldRuns.at(-1);
    if (run && run.at(-1) === o - 1) run.push(o);
    else oldRuns.push([o]);
  }
  // (a NEW line OLD holds, every copy of it taken: the lines that took them, one of which is the line carried twice)
  const notOld = ({ file, line, text }) => {
    const copies = [];
    for (let o = start; o < old.length; o += 1) if (old[o] === text) copies.push(o);
    if (copies.length === 0) return `${file}:${line}: not an old line: ${text.slice(0, 100)}`;
    const takers = copies.slice(0, 5).map((o) => {
      const unit = places.get(taken.get(o)?.unit);
      if (unit === undefined) return `old ${o + 1} not taken`;
      const at = unit.edit || unit.rewrap ? unit.line : unit.line + o - unit.first;
      return `old ${o + 1} by ${unit.file}:${at}`;
    });
    if (copies.length > 5) takers.push(`${copies.length - 5} more`);
    return `${file}:${line}: an old line, not matched here (${takers.join(", ")}): ${text.slice(0, 100)}`;
  };
  const residue = [];
  const used = new Set();
  for (const group of groups) {
    const texts = group.lines.map((entry) => entry.text);
    const match = oldRuns.findIndex(
      (run, index) =>
        !used.has(index) &&
        rewraps(
          texts,
          run.map((o) => old[o]),
        ),
    );
    residue.push({ group, run: match === -1 ? null : oldRuns[match] });
    if (match === -1) {
      for (const entry of group.lines) failures.push(notOld(entry));
      continue;
    }
    used.add(match);
    const run = oldRuns[match];
    const id = place({
      rewrap: true,
      file: group.file,
      line: group.lines[0].line,
      end: group.lines.at(-1).line - 1,
      first: run[0],
      last: run.at(-1),
    });
    for (const o of run) taken.set(o, { file: group.file, unit: id });
    for (const entry of group.lines) unitsOf.get(group.file).unit.set(entry.line - 1, id);
  }
  oldRuns.forEach((run, index) => {
    if (!used.has(index))
      for (const o of run) failures.push(`old ${o + 1}: not taken: ${old[o].slice(0, 100)}`);
  });
  failures.push(...placementFailures(oldShape, start, taken, unitsOf, places));
  return {
    counts: { old: wanted.length, taken: wanted.length - missing.length, runs },
    runs: [...places.values()].filter((unit) => !unit.edit && !unit.rewrap),
    exported,
    carried: header.carried,
    residue,
    failures,
  };
}

/**
 * The controls of a move that passed (`result`, `check`'s result for `oldFile`, `files` and `edits`): `check` again
 * with one line dropped, duplicated in place, and swapped with the next, each of which must fail. The line is the first
 * of two adjacent lines of one run, neither a layout blank, whose texts OLD holds once each. Returns each control `{
 * name, file, line, failed }`, or `null` when no such pair exists.
 */
export function controlsOf(oldFile, files, edits, result, check = reconstruct) {
  const old = linesOf(oldFile.text);
  const once = (text) => old.indexOf(text) !== -1 && old.indexOf(text) === old.lastIndexOf(text);
  for (const run of result.runs) {
    const target = files.find(({ file }) => file === run.file);
    const shape = structureOf(target.file, target.text);
    const { lines } = shape;
    // (compared lines only: a layout blank swapped with its neighbour changes nothing the check reads)
    const compared = (k) => !layoutBlank(shape, k) && once(lines[k]);
    for (let k = run.line - 1; k < run.end; k += 1) {
      if (!compared(k) || !compared(k + 1)) continue;
      const end = target.text.endsWith("\n") ? "\n" : "";
      const variants = {
        dropped: [lines.toSpliced(k, 1), -1],
        duplicated: [lines.toSpliced(k, 0, lines[k]), 1],
        swapped: [lines.toSpliced(k, 2, lines[k + 1], lines[k]), 0],
      };
      return Object.entries(variants).map(([name, [changed, shift]]) => {
        const changedFiles = files.map((file) =>
          file === target ? { file: file.file, text: changed.join("\n") + end } : file,
        );
        // (an edit below the changed line moves with it)
        const moved = edits.map((edit) =>
          edit.file === target.file && edit.from > k + 1
            ? { ...edit, from: edit.from + shift, to: edit.to + shift }
            : edit,
        );
        const outcome = check(oldFile, changedFiles, moved);
        const failed = outcome.refused === undefined && outcome.failures.length > 0;
        return { name, file: target.file, line: k + 1, failed };
      });
    }
  }
  return null;
}

function cannotRun(message) {
  console.error(`reconstruct-move: ${message}`);
  return 2;
}

/** Runs the check with `argv` in `cwd`, printing with `print`; returns the exit status. */
export function main(argv, cwd = process.cwd(), print = console.log, check = reconstruct) {
  const positional = [];
  const edits = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--edit") {
      const parsed = /^(.+):(\d+)(?:-(\d+))?=(?:(.+):)?(\d+)(?:-(\d+))?$/u.exec(argv[i + 1] ?? "");
      if (parsed === null) return cannotRun(`--edit takes NEW:A-B=OLD:C-D\n${USAGE}`);
      const [, file, from, to = from, oldName, oldFrom, oldTo = oldFrom] = parsed;
      edits.push({
        file,
        oldName,
        from: Number(from),
        to: Number(to),
        oldFrom: Number(oldFrom),
        oldTo: Number(oldTo),
      });
      i += 1;
    } else if (argv[i].startsWith("-")) return cannotRun(USAGE);
    else positional.push(argv[i]);
  }
  if (positional.length < 3) return cannotRun(USAGE);
  const [base, oldPath] = positional;
  // (one spelling per file: `part.ts` and `./part.ts` are one NEW file, and an edit names it either way)
  const newPaths = positional.slice(2).map((file) => path.posix.normalize(file));
  if (new Set(newPaths).size !== newPaths.length)
    return cannotRun(`a NEW file given twice\n${USAGE}`);
  for (const edit of edits) edit.file = path.posix.normalize(edit.file);
  let oldText;
  try {
    const prefix = execFileSync("git", ["rev-parse", "--show-prefix"], {
      cwd,
      encoding: "utf8",
    }).trim();
    const show = path.posix.normalize(`${prefix}${oldPath}`);
    oldText = execFileSync("git", ["show", `${base}:${show}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return cannotRun(`cannot read ${oldPath} at ${base}`);
  }
  const files = [];
  for (const file of newPaths) {
    try {
      files.push({ file, text: readFileSync(path.resolve(cwd, file), "utf8") });
    } catch {
      return cannotRun(`cannot read ${file}`);
    }
  }
  // (a line ends only at `\n`: a carriage return or a JavaScript line separator would end a line the check reads as one)
  for (const [name, text] of [[oldPath, oldText], ...files.map(({ file, text }) => [file, text])])
    if (/[\r\u2028\u2029]/u.test(text))
      return cannotRun(`${name} holds a carriage return or a line or paragraph separator`);
  // (the check reads where tokens span lines from the parse, so it reads only files that parse)
  for (const [name, text] of [[oldPath, oldText], ...files.map(({ file, text }) => [file, text])])
    if (!structureOf(name, text).parses) return cannotRun(`${name} does not parse`);
  for (const edit of edits)
    if (
      edit.oldName !== undefined &&
      path.posix.normalize(edit.oldName) !== path.posix.normalize(oldPath)
    )
      return cannotRun(`--edit ${spelled(edit)} names ${edit.oldName}, not OLD (${oldPath})`);
  const result = check({ file: oldPath, text: oldText }, files, edits);
  if (result.refused !== undefined) return cannotRun(result.refused);
  const { counts, exported, carried, residue, failures } = result;
  const old = linesOf(oldText);
  const residueOld = residue.reduce((sum, { run }) => sum + (run?.length ?? 0), 0);
  const residueNew = residue.reduce((sum, { group }) => sum + group.lines.length, 0);
  print(
    `old body lines: ${counts.old}, taken: ${counts.taken}; runs: ${counts.runs}; export added: ${exported.length}; ` +
      `residue: ${residueOld} old, ${residueNew} new; edits: ${edits.length}`,
  );
  for (const line of exported) print(`export added: ${line}`);
  for (const line of carried) print(`header carried: ${line}`);
  for (const edit of edits) {
    const lines = linesOf(files.find(({ file }) => file === edit.file).text);
    print(`edit: ${spelled(edit)}`);
    for (let o = edit.oldFrom; o <= edit.oldTo; o += 1) print(`  old ${o}: ${old[o - 1]}`);
    for (let k = edit.from; k <= edit.to; k += 1) print(`  new ${edit.file}:${k}: ${lines[k - 1]}`);
  }
  for (const { group, run } of residue) {
    print(`residue ${run === null ? "not a rewrap" : "rewrapped"}:`);
    for (const o of run ?? []) print(`  old ${o + 1}: ${old[o]}`);
    for (const entry of group.lines) print(`  new ${entry.file}:${entry.line}: ${entry.text}`);
  }
  for (const failure of failures) print(`failure: ${failure}`);
  if (failures.length > 0) return 1;
  // (the controls guard a pass: only there can a check that sees nothing pass)
  const controls = controlsOf({ file: oldPath, text: oldText }, files, edits, result, check);
  if (controls === null) {
    print("control: none built: no two adjacent lines of a run whose texts OLD holds once each");
    return 2;
  }
  for (const { name, file, line, failed } of controls)
    print(
      `control: ${name} ${file}:${line}, ${failed ? "failed" : "passed: the check cannot judge"}`,
    );
  return controls.every(({ failed }) => failed) ? 0 : 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
