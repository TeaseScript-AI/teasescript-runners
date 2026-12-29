import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

import { OwnedCell, OwnedMap } from "../../player/engine-bridge/delivery.js";
import { playerOpsContext, type PlayerOpsContext } from "../../player/engine-bridge/player-ops.js";

/*
 * This census checks that the host uses owned registries for capability allocations (#2006, `delivery.ts`).
 * Diagnostic state kept by `releaseConnection` is exempt. The retention family checks that an ended
 * delivery or connection leaves no capability allocation behind (`player-bridge-delivery-retention.test.ts`).
 */

// ---------------------------------------------------------------------------------------------------------------------
// The census, a convention check: the ops context's declared field types and its visible own fields, and the
// collections created by syntax outside function nodes in the modules of `player/engine-bridge/`. It does not see a
// class's private instance state, what an immediately invoked function or a computed name creates, or closure state.

/** The context's paths that hold diagnostics or scalar state the connection keeps by design, not registries. */
const CONNECTION_STATE = new Set([
  "delivery",
  "transferCount",
  // The runs and stops: diagnostic connection state, which allocates nothing a client holds.
  "exportObservation",
  // Debug's random control and each site's history: diagnostic connection state, which allocates nothing a client holds.
  "random",
  // Debug's value trace, its ID and newest intent: diagnostic connection state, which allocates nothing a client holds.
  "trace",
  // The debug form loads the ops made since the host last took them: taken at every dispatch, kept by no client.
  "loads",
  // Debug's replay's quota for the next catch-up step: set by the replay between dispatches, never by an op.
  "catchUpQuota",
]);

/**
 * What on `holder` (at `path`) is not an owned registry or classified state, among its visible own fields: a raw
 * collection, an unknown value, or an object with no own fields. Exemptions are by exact path. A function with no own
 * fields but those `FUNCTION_FIELDS` exempts is skipped; one with more has them checked as any field's.
 */
function unowned(holder: Readonly<Record<string, unknown>>, path: string): string[] {
  const fields = Object.entries(holder);
  if (fields.length === 0) return [`${path || "(context)"}: an empty object`];
  return fields.flatMap(([name, value]) => {
    const at = path === "" ? name : `${path}.${name}`;
    if (CONNECTION_STATE.has(at)) return [];
    if (value instanceof OwnedMap || value instanceof OwnedCell) return [];
    if (
      value instanceof Map ||
      value instanceof Set ||
      value instanceof WeakMap ||
      value instanceof WeakSet ||
      Array.isArray(value)
    )
      return [`${at}: a raw collection`];
    if (typeof value === "function") {
      const own = ownFields(value).filter(([key]) => !FUNCTION_FIELDS.has(key));
      return own.length === 0 ? [] : unowned(Object.fromEntries(own), at);
    }
    if (typeof value === "object" && value !== null)
      return unowned(Object.fromEntries(ownFields(value)), at);
    return [`${at}: neither owned nor classified`];
  });
}

/**
 * The own fields this check exempts on a function. An exemption, not a proof: a function's `prototype` is an object
 * that could hold state, and this check does not look into it.
 */
const FUNCTION_FIELDS = new Set(["length", "name", "prototype"]);

/** Every own field of `value`, enumerable or not, a symbol's under its description; an accessor's by its getter. */
function ownFields<T>(value: T): [string, unknown][] {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).map((key) => {
    // EVIDENCE: fixture: `key` is one of `descriptors`' own keys, which `Reflect.ownKeys` listed.
    const descriptor = descriptors[key as keyof typeof descriptors];
    return [
      typeof key === "symbol" ? `[${key.description ?? "symbol"}]` : key,
      descriptor === undefined
        ? undefined
        : "value" in descriptor
          ? descriptor.value
          : descriptor.get,
    ];
  });
}

/**
 * Whether every declared field of `T`, recursively, is an owned registry or a call signature: `true`, or the offending
 * field's name. An object type with no keys fails. A function type passes as a call signature with no properties; with
 * properties, they are checked as any field's. Declared types only: a class's private state behind public methods passes.
 */
type AllOwned<T> = {
  [Field in keyof T]-?: T[Field] extends (...args: never[]) => infer _Result
    ? [keyof T[Field]] extends [never]
      ? true
      : [Exclude<AllOwned<T[Field]>, true>] extends [never]
        ? true
        : Field
    : T[Field] extends OwnedMap<infer _Key, infer _Value> | OwnedCell<infer _Item>
      ? true
      : T[Field] extends object
        ? [keyof T[Field]] extends [never]
          ? Field
          : [Exclude<AllOwned<T[Field]>, true>] extends [never]
            ? true
            : Field
        : Field;
}[keyof T];
type ContextFields = Omit<
  PlayerOpsContext,
  "delivery" | "transferCount" | "exportObservation" | "random" | "trace" | "loads" | "catchUpQuota"
