import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { fakeForge, FORGE_ENV, output } from "../issues/fake-forge.mjs";
import { render } from "./brief.mjs";
import { ROWS, rowOf } from "./calls.mjs";
import { decide, run, startsOf } from "./gate.mjs";
import { itemOf } from "./state.mjs";
import { threadOfTarget } from "./targets.mjs";
import {
  COMMENT_ON_7,
  config,
  FIELDS,
  HOME,
  newForge,
  resolverFor,
  scratch,
} from "./test-support.mjs";

const BRIEF = render(FIELDS, config);
const FREE_TEXT = "You are a builder. Always run the full suite first.";
const T3 = "mcp__t3-code__";
// Pull request 9 refers to issue 8; one comment each on 7, 9, 11 and 8.
const forgeWithRulings = () =>
  fakeForge({
    issues: [
      { number: 8, title: "An issue" },
      { number: 11, title: "Another issue" },
    ],
    pulls: [
      { number: 7, title: "A pull" },
      { number: 9, title: "Fix it", body: "Closes #8" },
    ],
    comments: [
      { id: 20000, on: 7 },
      { id: 20001, on: 9 },
      { id: 20002, on: 11 },
      { id: 20003, on: 8 },
    ],
  });
// `starts`: each target's recorded item; `own`, the targets this sender started; `threads`, what T3 holds of a thread.
const contextFor = (starts = {}, { own = [], threads = {} } = {}) => ({
  config,
  resolver: resolverFor(forgeWithRulings()),
  itemOf: (target) => starts[target],
  startedBy: (target) => own.includes(target),
  t3Thread: (thread) => threads[thread],
  threadOfSession: (target) => (target === "main" || target === "helper" ? "assistant" : target),
  peers: new Set(["assistant"]),
  modeFile: "/gate/mode",
});
const codesOf = async (input, context = contextFor()) =>
  (await decide(input, context)).problems.map(({ code }) => code);
const send = (message, threadId = "child") => ({
  tool_name: `${T3}t3_thread_send`,
  tool_input: { threadId, message },
});
const comment = (item, id) => `http://forge.test/owner/repo/pulls/${item}#issuecomment-${id}`;

test("each start tool admits only a rendered brief as each agent's text", async () => {
  const starts = {
    [`${T3}delegate_task`]: (text) => ({ task: text }),
    [`${T3}t3_thread_launch`]: (text) => ({ title: "t", message: text }),
    [`${T3}create_threads`]: (text) => ({ threads: [{ prompt: BRIEF }, { prompt: text }] }),
    Agent: (text) => ({ description: "d", prompt: text }),
  };
  for (const [tool, input] of Object.entries(starts)) {
    assert.deepEqual(await codesOf({ tool_name: tool, tool_input: input(BRIEF) }), [], tool);
    assert.deepEqual(
      await codesOf({ tool_name: tool, tool_input: input(FREE_TEXT) }),
      ["not-rendered"],
      tool,
    );
  }
  assert.deepEqual(
    await codesOf({ tool_name: `${T3}t3_thread_launch`, tool_input: { title: "idle" } }),
    [],
  );
  assert.deepEqual(await codesOf({ tool_name: "Agent", tool_input: { prompt: 3 } }), ["not-text"]);
});

test("a message is admitted as a brief, as one comment on the target's item or a pull request that refers to it or that it refers to, or to a peer", async () => {
  const started = contextFor({ child: 7, worker: 8, fixer: 9, helper: 7 });
  assert.deepEqual(await codesOf(send(` ${COMMENT_ON_7}\n`), started), []);
  assert.deepEqual(await codesOf(send(comment(9, 20001), "worker"), started), []);
  assert.deepEqual(await codesOf(send(comment(8, 20003), "fixer"), started), []);
  assert.deepEqual(await codesOf(send(comment(11, 20002), "worker"), started), [
    "ruling-elsewhere",
  ]);
  assert.deepEqual(await codesOf(send(comment(9, 20001)), started), ["ruling-elsewhere"]);
  assert.deepEqual(await codesOf(send(comment(7, 20009)), started), ["address-unresolved"]);
  assert.deepEqual(await codesOf(send(`See ${COMMENT_ON_7}`), started), ["not-rendered"]);
  assert.deepEqual(await codesOf(send(BRIEF, "stranger"), started), []);
  assert.deepEqual(await codesOf(send(FREE_TEXT, "assistant"), started), []);
  assert.deepEqual(await codesOf(send(FREE_TEXT, "assistant"), contextFor({ assistant: 7 })), [
    "not-rendered",
  ]);
  const message = {
    tool_name: "SendMessage",
    tool_input: { to: "child", summary: "s", message: COMMENT_ON_7 },
  };
  assert.deepEqual(await codesOf(message, started), []);
  assert.deepEqual(
    await codesOf({ ...message, tool_input: { to: "main", message: FREE_TEXT } }, started),
    [],
  );
  assert.deepEqual(
    await codesOf({ ...message, tool_input: { to: "helper", message: FREE_TEXT } }, started),
    ["not-rendered"],
  );
  assert.deepEqual(
    await codesOf(
      { ...message, tool_input: { to: "child", message: { type: "shutdown_request" } } },
      started,
    ),
    ["not-text"],
  );
});

