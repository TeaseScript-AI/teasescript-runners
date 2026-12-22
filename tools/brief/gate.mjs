// The brief gate: a Claude Code hook on every T3 tool call and on `Agent`, `Task`, `SendMessage` and `Workflow`, for
// the senders the agent environment's hook script lists (`/opt/teasescript-agents/brief-gate/`, which runs `main`'s
// copy of this file).
//
//   node tools/brief/gate.mjs pre    < hook input   PreToolUse: admits a call or refuses it (exit 2, reasons on stderr)
//   node tools/brief/gate.mjs post   < hook input   PostToolUse: records which agent a start was for which item
//   node tools/brief/gate.mjs summary [--since 6h]  the decisions since then, by outcome, reason, sender and mode
//
// The calls are `calls.mjs`'s closed sets. A start's text is admitted only as a brief `render.mjs` renders
// (`brief.mjs`'s `admit`). A message is admitted as such a brief; as a ruling, one comment address and at most one line
// naming it; as exactly `continue`, to a thread the sender started or with a T3 run under way; or to a thread
// `BRIEF_GATE_PEERS` lists (a file: the coordinators and the assistant) that is no agent with a recorded start. A
// ruling's comment is on its target's item, on a pull request that refers to that issue, or on the issue that pull
// request refers to. The item is the one its target was last started for; with no recorded start (an agent started
// before the gate), any its T3 thread's title names or a pull request of this forge's repository linked to that thread
// (`threads.mjs`); with neither, the comment need only exist on the forge. A key a call's tool does not list is
// refused. A call a form of `calls.mjs`'s `ROWS` admits passes unrecorded, an answer to another thread's question only
// as a ruling for that thread. `Workflow` (its agents' prompts cannot be rendered: the owner's exception is the mode file)
// and any other call are refused. `BRIEF_GATE_MODE` is `observe` (record what would be refused, refuse nothing) or
// `enforce`, the default. A forge that does not answer or any other failure refuses in `enforce` with `gate-error`.
// Every other decision goes to `state.mjs`.

import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { forgeFromEnvironment, redactingOutput, repositoryUrl } from "../issues/forge.mjs";
import { forgeResolver } from "./addresses.mjs";
import {
  admit,
  characters,
  COMMENT,
  CONFIG_PATH,
  CONTROL,
  loadConfig,
  parse,
  ROOT,
} from "./brief.mjs";
import { inputProblems, MESSAGES, rowOf, STARTS, T3 } from "./calls.mjs";
import {
  appendEvent,
  appendStart,
  duration,
  itemOf,
  keepRefused,
  startedBy,
  stateFolder,
  summary,
} from "./state.mjs";
import { threadOfTarget } from "./targets.mjs";
import { t3Thread } from "./threads.mjs";

// All of one decision's forge requests, well within the hook script's 15 s and the harness's 20 s.
const FORGE_DEADLINE_MS = 10_000;
const HINT =
  `Start an agent with the text \`node tools/brief/render.mjs FIELDS.json\` prints (fields and limits: ${CONFIG_PATH});` +
  " send a running agent only one comment address on its issue or pull request, with at most one line naming it" +
  " after it, or `continue`.";
const CONTINUE = "continue";

const problem = (code, detail) => ({ code, detail });

async function admitBrief(text, context) {
  if (typeof text !== "string") return [problem("not-text", "the agent's text is no string")];
  return (await admit(text, context.config, context.resolver)).problems;
}

