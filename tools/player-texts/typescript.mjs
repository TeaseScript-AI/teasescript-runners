import { basename, posix } from "node:path";
import ts from "typescript";
import { branchConditions } from "./audience.mjs";
import { renderTargets } from "./surfaces.mjs";
import { kebab, readVue } from "./vue.mjs";
import {
  keyAlternatives,
  nativeDeclaration,
  propertyName,
  receiverIdentity,
  vueImport,
} from "./trace.mjs";

const virtualPath = (file) =>
  file.endsWith(".vue") || file.endsWith(".html") ? `${file}.ts` : file;

const vueTypes = `
declare const refBrand: unique symbol;
export interface Ref<T = any> { value: T; [refBrand]: true }
export interface ShallowRef<T = any> extends Ref<T> {}
export interface ComputedRef<T = any> extends Ref<T> {}
export function ref<T>(value: T): Ref<T>;
export function ref<T = any>(): Ref<T | undefined>;
export const shallowRef: typeof ref;
export function computed<T>(getter: () => T): ComputedRef<T>;
export function computed<T>(options: { get(): T; set(value: T): void }): Ref<T>;
export function watch<T>(source: Ref<T>, callback: (value: T) => void, options?: unknown): void;
export function readonly<T>(value: T): Readonly<T>;
export function reactive<T extends object>(value: T): T;
export function h(...args: unknown[]): unknown;
export const createVNode: typeof h;
export const createApp: typeof h;
export interface EffectScope { run<T>(callback: () => T): T | undefined }
`;
const vueTypeFile = "/__playroom_vue.d.ts";
const virtualizerTypeFile = "/__playroom_virtualizer.d.ts";
const virtualizerTypes = `
export function useVirtualizer<T extends Element, U extends Element>(options: unknown):
  import("vue").Ref<{ getVirtualItems(): readonly { index: number }[] }>;
`;

