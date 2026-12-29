import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { colorKey } from "./label-list.mjs";

// A stand-in for the forge's API in the issue tools' tests: it keeps labels, issues and milestones in memory, answers
// the requests the tools make and records every write. It throws when the token is in a request's URL and answers 401
// without it in the Authorization header; it does not look for the token elsewhere. Like Forgejo, it keeps a label's
// colour as six lowercase hex digits and cuts a page to its `cap` (Forgejo's `max_response_items`).

const TOKEN = "test-token";

export function fakeForge({
  labels = [],
  issues = [],
  milestones = [],
  forms = [],
  // Pull requests share the issues' numbers: a new one takes the next after `taken` numbers someone else took
  // first, and its head commit from `headOf(branch)`, again at each request while it is open, as a push moves it. A
  // pull request's `files` are names or { filename, … }.
  pulls = [],
  comments = [],
  // A pull request's reviews: { on, id, user, state, body, submitted_at }.
  reviews = [],
  statuses = {},
  // CI runs, newest last: { id, commit_sha, jobs: [{ id, name, status, steps, log }] }; a job's log is plain text.
  runs = [],
  // The action tasks, newest first, as Forgejo lists them: { id, name, head_sha, run_number, status, … }.
  tasks = [],
  // The branches' names.
  branches = ["main"],
  taken = 0,
  headOf = () => undefined,
  // A merge's commit, made by the test: `(pull) => sha`; without it the merge commit's SHA is a stand-in.
  mergeOf = () => "0".repeat(40),
  cap = 50,
} = {}) {
  const state = {
    labels: labels.map((label, index) => ({
      id: index + 1,
      ...label,
      color: colorKey(label.color),
    })),
    issues: issues.map((issue) => ({ state: "open", ...issue })),
    milestones,
    forms,
    pulls: pulls.map((pull) => ({ state: "open", labels: [], base: { ref: "main" }, ...pull })),
    comments: comments.map((comment) => ({ ...comment })),
    reviews,
    statuses,
    runs,
    tasks,
    writes: [],
  };
  const numbered = () => [...state.issues, ...state.pulls].sort((a, b) => b.number - a.number);
  const pullOf = (number) => state.pulls.find((pull) => pull.number === Number(number));
  let nextLabel = state.labels.length + 1;
  const reply = (status, data, headers = {}) =>
    new Response(data === undefined ? null : JSON.stringify(data), { status, headers });
  const page = (items, query) => {
    const limit = Math.min(Number(query.get("limit") ?? 30), cap);
    const start = (Number(query.get("page") ?? 1) - 1) * limit;
    return reply(200, items.slice(start, start + limit), { "X-Total-Count": String(items.length) });
  };

  async function fetch(url, { method = "GET", headers = {}, body } = {}) {
    if (url.includes(TOKEN)) throw new Error("the token is in the URL");
    if (headers.Authorization !== `token ${TOKEN}`)
      return reply(401, { message: "token is required" });
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/api/v1/user") return reply(200, { login: "agent" });
    const path = pathname.replace(/^\/api\/v1\/repos\/owner\/repo/u, "");
    // (an upload sent as JSON would not reach Forgejo as a form)
    if (body instanceof FormData && headers["Content-Type"] !== undefined)
      return reply(400, { message: "an upload goes as multipart/form-data" });
    // (an upload's form is kept as its file's name, the `name` asked for and its bytes)
    const data =
      body === undefined
        ? undefined
        : body instanceof FormData
          ? {
              file: body.get("attachment").name,
              name: searchParams.get("name"),
              bytes: [...new Uint8Array(await body.get("attachment").arrayBuffer())],
            }
          : JSON.parse(body);
    for (const pull of state.pulls)
      if (pull.opened && pull.state === "open") pull.head.sha = headOf(pull.head.ref);
    if (method !== "GET") state.writes.push({ method, path, body: data });
    if (method === "GET" && path === "/labels") return page(state.labels, searchParams);
    if (method === "POST" && path === "/labels") {
      const label = { id: nextLabel++, ...data, color: colorKey(data.color) };
      state.labels.push(label);
      return reply(201, label);
    }
    const labelPath = /^\/labels\/(\d+)$/u.exec(path);
    if (labelPath) {
      const label = state.labels.find((candidate) => candidate.id === Number(labelPath[1]));
      if (label === undefined) return reply(404, { message: "label not found" });
      if (method === "PATCH") {
        Object.assign(label, data, { color: colorKey(data.color) });
        return reply(200, label);
      }
      if (method === "DELETE") {
        state.labels = state.labels.filter((candidate) => candidate !== label);
        return reply(204);
      }
    }
    // Like Forgejo, the list holds pull requests too, marked by `pull_request`, and a state, open unless given; `q`
    // stands in for its search as words found in a title or body, in any case: each one in quotes, else any.
    if (
      method === "GET" &&
      path === "/issues" &&
      (searchParams.has("q") || !searchParams.has("labels"))
    ) {
      const query = (searchParams.get("q") ?? "").toLowerCase();
      const quoted = [...query.matchAll(/"([^"]+)"/gu)].map(([, word]) => word);
      const found = (text) =>
        quoted.length > 0
          ? quoted.every((word) => text.includes(word))
          : query.split(" ").some((word) => text.includes(word));
      const type = searchParams.get("type");
      const label = searchParams.get("labels");
      const wanted = searchParams.get("state") ?? "open";
      return page(
        numbered()
          .filter(
            (item) =>
              ["all", item.state].includes(wanted) &&
              [null, state.pulls.includes(item) ? "pulls" : "issues"].includes(type) &&
              (label === null || (item.labels ?? []).some(({ name }) => name === label)) &&
              found(`${item.title ?? ""}\n${item.body ?? ""}`.toLowerCase()),
          )
          .map((item) => (state.pulls.includes(item) ? { ...item, pull_request: {} } : item)),
        searchParams,
      );
    }
    if (method === "GET" && path === "/issues") {
      const name = searchParams.get("labels");
      return page(
        state.issues.filter((issue) => issue.labels.includes(name)),
        searchParams,
      );
    }
    if (method === "POST" && path === "/issues") {
      const number = 3000 + state.issues.length;
      state.issues.push({ number, ...data });
      return reply(201, { number, html_url: `http://forge.test/owner/repo/issues/${number}` });
    }
    if (method === "GET" && path === "/milestones") return page(state.milestones, searchParams);
    if (method === "GET" && path === "/issue_templates") return reply(200, state.forms);
    const branchPath = /^\/branches\/([^/]+)$/u.exec(path);
    if (branchPath && method === "GET") {
      const name = decodeURIComponent(branchPath[1]);
      return branches.includes(name)
        ? reply(200, { name })
        : reply(404, { message: "The target couldn't be found." });
    }
    // Like Forgejo, a state of "all" and an exact head or base branch name filter the list; a head's label keeps the
    // name where its ref is refs/pull/N/head, its branch deleted.
    if (method === "GET" && path === "/pulls") {
      const wanted = (name, actual) => !searchParams.has(name) || searchParams.get(name) === actual;
      return page(
        state.pulls.filter(
          (pull) =>
            ["all", pull.state].includes(searchParams.get("state")) &&
            wanted("head", pull.head?.label ?? pull.head?.ref) &&
            wanted("base", pull.base?.ref),
        ),
        searchParams,
      );
    }
    if (method === "POST" && path === "/pulls") {
      const number = (numbered()[0]?.number ?? 0) + 1 + taken;
      const pull = {
        number,
        state: "open",
        labels: [],
        title: data.title,
        body: data.body,
        base: { ref: data.base },
        merge_base: headOf(data.base),
        head: { ref: data.head, sha: headOf(data.head) },
        html_url: `http://forge.test/owner/repo/pulls/${number}`,
        opened: true,
      };
      state.pulls.push(pull);
      return reply(201, pull);
    }
    const pullPath =
      /^\/(pulls|issues)\/(\d+)(\/merge|\/comments|\/reviews|\/files|\/commits)?$/u.exec(path);
    const pull = pullPath && pullOf(pullPath[2]);
    const issuePath = pullPath && pullPath[1] === "issues" && pullPath[3] === undefined;
    if (issuePath && method === "PATCH" && !pull) {
      const issue = state.issues.find((item) => item.number === Number(pullPath[2]));
      if (issue === undefined) return reply(404, { message: "issue not found" });
      return reply(201, Object.assign(issue, data));
    }
    if (issuePath && method === "GET") {
      const issue = pull ?? state.issues.find((item) => item.number === Number(pullPath[2]));
      if (issue === undefined) return reply(404, { message: "issue not found" });
      // Like Forgejo, an issue's reply marks a pull request by `pull_request`.
      return reply(200, {
        html_url: `http://forge.test/owner/repo/${pull ? "pulls" : "issues"}/${issue.number}`,
        ...issue,
        pull_request: pull && { merged: pull.merged ?? false },
        labels: (issue.labels ?? []).map((label) =>
          typeof label === "string" ? { name: label } : label,
        ),
      });
    }
    if (pullPath && pullPath[3] === "/comments" && method === "POST") {
      const comment = { id: 20000 + state.comments.length, on: Number(pullPath[2]), ...data };
      state.comments.push(comment);
      return reply(201, {
        ...comment,
        html_url: `http://forge.test/owner/repo/issues/${comment.on}#issuecomment-${comment.id}`,
      });
    }
    // Like Forgejo, an issue's attachment is downloaded by its uuid.
    const assetsPath = /^\/issues\/(\d+)\/assets$/u.exec(path);
    if (assetsPath && method === "POST") {
      const uuid = `uuid-${state.writes.length}`;
      return reply(201, {
        id: state.writes.length,
        name: data.name ?? data.file,
        size: data.bytes.length,
        uuid,
        browser_download_url: `http://forge.test/attachments/${uuid}`,
      });
    }
    // Like Forgejo, an issue's comments come in one reply with their count, a pull request's reviews in pages.
    if (pullPath && pullPath[3] === "/comments" && method === "GET") {
      const listed = state.comments.filter((comment) => comment.on === Number(pullPath[2]));
      return reply(200, listed, { "X-Total-Count": String(listed.length) });
    }
    if (pull && pullPath[1] === "pulls" && pullPath[3] === "/reviews" && method === "GET")
      return page(
        state.reviews.filter((review) => review.on === pull.number),
        searchParams,
      );
    // A pull request's commits, from its `commits` (SHAs), in pages
    if (pull && pullPath[1] === "pulls" && pullPath[3] === "/commits" && method === "GET")
      return page(
        (pull.commits ?? []).map((sha) => ({ sha })),
        searchParams,
      );
    // Like Forgejo, a pull request's files say whether more follow, and a page without any is null
    if (pull && pullPath[1] === "pulls" && pullPath[3] === "/files" && method === "GET") {
      const files = (pull.files ?? []).map((file) =>
        typeof file === "string" ? { filename: file } : file,
      );
      const limit = Math.min(Number(searchParams.get("limit") ?? 30), cap);
      const at = Number(searchParams.get("page") ?? 1);
      const slice = files.slice((at - 1) * limit, at * limit);
      return reply(200, slice.length === 0 ? null : slice, {
        "X-Total-Count": String(files.length),
        "X-HasMore": String(at * limit < files.length),
      });
    }
    if (pull && pullPath[1] === "pulls" && pullPath[3] === undefined) {
      if (method === "GET") return reply(200, pull);
      if (method === "PATCH") {
        Object.assign(pull, data);
        return reply(201, pull);
      }
    }
    if (pull && pullPath[3] === "/merge" && method === "POST") {
      if (data.head_commit_id !== pull.head.sha) return reply(409, { message: "head out of date" });
      Object.assign(pull, { state: "closed", merged: true, merge_commit_sha: mergeOf(pull) });
      // As Forgejo's merge into the default branch does, a merge here closes the issues its body closes.
      for (const [, number] of (pull.body ?? "").matchAll(/\bcloses #(\d+)\b/giu)) {
        const issue = state.issues.find((item) => item.number === Number(number));
        if (issue !== undefined) issue.state = "closed";
      }
      return reply(200);
    }
    // Like Forgejo, a pull request's labels go through its issue's endpoint too.
    const issueLabel = /^\/issues\/(\d+)\/labels(?:\/(\d+))?$/u.exec(path);
    if (issueLabel) {
      const issue = numbered().find((item) => item.number === Number(issueLabel[1]));
      if (issue === undefined) return reply(404, { message: "issue not found" });
      if (method === "DELETE" && issueLabel[2] !== undefined) {
        issue.labels = issue.labels.filter((label) => label.id !== Number(issueLabel[2]));
        return reply(204);
      }
      if (method === "POST" && issueLabel[2] === undefined) {
        issue.labels = [
          ...(issue.labels ?? []),
          ...state.labels.filter((label) => data.labels.includes(label.id)),
        ];
        return reply(200, issue.labels);
      }
    }
    const commentPath = /^\/issues\/comments\/(\d+)$/u.exec(path);
    if (commentPath && method === "PATCH") {
      const comment = state.comments.find((each) => each.id === Number(commentPath[1]));
      return reply(200, Object.assign(comment, data));
    }
    if (commentPath && method === "GET") {
      const comment = state.comments.find((each) => each.id === Number(commentPath[1]));
      // (like Forgejo, a review's address names an id this route answers with no comment)
      if (
        comment === undefined &&
        state.reviews.some((review) => review.html_url?.endsWith(`#issuecomment-${commentPath[1]}`))
      )
        return reply(204);
      if (comment === undefined) return reply(404, { message: "comment not found" });
      const on = `http://forge.test/owner/repo/pulls/${comment.on}`;
      return reply(200, {
        ...comment,
        pull_request_url: on,
        issue_url: "",
        // (an issue's comment, given with its own address)
        html_url: comment.html_url ?? `${on}#issuecomment-${comment.id}`,
      });
    }
    const statusPath = /^\/commits\/([0-9a-f]{40})\/status$/u.exec(path);
    if (statusPath && method === "GET")
      return reply(200, { statuses: state.statuses[statusPath[1]] ?? [] });
    // Like Forgejo, the runs list takes `head_sha`, `run_number`, `status` and pages, the tasks list's page holds its
    // total
    if (method === "GET" && path === "/actions/runs") {
      const limit = Math.min(Number(searchParams.get("limit") ?? 30), cap);
      const start = (Number(searchParams.get("page") ?? 1) - 1) * limit;
      return reply(200, {
        workflow_runs: state.runs
          .filter(
            (run) =>
              (!searchParams.has("head_sha") || run.commit_sha === searchParams.get("head_sha")) &&
              (!searchParams.has("run_number") ||
                String(run.index_in_repo) === searchParams.get("run_number")) &&
              (!searchParams.has("status") || run.status === searchParams.get("status")),
          )
          .toReversed()
          .slice(start, start + limit)
          .map(({ jobs: _jobs, ...run }) => run),
      });
    }
    if (method === "GET" && path === "/actions/tasks") {
      const limit = Math.min(Number(searchParams.get("limit") ?? 30), cap);
      const start = (Number(searchParams.get("page") ?? 1) - 1) * limit;
      return reply(200, {
        workflow_runs: state.tasks.slice(start, start + limit),
        total_count: state.tasks.length,
      });
    }
    const jobsPath = /^\/actions\/runs\/(\d+)\/jobs$/u.exec(path);
    const run = jobsPath && state.runs.find((each) => each.id === Number(jobsPath[1]));
    if (run && method === "GET")
      return reply(
        200,
        run.jobs.map(({ log: _log, ...job }) => job),
      );
    const jobPath = /^\/actions\/jobs\/(\d+)(\/logs)?$/u.exec(path);
    const job =
      jobPath &&
      state.runs.flatMap((each) => each.jobs).find((each) => each.id === Number(jobPath[1]));
    if (job && method === "GET") {
      if (jobPath[2]) return new Response(job.log, { status: 200 });
      const { log: _log, ...record } = job;
      return reply(200, record);
    }
    return reply(404, { message: `no route ${method} ${path}` });
  }
  return { fetch, state };
}

export const FORGE_ENV = {
  FORGEJO_TOKEN: TOKEN,
  FORGEJO_SERVER_URL: "http://forge.test/",
  FORGEJO_REPOSITORY: "owner/repo",
};

/** A writable stream stand-in that keeps what was written. */
export function output() {
  let text = "";
  return {
    write: (chunk) => {
      text += chunk;
      return true;
    },
    get text() {
      return text;
    },
  };
}

/**
 * A stand-in turn.sh in `folder` that prints TURN_FILE, `hold(holder)`, which writes it, and `fakeCiWait(folder)`.
 * `calls()` gives its calls but readings; `wait NAME` takes the turn, NAME's own only once released, or with
 * TURN_RUNS_OUT exits 3 as at its minutes; `release NAME` frees NAME's, or with TURN_STUCK exits 2 as with main unread.
 * `env` is a command's under `turn.sh take O2 -- …`, by its push option.
 */
export function fakeTurn(folder) {
  const turn = join(folder, "turn.sh");
  const line = join(folder, "TURN");
  writeFileSync(
    turn,
    `#!/bin/sh
[ $# -eq 0 ] || echo "$*" >> "$TURN_FILE.calls"
case "$1" in
  wait) if [ -n "$TURN_RUNS_OUT" ]; then cat "$TURN_FILE"; echo "turn.sh: after $3 min, not free; $2 keeps its place for 15 min (turn.sh wait $2)" >&2; exit 3; fi
        while grep -qs "^holder=$2 " "$TURN_FILE"; do sleep 0.02; done
        echo "holder=$2 main=m written=1 by=$2" > "$TURN_FILE" ;;
  release) [ -z "$TURN_STUCK" ] || { echo "turn.sh: cannot read main's sha; nothing written" >&2; exit 2; }
        grep -q "^holder=$2 " "$TURN_FILE" || exit 3
        echo "holder=none main=m written=2 by=$2" > "$TURN_FILE"; cat "$TURN_FILE" ;;
  join) echo "turn.sh: $2's place is kept until 00:00Z; turn.sh wait $2 takes it" ;;
  leave) ;;
  *) cat "$TURN_FILE" ;;
esac
`,
  );
  chmodSync(turn, 0o755);
  const hold = (holder) => writeFileSync(line, `holder=${holder} main=m written=0 by=${holder}\n`);
  const calls = () =>
    existsSync(`${line}.calls`)
      ? readFileSync(`${line}.calls`, "utf8").split("\n").filter(Boolean)
      : [];
  const env = {
    FORGEJO_TURN: turn,
    TURN_FILE: line,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "push.pushOption",
    GIT_CONFIG_VALUE_0: "turn=O2",
  };
  return { env, hold, waits: fakeCiWait(folder), calls };
}

/**
 * A stand-in ci-wait.py in `folder`, called as `SHA MINUTES`: it prints CI_WAIT_SAYS, with CI_WAIT_HOLD first waits
 * that many seconds, where SIGTERM ends it with exit 143 and a line `stopped`, or with CI_WAIT_UNTIL until that file is
 * there (or `folder` gone, as after a failed test), and exits with CI_WAIT_STATUS (0 unless given; of several, the nth
 * run with the nth, then the last). Returns `waits()`, the arguments of each run and each `stopped`.
 */
export function fakeCiWait(folder) {
  const calls = join(folder, "waits");
  writeFileSync(
    join(folder, "ci-wait.py"),
    `#!/bin/sh\ntrap 'kill $! 2>/dev/null; echo stopped >> '"'${calls}'"'; exit 143' TERM\n` +
      `echo "$*" >> '${calls}'\n[ -z "$CI_WAIT_SAYS" ] || printf '%s\\n' "$CI_WAIT_SAYS"\n` +
      '[ -z "$CI_WAIT_HOLD" ] || { sleep "$CI_WAIT_HOLD" >/dev/null 2>&1 & wait $!; }\n' +
      `n=$(grep -c . '${calls}')\n` +
      `while [ -n "$CI_WAIT_UNTIL" ] && [ ! -e "$CI_WAIT_UNTIL" ] && [ -e '${calls}' ]; do sleep 0.02; done\n` +
      'echo "ci-wait.py: $1 ended"\n' +
      `exit "$(echo "\${CI_WAIT_STATUS:-0}" | awk -v n="$n" '{ print $(n < NF ? n : NF) }')"\n`,
  );
  chmodSync(join(folder, "ci-wait.py"), 0o755);
  writeFileSync(calls, "");
  return () => readFileSync(calls, "utf8").split("\n").filter(Boolean);
}

/** That the last line of `text` is a command Bash can run, and that it runs `pull-request.mjs` with `then` again. */
export function assertQueueLine(text, number, then = `ready '#${number}' --by O2`) {
  const line = text.trimEnd().split("\n").at(-1);
  assert.equal(spawnSync("bash", ["-n", "-c", line]).status, 0, line);
  assert.ok(line.endsWith(` node tools/issues/pull-request.mjs ${then}`), line);
}
