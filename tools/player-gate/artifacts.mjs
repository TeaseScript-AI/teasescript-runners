// The artifact inventory of one Playroom build: each served file of its output (source maps left out) with its raw,
// gzip and brotli size, and its classes:
// - eager: what `index.html`, the Playroom's page, names, and the files those import statically;
// - Worker: each Worker entry (a file whose name says Worker), and the files it imports, statically or by `import()`;
// - lazy: the rest of what `index.html`'s files reach by `import()`;
// - parent eager, parent lazy: the same two of `parent.html`, the page that frames a hosted Playroom;
// - lazy too: every file that is not JavaScript and in no other class.
// A file in several classes is listed once, under each, and counted once in the overall total. Imports are read from each
// file's syntax tree (TypeScript's parser), so text that only looks like one, in a string or a comment, is none: an
// import declaration, an `export … from` and an `import()` call. Each must name a file of the build as `./name`, an
// `import()` by a string or a template without substitutions. The classes come from the imports written in the build's
// own files: the generated-build loader's two, as Vite writes them, `import()` of
// `` `data:text/javascript;charset=utf-8,${encodeURIComponent(x)}` `` and of `y = URL.createObjectURL(new Blob(…))`, add
// no file, and what the module it is handed as text (a package's compiled or prebuilt module) imports when it runs is no
// edge of the build and is not counted, so a Worker total holds for the module text served for the measured packages. A
// JavaScript file that no root reaches, or an import of any other form fails the inventory, as its class would be a
// guess.
//   node tools/player-gate/artifacts.mjs --app DIR --build NAME > inventory.json
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import ts from "typescript";
import { scriptImports } from "./lib/script-imports.mjs";

/**
 * The imports of the script `source` (named `file` in errors), as `{ name, dynamic }` with `name` the imported file's
 * name; throws for an import whose target is neither a literal `./name` nor, for `import()`, one of the loader's forms.
 */
function importsOf(file, source) {
  const dataAddress = (node) => {
    if (!ts.isTemplateExpression(node) || node.templateSpans.length !== 1) return false;
    const [{ expression, literal }] = node.templateSpans;
    return (
      node.head.text === "data:text/javascript;charset=utf-8," &&
      literal.text === "" &&
      ts.isCallExpression(expression) &&
      expression.questionDotToken === undefined &&
      ts.isIdentifier(expression.expression) &&
      expression.expression.text === "encodeURIComponent" &&
      expression.arguments.length === 1 &&
      !ts.isSpreadElement(expression.arguments[0])
    );
  };
  const blobAddress = (node) => {
    const made = ts.isParenthesizedExpression(node) ? node.expression : node;
    return (
      ts.isBinaryExpression(made) &&
      made.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isCallExpression(made.right) &&
      made.right.expression.getText() === "URL.createObjectURL" &&
      made.right.arguments.length === 1 &&
      ts.isNewExpression(made.right.arguments[0]) &&
      made.right.arguments[0].expression.getText() === "Blob"
    );
  };
  const generatedModule = (node) => node !== undefined && (dataAddress(node) || blobAddress(node));
  const target = (node, what) => {
    const literal =
      node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
    if (!literal || !node.text.startsWith("./") || node.text.slice(2).includes("/"))
      throw new Error(
        `${file}: an ${what} of a form the inventory does not read: ${node?.getText() ?? "none"}`,
      );
    return node.text.slice(2);
  };
  return scriptImports(
    ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS),
  )
    .filter(({ specifier, dynamic }) => !dynamic || !generatedModule(specifier))
    .map(({ specifier, dynamic }) => ({
      name: target(specifier, dynamic ? "import()" : "import"),
      dynamic,
    }));
}

/** The classes of each file of the build in `app`, by its path there; throws for a file it cannot class. */
export function fileClasses(app) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (!name.endsWith(".map")) files.push(relative(app, path));
    }
  };
  walk(app);
  const text = (file) => readFileSync(join(app, file), "utf8");
  const byName = new Map(files.map((file) => [file.split("/").at(-1), file]));
  const isScript = (file) => file.endsWith(".js");
  /** Each script's imports, by output path. */
  const edges = new Map(
    files.filter(isScript).map((file) => [
      file,
      importsOf(file, text(file)).map(({ name, dynamic }) => {
        const path = byName.get(name);
        if (path === undefined)
          throw new Error(`${file}: imports ./${name}, which the build does not hold`);
        return { path, dynamic };
      }),
    ]),
  );
  /** `roots` and what they import, statically, or also by `import()` when `dynamic`. */
  const closure = (roots, dynamic) => {
    const seen = new Set();
    const visit = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const edge of edges.get(file) ?? []) if (dynamic || !edge.dynamic) visit(edge.path);
    };
    for (const root of roots) visit(root);
    return seen;
  };

  /** The files of each class of the page `page`, a class named with `prefix`. */
  const pageClasses = (page, prefix) => {
    const named = [...text(page).matchAll(/(?:src|href)="[^"]*\/([^"/]+)"/gu)]
      .map((match) => byName.get(match[1]))
      .filter((file) => file !== undefined);
    const eager = closure([page, ...named], false);
    const lazy = [...closure(eager, true)].filter((file) => !eager.has(file));
    return [
      [`${prefix}eager`, eager],
      [`${prefix}lazy`, new Set(lazy)],
    ];
  };
  const worker = closure(
    files.filter((file) => /worker/iu.test(file.split("/").at(-1))),
    true,
  );
  const classes = [
    ...pageClasses("index.html", ""),
    ["Worker", worker],
    // (a build from before the hosted Playroom has none)
    ...(files.includes("parent.html") ? pageClasses("parent.html", "parent ") : []),
  ];
  const classesOf = (file) =>
    classes.filter(([, members]) => members.has(file)).map(([name]) => name);
  const unreached = files.filter((file) => isScript(file) && classesOf(file).length === 0);
  if (unreached.length > 0)
    throw new Error(`no root reaches ${unreached.join(", ")}: their class is unknown`);
  return new Map(
    files.sort().map((file) => {
      const own = classesOf(file);
      return [file, own.length > 0 ? own : ["lazy"]];
    }),
  );
}

/** The inventory of the build in `app`, named `build`; throws for a file it cannot class. */
export function inventoryOf(app, build) {
  const inventory = [...fileClasses(app)].map(([file, classes]) => {
    const bytes = readFileSync(join(app, file));
    return {
      file,
      classes,
      raw: bytes.length,
      gzip: gzipSync(bytes, { level: 9 }).length,
      brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } })
        .length,
    };
  });
  const totals = {};
  const add = (name, entry) => {
    totals[name] ??= { raw: 0, gzip: 0, brotli: 0 };
    for (const size of ["raw", "gzip", "brotli"]) totals[name][size] += entry[size];
  };
  for (const entry of inventory) {
    for (const name of entry.classes) add(name, entry);
    add("all, each file once", entry);
  }
  return { build, files: inventory, totals };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { app: { type: "string" }, build: { type: "string" } } });
  if (!values.app || !values.build) throw new Error("usage: artifacts.mjs --app DIR --build NAME");
  console.log(JSON.stringify(inventoryOf(values.app, values.build), null, 2));
}
