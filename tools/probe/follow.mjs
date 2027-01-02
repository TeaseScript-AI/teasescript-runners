// `probe.mjs --follow --cases <file.json>`: does what the messages of each case of a `--route` case file
// (`probe-route.mjs`' header gives its form) say to write, all of them together, and compiles the project again: a
// creator who follows a hint gets a project that compiles (#9040). It follows these forms:
// - a `}` on a line of its own below a line (`BRACE_BELOW`), or above the error's (`BRACE_ABOVE`);
// - one token at the error's own place that is missing or one too many, `A '{' is missing here.` (`TOKEN_HERE`,
//   `TOKEN_SPARE`), whatever example comes after it;
// - a whole line to write in place of the error's, `Write '…'.`. Only the compiler's own repair (`ScriptRepair`, which
//   `parse` gives) tells it from the other messages with these words, which show a part of a line or an example.
// - a part of a line, where the case says how to put it in, as only its writer knows, by a field that --route does not
//   read: `"advice": { "says": "with (where: .*)\\.$", "from": "all: [\"level: 4\"]", "to": "{}" }`. `says` is a regex
//   over a message, whose first group that matches is the part. The parts of all messages of the case that it matches and
//   that no form above followed, warnings too, joined by `, `, go into `to` at `{}`, and that in the place of `from`. The
//   project has `from` once, as the case writes it and with the forms above done.
// Every other error and warning is not followed, and each is named and counted: one that shows only an example or a part
// of a line, one that names no place, and one that says what the parser expected (`Expected ')' after …`), not that this
// alone is missing. So a count of projects that compile once followed is not one of all advice.
// Where the compiler shows its repair, the project with what the messages say has to be that repair, letter for letter:
// so a message with a wrong line or text is named, and so is one whose words this no longer reads. A build from before a
// form had a repair gives that form by its words alone.
// It does not say whether the project that comes out is the one the creator meant, nor whether a hint should be there:
// a hint in other words, of which the compiler gives no repair, reads as an error that is not followed, and `--judge`
// holds a message against an answer. --into writes the cases that compile once followed, each as it then is, to a case
// file of their own: `--route --run` plays it, and `--judge` holds what it gives against the answers, where a case that
// did not compile has no record.
// It compiles with the source of this checkout, with no build, or with --tree's build; many cases belong on the queue,
// with --shard. It prints a line per case, the case's name as a JSON string, then each error it did not follow, then what
// still stands in a project that does not compile:
//   "a case": compiles once followed: main.tease, '}' below line 3; room.tease, line 2
//   "a case": compiles once followed: main.tease, '{' at 2:9
//   "a case": DOES NOT COMPILE once followed: main.tease, '}' below line 3
//   "a case": not followed: main.tease:9:7 error TSP017 …
//   "a case": main.tease:7:1 error TSV002 …
//   "a case": SAYS ANOTHER REPAIR than the compiler's: main.tease, '}' below line 4
//   "a case": NAMES NO LINE of its file: main.tease, '}' below line 9
//   "a case": HAS NOT ONE PLACE FOR ADVICE, "all: [\"level: 4\"]"
//   "a case": SAYS NO SUCH ADVICE
//   "a case": nothing followed
//   "a case": no hint
// and one line counting them. `no hint` is a project without an error or a warning. A project may compile beside an error
// that was not followed, as one that another mistake brought, or one that went with the `from` of the advice.
import { join } from "node:path";

import { caseList, shardOf } from "./cases.mjs";
import { lineOf, optionsOf, sourceModules, tellOf } from "./syntax.mjs";
import { builtModule } from "./tree.mjs";

/**
 * The lines `probe.mjs --follow` prints for the case file `text`, whether a hint fails, and the cases that compile once
 * followed, as they then are; `shard` is --shard's I/N, and `fail(message)` ends the probe with exit 2 where either is of
 * another form.
 */
