// The compiled tests that mention a diagnostic a change alters, which `check-changed --quick` names (#8482's READY: three
// of them failed, found by hand): from the change's own lines, since no import leads from such a test to them.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const CODE = /^(?:src\/.*\.ts|player\/.*\.(?:ts|vue))$/u;

/**
 * Words in quotes long enough to be a message's and no name. A shorter part of one, as `" may be "` between two values,
 * is not looked up.
 */
const WORDS = /^(?=.*\S \S).{12,}$/u;

function git(args, input) {
  const run = spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28, input });
  // (`git grep`'s 1: none)
  if (run.status !== 0 && !(args[0] === "grep" && run.status === 1))
    throw new Error(`git ${args[0]}: ${run.stderr ?? run.error?.message}`);
  return run.stdout.split("\n").filter(Boolean);
}

/** The texts a line of code writes in quotes, a template's as the parts between its values. */
const textsOf = (line) =>
  [...line.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`?/gu)]
    .flatMap(([, double, single, template]) => double ?? single ?? template.split(/\$\{[^}]*\}/u))
    .map((text) => text.replace(/\\(["'`])/gu, "$1"))
    .filter((text) => WORDS.test(text));

/**
 * What the change of the paths `touched` since `base` alters in the code of `src/` and `player/`: the diagnostic `codes`
 * on a line it adds or removes, and the `words` it no longer writes. A comment's are none.
 */
export function changedDiagnostics(base, touched) {
  const paths = touched.filter((path) => CODE.test(path));
  if (paths.length === 0) return { codes: [], words: [] };
  // (a file that Git does not have yet is in no diff)
  const added = git(["ls-files", "--others", "--exclude-standard", "--", ...paths]).flatMap(
    (path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .map((line) => `+${line}`),
  );
  const lines = [
    ...git(["diff", "--no-color", "--no-ext-diff", "-U0", base, "--", ...paths]),
    ...added,
  ]
    .filter((line) => /^[-+](?![-+]{2} )\s*(?!\/\/|\/?\*)/u.test(line))
    .map((line) => ({ sign: line[0], code: line.slice(1) }));
  const written = new Set(
    lines.filter(({ sign }) => sign === "+").flatMap(({ code }) => textsOf(code)),
  );
  return {
    codes: [...new Set(lines.flatMap(({ code }) => code.match(/\bTS[A-Z]\d{3}\b/gu) ?? []))].sort(),
    words: [
      ...new Set(lines.filter(({ sign }) => sign === "-").flatMap(({ code }) => textsOf(code))),
    ].filter((text) => !written.has(text)),
  };
}

/** The test files below `tests/` that hold one of `codes` or `words`. */
export const testsMentioning = ({ codes, words }) =>
  codes.length + words.length === 0
    ? []
    : git(
        ["grep", "-lF", "--untracked", "-f", "-", "--", ":(glob)tests/**/*.test.ts"],
        `${[...codes, ...words].join("\n")}\n`,
      );
