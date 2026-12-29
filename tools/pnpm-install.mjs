// Whether the `node_modules` of a checkout is pnpm's install of its `pnpm-lock.yaml` (`installMismatch`), which
// `check-changed` asks before and after its checks (#2638). A tree
// without `pnpm-lock.yaml` is refused: the tools at a pnpm commit judge pnpm trees. pnpm's own check before a run
// (verifyDepsBeforeRun) is no such guard: it accepted a missing root link and a missing record of the install, and the
// queue turns it off, as its trees link an install sx-tree made in another folder.
//
// The install is this lock's when:
// - pnpm's record of what it installed, `node_modules/.pnpm/lock.yaml`, is byte for byte the lock's own document (the
//   last of `pnpm-lock.yaml`; the first, when there are two, locks pnpm itself): every package, version, integrity, peer
//   context, patch and importer specifier as the lock has them;
// - `package.json` agrees with the lock, as pnpm's frozen install judges it (`--lockfile-only --offline`, which writes
//   nothing; its release-age policy, which needs the registry, is the install's to apply, not this check's);
// - its record (`.modules.yaml`) holds every dependency kind, and the node linker, private and public hoisting and the
//   global virtual store as configured now;
// - each package `pnpm list` gives, where its link leads, is a folder inside the install's virtual store that holds that
//   package (an optional package of another platform, which pnpm skipped, aside).
// Not detected: a link moved by hand to another folder of the same package and version inside that store; pnpm makes
// these links itself.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

const REMEDY =
  "Your own node_modules: run `install-worktree` (/opt/teasescript-agents/teasescript-main/install-worktree) on the " +
  "LXC, else `pnpm install --frozen-lockfile`. Where this check still refuses after it, move node_modules aside and " +
  "install again (pnpm keeps a wrong link its own record does not show). A branch that changes pnpm-lock.yaml: run " +
  "the checks in the queue";

/** `pnpm args` in `root`: its result; throws when pnpm cannot be started. */
function pnpm(root, args, env = {}) {
  const result = spawnSync("pnpm", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, ...env },
    shell: process.platform === "win32",
  });
  if (result.error !== undefined) throw new Error(`pnpm ${args[0]}: ${result.error.message}`);
  return result;
}

/** `pnpm args` in `root`, its output read as JSON; throws with pnpm's own message when it fails. */
function pnpmJson(root, args) {
  const result = pnpm(root, args);
  if (result.status !== 0)
    throw new Error(
      `pnpm ${args.join(" ")}: ${result.stderr.trim().split("\n").slice(0, 3).join(" ")}`,
    );
  return JSON.parse(result.stdout);
}

/** The importer of `root` as `pnpm list` reports it, every level; with `required`, without optional packages. */
function graph(root, { required = false } = {}) {
  const [importer] = pnpmJson(root, [
    "list",
    "--json",
    "--depth",
    "Infinity",
    ...(required ? ["--lockfile-only", "--no-optional"] : []),
  ]);
  return importer ?? {};
}

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies"];

/** Every entry of `importer`'s graph with its alias, but the dependencies of an entry `prune` names (by its path). */
function* entries(importer, prune = new Set()) {
  const pending = FIELDS.flatMap((field) => Object.entries(importer[field] ?? {}));
  while (pending.length > 0) {
    const [alias, entry] = pending.pop();
    yield [alias, entry];
    if (!prune.has(entry.path)) pending.push(...Object.entries(entry.dependencies ?? {}));
  }
}

/** The lock's own document: the last of `text` (a lock of pnpm 11 and later holds pnpm's own first). */
const lockDocument = (text) => text.split(/^---\n/mu).at(-1);