async function admitRuling(address, thread, context) {
  const comment = await context.resolver.comment(address);
  if (comment === undefined)
    return [problem("address-unresolved", `${address} is no comment on the forge`)];
  const started = context.itemOf(thread);
  const items = started === undefined ? (context.t3Thread(thread)?.items ?? []) : [started];
  // An agent with no recorded start whose thread names no item: the comment's existence is all that can be checked.
  if (items.length === 0) return [];
  if (items.includes(comment.item)) return [];
  const { resolver } = context;
  for (const item of items)
    if (
      (await resolver.refersTo(comment.item, item)) ||
      (await resolver.refersTo(item, comment.item))
    )
      return [];
  const named = items.map((item) => `#${item}`).join(", ");
  return [
    problem(
      "ruling-elsewhere",
      started === undefined
        ? `the comment is on #${comment.item}; the agent's thread names ${named}`
        : `the comment is on #${comment.item}; the agent was started for ${named}`,
    ),
  ];
}

// A message's lines as sent, one final line end aside: nothing around them is trimmed away before they are counted.
const linesOf = (text) => text.replace(/\r?\n$/u, "").split(/\r?\n/u);

// A ruling's lines after its address: at most one, not blank, with no control character, of at most the configured
// characters as sent.
function namingProblems(lines, config) {
  if (lines.length > 2)
    return [
      problem(
        "ruling-text",
        `a ruling is its address and at most one line naming it; ${lines.length - 1} lines follow the address`,
      ),
    ];
  const line = lines[1];
  if (line === undefined) return [];
  if (line.trim() === "") return [problem("ruling-text", "the line naming the ruling is blank")];
  if (CONTROL.test(line))
    return [problem("ruling-text", "the line naming the ruling holds a control character")];
  if (characters(line) > config.rulingLineCharacters)
    return [
      problem(
        "ruling-text",
        `the line naming the ruling has ${characters(line)} characters, ${config.rulingLineCharacters} at most`,
      ),
    ];
  return [];
}

// `continue` restarts a thread the sender started, or reaches a running agent.
const admitContinue = (thread, context) =>
  context.startedBy(thread) || context.t3Thread(thread)?.running
    ? []
    : [
        problem(
          "continue-target",
          `${thread} is no thread this sender started and no running agent`,
        ),
      ];

/**
 * The thread a message tool's target reaches: a `SendMessage` target through its session, unless it names an agent
 * with a recorded start, which `SendMessage` reaches first by its bare name.
 */
const threadOf = (tool, target, context) =>
  tool === "SendMessage" && context.itemOf(target) === undefined
    ? context.threadOfSession(target)
    : target;

/**
 * `{ problems, texts }` for a PreToolUse input of a start, message or other gated tool: problems empty when the call
 * is admitted; texts, what it carried.
 */
export async function decide(input, context) {
  const { tool_name: tool, tool_input: toolInput = {} } = input;
  const texts = [JSON.stringify(toolInput)];
  const keys =
    (Object.hasOwn(STARTS, tool) || Object.hasOwn(MESSAGES, tool)) &&
    inputProblems(tool, toolInput);
  if (keys && keys.length > 0)
    return { problems: keys.map((detail) => problem("input-key", detail)), texts };
  if (Object.hasOwn(STARTS, tool)) {
    const starts = STARTS[tool].texts(toolInput);
    const problems = [];
    for (const text of starts) problems.push(...(await admitBrief(text, context)));
    return { problems, texts: starts };
  }
  if (Object.hasOwn(MESSAGES, tool)) {
    const { text, target } = MESSAGES[tool].message(toolInput);
    if (typeof text !== "string")
      return { problems: [problem("not-text", "the message is no one string")], texts };
    const thread = threadOf(tool, target, context);
    if (context.peers.has(thread) && context.itemOf(thread) === undefined)
      return { problems: [], texts: [text] };
    if (text.trim() === CONTINUE)
      return { problems: admitContinue(thread, context), texts: [text] };
    const lines = linesOf(text);
    const address = lines[0].trim();
    if (!COMMENT.test(address)) return { problems: await admitBrief(text, context), texts: [text] };
    const naming = namingProblems(lines, context.config);
    if (naming.length > 0) return { problems: naming, texts: [text] };
    return { problems: await admitRuling(address, thread, context), texts: [text] };
  }
  if (tool === "Workflow")
    return {
      problems: [
        problem(
          "workflow",
          `a workflow's prompts cannot be rendered; the owner's exception is the mode file ${context.modeFile}`,
        ),
      ],
      texts,
    };
  const row = rowOf(tool, toolInput, context.sender);
  if (row === undefined)
    return { problems: [problem("tool-unknown", `the gate admits no such ${tool} call`)], texts };
  const thread = toolInput.threadId ?? context.sender;
  const problems = [];
  for (const text of row.rulings)
    problems.push(
      ...(typeof text === "string" && COMMENT.test(text.trim())
        ? await admitRuling(text.trim(), thread, context)
        : [problem("not-ruling", `an answer to another thread is one comment address`)]),
    );
  return { problems, texts };
}

