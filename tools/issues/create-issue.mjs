import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import {
  forgeFromEnvironment,
  forgeList,
  forgeRequest,
  ForgeError,
  redactingOutput,
  repositoryUrl,
} from "./forge.mjs";
import { issueBody, titleRefusals } from "./issue-text.mjs";
import { AREA_PREFIX, readLabelList } from "./label-list.mjs";

// The one way an agent creates an issue (docs/DEVELOPMENT-WORKFLOW.md#issue-sizing).
const FRICTION = "friction";
// The kind labels, one per issue form; the chosen form's `labels:` is what puts one on an issue.
const KINDS = ["bug", "feature", "task", "decision"];
// Who can meet the problem (owner, 2026-11-24). At filing only `nobody` adds `spare capacity`; a problem a player or
// creator meets never has it (owner, 2026-11-22, 2026-11-24, docs/DEVELOPMENT-WORKFLOW.md#issue-sizing).
const MET_BY = ["player", "creator", "builder", "nobody"];
const MET_BY_MEANING =
  "player or creator (a product defect in a case a creator can write), builder (a tool or test problem builders " +
  "meet) or nobody (only a test, a check or a tool is weaker than it should be)";
const SPARE = "spare capacity";
const TOOLING = `${AREA_PREFIX}tooling`;
const USAGE = `usage:
  node tools/issues/create-issue.mjs --form bug|feature|task|decision --area AREA \\
    --met-by player|creator|builder|nobody --title TITLE --filed-by NAME --body-file FILE|- [--label LABEL]...
    [--milestone TITLE] [--friction CLASS --files PATHS] [--dry-run]

--form       one of the issue forms in .github/ISSUE_TEMPLATE/, by file name without .yml, as "task"; the issue
             gets its labels, among them its kind label (bug, feature, task or decision)
--area       the one area label, as "runtime" or "area:runtime"
--met-by     who can meet the problem: player or creator, a product defect in a case a creator can write (never
             ${SPARE}); builder, a tool or test problem builders meet; nobody, only a test, a check or a tool is
             weaker than it should be: adds the ${SPARE} label, and is refused for area tooling
--title      no prefix ("V2 compiler: …", "[Docs] …"): the problem or the goal in plain words, as a reader meets it
--filed-by   who wrote it, for the closing "Filed by:" line, e.g. "orchestrator 2 (runtime)"; the tool writes that
             line, so the body has none
--body-file  the body, "-" for standard input: sections that each open with "### <heading>", a heading of the form
             (or its field id); they are written in the form's order, and empty ones are left out. Pictures go on
             afterwards: node tools/issues/write-issue.mjs '#N' --attach FILE
--label      another label from .github/labels.json, not an area or kind label; repeatable; not ${SPARE},
             which only --met-by nobody adds at filing
--milestone  the exact title of an open milestone
--friction   a friction issue's class, with --files the files or folders it concerns: the issue gets the
--files      friction label and the first lines "Friction class: CLASS" and "Files: PATHS" (docs/FRICTION.md)
--dry-run    print what would be sent; write nothing

A long body goes through a quoted heredoc, so that the shell leaves backticks and $ alone:
  … --body-file - <<'EOF'
  ### What happened
  …
  EOF

The forge is FORGEJO_SERVER_URL and FORGEJO_REPOSITORY (by default the temporary Forgejo's repository). Prints
"#<number> <address>" after creating; on a refusal every reason and exit status 2; on a forge error exit status 1.
`;

const OPTIONS = {
  form: { type: "string" },
  area: { type: "string", multiple: true },
  "met-by": { type: "string" },
  title: { type: "string" },
  "filed-by": { type: "string" },
  "body-file": { type: "string" },
  label: { type: "string", multiple: true, default: [] },
  milestone: { type: "string" },
  friction: { type: "string" },
  files: { type: "string" },
  "dry-run": { type: "boolean", default: false },
  help: { type: "boolean", default: false },
};

/**
 * Runs the tool; returns its exit status. `readBody(path)` reads the body file ("-": standard input); `labelFile` is the
 * label list, `.github/labels.json` when undefined.
 */
