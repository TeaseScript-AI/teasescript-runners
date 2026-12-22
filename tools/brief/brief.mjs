// A start brief's fields and its one text: `check` refuses fields outside the closed set and limits of
// `docs/agents/start-fields.json`, `render` writes the text, `parse` reads a text back into fields, and `admit` takes a
// text only when it is the rendering of fields that pass every check and whose addresses resolve. Nothing in the text
// stands outside a field, and no field takes free text but the task and a settled entry's short line.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CONFIG_PATH = "docs/agents/start-fields.json";
const HEADER = `Brief rendered by tools/brief/render.mjs; its fields and limits: ${CONFIG_PATH}.`;
const FIELDS = [
  "role",
  "item",
  "branch",
  "base",
  "task",
  "inScope",
  "outOfScope",
  "settled",
  "deliver",
  "evidence",
  "queueOwner",
];
const LABEL = {
  role: "Role:",
  item: "Issue or pull request:",
  branch: "Branch:",
  task: "Task:",
  inScope: "In scope:",
  outOfScope: "Out of scope:",
  settled: "Settled:",
  deliver: "Deliver:",
  evidence: "Evidence folder:",
  queueOwner: "Queue owner:",
};
const LABELS = Object.values(LABEL);
const BRANCH = /^(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9][A-Za-z0-9._/-]{0,99}(?<![/.])$/u;
const SHA = /^[0-9a-f]{40}$/u;
const SCOPE_PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._*-][A-Za-z0-9._*/-]{0,199}$/u;
// The evidence folder's part below its root: a scope path's characters and segments, no `*`.
const EVIDENCE_BELOW_ROOT =
  /^(?!.*\/\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._-][A-Za-z0-9._/-]{0,199}$/u;
const QUEUE_OWNER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/u;
// A forge comment, its item's number in its own path; or an accepted decision record.
export const COMMENT =
  /^https?:\/\/[^\s()]+\/(?:issues|pulls)\/([1-9][0-9]*)#issuecomment-([1-9][0-9]*)$/u;
// An issue or pull request, by its own address.
export const ITEM = /^https?:\/\/[^\s()]+\/(?:issues|pulls)\/([1-9][0-9]*)$/u;
export const DECISION = /^docs\/decisions\/[0-9]{4}-[a-z0-9-]+\.md$/u;
// The closed set of entry texts an item's address settles: facts its existence on the forge shows, never a ruling.
const ITEM_FACTS = [(number) => `Filed as #${number}`];
export const SETTLES =
  "a ruling is settled by a forge comment's own address or an accepted docs/decisions/ record; an entry whose text" +
  ' is exactly "Filed as #N", by the own address of issue or pull request N of this repository';
// Any control character but a line feed, and a line or paragraph separator.
export const CONTROL = /(?!\n)[\p{Cc}\u2028\u2029]/u;
export const characters = (text) => [...text].length;
const withoutFinalLineFeeds = (text) => text.replace(/\n+$/u, "");
// `path` with a leading `~/` read as the folder `home`, its text otherwise kept: no segment is resolved away.
const inHome = (path, home) =>
  path.startsWith("~/") ? `${home.replace(/\/+$/u, "")}/${path.slice(2)}` : path;

/**
 * The configuration at `root`: each entry's `value`, the evidence roots with `~/` read as the home folder, and that
 * folder as `home`.
 */
export function loadConfig(root = ROOT, home = homedir()) {
  const file = JSON.parse(readFileSync(join(root, CONFIG_PATH), "utf8"));
  const config = Object.fromEntries(Object.entries(file).map(([key, entry]) => [key, entry.value]));
  config.evidenceRoots = config.evidenceRoots.map((path) =>
    inHome(path, home).replace(/\/?$/u, "/"),
  );
  config.home = home;
  return config;
}

/** The evidence folder as the brief names it: by its absolute path, a leading `~/` read as the home folder. */
export const evidenceFolder = (evidence, config) => inHome(evidence, config.home);

const problem = (code, detail) => ({ code, detail });

