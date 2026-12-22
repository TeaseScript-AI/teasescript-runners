import { createRequire } from "node:module";
import { parse as parseSfc } from "vue/compiler-sfc";

const require = createRequire(import.meta.url);
const fromVue = createRequire(require.resolve("vue/compiler-sfc"));
const fromSfc = createRequire(fromVue.resolve("@vue/compiler-sfc/package.json"));
const { parse: parseTemplate, NodeTypes } = fromSfc("@vue/compiler-dom");
const { ELEMENT, TEXT, INTERPOLATION, ATTRIBUTE, DIRECTIVE, COMMENT } = NodeTypes;
const literalDelimiters = ["\0{", "}\0"];

export const compact = (value) => value.replace(/\s+/gu, " ").trim();
export const kebab = (value) => value.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);

export function elementTextField(table, tag, name, inputType) {
  if (
    tag === "input" &&
    name === "value" &&
    ["date", "time", "datetime-local", "month", "week"].includes(inputType)
  )
    return false;
  return table.attributes.includes(name) || !!table.tagAttributes?.[tag]?.includes(name);
}

function staticAttribute(node, name) {
  return node.props.find((prop) => prop.type === ATTRIBUTE && prop.name === name)?.value?.content;
}

function slotName(node, prop, table) {
  if (prop.type === DIRECTIVE && ["text", "html"].includes(prop.name)) return prop.name;
  const name = prop.type === ATTRIBUTE ? prop.name : prop.arg?.content;
  if (prop.type === DIRECTIVE && (prop.name !== "bind" || !prop.arg?.isStatic)) return;
  if (!name || name.startsWith("data-")) return;
  if (
    elementTextField(table, node.tag, name, staticAttribute(node, "type")) ||
    (node.tagType === 1 && table.props.includes(kebab(name)))
  ) {
    return name;
  }
}

function directive(node, ...names) {
  return node.props.find((prop) => prop.type === DIRECTIVE && names.includes(prop.name));
}

