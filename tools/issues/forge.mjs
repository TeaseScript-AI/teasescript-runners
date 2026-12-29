// The forge's API for the issue tools: its address, repository and token from the environment, requests that carry the
// token only in their Authorization header, and the output wrapper through which the tools print, which replaces the
// token wherever it appears.
//
// The token is `FORGEJO_TOKEN` where it is set and not empty, else the agents' token file under `HOME`, read here so that
// no command line holds it. `FORGEJO_SERVER_URL` and `FORGEJO_REPOSITORY` default to the temporary Forgejo's
// repository; a Forgejo Actions job sets all three itself.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_SERVER = "http://agents.home.arpa:3000";
const DEFAULT_REPOSITORY = "TeaseScript-AI/teasescript-platform";
// The agents' token file (/opt/apps/forgejo/README.md, "Access"), below `HOME`: a message names the file, never the token.
const TOKEN_FILE = ".config/forgejo/wqaed401.token";
// Forgejo's `max_response_items` (`GET /api/v1/settings/api`); a forge with a lower cap cuts each page to it, and
// `forgeList` reads on until an empty page, or a reply whose `X-HasMore` says it was the last.
export const PAGE = 50;

/** A refusal or failure of the forge; `status` is the HTTP status of a reply that is not ok. */
export class ForgeError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// Each environment's token as first read, so that a run's requests and its redaction use one token.
const tokens = new WeakMap();

/** `tokenFrom(env)`, read once for each `env`. */
function tokenOf(env) {
  if (!tokens.has(env)) tokens.set(env, tokenFrom(env));
  return tokens.get(env);
}

/**
 * `{ token, source }`: `FORGEJO_TOKEN` where it is not empty, else the token file's text without its final line breaks,
 * as `$(cat FILE)` gives it; `problem` says why there is none, with `token` "".
 */
function tokenFrom(env) {
  if (env.FORGEJO_TOKEN) return { token: env.FORGEJO_TOKEN, source: "FORGEJO_TOKEN" };
  if (!env.HOME)
    return {
      token: "",
      problem: `FORGEJO_TOKEN is not set, and without HOME the token file ~/${TOKEN_FILE} is not found`,
    };
  const file = join(env.HOME, TOKEN_FILE);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const reason = error.code === "ENOENT" ? "does not exist" : `cannot be read (${error.code})`;
    return { token: "", problem: `FORGEJO_TOKEN is not set, and the token file ${file} ${reason}` };
  }
  const token = text.replace(/\n+$/u, "");
  if (token === "")
    return { token, problem: `FORGEJO_TOKEN is not set, and the token file ${file} is empty` };
  return { token, source: `the token file ${file}` };
}

/** The forge the environment `env` (this process's by default) names, or a ForgeError saying what is missing. */
export function forgeFromEnvironment(env = process.env) {
  const { token, source, problem } = tokenOf(env);
  if (problem !== undefined) throw new ForgeError(problem);
  // A header value cannot hold whitespace or control characters, and fetch's refusal would quote the value.
  if (!/^[\x21-\x7e]+$/u.test(token))
    throw new ForgeError(`${source} holds whitespace or characters a token cannot have`);
  const server = (env.FORGEJO_SERVER_URL || DEFAULT_SERVER).replace(/\/+$/u, "");
  const repository = env.FORGEJO_REPOSITORY || DEFAULT_REPOSITORY;
  return { server, repository, token };
}

/** The web address of the forge's repository. */
export const repositoryUrl = (forge) => `${forge.server}/${forge.repository}`;

/** `text` with the forge's token replaced by `<token>`: done before a cut, which would leave a part no redaction finds. */
export const withoutToken = (forge, text) => String(text).replaceAll(forge.token, "<token>");

/** A draft's title prefix, after any space: Forgejo's `WIP:` or `[WIP]` in any case, which CI fails at once. */
export const DRAFT_PREFIX = /^\s*(?:WIP:|\[WIP\])\s*/iu;

