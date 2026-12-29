import { globSync } from "node:fs";
import { matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

export const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

const LINTED = "**/*.{ts,tsx,cts,mts,js,jsx,cjs,mjs,vue}";
const NOT_LINTED = ["node_modules/**", "dist/**", "coverage/**", ".git/**"];

/** The files `pnpm run lint` lints under `root`: the code files, `.vue` included, whose `<script>` blocks oxlint reads. */
export function lintFiles(root = repositoryRoot) {
  return globSync([LINTED], { cwd: root, exclude: NOT_LINTED }).sort();
}

/** Whether `path`, from the repository's top folder, is one `lintFiles` would list where it exists. */
export const isLinted = (path) =>
  matchesGlob(path, LINTED) && !NOT_LINTED.some((pattern) => matchesGlob(path, pattern));

/** The options `pnpm run lint` (`run.mjs`) runs oxlint with, before the files: the type-aware rules included. */
export const OXLINT_OPTIONS = [
  "--config",
  ".oxlintrc.json",
  "--disable-nested-config",
  "--type-aware",
  "--report-unused-disable-directives-severity",
  "error",
];
