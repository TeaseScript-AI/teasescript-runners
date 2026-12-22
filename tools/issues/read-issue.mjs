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

// An issue's or pull request's body, comments and reviews, whole, as an agent reads the rulings in them, and the issues
// and pull requests that words find; it writes nothing.
const SEARCH_PAGES = 2;
const USAGE = `usage:
  node tools/issues/read-issue.mjs '#N'|URL [--id ID|URL]... | [--last K]
  node tools/issues/read-issue.mjs --search WORDS [--state open|closed|all]
  node tools/issues/read-issue.mjs --milestones

#N        the issue or pull request, as "#N" (quoted, or the shell reads a comment) or "N"
URL       its address, …/issues/N or …/pulls/N in the forge's repository; with "#issuecomment-ID", as the forge
          links a comment or a review, it also chooses that one, as --id ID does
--id      print only the comment ID, or the review whose address ends "#issuecomment-ID", or the one at URL, which
          gives the item where '#N' is left out and is refused on any other item; repeatable
--last    print only the last K comments and reviews
--search  print the issues and pull requests the forge's search finds for WORDS, in its order, one line each:
          "#N issue, STATE: TITLE" (or "pull request"); at most ${SEARCH_PAGES * PAGE}, then a line saying how many more
--state   the state --search finds: open (the default, as the forge's), closed or all
--milestones  print the open milestones, one line each: "TITLE: N open, M closed"

Prints "#N issue, STATE: TITLE" (or "pull request"), then "labels: NAMES; milestone: TITLE" ("none" for either), then
the body and each comment, and a pull request's reviews,
oldest first, each after a line "--- body, AUTHOR, TIME", "--- comment ID, AUTHOR, TIME" or "--- review ID STATE,
AUTHOR, TIME" (with " (K inline)" after STATE when the review has K inline comments, which are not printed, and
" at #issuecomment-C" when its address names a comment C), a comment's with ", edited TIME" when it was edited since.
A review is chosen and cited by C, not ID: --id C, or a brief's settled entry naming its whole address,
…/pulls/N#issuecomment-C. With --id or --last, the ones chosen alone, without the labels line and the body.

Sends GET /issues/N, then GET /issues/N/comments, which Forgejo answers whole in one reply (the endpoint takes no
page), and for a pull request GET /pulls/N/reviews, one page of ${PAGE} at a time; --search sends GET /issues?q=WORDS,
one page of ${PAGE} at a time, at most ${SEARCH_PAGES}; --milestones GET /milestones?state=open, every page. The forge
is FORGEJO_SERVER_URL and FORGEJO_REPOSITORY (by
default the temporary Forgejo's repository). Exit status: 0 printed; 2 a refused argument, an --id the item has no
comment or review of, a failed request, or a reply that is malformed or holds fewer comments than its X-Total-Count.
`;

const OPTIONS = {
  id: { type: "string", multiple: true, default: [] },
  last: { type: "string", multiple: true, default: [] },
  search: { type: "string", multiple: true, default: [] },
  state: { type: "string", multiple: true, default: [] },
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
  return { refusals, number: item, ids, last, addresses };
}

/** What a search names: `{ refusals, words, state }`. */
function searchOf(values, positionals) {
  const refusals = [];
  const words = values.search[0].trim();
  if (values.search.length > 1) refusals.push("give --search once, its words in one argument");
  if (words === "") refusals.push("--search takes words; got none");
  if (positionals.length > 0 || values.id.length > 0 || values.last.length > 0)
    refusals.push("--search takes no item, --id or --last");
  const state = values.state[0] ?? "open";
  if (values.state.length > 1) refusals.push("give --state once");
  if (!STATES.includes(state)) refusals.push(`--state takes ${STATES.join(", ")}; got "${state}"`);
  return { refusals, words, state };
}

/** The headings of what the forge's search finds for `words` in `state`, from at most SEARCH_PAGES pages. */
async function search(forge, fetch, { words, state }) {
  const found = [];
  let total = null;
  let ended = false;
  for (let page = 1; page <= SEARCH_PAGES && !ended; page++) {
    const path = `/issues?state=${state}&q=${encodeURIComponent(words)}&limit=${PAGE}&page=${page}`;
    const reply = await forgeRequest(forge, fetch, "GET", path);
    if (!Array.isArray(reply.data))
      throw new ForgeError(`GET ${path}: the forge did not answer with a list`);
    const malformed = reply.data.findIndex((item) => !isItem(item));
    if (malformed !== -1)
      throw new ForgeError(
        `GET ${path}: item ${malformed + 1} is malformed: ${withoutToken(forge, JSON.stringify(reply.data[malformed])).slice(0, 100)}`,
      );
    found.push(...reply.data);
    total = reply.total;
    ended =
      reply.data.length === 0 || reply.more === false || (total !== null && found.length >= total);
  }
  const lines = found.map((item) => heading(item.number, item));
  if (lines.length === 0) lines.push("nothing found\n");
  if (total !== null && total > found.length)
    lines.push(`… ${total - found.length} more; narrow the words\n`);
  else if (total === null && !ended) lines.push("… perhaps more: the forge gave no count\n");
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