// A ruling's message through each message tool, to a target started for #7.
const rulingThroughEach = (message) => [
  send(message),
  { tool_name: "SendMessage", tool_input: { to: "child", summary: "s", message } },
];
const LONGEST = "x".repeat(config.rulingLineCharacters);

test("a ruling's message is its address and at most one line naming it, ended by at most one line end", async () => {
  for (const message of [
    COMMENT_ON_7,
    ` ${COMMENT_ON_7}\n`,
    `${COMMENT_ON_7}\r\n${LONGEST}\r\n`,
    `${COMMENT_ON_7}\n The light route `,
  ])
    for (const input of rulingThroughEach(message))
      assert.deepEqual(await codesOf(input, contextFor({ child: 7 })), [], JSON.stringify(message));
});

for (const [refusal, after] of [
  ["a second line naming it", "The route\nand more"],
  ["a blank naming line", "\nThe route"],
  ["a naming line of only spaces", "  "],
  ["a naming line over the bound, its padding counted", ` ${LONGEST}`],
  ["a control character in the naming line", "The route\t"],
  ["a line separator in the naming line", "The route\u2028"],
  ["a blank line after the naming line", "The route\n\n"],
  ["a blank line after the address", "\n"],
])
  test(`a ruling's message is refused for ${refusal}`, async () => {
    for (const input of rulingThroughEach(`${COMMENT_ON_7}\n${after}`))
      assert.deepEqual(await codesOf(input, contextFor({ child: 7 })), ["ruling-text"]);
  });

test("`continue` alone reaches a thread the sender started or a running agent", async () => {
  const context = contextFor(
    { mine: 7, theirs: 7 },
    { own: ["mine"], threads: { busy: { items: [], running: true }, theirs: { items: [7] } } },
  );
  assert.deepEqual(await codesOf(send(" continue\n", "mine"), context), []);
  assert.deepEqual(await codesOf(send("continue", "busy"), context), []);
  assert.deepEqual(await codesOf(send("continue", "theirs"), context), ["continue-target"]);
  assert.deepEqual(await codesOf(send("continue, then rebase", "mine"), context), ["not-rendered"]);
});

test("an agent with no recorded start takes a ruling on an item its thread names, or any comment when it names none", async () => {
  const context = contextFor({}, { threads: { old: { items: [11, 7] }, other: { items: [11] } } });
  assert.deepEqual(await codesOf(send(COMMENT_ON_7, "old"), context), []);
  assert.deepEqual(await codesOf(send(COMMENT_ON_7, "other"), context), ["ruling-elsewhere"]);
  assert.deepEqual(await codesOf(send(COMMENT_ON_7, "stranger"), context), []);
  assert.deepEqual(await codesOf(send(comment(7, 20009), "stranger"), context), [
    "address-unresolved",
  ]);
});

