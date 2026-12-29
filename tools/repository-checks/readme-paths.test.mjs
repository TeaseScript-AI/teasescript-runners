import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { isolateGit } from "../fixture-git.mjs";
import { DOCUMENTS, checkDocument, documentsOf, trackedPaths } from "./readme-paths.mjs";

isolateGit();

const tool = fileURLToPath(new URL("./readme-paths.mjs", import.meta.url));
const documentAt = (path) => DOCUMENTS.find((document) => document.path === path);
const PLAYER = documentAt("player/README.md");
const ROUTER = documentAt("docs/agents/README.md");
const OWNERSHIP = documentAt("docs/ORCHESTRATION.md");
const SOURCE_README = documentsOf(["src/plan/README.md"]).find(
  (document) => document.path === "src/plan/README.md",
);

/** The spans of `markdown` in `document` that resolve to none of the tracked `files`, as `line: text`. */
function problems(document, markdown, files) {
  return checkDocument(trackedPaths(files), document, markdown).problems.map(
    ({ line, text }) => `${line}: ${text}`,
  );
}

const ownership = (text) => `# Orchestration\n\n## Repository ownership\n\n${text}\n`;

test("a Playroom README's path resolves from its folder or the top folder; a stale or bare one fails", () => {
  const files = ["player/runtime/runtime-adapter.ts", "tools/session-work-census.mjs"];
  const markdown = [
    "`runtime/runtime-adapter.ts`, `tools/session-work-census.mjs`, `runtime/`, `vue/` and `../`",
    "`runtime-adapter.ts` and `runtime/gone.ts`",
  ].join("\n\n");
  assert.deepEqual(problems(PLAYER, markdown, [...files, "player/vue/x.vue"]), [
    "3: runtime-adapter.ts",
    "3: runtime/gone.ts",
  ]);
});

test("a Playroom README checks no identifier, script name, URL route, package, command, link text or fence", () => {
  const markdown = [
    "`PlayerSession`, `askImage(...)`, `main.tease`, `/player/`, `@vueuse/core`, `pnpm run ./gone.ts`",
    "[`DEBUGGER.md`](../docs/DEBUGGER.md#rewind) and [`absent.ts`][ref]",
    "[ref]: README.md",
    "```md\n`gone.ts`\n```",
  ].join("\n\n");
  assert.deepEqual(problems(PLAYER, markdown, ["player/README.md"]), []);
});

test("a suffix alone names a kind of file, not a file, on either kind of document", () => {
  for (const document of [PLAYER, ROUTER])
    assert.deepEqual(problems(document, "valid `.tease` input, and `.ts` files", []), [], document);
});

test("a false name on the route and ownership documents fails, with its whole text", () => {
  const files = [
    "tests/families/run.mjs",
    "src/plan/model.ts",
    "src/runtime/model.ts",
    "tools/real.mjs",
  ];
  assert.deepEqual(
    problems(
      OWNERSHIP,
      ownership(
        "The families runner (`tests/families/run.mjs`, `area.sh`, `stalls.mjs#runner`), `model.ts`, " +
          "`tools/gone/`, `nowhere/*.ts` and [`missing.mjs`](../tools/real.mjs).",
      ),
      files,
    ),
    [
      "5: area.sh",
      "5: stalls.mjs#runner",
      "5: model.ts",
      "5: tools/gone/",
      "5: nowhere/*.ts",
      "5: missing.mjs",
    ],
  );
});

test("a name is read as itself before it is read as a glob, and only the route documents read globs", () => {
  const files = ["tools/name[1].ts", "tools/name{1,2}.ts", "player/runtime/runtime-adapter.ts"];
  // [document, span, accepted]
  const rows = [
    [PLAYER, "`../tools/name[1].ts`", true],
    [PLAYER, "`tools/name{1,2}.ts`", true],
    [PLAYER, "`runtime/*.ts`", false],
    [PLAYER, "`runtime/runtime-adapter.t?`", false],
    [PLAYER, "`runtime/{runtime-adapter,missing}.ts`", false],
    [PLAYER, "`runtime/unmatched*.ts`", false],
    [ROUTER, "`tools/name[1].ts`", true],
    [ROUTER, "`name{1,2}.ts`", true],
    [ROUTER, "`player/runtime/*.ts`", true],
    [ROUTER, "`player/runtime/runtime-adapter.t?`", true],
    [ROUTER, "`runtime-adapter.t[s]`", true],
    [ROUTER, "`player/runtime/unmatched*.ts`", false],
    [ROUTER, "`unmatched*.ts`", false],
  ];
  for (const [document, span, accepted] of rows)
    assert.deepEqual(
      problems(document, span, files),
      accepted ? [] : [`1: ${span.slice(1, -1)}`],
      span,
    );
});