/**
 * The comment `integration.mjs land` closes an included pull request with, a `report` paragraph after it, and how its
 * first line is read back.
 */
export const landedComment = (integration, sha, report) =>
  `Landed in #${integration} as ${sha}${report ? `\n\n${report}` : ""}`;
export const LANDED_COMMENT = /^Landed in #([1-9]\d*) as ([0-9a-f]{40})(?:\n|$)/u;

/**
 * `stream` with every occurrence of the token `forgeFromEnvironment` takes replaced by `<token>`: the one place that
 * keeps the token out of the tools' output, whatever a message quotes (a forge's reply, an address, a stack).
 */
export function redactingOutput(stream, env) {
  const { token } = tokenOf(env);
  return {
    write: (chunk) =>
      stream.write(token === "" ? chunk : String(chunk).replaceAll(token, "<token>")),
  };
}

/**
 * One request to `/api/v1/repos/<repository><path>`. Returns `{ data, total, more }`: the parsed JSON (null for an empty
 * reply), the `X-Total-Count` header as a number and `X-HasMore` as a boolean (each null without one). A failed request
 * or reply, a reply outside 2xx, or a count or `X-HasMore` of another form throws a ForgeError with the method, path,
 * status and the forge's message. A `body` that is a FormData goes as a multipart form (an upload), any other as JSON.
 */
export async function forgeRequest(forge, fetch, method, path, body) {
  const options = {
    method,
    headers: { Authorization: `token ${forge.token}`, Accept: "application/json" },
  };
  if (body instanceof FormData) options.body = body;
  else if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  let reply;
  let text;
  try {
    reply = await fetch(`${forge.server}/api/v1/repos/${forge.repository}${path}`, options);
    text = await reply.text();
  } catch (error) {
    throw new ForgeError(`${method} ${path}: ${error.cause?.message ?? error.message}`);
  }
  let data = null;
  if (text !== "") {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!reply.ok) {
    const message = typeof data === "object" && data !== null ? data.message : data;
    throw new ForgeError(
      `${method} ${path}: ${reply.status} ${message ?? ""}`.trim(),
      reply.status,
    );
  }
  const total = reply.headers.get("x-total-count");
  if (total !== null && !/^\d+$/u.test(total))
    throw new ForgeError(`${method} ${path}: the count "${total}" is no whole number`);
  const more = reply.headers.get("x-hasmore");
  if (more !== null && more !== "true" && more !== "false")
    throw new ForgeError(`${method} ${path}: X-HasMore "${more}" is neither true nor false`);
  return {
    data,
    total: total === null ? null : Number(total),
    more: more === null ? null : more === "true",
  };
}

/**
 * Every item of a paged list (`path` without `page` and `limit`), each of which `valid` admits; a null page counts as
 * empty when its `X-HasMore` is false, as Forgejo answers past a pull request's last files.
 */
export async function forgeList(forge, fetch, path, valid = () => true) {
  const items = [];
  const join = path.includes("?") ? "&" : "?";
  for (let page = 1; ; page++) {
    const pagePath = `${path}${join}limit=${PAGE}&page=${page}`;
    const { data, more } = await forgeRequest(forge, fetch, "GET", pagePath);
    if (data === null && more === false) return items;
    items.push(...listed(forge, pagePath, data, valid));
    if (data.length === 0 || more === false) return items;
  }
}

/** `data`, the answer to `path`, where it is a list whose items `valid` admits; else a ForgeError names what it is. */
function listed(forge, path, data, valid) {
  if (!Array.isArray(data))
    throw new ForgeError(`GET ${path}: the forge did not answer with a list`);
  const malformed = data.findIndex((item) => !valid(item));
  if (malformed !== -1)
    throw new ForgeError(
      `GET ${path}: item ${malformed + 1} is malformed: ${withoutToken(forge, JSON.stringify(data[malformed])).slice(0, 100)}`,
    );
  return data;
}