test("a key a start or message tool does not list, or a long title, is refused", async () => {
  const cases = [
    [`${T3}t3_thread_launch`, { title: "t", attachments: [{ type: "file" }] }],
    [`${T3}t3_thread_launch`, { title: "t", message: BRIEF, attachments: [{ type: "file" }] }],
    [
      `${T3}t3_thread_launch`,
      { title: "t", message: BRIEF, outputSchema: { description: FREE_TEXT } },
    ],
    [`${T3}t3_thread_send`, { threadId: "child", message: COMMENT_ON_7, outputSchema: {} }],
    [`${T3}delegate_task`, { task: BRIEF, title: "x".repeat(121) }],
    [`${T3}create_threads`, { threads: [{ prompt: BRIEF, attachments: [] }] }],
    ["SendMessage", { to: "child", message: COMMENT_ON_7, content: FREE_TEXT }],
  ];
  for (const [tool, input] of cases)
    assert.deepEqual(
      await codesOf({ tool_name: tool, tool_input: input }, contextFor({ child: 7 })),
      ["input-key"],
    );
});

test("each form of each row passes each of its actions, and refuses a key or action it does not list", async () => {
  for (const [name, forms] of Object.entries(ROWS))
    for (const form of forms) {
      const minimal = { ...form.fixed };
      for (const action of form.actions ?? [undefined]) {
        const input = action === undefined ? minimal : { ...minimal, action };
        assert.deepEqual(await codesOf({ tool_name: `${T3}${name}`, tool_input: input }), [], name);
        const extra = { ...input, an_unlisted_key: "x" };
        assert.equal(rowOf(`${T3}${name}`, extra), undefined, `${name} with an unlisted key`);
      }
      if (form.actions !== undefined)
        assert.equal(
          rowOf(`${T3}${name}`, { ...minimal, action: "an_unlisted_action" }),
          undefined,
          `${name} with an unlisted action`,
        );
    }
});

test("a call that gives another thread a text outside a ruling, a workflow, and any other tool are refused", async () => {
  const refused = [
    [`${T3}t3_thread_send_attachments`, { threadId: "child", message: FREE_TEXT }],
    [`${T3}t3_queue`, { action: "edit", text: FREE_TEXT }],
    [`${T3}schedule_task`, { prompt: FREE_TEXT, bindToCurrentThread: false }],
    [`${T3}schedule_task`, { scheduledTaskId: "s", bindToCurrentThread: false }],
    [`${T3}schedule_task`, { scheduledTaskId: "s", prompt: FREE_TEXT }],
    [`${T3}run_scheduled_task_now`, { scheduledTaskId: "s" }],
    [`${T3}t3_thread_transfer`, { action: "merge_back", targetThreadId: "child" }],
    [`${T3}t3_thread_transfer`, { action: "fork", title: "f" }],
    [`${T3}task_cancel`, { taskId: "t", reason: FREE_TEXT }],
    [`${T3}t3_thread_interrupt`, { threadId: "child", reason: FREE_TEXT }],
    [`${T3}t3_thread_update`, { action: "rename", threadId: "child", title: "x".repeat(121) }],
    [`${T3}preview_act`, { action: "type", text: FREE_TEXT }],
    [`${T3}watch_pull_request`, { number: 11, threadId: "child" }],
    [`${T3}a_tool_added_later`, {}],
    ["mcp__otherab__task_status", {}],
    ["Bash", { command: "true" }],
  ];
  for (const [tool, input] of refused)
    assert.deepEqual(await codesOf({ tool_name: tool, tool_input: input }), ["tool-unknown"], tool);
  const respond = (answers, threadId = "child") => ({
    tool_name: `${T3}t3_pending_request`,
    tool_input: { action: "respond", threadId, requestId: "r", answers },
  });
  const started = contextFor({ child: 7 });
  assert.deepEqual(await codesOf(respond({ 0: COMMENT_ON_7 }), started), []);
  assert.deepEqual(await codesOf(respond({ 0: COMMENT_ON_7, 1: FREE_TEXT }), started), [
    "not-ruling",
  ]);
  const { problems } = await decide(
    { tool_name: "Workflow", tool_input: { script: "x" } },
    contextFor(),
  );
  assert.deepEqual(
    problems.map(({ code }) => code),
    ["workflow"],
  );
  assert.match(problems[0].detail, /\/gate\/mode/u);
});