test("a path, a unique bare name, a glob and a fragment resolve on the route documents", () => {
  const files = ["tests/families/stalls.mjs", "docs/agents/BUILDER.md", "AGENTS.md"];
  const markdown =
    "`stalls.mjs#runner`, `tests/families/*`, `*.mjs`, `tests/`, `BUILDER.md`, " +
    "`../../AGENTS.md`, `AGENTS.md` and `docs/agents/README.md#heading`";
  assert.deepEqual(problems(ROUTER, markdown, [...files, "docs/agents/README.md"]), []);
});

test("a bare name resolves under any folder an earlier span of its block resolved to, however either is written", () => {
  const files = [
    "src/plan/model.ts",
    "src/plan/validation/index.ts",
    "src/runtime/model.ts",
    "src/runtime/validation/index.ts",
    "tests/plan/one.test.ts",
  ];
  // `model.ts`, `validation/` and `index.ts` are each tracked twice, so only the folder context resolves them.
  for (const folder of ["src/plan", "src/plan/", "./src/plan", "./src/plan/", "src/plan/#map"])
    for (const [subfolder, member] of [
      ["validation/", "model.ts"],
      ["./validation/", "./model.ts"],
    ])
      assert.deepEqual(
        problems(
          OWNERSHIP,
          ownership(
            `- \`${folder}\` (\`${subfolder}\`, \`${member}\`, \`index.ts\`, \`*.ts\`), as \`tests/plan/\` holds \`one.test.ts\`.`,
          ),
          files,
        ),
        [],
        `${folder} ${subfolder} ${member}`,
      );
  for (const block of [
    "## `src/plan` and `model.ts`",
    "| a |\n| --- |\n| `src/plan` and `./model.ts` |",
  ])
    assert.deepEqual(problems(ROUTER, block, files), [], block);
  // A file is no folder context, and a name absent under the folder fails.
  assert.deepEqual(
    problems(ROUTER, "`src/plan/model.ts` and `index.ts`; `src/plan` and `./absent.ts`", files),
    ["1: index.ts", "1: ./absent.ts"],
  );
});

test("folder context ends with its paragraph, heading or table cell and reaches no earlier name", () => {
  const files = ["src/plan/model.ts", "src/runtime/model.ts"];
  const markdown = [
    "`model.ts` before `src/plan/`.",
    "`src/plan/` in one paragraph; `model.ts` in the next:",
    "`model.ts`",
    "## `src/plan/`",
    "`model.ts`",
    "| a | b |\n| --- | --- |\n| `src/plan/` | `model.ts` |",
  ].join("\n\n");
  assert.deepEqual(problems(ROUTER, markdown, files), [
    "1: model.ts",
    "5: model.ts",
    "9: model.ts",
    "13: model.ts",
  ]);
});

test("of docs/ORCHESTRATION.md, docs/runtime/README.md, docs/TESTING.md and docs/ui/PLAYROOM-UI.md only the named section and its subsections are read, without commands or URLs", () => {
  for (const [document, title] of [
    [OWNERSHIP, "Repository ownership"],
    [documentAt("docs/runtime/README.md"), "Reading map"],
    [documentAt("docs/TESTING.md"), "Reading map"],
    [documentAt("docs/ui/PLAYROOM-UI.md"), "Reading map"],
  ]) {
    const markdown = [
      "## Elsewhere",
      "`untracked.mjs`",
      `## ${title}`,
      "`git diff -M`, `check-changed`, `node tools/absent.mjs`, `https://example.test/absent.md`, `~/notes.md`, `/opt/x.md`",
      "### Child",
      "`tools/absent.mjs`",
      "## After",
      "`other.sh`",
    ].join("\n\n");
    assert.deepEqual(problems(document, markdown, []), ["11: tools/absent.mjs"], title);
  }
});

