import { parseArgs } from "node:util";

import {
  commentsAndReviews,
  forgeFromEnvironment,
  forgeList,
  forgeRequest,
  ForgeError,
  PAGE,
  redactingOutput,
  repositoryUrl,
  withoutToken,
} from "./forge.mjs";
import { AREA_PREFIX, readLabelList } from "./label-list.mjs";

// An issue's or pull request's body, comments and reviews, whole, as an agent reads the rulings in them, and the issues
// and pull requests that words find; it writes nothing.
const SEARCH_PAGES = 3;
const SHOWN = 50;
const USAGE = `usage:
  node tools/issues/read-issue.mjs '#N'|URL [--id ID|URL]... | [--last K]
  node tools/issues/read-issue.mjs --search WORDS [--state open|closed|all] [--area NAME]
  node tools/issues/read-issue.mjs --milestones

#N        the issue or pull request, as "#N" (quoted, or the shell reads a comment) or "N"
URL       its address, …/issues/N or …/pulls/N in the forge's repository; with "#issuecomment-ID", as the forge
          links a comment or a review, it also chooses that one, as --id ID does
--id      print only the comment ID, or the review whose address ends "#issuecomment-ID", or the one at URL, which
          gives the item where '#N' is left out and is refused on any other item; repeatable
--last    print only the last K comments and reviews
--search  print the issues the forge's search finds for any of WORDS, in a title, a body or a comment, and the pull
          requests it finds for all of them, one line each: "#N issue, STATE: TITLE" (or "pull request"). WORDS as the
          whole title come first, then titles that hold them all, then titles and bodies that hold them all together,
          then the most of them; in each of these issues first, the newest first. At most ${SHOWN}, then a line saying how
          many more
--state   the state --search finds: open (the default, as the forge's), closed or all
--area    only what has the label area:NAME
--milestones  print the open milestones, one line each: "TITLE: N open, M closed"

Prints "#N issue, STATE: TITLE" (or "pull request"), then "labels: NAMES; milestone: TITLE" ("none" for either), then
the body and each comment, and a pull request's reviews,
oldest first, each after a line "--- body, AUTHOR, TIME", "--- comment ID, AUTHOR, TIME" or "--- review ID STATE,
AUTHOR, TIME" (with " (K inline)" after STATE when the review has K inline comments, which are not printed, and
" at #issuecomment-C" when its address names a comment C), a comment's with ", edited TIME" when it was edited since.
A review is chosen and cited by C, not ID: --id C, or a brief's settled entry naming its whole address,
…/pulls/N#issuecomment-C. With --id or --last, the ones chosen alone, without the labels line and the body.

Sends GET /issues/N, then GET /issues/N/comments, which Forgejo answers whole in one reply (the endpoint takes no
page), and for a pull request GET /pulls/N/reviews, one page of ${PAGE} at a time; --search sends GET /issues?q=… in the
order of relevance: the issues with all the words, at most ${SEARCH_PAGES} pages of ${PAGE}, while one still holds a title with them
all, and one page each of the issues with any and the pull requests with all; --milestones GET
/milestones?state=open, every page. The forge is FORGEJO_SERVER_URL and FORGEJO_REPOSITORY (by
default the temporary Forgejo's repository). Exit status: 0 printed; 2 a refused argument, an --id the item has no
comment or review of, a failed request, or a reply that is malformed or holds fewer comments than its X-Total-Count.
`;

const OPTIONS = {
  id: { type: "string", multiple: true, default: [] },
  last: { type: "string", multiple: true, default: [] },
  search: { type: "string", multiple: true, default: [] },
  state: { type: "string", multiple: true, default: [] },
  area: { type: "string", multiple: true, default: [] },
  milestones: { type: "boolean", default: false },
  help: { type: "boolean", default: false },
};