export async function run({ argv, env, fetch, stdout: out, stderr: errors, readBody, labelFile }) {
  const stdout = redactingOutput(out, env);
  const stderr = redactingOutput(errors, env);
  let labelList;
  try {
    labelList = readLabelList(labelFile);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: OPTIONS,
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    stderr.write(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    stdout.write(USAGE);
    return 0;
  }
  const missing = ["form", "area", "met-by", "title", "filed-by", "body-file"].filter(
    (name) => values[name] === undefined,
  );
  if (missing.length > 0) {
    stderr.write(`missing: ${missing.map((name) => `--${name}`).join(", ")}\n${USAGE}`);
    return 2;
  }

  const refusals = titleRefusals(values.title);
  const listed = new Set(labelList.map((label) => label.name));
  const areas = values.area.map((area) =>
    area.startsWith(AREA_PREFIX) ? area : `${AREA_PREFIX}${area}`,
  );
  if (areas.length > 1)
    refusals.push(`more than one area: ${areas.join(", ")}; an issue has one area label`);
  for (const area of areas)
    if (!listed.has(area)) {
      const known = [...listed].filter((name) => name.startsWith(AREA_PREFIX));
      refusals.push(`"${area}" is no area label; the areas: ${known.join(", ")}`);
    }
  const metBy = values["met-by"];
  if (!MET_BY.includes(metBy))
    refusals.push(
      `--met-by "${metBy}" is not one of ${MET_BY.join(", ")}: who can meet the problem: ${MET_BY_MEANING}`,
    );
  const nobody = metBy === "nobody";
  if (nobody && areas.includes(TOOLING))
    refusals.push(
      "--met-by nobody with area:tooling: a tool problem no builder meets is not filed, it is closed " +
        "(owner's rule, docs/DEVELOPMENT-WORKFLOW.md#issue-sizing)",
    );
  for (const label of values.label) {
    if (label.startsWith(AREA_PREFIX))
      refusals.push(`"${label}" is an area label: give it as --area`);
    else if (KINDS.includes(label)) refusals.push(`"${label}" is a kind label: the form sets it`);
    else if (label === SPARE && !nobody)
      refusals.push(
        `"${SPARE}" is set at filing only by --met-by nobody, and never on a problem a player or creator meets ` +
          "(docs/DEVELOPMENT-WORKFLOW.md#issue-sizing)",
      );
    else if (!listed.has(label)) refusals.push(`"${label}" is not in .github/labels.json`);
  }
  // docs/FRICTION.md: a friction issue's body starts with these two lines.
  const friction = values.friction !== undefined || values.files !== undefined;
  const oneLine = (value) => value !== undefined && value.trim() !== "" && !/[\r\n]/u.test(value);
  if (friction && !(oneLine(values.friction) && oneLine(values.files)))
    refusals.push("--friction and --files go together, each one non-empty line");
  const firstLines = friction
    ? `Friction class: ${values.friction?.trim()}\nFiles: ${values.files?.trim()}\n\n`
    : "";
  let text;
  try {
    text = readBody(values["body-file"]);
  } catch (error) {
    stderr.write(`--body-file: ${error.message}\n`);
    return 2;
  }

  let forge;
  try {
    forge = forgeFromEnvironment(env);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  try {
    const forms = (await forgeRequest(forge, fetch, "GET", "/issue_templates")).data;
    const formName = (form) => form.file_name.replace(/^.*\//u, "").replace(/\.ya?ml$/u, "");
    const form = forms.find(
      (candidate) => formName(candidate) === values.form.replace(/\.ya?ml$/u, ""),
    );
    let body = "";
    let formLabels = [];
    if (form === undefined)
      refusals.push(`no form "${values.form}"; the forms: ${forms.map(formName).join(", ")}`);
    else {
      const result = issueBody(form, text, values["filed-by"]);
      refusals.push(...result.refusals);
      body = firstLines + result.body;
      formLabels = form.labels ?? [];
    }

    const names = [
      ...new Set([
        ...formLabels,
        ...areas,
        ...values.label,
        ...(friction ? [FRICTION] : []),
        ...(nobody ? [SPARE] : []),
      ]),
    ];
    // A friction label from --label or from the form needs the lines docs/FRICTION.md asks for.
    if (names.includes(FRICTION) && !friction)
      refusals.push("give a friction issue as --friction and --files");
    const forgeLabels = new Map(
      (await forgeList(forge, fetch, "/labels")).map((label) => [label.name, label.id]),
    );
    for (const name of names)
      if (!forgeLabels.has(name) && (listed.has(name) || formLabels.includes(name)))
        refusals.push(`the forge has no label "${name}"`);

    let milestone;
    if (values.milestone !== undefined) {
      const open = await forgeList(forge, fetch, "/milestones?state=open");
      milestone = open.find((candidate) => candidate.title === values.milestone);
      if (milestone === undefined)
        refusals.push(
          `no open milestone "${values.milestone}"; the open ones: ${open.map((m) => `"${m.title}"`).join(", ")}`,
        );
    }

    if (refusals.length > 0) {
      stderr.write(`${refusals.join("\n")}\n`);
      return 2;
    }
    const title = values.title.trim();
    if (values["dry-run"]) {
      stdout.write(
        `title: ${title}\nlabels: ${names.join(", ")}\nmilestone: ${milestone?.title ?? "none"}\n\n${body}\n`,
      );
      return 0;
    }
    const request = { title, body, labels: names.map((name) => forgeLabels.get(name)) };
    if (milestone !== undefined) request.milestone = milestone.id;
    const created = (await forgeRequest(forge, fetch, "POST", "/issues", request)).data;
    stdout.write(
      `#${created.number} ${created.html_url ?? `${repositoryUrl(forge)}/issues/${created.number}`}\n`,
    );
    return 0;
  } catch (error) {
    stderr.write(`${error instanceof ForgeError ? error.message : error.stack}\n`);
    return 1;
  }
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    fetch: globalThis.fetch,
    stdout: process.stdout,
    stderr: process.stderr,
    readBody: (path) => readFileSync(path === "-" ? 0 : path, "utf8"),
  });
