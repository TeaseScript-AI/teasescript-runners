import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";

import {
  DRAFT_PREFIX,
  forgeFromEnvironment,
  forgeList,
  forgeRequest,
  ForgeError,
  openMilestone,
  redactingOutput,
} from "./forge.mjs";
import { textRefusal, titleRefusals } from "./issue-text.mjs";
import { AREA_PREFIX } from "./label-list.mjs";

// (so that one run's uploads, each a request, stay bounded: #5685)
const MAX_ATTACHMENTS = 10;
// A comment's place for an attachment's address: "](attach:NAME)", a Markdown link's or picture's target; text that
// only quotes "(attach:NAME)" is no place.
const ATTACH_PLACE = /\]\(attach:([^()\s]+)\)/gu;
// A checklist's box: a list item's marker, its brackets with the mark, and its text.
const BOX = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]\s+([^\r\n]*)/u;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s/u;
const FENCE = /^\s*(`{3,}|~{3,})(.*)/u;

// The one way an agent comments on, replaces the body or a comment of, labels, puts on a milestone, closes or reopens
// an issue or pull request, attaches files to one (a screen's picture, uploaded to the forge's attachments of that issue
// or pull request and shown from there), and retitles an issue, never a pull request
// (docs/DEVELOPMENT-WORKFLOW.md#issue-sizing).
const USAGE = `usage:
  node tools/issues/write-issue.mjs '#N' [--title TITLE] [--comment-file FILE|- [--id COMMENT]]
    [--body-file FILE|- | [--tick TEXT]... [--untick TEXT]... [--id COMMENT]]
    [--add-label NAME]... [--remove-label NAME]... [--milestone TITLE] [--attach FILE]...
    [--close [--reason TEXT] | --reopen] [--dry-run]

#N              the issue or pull request, as "#N" (quoted, or the shell reads a comment) or "N"
--title         an issue's new title, refused with a prefix as create-issue.mjs refuses one; a pull request's
                title goes through pull-request.mjs edit
--comment-file  a comment to add, "-" for standard input
--body-file     the new body, replacing the whole old one, "-" for standard input
--tick          tick the box of the body's checklist whose line holds TEXT, or whose whole text is TEXT, and leave
                the rest of the body as it is; refused, naming the boxes, where none or more than one does, or it is
                ticked already; repeatable
--untick        the same, taking the tick off
--id            a comment on #N, by its id or address: --tick and --untick mean its boxes, not the body's; --comment-file
                replaces its text, if your account wrote it, and reads it back (the old text stays under "edited" on its
                page). Not a review: the tools would go on reading its old text
--add-label     a forge label to put on it, by name, refused where it carries it already or would then carry two
                area labels; repeatable
--remove-label  a label to take off it, by name, refused where it does not carry it; repeatable; removals are
                written before additions
--milestone     the exact title of an open milestone to put it on, in place of the one it is on; refused where it
                is on that one already
--attach        a file to upload to its attachments under the file's name, its address printed; repeatable, at
                most ${MAX_ATTACHMENTS}, names distinct. The comment (or --reason) shows one where a link or picture
                targets "attach:NAME", as in "![The Clear dialog](attach:clear.png)"; the others are appended to
                it as pictures
--close         close it; --reason is a one-line comment written just before (Forgejo keeps no close reason)
--reopen        reopen it, but a pull request only as a draft, its title read again just before the reopen: reopening
                one whose title is no draft starts its check, which pull-request.mjs rerun does in the CI turn, and
                ready for a draft
--dry-run       print what would be sent; write nothing

At least one action. Given together, they run in this order: the title, the body, the labels, the milestone, the
attachments, the comment, the state. A long text goes through a quoted heredoc, so that the shell leaves backticks
and $ alone:
  … --body-file - <<'EOF'
  ### Goal
  Keep \`$PATH\` and "quotes" as they are.
  EOF

The forge is FORGEJO_SERVER_URL and FORGEJO_REPOSITORY (by default the temporary Forgejo's repository). Prints one
line per write; on a refusal every reason and exit status 2; on a forge error what was written before it and exit
status 1.
`;

const OPTIONS = {
  title: { type: "string" },
  "comment-file": { type: "string" },
  "body-file": { type: "string" },
  tick: { type: "string", multiple: true, default: [] },
  untick: { type: "string", multiple: true, default: [] },
  id: { type: "string", multiple: true, default: [] },
  "add-label": { type: "string", multiple: true, default: [] },
  "remove-label": { type: "string", multiple: true, default: [] },
  milestone: { type: "string" },
  attach: { type: "string", multiple: true, default: [] },
  close: { type: "boolean", default: false },
  reason: { type: "string" },
  reopen: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  help: { type: "boolean", default: false },
};

/**
 * The boxes of the checklists in `lines`, each `{ index, at, ticked, text }`, `at` its mark's column. A box in a code
 * block is none: a fenced one, or a line indented by four or more where no list is open.
 */
function boxesOf(lines) {
  const boxes = [];
  let fence;
  let list = false;
  for (const [index, line] of lines.entries()) {
    const [, mark, rest] = FENCE.exec(line) ?? [];
    if (fence !== undefined) {
      if (mark?.startsWith(fence) && rest.trim() === "") fence = undefined;
      continue;
    }
    if (mark !== undefined) {
      fence = mark;
      continue;
    }
    const indented = /^(?: {4}| {0,3}\t)/u.test(line);
    if (ITEM.test(line) && (list || !indented)) list = true;
    else if (/^\S/u.test(line)) list = false;
    const [, before, tick, text] = (list && BOX.exec(line)) || [];
    if (text !== undefined)
      boxes.push({ index, at: before.length, ticked: tick !== " ", text: text.trim() });
  }
  return boxes;
}

/**
 * `body`, `what`'s text, with the box each of `marks` (`{ text, ticked }`) names ticked or not, as USAGE says; or
 * `refusals`, one per mark that names no box, several, one another mark names, or one that stands so already.
 */
function marked(body, marks, what) {
  // (each line with its own end)
  const lines = body.split(/(?<=\n|\r(?!\n))/u);
  const boxes = boxesOf(lines);
  const list = (some) => some.map((box) => `\n  [${box.ticked ? "x" : " "}] ${box.text}`).join("");
  const refusals = [];
  const taken = new Set();
  for (const { text, ticked } of marks) {
    const wanted = text.trim();
    const whole = boxes.filter((box) => box.text === wanted);
    const found = whole.length > 0 ? whole : boxes.filter((box) => box.text.includes(wanted));
    const [box] = found;
    const refuse = (why) => refusals.push(`${ticked ? "--tick" : "--untick"} "${wanted}": ${why}`);
    if (wanted === "") refuse("give text of the box's line");
    else if (boxes.length === 0) refuse(`the ${what} has no box`);
    else if (box === undefined) refuse(`no box holds that text; the boxes:${list(boxes)}`);
    else if (found.length > 1)
      refuse(`${found.length} boxes hold that text; give more of one:${list(found)}`);
    else if (taken.has(box)) refuse(`another mark names that box too:${list(found)}`);
    else if (box.ticked === ticked)
      refuse(`that box is ${ticked ? "ticked" : "not ticked"} already`);
    else {
      taken.add(box);
      const line = lines[box.index];
      lines[box.index] = line.slice(0, box.at) + (ticked ? "x" : " ") + line.slice(box.at + 1);
    }
  }
  return { body: lines.join(""), refusals };
}

/**
 * Runs the tool; returns its exit status. `readText(path)` reads a text file ("-": standard input), `readBytes(path)` a
 * file to attach.
 */
export async function run({ argv, env, fetch, stdout: out, stderr: errors, readText, readBytes }) {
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

  const refusals = [];
  const number = positionals.length === 1 ? /^#?([1-9]\d*)$/u.exec(positionals[0])?.[1] : undefined;
  if (number === undefined)
    refusals.push(
      `give one number as "#N" or "N"; got ${positionals.map((p) => `"${p}"`).join(", ") || "none"}`,
    );
  const commentFile = values["comment-file"];
  const bodyFile = values["body-file"];
  const title = values.title?.trim();
  const adds = [...new Set(values["add-label"])];
  const removes = [...new Set(values["remove-label"])];
  const marks = [
    ...values.tick.map((text) => ({ text, ticked: true })),
    ...values.untick.map((text) => ({ text, ticked: false })),
  ];
  if (
    title === undefined &&
    commentFile === undefined &&
    bodyFile === undefined &&
    marks.length === 0 &&
    adds.length === 0 &&
    removes.length === 0 &&
    values.milestone === undefined &&
    values.attach.length === 0 &&
    !values.close &&
    !values.reopen
  )
    refusals.push(
      "no action: give --title, --comment-file, --body-file, --tick, --untick, --add-label, --remove-label, " +
        "--milestone, --attach, --close or --reopen",
    );
  if (bodyFile !== undefined && marks.length > 0)
    refusals.push("--body-file replaces the whole body: tick its boxes in the file");
  const commentId = /^(?:\S+#issuecomment-)?([1-9]\d*)$/u.exec(values.id[0] ?? "")?.[1];
  if (values.id.length > 1) refusals.push("--id: a call means one comment: a call for each");
  const replaces = values.id.length > 0 && commentFile !== undefined;
  if (values.id.length > 0 && marks.length === 0 && !replaces)
    refusals.push("--id goes with --comment-file, --tick or --untick");
  if (replaces && marks.length > 0)
    refusals.push("--comment-file replaces the whole text of --id: tick its boxes in the file");
  if (values.id.length > 0 && commentId === undefined)
    refusals.push(`--id takes a comment's id or its address; got "${values.id[0]}"`);
  if (values.title !== undefined)
    refusals.push(...titleRefusals(values.title).map((why) => `--title: ${why}`));
  for (const name of adds.filter((each) => removes.includes(each)))
    refusals.push(`"${name}" is both added and removed`);
  if (values.close && values.reopen) refusals.push("--close and --reopen exclude each other");
  if (values.reason !== undefined) {
    if (!values.close) refusals.push("--reason goes with --close");
    if (commentFile !== undefined)
      refusals.push("--reason and --comment-file are both a comment: give the reason in the file");
    if (values.reason.trim() === "" || /[\r\n]/u.test(values.reason))
      refusals.push("--reason is one non-empty line; a longer one goes through --comment-file");
  }
  if (commentFile === "-" && bodyFile === "-")
    refusals.push("standard input holds one text: give the comment or the body as a file");
  const texts = {};
  for (const [name, path] of [
    ["comment-file", commentFile],
    ["body-file", bodyFile],
  ]) {
    if (path === undefined) continue;
    try {
      texts[name] = readText(path);
    } catch (error) {
      refusals.push(`--${name}: ${error.message}`);
      continue;
    }
    const refusal = textRefusal(texts[name]);
    if (refusal !== undefined) refusals.push(`--${name}: ${refusal}`);
  }
  if (values.attach.length > MAX_ATTACHMENTS)
    refusals.push(`--attach: ${values.attach.length} files, at most ${MAX_ATTACHMENTS}`);
  const attachments = [];
  for (const path of values.attach) {
    const name = basename(path);
    if (attachments.some((each) => each.name === name))
      refusals.push(`--attach: two files are named "${name}"`);
    let bytes;
    try {
      bytes = readBytes(path);
    } catch (error) {
      refusals.push(`--attach: ${error.message}`);
      continue;
    }
    if (bytes.length === 0) refusals.push(`--attach: ${path} is empty`);
    attachments.push({ name, bytes });
  }
  // (the text the comment is made of, --reason's too; without --attach none is read, so a comment that shows the form
  // goes as it is)
  const placed =
    attachments.length === 0
      ? []
      : [...(texts["comment-file"] ?? values.reason ?? "").matchAll(ATTACH_PLACE)].map(
          (match) => match[1],
        );
  for (const name of new Set(placed.filter((each) => !attachments.some((a) => a.name === each))))
    refusals.push(`the comment targets "attach:${name}", but no --attach file is named "${name}"`);
  if (refusals.length > 0) {
    stderr.write(`${refusals.join("\n")}\n`);
    return 2;
  }
  // The comment with each attachment's address from `address(name)`: in its places, the others appended as pictures.
  const commentWith = (address) => {
    const text = texts["comment-file"] ?? values.reason;
    if (text === undefined) return undefined;
    const rest = attachments
      .filter(({ name }) => !placed.includes(name))
      .map(({ name }) => `![${name}](${address(name)})`);
    const filled =
      attachments.length === 0
        ? text
        : text.replace(ATTACH_PLACE, (_, name) => `](${address(name)})`);
    return rest.length === 0 ? filled : `${filled.replace(/\n*$/u, "")}\n\n${rest.join("\n")}\n`;
  };
  const state = values.close ? "closed" : values.reopen ? "open" : undefined;

  let forge;
  try {
    forge = forgeFromEnvironment(env);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  try {
    const item = (await forgeRequest(forge, fetch, "GET", `/issues/${number}`)).data;
    const pull = Boolean(item.pull_request);
    const kind = pull ? "pull request" : "issue";
    if (title !== undefined && pull) {
      stderr.write(
        `#${number} is a pull request: set its title with ` +
          `node tools/issues/pull-request.mjs edit '#${number}' --title TITLE\n`,
      );
      return 2;
    }
    if (state !== undefined && item.state === state) {
      stderr.write(`#${number} is already ${state}: ${item.title}\n`);
      return 2;
    }
    if (state !== undefined && item.pull_request?.merged) {
      stderr.write(`#${number} is merged and cannot be reopened: ${item.title}\n`);
      return 2;
    }
    const noDraft = (title) =>
      state === "open" && pull && !DRAFT_PREFIX.test(title ?? "")
        ? `#${number}'s title is no draft, so reopening it starts its check: run ` +
          `node tools/issues/pull-request.mjs rerun '#${number}' --by NAME, which waits for it in the CI turn\n`
        : undefined;
    if (noDraft(item.title) !== undefined) {
      stderr.write(noDraft(item.title));
      return 2;
    }
    const carried = new Map((item.labels ?? []).map((label) => [label.name, label.id]));
    const itemRefusals = [
      ...adds
        .filter((name) => carried.has(name))
        .map((name) => `#${number} carries "${name}" already`),
      ...removes
        .filter((name) => !carried.has(name))
        .map((name) => `#${number} does not carry "${name}"`),
    ];
    const known =
      adds.length === 0
        ? new Map()
        : new Map(
            (await forgeList(forge, fetch, "/labels")).map((label) => [label.name, label.id]),
          );
    itemRefusals.push(
      ...adds
        .filter((name) => !known.has(name))
        .map((name) => `"${name}" is no label on the forge`),
    );
    // (what it carries once the labels are written, checked for any addition)
    const areas = [...new Set([...carried.keys(), ...adds])].filter(
      (name) => name.startsWith(AREA_PREFIX) && !removes.includes(name),
    );
    if (adds.length > 0 && areas.length > 1)
      itemRefusals.push(`#${number} would carry two area labels: ${areas.join(", ")}`);
    const before = item.milestone?.title;
    let milestone;
    if (values.milestone !== undefined) {
      const found = await openMilestone(forge, fetch, values.milestone);
      milestone = found.milestone;
      if (found.refusal !== undefined) itemRefusals.push(found.refusal);
      else if (milestone.id === item.milestone?.id)
        itemRefusals.push(`#${number} is on the milestone "${before}" already`);
    }
    if (itemRefusals.length > 0) {
      stderr.write(`${itemRefusals.join("\n")}\n`);
      return 2;
    }
    let comment;
    if (commentId !== undefined) {
      ({ data: comment } = await forgeRequest(
        forge,
        fetch,
        "GET",
        `/issues/comments/${commentId}`,
      ));
      // (a review's address answers with nothing)
      const on = /\/(?:issues|pulls)\/(\d+)#issuecomment-/u.exec(comment?.html_url ?? "")?.[1];
      if (on !== number) {
        stderr.write(
          `--id ${commentId} is ${on === undefined ? "no comment whose text can be written (a review?)" : `a comment on #${on}, not on #${number}`}\n`,
        );
        return 2;
      }
      // (the forge lets the repository's owner write over anyone's)
      if (replaces) {
        const { data: own } = await forgeRequest(forge, fetch, "GET", "/user", undefined, "");
        if (comment.user?.login !== own.login) {
          stderr.write(
            `--id ${commentId} is ${comment.user?.login}'s comment, not ${own.login}'s\n`,
          );
          return 2;
        }
      }
    }
    const ticked =
      marks.length === 0
        ? undefined
        : marked((comment ?? item).body ?? "", marks, comment === undefined ? "body" : "comment");
    if (ticked?.refusals.length > 0) {
      stderr.write(`${ticked.refusals.join("\n")}\n`);
      return 2;
    }
    // A pull request's body and state change through Forgejo's pull-request endpoint.
    const edit = `/${pull ? "pulls" : "issues"}/${number}`;
    const shownText = (text) => `:\n${text.endsWith("\n") ? text : `${text}\n`}`;
    // Each write: method, path, request body (or a function that makes it once the writes before it are done), its
    // line once done, and what a dry run shows after the path.
    const writes = [];
    if (title !== undefined)
      writes.push([
        "PATCH",
        edit,
        { title },
        () => `title: "${item.title}" -> "${title}"`,
        `: title ${title}\n`,
      ]);
    if (bodyFile !== undefined)
      writes.push([
        "PATCH",
        edit,
        { body: texts["body-file"] },
        () => "body replaced",
        shownText(texts["body-file"]),
      ]);
    if (ticked !== undefined) {
      const said = marks.map(
        (mark) => `${mark.ticked ? "ticked" : "unticked"} "${mark.text.trim()}"`,
      );
      writes.push([
        "PATCH",
        comment === undefined ? edit : `/issues/comments/${commentId}`,
        { body: ticked.body },
        () => `${said.join(", ")}${comment === undefined ? "" : ` in ${comment.html_url}`}`,
        `: ${said.join(", ")}\n`,
      ]);
    }
    // (a pull request's labels too go through the issue's endpoint; removals first, so that a failed write leaves no
    // second area label)
    for (const name of removes)
      writes.push([
        "DELETE",
        `/issues/${number}/labels/${carried.get(name)}`,
        undefined,
        () => `label removed: ${name}`,
        `: remove ${name}\n`,
      ]);
    if (adds.length > 0)
      writes.push([
        "POST",
        `/issues/${number}/labels`,
        { labels: adds.map((name) => known.get(name)) },
        () => `labels added: ${adds.join(", ")}`,
        `: add ${adds.join(", ")}\n`,
      ]);
    if (milestone !== undefined)
      writes.push([
        "PATCH",
        edit,
        { milestone: milestone.id },
        () => `milestone: ${before === undefined ? "none" : `"${before}"`} -> "${milestone.title}"`,
        `: milestone ${milestone.title}\n`,
      ]);
    // (each address as the forge gives it, for the comment)
    const addresses = new Map();
    for (const { name, bytes } of attachments) {
      const form = new FormData();
      form.append("attachment", new Blob([bytes]), name);
      writes.push([
        "POST",
        `/issues/${number}/assets?name=${encodeURIComponent(name)}`,
        form,
        (data) => {
          const address = data?.browser_download_url;
          if (typeof address !== "string" || address === "")
            throw new ForgeError(
              `POST /issues/${number}/assets: the forge gave ${name} no address`,
            );
          addresses.set(name, address);
          return `attached ${name}: ${address}`;
        },
        `: ${name} (${bytes.length} bytes)\n`,
      ]);
    }
    if (commentWith(() => "") !== undefined)
      writes.push([
        replaces ? "PATCH" : "POST",
        replaces ? `/issues/comments/${commentId}` : `/issues/${number}/comments`,
        () => ({ body: commentWith((name) => addresses.get(name)) }),
        async (data) => {
          if (!replaces) return `comment ${data?.html_url ?? ""}`.trim();
          const path = `/issues/comments/${commentId}`;
          const now = (await forgeRequest(forge, fetch, "GET", path)).data;
          if (now?.body !== commentWith((name) => addresses.get(name)))
            throw new ForgeError(`PATCH ${path}: read back, the comment holds another text`);
          return `comment replaced and read back: ${comment.html_url} (the old text: under "edited" there)`;
        },
        shownText(commentWith((name) => `<the address of ${name}>`)),
      ]);
    if (state !== undefined)
      writes.push([
        "PATCH",
        edit,
        { state },
        () => (state === "open" ? "reopened" : "closed"),
        `: state ${state}\n`,
      ]);

    if (values["dry-run"]) {
      stdout.write(`#${number} ${kind} (${item.state}): ${item.title}\n`);
      for (const [method, path, , , shown] of writes) stdout.write(`\n${method} ${path}${shown}`);
      return 0;
    }
    for (const [method, path, payload, done] of writes) {
      const body = typeof payload === "function" ? payload() : payload;
      // (ready may have made it no draft since it was read)
      if (body?.state === "open" && pull) {
        const now = (await forgeRequest(forge, fetch, "GET", `/issues/${number}`)).data;
        if (noDraft(now.title) !== undefined) {
          stderr.write(`#${number} stays closed: ${noDraft(now.title)}`);
          return 2;
        }
      }
      const { data } = await forgeRequest(forge, fetch, method, path, body);
      stdout.write(`#${number} ${await done(data)}\n`);
    }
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
    readText: (path) => readFileSync(path === "-" ? 0 : path, "utf8"),
    readBytes: (path) => readFileSync(path),
  });