const NUMBER = /^#?([1-9]\d*)$/u;
const COUNT = /^[1-9]\d*$/u;
// An item's address, and a comment's as the forge links it: the repository's address, then /issues/N or /pulls/N.
const ADDRESS = /^(https?:\/\/\S+)\/(?:issues|pulls)\/([1-9]\d*)(?:#issuecomment-([1-9]\d*))?$/u;
const STATES = ["open", "closed", "all"];

/** Whether `comment` has the fields this tool prints. */
const isComment = (comment) =>
  Number.isSafeInteger(comment?.id) &&
  typeof comment.body === "string" &&
  typeof comment.created_at === "string";

/** Whether `item`, an issue or pull request, has the fields of its heading. */
const isItem = (item) =>
  Number.isSafeInteger(item?.number) &&
  typeof item.title === "string" &&
  typeof item.state === "string";

/** The line that names an issue or pull request. */
const heading = (number, item) =>
  `#${number} ${item.pull_request ? "pull request" : "issue"}, ${item.state}: ${item.title}\n`;

/** The line that names an item's labels and milestone, as a reading prints it after the heading. */
const filing = (item) => {
  const labels = (item.labels ?? [])
    .map((label) => label?.name)
    .filter((name) => typeof name === "string");
  const milestone = typeof item.milestone?.title === "string" ? item.milestone.title : "none";
  return `labels: ${labels.length === 0 ? "none" : labels.join(", ")}; milestone: ${milestone}\n`;
};

/** Whether `milestone` has the fields --milestones prints. */
const isMilestone = (milestone) =>
  typeof milestone?.title === "string" &&
  Number.isSafeInteger(milestone.open_issues) &&
  Number.isSafeInteger(milestone.closed_issues);

/** The line before a text, and the text ending in one line break; `updated` is given for a comment alone, as an issue's
 * update time moves with its labels and comments too. */
function entry(head, { user, created_at: created, body }, updated) {
  const edited = typeof updated === "string" && updated !== created ? `, edited ${updated}` : "";
  const text = body === "" ? "(empty)\n" : body.endsWith("\n") ? body : `${body}\n`;
  return `--- ${head}, ${user?.login ?? "?"}, ${created}${edited}\n${text}`;
}

/** What a reading names, from '#N' or an address and each --id: `{ refusals, number, ids, last, addresses }`. */
function readingOf(values, positionals) {
  const refusals = [];
  const ids = [];
  const addresses = [];
  // Each item number given, with the argument that gives it.
  const items = [];
  const [given] = positionals;
  const address = positionals.length === 1 ? ADDRESS.exec(given) : null;
  const number = positionals.length === 1 ? (NUMBER.exec(given)?.[1] ?? address?.[2]) : undefined;
  if (number !== undefined) items.push([number, given]);
  if (address !== null) {
    addresses.push(given);
    if (address[3] !== undefined) ids.push(Number(address[3]));
  }
  for (const id of values.id) {
    const at = ADDRESS.exec(id);
    if (COUNT.test(id)) ids.push(Number(id));
    else if (at?.[3] === undefined)
      refusals.push(`--id takes a comment's id or its address; got "${id}"`);
    else {
      items.push([at[2], `--id ${id}`]);
      addresses.push(id);
      ids.push(Number(at[3]));
    }
  }
  if (number === undefined && (positionals.length > 0 || items.length === 0))
    refusals.unshift(
      `give one item as "#N", "N" or its address; got ${positionals.map((p) => `"${p}"`).join(", ") || "none"}`,
    );
  const [[item] = []] = items;
  for (const [other, argument] of items.slice(1))
    if (other !== item) refusals.push(`${argument} is on #${other}, not on #${item}`);
  const last = values.last[0];
  if (values.last.length > 1) refusals.push("give --last once");
  if (last !== undefined && !COUNT.test(last))
    refusals.push(`--last takes a number of 1 or more; got "${last}"`);
  if ((values.id.length > 0 || ids.length > 0) && last !== undefined)
    refusals.push("--id and --last exclude each other");
  if (values.state.length > 0) refusals.push("--state goes with --search");
  if (values.area.length > 0) refusals.push("--area goes with --search");
  return { refusals, number: item, ids, last, addresses };
}

/** `text` in lower case, each run of spaces one. */
const folded = (text) => text.toLowerCase().replace(/\s+/gu, " ").trim();

/** What a search names: `{ refusals, title, words, state, area }`, `title` its words as a whole title would be. */
function searchOf(values, positionals) {
  const refusals = [];
  const title = folded(values.search[0]);
  // (without the quotes, brackets and dashes around each, which the forge reads as its operators)
  const words = title
    .split(/["\\\s]+/u)
    .map((word) => word.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, ""))
    .filter((word, at, all) => word !== "" && all.indexOf(word) === at);
  if (values.search.length > 1) refusals.push("give --search once, its words in one argument");
  if (words.length === 0) refusals.push("--search takes words; got none");
  if (positionals.length > 0 || values.id.length > 0 || values.last.length > 0)
    refusals.push("--search takes no item, --id or --last");
  const state = values.state[0] ?? "open";
  if (values.state.length > 1) refusals.push("give --state once");
  if (values.area.length > 1) refusals.push("give --area once");
  const area = values.area[0]?.replace(AREA_PREFIX, "");
  if (area !== undefined) {
    // (the forge leaves out a label it does not know, and finds everything)
    const areas = readLabelList()
      .filter(({ name }) => name.startsWith(AREA_PREFIX))
      .map(({ name }) => name.slice(AREA_PREFIX.length));
    if (!areas.includes(area)) refusals.push(`--area takes ${areas.join(", ")}; got "${area}"`);
  }
  if (!STATES.includes(state)) refusals.push(`--state takes ${STATES.join(", ")}; got "${state}"`);
  return { refusals, title, words, state, area };
}

/** Whether `text`, in lower case, has a word that begins with `word`. */
const holds = (text, word) => {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1))
    if (!/[\p{L}\p{N}_]$/u.test(text.slice(Math.max(0, at - 2), at))) return true;
  return false;
};

