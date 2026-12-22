// The gate tree the Pixel runs from: the phone is reachable only from the LXC, which builds and installs nothing, so
// a queue job packs everything the gate host (`lib/host.mjs`) and the scenarios need from a built checkout:
// - its `dist/playground`, `dist/src`, `dist/player`, `dist/player-app` and `package.json`;
// - the installed packages the server's built code (`dist/playground`, `dist/src`) imports, with the packages they
//   depend on, as `node_modules/<name>`;
// - each `--add` folder at the tree's top under its own name (a variant build, a packages folder).
// Imports are read from each file's syntax tree, as `artifacts.mjs` reads them, so text that only looks like one (the
// compiler's own JavaScript output) adds no package. Run from the built checkout's root.
//   node tools/player-gate/pack-tree.mjs --out FILE [--add DIR]...
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { scriptImports } from "./lib/script-imports.mjs";

const TREE = ["dist/playground", "dist/src", "dist/player", "dist/player-app", "package.json"];
/** The folders whose code the gate host runs. */
const SERVED = ["dist/playground", "dist/src"];

const { values } = parseArgs({
  options: { out: { type: "string" }, add: { type: "string", multiple: true, default: [] } },
});
if (!values.out) {
  console.error("pack-tree: usage: pack-tree.mjs --out FILE [--add DIR]...");
  process.exit(2);
}

/** The packages `file` imports by name: by an import declaration, an `export … from` or an `import()` of a string. */
function packagesOf(file) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  return scriptImports(source)
    .map(({ specifier }) => specifier)
    .filter((specifier) => specifier !== undefined && ts.isStringLiteralLike(specifier))
    .map(({ text }) => text)
    .filter((text) => !text.startsWith(".") && !text.startsWith("/") && !isBuiltin(text))
    .map((text) =>
      text
        .split("/")
        .slice(0, text.startsWith("@") ? 2 : 1)
        .join("/"),
    );
}

/** Every `.js` file under `folder`. */
function scripts(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => join(entry.parentPath, entry.name));
}

/** The package folders to pack: each imported package, then its dependencies, nested under it where installed so. */
const folders = new Set();
function addPackage(name, parent, importer) {
  const nested = join(parent, "node_modules", name);
  const folder = existsSync(nested) ? nested : join("node_modules", name);
  if (folders.has(folder)) return;
  const manifest = join(folder, "package.json");
  if (!existsSync(manifest))
    throw new Error(`${importer} needs the package '${name}', which is not installed`);
  folders.add(folder);
  for (const dependency of Object.keys(
    JSON.parse(readFileSync(manifest, "utf8")).dependencies ?? {},
  ))
    addPackage(dependency, folder, name);
}
for (const folder of SERVED)
  for (const file of scripts(folder))
    for (const name of packagesOf(file)) addPackage(name, ".", file);

// A folder inside another packed folder comes with it.
const packed = [...folders]
  .filter((folder) => ![...folders].some((other) => folder.startsWith(`${other}/`)))
  .sort();
const added = values.add.map((folder) => resolve(folder));
for (const folder of [...TREE, ...added])
  if (!existsSync(folder)) throw new Error(`pack-tree: '${folder}' does not exist`);
execFileSync("tar", [
  "-czhf",
  resolve(values.out),
  ...TREE,
  ...packed,
  ...added.flatMap((folder) => ["-C", dirname(folder), basename(folder)]),
]);
console.log(
  `pack-tree: ${values.out}: packages ${packed.map((folder) => folder.slice(13)).join(", ")}`,
);
