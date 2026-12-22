#!/usr/bin/env node
// Refuses the em dash (U+2014) in all repository text: product text, comments and documents (the owner, 2026-11-17);
// and the path of a person's home folder, since these files are published and it holds a name (the owner, 2026-12-22):
// not in a file named by an absolute path, as a pull request's body is, which is not published.
//
//   node tools/repository-checks/em-dashes.mjs [FILE...]   (in the repository's top folder; `pnpm run check:em-dashes`)
//
// It runs in `check:pretest`. With files (each must exist), it reads those of them that are regular files, as
// `check-changed.mjs --quick` names the changed ones and a pull request's body. Without, it reads every regular file
// Git lists, tracked, or untracked and not ignored
// (`git ls-files --cached --others --exclude-standard`), from the working tree, as the sibling checks read theirs; a
// symbolic link, a submodule and a listed file the working tree lacks are not read. A path is opened by its bytes, so a
// name that is not UTF-8 is read too, and printed with a replacement character. A file is text when its first 8000
// bytes hold no NUL byte, the test Git itself uses to tell text from binary, and it is read as UTF-8. A line ends at a
// line feed. A test that needs the character as data writes it as an escape (`\u2014`), as this file does.
//
// Exit status: 0 when no line holds one; 1 when one does, with a line `file:line: MESSAGE` for each; 2 when it cannot
// run (git fails, a listed file cannot be read, a named file is missing).

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

export const MESSAGE = "No em dashes. Use a period, comma, colon, or parentheses instead.";
export const HOME_MESSAGE =
  "No path of a person's home folder: it holds a name, and this file is published. Write ~/ or homedir().";

const EM_DASH = "\u2014";
/**
 * A path in a home folder, its separators also `\` or escaped, but for the made-up names tests and examples use and a
 * hosted runner's; after a letter, a digit or a dot it is a web address's route or a folder of that name elsewhere.
 */
const HOME =
  /(?<![\p{L}\p{N}.])[\\/]+(?:home|Users)[\\/]+(?!(?:a|player|runner|someone|user)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}]))[\p{L}\p{N}_]/u;
/** The bytes Git reads to tell a binary file from text. */
const SNIFF = 8000;

/** Why the check cannot run: exit 2. */
class CannotRun extends Error {}

const decoder = new TextDecoder("utf-8");

/** What is refused in `bytes`, each `line: message`, lines from 1 (home folders if `published`); none for a binary file. */
function refusedLines(bytes, published) {
  if (bytes.subarray(0, SNIFF).includes(0)) return [];
  const lines = [];
  decoder
    .decode(bytes)
    .split("\n")
    .forEach((line, index) => {
      if (line.includes(EM_DASH)) lines.push(`${index + 1}: ${MESSAGE}`);
      if (published && HOME.test(line)) lines.push(`${index + 1}: ${HOME_MESSAGE}`);
    });
  return lines;
}

/** Each path Git lists, as its bytes. */
function listed() {
  const result = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"],
    { maxBuffer: 1024 * 1024 * 1024 },
  );
  if (result.status !== 0)
    throw new CannotRun(`git ls-files failed: ${result.stderr?.toString("utf8").trim()}`);
  const paths = [];
  for (let start = 0; start < result.stdout.length;) {
    const end = result.stdout.indexOf(0, start);
    paths.push(result.stdout.subarray(start, end));
    start = end + 1;
  }
  return paths;
}

function regularFile(path) {
  try {
    return lstatSync(path).isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw new CannotRun(`cannot read ${path}: ${error.message}`);
  }
}

/** The report's lines for `files`, else the files `git ls-files` lists; throws `CannotRun` for status 2. */
function report(files) {
  for (const file of files ?? [])
    if (!existsSync(file)) throw new CannotRun(`${file}: no such file`);
  const lines = [];
  for (const bytesOfPath of files ?? listed()) {
    const path = bytesOfPath.toString("utf8");
    if (!regularFile(bytesOfPath)) continue;
    let bytes;
    try {
      bytes = readFileSync(bytesOfPath);
    } catch (error) {
      throw new CannotRun(`cannot read ${path}: ${error.message}`);
    }
    for (const line of refusedLines(bytes, !isAbsolute(path))) lines.push(`${path}:${line}`);
  }
  return lines;
}

function main() {
  try {
    const files = process.argv.slice(2);
    const lines = report(files.length > 0 ? files : null);
    if (lines.length > 0) console.log(lines.join("\n"));
    process.exitCode = lines.length > 0 ? 1 : 0;
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    console.error(`em-dashes: ${error.message}`);
    process.exitCode = 2;
  }
}

if (import.meta.main) main();
