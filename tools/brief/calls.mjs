// The calls the brief gate knows, as closed sets: the tools that start an agent and the text each gives it, the tools
// that message one and to whom, and `ROWS`, the other T3 tools it admits, each with the forms of input it admits. A
// tool in none of these sets, and an input outside its tool's forms, is refused.

export const T3 = "mcp__t3-code__";
// A title or description another agent may see: one line, at most this long.
const SHORT_TEXT_CHARACTERS = 120;

const AGENT_KEYS = [
  "description",
  "prompt",
  "subagent_type",
  "model",
  "run_in_background",
  "name",
  "isolation",
  "mode",
  "team_name",
];
// Each start tool's input keys, the keys among them that hold a short text, and the text of its agent or agents.
export const STARTS = {
  [`${T3}delegate_task`]: {
    keys: [
      "task",
      "title",
      "role",
      "isolation",
      "mode",
      "runtimeMode",
      "target",
      "interactionMode",
      "clientRequestId",
      "timeoutMs",
    ],
    short: ["title"],
    texts: (input) => [input.task],
  },
  [`${T3}t3_thread_launch`]: {
    keys: [
      "message",
      "title",
      "projectId",
      "modelSelection",
      "runtimeMode",
      "interactionMode",
      "workspaceStrategy",
      "environmentId",
      "clientRequestId",
      "generateTitle",
      "scratch",
    ],
    short: ["title"],
    texts: (input) => (input.message === undefined ? [] : [input.message]),
  },
  [`${T3}create_threads`]: {
    keys: ["threads", "clientRequestId"],
    short: [],
    texts: (input) =>
      Array.isArray(input.threads)
        ? input.threads.map((thread) => thread?.prompt).filter((prompt) => prompt !== undefined)
        : [null],
  },
  Agent: { keys: AGENT_KEYS, short: ["description", "name"], texts: (input) => [input.prompt] },
  Task: { keys: AGENT_KEYS, short: ["description", "name"], texts: (input) => [input.prompt] },
};
const THREAD_KEYS = ["prompt", "title", "interactionMode", "runtimeMode", "target"];

// Each message tool's input keys and its text and target. `SendMessage`'s `summary` is not sent to its target.
export const MESSAGES = {
  [`${T3}t3_thread_send`]: {
    keys: ["threadId", "message", "mode", "environmentId", "clientRequestId", "freshContext"],
    short: [],
    message: (input) => ({ text: input.message, target: input.threadId }),
  },
  SendMessage: {
    keys: ["to", "message", "summary", "notify_when_idle"],
    short: [],
    message: (input) => ({ text: input.message, target: input.to }),
  },
};

const PR = ["environmentId", "host", "number", "repository", "url"];
/**
 * The other T3 tools the gate admits, each a list of forms; a call passes when one form admits it. A form lists its
 * `keys` (the schema's and those seen in use), maybe its `actions`, `short` texts, `fixed` values, `own` keys
 * (absent or the sender's thread) and `rulings` (a key whose values must be rulings for the call's thread). A key
 * that gives another thread a text is in no form but as `own` or `rulings`.
 */