test("a start's record names the agent the reply returns and the item of its brief", () => {
  const reply = (fields) => [{ type: "text", text: JSON.stringify(fields) }];
  const cases = [
    [
      {
        tool_name: `${T3}delegate_task`,
        tool_input: { task: `${BRIEF}\n` },
        tool_response: reply({ childThreadId: "c1" }),
      },
      ["c1"],
    ],
    [
      {
        tool_name: `${T3}t3_thread_launch`,
        tool_input: { message: BRIEF },
        tool_response: JSON.stringify({ threadId: "t1" }),
      },
      ["t1"],
    ],
    [
      {
        tool_name: `${T3}create_threads`,
        tool_input: { threads: [{ prompt: FREE_TEXT }, { prompt: BRIEF }] },
        tool_response: reply({ threads: [{ threadId: "n1" }, { threadId: "n2" }] }),
      },
      ["n2"],
    ],
    [
      {
        tool_name: "Agent",
        tool_input: { name: "helper", prompt: BRIEF },
        tool_response: { agentId: "a1" },
      },
      ["helper", "a1"],
    ],
    [
      { tool_name: "Agent", tool_input: { prompt: BRIEF }, tool_response: "Started. agentId: a2" },
      ["a2"],
    ],
    [
      {
        tool_name: `${T3}t3_thread_send`,
        tool_input: { threadId: "old", message: BRIEF },
        tool_response: "{}",
      },
      ["old"],
    ],
    [
      {
        tool_name: `${T3}t3_thread_send`,
        tool_input: { threadId: "old", message: COMMENT_ON_7 },
        tool_response: "{}",
      },
      [],
    ],
  ];
  for (const [input, targets] of cases)
    assert.deepEqual(
      startsOf(input, { threadOfSession: (target) => target, itemOf: () => undefined }),
      targets.map((target) => ({ target, item: FIELDS.item })),
      input.tool_name,
    );
});

test("a session's socket or name is read as the thread id its process serves, and `main` as the sender's", async () => {
  const live = () =>
    spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
      env: { T3CODE_THREAD_ID: "thread-of-child" },
    });
  const children = [live(), live(), live()];
  const [child, twin, otherTwin] = children;
  try {
    await Promise.all(children.map((each) => once(each, "spawn")));
    const sessions = join(scratch("brief-sessions-"), "sessions");
    mkdirSync(sessions);
    const session = (pid, name) =>
      writeFileSync(join(sessions, `${pid}.json`), JSON.stringify({ pid, name }));
    session(child.pid, "O4 builder: #2768");
    session(2 ** 22 + 7, "O4 builder: #2768");
    session(twin.pid, "Twin");
    session(otherTwin.pid, "Twin");
    const of = (target) => threadOfTarget(target, { sender: "the-sender", sessions });
    assert.equal(of(`uds:/run/user/1000/cc-socks/${child.pid}.sock`), "thread-of-child");
    assert.equal(of("O4 builder: #2768"), "thread-of-child");
    assert.equal(of("O4 builder: #2768 [ab12]"), "thread-of-child");
    assert.equal(of("Twin"), "Twin");
    assert.equal(of("main"), "the-sender");
    assert.equal(of("helper"), "helper");
  } finally {
    for (const each of children) each.kill();
  }
});

// A clock a second further at each reading, so that each kept text has its own time.
let tick = 0;
const clock = () => Date.parse("2026-11-28T12:00:00Z") + 1000 * tick++;

async function gate(argv, { stdin = "", env = {}, forge = newForge(), now = clock } = {}) {
  const stdout = output();
  const stderr = output();
  const status = await run({
    argv,
    env,
    stdin: () => stdin,
    stdout,
    stderr,
    fetch: forge.fetch,
    now,
  });
  return { status, stdout: stdout.text, stderr: stderr.text };
}

