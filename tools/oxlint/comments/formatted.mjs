// Texts as the repository's formatter writes them, for the touched-unit check's formatter witness (`touched-units.mjs`):
// Prettier, as `pnpm run format` runs it, with the configuration and ignore file it resolves for each file's path under
// the root. One child process formats them all, since Prettier's API is asynchronous and the comment checks are not. A
// text Prettier ignores, infers no parser for or cannot parse has no formatted form (`null`); where this checkout
// resolves no Prettier, no text of a non-empty list has one.

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The formatter this checkout installs, resolved where this module is loaded (`review-list.mjs`'s fallback included),
 * or `null`; the child that formats is handed it and resolves none of its own (`undefined` there).
 */
const PRETTIER = import.meta.main ? undefined : installedPrettier();

function installedPrettier() {
  try {
    return import.meta.resolve("prettier");
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
}

/**
 * Each of `files` (`{ path, text }`, paths under `root`) as Prettier formats it at that path, by path; `null` where none.
 * `null` in place of the map where `files` is not empty and this checkout resolves no Prettier.
 */
export function formattedTexts(root, files) {
  if (files.length === 0) return new Map();
  if (PRETTIER === null) return null;
  const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), PRETTIER], {
    input: JSON.stringify({ root, files }),
    encoding: "utf8",
    maxBuffer: 1 << 30,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new Map(JSON.parse(output));
}

if (import.meta.main) {
  const prettier = await import(process.argv[2]);
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { root, files } = JSON.parse(input);
  const out = [];
  for (const { path, text } of files) {
    const filepath = resolve(root, path);
    try {
      const { ignored, inferredParser } = await prettier.getFileInfo(filepath, {
        ignorePath: [resolve(root, ".gitignore"), resolve(root, ".prettierignore")],
      });
      const options = (await prettier.resolveConfig(filepath)) ?? {};
      out.push([
        path,
        ignored || inferredParser === null
          ? null
          : await prettier.format(text, { ...options, filepath }),
      ]);
    } catch (error) {
      // (Prettier's parse errors carry the place they stop at)
      if (error?.loc === undefined) throw error;
      out.push([path, null]);
    }
  }
  process.stdout.write(JSON.stringify(out));
}