export const ROWS = {
  task_status: [{ keys: ["taskId", "brief"] }],
  task_cancel: [{ keys: ["taskId", "clientRequestId"] }],
  orchestrator_capabilities: [{ keys: ["environmentId", "search"] }],
  t3_thread_read: [
    {
      keys: [
        "threadId",
        "environmentId",
        "view",
        "afterPosition",
        "beforePosition",
        "itemId",
        "limit",
        "maxCharsPerItem",
        "runLimit",
        "textOffset",
        "cursor",
        "order",
      ],
    },
  ],
  t3_thread_list: [
    {
      keys: [
        "allProjects",
        "cursor",
        "environmentId",
        "includeSubagents",
        "limit",
        "projectId",
        "settled",
        "snoozed",
        "statuses",
        "titleContains",
        "query",
        "maxCharsPerItem",
        "parentThreadId",
      ],
    },
  ],
  t3_thread_search: [{ keys: ["environmentId", "limit", "projectId", "query"] }],
  t3_thread_wait: [
    {
      keys: [
        "threadId",
        "environmentId",
        "runId",
        "timeoutMs",
        "untilDelegatedWorkSettled",
        "untilOutput",
      ],
    },
  ],
  t3_thread_configure: [{ keys: ["threadId", "environmentId", "modelSelection"] }],
  t3_thread_interrupt: [
    { keys: ["threadId", "environmentId", "runId", "stop", "clientRequestId"] },
  ],
  t3_thread_organize: [
    {
      keys: ["action", "threadId", "threadIds", "environmentId", "snoozedUntil"],
      actions: [
        "pin",
        "unpin",
        "snooze",
        "unsnooze",
        "settle",
        "unsettle",
        "archive",
        "unarchive",
        "mark_unread",
      ],
    },
  ],
  t3_thread_update: [
    {
      keys: ["action", "threadId", "title", "environmentId", "clientRequestId"],
      actions: ["rename", "regenerate_title"],
      short: ["title"],
    },
  ],
  t3_thread_transfer: [{ keys: ["action", "threadId", "environmentId"], actions: ["status"] }],
  t3_queue: [
    {
      keys: [
        "action",
        "threadId",
        "environmentId",
        "queuedRunId",
        "targetRunId",
        "beforeRunId",
        "cursor",
        "limit",
      ],
      actions: ["list", "read", "cancel", "reorder", "promote_to_steer"],
    },
  ],
  t3_pending_request: [
    { keys: ["action", "threadId", "environmentId", "requestId"], actions: ["list", "read"] },
    {
      keys: ["action", "threadId", "environmentId", "requestId", "answers"],
      actions: ["respond"],
      rulings: "answers",
    },
  ],
  t3_background_wait: [{ keys: ["taskIds", "waiting", "taskId", "task_id", "timeoutMs"] }],
  t3_submit_output: [{ keys: ["json"] }],
  t3_feedback: [
    {
      keys: [
        "kind",
        "subject",
        "expected",
        "actual",
        "workaround",
        "turns",
        "userRequested",
        "summary",
      ],
    },
  ],
  t3_worktree_list: [
    {
      keys: [
        "threadId",
        "environmentId",
        "cursor",
        "limit",
        "query",
        "refKind",
        "includeMatchingRemoteRefs",
      ],
    },
  ],
  t3_worktree_status: [{ keys: [] }],
  t3_project_list: [{ keys: ["cursor", "environmentId", "limit"] }],
  t3_project_read: [{ keys: ["environmentId", "projectId"] }],
  t3_environment_read: [{ keys: ["environmentId"] }],
  t3_theme_read: [{ keys: ["themeId"] }],
  t3_preview_list: [{ keys: ["cursor", "limit"] }],
  t3_preview_close: [{ keys: ["tabId"] }],
  t3_workflow_stop: [{ keys: ["threadId", "environmentId", "subagentId"] }],
  t3_attachment_prepare_upload: [{ keys: ["upload"] }],
  t3_attachment_discard: [{ keys: ["attachmentId"] }],
  schedule_task: [
    { keys: ["scheduledTaskId", "enabled", "clientRequestId"] },
    {
      keys: [
        "bindToCurrentThread",
        "scheduledTaskId",
        "prompt",
        "schedule",
        "title",
        "enabled",
        "freshSession",
        "projectId",
        "environmentId",
        "clientRequestId",
      ],
      fixed: { bindToCurrentThread: true },
    },
  ],
  list_scheduled_tasks: [{ keys: ["environmentId", "projectId", "scheduledTaskId"] }],
  delete_scheduled_task: [{ keys: ["environmentId", "scheduledTaskId"] }],
  send_to_user: [{ keys: ["message"] }],
  request_secret: [
    {
      keys: [
        "label",
        "reason",
        "placeholder",
        "delivery",
        "fields",
        "url",
        "value",
        "timeoutMs",
        "clientRequestId",
      ],
    },
  ],
  html_preview: [{ keys: ["html", "path", "width", "appearance"] }],
  html_render: [{ keys: ["html", "path", "height", "title"] }],
  list_issues: [{ keys: ["cursors", "limit", "projectId", "query", "state"] }],
  read_issue: [{ keys: ["key", "projectId", "url"] }],
  create_issue: [{ keys: ["title", "body", "labels", "assignees", "projectId", "scope"] }],
  comment_on_issue: [{ keys: ["body", "audience", "key", "projectId", "url"] }],
  set_issue_state: [{ keys: ["state", "key", "projectId", "url"] }],
  link_issue: [{ keys: ["key", "projectId", "threadId", "url"] }],
  unlink_issue: [{ keys: ["key", "projectId", "threadId", "url"] }],
  list_thread_issues: [{ keys: ["threadId"] }],
  list_thread_pull_requests: [{ keys: ["threadId", "environmentId", "cursor", "states"] }],
  link_pull_request: [{ keys: [...PR, "threadId"] }],
  link_pull_requests: [{ keys: ["environmentId", "threadId", "urls"] }],
  unlink_pull_request: [{ keys: [...PR, "threadId", "pullRequestUrl"] }],
  unlink_pull_requests: [{ keys: ["environmentId", "threadId", "states"] }],
  watch_pull_request: [{ keys: [...PR, "threadId", "until"], own: ["threadId"] }],
  unwatch_pull_request: [{ keys: [...PR, "threadId", "pullRequest"] }],
  read_pull_request_guide: [{ keys: PR }],
  write_pull_request_guides: [{ keys: ["environmentId", "pullRequests"] }],
  ci_logs: [{ keys: [...PR, "check", "tailLines"] }],
  ci_rerun: [{ keys: [...PR, "check"] }],
  pull_request_list: [
    { keys: ["environmentId", "host", "repository", "limit", "query", "state", "cursor"] },
  ],
  pull_request_read: [{ keys: [...PR, "cursor", "include"] }],
  pull_request_create: [
    { keys: ["environmentId", "repository", "base", "head", "title", "body", "draft"] },
  ],
  pull_request_update: [{ keys: [...PR, "title", "body", "draft", "base"] }],
  pull_request_respond: [{ keys: [...PR, "body", "commentId"] }],
  pull_request_review: [{ keys: [...PR, "body", "event", "comments"] }],
  pull_request_merge: [{ keys: [...PR, "method", "headSha"] }],
  preview_status: [{ keys: ["tabId"] }],
  preview_snapshot: [{ keys: ["tabId", "includeImage", "save"] }],
  preview_open: [
    { keys: ["url", "target", "open", "show", "profileId", "reuseExistingTab", "tabId"] },
  ],
  preview_navigate: [{ keys: ["url", "target", "tabId", "readiness", "timeoutMs"] }],
  device_list: [{ keys: [] }],
};