export async function followOf(text, shard, tree, fail) {
  const cases = shardOf(caseList(text, fail), shard, fail);
  const load =
    tree === undefined
      ? sourceModules()
      : (name) => builtModule(join(tree, "dist", "src"), `${name}.js`);
  const { compileProject } = await load("compiler");
  const compiler = { compileProject, parse: (await load("parser")).parse };
  const lines = [];
  const into = [];
  const counts = {
    compile: 0,
    beside: 0,
    fail: 0,
    differ: 0,
    nothing: 0,
    none: 0,
    errors: 0,
    warnings: 0,
  };
  for (const each of cases) {
    const { hints, left, warned, wrong, files } = follow(each, compiler);
    const name = JSON.stringify(each.name);
    const notFollowed = [...left, ...warned].map((one) => `${name}: not followed: ${tellOf(one)}`);
    counts.errors += left.length;
    counts.warnings += warned.length;
    if (hints.length === 0 && wrong === null) {
      counts[notFollowed.length === 0 ? "none" : "nothing"] += 1;
      lines.push(
        `${name}: ${notFollowed.length === 0 ? "no hint" : "nothing followed"}`,
        ...notFollowed,
      );
      continue;
    }
    const did = [...new Set(hints.map(({ path, does }) => `${path}, ${does}`))].join("; ");
    if (wrong !== null) {
      counts.differ += 1;
      lines.push(`${name}: ${wrong}${did === "" ? "" : `: ${did}`}`, ...notFollowed);
      continue;
    }
    const { plan, diagnostics } = compileProject(files, optionsOf(each));
    counts[plan === null ? "fail" : "compile"] += 1;
    if (plan !== null) into.push({ ...each, files, advice: undefined });
    if (plan !== null && left.length > 0) counts.beside += 1;
    lines.push(
      `${name}: ${plan === null ? "DOES NOT COMPILE" : "compiles"} once followed: ${did}`,
      ...notFollowed,
      ...(plan === null ? diagnostics.filter(isError).map((one) => lineOf(each.name, one)) : []),
    );
  }
  lines.push(
    `${cases.length} cases: ${counts.compile} compile once followed ` +
      `(${counts.beside} beside an error not followed), ${counts.fail} do not, ` +
      `${counts.differ} say another repair than the compiler's or name no place, ` +
      `${counts.nothing} follow nothing, ${counts.none} show no hint; ` +
      `${counts.errors} errors and ${counts.warnings} warnings not followed`,
  );
  return { lines, failed: counts.fail + counts.differ > 0, into };
}

/**
 * What a message says at its end of a `}` that is missing, with the line below which it belongs. The same words in a line
 * of the script that a message quotes stand before a `'`.
 */
const BRACE_BELOW =
  /close the '\{' on line \d+ with a '\}' on a line of its own below line (\d+)\.$/u;

/** What a message says first of one token that is missing at the error's own place. */
const TOKEN_HERE = /^A '([^']+)' is missing here\./u;

/** What it says first of one token there that has to go. */
const TOKEN_SPARE = /^This '([^']+)' is one too many\./u;

/** What it says at its end of a `}` that belongs on a line above the word at which it stands. */
const BRACE_ABOVE = /Write '\}' on a line of its own before '[^']+'\.$/u;

const isError = ({ severity }) => severity === "error";

/**
 * The hints that the project of the case `each` shows, the errors `left` and the warnings `warned` that give none, its
 * `files` with what the hints say done, and what is `wrong` where a hint cannot be done or is not the repair that the
 * compiler shows with it.
 */
