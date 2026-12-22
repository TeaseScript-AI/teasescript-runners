import { execFileSync, spawnSync } from "node:child_process";
import { CHECKOUT_INPUTS } from "./inputs.mjs";

// A fixed identity and date, so that the same two commits always give the same merge commit, whatever git's setup.
const MERGE_IDENTITY = {
  GIT_AUTHOR_NAME: "player-texts",
  GIT_AUTHOR_EMAIL: "player-texts@localhost",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "player-texts",
  GIT_COMMITTER_EMAIL: "player-texts@localhost",
  GIT_COMMITTER_DATE: "@0 +0000",
};

/**
 * The commit `git merge REF` would make on HEAD in `root`, made by `git merge-tree` with HEAD's committed attributes (not
 * the worktree's) and `git commit-tree`, without a checkout, so that the check reads it as any commit. Throws where a
 * real merge and check would answer otherwise: a conflict, or merged `CHECKOUT_INPUTS` unlike this checkout's.
 */
export function mergeCommit(root, ref) {
  const git = (args, env = process.env) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", env }).trim();
  const head = git(["rev-parse", "--verify", "HEAD^{commit}"]);
  const other = git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
  const merged = spawnSync(
    "git",
    [
      `--attr-source=${head}`,
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "-z",
      head,
      other,
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (merged.error) throw merged.error;
  // 0 a clean merge, 1 a merge with conflicts, anything else git's own failure
  if (merged.status !== 0 && merged.status !== 1)
    throw new Error(`git merge-tree failed: ${merged.stderr.trim()}`);
  const [tree, ...conflicts] = merged.stdout.split("\0").filter(Boolean);
  if (merged.status === 1)
    throw new Error(
      `HEAD and ${ref} do not merge cleanly, conflicts in ${[...new Set(conflicts)].join(", ")}`,
    );
  const commit = git(
    [
      "commit-tree",
      "--no-gpg-sign",
      tree,
      "-p",
      head,
      "-p",
      other,
      "-m",
      "player-texts check --against",
    ],
    { ...process.env, ...MERGE_IDENTITY },
  );
  const differing = git(["diff", "--name-only", "-z", commit, "--", ...CHECKOUT_INPUTS])
    .split("\0")
    .filter(Boolean);
  if (differing.length)
    throw new Error(
      `the merge's ${differing.join(", ")} differ from this checkout's, which the check runs with: merge in a worktree and check there`,
    );
  return { commit, head, other };
}