/** How many open pull requests a page holds, how many pages are asked for at once, and how often the list is read. */
const PULLS_PAGE = 10;
const PULLS_AT_ONCE = 8;
const PULLS_TRIES = 3;

/**
 * The open pull requests, by number: small pages at once, as the forge takes a tenth of a second for each pull request
 * of a page, one after another (73 took 7 s in pages of 50, 2 s so). One that closes between two pages' answers moves
 * another off both: then the counts differ, and it reads the list again.
 */
export async function openPulls(forge, fetch, tries = PULLS_TRIES) {
  const pulls = new Map();
  const totals = new Set();
  for (let first = 1; ; first += PULLS_AT_ONCE) {
    const pages = await Promise.all(
      Array.from({ length: PULLS_AT_ONCE }, async (_, at) => {
        const path = `/pulls?state=open&limit=${PULLS_PAGE}&page=${first + at}`;
        const { data, total } = await forgeRequest(forge, fetch, "GET", path);
        const valid = (pull) => Number.isSafeInteger(pull?.number) && pull.number > 0;
        listed(forge, path, data, valid);
        if (total === null) throw new ForgeError(`GET ${path}: the forge gave no count`);
        totals.add(total);
        return data;
      }),
    );
    for (const pull of pages.flat()) pulls.set(pull.number, pull);
    if (pages.at(-1).length === 0 || pulls.size >= Math.max(...totals)) break;
  }
  if (totals.size === 1 && totals.has(pulls.size))
    return [...pulls.values()].sort((a, b) => a.number - b.number);
  if (tries > 1) return openPulls(forge, fetch, tries - 1);
  throw new ForgeError(`the list of open pull requests changed at each of ${PULLS_TRIES} readings`);
}

/** The open milestone whose title is `title`, as `{ milestone }`; or `{ refusal }`, which names the open ones. */
export async function openMilestone(forge, fetch, title) {
  const open = await forgeList(forge, fetch, "/milestones?state=open");
  const milestone = open.find((candidate) => candidate.title === title);
  if (milestone !== undefined) return { milestone };
  const titles = open.map((each) => `"${each.title}"`).join(", ");
  return { refusal: `no open milestone "${title}"; the open ones: ${titles}` };
}

/** Whether `review`, of a pull request's reviews, has the fields the tools print. */
const isReview = (review) =>
  Number.isSafeInteger(review?.id) &&
  typeof review.state === "string" &&
  typeof review.body === "string" &&
  typeof review.submitted_at === "string";

/**
 * An issue's `comments`, as GET /issues/N/comments gives them, and when `pull`, the pull request's reviews, which that
 * list leaves out, oldest first (a comment first at the same time). Each is `{ head, comment, at, updated, user, body }`:
 * `head` "comment ID" or "review ID STATE", with " (K inline)" for its inline comments and " at #issuecomment-C" for
 * the comment C a review's address names; `comment` the comment's id, or C; `updated` a comment's alone.
 */
export async function commentsAndReviews(forge, fetch, number, comments, pull) {
  const reviews = pull ? await forgeList(forge, fetch, `/pulls/${number}/reviews`, isReview) : [];
  const time = ({ at }) => Date.parse(at) || 0;
  return [
    ...comments.map(({ id, created_at: at, updated_at: updated, user, body }) => ({
      head: `comment ${id}`,
      comment: id,
      at,
      updated,
      user,
      body,
    })),
    ...reviews.map(
      ({ id, state, comments_count: inline, html_url, submitted_at: at, user, body }) => {
        const comment = /#issuecomment-([1-9]\d*)$/u.exec(html_url ?? "")?.[1];
        return {
          head:
            `review ${id} ${state}${inline > 0 ? ` (${inline} inline)` : ""}` +
            (comment === undefined ? "" : ` at #issuecomment-${comment}`),
          comment: comment === undefined ? undefined : Number(comment),
          at,
          user,
          body,
        };
      },
    ),
  ].sort((a, b) => time(a) - time(b));
}
