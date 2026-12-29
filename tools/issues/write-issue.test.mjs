import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";

import { fakeForge, FORGE_ENV, output } from "./fake-forge.mjs";
import { run } from "./write-issue.mjs";

const ISSUES = [
  { number: 7, title: "An open issue", state: "open" },
  { number: 8, title: "A closed issue", state: "closed" },
];
const PULLS = [
  { number: 9, title: "An open pull request" },
  { number: 10, title: "A merged pull request", state: "closed", merged: true },
];
const newForge = () => fakeForge({ issues: ISSUES, pulls: PULLS });

// What a shell would have mangled: backticks, both quotes, `$` before a name and a parenthesis, a backslash.
const TRICKY = 'Merged as `abc1234`; it\'s "done", $HOME stays $(not run) \\n.\n';

// Files to attach, by path: a picture's bytes, and an empty file.
const FILES = {
  "shots/clear.png": [137, 80, 78, 71],
  "c/clear.png": [9],
  "b/transfer.png": [1, 2, 3],
  "empty.png": [],
};

async function write(argv, { texts = {}, forge = newForge(), env = FORGE_ENV } = {}) {
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv,
    env,
    fetch: forge.fetch,
    stdout,
    stderr,
    readText: (path) => {
      if (!(path in texts)) throw new Error(`ENOENT: no such file, open '${path}'`);
      return texts[path];
    },
    readBytes: (path) => {
      if (!(path in FILES)) throw new Error(`ENOENT: no such file, open '${path}'`);
      return Uint8Array.from(FILES[path]);
    },
  });
  return { status, stdout: stdout.text, stderr: stderr.text, forge };
}

test("each action sends its request, a text byte for byte, and prints one line per write", async () => {
  const cases = [
    [
      ["#7", "--comment-file", "-"],
      [["POST", "/issues/7/comments", { body: TRICKY }]],
      "#7 comment http://forge.test/owner/repo/issues/7#issuecomment-20000\n",
    ],
    [
      ["7", "--body-file", "b.md"],
      [["PATCH", "/issues/7", { body: TRICKY }]],
      "#7 body replaced\n",
    ],
    [["#7", "--close"], [["PATCH", "/issues/7", { state: "closed" }]], "#7 closed\n"],
    [
      ["#7", "--title", " A narrower claim ", "--comment-file", "-"],
      [
        ["PATCH", "/issues/7", { title: "A narrower claim" }],
        ["POST", "/issues/7/comments", { body: TRICKY }],
      ],
      '#7 title: "An open issue" -> "A narrower claim"\n' +
        "#7 comment http://forge.test/owner/repo/issues/7#issuecomment-20000\n",
    ],
    [["#8", "--reopen"], [["PATCH", "/issues/8", { state: "open" }]], "#8 reopened\n"],
    [["#9", "--close"], [["PATCH", "/pulls/9", { state: "closed" }]], "#9 closed\n"],
    [
      ["#9", "--close", "--reason", "Superseded by #12"],
      [
        ["POST", "/issues/9/comments", { body: "Superseded by #12" }],
        ["PATCH", "/pulls/9", { state: "closed" }],
      ],
      "#9 comment http://forge.test/owner/repo/issues/9#issuecomment-20000\n#9 closed\n",
    ],
    [
      ["#9", "--close", "--comment-file", "-", "--body-file", "b.md"],
      [
        ["PATCH", "/pulls/9", { body: TRICKY }],
        ["POST", "/issues/9/comments", { body: TRICKY }],
        ["PATCH", "/pulls/9", { state: "closed" }],
      ],
      "#9 body replaced\n#9 comment http://forge.test/owner/repo/issues/9#issuecomment-20000\n#9 closed\n",
    ],
  ];
  for (const [argv, writes, stdout] of cases) {
    const result = await write(argv, { texts: { "-": TRICKY, "b.md": TRICKY } });
    assert.deepEqual(
      [result.status, result.stderr, result.stdout],
      [0, "", stdout],
      argv.join(" "),
    );
    assert.deepEqual(
      result.forge.state.writes,
      writes.map(([method, path, body]) => ({ method, path, body })),
      argv.join(" "),
    );
  }
});

