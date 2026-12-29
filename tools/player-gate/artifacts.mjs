// The artifact inventory of one Playroom build: each served file of its output (source maps left out) with its raw,
// gzip and brotli size, and its classes:
// - eager: what `index.html` names, and the files those import statically;
// - Worker: each Worker entry (a file whose name says Worker), and the files it imports, statically or by `import()`;
// - lazy: the rest of what `index.html`'s files reach by `import()`, and every file that is not JavaScript.
// A file in two classes is listed once, under both, and counted once in the overall total. Imports are read from each
// file's syntax tree (TypeScript's parser), so text that only looks like one, in a string or a comment, is none: an
// import declaration, an `export … from` and an `import()` call. Each must name a file of the build as `./name`, an
// `import()` by a string or a template without substitutions. The classes come from the imports written in the build's
// own files: the generated-build loader's `import()` of
// `` `data:text/javascript;charset=utf-8,${encodeURIComponent(x)}` `` adds no file, and what the module it is handed as
// data (a package's compiled or prebuilt module) imports when it runs is no edge of the build and is not counted, so a
// Worker total holds for the module text served for the measured packages. A JavaScript file that no root reaches, or
// an import of any other form, `data:` ones included, fails the inventory, as its class would be a guess.
//   node tools/player-gate/artifacts.mjs --app DIR --build NAME > inventory.json
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import ts from "typescript";
import { scriptImports } from "./lib/script-imports.mjs";

/**
 * The imports of the script `source` (named `file` in errors), as `{ name, dynamic }` with `name` the imported file's
 * name; throws for an import whose target is neither a literal `./name` nor, for `import()`, the loader's `data:` form.
 */
function importsOf(file, source) {
  const generatedModule = (node) => {
    if (node === undefined || !ts.isTemplateExpression(node) || node.templateSpans.length !== 1)
      return false;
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

/** The inventory of the build in `app`, named `build`; throws for a file it cannot class. */
export function inventoryOf(app, build) {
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

  const named = [...text("index.html").matchAll(/(?:src|href)="[^"]*\/([^"/]+)"/gu)]
    .map((match) => byName.get(match[1]))
    .filter((file) => file !== undefined);
  const eager = closure(["index.html", ...named], false);
  const lazy = closure(eager, true);
  const worker = closure(
    files.filter((file) => /worker/iu.test(file.split("/").at(-1))),
    true,
  );
  const unreached = files.filter((file) => isScript(file) && !lazy.has(file) && !worker.has(file));
  if (unreached.length > 0)
    throw new Error(`no root reaches ${unreached.join(", ")}: their class is unknown`);
  const inventory = files.sort().map((file) => {
    const bytes = readFileSync(join(app, file));
    const classes = [
      eager.has(file) && "eager",
      worker.has(file) && "Worker",
      !eager.has(file) && (lazy.has(file) || !isScript(file)) && "lazy",
    ].filter(Boolean);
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
