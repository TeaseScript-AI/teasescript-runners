import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ROUTE, routeSections, sectionsOf } from "./reading-route-size.mjs";
import { isolateGit } from "./fixture-git.mjs";

isolateGit();

const tool = fileURLToPath(new URL("./reading-route-size.mjs", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));
const listed = [
  ...ROUTE.everyTask,
  ROUTE.workflow.path,
  ...ROUTE.whenNeeded.map((document) => document.path),
];

test("every document the route lists exists in this checkout", () => {
  assert.deepEqual(
    listed.filter((path) => !existsSync(join(root, path))),
    [],
    "listed in ROUTE (tools/reading-route-size.mjs) but missing",
  );
});

test("the route table names each section of every document it routes once, so none is renamed or added without a row", () => {
  const rows = routeSections(readFileSync(join(root, ROUTE.workflow.router), "utf8"));
  const routed = [...new Set(rows.map(({ path }) => path))];
  assert.ok(routed.includes(ROUTE.workflow.path));
  for (const path of routed) {
    const sections = sectionsOf(readFileSync(join(root, path), "utf8"));
    assert.deepEqual(
      rows
        .filter((row) => row.path === path)
        .map(({ anchor }) => anchor)
        .sort(),
      [...sections.keys()].sort(),
      path,
    );
  }
});

/** A repository holding `files` (path → text or Buffer) in one commit; its directory and that commit. */
function repository(files) {
  const directory = mkdtempSync(join(tmpdir(), "reading-route-size-"));
  spawnSync("git", ["init", "-q", directory]);
  return { directory, commit: commit(directory, files) };
}

function commit(directory, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  }
  spawnSync("git", ["-C", directory, "add", "-A"]);
  spawnSync("git", ["-C", directory, "commit", "-q", "--allow-empty", "-m", "c"]);
  return spawnSync("git", ["-C", directory, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).stdout.trim();
}

function run(directory, args = []) {
  const result = spawnSync(process.execPath, [tool, ...args], { cwd: directory, encoding: "utf8" });
  return { status: result.status, out: result.stdout + result.stderr };
}

const INTRO = "# Workflow\n\n";
const BUILD = "## Build\n\né😀\n\n```md\n# Fenced, not a heading\n```\n\n";
const CHILD = "### Child\n\nconditional\n\n";
const REVIEW = "## Review\n\nr\n";
const WORKFLOW = INTRO + BUILD + CHILD + REVIEW;
const ROUTER = [
  "# Capabilities",
  "",
  "## Reading before starting",
  "",
  "| Section | Startup roles |",
  "| --- | --- |",
  "| [Workflow](../DEVELOPMENT-WORKFLOW.md#workflow) | B R F C |",
  "| [Build](../DEVELOPMENT-WORKFLOW.md#build) | B |",
  "| [Child](../DEVELOPMENT-WORKFLOW.md#child) |  |",
  "| [Review](../DEVELOPMENT-WORKFLOW.md#review) | R F C |",
  "",
].join("\n");

test("the dash earlier revisions wrote in a roles cell names no role, as an empty cell does", () => {
  const child = "| [Child](../DEVELOPMENT-WORKFLOW.md#child) |  |";
  assert.deepEqual(
    routeSections(ROUTER.replace(child, child.replace("|  |", "| \u2014 |"))),
    routeSections(ROUTER),
  );
});

const allRouted = () => ({
  ...Object.fromEntries(
    [...ROUTE.everyTask, ...ROUTE.whenNeeded.map((document) => document.path)].map((p) => [p, "a"]),
  ),
  [ROUTE.workflow.path]: WORKFLOW,
  [ROUTE.workflow.router]: ROUTER,
});

const commonSize = (files) =>
  ROUTE.everyTask
    .filter((path) => !ROUTE.routedOnly.includes(path))
    .reduce((total, path) => total + [...(files[path] ?? "")].length, 0);
const workflowSize = (role) => [...(INTRO + (role === "B" ? BUILD : REVIEW))].length;
const roleTotal = (out, role) =>
  Number(out.match(new RegExp(`^  ${role} [^\\n]*?: (\\d+)`, "mu"))?.[1]);

/** The size column (and the difference column, when present) of the line ending in `name`. */
function columns(out, name) {
  const line = out
    .split("\n")
    .find((text) => text.trimEnd().endsWith(` ${name}`) || text.includes(` ${name}: `));
  assert.ok(line !== undefined, `no line for ${name} in:\n${out}`);
  return line.trim().split(/\s+/u).slice(0, -1);
}