const isShort = (value) =>
  typeof value === "string" && !value.includes("\n") && [...value].length <= SHORT_TEXT_CHARACTERS;

const keyProblems = (where, input, keys, short) => {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return [`${where} is no object`];
  const problems = [];
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (!keys.includes(key))
      problems.push(`${where} carries "${key}", which the gate does not read`);
    else if (short.includes(key) && !isShort(value))
      problems.push(
        `${where}'s "${key}" is one line of at most ${SHORT_TEXT_CHARACTERS} characters`,
      );
  }
  return problems;
};

/** Each way a start's or a message's input departs from its tool's keys. */
export function inputProblems(tool, input) {
  const { keys, short } = STARTS[tool] ?? MESSAGES[tool];
  const problems = keyProblems("the call", input, keys, short);
  if (tool === `${T3}create_threads` && Array.isArray(input?.threads))
    input.threads.forEach((thread, index) =>
      problems.push(...keyProblems(`thread ${index + 1}`, thread, THREAD_KEYS, ["title"])),
    );
  return problems;
}

const admits = (form, input, sender) =>
  keyProblems("", input, form.keys, form.short ?? []).length === 0 &&
  (form.own ?? []).every((key) => input[key] === undefined || input[key] === sender) &&
  (form.actions === undefined || form.actions.includes(input.action)) &&
  Object.entries(form.fixed ?? {}).every(([key, value]) => input[key] === value);

/**
 * How `ROWS` takes a call of `tool` with `input` from thread `sender`: `undefined` when no form admits it; otherwise
 * `{ rulings }`, the texts that must each be a ruling for the call's thread (none for most forms).
 */
export function rowOf(tool, input, sender) {
  if (!tool.startsWith(T3)) return undefined;
  const name = tool.slice(T3.length);
  if (!Object.hasOwn(ROWS, name)) return undefined;
  const form = ROWS[name].find((each) => admits(each, input, sender));
  if (form === undefined) return undefined;
  if (form.rulings === undefined || input[form.rulings] === undefined) return { rulings: [] };
  const value = input[form.rulings];
  const texts = typeof value === "object" && value !== null ? Object.values(value) : [value];
  return { rulings: texts };
}
