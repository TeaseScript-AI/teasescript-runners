import { posix } from "node:path";
import ts from "typescript";
import { HTML_ENTRIES, isTextSource } from "./inputs.mjs";

const DEV_PREVIEW = "player/vue/src/development/DevelopmentPreview.vue";
const CSS = "player/vue/src/style.css";
const BUILD_LOADER = "player/engine-bridge/build-source.ts";
/** The one address `BUILD_LOADER` imports that is no file, its line breaks as spaces: a module it makes of its text. */
const MADE_MODULE =
  '"process" in globalThis ? `data:text/javascript;charset=utf-8,${encodeURIComponent(moduleText)}` : (blob = URL.createObjectURL(new Blob([moduleText], { type: "text/javascript" })))';
const VUE_CONFIG = "player/vue/tsconfig.json";
const VITE_CONFIG = "player/vue/vite.config.ts";
const SUPPORT = new Set([
  "player/vue/vite.config.ts",
  "player/vue/vite.test-modules.config.ts",
  "player/vue/test-modules-sources.ts",
  "player/vue/reka-scroll-thumb-patch.ts",
  "player/engine-bridge/node-client.ts",
  "player/engine-bridge/node-port.ts",
  "player/engine-bridge/node-worker.ts",
]);
const local = (name) => /^(?:\.{1,2}(?:\/|$)|\/|@\/|#)/u.test(name);

function urlInput(node) {
  if (!node || !ts.isNewExpression(node) || node.expression.getText() !== "URL") return;
  const [path, base] = node.arguments ?? [];
  if (path && ts.isStringLiteralLike(path) && base?.getText() === "import.meta.url")
    return path.text;
}

function objectField(object, key) {
  return object && ts.isObjectLiteralExpression(object)
    ? object.properties.find(
        (member) =>
          ts.isPropertyAssignment(member) &&
          member.name.getText().replace(/^['"]|['"]$/gu, "") === key,
      )?.initializer
    : undefined;
}

function configuration(reader, problem) {
  const root = reader.read("tsconfig.json");
  if (root) {
    const parsed = ts.parseConfigFileTextToJson("tsconfig.json", root);
    if (
      parsed.error ||
      parsed.config.extends ||
      parsed.config.compilerOptions?.paths ||
      parsed.config.compilerOptions?.baseUrl
    )
      problem("tsconfig.json", 1, "root TypeScript resolution configuration");
  }
  const config = reader.read(VUE_CONFIG);
  const vite = reader.read(VITE_CONFIG);
  if (!config && !vite && !HTML_ENTRIES.some(reader.has)) return "player/vue/src";
  const paths =
    config && ts.parseConfigFileTextToJson(VUE_CONFIG, config).config?.compilerOptions?.paths;
  const alias =
    paths?.["@/*"]?.length === 1 && paths["@/*"][0].endsWith("/*")
      ? posix.join("player/vue", paths["@/*"][0].slice(0, -2))
      : undefined;
  if (!alias || Object.keys(paths).length !== 1) problem(VUE_CONFIG, 1, "Vue TypeScript alias");
  if (vite) {
    const tree = ts.createSourceFile(VITE_CONFIG, vite, ts.ScriptTarget.Latest, true);
    let root;
    function find(node) {
      if (ts.isCallExpression(node) && node.expression.getText() === "defineConfig") {
        const config = node.arguments[0];
        root =
          config &&
          (ts.isArrowFunction(config) || ts.isFunctionExpression(config)) &&
          ts.isParenthesizedExpression(config.body)
            ? config.body.expression
            : config;
      }
      if (!root) ts.forEachChild(node, find);
    }
    find(tree);
    const aliases = objectField(objectField(root, "resolve"), "alias");
    const actual = fileUrl(objectField(aliases, "@"));
    if (
      !actual ||
      posix.join("player/vue", actual) !== alias ||
      !ts.isObjectLiteralExpression(aliases) ||
      aliases.properties.length !== 1
    )
      problem(VITE_CONFIG, 1, "Vite Playroom alias");
    const entries = objectField(
      objectField(objectField(root, "build"), "rolldownOptions"),
      "input",
    );
    for (const entry of HTML_ENTRIES) {
      if (
        fileUrl(objectField(entries, posix.basename(entry, ".html"))) !==
        `./${posix.basename(entry)}`
      )
        problem(VITE_CONFIG, 1, entry);
    }
    if (
      !entries ||
      !ts.isObjectLiteralExpression(entries) ||
      entries.properties.length !== HTML_ENTRIES.length
    )
      problem(VITE_CONFIG, 1, "Playroom HTML entry set");
  } else {
    problem(VITE_CONFIG, 1, "Playroom Vite configuration");
  }
  for (const entry of HTML_ENTRIES) if (!reader.has(entry)) problem(entry, 1, entry);
  return alias;
}

function fileUrl(node) {
  return node && ts.isCallExpression(node) && node.expression.getText() === "fileURLToPath"
    ? urlInput(node.arguments[0])
    : undefined;
}

function resolveTextModule(reader, alias, from, name) {
  if (!local(name)) return { external: true };
  const path =
    name.startsWith("@/") && alias
      ? posix.join(alias, name.slice(2))
      : name.startsWith("/src/") && from.endsWith(".html")
        ? posix.join("player/vue", name.slice(1))
        : /^\.{1,2}(?:\/|$)/u.test(name)
          ? posix.join(posix.dirname(from), name)
          : "";
  if (path === CSS && reader.has(path)) return { asset: true };
  if (path === DEV_PREVIEW && from === "player/vue/src/main.ts") return { asset: true };
  const extension = posix.extname(path);
  const suffixes = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".vue", ".d.ts"];
  const substituted =
    {
      ".js": [".ts", ".tsx", ".d.ts"],
      ".mjs": [".mts", ".d.mts"],
      ".cjs": [".cts", ".d.cts"],
      ".jsx": [".tsx"],
    }[extension] ?? [];
  const candidates = [
    path,
    ...substituted.map((suffix) => path.slice(0, -extension.length) + suffix),
    ...(!extension ? suffixes.flatMap((suffix) => [path + suffix, `${path}/index${suffix}`]) : []),
  ];
  return { file: candidates.find((candidate) => isTextSource(candidate) && reader.has(candidate)) };
}

function references(tree, found, unsupported) {
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) found(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      found(node.argument.literal);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      found(node.moduleReference.expression);
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) found(node.arguments[0]);
      if (
        node.expression.getText() === "import.meta.glob" ||
        node.expression.getText() === "require"
      )
        unsupported(node);
    } else if (ts.isNewExpression(node) && node.expression.getText() === "Worker") {
      const path = urlInput(node.arguments?.[0]);
      const type = objectField(node.arguments?.[1], "type");
      if (path && type && ts.isStringLiteralLike(type) && type.text === "module")
        found(node.arguments[0].arguments[0]);
      else unsupported(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

export function loadClosure(reader, table, makeDocument, problem) {
  const alias = configuration(reader, problem);
  const inputs = new Map();
  const documents = [];
  const pending = new Map(
    reader
      .files(
        (path) =>
          path.startsWith("player/") &&
          isTextSource(path) &&
          !SUPPORT.has(path) &&
          !path.startsWith("player/vue/src/development/"),
        ["player"],
      )
      .map((path) => [path, "Playroom source"]),
  );
  for (const rule of table.producers ?? []) {
    if (isTextSource(rule.file) && reader.has(rule.file))
      pending.set(rule.file, "Producer declaration");
  }
  const resolveModule = (from, name) => resolveTextModule(reader, alias, from, name).file;
  while (pending.size) {
    const files = [...pending.keys()];
    const bodies = reader.readFiles?.(files) ?? files.map(reader.read);
    const batch = new Map(pending);
    pending.clear();
    for (const [index, path] of files.entries()) {
      inputs.set(path, batch.get(path));
      let document;
      try {
        document = makeDocument(path, bodies[index], table);
      } catch (error) {
        problem(
          path,
          error.loc?.start?.line ?? error.line ?? 1,
          error.message,
          "cannot classify template text",
        );
        continue;
      }
      documents.push(document);
      for (const { offset, form } of document.vue?.unsupportedScripts ?? [])
        problem(path, document.line(offset), form);
      for (const diagnostic of document.tree.parseDiagnostics) {
        const offset =
          document.originalOffset(diagnostic.start) ??
          document.originalOffset(diagnostic.start - 1);
        if (offset !== undefined)
          problem(
            path,
            document.line(offset),
            ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
          );
      }
      function edge(specifier, offset) {
        const { file, asset, external } = resolveTextModule(reader, alias, path, specifier);
        if (file) {
          if (!inputs.has(file) && !batch.has(file) && !pending.has(file)) pending.set(file, path);
        } else if (!asset && !external) {
          problem(path, document.line(offset), specifier);
        }
      }
      for (const script of document.vue?.entryScripts ?? []) edge(script.path, script.offset);
      references(
        document.tree,
        (node) => {
          const offset = node && document.originalOffset(node.getStart());
          if (offset === undefined) return;
          if (ts.isStringLiteralLike(node)) edge(node.text, offset);
          else if (!(
            path === BUILD_LOADER && node.getText().replaceAll(/\s+/gu, " ") === MADE_MODULE
          ))
            problem(path, document.line(offset), node.getText());
        },
        (node) => {
          const offset = document.originalOffset(node.getStart());
          if (offset !== undefined) problem(path, document.line(offset), node.getText());
        },
      );
    }
  }
  for (const file of [VUE_CONFIG, VITE_CONFIG, "tsconfig.json", "player/text-slots.json"]) {
    if (reader.has(file)) inputs.set(file, "Resolver configuration");
  }
  return { documents, inputs, resolveModule };
}