/** The headings of what the forge finds for a search, in the order the usage gives. */
async function search(forge, fetch, { title, words, state, area }) {
  const labels = area === undefined ? "" : `&labels=${encodeURIComponent(AREA_PREFIX + area)}`;
  const get = async (query, type, page = 1) => {
    const path = `/issues?state=${state}&type=${type}${labels}&q=${encodeURIComponent(query)}&sort=relevance&limit=${PAGE}&page=${page}`;
    const reply = await forgeRequest(forge, fetch, "GET", path);
    if (!Array.isArray(reply.data))
      throw new ForgeError(`GET ${path}: the forge did not answer with a list`);
    const malformed = reply.data.findIndex((item) => !isItem(item));
    if (malformed !== -1)
      throw new ForgeError(
        `GET ${path}: item ${malformed + 1} is malformed: ${withoutToken(forge, JSON.stringify(reply.data[malformed])).slice(0, 100)}`,
      );
    return reply;
  };
  const inTitle = (item) => words.every((word) => holds(item.title.toLowerCase(), word));
  // (the forge finds any of the words, but all of those in quotes, which leaves out the bodies that repeat one: of 62
  // searches none missed a title with them all, #7584)
  const all = words.map((word) => `"${word}"`).join(" ");
  const pulls = await get(all, "pulls");
  const any = await get(words.join(" "), "issues");
  const found = [...any.data, ...pulls.data];
  for (let page = 1, read = 0; page <= SEARCH_PAGES; page++) {
    const { data, total, more } = await get(all, "issues", page);
    found.push(...data);
    read += data.length;
    if (more === false || read === total || !data.some(inTitle)) break;
  }
  const placeOf = (item) => {
    if (folded(item.title) === title) return 0;
    if (inTitle(item)) return 1;
    const text = `${item.title}\n${item.body ?? ""}`.toLowerCase();
    return 2 + words.filter((word) => !holds(text, word)).length;
  };
  const ranked = [...new Map(found.map((item) => [item.number, item])).values()]
    .map((item) => ({ item, place: placeOf(item), pull: item.pull_request ? 1 : 0 }))
    .toSorted((a, b) => a.place - b.place || a.pull - b.pull || b.item.number - a.item.number);
  const lines = ranked.slice(0, SHOWN).map(({ item }) => heading(item.number, item));
  if (lines.length === 0) lines.push("nothing found\n");
  const [issues, others] = [any, pulls].map(
    ({ data, total, more }) => total ?? (more === false ? data.length : NaN),
  );
  const left = Math.max(ranked.length, issues + others) - Math.min(ranked.length, SHOWN);
  if (Number.isNaN(left)) lines.push("… perhaps more: the forge gave no count\n");
  else if (left > 0) lines.push(`… ${left} more; narrow the words\n`);
  return lines.join("");
}

