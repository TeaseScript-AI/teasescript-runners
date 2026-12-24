import { basename } from "node:path";
import ts from "typescript";
import { audienceRules, branchConditions, mountContexts } from "./audience.mjs";
import { loadClosure } from "./closure.mjs";
import { PLAYER_TEXT_TABLE as TABLE, SOURCE_ROOTS } from "./inputs.mjs";
import { producerSites } from "./producers.mjs";
import { originIndex, siteId, sourceIdentity, syntaxPath } from "./origins.mjs";
import { quotedTexts } from "./quotes.mjs";
import {
  classifyProp,
  domInputType,
  domMember,
  domProperty,
  domReceiver,
  domTag,
  inputKeys,
  knownNonText,
  possibleKeys,
  renderInputType,
} from "./surfaces.mjs";
import { sourceReader } from "./sources.mjs";
import {
  ANY_KEY,
  definiteKeys,
  keyAlternatives,
  propertyName,
  PROPERTY_NAMES,
  TEXT_FIELDS,
  traceText,
  vueImport,
} from "./trace.mjs";
import { createTextProgram, makeDocument } from "./typescript.mjs";
import { compact, elementTextField, kebab, literalHtmlText } from "./vue.mjs";

function slotKey(slot) {
  return `${slot.tag}${slot.name ? ` @${slot.name}` : ""}`;
}

function unique(values, key) {
  return [...new Map(values.map((value) => [key(value), value])).values()];
}