test("the usage shows a body through a quoted heredoc", async () => {
  const result = await write(["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--body-file - <<'EOF'\n/u);
});

test("a dry run reads the item, prints what it would send and writes nothing", async () => {
  const result = await write(["#9", "--comment-file", "c.md", "--close", "--dry-run"], {
    texts: { "c.md": TRICKY },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `#9 pull request (open): An open pull request\n\nPOST /issues/9/comments:\n${TRICKY}` +
      "\nPATCH /pulls/9: state closed\n",
  );
  assert.deepEqual(result.forge.state.writes, []);
});

test("labels come off and go on an issue or a pull request by name, after the body and before the comment", async () => {
  const labels = ["needs triage", "area:tooling", "area:runtime", "task"].map((name) => ({
    name,
    color: "ededed",
  }));
  const carrying = (more = []) =>
    fakeForge({
      labels,
      issues: [
        {
          number: 7,
          title: "An open issue",
          labels: [{ id: 1, name: "needs triage" }, { id: 2, name: "area:tooling" }, ...more],
        },
      ],
      pulls: [{ number: 9, title: "An open pull request" }],
    });
  const forge = carrying();
  const result = await write(
    [
      "#7",
      "--remove-label",
      "needs triage",
      "--remove-label",
      "area:tooling",
      "--add-label",
      "area:runtime",
      "--add-label",
      "task",
      "--comment-file",
      "-",
      "--body-file",
      "b.md",
    ],
    { forge, texts: { "-": "Triaged.", "b.md": "Body" } },
  );
  assert.deepEqual([result.status, result.stderr], [0, ""]);
  assert.equal(
    result.stdout,
    "#7 body replaced\n#7 label removed: needs triage\n#7 label removed: area:tooling\n" +
      "#7 labels added: area:runtime, task\n#7 comment http://forge.test/owner/repo/issues/7#issuecomment-20000\n",
  );
  assert.deepEqual(
    forge.state.writes.map(({ method, path, body }) => [method, path, body]),
    [
      ["PATCH", "/issues/7", { body: "Body" }],
      ["DELETE", "/issues/7/labels/1", undefined],
      ["DELETE", "/issues/7/labels/2", undefined],
      ["POST", "/issues/7/labels", { labels: [3, 4] }],
      ["POST", "/issues/7/comments", { body: "Triaged." }],
    ],
  );
  assert.deepEqual(
    forge.state.issues[0].labels.map((label) => label.name),
    ["area:runtime", "task"],
  );

  // An area swap whose removal fails leaves no second area.
  const failing = carrying();
  const swap = await write(
    ["#7", "--remove-label", "area:tooling", "--add-label", "area:runtime"],
    {
      forge: {
        fetch: async (url, options) =>
          options.method === "DELETE"
            ? new Response(JSON.stringify({ message: "unavailable" }), { status: 503 })
            : failing.fetch(url, options),
      },
    },
  );
  assert.deepEqual([swap.status, swap.stderr], [1, "DELETE /issues/7/labels/2: 503 unavailable\n"]);
  assert.deepEqual(failing.state.writes, []);

  const pull = carrying();
  const added = await write(["#9", "--add-label", "task"], { forge: pull });
  assert.deepEqual([added.status, added.stdout], [0, "#9 labels added: task\n"]);
  const removed = await write(["#9", "--remove-label", "task"], { forge: pull });
  assert.deepEqual([removed.status, removed.stdout], [0, "#9 label removed: task\n"]);
  assert.deepEqual(pull.state.pulls[0].labels, []);

  const dry = await write(
    ["#7", "--add-label", "task", "--remove-label", "needs triage", "--dry-run"],
    { forge: carrying() },
  );
  assert.equal(
    dry.stdout,
    "#7 issue (open): An open issue\n\nDELETE /issues/7/labels/1: remove needs triage\n\n" +
      "POST /issues/7/labels: add task\n",
  );
  assert.deepEqual(dry.forge.state.writes, []);

  // (each with a valid title, so that a check moved after the first write would show)
  const refused = [
    [["#7", "--add-label", "task", "--remove-label", "task"], /"task" is both added and removed/u],
    [["#7", "--add-label", "needs triage"], /#7 carries "needs triage" already/u],
    [["#7", "--remove-label", "task"], /#7 does not carry "task"/u],
    [["#7", "--add-label", "platform"], /"platform" is no label on the forge/u],
    [
      ["#7", "--add-label", "area:runtime"],
      /#7 would carry two area labels: area:tooling, area:runtime/u,
    ],
    [
      ["#7", "--add-label", "task"],
      /#7 would carry two area labels: area:tooling, area:runtime/u,
      [{ id: 3, name: "area:runtime" }],
    ],
  ];
  for (const [argv, message, more] of refused) {
    const each = await write([...argv, "--title", "A claim"], { forge: carrying(more) });
    assert.equal(each.status, 2, argv.join(" "));
    assert.match(each.stderr, message, argv.join(" "));
    assert.deepEqual(each.forge.state.writes, [], argv.join(" "));
  }
});

test("--milestone puts an issue or a pull request on an open milestone by its title, after the labels", async () => {
  const milestones = [
    { id: 21, title: "Switch: V2 type checker" },
    { id: 22, title: "After the switch" },
  ];
  const forge = () =>
    fakeForge({
      labels: [{ name: "task", color: "ededed" }],
      milestones,
      issues: [
        { number: 7, title: "An open issue", milestone: milestones[0] },
        { number: 8, title: "Another issue", milestone: null },
      ],
      pulls: [{ number: 9, title: "An open pull request" }],
    });
  const to = (number, title, ...more) =>
    write([number, "--milestone", title, ...more], { forge: forge(), texts: { "-": "Moved." } });
  const moved = await to("#7", "After the switch", "--add-label", "task", "--comment-file", "-");
  assert.deepEqual(
    [moved.status, moved.stderr, moved.stdout],
    [
      0,
      "",
      '#7 labels added: task\n#7 milestone: "Switch: V2 type checker" -> "After the switch"\n' +
        "#7 comment http://forge.test/owner/repo/issues/7#issuecomment-20000\n",
    ],
  );
  assert.deepEqual(
    moved.forge.state.writes.map(({ method, path, body }) => [method, path, body]),
    [
      ["POST", "/issues/7/labels", { labels: [1] }],
      ["PATCH", "/issues/7", { milestone: 22 }],
      ["POST", "/issues/7/comments", { body: "Moved." }],
    ],
  );
  for (const [number, path] of [
    ["#8", "/issues/8"],
    ["#9", "/pulls/9"],
  ]) {
    const first = await to(number, "After the switch");
    assert.deepEqual(
      [first.status, first.stderr, first.stdout],
      [0, "", `${number} milestone: none -> "After the switch"\n`],
    );
    assert.deepEqual(first.forge.state.writes, [
      { method: "PATCH", path, body: { milestone: 22 } },
    ]);
  }
  const dry = await to("#7", "After the switch", "--dry-run");
  assert.equal(
    dry.stdout,
    "#7 issue (open): An open issue\n\nPATCH /issues/7: milestone After the switch\n",
  );
  assert.deepEqual(dry.forge.state.writes, []);
  // (with a label that would be added, so that a check moved after the first write would show)
  for (const [title, message] of [
    ["Switch: V2 type checker", '#7 is on the milestone "Switch: V2 type checker" already\n'],
    [
      "after the switch",
      'no open milestone "after the switch"; the open ones: "Switch: V2 type checker", "After the switch"\n',
    ],
  ]) {
    const refused = await to("#7", title, "--add-label", "task");
    assert.deepEqual([refused.status, refused.stderr], [2, message]);
    assert.deepEqual(refused.forge.state.writes, []);
  }
});

test("a refused number or combination writes nothing and gives every reason", async () => {
  const refused = [
    [["#0", "--close"], /give one number as "#N" or "N"; got "#0"/u],
    [["12a", "--close"], /got "12a"/u],
    [["--close"], /got none/u],
    [["#7", "#8", "--close"], /got "#7", "#8"/u],
    [["#7"], /^no action/u],
    [["#7", "--close", "--reopen"], /--close and --reopen exclude each other/u],
    [["#7", "--reopen", "--reason", "x"], /--reason goes with --close/u],
    [["#7", "--close", "--reason", "a\nb"], /--reason is one non-empty line/u],
    [["#7", "--close", "--reason", "x", "--comment-file", "-"], /both a comment/u],
    [["#7", "--comment-file", "-", "--body-file", "-"], /standard input holds one text/u],
    [["#7", "--comment-file", "missing.md"], /--comment-file: ENOENT/u],
    [["#7", "--body-file", "empty.md"], /--body-file: the text is empty/u],
    [["#7", "--body-file", "null.md"], /--body-file: the text is only "null"/u],
    [["#7", "--comment-file", "undefined.md"], /--comment-file: the text is only "undefined"/u],
    [["#7", "--reopen"], /#7 is already open: An open issue/u],
    [["#10", "--reopen", "--dry-run"], /#10 is merged and cannot be reopened/u],
    [["#7", "--close", "--token", "x"], /Unknown option '--token'/u],
    [["#7", "--title", "[Docs] A claim"], /--title: the title starts with the tag "\[Docs\]"/u],
    [["#7", "--title", " "], /--title: the title is empty/u],
    [["#7", "--attach", "missing.png"], /--attach: ENOENT/u],
    [["#7", "--attach", "empty.png"], /--attach: empty\.png is empty/u],
    [
      ["#7", "--attach", "shots/clear.png", "--attach", "c/clear.png"],
      /two files are named "clear\.png"/u,
    ],
    [
      ["#7", ...Array(11).fill(["--attach", "b/transfer.png"]).flat()],
      /--attach: 11 files, at most 10/u,
    ],
    [
      ["#7", "--comment-file", "places.md", "--attach", "b/transfer.png"],
      /targets "attach:clear\.png", but no --attach file is named "clear\.png"/u,
    ],
    [
      ["#7", "--close", "--reason", "See ![it](attach:clear.png)", "--attach", "b/transfer.png"],
      /targets "attach:clear\.png", but no --attach file is named "clear\.png"/u,
    ],
    [
      ["#9", "--title", "A claim"],
      /#9 is a pull request: set its title with .*pull-request\.mjs edit/u,
    ],
  ];
  for (const [argv, message] of refused) {
    const result = await write(argv, {
      texts: {
        "-": "text",
        "empty.md": " \n",
        "null.md": "null\n",
        "undefined.md": "undefined\n",
        "places.md": "See ![it](attach:clear.png).\n",
      },
    });
    assert.equal(result.status, 2, argv.join(" "));
    assert.match(result.stderr, message, argv.join(" "));
    assert.deepEqual(result.forge.state.writes, [], argv.join(" "));
  }
});

test("a pull request reopens only as a draft, read again before the reopen: one that is no draft, which would start its check, is sent to rerun", async () => {
  const forge = fakeForge({
    pulls: [
      { number: 11, title: "Say a", state: "closed" },
      { number: 12, title: "WIP: Say b", state: "closed" },
      { number: 13, title: "WIP: Say c", state: "closed" },
    ],
  });
  const ready = await write(["#11", "--reopen", "--comment-file", "-"], {
    forge,
    texts: { "-": "text" },
  });
  assert.equal(ready.status, 2);
  assert.match(
    ready.stderr,
    /^#11's title is no draft, .* run node tools\/issues\/pull-request\.mjs rerun '#11' --by NAME/u,
  );
  const draft = await write(["#12", "--reopen"], { forge });
  assert.equal(draft.status, 0, draft.stderr);
  // (ready makes #13 no draft while its comment is written)
  const readied = {
    state: forge.state,
    fetch: async (url, options) => {
      if (options?.method === "POST") forge.state.pulls[2].title = "Say c";
      return forge.fetch(url, options);
    },
  };
  const raced = await write(["#13", "--reopen", "--comment-file", "-"], {
    forge: readied,
    texts: { "-": "text" },
  });
  assert.equal(raced.status, 2);
  assert.match(raced.stderr, /^#13 stays closed: #13's title is no draft/u);
  assert.deepEqual(forge.state.writes, [
    { method: "PATCH", path: "/pulls/12", body: { state: "open" } },
    { method: "POST", path: "/issues/13/comments", body: { body: "text" } },
  ]);
});

test("a forge error exits 1 with its status, after the writes that succeeded", async () => {
  const unknown = await write(["#404", "--close"]);
  assert.deepEqual([unknown.status, unknown.stderr], [1, "GET /issues/404: 404 issue not found\n"]);

  const forge = newForge();
  const merged = {
    fetch: async (url, options) =>
      options.method === "PATCH"
        ? new Response(JSON.stringify({ message: "cannot change state" }), { status: 412 })
        : forge.fetch(url, options),
  };
  const result = await write(["#9", "--close", "--reason", "Done"], { forge: merged });
  assert.equal(result.status, 1);
  assert.equal(
    result.stdout,
    "#9 comment http://forge.test/owner/repo/issues/9#issuecomment-20000\n",
  );
  assert.equal(result.stderr, "PATCH /pulls/9: 412 cannot change state\n");

  const noToken = await write(["#7", "--close"], { env: {} });
  assert.equal(noToken.status, 2);
  assert.match(noToken.stderr, /FORGEJO_TOKEN is not set/u);
  const echo = {
    fetch: async (_url, options) =>
      new Response(JSON.stringify({ message: `bad ${options.headers.Authorization}` }), {
        status: 500,
      }),
  };
  const echoed = await write(["#7", "--close"], { forge: echo });
  assert.equal(echoed.stderr, "GET /issues/7: 500 bad token <token>\n");

  // An upload that fails, or that the forge answers without an address, stops the run before its comment.
  for (const [answer, stderr] of [
    [
      { status: 500, data: { message: "disk full" } },
      "POST /issues/7/assets?name=transfer.png: 500 disk full\n",
    ],
    [{ status: 201, data: {} }, "POST /issues/7/assets: the forge gave transfer.png no address\n"],
  ]) {
    const uploads = newForge();
    const failing = {
      fetch: async (url, options) =>
        url.includes("/assets")
          ? new Response(JSON.stringify(answer.data), { status: answer.status })
          : uploads.fetch(url, options),
    };
    const failed = await write(["#7", "--attach", "b/transfer.png", "--comment-file", "c.md"], {
      forge: failing,
      texts: { "c.md": "Shown.\n" },
    });
    assert.deepEqual([failed.status, failed.stdout, failed.stderr], [1, "", stderr]);
    assert.deepEqual(uploads.state.writes, []);
  }
});

test("attachments are uploaded before the comment, which shows each in its place or appended", async () => {
  const comment = "The dialog: ![Clear](attach:clear.png).\n";
  const argv = [
    "#7",
    "--attach",
    "shots/clear.png",
    "--attach",
    "b/transfer.png",
    "--comment-file",
    "c.md",
  ];
  const dry = await write([...argv, "--dry-run"], { texts: { "c.md": comment } });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(
    dry.stdout,
    "#7 issue (open): An open issue\n\nPOST /issues/7/assets?name=clear.png: clear.png (4 bytes)\n" +
      "\nPOST /issues/7/assets?name=transfer.png: transfer.png (3 bytes)\n" +
      "\nPOST /issues/7/comments:\nThe dialog: ![Clear](<the address of clear.png>).\n\n" +
      "![transfer.png](<the address of transfer.png>)\n",
  );
  assert.deepEqual(dry.forge.state.writes, []);

  const result = await write(argv, { texts: { "c.md": comment } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "#7 attached clear.png: http://forge.test/attachments/uuid-1\n" +
      "#7 attached transfer.png: http://forge.test/attachments/uuid-2\n" +
      "#7 comment http://forge.test/owner/repo/issues/7#issuecomment-20000\n",
  );
  // (the fake forge records a path without its query: the `name` asked for is the body's)
  assert.deepEqual(result.forge.state.writes, [
    {
      method: "POST",
      path: "/issues/7/assets",
      body: { file: "clear.png", name: "clear.png", bytes: FILES["shots/clear.png"] },
    },
    {
      method: "POST",
      path: "/issues/7/assets",
      body: { file: "transfer.png", name: "transfer.png", bytes: FILES["b/transfer.png"] },
    },
    {
      method: "POST",
      path: "/issues/7/comments",
      body: {
        body:
          "The dialog: ![Clear](http://forge.test/attachments/uuid-1).\n\n" +
          "![transfer.png](http://forge.test/attachments/uuid-2)\n",
      },
    },
  ]);

  const alone = await write(["#7", "--attach", "b/transfer.png"]);
  assert.equal(alone.status, 0, alone.stderr);
  assert.equal(alone.stdout, "#7 attached transfer.png: http://forge.test/attachments/uuid-1\n");

  // (without --attach, a comment that shows the form goes unchanged)
  const quoting = "Write `![caption](attach:NAME)`; `(attach:NAME)` alone is no place.\n";
  const quoted = await write(["#7", "--comment-file", "q.md"], { texts: { "q.md": quoting } });
  assert.equal(quoted.status, 0, quoted.stderr);
  assert.deepEqual(quoted.forge.state.writes, [
    { method: "POST", path: "/issues/7/comments", body: { body: quoting } },
  ]);
});

test("the command reads a comment from standard input and sends it unchanged", async () => {
  const forge = newForge();
  async function answer(request, response) {
    let body = "";
    for await (const chunk of request) body += chunk;
    const reply = await forge.fetch(`http://forge.test${request.url}`, {
      method: request.method,
      headers: { Authorization: request.headers.authorization },
      body: body === "" ? undefined : body,
    });
    response.writeHead(reply.status, { "Content-Type": "application/json" });
    response.end(await reply.text());
  }
  const server = createServer((request, response) => {
    answer(request, response).catch((error) => response.destroy(error));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const child = spawn(
      process.execPath,
      [new URL("write-issue.mjs", import.meta.url).pathname, "#7", "--comment-file", "-"],
      {
        env: {
          ...FORGE_ENV,
          FORGEJO_SERVER_URL: `http://127.0.0.1:${server.address().port}`,
          PATH: process.env.PATH,
        },
      },
    );
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stdin.end(TRICKY);
    const [status] = await once(child, "close");
    assert.equal(status, 0);
    assert.equal(stdout, "#7 comment http://forge.test/owner/repo/issues/7#issuecomment-20000\n");
    assert.deepEqual(forge.state.writes, [
      { method: "POST", path: "/issues/7/comments", body: { body: TRICKY } },
    ]);
  } finally {
    server.close();
  }
});
test("a box of the body's checklist is ticked or unticked by its text, the rest of the body untouched; a text of no box, several, or one that stands so is refused with the boxes it could be", async () => {
  const fence = "```";
  const body =
    `Intro [ ] no box.\r\n\n- [ ] Read the page\n  * [X] Read the page twice\n1. [ ] Ship $it \`now\`\r\n${fence}\n` +
    `- [ ] Ship an example\n${fence}\n- [ ] Say so\n- [ ] Say so again\n`;
  const forge = () =>
    fakeForge({
      issues: [{ ...ISSUES[0], body }, ISSUES[1]],
      pulls: [{ ...PULLS[0], body: "* [x] Done\n" }],
    });
  const done = await write(
    ["#7", "--tick", "Read the page", "--tick", "Ship", "--untick", "page twice"],
    { forge: forge() },
  );
  assert.deepEqual(
    [done.status, done.stderr, done.stdout],
    [0, "", '#7 ticked "Read the page", ticked "Ship", unticked "page twice"\n'],
  );
  const sent = ({ forge: { state } }) =>
    state.writes.map(({ method, path, body }) => [method, path, body]);
  assert.deepEqual(sent(done), [
    [
      "PATCH",
      "/issues/7",
      {
        body: body
          .replace("- [ ] Read", "- [x] Read")
          .replace("[X] Read", "[ ] Read")
          .replace("1. [ ]", "1. [x]"),
      },
    ],
  ]);
  const pull = await write(["#9", "--untick", "Done"], { forge: forge() });
  assert.deepEqual(sent(pull), [["PATCH", "/pulls/9", { body: "* [ ] Done\n" }]]);

  for (const [argv, why] of [
    [
      ["#7", "--tick", "Read the page", "--untick", "Read the page"],
      '--untick "Read the page": another mark names that box too:\n  [ ] Read the page\n',
    ],
    [["#9", "--tick", "Gone"], '--tick "Gone": no box holds that text; the boxes:\n  [x] Done\n'],
    [
      ["#7", "--tick", "Say"],
      '--tick "Say": 2 boxes hold that text; give more of one:\n  [ ] Say so\n  [ ] Say so again\n',
    ],
    [["#9", "--tick", "Done"], '--tick "Done": that box is ticked already\n'],
    [["#8", "--tick", "Any"], '--tick "Any": the body has no box\n'],
    [["#7", "--tick", " "], '--tick "": give text of the box\'s line\n'],
  ]) {
    const refused = await write(argv, { forge: forge() });
    assert.deepEqual([refused.status, refused.stderr, sent(refused)], [2, why, []]);
  }

  // (a comment's, by its id or its address; one on another item, or a review, is refused)
  const commented = () =>
    fakeForge({
      issues: [{ ...ISSUES[0], body }, ISSUES[1]],
      comments: [
        {
          id: 41,
          on: 7,
          body: "Left:\n\n- [ ] Ship\n",
          html_url: "http://forge.test/owner/repo/issues/7#issuecomment-41",
        },
        { id: 42, on: 8, body: "- [ ] Ship\n" },
      ],
      reviews: [{ id: 5, on: 7, html_url: "http://forge.test/owner/repo/pulls/7#issuecomment-43" }],
    });
  for (const id of ["41", "http://forge.test/owner/repo/issues/7#issuecomment-41"]) {
    const own = await write(["#7", "--tick", "Ship", "--id", id], { forge: commented() });
    assert.deepEqual(
      [own.stderr, own.stdout, sent(own)],
      [
        "",
        '#7 ticked "Ship" in http://forge.test/owner/repo/issues/7#issuecomment-41\n',
        [["PATCH", "/issues/comments/41", { body: "Left:\n\n- [x] Ship\n" }]],
      ],
    );
  }
  for (const [argv, why] of [
    [["--tick", "Ship", "--id", "42"], "--id 42 is a comment on #8, not on #7\n"],
    [
      ["--tick", "Ship", "--id", "43"],
      "--id 43 is no comment whose text can be written (a review?)\n",
    ],
    [["--tick", "Ship", "--id", "last"], '--id takes a comment\'s id or its address; got "last"\n'],
    [
      ["--tick", "Ship", "--id", "41", "--tick", "Land", "--id", "42"],
      "--id: a call means one comment: a call for each\n",
    ],
    [
      ["--title", "Another title", "--id", "41"],
      "--id goes with --comment-file, --tick or --untick\n",
    ],
  ]) {
    const refused = await write(["#7", ...argv], { forge: commented() });
    assert.deepEqual([refused.status, refused.stderr, sent(refused)], [2, why, []]);
  }

  // (what is code shows no box, and each line keeps its own end)
  for (const [before, after] of [
    ["    - [ ] Ship\n\n- [ ] Ship now\n", "    - [ ] Ship\n\n- [x] Ship now\n"],
    [
      "~~~\n~~~example\n- [ ] Ship\n~~~\n- [ ] Ship now",
      "~~~\n~~~example\n- [ ] Ship\n~~~\n- [x] Ship now",
    ],
    ["- [ ] A\r- [ ] Ship", "- [ ] A\r- [x] Ship"],
    ["- a\n\n    - [ ] Ship\n", "- a\n\n    - [x] Ship\n"],
  ]) {
    const one = await write(["#7", "--tick", "Ship"], {
      forge: fakeForge({ issues: [{ ...ISSUES[0], body: before }] }),
    });
    assert.deepEqual([one.stderr, one.forge.state.writes[0]?.body], ["", { body: after }]);
  }
});

test("--id with --comment-file replaces the text of a comment that the own account wrote on that item, and reads it back (Q-887)", async () => {
  const forge = (more = {}) =>
    fakeForge({
      issues: ISSUES,
      comments: [
        { id: 41, on: 7, body: "Old\n", user: { login: "agent" } },
        { id: 42, on: 7, body: "Theirs\n", user: { login: "someone" } },
        { id: 44, on: 8, body: "Elsewhere\n", user: { login: "agent" } },
      ],
      reviews: [{ id: 5, on: 7, html_url: "http://forge.test/owner/repo/pulls/7#issuecomment-43" }],
      ...more,
    });
  const texts = { "c.md": TRICKY };
  const replaced = await write(["#7", "--id", "41", "--comment-file", "c.md"], {
    texts,
    forge: forge(),
  });
  assert.deepEqual(
    [replaced.status, replaced.stderr, replaced.stdout],
    [
      0,
      "",
      "#7 comment replaced and read back: http://forge.test/owner/repo/pulls/7#issuecomment-41" +
        ' (the old text: under "edited" there)\n',
    ],
  );
  assert.deepEqual(replaced.forge.state.writes, [
    { method: "PATCH", path: "/issues/comments/41", body: { body: TRICKY } },
  ]);

  for (const [argv, why] of [
    [["--id", "42"], "--id 42 is someone's comment, not agent's\n"],
    [["--id", "43"], "--id 43 is no comment whose text can be written (a review?)\n"],
    [["--id", "44"], "--id 44 is a comment on #8, not on #7\n"],
    [
      ["--id", "41", "--tick", "Ship"],
      "--comment-file replaces the whole text of --id: tick its boxes in the file\n",
    ],
  ]) {
    const refused = await write(["#7", "--comment-file", "c.md", ...argv], {
      texts,
      forge: forge(),
    });
    assert.deepEqual(
      [refused.status, refused.stderr, refused.forge.state.writes],
      [2, why, []],
      argv.join(" "),
    );
  }

  // (a forge that answers the write with the new text but keeps the old)
  const deaf = forge();
  const { fetch } = deaf;
  deaf.fetch = (url, options) =>
    options?.method === "PATCH" ? new Response(options.body, { status: 200 }) : fetch(url, options);
  const kept = await write(["#7", "--id", "41", "--comment-file", "c.md"], { texts, forge: deaf });
  assert.deepEqual(
    [kept.status, kept.stdout, kept.stderr],
    [1, "", "PATCH /issues/comments/41: read back, the comment holds another text\n"],
  );
});