export function readVue(file, source, table) {
  const html = file.endsWith(".html");
  const { descriptor, errors } = html
    ? { descriptor: {}, errors: [] }
    : parseSfc(source, { filename: file });
  if (errors.length) {
    const [error] = errors;
    throw Object.assign(new Error(error.message ?? error), { loc: error.loc });
  }
  const mounts = [];
  const slots = [];
  const outlets = [];
  const entryScripts = [];
  const scripts = [];
  const unsupportedScripts = [];
  const sites = new Map();

  function visitChildren(parent, guards, bindings, parentComponent, path = "") {
    const chain = [];
    const siblings = new Map();
    let runs = 0;
    let parts = [];
    function flush() {
      const value = compact(
        parts.map((part) => (part.kind === "text" ? part.value : "{{ }}")).join(""),
      );
      if (value) {
        sites.set(parts[0].offset, `${path}/content[${runs++}]`);
        slots.push({
          kind: "content",
          tag: parent.tag ?? "template",
          guards,
          bindings,
          parts,
          offset: parts[0].offset,
        });
      }
      parts = [];
    }
    for (const node of parent.children) {
      if (node.type === COMMENT) continue;
      if (node.type === TEXT || node.type === INTERPOLATION) {
        if (node.type === INTERPOLATION) {
          parts.push({
            kind: "expression",
            offset: node.content.loc.start.offset,
            value: node.content.content,
          });
        } else {
          parts.push({ kind: "text", offset: node.loc.start.offset, value: node.content });
        }
        if (node.type === INTERPOLATION || compact(node.content)) chain.length = 0;
        continue;
      }
      flush();
      if (node.type !== ELEMENT) continue;
      const count = siblings.get(node.tag) ?? 0;
      siblings.set(node.tag, count + 1);
      const site = `${path}/${node.tag}[${count}]`;
      sites.set(node.loc.start.offset, site);
      for (const [index, prop] of node.props.entries())
        sites.set(prop.loc.start.offset, `${site}/attribute[${index}]`);
      const branch = directive(node, "if", "else-if", "else");
      if (!branch || branch.name === "if") chain.length = 0;
      const local = chain.map((condition) => `!(${condition})`);
      if (branch?.exp) {
        const condition = compact(branch.exp.content);
        local.push(condition);
        chain.push(condition);
      }
      const show = directive(node, "show");
      if (show?.exp) local.push(compact(show.exp.content));
      const here = [...guards, ...local];
      const scope = [...bindings];
      const loop = directive(node, "for")?.forParseResult;
      if (loop?.value?.content) {
        scope.push({ name: loop.value.content, iterable: loop.source.content });
        for (const index of [loop.key, loop.index]) {
          if (index?.content) scope.push({ name: index.content, initializer: "0" });
        }
      }
      const slot = directive(node, "slot");
      const component =
        node.tagType === 1 && !["slot", "template"].includes(node.tag) ? node.tag : parentComponent;
      if (slot?.exp?.content) {
        const name = slot.arg?.isStatic ? slot.arg.content : slot.arg ? "" : "default";
        scope.push({
          name: slot.exp.content,
          initializer: `__playroomScopedSlot(${JSON.stringify(component ?? "")}, ${JSON.stringify(name)})`,
        });
      }
      const inputs = [];
      const outlet = node.tag === "slot";
      if (outlet) {
        const name = node.props.find((prop) => prop.type === ATTRIBUTE && prop.name === "name");
        if (
          !node.props.some(
            (prop) =>
              prop.type === DIRECTIVE && prop.name === "bind" && prop.arg?.content === "name",
          )
        ) {
          outlets.push({ name: name?.value?.content ?? "default", inputs });
        }
      }
      if (html && node.tag === "script") {
        const attr = (name) =>
          node.props.find((prop) => prop.type === ATTRIBUTE && prop.name === name)?.value;
        const path = attr("src");
        const type = attr("type")?.content;
        if (
          type === undefined ||
          ["module", "text/javascript", "application/javascript"].includes(type)
        ) {
          if (path) entryScripts.push({ path: path.content, offset: path.loc.start.offset });
          else if (node.children.length) {
            const offset = node.children[0].loc.start.offset;
            if (scripts.length)
              unsupportedScripts.push({ offset, form: "additional inline script scope" });
            else
              scripts.push({
                offset,
                value: node.children.map((child) => child.loc.source).join(""),
              });
          }
        }
      }
      if (node.tagType === 1 && !outlet) {
        const name = ["name", "id", "ref"]
          .map(
            (key) =>
              node.props.find((prop) => prop.type === ATTRIBUTE && prop.name === key)?.value
                ?.content,
          )
          .find(Boolean);
        mounts.push({ tag: node.tag, name, offset: node.loc.start.offset, guards: here, inputs });
      }
      for (const prop of node.props) {
        const name = slotName(node, prop, table);
        if (prop.type === ATTRIBUTE && prop.value) {
          const input = {
            kind: "attribute",
            tag: node.tag,
            name: prop.name,
            guards: here,
            bindings: scope,
            offset: prop.loc.start.offset,
            parts: [
              { kind: "text", offset: prop.value.loc.start.offset, value: prop.value.content },
            ],
          };
          if (name && !outlet) slots.push(input);
          if (node.tagType === 1 || outlet) inputs.push(input);
        } else if (
          prop.type === DIRECTIVE &&
          (prop.exp || (prop.name === "bind" && prop.arg?.isStatic)) &&
          (name || (prop.name === "bind" && prop.arg?.isStatic))
        ) {
          const input = {
            kind: "binding",
            tag: node.tag,
            name: name ?? prop.arg.content,
            guards: here,
            bindings: scope,
            offset: prop.loc.start.offset,
            parts: [
              {
                kind: "expression",
                offset: (prop.exp ?? prop.arg).loc.start.offset,
                value:
                  prop.exp?.content ??
                  prop.arg.content.replace(/-([a-z])/gu, (_, letter) => letter.toUpperCase()),
              },
            ],
          };
          if (name && !outlet) slots.push(input);
          if (prop.name === "bind" && (node.tagType === 1 || outlet)) inputs.push(input);
        } else if (prop.type === DIRECTIVE && prop.name === "bind" && prop.exp && !prop.arg) {
          const input = {
            kind: "spread",
            tag: node.tag,
            inputType: staticAttribute(node, "type"),
            guards: here,
            bindings: scope,
            offset: prop.loc.start.offset,
            parts: [
              { kind: "expression", offset: prop.exp.loc.start.offset, value: prop.exp.content },
            ],
          };
          if (!outlet) slots.push(input);
          if (node.tagType === 1 || outlet) inputs.push(input);
        } else if (
          prop.type === DIRECTIVE &&
          prop.name === "bind" &&
          prop.exp &&
          prop.arg &&
          !prop.arg.isStatic
        ) {
          const input = {
            kind: "dynamic-attribute",
            tag: node.tag,
            inputType: staticAttribute(node, "type"),
            guards: here,
            bindings: scope,
            offset: prop.loc.start.offset,
            argument: {
              kind: "expression",
              offset: prop.arg.loc.start.offset + 1,
              value: prop.arg.content,
            },
            parts: [
              { kind: "expression", offset: prop.exp.loc.start.offset, value: prop.exp.content },
            ],
          };
          if (!outlet) slots.push(input);
          if (node.tagType === 1 || outlet) inputs.push(input);
        }
      }
      if (!["script", "style"].includes(node.tag))
        visitChildren(node, here, scope, component, site);
    }
    flush();
  }

  const template = html
    ? parseTemplate(source, { comments: false, delimiters: literalDelimiters })
    : descriptor.template?.ast;
  if (template) visitChildren(template, [], []);
  for (const block of [descriptor.script, descriptor.scriptSetup].filter(Boolean)) {
    if (block.src) {
      const offset = block.loc.start.offset;
      entryScripts.push({ path: block.src, offset });
      scripts.push({ offset, value: `export { default } from ${JSON.stringify(block.src)};` });
    } else scripts.push({ offset: block.loc.start.offset, value: block.content });
  }
  return { mounts, slots, outlets, scripts, entryScripts, unsupportedScripts, sites };
}

export function literalHtmlText(source, table) {
  const values = [];
  function visit(node) {
    if (node.type === TEXT) values.push(compact(node.content));
    if (node.type === ELEMENT && ["script", "style"].includes(node.tag)) return;
    for (const attribute of node.props ?? []) {
      if (
        attribute.type === ATTRIBUTE &&
        attribute.value &&
        elementTextField(table, node.tag, attribute.name, staticAttribute(node, "type"))
      )
        values.push(compact(attribute.value.content));
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(parseTemplate(source, { comments: false, delimiters: literalDelimiters }));
  return values.filter(Boolean);
}