export function makeDocument(file, source, table) {
  const vue = /\.(?:vue|html)$/u.test(file) ? readVue(file, source, table) : undefined;
  const scripts = vue?.scripts ?? [{ offset: 0, value: source }];
  const segments = [];
  let code = "";
  function append({ offset, value }) {
    const start = code.length;
    code += value;
    segments.push({ start, end: code.length, offset });
  }
  for (const script of scripts) {
    append(script);
    code += "\n";
  }
  if (vue) {
    const script = ts.createSourceFile(file + ".ts", code, ts.ScriptTarget.Latest);
    if (
      file.endsWith(".vue") &&
      !script.statements.some(
        (statement) =>
          ts.isExportAssignment(statement) ||
          statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword),
      )
    )
      code += "export default {};\n";
    code += `declare function __playroomScopedSlot(component: string, slot: string): any;
declare function defineProps<T>(): Readonly<T>;
declare function withDefaults<T, D>(props: T, defaults: D): T & D;
declare function defineModel<T>(name?: string, options?: unknown): import("vue").Ref<T>;
declare function __playroomUnwrap<T>(value: T): T extends import("vue").Ref<infer V> ? V : T;
export {};
`;
    function bindingNames(name) {
      if (ts.isIdentifier(name)) return [name.text];
      return name.elements.flatMap((element) =>
        ts.isBindingElement(element) ? bindingNames(element.name) : [],
      );
    }
    const bindings = script.statements.flatMap((statement) =>
      ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.flatMap((decl) => bindingNames(decl.name))
        : [],
    );
    const macro = script.statements
      .flatMap((statement) =>
        ts.isVariableStatement(statement)
          ? [...statement.declarationList.declarations]
          : [statement],
      )
      .map((statement) => ({
        statement,
        call: ts.isVariableDeclaration(statement)
          ? statement.initializer
          : ts.isExpressionStatement(statement)
            ? statement.expression
            : undefined,
      }))
      .find(({ call }) => {
        if (!call || !ts.isCallExpression(call)) return false;
        return ["defineProps", "withDefaults"].includes(call.expression.getText(script));
      });
    const define =
      macro?.call.expression.getText(script) === "withDefaults"
        ? macro.call.arguments[0]
        : macro?.call;
    const propType = define?.typeArguments?.[0];
    const propNames =
      propType && ts.isTypeLiteralNode(propType)
        ? propType.members.map(({ name }) => propertyName(name))
        : [];
    code += "{\n";
    for (const [index, name] of bindings.entries())
      code += `const __playroomTemplate${index} = __playroomUnwrap(${name});\n`;
    if (propNames.length) {
      const owner =
        ts.isVariableDeclaration(macro.statement) && ts.isIdentifier(macro.statement.name)
          ? macro.statement.name.text
          : macro.call.getText(script);
      code += `const __playroomTemplateProps = ${owner};\n`;
    }
    code += "{\n";
    for (const [index, name] of bindings.entries())
      code += `const ${name} = __playroomTemplate${index};\n`;
    for (const name of propNames)
      if (name && /^[a-z_$][\w$]*$/iu.test(name) && !bindings.includes(name))
        code += `const ${name} = __playroomUnwrap(__playroomTemplateProps.${name});\n`;
    for (const slot of new Set([
      ...vue.slots,
      ...[...vue.mounts, ...vue.outlets].flatMap((mount) => mount.inputs),
    ])) {
      for (const part of [...slot.parts, ...(slot.argument ? [slot.argument] : [])]) {
        code += "{\n";
        for (const { name, iterable, initializer } of slot.bindings) {
          code += iterable
            ? `for (const ${name} of (${iterable})) {\n`
            : `{ const ${name} = ${initializer};\n`;
        }
        for (const guard of slot.guards) code += `if (${guard}) {\n`;
        code += "void (";
        part.start = code.length - 1;
        append(part.kind === "expression" ? part : { ...part, value: JSON.stringify(part.value) });
        code += `);\n${"}".repeat(slot.bindings.length + slot.guards.length + 1)}\n`;
      }
    }
    code += "}}\n";
  }
  const lines = ts.computeLineStarts(source);
  return {
    file,
    component: basename(file, posix.extname(file)),
    tree: ts.createSourceFile(`/${virtualPath(file)}`, code, ts.ScriptTarget.Latest, true),
    vue,
    line(offset) {
      return ts.computeLineOfPosition(lines, offset) + 1;
    },
    position(offset) {
      const { line, character } = ts.computeLineAndCharacterOfPosition(lines, offset);
      return { line: line + 1, column: character + 1 };
    },
    originalOffset(position) {
      const segment = segments.find(({ start, end }) => position >= start && position < end);
      return segment ? segment.offset + position - segment.start : undefined;
    },
  };
}

