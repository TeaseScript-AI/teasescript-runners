import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { fakeForge, FORGE_ENV, output } from "./fake-forge.mjs";
import { run } from "./read-issue.mjs";

const AT = "2026-11-27T10:00:00Z";
const ISSUES = [
  {
    number: 7,
    title: "An open issue",
    state: "open",
    body: "### Goal\n\nOne ruling.",
    user: { login: "owner" },
    labels: [{ name: "area:tooling" }, { name: "friction" }],
    milestone: { title: "After the switch" },
    created_at: AT,
    updated_at: "2026-11-28T09:00:00Z",
  },
  { number: 8, title: "A closed ruling", state: "closed", body: "", created_at: AT },
];
const PULLS = [{ number: 9, title: "A pull request", body: "", created_at: AT }];
const comment = (id, login, minute, extra = {}) => ({
  on: 7,
  id,
  user: { login },
  body: `Comment ${id}.\n`,
  created_at: `2026-11-27T10:${minute}:00Z`,
  updated_at: `2026-11-27T10:${minute}:00Z`,
  ...extra,
});
const COMMENTS = [
  comment(101, "O2", "01"),
  comment(102, "owner", "02", { body: "Ruled: keep it.", updated_at: "2026-11-27T11:00:00Z" }),
  comment(103, "O4", "03"),
  comment(201, "O2", "01", { on: 9 }),
  comment(202, "O2", "03", { on: 9 }),
];
const REPOSITORY = "http://forge.test/owner/repo";
// (#9's review, between its comments in time: Forgejo's list of comments holds no review)
const REVIEWS = [
  {
    on: 9,
    id: 5,
    user: { login: "Sol" },
    state: "APPROVED",
    body: "Review round 1: approve",
    comments_count: 2,
    submitted_at: "2026-11-27T10:02:00Z",
    html_url: `${REPOSITORY}/pulls/9#issuecomment-205`,
  },
];
const { FORGEJO_TOKEN: _token, ...WITHOUT_TOKEN } = FORGE_ENV;

/** The tool's run on a fake forge, with every URL it fetched; `answer` may replace a reply. */
async function read(
  argv,
  { answer = (reply) => reply, env = FORGE_ENV, cap, milestones = [] } = {},
) {
  const forge = fakeForge({
    issues: ISSUES,
    pulls: PULLS,
    comments: COMMENTS,
    reviews: REVIEWS,
    milestones,
    cap,
  });
  const fetched = [];
  const fetch = async (url, options) => {
    const { pathname, search } = new URL(url);
    fetched.push(`${options?.method ?? "GET"} ${pathname}${search}`);
    return answer(await forge.fetch(url, options), url);
  };
  const stdout = output();
  const stderr = output();
  const status = await run({ argv, env, fetch, stdout, stderr });
  return { status, stdout: stdout.text, stderr: stderr.text, fetched };
}

