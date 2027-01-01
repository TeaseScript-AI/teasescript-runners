// What a job of `crossing` (`crossing.mjs`) runs, given to it through `--in`, so that it needs nothing of the trees but
// their `dist/`:
//
//   node crossing-play.mjs --play <base tree> <head tree> <crossing.mjs> <i/N> <rows.jsonl>
//
// It writes the whole list of the crossing's scripts, plays each whose number is i modulo N on both trees and prints one
// line of JSON: its `share`, i/N, the sha256 of the `list` (`listed`), and its counts, by group. The rows file gets a line
// for each script that is unclear, not right on the head, or not the same on both.
import { createHash } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The characters that stand for a script's mistakes while its crossing writes it: no script has one of its own. */
const FIRST_MARK = 0xe000;
const MARK = /([\ue000-\uf8ff])/u;

/**
 * The errors, as a `told` names them, of a mistake whose braces change what the script `behind` it, which is right, belongs
 * to. A crossing gets these as its second argument, as it has no imports.
 */
const BRACES = {
  /**
   * A `}` too many in the statement `around`: `alone`, its own errors, where no block is open. Else each `}` behind it
   * closes one block more than it should, so that the last has none, and a `default` stands outside its `switch`.
   */
  spare({ around, isInBlock, behind }, alone) {
    if (!isInBlock) return alone;
    const last = behind.lastIndexOf("}");
    const errors = [{ code: "TSP001", rest: behind.slice(last) }];
    if (around !== "case") return errors;
    const clause = behind.slice(behind.lastIndexOf("default"), last);
    if (/\n\s*\}\s*$/u.test(clause))
      errors.push({ code: "TSP001", rest: behind.slice(behind.lastIndexOf("}", last - 1)) });
    return [...errors, { code: "TSP001", rest: behind.slice(behind.lastIndexOf("default")) }];
  },
  /**
   * A block without its `}` takes the next one, and each block around it the one behind. So the next clause has no block,
   * but for an `else` that an `if` takes which `isIf` says ends there instead. Without one the script's end lacks a `}`.
   */
  unended(behind, isIf = false) {
    const [lines] = /\n\s*\}[^]*$/u.exec(behind) ?? [""];
    // (whole blocks and objects on the way stay as they are)
    const found =
      /^((?:[\s}]|(?!(?:else|case|default|finish)\b)\w[^{}]*\{[^{}]*\})*)(else|case|default|finish)\b/u.exec(
        lines,
      );
    if (found === null || (isIf && found[2] === "else")) return [{ code: "TSP007", rest: "" }];
    const code = found[1].endsWith("} ") ? "TSP002" : "TSP001";
    return [{ code, rest: lines.slice(found[1].length) }];
  },
  /** An object without its `}`, `length` long: one that stands alone on the next line is taken for it. */
  unclosed({ length, behind }) {
    return /^\s*\}\s*$/mu.exec(behind)?.index === 0
      ? BRACES.unended(behind)
      : [{ code: "TSP017", at: length }];
  },
  /** `x =` takes the next line for its value, which a button and a sound are. A block there leaves its `}` over. */
  noValue({ around, length, behind }) {
    const [blanks, line] = /^\s*(.*)/u.exec(behind);
    if (/^(?:showPermanentButton|play(?:Audio|Video))\b/u.test(line)) return [];
    const own = { code: "TSP012", at: length + blanks.length - line.length };
    return /^\w.*\{$/u.test(line)
      ? [own, ...BRACES.spare({ around, isInBlock: true, behind })]
      : [own];
  },
};

/**
 * The scripts of the crossing `module`, each `{ group, name, key, mistakes, write }`: `write(isWrong)` gives its text, with
 * the mistakes of which that holds, and where each mistake starts in it; `key` is all that it is made of, as text.
 */
export function* scriptsOf({ default: crossing }) {
  let made = [];
  const mistake = ({ right, wrong, told }) => {
    if (typeof right !== "string" || typeof wrong !== "string")
      throw new Error(`a mistake that is not two texts: ${JSON.stringify([right, wrong])}`);
    if (right === wrong)
      throw new Error(`a mistake that changes nothing: ${JSON.stringify(right)}`);
    made.push({ right, wrong, told });
    return String.fromCharCode(FIRST_MARK + made.length - 1);
  };
  for (const { group, name, script } of crossing(mistake, BRACES)) {
    const mistakes = made;
    made = [];
    // (the texts between the marks, and at each odd index a mark)
    const parts = script.split(MARK);
    const order = parts.flatMap((part, at) => (at % 2 ? [part.charCodeAt(0) - FIRST_MARK] : []));
    if (new Set(order).size !== order.length || order.length !== mistakes.length)
      throw new Error(`${group}, ${name}: a mistake that is not in the script, or twice`);
    const write = (isWrong) => {
      const starts = [];
      let text = "";
      for (const [at, part] of parts.entries()) {
        if (at % 2 === 0) {
          text += part;
          continue;
        }
        const index = order[(at - 1) / 2];
        starts[index] = text.length;
        text += isWrong(index) ? mistakes[index].wrong : mistakes[index].right;
      }
      return { text, starts };
    };
    const texts = mistakes.map(({ right, wrong, told }) => [
      right,
      wrong,
      ...[told].flat().map((one) => (typeof one === "object" ? one : String(one))),
    ]);
    yield { group, name, key: JSON.stringify([group, name, script, texts]), mistakes, write };
  }
}