function follow(each, { compileProject, parse }) {
  const { diagnostics } = compileProject(each.files, optionsOf(each));
  const hints = [];
  const left = new Set(diagnostics.filter(isError));
  const warned = new Set(diagnostics.filter(({ severity }) => severity === "warning"));
  let wrong = null;
  let files = each.files.map((file) => {
    // (a path that stands twice has its errors from the first file: once followed there, they are not in the second)
    const errors = [...left].filter(({ path }) => path === file.path);
    if (errors.length === 0) return file;
    const repair = parse(file.source).repair ?? null;
    const shown = errors.filter((error) => showsRepair(repair, error));
    // Each line, and behind it what ends it.
    const parts = file.source.split(/(\r?\n)/u);
    const below = new Set();
    const here = [];
    for (const error of errors) {
      const { line: at, column } = error.span.start;
      const line = BRACE_BELOW.exec(error.message)?.[1];
      const spare = TOKEN_SPARE.exec(error.message)?.[1];
      const token = spare ?? TOKEN_HERE.exec(error.message)?.[1];
      let does;
      if (line !== undefined) {
        below.add(Number(line));
        does = `'}' below line ${line}`;
      } else if (BRACE_ABOVE.test(error.message)) {
        below.add(at);
        does = `'}' above line ${at + 1}`;
      } else if (shown.includes(error) && error.message.includes(" Write '")) {
        const text = repair.source.split(/\r?\n/u)[at];
        if (error.message.includes(` Write '${text}'.`)) parts[2 * at] = text;
        does = `line ${at + 1}`;
      } else if (token !== undefined) {
        here.push({ at, column, token, spare });
        does = `${spare === undefined ? "" : "no "}'${token}' at ${at + 1}:${column + 1}`;
      } else continue;
      hints.push({ path: file.path, does });
      left.delete(error);
    }
    // (the last on a line first, so that the places before it stay)
    for (const { at, column, token, spare } of here.sort(
      (one, other) => other.column - one.column,
    )) {
      const [put, behind] = spare === undefined ? [token, column] : ["", column + token.length];
      parts[2 * at] = parts[2 * at].slice(0, column) + put + parts[2 * at].slice(behind);
    }
    for (const line of [...below].sort((left, right) => right - left)) {
      if (parts[2 * line - 2] === undefined) wrong = "NAMES NO LINE of its file";
      parts.splice(2 * line - 1, 0, parts[2 * line - 1] ?? "\n", "}");
    }
    const source = parts.join("");
    if (shown.length > 0 && source !== repair.source)
      wrong ??= "SAYS ANOTHER REPAIR than the compiler's";
    return { path: file.path, source };
  });
  if (each.advice !== undefined) {
    const { says, from, to } = each.advice;
    const partOf = ({ message }) =>
      new RegExp(says, "u")
        .exec(message)
        ?.slice(1)
        .find((group) => group);
    const said = [...left, ...warned].filter((one) => partOf(one) !== undefined);
    const place = onlyPlace(files, from);
    if (said.length === 0) wrong ??= "SAYS NO SUCH ADVICE";
    else if (place === null || onlyPlace(each.files, from) === null)
      wrong ??= `HAS NOT ONE PLACE FOR ADVICE, ${JSON.stringify(from)}`;
    else {
      const put = to.split("{}").join(said.map(partOf).join(", "));
      const { path, source } = files[place.file];
      const before = source.slice(0, place.at);
      files = files.with(place.file, {
        path,
        source: before + put + source.slice(place.at + from.length),
      });
      hints.push({ path, does: `${JSON.stringify(put)} for ${JSON.stringify(from)}` });
      for (const one of said) {
        left.delete(one);
        warned.delete(one);
      }
    }
  }
  return { hints, left: [...left], warned: [...warned], wrong, files };
}

/** Where `text` stands in `files`, or `null` where it stands nowhere or more than once, two that overlap included. */
function onlyPlace(files, text) {
  const places = files.flatMap(({ source }, file) => {
    const found = [];
    for (let at = source.indexOf(text); at !== -1; at = source.indexOf(text, at + 1))
      found.push({ file, at });
    return found;
  });
  return places.length === 1 ? places[0] : null;
}

/** Whether `error` tells what `repair` repairs, in other words than the parser alone. */
function showsRepair(repair, { code, message, span }) {
  return [...(repair?.shown ?? [])].some(
    ([before, after]) =>
      before.message !== after.message &&
      after.message === message &&
      after.code === code &&
      after.span.start.offset === span.start.offset,
  );
}