/** A home folder whose token file holds `text`, removed after the test. */
function homeWithToken(t, text) {
  const home = mkdtempSync(join(tmpdir(), "read-issue-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  if (text !== undefined) {
    mkdirSync(join(home, ".config/forgejo"), { recursive: true });
    writeFileSync(join(home, ".config/forgejo/wqaed401.token"), text);
  }
  return home;
}

test("prints the body and each comment, and a pull request's reviews, whole, in time order, with id, author and time", async () => {
  for (const item of ["#7", `${REPOSITORY}/issues/7`]) {
    const { status, stdout, stderr, fetched } = await read([item]);
    assert.equal(stderr, "", item);
    assert.equal(status, 0, item);
    assert.equal(
      stdout,
      "#7 issue, open: An open issue\n" +
        "labels: area:tooling, friction; milestone: After the switch\n" +
        `--- body, owner, ${AT}\n### Goal\n\nOne ruling.\n` +
        "--- comment 101, O2, 2026-11-27T10:01:00Z\nComment 101.\n" +
        "--- comment 102, owner, 2026-11-27T10:02:00Z, edited 2026-11-27T11:00:00Z\nRuled: keep it.\n" +
        "--- comment 103, O4, 2026-11-27T10:03:00Z\nComment 103.\n",
      item,
    );
    assert.deepEqual(fetched, [
      "GET /api/v1/repos/owner/repo/issues/7",
      "GET /api/v1/repos/owner/repo/issues/7/comments",
    ]);
  }
  const pull = await read(["9"]);
  assert.equal(
    pull.stdout,
    `#9 pull request, open: A pull request\nlabels: none; milestone: none\n--- body, ?, ${AT}\n(empty)\n` +
      "--- comment 201, O2, 2026-11-27T10:01:00Z\nComment 201.\n" +
      "--- review 5 APPROVED (2 inline) at #issuecomment-205, Sol, 2026-11-27T10:02:00Z\nReview round 1: approve\n" +
      "--- comment 202, O2, 2026-11-27T10:03:00Z\nComment 202.\n",
  );
});

test("--id, a comment's or review's address and --last print the chosen ones alone, in time order", async () => {
  const cases = [
    [
      ["#7", "--id", "103", "--id", "101"],
      [101, 103],
    ],
    [[`${REPOSITORY}/pulls/7#issuecomment-102`], [102]],
    [["--id", `${REPOSITORY}/issues/7#issuecomment-102`], [102]],
    [
      ["7", "--id", `${REPOSITORY}/pulls/7#issuecomment-102`, "--id", "101"],
      [101, 102],
    ],
    [
      ["#7", "--last", "2"],
      [102, 103],
    ],
    [
      ["#7", "--last", "5"],
      [101, 102, 103],
    ],
    [[`${REPOSITORY}/pulls/9#issuecomment-205`], [5]],
    [
      ["9", "--last", "2"],
      [5, 202],
    ],
  ];
  for (const [argv, ids] of cases) {
    const { status, stdout } = await read(argv);
    assert.equal(status, 0, argv.join(" "));
    const heads = stdout.split("\n").filter((line) => line.startsWith("--- "));
    assert.deepEqual(
      heads.map((line) => Number(/^--- (?:comment|review) (\d+)\b/u.exec(line)?.[1])),
      ids,
      argv.join(" "),
    );
    assert.ok(/^#[79] (?:issue|pull request), open: /u.test(stdout), argv.join(" "));
  }
});

test("--search prints a line per issue or pull request the forge finds, in the state asked, from bounded pages", async () => {
  const search = (words, state = "open", limit = 50, page = 1) =>
    `GET /api/v1/repos/owner/repo/issues?state=${state}&q=${encodeURIComponent(words)}&limit=${limit}&page=${page}`;
  const cases = [
    [["--search", "ruling"], "#7 issue, open: An open issue\n", [search("ruling")]],
    [
      ["--search", " pull REQUEST ", "--state", "open"],
      "#9 pull request, open: A pull request\n",
      [search("pull REQUEST")],
    ],
    [["--search", "absent", "--state", "closed"], "nothing found\n", [search("absent", "closed")]],
  ];
  for (const [argv, stdout, fetched] of cases)
    assert.deepEqual(await read(argv), { status: 0, stdout, stderr: "", fetched }, argv.join(" "));
  // (a forge that cuts pages to one item: two pages read, and the rest counted)
  const bounded = await read(["--search", "a", "--state", "all"], { cap: 1 });
  assert.deepEqual(
    [bounded.status, bounded.stdout, bounded.fetched],
    [
      0,
      "#9 pull request, open: A pull request\n#8 issue, closed: A closed ruling\n… 1 more; narrow the words\n",
      [search("a", "all"), search("a", "all", 50, 2)],
    ],
  );
  // (a forge that says the page is its last, without a count: no further request, and no line about more)
  const last = await read(["--search", "ruling"], {
    answer: (reply) => new Response(reply.body, { headers: { "X-HasMore": "false" } }),
  });
  assert.deepEqual(
    [last.stdout, last.fetched],
    ["#7 issue, open: An open issue\n", [search("ruling")]],
  );
});

test("without FORGEJO_TOKEN the token file under HOME is the token, redacted as FORGEJO_TOKEN is", async (t) => {
  const expected = await read(["#7"]);
  const fromFile = await read(["#7"], {
    env: { ...WITHOUT_TOKEN, HOME: homeWithToken(t, "test-token\n") },
  });
  assert.deepEqual(fromFile, expected);
  const overridden = { ...FORGE_ENV, HOME: homeWithToken(t, "other-token\n") };
  assert.deepEqual(await read(["#7"], { env: overridden }), expected);
  const echo = await read(["#7"], {
    env: { ...WITHOUT_TOKEN, HOME: homeWithToken(t, "test-token") },
    answer: () => Response.json({ message: "bad test-token" }, { status: 500 }),
  });
  assert.deepEqual([echo.status, echo.stderr], [2, "GET /issues/7: 500 bad <token>\n"]);
  // (one environment's run reads the file once: a token written after it is not the one its requests and output use)
  const env = { ...WITHOUT_TOKEN, HOME: homeWithToken(t, "test-token") };
  const rewriting = await read(["#7"], {
    env,
    answer: (reply) => (
      writeFileSync(join(env.HOME, ".config/forgejo/wqaed401.token"), "other"),
      reply
    ),
  });
  assert.deepEqual([rewriting, await read(["#7"], { env })], [expected, expected]);
  // (the token is replaced before a malformed reply is cut, so that no part of it is printed)
  const cut = await read(["--search", "x"], {
    env,
    answer: () => Response.json([{ number: 1, title: `${"x".repeat(76)}test-token` }]),
  });
  assert.deepEqual(
    [cut.status, cut.stderr],
    [
      2,
      `GET /issues?state=open&q=x&limit=50&page=1: item 1 is malformed: ${`{"number":1,"title":"${"x".repeat(76)}<token>"}`.slice(0, 100)}\n`,
    ],
  );
});

test("refuses an argument, an absent comment, a missing token and a short or malformed reply, with status 2", async (t) => {
  const absent = homeWithToken(t);
  const empty = homeWithToken(t, "\n");
  const file = (home) => join(home, ".config/forgejo/wqaed401.token");
  const cases = [
    [["7", "8"], {}, 'give one item as "#N", "N" or its address; got "7", "8"\n'],
    [
      ["7", "--id", "x", "--last", "0", "--last", "2"],
      {},
      '--id takes a comment\'s id or its address; got "x"\ngive --last once\n' +
        '--last takes a number of 1 or more; got "0"\n--id and --last exclude each other\n',
    ],
    [
      ["#9", "--id", `${REPOSITORY}/issues/7#issuecomment-101`, "--id", `${REPOSITORY}/issues/7`],
      {},
      `--id takes a comment's id or its address; got "${REPOSITORY}/issues/7"\n` +
        `--id ${REPOSITORY}/issues/7#issuecomment-101 is on #7, not on #9\n`,
    ],
    [["#7", "--state", "all"], {}, "--state goes with --search\n"],
    [
      ["--search", "x", "#7", "--state", "none"],
      {},
      '--search takes no item, --id or --last\n--state takes open, closed, all; got "none"\n',
    ],
    [["--search", " "], {}, "--search takes words; got none\n"],
    [
      ["http://forge.test/other/repo/issues/7#issuecomment-101"],
      {},
      `http://forge.test/other/repo/issues/7#issuecomment-101 is not in ${REPOSITORY}\n`,
    ],
    [["7", "--id", "104"], {}, "#7 has no comment or review 104; its ids: 101, 102, 103\n"],
    [
      ["#7"],
      { env: { ...FORGE_ENV, FORGEJO_TOKEN: "", HOME: absent } },
      `FORGEJO_TOKEN is not set, and the token file ${file(absent)} does not exist\n`,
    ],
    [
      ["#7"],
      { env: { ...WITHOUT_TOKEN, HOME: empty } },
      `FORGEJO_TOKEN is not set, and the token file ${file(empty)} is empty\n`,
    ],
    [
      ["#7"],
      {
        answer: (reply, url) =>
          url.endsWith("/comments")
            ? new Response(reply.body, { status: 200, headers: { "X-Total-Count": "4" } })
            : reply,
      },
      "GET /issues/7/comments: the reply holds 3 of 4 comments\n",
    ],
    [
      ["#7"],
      {
        answer: (reply, url) =>
          url.endsWith("/comments") ? Response.json([{ id: 101, body: null }]) : reply,
      },
      'GET /issues/7/comments: comment 1 is malformed: {"id":101,"body":null}\n',
    ],
    [
      ["#9"],
      {
        answer: (reply, url) =>
          url.includes("/reviews?") ? Response.json([{ id: 5, body: null }]) : reply,
      },
      'GET /pulls/9/reviews?limit=50&page=1: item 1 is malformed: {"id":5,"body":null}\n',
    ],
  ];
  for (const [argv, options, message] of cases) {
    const { status, stdout, stderr } = await read(argv, options);
    assert.deepEqual({ status, stdout, stderr }, { status: 2, stdout: "", stderr: message });
  }
});

test("--milestones lists the open milestones with their issue counts, and takes nothing else (#5384)", async () => {
  const milestones = [
    { id: 1, title: "Switch: runtime V2", state: "open", open_issues: 4, closed_issues: 9 },
    { id: 2, title: "After the switch", state: "open", open_issues: 12, closed_issues: 0 },
  ];
  const listed = await read(["--milestones"], { milestones });
  assert.deepEqual(
    [listed.status, listed.stderr, listed.stdout],
    [0, "", "Switch: runtime V2: 4 open, 9 closed\nAfter the switch: 12 open, 0 closed\n"],
  );
  assert.equal(
    listed.fetched[0],
    "GET /api/v1/repos/owner/repo/milestones?state=open&limit=50&page=1",
  );
  const none = await read(["--milestones"]);
  assert.equal(none.stdout, "no open milestone\n");
  for (const argv of [
    ["--milestones", "#7"],
    ["--milestones", "--search", "x"],
  ]) {
    const refused = await read(argv);
    assert.deepEqual(
      [refused.status, refused.stderr, refused.fetched],
      [2, "--milestones takes nothing else\n", []],
      argv.join(" "),
    );
  }
});