/** The scripts of `module`, as `scriptsOf`, and `digest()`: the sha256 of the list of those read, in their order. */
export function listed(module) {
  const list = createHash("sha256");
  function* scripts() {
    for (const script of scriptsOf(module)) {
      list.update(script.key);
      yield script;
    }
  }
  return { scripts: scripts(), digest: () => list.digest("hex") };
}

const errorsOf = ({ parse }, text) =>
  parse(text)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ code, message, span: { start, end } }) => ({
      code,
      message,
      at: start.offset,
      end: end.offset,
      start,
    }));

/** What starts or ends a comment, in a text (`"https://a"`) too: only a lexer could tell the two apart. */
const COMMENT = /\/\/|\/\*|\*\/|#/u;

/**
 * `text` from `from` to `to` with the word before it, the word behind it and the blanks between; `undefined` where a
 * comment's sign stands in that or before it on its first line.
 */
function withWords(text, from, to) {
  // (step by step: a search for `\S*\s*$` tries again from each character of every word before)
  let start = from;
  while (start > 0 && /\s/u.test(text[start - 1])) start -= 1;
  while (start > 0 && /\S/u.test(text[start - 1])) start -= 1;
  const end = to + /^\s*\S*/u.exec(text.slice(to))[0].length;
  const line = text.lastIndexOf("\n", start - 1) + 1;
  return COMMENT.test(text.slice(line, end)) ? undefined : text.slice(start, end);
}

/**
 * The errors that each mistake without a `told` gives alone on the head, at their places in the script with all. The
 * lengths of the other mistakes tell a place, which `isCertain` where none of these touches what lies from the mistake
 * to its error, and the words around that are the same beside all of them.
 */
function learned({ mistakes, write }, all, errors) {
  return mistakes.flatMap(({ told, wrong: ownText }, own) => {
    if (told !== undefined) return [];
    const { text, starts } = write((index) => index === own);
    return errors(text).map(({ code, at, end }) => {
      const from = Math.min(at, starts[own]);
      const to = Math.max(end, starts[own] + ownText.length);
      let [moved, isTouched] = [0, false];
      for (const [index, { right, wrong }] of mistakes.entries()) {
        if (index === own) continue;
        const behind = starts[index] + right.length;
        if (at >= behind) moved += wrong.length - right.length;
        if (starts[index] <= to && behind >= from) isTouched = true;
      }
      const hasSameWords = () => {
        const words = withWords(text, from, to);
        return words !== undefined && words === withWords(all, from + moved, to + moved);
      };
      const isCertain = mistakes.length === 1 || (!isTouched && hasSameWords());
      return { code, at: at + moved, isCertain };
    });
  });
}

const isAt = (one) => (other) => one.code === other.code && one.at === other.at;

/** Whether each of `wants` can have an error of `list`, no error for two: one that suits both goes where it is needed. */
function areMet(wants, list) {
  const takenBy = new Map();
  const take = (want, tried) =>
    list.some((one, at) => {
      if (tried.has(at) || !want(one)) return false;
      tried.add(at);
      if (takenBy.has(at) && !take(takenBy.get(at), tried)) return false;
      takenBy.set(at, want);
      return true;
    });
  return wants.every((want) => take(want, new Set()));
}

/** The most of `wants`, each an error that a mistake has to have, that may vie for the same: `loses` tries every set. */
const MOST_RIVALS = 10;

/**
 * Whether the errors `was` meet some of `wants` together that the errors `is` do not, whatever these meet instead. The
 * smallest such set is one of rivals, joined by errors of `is` that suit more than one: others take nothing from each
 * other.
 */
function loses(wants, was, is) {
  let groups = [];
  for (const want of wants) {
    const suited = is.filter(want);
    const [near, far] = [true, false].map((isNear) =>
      groups.filter((group) => group.some((rival) => suited.some(rival)) === isNear),
    );
    groups = [...far, [want, ...near.flat()]];
  }
  return groups.some((rivals) => {
    if (rivals.length > MOST_RIVALS)
      throw new Error(`more than ${MOST_RIVALS} errors looked for in one script vie for the same`);
    const sets = rivals.reduce((all, want) => [...all, ...all.map((set) => [...set, want])], [[]]);
    return sets.some((set) => areMet(set, was) && !areMet(set, is));
  });
}

