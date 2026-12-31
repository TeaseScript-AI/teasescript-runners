/**
 * The commit a landing list would land as, where the queue can play it (#9416): `queue-smoke.mjs --list`. The queue
 * plays pushed commits, and a patched checkout is no whole smoke (`changed-build.mjs`), so the commit gets a branch of
 * its own, `smoke/…`, which goes again once the smoke passed.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const INTEGRATION = fileURLToPath(new URL("../issues/integration.mjs", import.meta.url));

const run = (command, ...args) => spawnSync(command, args, { encoding: "utf8" });

/**
 * The changes of the list file `list` on `main`'s tip, as `tools/issues/integration.mjs` assembles them for the landing,
 * approved or not, pushed to its branch: `{ commit, branch }`, or in `refused` why there is none.
 */
export function pushedLandingHead(list) {
  const assembled = run("node", INTEGRATION, "assemble", list, "--local");
  const [, commit] = /^([0-9a-f]{40}) on main [0-9a-f]{40},/u.exec(assembled.stdout ?? "") ?? [];
  if (assembled.status !== 0 || commit === undefined)
    return {
      refused: `${list} gave no commit:\n${assembled.stdout ?? ""}${assembled.stderr ?? ""}`,
    };
  const branch = `smoke/${commit.slice(0, 12)}`;
  const pushed = run("git", "push", "--quiet", "origin", `${commit}:refs/heads/${branch}`);
  return pushed.status === 0
    ? { commit, branch }
    : { refused: `${branch} was not pushed: ${pushed.stderr}` };
}

/** The branch `pushedLandingHead` gave `commit`, or undefined where the forge has none. */
export function branchOf(commit) {
  const branch = `smoke/${commit.slice(0, 12)}`;
  const found = run("git", "ls-remote", "origin", `refs/heads/${branch}`);
  return found.stdout?.startsWith(commit) ? branch : undefined;
}

/** Deletes `branch` on the forge; the line that says so, or why it stands. */
export function dropped(branch) {
  const { status, stderr } = run("git", "push", "--quiet", "origin", "--delete", branch);
  return status === 0 ? `${branch} deleted` : `${branch} was not deleted: ${stderr}`;
}
