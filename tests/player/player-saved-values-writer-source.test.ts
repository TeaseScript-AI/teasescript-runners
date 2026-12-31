import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

/*
 * Saved values change only through their store's one writer, which decides about the kept session with them
 * (docs/DATA-AND-API.md#script-storage-in-the-browser). This check names each use of what opens a writable transaction
 * or makes a writer, and an export of it. A new use or a store added to one fails until it is named here. It does not
 * follow the transaction itself on from a writer: what a writer hands that to is for a reader.
 */

/** What takes a writable transaction that may hold the saved values, or makes one. */
const HANDLES = new Set(["committed", "indexedDbWriter", "memoryStore", "writeValues"]);
const KEPT = "player/persistence/kept-sessions.ts";
const HOSTED = "player/persistence/player-data/database.ts";

const USES: readonly string[] = [
  // The browser store's writer, handed to `scopeChanges`.
  `${KEPT}: "readwrite" over writtenStores(change, rooms) in indexedDbWriter`,
  `${KEPT}: committed called in indexedDbWriter`,
  `${KEPT}: indexedDbWriter called in openIndexedDbKeptSessionStore`,
  `${KEPT}: indexedDbWriter called in openIndexedDbKeptRoomStore`,
  // The page's memory, which gives its writer's changes alone.
  `${KEPT}: memoryStore called in memoryKeptSessionStore`,
  `${KEPT}: memoryStore called in memoryKeptRoomStore`,
  // Transactions whose stores the type keeps the values out of.
  `${KEPT}: committed called in transact`,
  `${KEPT}: "readwrite" over [SESSIONS, PLANS, EVENTS] in discardSession`,
  `${KEPT}: "readwrite" over [SESSIONS, PLANS, EVENTS, MEDIA] in discard`,
  `${KEPT}: "readwrite" over [MEDIA] in add`,
  `${KEPT}: "readwrite" over [MEDIA] in delete`,
  // The hosted store: the Tease's epoch, and each mutation, which gets `MutationTx` and the writer.
  `${HOSTED}: "readwrite" over ["owners"] in claim`,
  `${HOSTED}: "readwrite" over STORES in #mutate`,
  `${HOSTED}: writeValues called in #mutate`,
  // Photos and Debug's recording, in databases of their own; the parent tells other pages of a commit.
  'player/media/indexeddb-media-repository.ts: "readwrite" over [STORE] in committed',
  'player/persistence/debug-recording/recording-database.ts: "readwrite" over [ROWS, HEAD] in write',
  'player/persistence/debug-recording/owed-deletion.ts: "readwrite" over name in markRecordings',
  'player/persistence/debug-recording/owed-deletion.ts: "readwrite" over name in unmark',
  'player/vue/src/parent/main.ts: "readwrite" in run',
];

/** The name of the innermost named function, method or property `node` is in. */
function place(node: ts.Node): string {
  for (let at = node.parent; !ts.isSourceFile(at); at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name)
      return at.name.getText();
    if (
      (ts.isVariableDeclaration(at) || ts.isPropertyAssignment(at)) &&
      (ts.isArrowFunction(at.initializer ?? at) || ts.isFunctionExpression(at.initializer ?? at))
    )
      return at.name.getText();
  }
  return "the module";
}

/** Each use in `text`, the module `file`, of a writable transaction's mode or of one of `HANDLES`, in order. */
function writable(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const handled = file === KEPT || file === HOSTED;
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isStringLiteralLike(node) && node.text === "readwrite") {
      const call = ts.isCallExpression(node.parent) ? node.parent : null;
      const stores = call?.arguments[call.arguments.indexOf(node) - 1]?.getText();
      found.push(`${file}: "readwrite" ${stores ? `over ${stores} ` : ""}in ${place(node)}`);
    }
    const declared =
      ts.isFunctionDeclaration(node.parent) && node.parent.name === node ? node.parent : null;
    if (handled && ts.isIdentifier(node) && HANDLES.has(node.text)) {
      const called = ts.isCallExpression(node.parent) && node.parent.expression === node;
      if (declared === null)
        found.push(`${file}: ${node.text} ${called ? "called" : "handed on"} in ${place(node)}`);
      else if (declared.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword))
        found.push(`${file}: ${node.text} exported`);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

test("saved values are written only by their store's one writer", () => {
  const found = readdirSync(resolve(process.cwd(), "player"), { recursive: true })
    .map((name) => `player/${String(name).replaceAll("\\", "/")}`)
    .filter((name) => name.endsWith(".ts") && !name.includes("node_modules/"))
    .flatMap((name) => writable(name, readFileSync(resolve(process.cwd(), name), "utf8")));
  assert.deepEqual(found.sort(), [...USES].sort());
});

test("the check finds a writer exported or handed on, a second use in one function, and the stores and named mode of a transaction", () => {
  const found = writable(
    KEPT,
    [
      'function committed(database: object, mode: "readonly" | "readwrite") {}',
      'const MODE = "readwrite";',
      "export function writeValues() {}",
      "export let open: typeof committed;",
      "function edit() {",
      "  open = committed;",
      "  committed({}, MODE);",
      '  run(["owners", "values"], "readwrite");',
      "}",
    ].join("\n"),
  );
  assert.deepEqual(found, [
    `${KEPT}: "readwrite" in the module`,
    `${KEPT}: writeValues exported`,
    `${KEPT}: committed handed on in edit`,
    `${KEPT}: committed called in edit`,
    `${KEPT}: "readwrite" over ["owners", "values"] in edit`,
  ]);
});