test("a README under src/ resolves its paths by the route rules and checks no member, script name or template", () => {
  const files = [
    "src/plan/model.ts",
    "src/plan/validation/rows.ts",
    "src/type-inference/core/narrowing/route-a.ts",
    "docs/type-inference/contract.md",
    "tools/real.mjs",
  ];
  const markdown = [
    "`model.ts`, `validation/rows.ts`, `tools/real.mjs`, `contract.md`, `route-*.ts` and `src/plan` (`./validation/`)",
    "`Values.valueItems`, `rt.EXIT`, `main.tease` and `${...}`",
    "`gone.ts`, `validation/gone.ts` and `gone-*.ts`",
  ].join("\n\n");
  assert.deepEqual(problems(SOURCE_README, markdown, files), [
    "5: gone.ts",
    "5: validation/gone.ts",
    "5: gone-*.ts",
  ]);
});

test("every tracked README under src/ is read under its rules, the top one too; another file is not", () => {
  const documents = documentsOf([
    "src/README.md",
    "src/plan/validation/README.md",
    "src/plan/README.txt",
    "player/src/README.md",
  ]);
  assert.deepEqual(
    documents.filter((document) => document.path.startsWith("src/")),
    [
      { path: "src/README.md", bareNames: true, sourceSuffixes: true },
      { path: "src/plan/validation/README.md", bareNames: true, sourceSuffixes: true },
    ],
  );
  assert.ok(!documents.some((document) => document.path === "player/src/README.md"));
});

/** A committed Git checkout holding `files` (path to text); its folder. */
function checkout(files) {
  const root = mkdtempSync(join(tmpdir(), "readme-paths-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-q", "-m", "files"], { cwd: root });
  return root;
}

/** The documents the check must read, written out here rather than taken from `DOCUMENTS`, each with no name. */
const REQUIRED = {
  "player/README.md": "",
  "player/vue/src/README.md": "",
  "README-FIRST.md": "",
  "docs/agents/README.md": "",
  "docs/ORCHESTRATION.md": ownership(""),
  "docs/runtime/README.md": "# Runtime\n\n## Reading map\n",
  "docs/TESTING.md": "# Testing strategy\n\n## Reading map\n",
  "docs/ui/PLAYROOM-UI.md": "# Standard Playroom UI specification\n\n## Reading map\n",
  "tools/README.md": "",
  "src/README.md": "",
  "src/plan/validation/README.md": "",
};

test("the check reads each required document: a false name in every one is named", () => {
  const root = checkout(
    Object.fromEntries(
      Object.entries(REQUIRED).map(([path, text]) => [path, `${text}\n\`missing/absent.mjs\`\n`]),
    ),
  );
  try {
    const run = spawnSync(process.execPath, [tool], { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    for (const path of Object.keys(REQUIRED).filter((path) => path !== "docs/ORCHESTRATION.md"))
      assert.match(
        run.stderr,
        new RegExp(`^${path.replaceAll(".", "\\.")}:\\d+: \`missing/absent\\.mjs\``, "mu"),
      );
    assert.match(
      run.stderr,
      /^docs\/ORCHESTRATION\.md:7: `missing\/absent\.mjs` names no tracked file or folder$/mu,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the check reads Git's tracked files and exits 0 for valid paths, 1 for a single missing name, or 2 when it cannot run", () => {
  const documents = REQUIRED;
  const cases = [
    {
      files: { "docs/ORCHESTRATION.md": ownership("`tools/real.mjs`"), "tools/real.mjs": "" },
      status: 0,
    },
    {
      files: { "docs/ORCHESTRATION.md": "# Orchestration\n" },
      status: 2,
      stderr: /has no heading/u,
    },
    {
      files: { "docs/ORCHESTRATION.md": ownership(""), "player/README.md": undefined },
      status: 2,
      stderr: /cannot read player\/README\.md/u,
    },
    {
      files: { "src/README.md": undefined, "src/plan/validation/README.md": undefined },
      status: 2,
      stderr: /no tracked file matches src\/\*\*\/README\.md/u,
    },
  ];
  for (const { files, status, stderr } of cases) {
    const merged = { ...documents, ...files };
    const root = checkout(
      Object.fromEntries(Object.entries(merged).filter(([, text]) => text !== undefined)),
    );
    try {
      const check = () => spawnSync(process.execPath, [tool], { cwd: root, encoding: "utf8" });
      const run = check();
      assert.equal(run.status, status, run.stdout + run.stderr);
      if (stderr !== undefined) assert.match(run.stderr, stderr);
      if (status === 0) {
        writeFileSync(join(root, "docs/ORCHESTRATION.md"), ownership("`area.sh`"));
        const missing = check();
        assert.equal(missing.status, 1, missing.stdout + missing.stderr);
        assert.match(
          missing.stderr,
          /^docs\/ORCHESTRATION\.md:5: `area\.sh` names no tracked file or folder$/mu,
        );
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