export function createTextProgram(sources, resolveTextModule) {
  const documents = new Map(sources.map((document) => [virtualPath(document.file), document]));
  const findModule = (file, name) => {
    const resolved = resolveTextModule(file, name);
    if (resolved && documents.has(virtualPath(resolved))) return resolved;
  };
  const options = { target: ts.ScriptTarget.ESNext, strict: true, types: [] };
  const host = ts.createCompilerHost(options);
  const readTypeScriptLib = host.getSourceFile;
  const libExists = host.fileExists;
  const isLib = (name) => /\/typescript\/lib\/lib(?:\..*)?\.d\.ts$/u.test(name);
  host.getCurrentDirectory = () => "/";
  host.fileExists = (file) =>
    documents.has(file.replace(/^\//u, "")) || (isLib(file) && libExists(file));
  host.getSourceFile = (name, target) => {
    if (name === vueTypeFile) return ts.createSourceFile(name, vueTypes, target, true);
    if (name === virtualizerTypeFile)
      return ts.createSourceFile(name, virtualizerTypes, target, true);
    const document = documents.get(name.replace(/^\//u, ""));
    if (document) return document.tree;
    if (isLib(name)) return readTypeScriptLib(name, target);
  };
  host.resolveModuleNames = (names, containingFile) =>
    names.map((name) => {
      if (name === "vue") return { resolvedFileName: vueTypeFile, extension: ts.Extension.Dts };
      if (name === "@tanstack/vue-virtual")
        return { resolvedFileName: virtualizerTypeFile, extension: ts.Extension.Dts };
      const file = findModule(containingFile.replace(/^\//u, ""), name);
      if (file) return { resolvedFileName: `/${virtualPath(file)}`, extension: ts.Extension.Ts };
    });
  const program = ts.createProgram(
    [...documents.keys()].map((file) => `/${file}`),
    options,
    host,
  );
  const checker = program.getTypeChecker();

  function documentOf(node) {
    return documents.get(node.getSourceFile().fileName.slice(1));
  }
  function location(node) {
    const document = documentOf(node);
    const offset = document?.originalOffset(node.getStart());
    if (offset !== undefined) return { file: document.file, line: document.line(offset) };
  }
  function symbol(node) {
    const value = checker.getSymbolAtLocation(node);
    return value?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(value) : value;
  }
  const writes = new Map();
  const refWrites = new Map();
  const unresolvedWrites = new Map();
  const appended = new Map();
  const callers = new Map();
  const mountMap = new Map();
  const inputs = new Map();
  const resolution = { documents, checker, location, symbol, writes, refWrites };
  function mount(target, document, offset, guards, mountInputs, tag, name) {
    if (!target) return;
    if (!mountMap.has(target)) mountMap.set(target, []);
    const context = {
      target,
      component: document.component,
      file: document.file,
      ...document.position(offset),
      guards,
      ...(tag ? { tag } : {}),
      ...(name ? { name } : {}),
    };
    mountMap.get(target).push(context);
    if (!inputs.has(target)) inputs.set(target, []);
    for (const input of mountInputs) inputs.get(target).push({ ...input, context });
    return context;
  }
  for (const tree of program.getSourceFiles()) {
    const document = documentOf(tree);
    if (!document) continue;
    const imports = new Map();
    const externalComponents = new Set();
    for (const statement of tree.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
        continue;
      const name = statement.importClause?.name?.text;
      const target = findModule(document.file, statement.moduleSpecifier.text);
      for (const identifier of importedNames(statement.importClause)) {
        const source = symbol(identifier)?.declarations?.[0];
        const file =
          (source && documentOf(source)?.file) ??
          (identifier.text === name && target?.endsWith(".vue") ? target : undefined);
        if (!file?.endsWith(".vue")) {
          if (!target && !/^(?:\.|@\/|\/)/u.test(statement.moduleSpecifier.text)) {
            externalComponents.add(identifier.text);
            externalComponents.add(kebab(identifier.text).replace(/^-/u, ""));
          }
          continue;
        }
        imports.set(identifier.text, file);
        imports.set(kebab(identifier.text).replace(/^-/u, ""), file);
      }
      if (
        target &&
        !target.endsWith(".vue") &&
        document.file.startsWith("player/vue/src/parent/")
      ) {
        mount(target, document, document.originalOffset(statement.getStart()), [], []);
      }
    }
    for (const script of document.vue?.entryScripts ?? []) {
      const target = findModule(document.file, script.path);
      if (target) mount(target, document, script.offset, [], []);
    }
    document.imports = imports;
    document.externalComponents = externalComponents;
    document.expressions = new Map();
    document.assignments = [];
    document.calls = [];
    document.constructors = [];
    document.callMounts = new Map();
    document.templateMounts = new Map();
    document.returns = [];
    function visit(node) {
      if (ts.isVoidExpression(node) && ts.isParenthesizedExpression(node.expression)) {
        document.expressions.set(node.expression.getStart(), node.expression.expression);
      }
      if (
        ts.isBinaryExpression(node) &&
        [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken].includes(node.operatorToken.kind)
      ) {
        const left = node.left;
        const isRef =
          ts.isPropertyAccessExpression(left) &&
          left.name.text === "value" &&
          !symbol(left.name)?.valueDeclaration?.getSourceFile().fileName.endsWith("/lib.dom.d.ts");
        const computed = ts.isElementAccessExpression(left);
        const members = computed ? keyAlternatives(resolution, left.argumentExpression) : [];
        const keys = computed
          ? members
              .filter((member) => typeof member === "string")
              .map((member) => checker.getTypeAtLocation(left.expression).getProperty(member))
          : [
              symbol(
                isRef ? left.expression : ts.isPropertyAccessExpression(left) ? left.name : left,
              ),
            ];
        if (
          computed &&
          (!members.length ||
            members.some((member) => typeof member !== "string") ||
            keys.some((key) => !key))
        ) {
          const [owner, suffix] = receiverIdentity(resolution, left.expression);
          if (owner) {
            if (!unresolvedWrites.has(owner)) unresolvedWrites.set(owner, new Map());
            const fields = unresolvedWrites.get(owner);
            if (!fields.has(suffix)) fields.set(suffix, []);
            fields.get(suffix).push(node);
          }
        }
        for (const key of keys.filter(Boolean)) {
          const map = isRef ? refWrites : writes;
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(node.right);
        }
        document.assignments.push(node);
      }
      if (ts.isCallExpression(node) && location(node)) {
        document.calls.push(node);
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          nativeDeclaration(checker.getResolvedSignature(node)?.declaration, "push")
        ) {
          const target = symbol(node.expression.expression);
          if (target) {
            if (!appended.has(target)) appended.set(target, []);
            for (const argument of node.arguments) appended.get(target).push(argument);
          }
        }
        if (node.expression.getText() === "defineProps" && node.typeArguments?.[0]) {
          const props = checker.getTypeFromTypeNode(node.typeArguments[0]).getProperties();
          document.propNames = new Set(props.map((member) => kebab(member.getName())));
          document.optionalProps = new Set(
            props
              .filter((member) => member.flags & ts.SymbolFlags.Optional)
              .map((member) => kebab(member.getName())),
          );
          document.props =
            ts.isCallExpression(node.parent) && node.parent.expression.getText() === "withDefaults"
              ? node.parent
              : node;
        }
      }
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && location(node)) {
        if (ts.isNewExpression(node)) document.constructors.push(node);
        const declaration = symbol(node.expression)?.valueDeclaration;
        const signature = ts.isNewExpression(node)
          ? checker.getResolvedSignature(node)?.declaration
          : declaration && ts.isVariableDeclaration(declaration)
            ? declaration.initializer
            : declaration;
        if (signature?.body && location(signature)) {
          if (!callers.has(signature)) callers.set(signature, []);
          callers.get(signature).push(node);
        }
      }
      if (
        ts.isFunctionLike(node) &&
        node.type &&
        node.body &&
        !ts.isBlock(node.body) &&
        location(node)
      ) {
        document.returns.push({ type: node.type, value: node.body });
      } else if (ts.isReturnStatement(node) && node.expression && location(node)) {
        let parent = node.parent;
        while (parent && !ts.isFunctionLike(parent)) parent = parent.parent;
        if (parent?.type) document.returns.push({ type: parent.type, value: node.expression });
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
    for (const item of document.vue?.mounts ?? []) {
      const selector = item.tag === "component" && item.inputs.find((input) => input.name === "is");
      const targets = selector
        ? renderTargets(resolution, document, document.expressions.get(selector.parts[0].start))
        : [{ tag: item.tag, component: imports.get(item.tag) }];
      const mountInputs = item.inputs
        .filter((input) => input !== selector)
        .map((input) => ({
          document,
          name: input.name,
          part: input.parts[0],
          argument: input.argument,
        }));
      const mounted = targets.map((target) => ({
        ...target,
        context: mount(
          target.component,
          document,
          item.offset,
          item.guards,
          mountInputs,
          target.tag,
          item.name,
        ),
      }));
      document.templateMounts.set(item, mounted);
    }
    for (const call of document.calls) {
      const method = vueImport(resolution, call.expression);
      if (!["h", "createVNode", "createApp"].includes(method)) continue;
      const [target, props] = call.arguments;
      const targets = renderTargets(resolution, document, target);
      document.callMounts.set(
        call,
        targets.map((entry) => ({
          ...entry,
          context: mount(
            entry.component,
            document,
            document.originalOffset(call.getStart()),
            branchConditions(call, location),
            props ? [{ document, value: props }] : [],
            entry.tag,
          ),
        })),
      );
    }
  }
  return {
    documents,
    checker,
    location,
    symbol,
    writes,
    refWrites,
    unresolvedWrites,
    appended,
    mountMap,
    inputs,
    callers,
  };
}

function importedNames(clause) {
  return [
    ...(clause?.name ? [clause.name] : []),
    ...(clause?.namedBindings && ts.isNamedImports(clause.namedBindings)
      ? clause.namedBindings.elements.map(({ name }) => name)
      : []),
  ];
}