export function inventory(root, ref, { includeDocs = true, explain = false } = {}) {
  const reader = sourceReader(root, ref, [
    ...SOURCE_ROOTS,
    "tsconfig.json",
    ...(includeDocs ? ["docs/ui"] : []),
  ]);
  const snapshotTable = reader.read(TABLE);
  if (!snapshotTable && reader.previouslyRegistered?.(TABLE)) {
    return {
      entries: [],
      residuals: [],
      problems: [
        {
          file: TABLE,
          line: 1,
          diagnostic: "missing registered Playroom text table",
          expression: ref,
        },
      ],
    };
  }
  const contents =
    snapshotTable ?? (ref ? sourceReader(root, undefined, []).read(TABLE) : undefined);
  if (!contents) throw new Error(`Missing ${TABLE}`);
  const table = JSON.parse(contents);
  const problems = [];
  const closure = loadClosure(
    reader,
    table,
    makeDocument,
    (file, line, expression, diagnostic = "cannot resolve Playroom text input") =>
      problems.push({ file, line, expression, diagnostic, origin: { file, line } }),
  );
  const program = createTextProgram(closure.documents, closure.resolveModule);
  const producers = producerSites(
    program,
    table,
    !!ref && !snapshotTable ? (file) => !reader.has(file) : () => false,
    (file, line, expression) =>
      problems.push({ file, line, expression, diagnostic: "cannot resolve text producer" }),
  );
  const docs = includeDocs
    ? reader.files((path) => path.startsWith("docs/ui/") && path.endsWith(".md"))
    : [];
  const docQuotes = (reader.readFiles?.(docs) ?? docs.map(reader.read)).map(quotedTexts);
  const entries = [];
  const residuals = [];
  const resolveOrigin = originIndex(table);
  const originFacts = explain ? [] : undefined;
  const slots = explain ? [] : undefined;
  const audience = audienceRules(table);
  const { debugGuards } = audience;
  const contextsOf = mountContexts(program.mountMap, audience);
  const componentFiles = new Map(
    Array.from(program.documents.values())
      .filter((document) => document.file.endsWith(".vue"))
      .map((document) => [document.component, document.file]),
  );
  function isTextField(tag, key, inputType) {
    if (tag === "input" && key === "value") return elementTextField(table, tag, key, inputType);
    return elementTextField(table, tag, key, inputType) || table.props.includes(kebab(key));
  }

  function quotes(text) {
    if (text.includes("{{")) return [];
    return docs.filter((_, index) => docQuotes[index].has(text));
  }

  for (const document of program.documents.values()) {
    function outcome(slot, disposition, origin, expression) {
      slot.outcomes?.push({ disposition, origin, ...(expression ? { expression } : {}) });
    }

    function inspect(part, slot, keys) {
      const { offset } = slot;
      const at = { file: document.file, line: document.line(offset) };
      const original = part.value;
      const source = compact(original);
      const expressions = [];
      const direct = [];
      let receivingSite;
      const htmlDiagnostic = slot.html
        ? "cannot classify DOM text sink"
        : slot.name === "html" && slot.kind === "binding"
          ? "cannot classify template text"
          : undefined;
      function record(text, location, node, mounts = []) {
        if (htmlDiagnostic) {
          if (node && !ts.isStringLiteralLike(node)) {
            reject(slot, htmlDiagnostic, source);
            return;
          }
          try {
            const fragments = literalHtmlText(text, table);
            if (!fragments.length) outcome(slot, "non-text", location);
            for (const fragment of fragments) recordText(fragment, location, node, mounts, true);
          } catch {
            reject(slot, htmlDiagnostic, source);
          }
          return;
        }
        recordText(text, location, node, mounts);
      }
      function recordText(text, location, node, mounts, literal = false) {
        text = compact(text);
        if (!text) outcome(slot, "non-text", location);
        if (text)
          direct.push({
            text,
            location,
            guards: node ? branchConditions(node, program.location) : [],
            mounts: mounts.slice(),
            literal: literal || !node || ts.isStringLiteralLike(node),
            inline:
              !node ||
              (location.file === at.file &&
                location.line >= document.line(part.offset) &&
                location.line <= document.line(part.offset + original.length)),
          });
      }
      function unknown(node, path, location, mounts, operand = false, callback) {
        if (htmlDiagnostic) {
          reject(slot, htmlDiagnostic, source);
          return false;
        }
        const identity = sourceIdentity(program, location, node, path, callback);
        const destination = `${at.file}#${slotKey(slot)}`;
        receivingSite ??= siteId(
          destination,
          document.vue?.sites.get(slot.offset) ?? syntaxPath(part.node),
          slot.surface ?? slot.kind,
          slot.guards,
          slot.parts.map((part) => compact(part.value)),
        );
        const expression =
          compact(node.getText()) +
          path.map((key) => (typeof key === "symbol" ? "[*]" : `.${key}`)).join("");
        const rule = resolveOrigin(identity, destination, receivingSite);
        const disposition =
          rule?.kind === "excluded"
            ? "non-text"
            : rule?.kind === "unclassified" || !rule
              ? "failure"
              : rule.kind;
        outcome(slot, disposition, location, expression);
        if (originFacts)
          originFacts.push({
            ...identity,
            destination,
            receivingSite,
            at,
            disposition,
            ...(rule?.registered ? { registered: rule.registered } : {}),
            origin: location,
            operand,
          });
        if (rule?.kind === "opaque") {
          residuals.push({
            ...identity,
            at,
            origin: location,
            destination,
            receivingSite,
            description: rule.description,
            issue: rule.issue,
          });
          return false;
        }
        if (rule?.kind === "excluded") return true;
        if (rule?.kind === "external") {
          expressions.push({
            source,
            reason: rule.description,
            guards: branchConditions(node, program.location),
            mounts: mounts.slice(),
            origin: location,
          });
          return true;
        }
        problems.push({
          ...at,
          slot: slotKey(slot),
          expression: source,
          unresolved: expression,
          origin: location,
          ...(operand ? { operand: true } : {}),
          ...(rule?.kind === "unclassified" && (rule.registered === "opaque" || !rule.registered)
            ? { opaque: true }
            : {}),
          ...(rule?.pin ? { pin: rule.pin } : {}),
        });
      }
      const node = part.node ?? document.expressions.get(part.start);
      if (part.kind === "text")
        record(original, { file: document.file, line: document.line(part.offset) });
      else if (!node && htmlDiagnostic) reject(slot, htmlDiagnostic, source);
      else if (!node) {
        outcome(slot, "failure", at, source);
        problems.push({
          ...at,
          slot: slotKey(slot),
          expression: source,
          unresolved: "cannot parse expression",
          origin: at,
        });
      } else {
        traceText(program, node, keys, at, {
          text: record,
          children: slot.children,
          unknown,
          absent(location, node) {
            outcome(slot, "non-text", location, node.getText());
          },
          isTextField: (key) => isTextField(slot.tag, key, slot.inputType),
          forwardCalls: table.forwardCalls ?? {},
          callerParameters: !!slot.producer,
          props(call, path, next) {
            if (!path.length || (typeof path[0] !== "string" && path[0] !== TEXT_FIELDS))
              return false;
            const owner = program.documents.get(call.getSourceFile().fileName.slice(1));
            if (!owner) return false;
            if (ts.isCallExpression(call) && call.expression.getText() === "__playroomScopedSlot") {
              const [component, name] = call.arguments;
              if (!ts.isStringLiteral(component) || !ts.isStringLiteral(name) || !name.text)
                return false;
              const target = owner.imports.get(component.text);
              const supplier = target && program.documents.get(`${target}.ts`);
              if (!supplier) return false;
              let found = false;
              for (const outlet of supplier.vue.outlets.filter(
                (outlet) => outlet.name === name.text,
              )) {
                for (const input of outlet.inputs.toReversed()) {
                  if (input.name === "name") continue;
                  const key = path[0];
                  if (
                    input.name &&
                    (key === TEXT_FIELDS
                      ? !isTextField(slot.tag, input.name)
                      : kebab(input.name) !== kebab(key))
                  )
                    continue;
                  const value = supplier.expressions.get(input.parts[0].start);
                  next(value, input.name ? path.slice(1) : path);
                  found = true;
                  if (input.name && key !== TEXT_FIELDS) break;
                }
              }
              return found;
            }
            const attrs = call.getText() === "$attrs";
            if (attrs && path[0] !== TEXT_FIELDS && owner.propNames?.has(kebab(path[0])))
              return true;
            const inputs = program.inputs.get(owner.file);
            if (!inputs)
              return (
                attrs ||
                (path[0] !== TEXT_FIELDS && owner.optionalProps?.has(kebab(path[0]))) ||
                (path[0] === TEXT_FIELDS &&
                  table.libraryAdapters?.some((prefix) => owner.file.startsWith(prefix)))
              );
            let found = false;
            const resolved = new Set();
            for (const input of inputs.toReversed()) {
              if (resolved.has(input.context)) continue;
              const keys = inputKeys(program, input);
              const selected =
                path[0] === TEXT_FIELDS
                  ? keys?.some((key) => isTextField(slot.tag, key))
                  : keys?.some((key) => kebab(key) === kebab(path[0]));
              if (keys && !selected) continue;
              const value = input.value ?? input.document.expressions.get(input.part.start);
              if (input.value) {
                next(value, path, input.context);
                found = true;
              } else if (
                input.name === undefined ||
                (path[0] === TEXT_FIELDS
                  ? isTextField(slot.tag, input.name)
                  : kebab(input.name) === kebab(path[0]))
              ) {
                next(
                  value,
                  input.name === undefined && !input.argument ? path : path.slice(1),
                  input.context,
                );
                found = true;
              }
              if (
                path[0] !== TEXT_FIELDS &&
                selected &&
                (input.name ||
                  definiteKeys(program, value).some((key) => kebab(key) === kebab(path[0])))
              )
                resolved.add(input.context);
            }
            return (
              found ||
              path[0] === TEXT_FIELDS ||
              owner.optionalProps?.has(kebab(path[0])) ||
              ((call === owner.props || attrs) && !owner.propNames?.has(kebab(path[0])))
            );
          },
        });
      }
      return { direct, expressions };
    }

    function add(
      slot,
      value,
      { location, reason, guards = [], mounts = [], origin, literal = false } = {},
      expression,
    ) {
      const text = compact(value);
      if (!text) return;
      const at = { file: document.file, line: document.line(slot.offset) };
      const source = location ?? at;
      const pattern = !literal && text.includes("{{");
      outcome(
        slot,
        reason ? "external" : pattern ? "pattern" : "literal",
        origin ?? source,
        expression,
      );
      const debug =
        slot.debug ||
        debugGuards(slot.guards, at.file) ||
        debugGuards(guards, origin?.file ?? source.file);
      const renderFile = slot.mount?.target ?? componentFiles.get(slot.component) ?? at.file;
      const candidates = contextsOf(renderFile).filter(
        (context) =>
          (!slot.mount || context.mounts[0] === slot.mount) &&
          mounts.every(
            (mount) =>
              context.mounts.includes(mount) ||
              !context.mounts.some((parent) => parent.target === mount.target),
          ),
      );
      for (const context of candidates) {
        const audience = debug || context.debug ? "debug" : "player";
        entries.push({
          audience,
          component: slot.component ?? document.component,
          slot: slotKey(slot),
          kind: reason ? "dynamic" : pattern ? "pattern" : slot.kind,
          text,
          ...source,
          at,
          mounts: context.mounts,
          guards: slot.guards,
          ...(guards.length ? { sourceGuards: guards } : {}),
          quotedBy: quotes(text),
          ...(slot.destination ? { destination: slot.destination } : {}),
          ...(reason ? { source: reason } : {}),
          ...(expression ? { expression } : {}),
        });
      }
    }

    function inspectSlot(slot, renderParts = slot.parts) {
      visitSlot(slot, (tracked) => admitSlot(tracked, renderParts));
    }

    function visitSlot(slot, admit) {
      const outcomes = [];
      const tracked = { ...slot, outcomes };
      const at = { file: document.file, ...document.position(slot.offset) };
      admit(tracked);
      if (!outcomes.length) reject(tracked, "cannot classify text slot", slotKey(slot));
      slots?.push({
        surface: slot.surface ?? (slot.name === "html" ? "html" : slot.kind),
        slot: slotKey(slot),
        ...at,
        leaves: unique(outcomes, (outcome) => JSON.stringify(outcome)),
        dispositions: [...new Set(outcomes.map(({ disposition }) => disposition))],
      });
    }

    function admitSlot(slot, renderParts) {
      if (slot.kind === "content" && renderParts.length > 1) {
        let pattern = "";
        const previousProblems = problems.length;
        const previousResiduals = residuals.length;
        const deferred = [];
        for (const part of renderParts) {
          if (part.kind === "text") {
            pattern += part.value;
            continue;
          }
          const { direct, expressions } = inspect(part, slot, []);
          if (direct.length === 1 && expressions.length === 0 && direct[0].inline) {
            pattern += direct[0].text;
            deferred.push(direct[0]);
          } else {
            pattern += `{{ ${compact(part.value)} }}`;
            for (const item of direct) add(slot, item.text, item, compact(part.value));
            for (const item of expressions)
              add(slot, `{{ ${item.source} }}`, item, compact(part.value));
          }
        }
        if (problems.length === previousProblems && residuals.length === previousResiduals)
          add(slot, pattern);
        else {
          for (const item of deferred) add(slot, item.text, item);
          for (const part of renderParts) {
            if (part.kind === "text")
              add(slot, part.value, {
                location: { file: document.file, line: document.line(part.offset) },
              });
          }
        }
        return;
      }
      for (const part of renderParts) {
        const { direct, expressions } = inspect(part, slot, slot.keys ?? []);
        const expression = part.kind === "expression" ? compact(part.value) : undefined;
        for (const item of direct) add(slot, item.text, item, expression);
        for (const item of expressions) add(slot, `{{ ${item.source} }}`, item, expression);
      }
    }

    function reject(slot, diagnostic, expression) {
      if (!slot.outcomes) {
        visitSlot(
          {
            ...slot,
            surface: slot.surface ?? slot.kind ?? "discovery",
            tag: slot.tag ?? expression,
          },
          (tracked) => reject(tracked, diagnostic, expression),
        );
        return;
      }
      const at = { file: document.file, line: document.line(slot.offset) };
      outcome(slot, "failure", at, expression);
      problems.push({ ...at, diagnostic, expression });
    }

    function componentInput(slot, target, key, selection = []) {
      const named = { ...slot, name: key, keys: selection, surface: "component-prop" };
      const part = slot.parts[0];
      const role = classifyProp(table, target, key);
      if (role === "control" || role === "forward") {
        visitSlot(named, (tracked) =>
          outcome(
            tracked,
            "non-text",
            { file: document.file, line: document.line(slot.offset) },
            role,
          ),
        );
        return;
      }
      if (role === "text") {
        inspectSlot(named);
        return;
      }
      const value = part.node ?? document.expressions.get(part.start);
      visitSlot(named, (tracked) => {
        if (!selection.length && part.kind !== "text" && knownNonText(program, value)) {
          outcome(tracked, "non-text", { file: document.file, line: document.line(slot.offset) });
          return;
        }
        const before = problems.length;
        const beforeResidual = residuals.length;
        const { direct, expressions } = inspect(part, tracked, selection);
        if (direct.length || expressions.length || residuals.length > beforeResidual) {
          reject(
            tracked,
            "unlisted text prop",
            `${basename(target, ".vue")}.${key}: name it in player/text-slots.json, propRoles["${target}"], ` +
              'as "text" where a player reads its words, as "control" where they only steer the component',
          );
        } else if (problems.length > before) {
          reject(tracked, "cannot classify component input", `${basename(target, ".vue")}.${key}`);
        }
      });
    }

    const componentSlots = new Set();
    if (document.props?.expression.getText() === "withDefaults") {
      const defaults = document.props.arguments[1];
      const offset = defaults && document.originalOffset(defaults.getStart());
      if (offset !== undefined) {
        const keys = possibleKeys(program, defaults);
        const slot = {
          tag: document.component,
          kind: "binding",
          guards: [],
          offset,
          parts: [{ kind: "expression", offset, value: defaults.getText(), node: defaults }],
        };
        if (keys) for (const key of keys) componentInput(slot, document.file, key, [key]);
        else reject(slot, "cannot classify component input", defaults.getText());
      }
    }
    for (const mount of document.vue?.mounts ?? []) {
      const targets = document.templateMounts.get(mount);
      if (mount.tag === "component") {
        const selector = mount.inputs.find((input) => input.name === "is");
        const expression = selector && compact(selector.parts[0].value);
        const adapter = table.renderAdapters?.[document.file]?.[expression];
        if (!targets.length && !adapter) {
          reject(mount, "cannot classify component input", expression ?? "component");
        }
        if (!targets.length && adapter) {
          for (const input of mount.inputs) {
            if (input.name === "is" || adapter.controls.includes(input.name)) continue;
            if (!input.name || !isTextField(mount.tag, input.name)) {
              reject(input, "cannot classify component input", input.name ?? input.parts[0].value);
            }
          }
        }
      } else if (targets.every(({ component }) => !component)) {
        if (
          !document.externalComponents?.has(mount.tag) &&
          mount.tag !== document.component &&
          ![
            "component",
            "slot",
            "Teleport",
            "Transition",
            "TransitionGroup",
            "Suspense",
            "KeepAlive",
          ].includes(mount.tag) &&
          !table.externalComponents?.[document.file]?.includes(mount.tag)
        ) {
          reject(mount, "cannot classify component input", mount.tag);
        }
        continue;
      }
      for (const { component, context, native, tag, unresolved } of targets) {
        if (unresolved) reject(mount, "cannot classify component input", unresolved);
        else if (component) inspectMount(mount, component, context);
        else if (native) inspectMount(mount, undefined, context, tag);
      }
    }

    function inspectMount(mount, target, context, nativeTag) {
      const inputType = mount.inputs.find(
        ({ name, kind }) => name === "type" && kind === "attribute",
      )?.parts[0].value;
      function admitInput(slot, key, keys = []) {
        if (target) componentInput(slot, target, key, keys);
        else if (elementTextField(table, nativeTag, key, inputType)) {
          inspectSlot({ ...slot, tag: nativeTag, name: key, keys, inputType });
        }
      }
      const overwritten = new Set();
      for (const input of mount.inputs.toReversed()) {
        if (mount.tag === "component" && input.name === "is") continue;
        componentSlots.add(input);
        const slot = { ...input, mount: context };
        if (slot.kind === "dynamic-attribute") {
          const keys = keyAlternatives(program, document.expressions.get(slot.argument.start));
          if (!keys.length || keys.some((key) => typeof key !== "string")) {
            reject(slot, "cannot classify component input", slot.argument.value);
          }
          for (const key of keys.filter(
            (key) => typeof key === "string" && !overwritten.has(kebab(key)),
          ))
            admitInput(slot, key);
          if (keys.length === 1 && typeof keys[0] === "string") overwritten.add(kebab(keys[0]));
        } else if (slot.kind === "spread") {
          const value = document.expressions.get(slot.parts[0].start);
          const keyed = possibleKeys(program, value);
          if (keyed) {
            for (const key of keyed) if (!overwritten.has(kebab(key))) admitInput(slot, key, [key]);
            for (const key of definiteKeys(program, value)) overwritten.add(kebab(key));
          } else if (
            slot.parts[0].value === "$attrs" ||
            table.forwardSpreads?.[document.file]?.includes(compact(slot.parts[0].value))
          )
            inspectSlot({ ...slot, keys: [TEXT_FIELDS] });
          else reject(slot, "cannot classify component input", slot.parts[0].value);
        } else {
          if (!overwritten.has(kebab(slot.name))) admitInput(slot, slot.name);
          overwritten.add(kebab(slot.name));
        }
      }
    }

    for (const slot of document.vue?.slots ?? []) {
      if (componentSlots.has(slot)) continue;
      if (slot.kind === "spread") {
        inspectSlot({ ...slot, keys: [TEXT_FIELDS] });
      } else if (slot.kind === "dynamic-attribute") {
        const keys = keyAlternatives(program, document.expressions.get(slot.argument.start));
        if (!keys.length || keys.some((key) => typeof key !== "string"))
          reject(slot, "cannot classify component input", slot.argument.value);
        for (const key of keys.filter(
          (key) => typeof key === "string" && isTextField(slot.tag, key, slot.inputType),
        ))
          inspectSlot({ ...slot, name: key });
      } else {
        inspectSlot(slot);
      }
    }
    for (const { rule, node } of producers.byFile.get(document.file) ?? []) {
      const offset = document.originalOffset(node.getStart());
      for (const fields of rule.fields ?? [[]]) {
        const keys = fields.map((field) =>
          field === "[]" ? ANY_KEY : field === "keys()" ? PROPERTY_NAMES : field,
        );
        inspectSlot({
          kind: "script",
          surface: "producer",
          producer: ["argument", "constructor", "throw"].includes(rule.kind),
          tag: rule.symbol,
          name: fields.join("."),
          component: rule.component,
          destination: rule.destination,
          debug: rule.audience === "debug",
          guards: [],
          offset,
          keys,
          parts: [{ kind: "expression", offset, value: node.getText(), node }],
        });
      }
    }
    for (const call of document.calls) {
      const target = call.expression.getText();
      const render = vueImport(program, call.expression);
      if (["h", "createVNode", "createApp"].includes(render)) {
        const [target, props, children] = call.arguments;
        const offset = document.originalOffset(call.getStart());
        const all = document.callMounts.get(call) ?? [];
        if (
          !all.length &&
          !(target && ts.isObjectLiteralExpression(target) && render === "createApp") &&
          !(
            document.file === "player/vue/src/main.ts" &&
            target?.getText() === '(await import("./development/DevelopmentPreview.vue")).default'
          )
        )
          reject(
            { offset, surface: "render-target" },
            "cannot classify component input",
            target?.getText() ?? render,
          );
        for (const { tag, component, context, unresolved } of all) {
          if (unresolved) {
            reject(
              { offset, surface: "render-target" },
              "cannot classify component input",
              unresolved,
            );
            continue;
          }
          const propsType = props && program.checker.getTypeAtLocation(props);
          const childOnly =
            render !== "createApp" &&
            !children &&
            props &&
            (ts.isArrayLiteralExpression(props) || !!(propsType.flags & ts.TypeFlags.StringLike));
          const slot = {
            tag,
            kind: "script",
            component: component && basename(component, ".vue"),
            mount: context,
            guards: [],
            offset,
          };
          if (props && !childOnly && props.kind !== ts.SyntaxKind.NullKeyword) {
            const keys = possibleKeys(program, props);
            if (!keys) reject(slot, "cannot classify component input", props.getText());
            for (const key of keys ?? []) {
              const supplied = {
                ...slot,
                parts: [{ kind: "expression", offset, value: props.getText(), node: props }],
              };
              if (component) componentInput(supplied, component, key, [key]);
              else if (elementTextField(table, tag, key, renderInputType(program, props)))
                inspectSlot({ ...supplied, name: key, keys: [key], surface: "render-prop" });
            }
          }
          const child = children ?? (childOnly ? props : undefined);
          if (child)
            inspectSlot({
              ...slot,
              surface: "render-child",
              children: true,
              parts: [{ kind: "expression", offset, value: child.getText(), node: child }],
            });
        }
      }
      const member = call.expression;
      const methods =
        ts.isPropertyAccessExpression(member) && domMember(program, member.name)
          ? [member.name.text]
          : ts.isElementAccessExpression(member) && domReceiver(program, member.expression)
            ? keyAlternatives(program, member.argumentExpression)
            : undefined;
      if (methods && (!methods.length || methods.some((method) => typeof method !== "string")))
        reject(
          { offset: document.originalOffset(call.getStart()), surface: "dom-attribute" },
          "cannot classify DOM text sink",
          call.getText(),
        );
      for (const method of methods ?? []) {
        if (
          !["setAttribute", "insertAdjacentHTML"].includes(method) ||
          !domProperty(program, member.expression, method)
        )
          continue;
        const html = method === "insertAdjacentHTML";
        const names = html ? ["html"] : keyAlternatives(program, call.arguments[0]);
        const value = call.arguments[1];
        if (!names.length || names.some((name) => typeof name !== "string")) {
          reject(
            { offset: document.originalOffset(call.getStart()), surface: "dom-attribute" },
            "cannot classify DOM text sink",
            call.getText(),
          );
        }
        for (const name of names.filter(
          (name) =>
            html ||
            elementTextField(
              table,
              domTag(program, member.expression),
              name,
              domInputType(program, member.expression, call),
            ),
        )) {
          if (!value) continue;
          const offset = document.originalOffset(value.getStart());
          inspectSlot({
            kind: "script",
            tag: target,
            name,
            html,
            surface: "dom-attribute",
            guards: [],
            offset,
            parts: [{ kind: "expression", offset, value: value.getText(), node: value }],
          });
        }
      }
    }
    for (const assignment of document.assignments) {
      const left = assignment.left;
      const named = ts.isPropertyAccessExpression(left);
      if (!named && !ts.isElementAccessExpression(left)) continue;
      if (named ? !domMember(program, left.name) : !domReceiver(program, left.expression)) continue;
      const names = named ? [left.name.text] : keyAlternatives(program, left.argumentExpression);
      const offset = document.originalOffset(assignment.right.getStart());
      if (offset === undefined) continue;
      if (!names.length || names.some((key) => typeof key !== "string"))
        reject(
          { offset, surface: "dom-property" },
          "cannot classify DOM text sink",
          left.getText(),
        );
      for (const name of names) {
        const html = ["innerHTML", "outerHTML"].includes(name);
        if (
          typeof name !== "string" ||
          !domProperty(program, left.expression, name) ||
          (!html &&
            !table.domProperties?.includes(name) &&
            !elementTextField(
              table,
              domTag(program, left.expression),
              name,
              domInputType(program, left.expression, assignment),
            ))
        )
          continue;
        const value = assignment.right;
        inspectSlot({
          kind: "script",
          tag: left.expression.getText(),
          name,
          html,
          surface: "dom-property",
          guards: [],
          offset,
          parts: [{ kind: "expression", offset, value: value.getText(), node: value }],
        });
      }
    }
    for (const { type, value } of document.returns) {
      if (!ts.isTypeReferenceNode(type)) continue;
      const owner = program.symbol(type.typeName)?.declarations?.[0];
      const location = owner && program.location(owner);
      const slot = location && table.returns?.[location.file]?.[propertyName(type.typeName)];
      if (!slot) continue;
      const offset = document.originalOffset(value.getStart());
      const object = ts.isParenthesizedExpression(value) ? value.expression : value;
      const debug =
        ts.isObjectLiteralExpression(object) &&
        object.properties.some(
          (property) =>
            ts.isPropertyAssignment(property) &&
            propertyName(property.name) === slot.debug?.field &&
            propertyName(property.initializer) === slot.debug?.value,
        );
      for (const keys of slot.fields) {
        inspectSlot({
          kind: "script",
          tag: propertyName(type.typeName),
          name: keys.join("."),
          component: slot.component,
          debug,
          guards: [],
          offset,
          keys,
          parts: [{ kind: "expression", offset, value: value.getText(), node: value }],
        });
      }
    }
  }

  // (a moved pin's replaced entries are known only once every site was resolved)
  for (const { pin } of problems) if (pin) pin.unreached = resolveOrigin.unreached(pin.fields);
  return {
    entries: unique(entries, (entry) => JSON.stringify(entry)),
    problems: unique(problems, (problem) => JSON.stringify(problem)),
    residuals: unique(residuals, (residual) => JSON.stringify(residual)),
    files: closure.documents.length,
    table: snapshotTable ? (reader.commit ?? "worktree") : "worktree fallback",
    ...(explain
      ? {
          inputs: [...closure.inputs].map(([file, reason]) => ({ file, reason })),
          surfaces: [...new Set(slots.map(({ surface }) => surface))].sort(),
          dispositions: [...new Set(slots.flatMap(({ dispositions }) => dispositions))].sort(),
          slots,
          origins: originFacts,
          producers: producers.identities,
        }
      : {}),
  };
}