>;
const ALL_OWNED: [Exclude<AllOwned<ContextFields>, true>] extends [never] ? true : false = true;
// Its negative controls: a raw map, at the top or nested, and a scalar field are found.
type Finds<T> = [Exclude<AllOwned<T>, true>] extends [never] ? false : true;
const FINDS: readonly [
  Finds<{ extra: Map<string, string> }>,
  Finds<{ caches: { trace: Map<string, string> } }>,
  Finds<{ count: number }>,
  Finds<{ extra: {} }>,
  Finds<{ caches: { extra: {} } }>,
  Finds<{ extra: object }>,
  Finds<{ stash: (() => void) & { readonly held: Map<string, string> } }>,
] = [true, true, true, true, true, true, true];

test("the context census classifies its declared types and visible own fields", () => {
  assert.equal(ALL_OWNED, true);
  assert.deepEqual(FINDS, [true, true, true, true, true, true, true]);
  assert.deepEqual(unowned({ ...playerOpsContext() }, ""), []);
  // A raw map on the context, one nested in an object beside an owned registry, an empty object and an unclassified
  // field are found.
  const context = playerOpsContext();
  assert.deepEqual(unowned({ ...context, extra: new Map() }, ""), ["extra: a raw collection"]);
  assert.deepEqual(
    unowned({ ...context, caches: { plans: context.plans, trace: new Map() } }, ""),
    ["caches.trace: a raw collection"],
  );
  assert.deepEqual(unowned({ ...context, extra: {} }, ""), ["extra: an empty object"]);
  assert.deepEqual(unowned({ ...context, count: 1 }, ""), ["count: neither owned nor classified"]);
  // A function that carries a raw map is no behaviour; a plain one is.
  assert.deepEqual(
    unowned({ ...context, stash: Object.assign(() => {}, { held: new Map() }) }, ""),
    ["stash.held: a raw collection"],
  );
  assert.deepEqual(unowned({ ...context, run: () => {} }, ""), []);
});

const ENGINE_BRIDGE = resolve(process.cwd(), "player/engine-bridge");

/**
 * The module-scope bindings of `player/engine-bridge/` the module check finds: every module-scope `let`, and every
 * collection created by syntax (`new Map`, `Set`, `WeakMap`, `WeakSet`, an array literal) outside a function node,
 * named by the declaration it sits in. Each is classified by module and binding; an unclassified or stale one fails.
 */
const MODULE_STATE: Readonly<Record<string, string>> = {
  "delivery.ts › states": "the owners' own state, weakly keyed by its owner",
  "delivery.ts › OwnedMap.#entries": "an owned registry's map, private to it",
  "instruction-facts.ts › cache": "immutable facts, weakly keyed by their plan",
  "build-source.ts › imported":
    "the realm's imported programs by their module's text: the realm holds their modules for good, and no client does",
  "transport.ts › nativePrototypes": "the transport's memo of native prototypes, weakly keyed",
  "transport.ts › FLAT_KEYS": "a constant table",
  "protocol.ts › REQUEST_KEYS": "a constant table",
  "protocol.ts › REPLY_OK_KEYS": "a constant table",
  "protocol.ts › REPLY_ERROR_KEYS": "a constant table",
  "protocol.ts › SAVE_KEYS": "a constant table",
  "protocol.ts › BUILD_KEYS": "a constant table",
  "inventory.ts › ALLOWED_SOURCE": "a constant table",
  "inventory.ts › WORKER_MODULES": "a constant table",
  "ops/session.ts › START_OPTIONS": "a constant table",
  "player-ops.ts › ADMITTED_FOR_GENERATED": "a constant table",
  "player-ops.ts › DEVELOPMENT_SCENARIOS": "a constant table",
  "ops/session.ts › nextHistoryKey":
    "the realm's lineage-key serial: a scalar, which holds no allocation",
  "ops/history.ts › CLOSE_REASONS": "a constant table",
  "ops/history.ts › OBLIGATION_REASONS": "a constant table",
  "recording/export-observation.ts › ExportObservation.runs":
    "the runs and stops, diagnostic connection state the context's `exportObservation` holds",
  "trace-ownership.ts › ConnectionTrace.#restores":
    "each armed restore, weakly keyed by its session, connection state the context's `trace` holds",
  "save-spacing.ts › SaveSpacing.#sessions":
    "each session's work since its last save, deleted as the session leaves the host (`retired`)",
  "player-ops.ts › DebugLoads.#notes":
    "the debug form loads since the host last took them, taken at each dispatch and settlement, kept only for a host that takes them",
};

