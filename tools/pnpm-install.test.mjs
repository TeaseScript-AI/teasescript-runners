// `installMismatch` (tools/pnpm-install.mjs) on real offline pnpm installs of stand-in packages: what it accepts, and
// each way a node_modules can fail to be pnpm's install of pnpm-lock.yaml.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { installMismatch } from "./pnpm-install.mjs";

const SETTINGS = "nodeLinker: isolated\npublicHoistPattern: []\nenableGlobalVirtualStore: true\n";
// (the optional package is for a platform that is not this one, so pnpm skips it)
const ELSEWHERE = process.platform === "aix" ? "sunos" : "aix";

/**
 * A project whose `node_modules` is pnpm's offline install, with a store of its own, of stand-ins pinned at 0.0.0: `a`,
 * which depends on `b`, and `opt`, an optional package of another platform. `install` adds options to the install.
 */
function project(t, install = []) {
  const root = mkdtempSync(join(tmpdir(), "pnpm-install-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write(
    "stand-ins/a/package.json",
    JSON.stringify({ name: "a", version: "0.0.0", dependencies: { b: "0.0.0" } }),
  );
  write("stand-ins/b/package.json", JSON.stringify({ name: "b", version: "0.0.0" }));
  write(
    "stand-ins/opt/package.json",
    JSON.stringify({ name: "opt", version: "0.0.0", os: [ELSEWHERE] }),
  );
  write(
    "package.json",
    JSON.stringify({ devDependencies: { a: "0.0.0" }, optionalDependencies: { opt: "0.0.0" } }),
  );
  write(
    "pnpm-workspace.yaml",
    `${SETTINGS}storeDir: .pnpm-store\noverrides:\n` +
      ["a", "b", "opt"].map((name) => `  ${name}: file:stand-ins/${name}\n`).join(""),
  );
  pnpm(root, "install", "--offline", ...install);
  return root;
}

function pnpm(root, ...args) {
  const result = spawnSync("pnpm", args, { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, `pnpm ${args.join(" ")}: ${result.stdout}${result.stderr}`);
}

/** Replaces `from` with `to` in `root`'s pnpm-workspace.yaml. */
function configure(root, from, to) {
  const file = join(root, "pnpm-workspace.yaml");
  const text = readFileSync(file, "utf8");
  assert.ok(text.includes(from), text);
  writeFileSync(file, text.replace(from, to));
}

/** The folder `link`, under `root`, leads to. */
const target = (root, link) => realpathSync(join(root, link));

test("a matching install is accepted, also through a node_modules link, with another platform's optional package skipped", (t) => {
  const root = project(t);
  assert.equal(installMismatch(root), null);
  assert.match(
    readFileSync(join(root, "node_modules/.modules.yaml"), "utf8"),
    /"opt@file:stand-ins\/opt"/u,
  );
  // (as the queue's trees and check-changed --merged link an install made elsewhere)
  const linked = mkdtempSync(join(tmpdir(), "pnpm-install-linked-"));
  t.after(() => rmSync(linked, { recursive: true, force: true }));
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "stand-ins"])
    cpSync(join(root, file), join(linked, file), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(linked, "node_modules"));
  assert.equal(installMismatch(linked), null);
});