/** Every way `fields` departs from the closed set of fields and the configuration's limits; none, when it passes. */
export function check(fields, config) {
  if (typeof fields !== "object" || fields === null || Array.isArray(fields))
    return [problem("fields", "the fields are no JSON object")];
  const problems = [];
  for (const key of Object.keys(fields))
    if (!FIELDS.includes(key)) problems.push(problem("field-unknown", `"${key}" is no field`));
  for (const key of FIELDS)
    if (!(key in fields)) problems.push(problem("field-missing", `"${key}" is missing`));
  if (problems.length > 0) return problems;
  const { role, item, branch, base, task, deliver, evidence, queueOwner } = fields;
  if (!Object.hasOwn(config.roles, role))
    problems.push(problem("role", `the role is one of: ${Object.keys(config.roles).join(", ")}`));
  if (!Number.isSafeInteger(item) || item < 1)
    problems.push(problem("item", "the issue or pull request is its number"));
  if (typeof branch !== "string" || !BRANCH.test(branch))
    problems.push(problem("branch", "the branch is a branch name"));
  if (typeof base !== "string" || !SHA.test(base))
    problems.push(problem("base", "the base is a full commit SHA"));
  problems.push(...checkTask(task, config));
  for (const key of ["inScope", "outOfScope"])
    problems.push(...checkPaths(key, fields[key], config));
  problems.push(...checkSettled(fields.settled, config));
  if (!config.deliverables.includes(deliver))
    problems.push(
      problem("deliver", `what to deliver is one of: ${config.deliverables.join(", ")}`),
    );
  const folder = typeof evidence === "string" ? evidenceFolder(evidence, config) : "";
  const root = config.evidenceRoots.find((each) => folder.startsWith(each));
  if (root === undefined || !EVIDENCE_BELOW_ROOT.test(folder.slice(root.length)))
    problems.push(
      problem(
        "evidence",
        `the evidence folder is a folder below ${config.evidenceRoots.join(" or ")}, "~/" for the home folder`,
      ),
    );
  if (typeof queueOwner !== "string" || !QUEUE_OWNER.test(queueOwner))
    problems.push(problem("queue-owner", "the queue owner is one `--owner` name"));
  return problems;
}

function checkTask(task, config) {
  if (typeof task !== "string" || task.trim() === "")
    return [problem("task-form", "the task is text")];
  const problems = [];
  if (characters(task) > config.taskCharacters)
    problems.push(
      problem(
        "task-length",
        `the task has ${characters(task)} characters, ${config.taskCharacters} at most`,
      ),
    );
  if (task !== task.trim() || CONTROL.test(task))
    problems.push(
      problem("task-form", "the task has no control characters and no space around it"),
    );
  const line = task.split("\n").find((each) => LABELS.some((label) => each.startsWith(label)));
  if (line !== undefined)
    problems.push(problem("task-form", `a task line begins with a field's label: "${line}"`));
  return problems;
}

function checkPaths(key, paths, config) {
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string"))
    return [problem("scope-path", `${key} is a list of paths`)];
  const problems = [];
  if (paths.length > config.scopePaths)
    problems.push(
      problem("scope-count", `${key} has ${paths.length} paths, ${config.scopePaths} at most`),
    );
  for (const path of paths)
    if (!SCOPE_PATH.test(path))
      problems.push(problem("scope-path", `"${path}" is no path in the repository`));
  if (new Set(paths).size !== paths.length)
    problems.push(problem("scope-path", `${key} names a path twice`));
  return problems;
}

function checkSettled(settled, config) {
  if (!Array.isArray(settled)) return [problem("settled-form", "settled is a list of entries")];
  const problems = [];
  if (settled.length > config.settledEntries)
    problems.push(
      problem(
        "settled-count",
        `settled has ${settled.length} entries, ${config.settledEntries} at most`,
      ),
    );
  for (const entry of settled) {
    const keys =
      typeof entry === "object" && entry !== null ? Object.keys(entry).sort().join() : "";
    if (
      keys !== "address,text" ||
      typeof entry.text !== "string" ||
      typeof entry.address !== "string"
    ) {
      problems.push(problem("settled-form", "a settled entry is { text, address }"));
      continue;
    }
    const { text, address } = entry;
    if (text.trim() === "" || text !== text.trim() || text.includes("\n") || CONTROL.test(text))
      problems.push(problem("settled-form", "a settled entry's text is one line"));
    if (characters(text) > config.settledCharacters)
      problems.push(
        problem(
          "settled-length",
          `a settled entry has ${characters(text)} characters, ${config.settledCharacters} at most`,
        ),
      );
    const item = ITEM.exec(address)?.[1];
    if (item !== undefined && !ITEM_FACTS.some((fact) => fact(item) === text))
      problems.push(
        problem("address-form", `"${text}" is no fact an item's address settles: ${SETTLES}`),
      );
    if (item === undefined && !COMMENT.test(address) && !DECISION.test(address))
      problems.push(
        problem(
          "address-form",
          `"${address}" is no forge comment, issue, pull request or decision record: ${SETTLES}`,
        ),
      );
  }
  return problems;
}

const list = (label, items) =>
  items.length === 0 ? [`${label} none`] : [label, ...items.map((each) => `- ${each}`)];

/** The text of fields that `check` passes. */
export function render(fields, config) {
  return [
    HEADER,
    `${LABEL.role} ${fields.role}, ${config.roles[fields.role]}`,
    `${LABEL.item} #${fields.item}`,
    `${LABEL.branch} ${fields.branch}, from ${fields.base}`,
    LABEL.task,
    fields.task,
    ...list(LABEL.inScope, fields.inScope),
    ...list(LABEL.outOfScope, fields.outOfScope),
    ...list(
      LABEL.settled,
      fields.settled.map(({ text, address }) => `${text} (${address})`),
    ),
    `${LABEL.deliver} ${fields.deliver}`,
    `${LABEL.evidence} ${evidenceFolder(fields.evidence, config)}`,
    `${LABEL.queueOwner} ${fields.queueOwner}`,
  ].join("\n");
}