/** Why `package.json` and the lock disagree, as pnpm's frozen install judges them offline, or `null`. */
function manifestMismatch(root) {
  // (a state folder of its own; pnpm also takes its shared operation locks and probes the tree for writing)
  const state = mkdtempSync(join(tmpdir(), "pnpm-install-state-"));
  try {
    const result = pnpm(
      root,
      [
        "install",
        "--frozen-lockfile",
        "--lockfile-only",
        "--offline",
        "--config.minimum-release-age=0",
        "--state-dir",
        state,
      ],
      { pnpm_config_verify_deps_before_run: "false" },
    );
    if (result.status === 0) return null;
    const error = `${result.stdout}\n${result.stderr}`.match(/ERR_PNPM_\w+/u)?.[0] ?? "an error";
    return `pnpm's frozen install refuses package.json with this lock (${error})`;
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
}

/** The settings `record` (`.modules.yaml`) was installed with that differ from those configured now in `root`. */
function settingsMismatch(root, record, modules) {
  const configured = (setting) => pnpmJson(root, ["config", "get", setting, "--json"]);
  const virtualStore = resolve(modules, record.virtualStoreDir ?? "");
  const settings = [
    ["nodeLinker", record.nodeLinker, configured("node-linker")],
    ["publicHoistPattern", record.publicHoistPattern, configured("public-hoist-pattern")],
    // (unset, private hoisting hoists everything)
    ["hoistPattern", record.hoistPattern, configured("hoist-pattern") ?? ["*"]],
    [
      "enableGlobalVirtualStore",
      virtualStore === join(record.storeDir ?? "", "links"),
      configured("enable-global-virtual-store") === true,
    ],
  ];
  return settings
    .filter(([, was, is]) => JSON.stringify(was) !== JSON.stringify(is))
    .map(
      ([key, was, is]) =>
        `it was installed with ${key} ${JSON.stringify(was)}, configured ${JSON.stringify(is)}`,
    );
}

/**
 * Why the packages `installed` lists are not on disk as pnpm put them: each, where its link leads, but those `skipped`
 * (their paths) and what only they need, must be a folder in `virtualStore` named for it, whose `package.json` names it,
 * at its version for one from the registry.
 */
function onDisk(installed, skipped, virtualStore) {
  const problems = [];
  const checked = new Set();
  for (const [alias, entry] of entries(installed, skipped)) {
    const key = `${entry.from}@${entry.version} ${entry.path}`;
    if (skipped.has(entry.path) || checked.has(key)) continue;
    checked.add(key);
    let folder = null;
    let manifest = null;
    try {
      folder = realpathSync(entry.path);
      manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    } catch {}
    const inStore =
      folder !== null &&
      !relative(virtualStore, folder).startsWith("..") &&
      folder.endsWith(`${sep}node_modules${sep}${entry.from.split("/").join(sep)}`);
    // (a package from a folder or a tarball, `file:…`, is listed by that source, not its version)
    const registry = /^\d/u.test(entry.version);
    if (
      !inStore ||
      manifest?.name !== entry.from ||
      (registry && manifest.version !== entry.version)
    )
      problems.push(
        `${alias} ${entry.version} is not installed in the install's store (${entry.path})`,
      );
  }
  return problems;
}

/**
 * Why `root`'s `node_modules` is not pnpm's install of its `pnpm-lock.yaml`, naming the first problems and the remedy,
 * or `null` when it is. A `node_modules` that is a link (the queue's, `check-changed --merged`'s) is judged at its target.
 */
export function installMismatch(root = ".") {
  const why = (what) => `node_modules is not pnpm's install of pnpm-lock.yaml: ${what}. ${REMEDY}`;
  if (!existsSync(join(root, "pnpm-lock.yaml"))) return why("this tree has no pnpm-lock.yaml");
  let modules = null;
  try {
    if (statSync(join(root, "node_modules")).isDirectory())
      modules = realpathSync(join(root, "node_modules"));
  } catch {}
  if (modules === null) return why("there is no node_modules folder (or its link leads nowhere)");
  let record;
  try {
    record = JSON.parse(readFileSync(join(modules, ".modules.yaml"), "utf8"));
  } catch (error) {
    return why(
      `pnpm's record node_modules/.modules.yaml is unreadable (${error.code ?? error.message})`,
    );
  }
  let current;
  try {
    current = readFileSync(join(modules, ".pnpm", "lock.yaml"), "utf8");
  } catch {
    return why("pnpm's record of the installed graph, node_modules/.pnpm/lock.yaml, is missing");
  }
  if (current !== lockDocument(readFileSync(join(root, "pnpm-lock.yaml"), "utf8")))
    return why(
      "pnpm's record of the installed graph, node_modules/.pnpm/lock.yaml, is not pnpm-lock.yaml's (installed from " +
        "another lock, or without some dependencies)",
    );
  const problems = [];
  try {
    for (const field of FIELDS)
      if (record.included?.[field] !== true) problems.push(`it was installed without ${field}`);
    problems.push(...settingsMismatch(root, record, modules));
    const manifest = manifestMismatch(root);
    if (manifest !== null) problems.push(manifest);
    const installed = graph(root);
    const required = new Set(
      [...entries(graph(root, { required: true }))].map(([, entry]) => entry.path),
    );
    const names = new Set((record.skipped ?? []).map((path) => path.replace(/\(.*$/u, "")));
    const skipped = new Set(
      [...entries(installed)]
        .filter(
          ([, entry]) => names.has(`${entry.from}@${entry.version}`) && !required.has(entry.path),
        )
        .map(([, entry]) => entry.path),
    );
    problems.push(
      ...onDisk(installed, skipped, realpathSync(resolve(modules, record.virtualStoreDir))),
    );
  } catch (error) {
    return why(`cannot read the install (${error.message})`);
  }
  if (problems.length === 0) return null;
  return why(
    problems.slice(0, 5).join("; ") +
      (problems.length > 5 ? `; and ${problems.length - 5} more` : ""),
  );
}