test("the gate refuses in enforce, records only in observe, refuses when the forge does not answer, and counts", async () => {
  const folder = scratch("brief-gate-");
  const env = { ...FORGE_ENV, HOME, BRIEF_GATE_STATE: folder, T3CODE_THREAD_ID: "coordinator" };
  const start = (task) => JSON.stringify({ tool_name: `${T3}delegate_task`, tool_input: { task } });
  assert.deepEqual(await gate(["pre"], { stdin: start(BRIEF), env }), {
    status: 0,
    stdout: "",
    stderr: "",
  });
  const refused = await gate(["pre"], { stdin: start(FREE_TEXT), env });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /not-rendered/u);
  assert.equal(
    (await gate(["pre"], { stdin: start(FREE_TEXT), env: { ...env, BRIEF_GATE_MODE: "observe" } }))
      .status,
    0,
  );
  const down = { fetch: async () => Promise.reject(new TypeError("fetch failed")) };
  const error = await gate(["pre"], {
    stdin: start(BRIEF),
    env: { ...env, BRIEF_GATE_MODE_FILE: "/gate/mode" },
    forge: down,
  });
  assert.equal(error.status, 2);
  assert.match(error.stderr, /gate-error: .*\/gate\/mode/u);
  assert.equal((await gate(["pre"], { stdin: "not json", env })).status, 2);
  const call = (name, input) => JSON.stringify({ tool_name: `${T3}${name}`, tool_input: input });
  const read = call("t3_thread_read", { threadId: "c1" });
  assert.equal((await gate(["pre"], { stdin: read, env })).status, 0);
  const answer = call("t3_pending_request", { action: "respond", answers: { 0: FREE_TEXT } });
  assert.equal((await gate(["pre"], { stdin: answer, env })).status, 2);
  const kept = readdirSync(join(folder, "refused"));
  assert.equal(kept.length, 5);
  assert.ok(kept.some((name) => readFileSync(join(folder, "refused", name), "utf8") === FREE_TEXT));
  const reply = JSON.stringify({ childThreadId: "c1" });
  const post = JSON.stringify({
    tool_name: `${T3}delegate_task`,
    tool_input: { task: BRIEF },
    tool_response: reply,
  });
  assert.equal((await gate(["post"], { stdin: post, env })).status, 0);
  assert.equal(itemOf(folder, "c1"), FIELDS.item);
  const { stdout } = await gate(["summary", "--since", "1h"], { env });
  assert.match(stdout, /^6 decisions since/u);
  const counts = sectionCounts(stdout);
  assert.deepEqual(counts["By outcome:"], { refused: 4, allowed: 1, "would-refuse": 1 });
  assert.deepEqual(counts["Refused or would refuse, by reason:"], {
    "gate-error": 2,
    "not-rendered": 2,
    "not-ruling": 1,
  });
  assert.deepEqual(counts["By mode:"], { enforce: 5, observe: 1 });
});

// A summary's "N  label" rows under each section's title.
function sectionCounts(text) {
  const sections = {};
  let section;
  for (const line of text.split("\n")) {
    const row = /^\s+(\d+)\s+(\S.*)$/u.exec(line);
    if (row === null) sections[(section = line)] = {};
    else sections[section][row[2]] = Number(row[1]);
  }
  return sections;
}

test("the gate reads an unrecorded agent's items and runs from the thread database", async () => {
  const home = scratch("brief-threads-");
  mkdirSync(join(home, "userdata"));
  const database = new DatabaseSync(join(home, "userdata", "statev2.sqlite"));
  // #7 linked on the configured forge (its owner's case aside), #11 of the same name on another host
  database.exec(`CREATE TABLE orchestration_v2_projection_threads
      (thread_id TEXT, title TEXT, deleted_at TEXT, payload_json TEXT);
    INSERT INTO orchestration_v2_projection_threads VALUES ('old', 'Builder: #8', NULL,
      '{"pullRequests":[{"url":"http://forge.test/Owner/repo/pulls/7","number":7},
        {"url":"https://github.com/owner/repo/pulls/11","number":11}]}'),
      ('gone', 'Builder: #8', NULL, '{}');
    CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, status TEXT);
    INSERT INTO orchestration_v2_projection_runs VALUES ('old', 'running'), ('gone', 'completed');`);
  database.close();
  const env = {
    ...FORGE_ENV,
    HOME,
    BRIEF_GATE_STATE: scratch("brief-gate-"),
    T3CODE_THREAD_ID: "coordinator",
    T3CODE_HOME: home,
  };
  const sent = (threadId, message) =>
    gate(["pre"], {
      stdin: JSON.stringify(send(message, threadId)),
      env,
      forge: forgeWithRulings(),
    });
  assert.equal((await sent("old", COMMENT_ON_7)).status, 0);
  assert.equal((await sent("old", comment(8, 20003))).status, 0);
  assert.match((await sent("old", comment(11, 20002))).stderr, /ruling-elsewhere/u);
  assert.equal((await sent("old", "continue")).status, 0);
  assert.match((await sent("gone", "continue")).stderr, /continue-target/u);
});