const COUNTS = ["scripts", "invalid", "unclear", "right", "baseRight", "told", "baseTold"];
/** What makes a head wrong against its base, and what else it does otherwise or alike. */
export const WRONG = ["worse", "lost", "new", "more"];
const KINDS = [...WRONG, "fewer", "same", "words"];

/** What `script` counts as, each a key that is `true`, with what its row shows. */
function judged(script, base, head) {
  const { mistakes, write } = script;
  if (head(write(() => false).text).length > 0) return { invalid: true };
  const { text, starts } = write(() => true);
  const lineOf = (at) => text.slice(0, at).split("\n").length - 1;
  const wanted = learned(script, text, head);
  const tells = mistakes.flatMap(({ told }, index) => {
    if (told === undefined) return [];
    const line = lineOf(starts[index]);
    return [told].flat().map((one) => ({ code, message, at, start }) => {
      const error = {
        code,
        message,
        at: at - starts[index],
        line: start.line - line,
        column: start.column,
        rest: text.slice(at),
      };
      if (typeof one === "function") return one(error);
      return Object.entries(one).every(([key, value]) => error[key] === value);
    });
  });
  const [was, is] = [base(text), head(text)];
  if (wanted.some(({ isCertain }) => !isCertain)) return { unclear: true, text, wanted, was, is };
  const wants = [...wanted.map(isAt), ...tells];
  const [before, now] = [was, is].map((list) => ({
    right: list.length === wants.length && areMet(wants, list),
    told: areMet(tells, list),
  }));
  const places = (list) => JSON.stringify(list.map(({ code, at }) => [code, at]));
  const words = (list) => JSON.stringify(list.map(({ code, message, at }) => [code, at, message]));
  const same = words(was) === words(is);
  const marks = {
    worse: before.right && !now.right,
    lost: !same && loses(wants, was, is),
    new: is.some((one) => !wants.some((want) => want(one)) && !was.some(isAt(one))),
    more: is.length > was.length,
    fewer: is.length < was.length,
    same,
    words: !same && places(was) === places(is),
  };
  return {
    scripts: true,
    right: now.right,
    baseRight: before.right,
    ...(tells.length > 0 && { told: now.told, baseTold: before.told }),
    ...marks,
    text,
    wanted,
    was,
    is,
  };
}

const placed = (text, at) => {
  const lines = text.slice(0, at).split("\n");
  return `${lines.length}:${lines.at(-1).length + 1}`;
};

/**
 * The counts of the scripts of `module` whose number is `part` modulo `parts`, by `groups`, with the sha256 of the whole
 * `list`, and each row to `print`.
 */
export function play(module, [base, head], [part, parts], print) {
  const groups = Object.create(null);
  const errors = (tree) => {
    const known = new Map();
    return (text) => {
      if (known.size > 5000) known.clear();
      if (!known.has(text)) known.set(text, errorsOf(tree, text));
      return known.get(text);
    };
  };
  const [was, is] = [errors(base), errors(head)];
  const { scripts, digest } = listed(module);
  let number = 0;
  for (const script of scripts) {
    if (number++ % parts !== part) continue;
    const { group, name } = script;
    const counts = (groups[group] ??= Object.fromEntries(
      [...COUNTS, ...KINDS].map((key) => [key, 0]),
    ));
    const row = judged(script, was, is);
    for (const key of Object.keys(counts)) if (row[key] === true) counts[key] += 1;
    if (row.invalid || (row.right && row.same)) continue;
    const { text, wanted } = row;
    const shown = (list) =>
      list.map(
        ({ code, at, message }) => `${code} ${placed(text, at)}${message ? ` ${message}` : ""}`,
      );
    const verdict = row.unclear ? ["unclear"] : row.right ? [] : ["not right"];
    print({
      group,
      name,
      kinds: [...verdict, ...KINDS.filter((key) => row[key])],
      script: text,
      wanted: shown(wanted),
      base: shown(row.was),
      head: shown(row.is),
    });
  }
  return { list: digest(), groups };
}

if (process.argv[2] === "--play") {
  const [base, head, file, share, rows] = process.argv.slice(3);
  const load = (at) => import(pathToFileURL(path.resolve(at)).href);
  const trees = await Promise.all(
    [base, head].map((tree) => load(path.join(tree, "dist/src/parser.js"))),
  );
  const out = openSync(rows, "w");
  const print = (row) => writeSync(out, `${JSON.stringify(row)}\n`);
  const parts = share.split("/").map(Number);
  const played = play(await load(file), trees, parts, print);
  closeSync(out);
  process.stdout.write(`${JSON.stringify({ share, ...played })}\n`);
}
