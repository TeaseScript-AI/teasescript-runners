import {
  forgeFromEnvironment,
  forgeList,
  forgeRequest,
  ForgeError,
  redactingOutput,
} from "./forge.mjs";
import { labelChanges, readLabelList } from "./label-list.mjs";

// Makes the forge's labels equal to `.github/labels.json`; the workflow `.forgejo/workflows/labels.yml` runs it.
//
//   node tools/issues/sync-labels.mjs [--dry-run]       (forge from the environment: `forge.mjs`)
//
// By name, it creates a listed label the forge lacks, sets the colour and description of one that differs, and deletes
// a label the list does not name, but only one that no issue or pull request carries. Deleting a label takes it off
// every item at once and deletes the timeline entries that name it (Forgejo 17's `deleteLabel`), so a rename or a typo
// in the list would otherwise strip a label from every item. A carried one stays, and the run exits 1 after the other
// changes, naming it with its count. It prints one line per change; `--dry-run` prints them and writes nothing. A
// malformed list exits 2 before any request.

const RULE = "docs/DEVELOPMENT-WORKFLOW.md#issue-sizing";

/** Runs the tool; returns its exit status. */
export async function run({ argv, env, fetch, stdout: out, stderr: errors, file }) {
  const stdout = redactingOutput(out, env);
  const stderr = redactingOutput(errors, env);
  const extra = argv.filter((arg) => arg !== "--dry-run");
  if (extra.length > 0) {
    stderr.write(`unknown arguments: ${extra.join(" ")}\nusage: sync-labels.mjs [--dry-run]\n`);
    return 2;
  }
  const dryRun = argv.includes("--dry-run");
  let wanted;
  let forge;
  try {
    wanted = readLabelList(file);
    forge = forgeFromEnvironment(env);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  const say = (line) => stdout.write(`${dryRun ? "would have " : ""}${line}\n`);
  try {
    const current = await forgeList(forge, fetch, "/labels");
    const { create, update, extra: unlisted } = labelChanges(wanted, current);
    for (const label of create) {
      if (!dryRun)
        await forgeRequest(forge, fetch, "POST", "/labels", { ...label, color: `#${label.color}` });
      say(`created "${label.name}"`);
    }
    for (const { id, label, changed } of update) {
      if (!dryRun)
        await forgeRequest(forge, fetch, "PATCH", `/labels/${id}`, {
          color: `#${label.color}`,
          description: label.description,
        });
      say(`updated "${label.name}" (${changed.join(", ")})`);
    }
    const kept = [];
    for (const label of unlisted) {
      const { total } = await forgeRequest(
        forge,
        fetch,
        "GET",
        `/issues?state=all&limit=1&labels=${encodeURIComponent(label.name)}`,
      );
      if (total === null)
        throw new ForgeError(`the forge gave no count of the items labelled "${label.name}"`);
      if (total > 0) {
        kept.push(`kept "${label.name}": ${total} issues and pull requests carry it`);
        continue;
      }
      if (!dryRun) await forgeRequest(forge, fetch, "DELETE", `/labels/${label.id}`);
      say(`deleted "${label.name}"`);
    }
    if (kept.length === 0) return 0;
    stderr.write(
      `${kept.join("\n")}\nA label the list does not name is deleted only when nothing carries it: take it off its ` +
        `items, or for a rename rename it on the forge first (${RULE}).\n`,
    );
    return 1;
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
  });