test(
  "startup sizes count committed Unicode text, the role's sections, and no child or conditional document",
  { timeout: 30_000 },
  () => {
    const [first, second] = ROUTE.everyTask;
    const conditional = ROUTE.whenNeeded[0].path;
    const files = {
      ...allRouted(),
      [first]: "﻿é😀\n", // a byte-order mark, a two-byte and a four-byte character, a newline: 4 code points
      [conditional]: "x".repeat(1000),
    };
    const { directory } = repository(files);
    try {
      writeFileSync(join(directory, second), "uncommitted text is not read");
      const { status, out } = run(directory);
      assert.equal(status, 0, out);
      assert.deepEqual(columns(out, first), ["4"]);
      assert.deepEqual(columns(out, second), ["1"]);
      for (const role of Object.keys(ROUTE.roles))
        assert.equal(roleTotal(out, role), commonSize(files) + workflowSize(role));
      assert.deepEqual(columns(out, conditional).slice(0, 1), ["1000"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "--base gives each document's difference, `new` where the base lacks it, and the total's",
  { timeout: 30_000 },
  () => {
    const [first, second] = ROUTE.everyTask;
    const routed = allRouted();
    delete routed[second];
    const { directory, commit: base } = repository(routed);
    try {
      commit(directory, { [first]: "abc", [second]: "xy" });
      const { status, out } = run(directory, ["--base", base]);
      assert.equal(status, 0, out);
      assert.deepEqual(columns(out, first), ["3", "+2"]);
      assert.deepEqual(columns(out, second), ["2", "new"]);
      assert.deepEqual(columns(out, ROUTE.everyTask[2]), [
        String([...routed[ROUTE.everyTask[2]]].length),
        "0",
      ]);
      for (const role of Object.keys(ROUTE.roles)) {
        assert.equal(
          roleTotal(out, role),
          commonSize({ ...routed, [first]: "abc", [second]: "xy" }) + workflowSize(role),
        );
        assert.match(
          out,
          new RegExp(
            `^  ${role} .*\\(before ${commonSize(routed) + workflowSize(role)}, change 4\\)$`,
            "mu",
          ),
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "a listed document or a named workflow section missing at the revision is named, left out of the totals, and exits 1",
  { timeout: 30_000 },
  () => {
    const routed = allRouted();
    const absent = ROUTE.everyTask.at(-1);
    delete routed[absent];
    const { directory } = repository(routed);
    try {
      const { status, out } = run(directory);
      assert.equal(status, 1, out);
      assert.match(out, new RegExp(`missing  ${absent.replaceAll(".", "\\.")}`, "u"));
      assert.equal(roleTotal(out, "B"), commonSize(routed) + workflowSize("B"));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    for (const title of ["Build", "Child"]) {
      const { directory: renamed } = repository({
        ...allRouted(),
        [ROUTE.workflow.path]: WORKFLOW.replace(`# ${title}\n`, "# Renamed\n"),
      });
      try {
        const { status, out } = run(renamed);
        assert.equal(status, 1, out);
        assert.match(out, new RegExp(`^missing at HEAD: .*#${title.toLowerCase()}`, "mu"));
      } finally {
        rmSync(renamed, { recursive: true, force: true });
      }
    }
  },
);

test("a section missing at the base is printed and left out of its totals, without changing the exit", () => {
  const files = allRouted();
  const { directory, commit: base } = repository({
    ...files,
    [ROUTE.workflow.path]: WORKFLOW.replace("## Build", "## Renamed"),
  });
  try {
    commit(directory, { [ROUTE.workflow.path]: WORKFLOW });
    const { status, out } = run(directory, ["--base", base]);
    assert.equal(status, 0, out);
    assert.match(out, /^missing at [0-9a-f]+, left out of its totals: .*#build$/mu);
    assert.match(
      out,
      new RegExp(
        `^  B .*: ${commonSize(files) + workflowSize("B")} \\(before ${commonSize(files) + [...INTRO].length}, `,
        "mu",
      ),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a route table without its heading, a heading without a table, or a heading of one form with the other's column, or a row naming an unknown or repeated role (A only in the earlier table), a document the route does not section, or a link that is not one relative path and one anchor exits 2", () => {
  for (const router of [
    ROUTER.replace(ROUTE.workflow.heading, "Renamed"),
    ROUTER.replace("| Section |", "| Part |"),
    ROUTER.replace("](../DEVELOPMENT-WORKFLOW.md#build)", "](../../AGENTS.md#build)"),
    ROUTER.replace("](../DEVELOPMENT-WORKFLOW.md#build)", "](/../DEVELOPMENT-WORKFLOW.md#build)"),
    ROUTER.replace(
      "](../DEVELOPMENT-WORKFLOW.md#build)",
      "](https://x/../../../DEVELOPMENT-WORKFLOW.md#build)",
    ),
    ROUTER.replace("](../DEVELOPMENT-WORKFLOW.md#build)", "](../DEVELOPMENT-WORKFLOW.md#build#x)"),
    ROUTER.replace(
      "](../DEVELOPMENT-WORKFLOW.md#build)",
      "](README.md?view/../../DEVELOPMENT-WORKFLOW.md#build)",
    ),
    ROUTER.replace("| Section |", "| Workflow section |"),
    ROUTER.replace(ROUTE.workflow.heading, ROUTE.workflow.legacy.heading),
    ROUTER.replace("#build) | B |", "#build) | B B |"),
    ROUTER.replace("#build) | B |", "#build) | A B |"),
  ]) {
    const { directory } = repository({ ...allRouted(), [ROUTE.workflow.router]: router });
    try {
      const { status, out } = run(directory);
      assert.equal(status, 2, out);
      assert.match(
        out,
        /^reading-route-size: (route table without|no route table|unreadable route table row)/u,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("--base measures the earlier whole-workflow route and each later role's section route", () => {
  const files = { ...allRouted(), [ROUTE.workflow.router]: "# Capabilities\n" };
  const { directory, commit: base } = repository(files);
  try {
    commit(directory, { [ROUTE.workflow.router]: ROUTER });
    const { status, out } = run(directory, ["--base", base]);
    assert.equal(status, 0, out);
    const before = commonSize(files) + [...WORKFLOW].length;
    for (const role of Object.keys(ROUTE.roles)) {
      const after = commonSize({ ...files, [ROUTE.workflow.router]: ROUTER }) + workflowSize(role);
      assert.equal(roleTotal(out, role), after);
      assert.match(
        out,
        new RegExp(`^  ${role} .*\\(before ${before}, change ${after - before}\\)$`, "mu"),
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "a revision that is no commit, a file that is not UTF-8 and an unknown argument exit 2",
  { timeout: 30_000 },
  () => {
    const { directory } = repository({ [ROUTE.everyTask[0]]: Buffer.from([0xff, 0xfe, 0x41]) });
    try {
      for (const [args, diagnostic] of [
        [["--rev", "no-such-revision"], /^reading-route-size: no-such-revision is no commit /u],
        [[], /^reading-route-size: .+ at [0-9a-f]+ is not UTF-8$/mu],
        [["--base"], /^reading-route-size: unknown or incomplete argument --base;/u],
        [["--other"], /^reading-route-size: unknown or incomplete argument --other;/u],
      ]) {
        const { status, out } = run(directory, args);
        assert.equal(status, 2, `${args.join(" ")}: ${out}`);
        assert.match(out, diagnostic);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "a .md name in the route statements that no list holds is printed as not classified, without changing the exit",
  { timeout: 30_000 },
  () => {
    const { directory } = repository({
      ...allRouted(),
      "AGENTS.md":
        "Read `docs/NEW.md`, `README-FIRST.md`, [the guide](docs/agents/BUILDER.md) and `GONE.md`.",
      [ROUTE.workflow.router]: `${ROUTER}\n\`BUILDER.md\`, \`../NEW.md\`, \`PHASE-STATUS.md\`\n`,
      "docs/NEW.md": "n",
    });
    try {
      const { status, out } = run(directory);
      assert.equal(status, 0, out);
      assert.deepEqual(
        out.split("\n").filter((line) => line.startsWith("not classified")),
        [
          "not classified: docs/NEW.md (named in AGENTS.md)",
          "not classified: GONE.md (named in AGENTS.md; no such file)",
          "not classified: docs/NEW.md (named in docs/agents/README.md)",
        ],
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

const GUIDE_PATH = "docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md";
const GUIDE = "# Guide\n\nd\n\n## Writes\n\nw\n\n## Verification\n\nv v\n";
const SECTIONED_ROUTER = [
  "# Capabilities",
  "",
  "## Summary",
  "",
  "s",
  "",
  "## Reading before starting",
  "",
  "| Section | Startup roles | Otherwise read when |",
  "| --- | --- | --- |",
  "| [Capabilities](#capabilities) | B R F C |  |",
  "| [Summary](#summary) | R F C | Comparing routes. |",
  "| [Reading before starting](#reading-before-starting) | B R F C |  |",
  "| [Guide](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#guide) | B R F C |  |",
  "| [Writes](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#writes) | B |  |",
  "| [Verification](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#verification) | R F C | Running checks. |",
  "| [Workflow](../DEVELOPMENT-WORKFLOW.md#workflow) | B R F C |  |",
  "| [Build](../DEVELOPMENT-WORKFLOW.md#build) | B |  |",
  "| [Child](../DEVELOPMENT-WORKFLOW.md#child) |  |  |",
  "| [Review](../DEVELOPMENT-WORKFLOW.md#review) | R F C |  |",
  "",
].join("\n");

/** The characters of `markdown`'s sections whose anchors are `anchors`. */
const sectionSize = (markdown, anchors) =>
  anchors.reduce(
    (total, anchor) => total + [...(sectionsOf(markdown).get(anchor) ?? "")].length,
    0,
  );

const LEGACY_ROUTER = ROUTER.replace(
  "## Reading before starting",
  "## Workflow reading before starting",
)
  .replace("| Section |", "| Workflow section |")
  .replaceAll("| B R F C |", "| A B R F C |")
  .replace("#review) | R F C |", "#review) | A R F C |");

test(
  "the router's and another guide's sections count by role when the table names them, a document it names no section of counts whole, and --base reads the earlier workflow-only table",
  { timeout: 30_000 },
  () => {
    const baseFiles = { ...allRouted(), [ROUTE.workflow.router]: LEGACY_ROUTER };
    const sectioned = [ROUTE.workflow.router, GUIDE_PATH];
    const files = { ...baseFiles, [ROUTE.workflow.router]: SECTIONED_ROUTER, [GUIDE_PATH]: GUIDE };
    const whole = ROUTE.everyTask.filter(
      (path) => !sectioned.includes(path) && !ROUTE.routedOnly.includes(path),
    );
    const { directory, commit: base } = repository(baseFiles);
    try {
      commit(directory, files);
      const { status, out } = run(directory, ["--base", base]);
      assert.equal(status, 0, out);
      for (const role of Object.keys(ROUTE.roles)) {
        const builder = role === "B";
        const expected =
          whole.reduce((total, path) => total + [...files[path]].length, 0) +
          sectionSize(SECTIONED_ROUTER, [
            "capabilities",
            "reading-before-starting",
            ...(builder ? [] : ["summary"]),
          ]) +
          sectionSize(GUIDE, ["guide", builder ? "writes" : "verification"]) +
          workflowSize(role);
        const before = commonSize(baseFiles) + workflowSize(role);
        assert.match(
          out,
          new RegExp(`^  ${role} .*: ${expected} \\(before ${before}, `, "mu"),
          role,
        );
      }
      assert.doesNotMatch(out, /^ {2}A /mu);
      assert.match(
        out,
        /^ +\d+ {2}R F C +docs\/review-and-audit\/IMPLEMENTATION-AND-REVIEW\.md#verification$/mu,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("the earlier workflow-only table refuses a row of another document, and either table a letter that is no role", () => {
  for (const router of [
    LEGACY_ROUTER.replace("#build) | B |", "#build) | B |\n| [Writes](BUILDER.md#writes) | B |"),
    LEGACY_ROUTER.replace("#build) | B |", "#build) | X |"),
    ROUTER.replace("#build) | B |", "#build) | X |"),
  ])
    assert.throws(() => routeSections(router), /unreadable route table row/u);
});

test("a row's anchor is the one the shared heading map makes, non-Latin and combining marks included", () => {
  const router = [
    `## ${ROUTE.workflow.heading}`,
    "",
    "| Section | Startup roles |",
    "| --- | --- |",
    "| [World](../DEVELOPMENT-WORKFLOW.md#世界-版) | B |",
    "| [Istanbul](../DEVELOPMENT-WORKFLOW.md#i̇stanbul) | B |",
  ].join("\n");
  assert.deepEqual(
    routeSections(router).map(({ anchor }) => anchor),
    [...sectionsOf("## 世界 版\n\n## İSTANBUL\n").keys()],
  );
});

test(
  "a routed-only document the router names nowhere is off the route, and one it names without rows is read whole",
  { timeout: 30_000 },
  () => {
    const [path] = ROUTE.routedOnly;
    const before = allRouted();
    delete before[path];
    const named = `${ROUTER}\nRead [the rules](${posix.relative(posix.dirname(ROUTE.workflow.router), path)}).\n`;
    const { directory, commit: base } = repository(before);
    try {
      const old = run(directory, ["--rev", base]);
      assert.equal(old.status, 0, old.out);
      assert.equal(roleTotal(old.out, "B"), commonSize(before) + workflowSize("B"));
      commit(directory, { [ROUTE.workflow.router]: named, [path]: "rules" });
      const now = run(directory);
      assert.equal(now.status, 0, now.out);
      assert.equal(
        roleTotal(now.out, "B"),
        commonSize({ ...before, [ROUTE.workflow.router]: named }) + workflowSize("B") + 5,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