/**
 * `{ fields }`, what a text in `render`'s form holds (line feeds at its end left out), or `{ failure: { line, expected
 * } }` at its first line outside that form. `parse` only reads: `admit` checks and renders the fields again.
 */
export function parse(text) {
  const lines = withoutFinalLineFeeds(text).split("\n");
  let at = 0;
  const fail = (expected) => ({ failure: { line: at + 1, expected } });
  const take = (label) => {
    const line = lines[at];
    if (line === undefined || !line.startsWith(`${label} `)) return undefined;
    at++;
    return line.slice(label.length + 1);
  };
  const takeList = (label) => {
    if (lines[at] === `${label} none`) return (at++, []);
    if (lines[at] !== label) return undefined;
    const items = [];
    for (at++; lines[at]?.startsWith("- "); at++) items.push(lines[at].slice(2));
    return items;
  };
  if (lines[at] !== HEADER) return fail(HEADER);
  at++;
  const fields = {};
  const role = take(LABEL.role);
  if (role === undefined) return fail(LABEL.role);
  fields.role = role.slice(0, role.indexOf(",") === -1 ? role.length : role.indexOf(","));
  const item = take(LABEL.item);
  if (!/^#[1-9][0-9]*$/u.test(item ?? "")) return fail(`${LABEL.item} #<number>`);
  fields.item = Number(item.slice(1));
  const branch = /^(\S+), from (\S+)$/u.exec(take(LABEL.branch) ?? "");
  if (branch === null) return fail(`${LABEL.branch} <branch>, from <base>`);
  [, fields.branch, fields.base] = branch;
  if (lines[at] !== LABEL.task) return fail(LABEL.task);
  const taskStart = ++at;
  while (at < lines.length && !lines[at].startsWith(LABEL.inScope)) at++;
  fields.task = lines.slice(taskStart, at).join("\n");
  for (const key of ["inScope", "outOfScope"]) {
    fields[key] = takeList(LABEL[key]);
    if (fields[key] === undefined) return fail(LABEL[key]);
  }
  const settled = takeList(LABEL.settled);
  if (settled === undefined) return fail(LABEL.settled);
  fields.settled = [];
  for (const entry of settled) {
    const parts = /^(.*) \(([^\s()]+)\)$/u.exec(entry);
    if (parts === null) return fail("- <text> (<address>)");
    fields.settled.push({ text: parts[1], address: parts[2] });
  }
  for (const key of ["deliver", "evidence", "queueOwner"]) {
    fields[key] = take(LABEL[key]);
    if (fields[key] === undefined) return fail(LABEL[key]);
  }
  if (at !== lines.length) return fail("the end of the text");
  return { fields };
}

const firstDifference = (text, rendered) => {
  const [a, b] = [text.split("\n"), rendered.split("\n")];
  const line = a.findIndex((each, index) => each !== b[index]);
  const at = line === -1 ? a.length : line;
  return `line ${at + 1} is "${(a[at] ?? "").slice(0, 80)}", the rendering's "${(b[at] ?? "").slice(0, 80)}"`;
};

/**
 * Every address problem of checked fields: the item must exist on the forge and each settled entry's address resolve
 * through `resolver` ({ item, itemAt, comment, decision }, see `addresses.mjs`). A resolver that cannot answer throws.
 */
export async function resolveFields(fields, resolver) {
  const problems = [];
  if (!(await resolver.item(fields.item)))
    problems.push(
      problem("item-unresolved", `#${fields.item} is no issue or pull request on the forge`),
    );
  for (const { address } of fields.settled) {
    const resolved = DECISION.test(address)
      ? await resolver.decision(address)
      : ITEM.test(address)
        ? await resolver.itemAt(address)
        : (await resolver.comment(address)) !== undefined;
    if (!resolved)
      problems.push(
        problem(
          "address-unresolved",
          `${address} is no forge comment, issue or pull request of this repository, or accepted decision record`,
        ),
      );
  }
  return problems;
}

/**
 * `{ fields, problems }` for a text offered as a brief: problems is empty only when the text, less line feeds at its
 * end, is exactly the rendering of fields that pass `check` and whose addresses resolve.
 */
export async function admit(offered, config, resolver) {
  const text = withoutFinalLineFeeds(offered);
  const parsed = parse(text);
  if (parsed.failure !== undefined) {
    const { line, expected } = parsed.failure;
    return {
      problems: [
        problem(
          "not-rendered",
          `line ${line} is not "${expected.slice(0, 80)}" as render.mjs writes it`,
        ),
      ],
    };
  }
  const { fields } = parsed;
  const problems = check(fields, config);
  if (problems.length > 0) return { fields, problems };
  const rendered = render(fields, config);
  if (rendered !== text)
    return { fields, problems: [problem("not-rendered", firstDifference(text, rendered))] };
  return { fields, problems: await resolveFields(fields, resolver) };
}