/** Runs the tool; returns its exit status. */
export async function run({ argv, env, fetch, stdout: out, stderr: errors }) {
  const stdout = redactingOutput(out, env);
  const stderr = redactingOutput(errors, env);
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    }));
  } catch (error) {
    stderr.write(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    stdout.write(USAGE);
    return 0;
  }
  const { refusals, ...request } = values.milestones
    ? {
        refusals:
          positionals.length > 0 ||
          Object.values(values).some((v) => Array.isArray(v) && v.length > 0)
            ? ["--milestones takes nothing else"]
            : [],
        milestones: true,
      }
    : values.search.length > 0
      ? searchOf(values, positionals)
      : readingOf(values, positionals);
  if (refusals.length > 0) {
    stderr.write(`${refusals.join("\n")}\n`);
    return 2;
  }

  let forge;
  try {
    forge = forgeFromEnvironment(env);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  const elsewhere = (request.addresses ?? []).filter(
    (address) => ADDRESS.exec(address)[1] !== repositoryUrl(forge),
  );
  if (elsewhere.length > 0) {
    stderr.write(
      elsewhere.map((address) => `${address} is not in ${repositoryUrl(forge)}\n`).join(""),
    );
    return 2;
  }
  try {
    if (request.milestones) {
      const open = await forgeList(forge, fetch, "/milestones?state=open", isMilestone);
      stdout.write(
        open.length === 0
          ? "no open milestone\n"
          : open
              .map((m) => `${m.title}: ${m.open_issues} open, ${m.closed_issues} closed\n`)
              .join(""),
      );
      return 0;
    }
    if (request.words !== undefined) {
      stdout.write(await search(forge, fetch, request));
      return 0;
    }
    const { number, ids, last } = request;
    const item = (await forgeRequest(forge, fetch, "GET", `/issues/${number}`)).data;
    if (typeof item?.title !== "string" || typeof item.state !== "string")
      throw new ForgeError(`GET /issues/${number}: the reply has no title or state`);
    const path = `/issues/${number}/comments`;
    const { data: comments, total } = await forgeRequest(forge, fetch, "GET", path);
    if (!Array.isArray(comments))
      throw new ForgeError(`GET ${path}: the forge did not answer with a list`);
    const malformed = comments.findIndex((comment) => !isComment(comment));
    if (malformed !== -1)
      throw new ForgeError(
        `GET ${path}: comment ${malformed + 1} is malformed: ${withoutToken(forge, JSON.stringify(comments[malformed])).slice(0, 100)}`,
      );
    if (total !== null && total !== comments.length)
      throw new ForgeError(`GET ${path}: the reply holds ${comments.length} of ${total} comments`);
    const entries = await commentsAndReviews(forge, fetch, number, comments, !!item.pull_request);

    const selected = ids.length > 0 || last !== undefined;
    let chosen = entries;
    if (ids.length > 0) {
      const wanted = new Set(ids);
      const missing = [...wanted].filter((id) => !entries.some((each) => each.comment === id));
      if (missing.length > 0) {
        stderr.write(
          `#${number} has no comment or review ${missing.join(", ")}; its ids: ` +
            `${entries.flatMap((each) => each.comment ?? []).join(", ") || "none"}\n`,
        );
        return 2;
      }
      chosen = entries.filter((each) => wanted.has(each.comment));
    } else if (last !== undefined) chosen = entries.slice(-Number(last));

    const lines = [heading(number, item)];
    if (!selected) lines.push(filing(item), entry("body", { ...item, body: item.body ?? "" }));
    for (const each of chosen)
      lines.push(entry(each.head, { ...each, created_at: each.at }, each.updated));
    stdout.write(lines.join(""));
    return 0;
  } catch (error) {
    stderr.write(`${error instanceof ForgeError ? error.message : error.stack}\n`);
    return 2;
  }
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    fetch: globalThis.fetch,
    stdout: process.stdout,
    stderr: process.stderr,
  });
