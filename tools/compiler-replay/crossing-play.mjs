// What a job of `crossing` (`crossing.mjs`) runs, given to it through `--in`, so that it needs nothing of the trees but
// their `dist/`:
//
//   node crossing-play.mjs --play <base tree> <head tree> <crossing.mjs> <i/N> <rows.jsonl>
//
// It plays every script of the crossing whose number is i modulo N on both trees and prints one line of JSON: its `share`,
// i/N, and its counts, by group. The rows file gets a line for each script that is not right on the head, or not the same
// on both.
import { closeSync, openSync, writeSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The characters that stand for a script's mistakes while its crossing writes it: no script has one of its own. */
const FIRST_MARK = 0xe000;
const MARK = /([\ue000-\uf8ff])/u;

/**
 * The scripts of the crossing `module`, each `{ group, name, mistakes, write }`: `write(isWrong)` gives its text, with
 * the mistakes of which that holds, and where each mistake starts in it.
 */
export function* scriptsOf({ default: crossing }) {
  let made = [];
  const mistake = ({ right, wrong, told }) => {
    if (right === wrong)
      throw new Error(`a mistake that changes nothing: ${JSON.stringify(right)}`);
    made.push({ right, wrong, told });
    return String.fromCharCode(FIRST_MARK + made.length - 1);
  };
  for (const { group, name, script } of crossing(mistake)) {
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
    yield { group, name, mistakes, write };
  }
}

const errorsOf = ({ parse }, text) =>
  parse(text)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ code, message, span: { start } }) => ({ code, message, at: start.offset, start }));

/**
 * The errors that each mistake without a `told` gives alone on the head, at their places in the script with all. The
 * lengths of the other mistakes do not tell the place for certain, so only the five reviewed crossings, whose counts this
 * is known to give, have a second mistake without a `told` (`crossing.mjs`).
 */
function learned({ mistakes, write }, errors) {
  return mistakes.flatMap(({ told }, own) => {
    if (told !== undefined) return [];
    const { text, starts } = write((index) => index === own);
    return errors(text).map(({ code, at }) => {
      let place = at;
      for (const [index, { right, wrong }] of mistakes.entries())
        if (index !== own && at >= starts[index] + right.length)
          place += wrong.length - right.length;
      return { code, at: place };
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

/** The most of `wants` that may vie for the same errors: `loses` tries every set of them. */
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
      throw new Error(`more than ${MOST_RIVALS} mistakes in one script vie for the same errors`);
    const sets = rivals.reduce((all, want) => [...all, ...all.map((set) => [...set, want])], [[]]);
    return sets.some((set) => areMet(set, was) && !areMet(set, is));
  });
}

const COUNTS = ["scripts", "invalid", "right", "baseRight", "told", "baseTold"];
/** What makes a head wrong against its base, and what else it does otherwise or alike. */
export const WRONG = ["worse", "lost", "new", "more"];
const KINDS = [...WRONG, "fewer", "same", "words"];

/** What `script` counts as, each a key that is `true`, with what its row shows. */
function judged(script, base, head) {
  const { mistakes, write } = script;
  if (head(write(() => false).text).length > 0) return { invalid: true };
  const { text, starts } = write(() => true);
  const lineOf = (at) => text.slice(0, at).split("\n").length - 1;
  const wanted = learned(script, head);
  const tells = mistakes.flatMap(({ told }, index) => {
    if (told === undefined) return [];
    const line = lineOf(starts[index]);
    return [
      ({ code, message, at, start }) =>
        told({
          code,
          message,
          at: at - starts[index],
          line: start.line - line,
          column: start.column,
        }),
    ];
  });
  const [was, is] = [base(text), head(text)];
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

/** The counts of the scripts of `module` whose number is `part` modulo `parts`, by group, and each row to `print`. */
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
  let number = 0;
  for (const script of scriptsOf(module)) {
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
    print({
      group,
      name,
      kinds: [...(row.right ? [] : ["not right"]), ...KINDS.filter((key) => row[key])],
      script: text,
      wanted: shown(wanted),
      base: shown(row.was),
      head: shown(row.is),
    });
  }
  return groups;
}

if (process.argv[2] === "--play") {
  const [base, head, file, share, rows] = process.argv.slice(3);
  const load = (at) => import(pathToFileURL(path.resolve(at)).href);
  const trees = await Promise.all(
    [base, head].map((tree) => load(path.join(tree, "dist/src/parser.js"))),
  );
  const out = openSync(rows, "w");
  const print = (row) => writeSync(out, `${JSON.stringify(row)}\n`);
  const groups = play(await load(file), trees, share.split("/").map(Number), print);
  closeSync(out);
  process.stdout.write(`${JSON.stringify({ share, groups })}\n`);
}
