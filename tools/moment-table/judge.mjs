// What `ask.mjs` prints (its header) of the rows that `play.mjs` made for each version.
import { said } from "./table.mjs";

/** How many lines a report has at most; with no more questions than this it has every one. */
const MOST = 60;
/** What can be said of an answer, what matters most first. */
const VERDICTS = ["WRONG", "LOST", "NO SUCH VALUE", "OTHER", "gained", "known", "open"];
/** What fails the report. */
const FAULTS = new Set(["WRONG", "LOST", "NO SUCH VALUE", "NO TABLE"]);

const number = (count) => count.toLocaleString("en-US");
const some = (count, what) => `${number(count)} ${what}${count === 1 ? "" : "s"}`;
const isKnown = (given) => given?.answer != null && given.answer.answer !== "not known";
const textOf = (given) =>
  given === undefined ? "no table" : given.answer === null ? "no such value" : said(given.answer);

/** What to say of the last of `given`, the answers of the versions up to one, `undefined` from one without a table. */
function verdictOf(given) {
  const now = given.at(-1);
  const before = given.slice(0, -1).find(isKnown);
  if (now?.answer === null) return "NO SUCH VALUE";
  if (!isKnown(now)) return before === undefined ? "open" : "LOST";
  if (now.wrong) return "WRONG";
  if (before === undefined) return given.length > 1 ? "gained" : "known";
  return textOf(before) === textOf(now) ? "known" : "OTHER";
}

/** What the runs of every version brought, and what the question expects where that is not the same. */
function broughtText(given, expected) {
  const kinds = [...new Set(given.flatMap((each) => each?.run ?? []))].sort().join("|");
  const wanted = expected?.map((each) => each.join("|")).join(" / ");
  if (kinds === "") return `no run shows it${wanted === undefined ? "" : `, expected ${wanted}`}`;
  return `run ${kinds}${wanted === undefined || wanted === kinds ? "" : `, expected ${wanted}`}`;
}

/** The versions' names under what is said of each, as `LOST in b, c`, for those in `shown`. */
const inVersions = (verdicts, names, shown) =>
  VERDICTS.filter((verdict) => shown.has(verdict) && verdicts.includes(verdict))
    .map((verdict) => {
      const own = names.filter((_, at) => verdicts[at] === verdict);
      return `${verdict} in ${own.join(", ")}`;
    })
    .join("; ");

function questionLine({ name, ask }, index, given, names) {
  const { text, expected } = ask[index];
  const verdicts = given.map((_, at) => verdictOf(given.slice(0, at + 1)));
  const shown = new Set(VERDICTS.slice(0, VERDICTS.indexOf("known")));
  const answers = given.map((each, at) => `${names[at]}: ${textOf(each)}`);
  const lead = inVersions(verdicts, names, shown);
  const among = given.find((each) => each?.among !== undefined)?.among;
  const question = `${name}: ${text}${among === undefined ? "" : ` (${among})`}`;
  const line = [question, broughtText(given, expected), ...answers].join(" | ");
  return {
    verdicts,
    rank: Math.min(...verdicts.map((verdict) => VERDICTS.indexOf(verdict))),
    line: lead === "" ? line : `${lead} | ${line}`,
  };
}

/** The lines about a case as a whole: other places that a run contradicts, no table, not played. */
function caseLines({ name }, sides, names) {
  const lines = [];
  const say = (rank, verdict, texts) => {
    for (const [text, own] of Map.groupBy(
      texts.flatMap((each, at) => each.map((line) => [line, names[at]])),
      ([line]) => line,
    ))
      lines.push({
        rank,
        verdict,
        line: `${verdict} in ${own.map(([, version]) => version).join(", ")} | ${name}: ${text}`,
      });
  };
  const without = ({ unchecked }) =>
    unchecked === null ? "" : ` (run without checks: ${unchecked})`;
  say(
    0,
    "WRONG",
    sides.map((side) => (side.wrong ?? []).map((text) => `${text}${without(side)}`)),
  );
  say(
    0,
    "NO TABLE",
    sides.map(({ table, why }) => (table ? [] : [why])),
  );
  say(
    VERDICTS.indexOf("OTHER"),
    "NOT PLAYED",
    sides.map(({ table, ended, why }) => (table && ended === null ? [why] : [])),
  );
  return lines;
}

/**
 * The report's lines over `cases`, whose rows `sides` holds for each version of `names`, whether it finds no fault, and
 * the line of every question.
 */
export function judged(cases, names, sides) {
  const [questions, others] = [[], []];
  for (const [index, each] of cases.entries()) {
    const own = sides.map((rows) => rows[index]);
    others.push(...caseLines(each, own, names));
    for (const at of each.ask.keys())
      questions.push(
        questionLine(
          each,
          at,
          own.map((row) => row.answers?.[at]),
          names,
        ),
      );
  }
  const counts = names.map((name, version) => {
    const rows = sides[version];
    const found = Map.groupBy(questions, ({ verdicts }) => verdicts[version]);
    const verdicts = VERDICTS.flatMap((verdict) =>
      found.has(verdict) ? [`${number(found.get(verdict).length)} ${verdict}`] : [],
    );
    const elsewhere = rows.reduce((total, { wrong }) => total + (wrong?.length ?? 0), 0);
    if (elsewhere > 0) verdicts.push(`${number(elsewhere)} WRONG at places not asked`);
    const played = rows.filter(({ ended }) => ended != null);
    const unchecked = played.filter((row) => row.unchecked !== null).length;
    const how = unchecked === 0 ? "" : `, ${number(unchecked)} of them without checks`;
    const runs = `${number(played.length)} of ${some(rows.length, "script")} played${how}`;
    return `${name}: ${[...verdicts, runs].join(", ")}`;
  });
  const every = questions.length <= MOST;
  const lines = [...others, ...questions]
    .filter(({ rank }) => every || rank < VERDICTS.indexOf("gained"))
    .sort((a, b) => a.rank - b.rank)
    .map(({ line }) => line);
  const faulty =
    others.some(({ verdict }) => FAULTS.has(verdict)) ||
    questions.some(({ verdicts }) => verdicts.some((verdict) => FAULTS.has(verdict)));
  return {
    lines: [
      `${some(cases.length, "script")}, ${some(questions.length, "question")}`,
      ...counts,
      ...lines.slice(0, MOST),
      ...(lines.length > MOST ? [`and ${number(lines.length - MOST)} more lines`] : []),
    ],
    clean: !faulty,
    all: [...others, ...questions].map(({ line }) => line),
  };
}
