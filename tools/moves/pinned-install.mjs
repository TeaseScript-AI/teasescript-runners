// The installed packages a configuration's `extends` may read where the committed tree does not hold them: a package
// the committed `pnpm-lock.yaml` pins at one version, the same one at the base and the head, that the install at the
// checkout's top holds at exactly that version (`pure-move-check.mjs` states the rule).

import { readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The versions the `packages` sections of a pnpm lockfile's `text` pin `name` at, every document's, or `refused` naming
 * the first line outside the closed grammar pnpm writes: comment lines, plain top-level keys, and in `packages:` keys
 * at two spaces, each followed by its fields at four or more (any other spelling of a key, as YAML allows, refuses).
 */
function pinnedVersions(text, name) {
  const versions = new Set();
  const outside = (line) => ({
    refused: `pnpm-lock.yaml has a line the check does not read: ${JSON.stringify(line)}`,
  });
  for (const document of text.split(/^---\r?$/mu)) {
    if (document.trim() === "") continue;
    if (!/^lockfileVersion: '9\.\d+'\r?$/mu.test(document))
      return { refused: "a document of pnpm-lock.yaml has a lockfile format other than 9" };
    let packages = false;
    let entry = false;
    for (const line of document.split(/\r?\n/u)) {
      if (line.trim() === "" || /^ *#/u.test(line)) continue;
      if (!line.startsWith(" ")) {
        const key = /^([A-Za-z][A-Za-z0-9]*):(?: .*)?$/u.exec(line)?.[1];
        if (key === undefined || (key === "packages" && line !== "packages:")) return outside(line);
        [packages, entry] = [key === "packages", false];
      } else if (!packages) continue;
      else if (line.startsWith("    ")) {
        if (!entry) return outside(line);
      } else {
        const key = /^ {2}(?:'([^']*)'|([^\s'"#?&*!|>{}[\],@%`-][^:#]*)):(?: \{\})?$/u.exec(line);
        if (key === null) return outside(line);
        entry = true;
        const pinned = key[1] ?? key[2];
        if (pinned.startsWith(`${name}@`)) versions.add(pinned.slice(name.length + 1));
      }
    }
  }
  return { versions: [...versions] };
}

/**
 * `locate(file)`, a tree path below `node_modules/`: `{ name, disk }` when `lockOf.base()` and `lockOf.head()` (each
 * side's `pnpm-lock.yaml`, or null) pin the package at one version the install's `package.json` names; else `{ name,
 * refused }`; `{ name: null }` for `node_modules` or a scope's folder, always there; null below a package's own
 * `node_modules` or outside.
 */
export function pinnedInstall(lockOf, top) {
  const decided = new Map();
  const decide = (name) => {
    const pins = [];
    for (const side of ["base", "head"]) {
      const text = lockOf[side]();
      if (text === null) return { refused: `the ${side} commits no pnpm-lock.yaml` };
      const pinned = pinnedVersions(text, name);
      if (pinned.refused) return { refused: `at the ${side}, ${pinned.refused}` };
      if (pinned.versions.length !== 1)
        return {
          refused: `pnpm-lock.yaml at the ${side} pins it at ${pinned.versions.length} versions${pinned.versions.length > 0 ? ` (${pinned.versions.join(", ")})` : ""}`,
        };
      pins.push(pinned.versions[0]);
    }
    if (pins[0] !== pins[1])
      return {
        refused: `pnpm-lock.yaml pins it at ${pins[0]} at the base and ${pins[1]} at the head`,
      };
    const dir = path.join(top, "node_modules", name);
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    } catch (error) {
      return {
        refused: `the install holds no readable node_modules/${name}/package.json (${error.code ?? error.message})`,
      };
    }
    if (manifest?.name !== name || manifest?.version !== pins[0])
      return {
        refused: `the install holds ${manifest?.name}@${manifest?.version}, and pnpm-lock.yaml pins ${pins[0]}`,
      };
    return { dir };
  };
  return {
    locate(file) {
      const parts = file.split("/");
      if (parts[0] !== "node_modules") return null;
      const width = parts[1]?.startsWith("@") ? 3 : 2;
      if (parts.length < width) return { name: null };
      if (parts.slice(width).includes("node_modules")) return null;
      const name = parts.slice(1, width).join("/");
      if (!decided.has(name)) decided.set(name, decide(name));
      const { dir, refused } = decided.get(name);
      return refused === undefined
        ? { name, disk: path.join(dir, ...parts.slice(width)) }
        : { name, refused };
    },
  };
}

/** What `disk` is on the disk: `file`, `folder` or `null`. */
export function diskKind(disk) {
  const stat = statSync(disk, { throwIfNoEntry: false });
  return stat?.isFile() ? "file" : stat?.isDirectory() ? "folder" : null;
}