/** A folder of its own holding `files` (path to text; a link where the text is `{ link }`): no install. */
function folder(t, files) {
  const root = mkdtempSync(join(tmpdir(), "pnpm-install-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    if (typeof text === "string") writeFileSync(join(root, path), text);
    else symlinkSync(join(root, text.link), join(root, path));
  }
  return root;
}

/** Asserts that `refused` is the guard's refusal, naming `expected` and the remedy. */
function assertRefused(refused, expected) {
  assert.ok(refused?.startsWith("node_modules is not pnpm's install of pnpm-lock.yaml: "), refused);
  assert.ok(refused.includes(expected), refused);
  assert.ok(
    refused.endsWith("A branch that changes pnpm-lock.yaml: run the checks in the queue"),
    refused,
  );
}

test("a tree without a lock, a node_modules or pnpm's records of it is refused before anything is read", async (t) => {
  const cases = {
    "no pnpm-lock.yaml": [{}, "this tree has no pnpm-lock.yaml"],
    "a node_modules link to nothing": [
      { "pnpm-lock.yaml": "", node_modules: { link: "gone" } },
      "there is no node_modules folder (or its link leads nowhere)",
    ],
    "an install pnpm did not make (npm's)": [
      { "pnpm-lock.yaml": "", "node_modules/.package-lock.json": "{}" },
      "pnpm's record node_modules/.modules.yaml is unreadable (ENOENT)",
    ],
    "no record of the installed graph": [
      { "pnpm-lock.yaml": "", "node_modules/.modules.yaml": "{}" },
      "node_modules/.pnpm/lock.yaml, is missing",
    ],
  };
  for (const [name, [files, expected]] of Object.entries(cases))
    await t.test(name, (t) => assertRefused(installMismatch(folder(t, files)), expected));
});

test("an install whose settings differ from those configured now is refused, naming the setting", async (t) => {
  // (each changes only pnpm-workspace.yaml, so one install serves them all)
  const root = project(t);
  const file = join(root, "pnpm-workspace.yaml");
  const settings = readFileSync(file, "utf8");
  const cases = {
    "another node linker configured": [
      ["nodeLinker: isolated", "nodeLinker: hoisted"],
      'it was installed with nodeLinker "isolated", configured "hoisted"',
    ],
    "another public hoisting configured": [
      ["publicHoistPattern: []", "publicHoistPattern: ['*']"],
      'it was installed with publicHoistPattern [], configured ["*"]',
    ],
    "another private hoisting configured": [
      ["publicHoistPattern: []", "publicHoistPattern: []\nhoistPattern: []"],
      'it was installed with hoistPattern ["*"], configured []',
    ],
    "the global virtual store turned off": [
      ["enableGlobalVirtualStore: true", "enableGlobalVirtualStore: false"],
      "it was installed with enableGlobalVirtualStore true, configured false",
    ],
  };
  for (const [name, [[from, to], expected]] of Object.entries(cases))
    await t.test(name, () => {
      configure(root, from, to);
      try {
        assertRefused(installMismatch(root), expected);
      } finally {
        writeFileSync(file, settings);
      }
    });
});

test("each way an install's graph or packages fail to be pnpm-lock.yaml's is refused, naming it and the remedy", async (t) => {
  const cases = {
    "a lock changed since the install": [
      (root) => {
        const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
        manifest.devDependencies.b = "0.0.0";
        writeFileSync(join(root, "package.json"), JSON.stringify(manifest));
        pnpm(root, "install", "--lockfile-only", "--offline");
      },
      "node_modules/.pnpm/lock.yaml, is not pnpm-lock.yaml's",
    ],
    "a dependency package.json and the lock disagree on": [
      (root) => {
        const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
        delete manifest.optionalDependencies;
        writeFileSync(join(root, "package.json"), JSON.stringify(manifest));
      },
      "pnpm's frozen install refuses package.json with this lock (ERR_PNPM_OUTDATED_LOCKFILE)",
    ],
    "a removed root link": [
      (root) => rmSync(join(root, "node_modules/a")),
      "a file:stand-ins/a is not installed in the install's store",
    ],
    "a package folder that is another package": [
      (root) =>
        writeFileSync(
          join(target(root, "node_modules/a"), "package.json"),
          JSON.stringify({ name: "c" }),
        ),
      "a file:stand-ins/a is not installed in the install's store",
    ],
    "a dependency's link to another package": [
      (root) => {
        const link = join(target(root, "node_modules/a"), "..", "b");
        const a = readlinkSync(join(root, "node_modules/a"));
        rmSync(link);
        symlinkSync(join(root, "node_modules", a), link);
      },
      "b file:stand-ins/b is not installed in the install's store",
    ],
    "a root link to a copy of the package outside the store": [
      (root) => {
        const copy = join(root, "elsewhere", "a");
        mkdirSync(copy, { recursive: true });
        writeFileSync(
          join(copy, "package.json"),
          readFileSync(join(root, "node_modules/a/package.json")),
        );
        rmSync(join(root, "node_modules/a"));
        symlinkSync(copy, join(root, "node_modules/a"));
      },
      "a file:stand-ins/a is not installed in the install's store",
    ],
  };
  for (const [name, [change, expected]] of Object.entries(cases))
    await t.test(name, (t) => {
      const root = project(t);
      change(root);
      assertRefused(installMismatch(root), expected);
    });

  await t.test("no pnpm on the PATH", (t) => {
    const lock = "lockfileVersion: '9.0'\n";
    const root = folder(t, {
      "pnpm-lock.yaml": lock,
      "node_modules/.pnpm/lock.yaml": lock,
      "node_modules/.modules.yaml": JSON.stringify({
        included: { dependencies: true, devDependencies: true, optionalDependencies: true },
      }),
    });
    const path = process.env.PATH;
    process.env.PATH = "";
    try {
      assertRefused(installMismatch(root), "cannot read the install (pnpm config: ");
    } finally {
      process.env.PATH = path;
    }
  });
});

test("an install without development or optional dependencies is refused", async (t) => {
  // (pnpm's record of what it installed then lacks them)
  for (const option of ["--prod", "--no-optional"])
    await t.test(option, (t) => {
      const refused = installMismatch(project(t, [option]));
      assert.ok(
        refused?.includes("node_modules/.pnpm/lock.yaml, is not pnpm-lock.yaml's"),
        refused,
      );
    });
});