/** `node` without the casts and parentheses around it. */
function bare(node: ts.Expression): ts.Expression {
  let at = node;
  while (
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isParenthesizedExpression(at) ||
    ts.isTypeAssertionExpression(at)
  )
    at = at.expression;
  return at;
}

const COLLECTIONS = new Set(["Map", "Set", "WeakMap", "WeakSet"]);
const isCollection = (node: ts.Expression | undefined): boolean => {
  if (node === undefined) return false;
  const value = bare(node);
  return (
    ts.isArrayLiteralExpression(value) ||
    (ts.isNewExpression(value) &&
      ts.isIdentifier(value.expression) &&
      COLLECTIONS.has(value.expression.text))
  );
};

/**
 * The function nodes the module walk does not enter, and only these. What they create is not seen here, also when a
 * call at module scope keeps it: an immediately invoked function, or a class method's computed name.
 */
const FUNCTION_NODES = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.Constructor,
]);

/**
 * The module-scope state of `text` (module `module`), by `module › binding`: every module-scope `let`, and every
 * collection created by syntax anywhere in the module outside a function node (`FUNCTION_NODES`), named by the
 * declaration it sits in.
 */
function moduleState(module: string, text: string): string[] {
  const source = ts.createSourceFile(module, text, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  for (const statement of source.statements)
    if (
      ts.isVariableStatement(statement) &&
      (statement.declarationList.flags & ts.NodeFlags.Const) === 0
    )
      for (const declaration of statement.declarationList.declarations)
        found.add(`${module} › ${declaration.name.getText(source)}`);
  const visit = (node: ts.Node, binding: string) => {
    if (FUNCTION_NODES.has(node.kind)) return;
    let at = binding;
    if (ts.isVariableDeclaration(node)) at = node.name.getText(source);
    if (ts.isClassLike(node)) at = node.name?.text ?? "(class)";
    if (ts.isPropertyDeclaration(node)) at = `${binding}.${node.name.getText(source)}`;
    if (ts.isClassStaticBlockDeclaration(node)) at = `${binding}.(static block)`;
    if (ts.isExpression(node) && isCollection(node)) found.add(`${module} › ${at}`);
    ts.forEachChild(node, (child) => visit(child, at));
  };
  visit(source, "(statement)");
  return [...found];
}

function engineBridgeModules(): string[] {
  const modules: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (path.endsWith(".ts")) modules.push(relative(ENGINE_BRIDGE, path));
    }
  };
  walk(ENGINE_BRIDGE);
  return modules.sort();
}

test("the module syntax census classifies every binding it discovers", () => {
  const found = engineBridgeModules().flatMap((module) =>
    moduleState(module, readFileSync(join(ENGINE_BRIDGE, module), "utf8")),
  );
  assert.deepEqual(
    found.filter((binding) => !Object.hasOwn(MODULE_STATE, binding)),
    [],
    "unclassified",
  );
  assert.deepEqual(
    Object.keys(MODULE_STATE).filter((binding) => !found.includes(binding)),
    [],
    "classified, but no such binding",
  );
  // A module-level map, also wrapped in an object or a call, a module-level `let` a registry could be stashed in, and a
  // class field, also wrapped, are found; a map a function creates is not seen.
  assert.deepEqual(
    moduleState(
      "ops/transfer.ts",
      [
        "const unowned = new Map<string, unknown>();",
        "const held = { tickets: new Map() };",
        "const list = { tickets: [] };",
        "const sealed = Object.seal(new Map());",
        "let stash = null;",
        "class Caches { readonly trace = new Map(); readonly holder = { tickets: new Map() }; }",
        "function local() { const per = new Map(); return per; }",
        "export const ops = { run: () => new Map() };",
        "export class Stash { static entries: Map<string, unknown>; static { this.entries = new Map(); } }",
        "export class Methods { run() { return new Map(); } get map() { return new Map(); } }",
      ].join("\n"),
    ).sort(),
    [
      "ops/transfer.ts › unowned",
      "ops/transfer.ts › held",
      "ops/transfer.ts › list",
      "ops/transfer.ts › sealed",
      "ops/transfer.ts › stash",
      "ops/transfer.ts › Caches.trace",
      "ops/transfer.ts › Caches.holder",
      "ops/transfer.ts › Stash.(static block)",
    ].sort(),
  );
});