// A tool's reply as the objects and strings it holds: JSON text parsed, content blocks opened.
const repliesOf = (value) => {
  if (typeof value === "string") {
    try {
      return repliesOf(JSON.parse(value));
    } catch {
      return [value];
    }
  }
  if (Array.isArray(value))
    return value.flatMap((each) => repliesOf(each?.type === "text" ? each.text : each));
  if (typeof value === "object" && value !== null)
    return [value, ...(Array.isArray(value.content) ? repliesOf(value.content) : [])];
  return [];
};
// A key's string value at a reply's top level or in its `thread`.
const firstValue = (replies, key) =>
  replies
    .flatMap((reply) => (typeof reply === "object" ? [reply, reply.thread] : []))
    .find((reply) => typeof reply?.[key] === "string")?.[key];
const itemOfBrief = (text) => (typeof text === "string" ? parse(text).fields?.item : undefined);

/** The `{ target, item }` records of an admitted call's PostToolUse input: which agent now works on which item. */
export function startsOf(input, context) {
  const { tool_name: tool, tool_input: toolInput = {}, tool_response: response } = input;
  const replies = repliesOf(response);
  const records = [];
  const add = (target, text) => {
    const item = itemOfBrief(text);
    if (typeof target === "string" && target !== "" && item !== undefined)
      records.push({ target, item });
  };
  if (tool === `${T3}delegate_task`) add(firstValue(replies, "childThreadId"), toolInput.task);
  if (tool === `${T3}t3_thread_launch`) add(firstValue(replies, "threadId"), toolInput.message);
  if (tool === `${T3}create_threads`) {
    const threads = replies.find((reply) => Array.isArray(reply?.threads))?.threads ?? [];
    threads.forEach((thread, index) => add(thread?.threadId, toolInput.threads?.[index]?.prompt));
  }
  if (tool === "Agent" || tool === "Task") {
    const agentId =
      firstValue(replies, "agentId") ??
      replies
        .map((reply) => /\bagentId:?\s*"?([A-Za-z0-9_-]+)/u.exec(String(reply))?.[1])
        .find(Boolean);
    for (const target of [toolInput.name, agentId]) add(target, toolInput.prompt);
  }
  if (Object.hasOwn(MESSAGES, tool)) {
    const { text, target } = MESSAGES[tool].message(toolInput);
    add(threadOf(tool, target, context), text);
  }
  return records;
}

const sessionsOf = (env) => join(env.HOME || homedir(), ".claude", "sessions");
const threadOfSessionFor = (env) => (target) =>
  threadOfTarget(target, { sender: env.T3CODE_THREAD_ID, sessions: sessionsOf(env) });

function contextFrom(env, fetch) {
  const forge = forgeFromEnvironment(env);
  const deadline = AbortSignal.timeout(FORGE_DEADLINE_MS);
  const timed = (url, options) => fetch(url, { ...options, signal: deadline });
  const folder = stateFolder(env);
  return {
    folder,
    config: loadConfig(ROOT, env.HOME || undefined),
    resolver: forgeResolver(forge, timed, ROOT),
    itemOf: (target) => itemOf(folder, target),
    startedBy: (target) => startedBy(folder, target, env.T3CODE_THREAD_ID),
    t3Thread: (thread) => t3Thread(env.T3CODE_HOME, thread, repositoryUrl(forge)),
    threadOfSession: threadOfSessionFor(env),
    peers: peersOf(env),
    modeFile: modeFileOf(env),
    sender: env.T3CODE_THREAD_ID,
  };
}

const modeFileOf = (env) => env.BRIEF_GATE_MODE_FILE || "(BRIEF_GATE_MODE)";

// The threads `BRIEF_GATE_PEERS` lists, one per line, to which a message passes whatever it says.
function peersOf(env) {
  if (!env.BRIEF_GATE_PEERS) return new Set();
  return new Set(
    readFileSync(env.BRIEF_GATE_PEERS, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== ""),
  );
}

const USAGE = "usage: node tools/brief/gate.mjs pre|post < hook input, or summary [--since 6h]\n";

export async function run({ argv, env, stdin, stdout, stderr, fetch, now = Date.now }) {
  const [command, ...rest] = argv;
  const out = redactingOutput(stdout, env);
  const err = redactingOutput(stderr, env);
  if (command === "summary") {
    const { values } = parseArgs({
      args: rest,
      options: { since: { type: "string", default: "6h" } },
    });
    const span = duration(values.since);
    if (span === undefined) return (err.write(USAGE), 2);
    out.write(`${summary(stateFolder(env), now() - span)}\n`);
    return 0;
  }
  if (command === "post") {
    try {
      const input = JSON.parse(stdin());
      const folder = stateFolder(env);
      const time = new Date(now()).toISOString();
      const known = {
        threadOfSession: threadOfSessionFor(env),
        itemOf: (target) => itemOf(folder, target),
      };
      for (const record of startsOf(input, known))
        appendStart(folder, { time, sender: env.T3CODE_THREAD_ID ?? "", ...record });
    } catch (error) {
      err.write(`brief gate: no start recorded: ${error.message}\n`);
    }
    return 0;
  }
  if (command !== "pre" || rest.length > 0) return (err.write(USAGE), 2);
  const mode = env.BRIEF_GATE_MODE === "observe" ? "observe" : "enforce";
  let input = {};
  let decision;
  let context;
  try {
    input = JSON.parse(stdin());
    const early = rowOf(input.tool_name ?? "", input.tool_input ?? {}, env.T3CODE_THREAD_ID);
    if (early?.rulings.length === 0) return 0;
    context = contextFrom(env, fetch);
    decision = await decide(input, context);
  } catch (error) {
    const detail = `${error.message}; the mode file is ${modeFileOf(env)}`;
    decision = { problems: [problem("gate-error", detail)], texts: [JSON.stringify(input)] };
  }
  const event = {
    time: new Date(now()).toISOString(),
    sender: env.T3CODE_THREAD_ID ?? "",
    tool: input.tool_name ?? "",
    mode,
  };
  const folder = stateFolder(env);
  if (decision.problems.length === 0) {
    appendEvent(folder, { ...event, outcome: "allowed", codes: [] });
    return 0;
  }
  const codes = [...new Set(decision.problems.map(({ code }) => code))];
  const refused = keepRefused(folder, decision.texts.join("\n\n----\n\n"), now());
  appendEvent(folder, {
    ...event,
    outcome: mode === "enforce" ? "refused" : "would-refuse",
    codes,
    refused,
  });
  if (mode !== "enforce") return 0;
  const reasons = decision.problems.map(({ code, detail }) => `- ${code}: ${detail}`).join("\n");
  err.write(`The brief gate refused this ${event.tool} call:\n${reasons}\n${HINT}\n`);
  return 2;
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    stdin: () => readFileSync(0, "utf8"),
    stdout: process.stdout,
    stderr: process.stderr,
    fetch: globalThis.fetch,
  });
