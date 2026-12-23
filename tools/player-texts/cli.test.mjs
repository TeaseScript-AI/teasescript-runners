import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import prettier from "prettier";
import { gitIsolated } from "../fixture-git.mjs";

const cli = fileURLToPath(new URL("../player-texts.mjs", import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "player-texts-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const put = (path, value) => {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  const table = (overrides = {}) =>
    put(
      "player/text-slots.json",
      JSON.stringify({
        attributes: ["aria-label", "title"],
        props: ["message"],
        tagAttributes: {},
        debug: ["player/debug/"],
        debugGuards: ["debugAvailable", "debugRoom"],
        exclude: [],
        calls: {},
        domProperties: ["textContent", "title"],
        ...overrides,
      }),
    );
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
  function pinOrigins(select) {
    const report = run("check", "--explain-inputs", "--json");
    const { origins } = JSON.parse(report.stdout);
    const path = "player/text-slots.json";
    const config = JSON.parse(readFileSync(join(cwd, path), "utf8"));
    config.originSites ??= {};
    for (const { site, fields, receivingSite } of origins.filter(select)) {
      const sites = (config.originSites[site] ??= {});
      const receiving = (sites[JSON.stringify(fields)] ??= []);
      if (!receiving.includes(receivingSite)) receiving.push(receivingSite);
    }
    put(path, JSON.stringify(config));
  }
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitIsolated(process.env) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  table();
  return {
    put,
    table,
    run,
    git,
    pinOrigins,
    read: (path) => readFileSync(join(cwd, path), "utf8"),
  };
}

test("the overview links Vue text and a TypeScript text source to their render site", (t) => {
  const { put, run } = fixture(t);
  put("tsconfig.json", "{}\n");
  put(
    "player/Room.vue",
    `<script setup lang="ts">
import Card from "./Card.vue";
import { getMessage, counterLabel } from "./messages";
const visible = true;
const waiting = false;
const said = getMessage(waiting);
const attribute = "title";
</script>
<template>
  <section v-if="visible">
    <div v-if="waiting">Waiting</div>
    <div v-else-if="said" aria-label="Status">
      <Card :message="said" />
      <span>{{ counterLabel(3) }}</span>
    </div>
    <p v-else>Idle</p>
    <button v-bind="{ title: 'Help', 'data-testid': 'hidden-tag' }">Read</button>
    <button :[attribute]="'More help'">More</button>
  </section>
</template>
`,
  );
  put(
    "player/Card.vue",
    `<script setup lang="ts">
defineProps<{ message: string }>();
</script>
<template><p>{{ message }}</p></template>
`,
  );
  put(
    "player/messages.ts",
    [
      'const phrases = { done: "All done", pending: "Please wait" };',
      "export function getMessage(waiting: boolean) {",
      "  return waiting ? phrases.pending : phrases.done;",
      "}",
      "export const counterLabel = (count: number) => `Messages: ${count}`;",
      'console.log("Internal log");',
    ].join("\n"),
  );
  put("player/debug/Trace.vue", "<template><h1>Trace</h1></template>");
  put(
    "player/Notice.vue",
    `<script setup lang="ts">
import { ref } from "vue";
const notice = ref({ message: "" });
notice.value = { message: "Ready to continue" };
</script>
<template><p>{{ notice.message }}</p></template>
`,
  );
  put("player/index.html", "<html><head><title>Playroom</title></head></html>");
  put(
    "player/render.ts",
    'const label = document.createElement("h1");\nlabel.textContent = "Screen heading";\n' +
      'label.setAttribute("aria-label", "Spoken heading");\ndocument.title = "Page title";',
  );
  put("docs/ui/room.md", "The end card says “All done”. The button says **Please wait**.\n");

  const result = run("list", "--json");
  assert.equal(result.status, 0, result.stderr);
  const { entries, problems } = JSON.parse(result.stdout);
  assert.deepEqual(problems, []);
  function entry(text, component) {
    const found = entries.find((item) => item.text === text && item.component === component);
    assert.ok(found, `missing "${text}" in ${component}`);
    return found;
  }
  assert.deepEqual(entry("Waiting", "Room").guards, ["visible", "waiting"]);
  assert.deepEqual(entry("Status", "Room").guards, ["visible", "!(waiting)", "said"]);
  assert.deepEqual(entry("Idle", "Room").guards, ["visible", "!(waiting)", "!(said)"]);
  const card = entry("All done", "Card");
  assert.equal(card.file, "player/messages.ts");
  assert.equal(card.line, 1);
  assert.deepEqual(card.at, { file: "player/Card.vue", line: 4 });
  assert.deepEqual(card.mounts, [
    {
      component: "Room",
      file: "player/Room.vue",
      line: 13,
      column: 7,
      guards: ["visible", "!(waiting)", "said"],
      tag: "Card",
      target: "player/Card.vue",
    },
  ]);
  assert.deepEqual(card.quotedBy, ["docs/ui/room.md"]);
  assert.equal(entry("Please wait", "Room").kind, "binding");
  assert.deepEqual(entry("Please wait", "Room").quotedBy, ["docs/ui/room.md"]);
  assert.equal(entry("Messages: {{ count }}", "Room").kind, "pattern");
  assert.equal(entry("Help", "Room").kind, "spread");
  assert.equal(entry("More help", "Room").slot, "button @title");
  assert.equal(entry("Trace", "Trace").audience, "debug");
  assert.equal(entry("Ready to continue", "Notice").line, 4);
  assert.equal(entry("Playroom", "index").audience, "player");
  assert.equal(entry("Screen heading", "render").kind, "script");
  assert.equal(entry("Spoken heading", "render").slot, "label.setAttribute @aria-label");
  assert.equal(entry("Page title", "render").slot, "document @title");
  assert.ok(entries.every(({ text }) => !["hidden-tag", "Internal log"].includes(text)));
});

test("the check follows numeric bindings to their source and checks each operand", (t) => {
  const { put, run } = fixture(t);
  put(
    "player/typed.ts",
    `
declare function unknownNumber(): number;
const fromCast = "Copied from the declaration" as unknown as number;
const fromCall = unknownNumber();
const assigned = { count: 1 };
assigned.count = "Copied from a write" as unknown as number;
document.body.textContent = ` +
      "`Counts: ${fromCast}, ${assigned.count}, ${fromCall}`;" +
      `
`,
  );
  const result = run("list", "--json");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /unrecognised text operand unknownNumber\(\)/u);
  const { entries } = JSON.parse(result.stdout);
  for (const text of ["Copied from the declaration", "Copied from a write"])
    assert.ok(
      entries.some((entry) => entry.text === text),
      text,
    );
});

test("a shared component takes the audience and supplied text of each mount", (t) => {
  const { put, run, table } = fixture(t);
  table({ propRoles: { "player/debug/Shared.vue": { text: ["message"], control: ["name"] } } });
  put(
    "player/debug/Shared.vue",
    '<script setup lang="ts">defineProps<{ message: string }>();</script>\n' +
      "<template><p>{{ message }}</p><button>Dismiss</button></template>",
  );
  put("player/cards/index.ts", 'export { default as Notice } from "../debug/Shared.vue";');
  put(
    "player/debug/Menu.vue",
    '<script setup lang="ts">import { Notice } from "../cards";</script>\n' +
      '<template><Notice name="debug-menu" message="Debug message" /></template>',
  );
  put(
    "player/Room.vue",
    `<script setup lang="ts">
import { ref } from "vue";
import { Notice as Card } from "./cards";
const debugAvailable = true, debugRoom = ref(true), ready = true;
const props = { debugRoom };
const choice = props.debugRoom ? "Debug choice" : "Player choice";
const selected = Card;
</script>
<template>
  <Card name="player-menu" message="Player message" />
  <component v-if="debugAvailable" :is="selected" name="alias-menu" message="Alias message" />
  <button v-if="ready && debugAvailable">Open Debug</button>
  <button v-if="ready || debugAvailable">Open menu</button>
  <button>{{ choice }}</button>
</template>`,
  );

  const result = run("list", "--json");
  assert.equal(result.status, 0, result.stderr);
  const { entries, problems } = JSON.parse(result.stdout);
  assert.deepEqual(problems, []);
  const shared = entries.filter((entry) => entry.component === "Shared");
  assert.deepEqual(
    shared.map(({ text, audience, mounts }) => [text, audience, mounts[0].name]).sort(),
    [
      ["Alias message", "debug", "alias-menu"],
      ["Debug message", "debug", "debug-menu"],
      ["Dismiss", "debug", "alias-menu"],
      ["Dismiss", "debug", "debug-menu"],
      ["Dismiss", "player", "player-menu"],
      ["Player message", "player", "player-menu"],
    ],
  );
  for (const [text, audience] of [
    ["Open Debug", "debug"],
    ["Open menu", "player"],
    ["Debug choice", "debug"],
    ["Player choice", "player"],
  ]) {
    assert.deepEqual(
      entries.filter((entry) => entry.text === text).map((entry) => entry.audience),
      [audience],
    );
  }
});

test("a player's text with one of the term rule's words fails the check, a Debug text or an operand's name does not", (t) => {
  const { put, run } = fixture(t);
  put(
    "player/Room.vue",
    '<script setup lang="ts">const place = { line: 3 };</script>\n' +
      "<template><p>Some progress was lost.</p><p>Some saved data was lost.</p><p>Line {{ place.line }}</p></template>",
  );
  put("player/debug/Panel.vue", "<template><p>A saved value cannot be null.</p></template>");

  const refused = run("check");
  assert.equal(refused.status, 1, refused.stderr);
  const failures = [
    'player/Room.vue:2: player text holds "progress" (the term rule and Writing: session, saved data, can\'t) "Some progress was lost."',
  ];
  assert.deepEqual(refused.stderr.trim().split("\n"), failures);
  const json = run("check", "--explain-inputs", "--json");
  assert.equal(JSON.parse(json.stdout).problems.length, failures.length);
});

test("the check rejects an unknown origin and admits an explicitly declared one", (t) => {
  const { put, run, table, pinOrigins } = fixture(t);
  put(
    "player/feed.ts",
    "export declare function incoming(): string;\nexport const message = incoming();",
  );
  put(
    "player/Room.vue",
    '<script setup lang="ts">import { message } from "./feed";</script>\n' +
      '<template><p :title="message">{{ message || "Waiting for a message" }}</p></template>',
  );

  const rejected = run("check");
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(
    rejected.stderr,
    /player\/Room.vue:2 p @title: message has unrecognised text source incoming\(\) \(player\/feed.ts:2\)/u,
  );

  table({
    external: [
      {
        file: "player/feed.ts",
        owner: "message",
        expression: "incoming()",
        description: "Message from the active Tease",
      },
    ],
  });
  pinOrigins(
    ({ expression, at }) =>
      expression === "incoming()" && at.file === "player/Room.vue" && at.line === 2,
  );
  const accepted = run("check");
  assert.equal(accepted.status, 0, accepted.stderr);
  const { entries } = JSON.parse(run("list", "--json").stdout);
  assert.ok(entries.some((entry) => entry.text === "Waiting for a message"));
  assert.ok(entries.some((entry) => entry.source === "Message from the active Tease"));

  put(
    "player/feed.ts",
    "declare function anotherSource(): string;\nexport const message = anotherSource();",
  );
  const other = run("check");
  assert.equal(other.status, 1, other.stderr);
  assert.match(other.stderr, /anotherSource\(\)/u);
});

test("component and DOM text discovery classify the supplying syntax", (t) => {
  const { put, table, run } = fixture(t);
  put("player/Card.vue", "<template><article><slot /></article></template>");
  put(
    "player/Room.vue",
    `<script setup lang="ts">
import Card from "./Card.vue";
const title = "Shorthand heading";
const note = "Bound note";
const key = true ? "note" : "mode";
const props = { ["note"]: "Computed spread", note };
const overriding = { note: "Later spread" };
const merged = { note: "Replaced object prop", ...overriding };
const mode = "control";
</script>
<template>
  <p :title />
  <Card note="Static note" :mode />
  <Card :note />
  <Card :[key]="'Finite note'" />
  <Card v-bind="props" />
  <Card note="Replaced template prop" v-bind="merged" />
</template>`,
  );
  put(
    "player/render.ts",
    `
import { h as vnode } from "vue";
import Card from "./Card.vue";
vnode(Card, { note: "Render note" });
const node = document.createElement("button");
node["textContent"] += "Appended words";
node["setAttribute"]("aria-label", "Spoken button");
node.innerHTML = "<strong>Literal markup</strong>";
document.title = "Runtime title";
const other = { title: "", setAttribute(_key: string, _text: string) {} };
other.title = "Custom property";
other.setAttribute("aria-label", "Custom method");
`,
  );
  put("player/index.html", "<title>Playroom entry</title>");
  put("player/parent.html", "<title>Hosted entry</title>");
  const roles = { control: ["mode"] };
  table({ propRoles: { "player/Card.vue": roles } });
  const rejected = run("check");
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.equal([...rejected.stderr.matchAll(/unlisted text prop Card\.note/gu)].length, 6);

  table({ propRoles: { "player/Card.vue": { ...roles, text: ["note"] } } });
  const admitted = run("list", "--json");
  assert.equal(admitted.status, 0, admitted.stderr);
  const words = new Set(JSON.parse(admitted.stdout).entries.map(({ text }) => text));
  for (const word of [
    "Shorthand heading",
    "Static note",
    "Bound note",
    "Finite note",
    "Render note",
    "Later spread",
    "Appended words",
    "Spoken button",
    "Literal markup",
    "Runtime title",
    "Playroom entry",
    "Hosted entry",
  ])
    assert.ok(words.has(word), word);
  for (const word of [
    "control",
    "Custom property",
    "Custom method",
    "Computed spread",
    "Replaced object prop",
    "Replaced template prop",
  ])
    assert.ok(!words.has(word), word);

  put(
    "player/Unknown.vue",
    `<script setup lang="ts">
import Card from "./Card.vue";
declare const key: string, target: unknown;
declare function unknownProps(): {};
const disguised = "Still a supplied note" as unknown as boolean;
const data = { value: "Only known member" };
</script>
<template>
  <Card :[key]="'Unknown key'" />
  <Card v-bind="unknownProps()" />
  <Card :extra="disguised" />
  <component :is="target" />
  <p>{{ data[key] }}</p>
  <p v-html="key" />
</template>`,
  );
  const unknown = run("check");
  assert.equal(unknown.status, 1, unknown.stderr);
  assert.match(unknown.stderr, /cannot classify component input key/u);
  assert.match(unknown.stderr, /cannot classify component input unknownProps\(\)/u);
  assert.match(unknown.stderr, /unlisted text prop Card.extra/u);
  assert.match(unknown.stderr, /cannot classify component input target/u);
  assert.match(unknown.stderr, /unrecognised text source data\[key\]/u);
  assert.match(unknown.stderr, /cannot classify template text key/u);
});

test("constructor identity and pattern admission preserve proved words beside opaque fields", (t) => {
  const { put, table, run, pinOrigins } = fixture(t);
  put("player/errors.ts", "export class TransferError extends Error {}");
  put(
    "player/transfer.ts",
    `
import { TransferError as Refusal } from "./errors.js";
class Refused extends Refusal {}
function phrase(subject: string) { return ` +
      "`Unable to read ${subject}`" +
      `; }
new Refusal(phrase("local backup"));
new Refused("Wrong format");
function unrelated() {
  class TransferError extends Error {}
  return new TransferError("Internal wording");
}
declare function worker(): { message: string; other: string };
const reply = worker();
new Refusal(` +
      "`Details: ${reply.message}`" +
      `);
`,
  );
  const opaque = {
    file: "player/transfer.ts",
    owner: "reply",
    expression: "worker()",
    fields: ["message"],
    destinations: ["player/transfer.ts#TransferError"],
    issue: 5842,
    description: "Worker transfer refusal message",
  };
  table({
    producers: [{ file: "player/errors.ts", symbol: "TransferError", kind: "constructor" }],
    opaque: [opaque],
  });
  pinOrigins(
    ({ expression, fields, destination }) =>
      expression === "worker()" &&
      fields.join(".") === "message" &&
      destination === "player/transfer.ts#TransferError",
  );
  const admitted = run("check", "--explain-inputs", "--json");
  assert.equal(admitted.status, 0, admitted.stderr);
  const { entries, residuals, producers } = JSON.parse(admitted.stdout);
  assert.deepEqual(
    producers.map(({ declaration }) => declaration),
    ["player/errors.ts#TransferError"],
  );
  const words = entries.map(({ text }) => text);
  for (const word of ["Unable to read", "local backup", "Wrong format", "Details:"])
    assert.ok(words.includes(word), word);
  assert.ok(!words.includes("Internal wording"));
  assert.deepEqual(
    residuals.map(({ fields, issue }) => [fields, issue]),
    [[["message"], 5842]],
  );
  assert.match(admitted.stderr, /unchecked opaque text .*#5842/u);

  put(
    "player/unknown.ts",
    `
import { TransferError } from "./errors.js";
declare const arbitrary: string;
new TransferError("Prefix " + arbitrary);
`,
  );
  const rejected = run("check");
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /unrecognised text operand arbitrary .*player\/unknown\.ts:4/u);
  put(
    "player/transfer.ts",
    `
import { TransferError } from "./errors.js";
declare function worker(): { message: string; other: string };
const reply = worker();
new TransferError(reply.other);
`,
  );
  const wrongField = run("check");
  assert.equal(wrongField.status, 1, wrongField.stderr);
  assert.match(wrongField.stderr, /unclassified opaque text source worker\(\)\.other/u);
});

// (a declared opaque field moved by an edit that changes no text: the check fails, and --write-pins writes the entries
// its failure names, after which the check passes)
test("a declared field whose source or receiving site moved fails, and --write-pins writes its originSites entries", async (t) => {
  const { put, table, run, pinOrigins, read } = fixture(t);
  put("player/errors.ts", "export class TransferError extends Error {}");
  const source = (call, guard) =>
    `import { TransferError } from "./errors.js";
declare function worker(): { message: string };
const reply = ${call};
new TransferError(reply.message);
new TransferError(reply.message + "?");
${guard}new TransferError(reply.message + "!");
`;
  put("player/transfer.ts", source("worker()", ""));
  table({
    producers: [{ file: "player/errors.ts", symbol: "TransferError", kind: "constructor" }],
    opaque: [
      {
        file: "player/transfer.ts",
        owner: "reply",
        expression: "worker()",
        fields: ["message"],
        destinations: ["player/transfer.ts#TransferError"],
        issue: 5842,
        description: "Worker transfer refusal message",
      },
    ],
  });
  pinOrigins(({ expression }) => expression === "worker()");
  // the table in its own layout, which a write keeps
  const path = "player/text-slots.json";
  const layout = { parser: "json", printWidth: 100 };
  put(path, await prettier.format(JSON.stringify(JSON.parse(read(path)), null, 2), layout));
  assert.equal(run("check").status, 0);
  const pinned = () =>
    Object.values(JSON.parse(read("player/text-slots.json")).originSites)
      .flatMap(Object.values)
      .flat().length;
  const count = pinned();
  // a moved site beside a failure with no originSites change to name: nothing is written
  put(
    "player/transfer.ts",
    `${source("worker()", "if (reply) ")}new TransferError(reply.other);\n`,
  );
  const before = read("player/text-slots.json");
  const refused = run("check", "--write-pins");
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /not written: 1 of 2 failures name no originSites change/u);
  assert.equal(read("player/text-slots.json"), before);
  for (const [call, guard, what] of [
    ["worker()", "if (reply) ", "one of three receiving sites moved"],
    ["(worker())", "if (reply) ", "the source site moved"],
  ]) {
    put("player/transfer.ts", source(call, guard));
    const moved = run("check");
    assert.equal(moved.status, 1, `${what}: ${moved.stderr}`);
    // the command comes first, so a caller that shows only a failure's first lines still names it (#6594)
    assert.match(
      moved.stderr,
      /^node tools\/player-texts\.mjs check --write-pins(?:\s|$)/u,
      `${what}: ${moved.stderr}`,
    );
    const written = run("check", "--write-pins");
    assert.equal(written.status, 0, `${what}: ${written.stderr}`);
    assert.equal(pinned(), count, `${what}: each moved entry replaces one: ${written.stdout}`);
    assert.ok(await prettier.check(read(path), layout), `${what}: ${read(path)}`);
  }
});

test("check --against gives the verdict a real merge and check give, and refuses where they would differ", (t) => {
  const { put, table, run, git, pinOrigins } = fixture(t);
  git("init", "-q", "-b", "main");
  put("player/errors.ts", "export class TransferError extends Error {}");
  const transfer = (guard) =>
    `import { TransferError } from "./errors.js";
declare function worker(): { message: string };
const reply = worker();
${guard}new TransferError(reply.message);
`;
  put("player/transfer.ts", transfer(""));
  table({
    producers: [{ file: "player/errors.ts", symbol: "TransferError", kind: "constructor" }],
    opaque: [
      {
        file: "player/transfer.ts",
        owner: "reply",
        expression: "worker()",
        fields: ["message"],
        destinations: ["player/transfer.ts#TransferError"],
        issue: 5842,
        description: "Worker transfer refusal message",
      },
    ],
  });
  pinOrigins(() => true);
  git("add", ".");
  git("commit", "-qm", "base");
  const branch = (name, files) => {
    git("switch", "-qc", name, "main");
    for (const [path, value] of Object.entries(files)) put(path, value);
    git("add", ".");
    git("commit", "-qm", name);
  };
  branch("passes", { "player/Help.vue": "<template><p>Help</p></template>" });
  branch("moved", { "player/transfer.ts": transfer("if (reply) ") });
  branch("conflicts", { "player/Room.vue": "<template><h1>Begin</h1></template>" });
  branch("packages", { "package.json": "{}" });
  // the head's own line moves the place a failure names in the merge, which neither commit alone gives
  branch("head", {
    "player/Room.vue": "<template><h1>Start</h1></template>",
    "player/transfer.ts": `// the worker's reply\n${transfer("")}`,
  });
  for (const [ref, status] of [
    ["passes", 0],
    ["moved", 1],
  ]) {
    const asked = run("check", "--against", ref);
    git("merge", "-q", "--no-edit", ref);
    const merged = run("check");
    git("reset", "-q", "--hard", "ORIG_HEAD");
    assert.equal(asked.status, status, `${ref}: ${asked.stderr}`);
    assert.equal(merged.status, status, `${ref}: ${merged.stderr}`);
    assert.equal(asked.stderr.replace(" after the merge", ""), merged.stderr, ref);
  }
  // a merge rule the worktree holds uncommitted takes no part: the conflict stands
  put(".gitattributes", "player/Room.vue merge=union\n");
  for (const [ref, refusal] of [
    ["conflicts", /do not merge cleanly, conflicts in player\/Room\.vue$/mu],
    ["packages", /the merge's package\.json differ/u],
  ]) {
    const asked = run("check", "--against", ref);
    assert.equal(asked.status, 2, `${ref}: ${asked.stderr}`);
    assert.match(asked.stderr, refusal, ref);
  }
});

test("the supported expression surfaces send each value kind to admission", (t) => {
  const { put, table, run, pinOrigins } = fixture(t);
  const values = {
    literal: '"Literal words"',
    pattern: "`Pattern words ${3}`",
    "non-text": "undefined",
    external: "data",
    opaque: "reply.message",
    failure: "missing()",
  };
  const surfaces = {
    content: { src: "player/Room.vue", slot: "p", source: (value) => `<p>{{ ${value} }}</p>` },
    attribute: {
      src: "player/Room.vue",
      slot: "p @aria-label",
      source: () => '<p aria-label="Literal words" />',
      kinds: ["literal"],
    },
    binding: {
      src: "player/Room.vue",
      slot: "p @title",
      source: (value) => `<p :title='${value}' />`,
    },
    spread: {
      src: "player/Room.vue",
      slot: "p",
      source: (value) => `<p v-bind='{ title: ${value} }' />`,
    },
    "dynamic-attribute": {
      src: "player/Room.vue",
      slot: "p @title",
      source: (value) => `<p :[key]='${value}' />`,
    },
    html: {
      src: "player/Room.vue",
      slot: "p @html",
      source: (value) => `<p v-html='${value}' />`,
      kinds: ["literal", "non-text", "failure"],
    },
    "component-prop": {
      src: "player/Room.vue",
      slot: "Card @title",
      source: (value) => `<Card :title='${value}' />`,
    },
    "render-child": {
      src: "player/render.ts",
      slot: "p",
      source: (value) => `h("p", null, ${value});`,
    },
    "render-prop": {
      src: "player/render.ts",
      slot: "p @title",
      source: (value) => `h("p", { title: ${value} });`,
    },
    "dom-property": {
      src: "player/render.ts",
      slot: "document @title",
      source: (value) => `document.title = ${value};`,
    },
    "dom-attribute": {
      src: "player/render.ts",
      slot: "document.body.setAttribute @aria-label",
      source: (value) => `document.body.setAttribute("aria-label", ${value});`,
    },
    producer: {
      src: "player/render.ts",
      slot: "CaptionError",
      source: (value) => `new CaptionError(${value});`,
    },
  };
  const expected = new Map();
  const cases = (file, firstLine) =>
    Object.entries(surfaces)
      .filter(([, { src }]) => src === file)
      .flatMap(([surface, { source, slot, kinds = Object.keys(values) }]) =>
        kinds.map((kind) => ({ source: source(values[kind]), surface, slot, kind })),
      )
      .map(({ source, surface, slot, kind }, index) => {
        expected.set(`${file}:${firstLine + index}`, { surface, slot, kind });
        return source;
      })
      .join("\n");
  const declarations = `declare function readSource(): string;
export const data = readSource();
declare function readReply(): { message: string };
export const reply = readReply();`;
  put("player/inputs.ts", declarations);
  put("player/Card.vue", "<template><article /></template>");
  put(
    "player/Room.vue",
    `<script setup lang="ts">import Card from "./Card.vue";
import { data, reply } from "./inputs.js";
const key = "title";
</script><template>
${cases("player/Room.vue", 5)}
</template>`,
  );
  put(
    "player/render.ts",
    `import { h } from "vue";
import { data, reply } from "./inputs.js";
class CaptionError extends Error {}
${cases("player/render.ts", 4)}`,
  );
  table({
    producers: [{ file: "player/render.ts", symbol: "CaptionError", kind: "constructor" }],
    external: [
      {
        file: "player/inputs.ts",
        owner: "data",
        expression: "readSource()",
        description: "External fixture input",
      },
    ],
    opaque: [
      {
        file: "player/inputs.ts",
        owner: "reply",
        expression: "readReply()",
        fields: ["message"],
        destinations: [
          ...new Set(Object.values(surfaces).map(({ src, slot }) => `${src}#${slot}`)),
        ],
        issue: 5842,
        description: "Opaque fixture reply",
      },
    ],
  });
  pinOrigins(
    ({ expression, at }) =>
      (expression === "readSource()" || expression === "readReply()") &&
      ["external", "opaque"].includes(expected.get(`${at.file}:${at.line}`)?.kind),
  );
  const result = run("check", "--explain-inputs", "--json");
  assert.equal(result.status, 1, result.stderr);
  const { slots, surfaces: supported, dispositions } = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(surfaces).sort(), supported.toSorted());
  assert.deepEqual(Object.keys(values).sort(), dispositions.toSorted());
  for (const [site, { surface, slot, kind }] of expected) {
    const observed = slots.filter(
      (cand) =>
        cand.surface === surface && cand.slot === slot && `${cand.file}:${cand.line}` === site,
    );
    assert.equal(observed.length, 1, `${site} ${surface} ${slot} ${kind}`);
    assert.ok(
      observed[0].leaves.some(({ disposition }) => disposition === kind),
      `${site} ${surface} ${kind}: ${JSON.stringify(observed[0].leaves)}`,
    );
    assert.equal(observed[0].dispositions.includes("failure"), kind === "failure", site);
  }
});

test("a named scoped slot forwards its supplying component's bound text", (t) => {
  const { put, run } = fixture(t);
  put(
    "player/Supplier.vue",
    '<script setup lang="ts">const source = { label: "Supplied caption" };</script>\n' +
      '<template><slot name="caption" :title="source.label" /></template>',
  );
  put(
    "player/Room.vue",
    '<script setup lang="ts">import Supplier from "./Supplier.vue";</script>\n' +
      '<template><Supplier><template #caption="{ title }"><p :title /></template></Supplier></template>',
  );
  const listing = run("list", "--json");
  assert.equal(listing.status, 0, listing.stderr);
  assert.ok(
    JSON.parse(listing.stdout).entries.some(
      ({ text, file, at }) =>
        text === "Supplied caption" &&
        file === "player/Supplier.vue" &&
        at.file === "player/Room.vue",
    ),
  );
});

test("the diff compares two committed trees and ignores both line movement and dirty files", (t) => {
  const { put, run, git } = fixture(t);
  git("init", "-q", "-b", "main");
  put(
    "player/Room.vue",
    "<template><h1>Start</h1><p>Unchanged</p><aside>Old help</aside></template>",
  );
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  put(
    "player/Room.vue",
    "<template>\n<h1>Continue</h1><p>Unchanged</p><footer>Save</footer></template>",
  );
  git("commit", "-qam", "head");
  put("player/Room.vue", "<template>Worktree only</template>");
  const result = run("diff", base, "HEAD", "--json");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const groups = JSON.parse(result.stdout);
  assert.equal(groups.length, 1);
  const [{ component, added, changed, removed }] = groups;
  assert.equal(component, "Room");
  assert.deepEqual(
    added.map(({ text }) => text),
    ["Save"],
  );
  assert.deepEqual(
    changed.map(({ before, after }) => [before.text, after.text]),
    [["Start", "Continue"]],
  );
  assert.deepEqual(
    removed.map(({ text }) => text),
    ["Old help"],
  );
  const overview = run("list", "--at", base, "--json");
  assert.equal(overview.status, 0, overview.stderr);
  assert.ok(JSON.parse(overview.stdout).entries.some(({ text }) => text === "Start"));
});

test("the snapshot closure follows a shared barrel and rejects local edges outside the admitted roots", (t) => {
  const { put, run, git } = fixture(t);
  git("init", "-q", "-b", "main");
  put(
    "player/Room.vue",
    `<script setup lang="ts">
import { words } from "@/barrel/child.js";
</script>
<template><p>{{ words }}</p></template>`,
  );
  put("player/vue/src/barrel/index.ts", 'export { words } from "../../../../src/words.js";');
  put("player/vue/src/barrel/child.ts", 'export { words } from ".";');
  put("src/words.ts", 'export const words = "Shared beginning";');
  git("add", ".");
  git("commit", "-qm", "Shared begin");
  const before = git("rev-parse", "HEAD");
  put("src/words.ts", 'export const words = "Shared ending";');
  git("add", "src/words.ts");
  git("commit", "-qm", "Shared end");
  const after = git("rev-parse", "HEAD");

  put("src/words.ts", 'export { words } from "../tools/other.js";');
  put("tools/other.ts", 'export const words = "Out of scope";');
  const diff = run("diff", before, after, "--json");
  assert.equal(diff.status, 0, diff.stderr);
  const changes = JSON.parse(diff.stdout).flatMap(({ changed }) => changed);
  assert.ok(
    changes.some(
      ({ before, after }) => before.text === "Shared beginning" && after.text === "Shared ending",
    ),
  );
  const result = run("check", "--explain-inputs", "--json");
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stderr,
    /src\/words.ts:1: cannot resolve Playroom text input \.\.\/tools\/other.js/u,
  );
  const { inputs } = JSON.parse(result.stdout);
  assert.ok(
    inputs.some(
      ({ file, reason }) => file === "src/words.ts" && reason === "player/vue/src/barrel/index.ts",
    ),
  );
  assert.ok(inputs.every(({ file }) => file !== "tools/other.ts"));
});

test("the diff reports guard, branch and named mount changes alongside stable wording", (t) => {
  const { put, run, git, table } = fixture(t);
  table({ propRoles: { "player/Card.vue": { control: ["name"] } } });
  git("init", "-q", "-b", "main");
  put("player/Card.vue", "<template><h1>Help</h1></template>");
  const room = (guard, mountName, mountGuard, a, b) => `<script setup lang="ts">
import Card from "./Card.vue";
const ready = true, started = true, expanded = true, helpOpen = true, active = true;
</script>
<template>
  <div v-if="${guard}">Continue</div>
  <p v-if="active">${a}</p><p v-else>${b}</p>
  <Card v-if="${mountGuard}" name="${mountName}" />
</template>`;
  put("player/Room.vue", room("ready", "settings", "expanded", "On", "Off"));
  git("add", ".");
  git("commit", "-qm", "base");
  put("player/Room.vue", room("started", "menu", "helpOpen", "Off", "On"));
  git("commit", "-qam", "head");
  const result = run("diff", "HEAD^", "HEAD", "--json");
  assert.equal(result.status, 0, result.stderr);
  const groups = JSON.parse(result.stdout);
  const changes = groups.flatMap((group) => group.changed);
  assert.equal(changes.length, 4);
  assert.ok(groups.every((group) => group.added.length === 0 && group.removed.length === 0));
  const change = (text) =>
    changes.find(({ before, after }) => before.text === text && after.text === text);
  assert.deepEqual(change("Continue").before.guards, ["ready"]);
  assert.deepEqual(change("Continue").after.guards, ["started"]);
  assert.deepEqual(change("On").before.guards, ["active"]);
  assert.deepEqual(change("On").after.guards, ["!(active)"]);
  assert.deepEqual(
    change("Help").before.mounts.map(({ name, guards }) => [name, guards]),
    [["settings", ["expanded"]]],
  );
  assert.deepEqual(
    change("Help").after.mounts.map(({ name, guards }) => [name, guards]),
    [["menu", ["helpOpen"]]],
  );
  const human = run("diff", "HEAD^", "HEAD");
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /Continue[^\n]*if ready → [^\n]*Continue[^\n]*if started/u);
  assert.match(
    human.stdout,
    /<Card settings>[^\n]*if expanded → [^\n]*<Card menu>[^\n]*if helpOpen/u,
  );
  put("player/Room.vue", "\n\n" + room("started", "menu", "helpOpen", "Off", "On"));
  put("player/Card.vue", "\n<template><h1>Help</h1></template>");
  git("commit", "-qam", "line movement");
  const moved = run("diff", "HEAD^", "HEAD", "--json");
  assert.equal(moved.status, 0, moved.stderr);
  assert.deepEqual(JSON.parse(moved.stdout), []);
});

test("native templates, render aliases, HTML fragments and finite DOM methods reach text admission", (t) => {
  const { put, table, run } = fixture(t);
  table({ tagAttributes: { input: ["value"], option: ["label"] } });
  put(
    "player/Room.vue",
    `<script setup lang="ts">const tag = "input";</script>
<template>
  <component :is="tag" value="Dynamic input" />
  <component is="option" label="Native option" />
  <input type="date" value="Vue calendar state" />
  <div v-html="'<input value=&quot;HTML input&quot;><p>{{ visible braces }}</p><input type=&quot;date&quot; value=&quot;HTML calendar state&quot;>'" />
</template>`,
  );
  put("player/barrel.ts", 'export { h as render } from "vue";');
  put(
    "player/render.ts",
    `import { render } from "./barrel";
const make = render;
make("input", { value: "Rendered input" });
make("input", { type: "date", value: "Render calendar state" });
make("p", null, [[["Nested child"]]]);
const button = document.createElement("button");
const method = Math.random() > 0.5 ? "setAttribute" : "insertAdjacentHTML";
button[method]("beforeend", "<option label='DOM option'>Finite method</option>");
button.setAttribute("aria-label", "Single method");
const input = document.createElement("input");
input.type = "date";
input.value = "DOM calendar state";
const custom = { setAttribute(_name: string, _value: string) {} };
custom.setAttribute("aria-label", "Custom control");
declare const nameFromRuntime: string;
button[nameFromRuntime]("aria-label", "Unproved method");
declare const unknownTag: string;
make(Math.random() > 0.5 ? "input" : unknownTag, { value: "Proved native alternative" });
`,
  );
  const result = run("check", "--explain-inputs", "--json");
  assert.equal(result.status, 1, result.stderr);
  const { entries, problems } = JSON.parse(result.stdout);
  for (const [file, line, text] of [
    ["player/Room.vue", 3, "Dynamic input"],
    ["player/Room.vue", 4, "Native option"],
    ["player/Room.vue", 6, "HTML input"],
    ["player/Room.vue", 6, "{{ visible braces }}"],
    ["player/render.ts", 3, "Rendered input"],
    ["player/render.ts", 5, "Nested child"],
    ["player/render.ts", 8, "DOM option"],
    ["player/render.ts", 8, "Finite method"],
    ["player/render.ts", 9, "Single method"],
    ["player/render.ts", 18, "Proved native alternative"],
  ])
    assert.ok(
      entries.some((row) => row.at.file === file && row.at.line === line && row.text === text),
      text,
    );
  assert.ok(
    entries.every(({ text }) => !text.includes("calendar state") && text !== "Custom control"),
  );
  assert.deepEqual(
    problems.map(({ file, line, diagnostic }) => [file, line, diagnostic]),
    [
      ["player/render.ts", 16, "cannot classify DOM text sink"],
      ["player/render.ts", 18, "cannot classify component input"],
    ],
  );
});

test("computed writes, defaults, local methods and partial Vue composition retain each site's evidence", (t) => {
  const { put, run } = fixture(t);
  put(
    "player/expr.ts",
    `const data = { label: "Initial field", other: "" };
const key = Math.random() > 0.5 ? "label" : "other";
data[key] = "Computed write";
document.title = data.label;
function optional(value = "Defaulted argument") { return value; }
document.title = optional(undefined);
function banner(Object: { freeze(s: string): string }) { return Object.freeze("Ignored input"); }
document.title = banner({ freeze: () => "Actual helper result" });
const access = { get label() { return "Selected getter"; } };
document.title = access.label;
declare const unknownKey: string;
declare function newValue(): string;
data[unknownKey] = newValue();
document.title = data.other;
const parts = ["Spread member"];
document.title = [...parts, "Following member"][1];
`,
  );
  put(
    "player/Room.vue",
    `<script setup lang="ts">
declare const missing: string;
const unknown: string = ["title"].join("");
const claimed = unknown as "id";
function keyFromBody(): "id" { return "title" as "id"; }
</script>
<template>
  <p :[claimed]="'Actually a title'" />
  <p>Outer words {{ "Inline words" }} {{ missing }}</p>
  <p :[keyFromBody()]="'Body provides title'" />
</template>`,
  );
  const result = run("check", "--explain-inputs", "--json");
  assert.equal(result.status, 1, result.stderr);
  const { entries, problems } = JSON.parse(result.stdout);
  for (const [file, line, text] of [
    ["player/expr.ts", 4, "Computed write"],
    ["player/expr.ts", 6, "Defaulted argument"],
    ["player/expr.ts", 8, "Actual helper result"],
    ["player/expr.ts", 10, "Selected getter"],
    ["player/expr.ts", 16, "Following member"],
    ["player/Room.vue", 9, "Outer words"],
    ["player/Room.vue", 9, "Inline words"],
    ["player/Room.vue", 10, "Body provides title"],
  ])
    assert.ok(
      entries.some((row) => row.at.file === file && row.at.line === line && row.text === text),
      text,
    );
  assert.ok(
    entries.every(
      ({ text }) => !["Ignored input", "Actually a title", "Spread member"].includes(text),
    ),
  );
  assert.ok(
    problems.some(
      ({ file, line, expression }) =>
        file === "player/Room.vue" && line === 8 && expression === "claimed",
    ),
  );
  assert.ok(
    problems.some(
      ({ file, line, unresolved }) =>
        file === "player/Room.vue" && line === 9 && unresolved === "missing",
    ),
  );
  assert.ok(
    problems.some(
      ({ line, unresolved, origin }) =>
        line === 14 && unresolved === "newValue()" && origin.line === 13,
    ),
  );
});

test("an opaque selection admits its exact catch, callback or Worker result and receiving site", (t) => {
  const { put, table, run, pinOrigins } = fixture(t);
  const file = "player/edges.ts";
  const destination = file + "#document @title";
  function opaque(owner, expression, fields, handler) {
    return {
      file,
      owner,
      expression,
      fields,
      handler,
      destinations: [destination],
      issue: 5842,
      description: "Named transfer data",
    };
  }
  table({
    producers: [
      { file: "player/worker.ts", symbol: "prepare", kind: "result", fields: [["label"]] },
    ],
    opaque: [
      opaque("accept", "error", ["message"], { operations: [], guards: [] }),
      opaque("callbackResult", "reply()", ["label"]),
      opaque("reply", 'request("review")', ["label"]),
    ],
  });
  put(
    file,
    `declare function loadA(): Promise<string>;
declare function loadB(): Promise<string>;
async function accept(first: Promise<string>, second: Promise<string>) {
  try { await first; } catch (error) { document.title = (error as Error).message; }
  try { await second; } catch (error) { document.title = (error as Error).message; }
}
void accept(loadA(), loadB());
function callbackResult(reply: () => { label: string; alternate: string }) {
  return reply();
}
const callback = callbackResult(() => ({ label: "Authored callback success", alternate: "Other callback field" }));
document.title = callback.label;
declare function transport(): { label: string; alternate: string };
const unknownCallback = callbackResult(transport);
document.title = Math.random() > 0.5 ? unknownCallback.label : alternateCallback().label;
document.title = unknownCallback.label;
const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
declare function request(op: string): { label: string; alternate: string };
const reply = request("review");
document.title = reply.label;
document.title = reply.alternate;
const unapproved = request("preview");
document.title = "Worker success" + unapproved.label;
declare function otherTransport(): { label: string; alternate: string };
function alternateCallback() { return callbackResult(otherTransport); }
`,
  );
  put(
    "player/worker.ts",
    'function prepare() { return { label: "Generated label" }; }\npostMessage(prepare());',
  );
  pinOrigins(
    ({ at, owner, operations, callback }) =>
      (at.line === 4 &&
        owner === "accept" &&
        operations.some(({ name }) => name === "loadA") &&
        operations.every(({ name }) => name !== "loadB")) ||
      (at.line === 15 && owner === "callbackResult" && callback?.name === "transport") ||
      (at.line === 20 && owner === "reply"),
  );
  const result = run("check", "--explain-inputs", "--json");
  assert.equal(result.status, 1, result.stderr);
  const { entries, problems, residuals, inputs } = JSON.parse(result.stdout);
  assert.deepEqual(
    residuals.map(({ at }) => at.line),
    [4, 15, 20],
  );
  assert.deepEqual(
    problems.map(({ line }) => line),
    [5, 15, 16, 21, 23],
  );
  assert.ok(entries.some(({ at, text }) => at.line === 12 && text === "Authored callback success"));
  assert.ok(entries.some(({ at, text }) => at.line === 23 && text === "Worker success"));
  assert.ok(
    entries.some(
      ({ file, line, text }) =>
        file === "player/worker.ts" && line === 1 && text === "Generated label",
    ),
  );
  assert.ok(inputs.some(({ file }) => file === "player/worker.ts"));
});

test("HTML inline modules and Vue script src join the closure and registered tables cannot disappear", (t) => {
  const { put, table, run, git } = fixture(t);
  git("init", "-q", "-b", "main");
  put(
    "player/Room.vue",
    '<script src="../src/room.ts" lang="ts"></script><template><p>Room</p></template>',
  );
  put("src/room.ts", 'document.title = "Vue external script"; export default {};');
  put("src/inline.ts", 'document.title = "HTML inline module";');
  for (const file of ["player/vue/vite.config.ts", "player/vue/tsconfig.json"])
    put(file, readFileSync(new URL("../../" + file, import.meta.url), "utf8"));
  put(
    "player/vue/index.html",
    `<title>Page title</title>
<script type="module">import "../../src/inline.ts";</script>
<script type="module" src="../../src/missing.ts"></script>`,
  );
  put("player/vue/parent.html", "<title>Parent title</title>");
  put("player/producer.ts", "export const regular = 'regular';");
  git("add", "src", "player/Room.vue", "player/vue", "player/producer.ts");
  git("commit", "-qm", "Before registration");
  const old = git("rev-parse", "HEAD");
  table({ producers: [{ file: "player/producer.ts", symbol: "gone", kind: "value" }] });
  const result = run("check", "--explain-inputs", "--json");
  const { entries, problems, inputs } = JSON.parse(result.stdout);
  for (const [file, text] of [
    ["src/room.ts", "Vue external script"],
    ["src/inline.ts", "HTML inline module"],
  ])
    assert.ok(
      entries.some((row) => row.file === file && row.text === text),
      text,
    );
  assert.ok(
    inputs.some(
      ({ file, reason }) => file === "src/inline.ts" && reason === "player/vue/index.html",
    ),
  );
  assert.ok(
    problems.some(
      ({ file, line, expression }) =>
        file === "player/vue/index.html" && line === 3 && expression.endsWith("missing.ts"),
    ),
  );
  const historical = run("list", "--at", old, "--json");
  assert.equal(historical.status, 1);
  assert.match(historical.stderr, /worktree fallback/u);
  assert.match(historical.stderr, /cannot resolve text producer player\/producer.ts#gone.value/u);
  table();
  git("add", "player/text-slots.json");
  git("commit", "-qm", "Registered");
  git("rm", "player/text-slots.json");
  git("commit", "-qm", "Deleted table");
  table();
  const deleted = run("diff", "HEAD^", "HEAD", "--json");
  assert.equal(deleted.status, 1);
  assert.match(
    deleted.stderr,
    /HEAD player\/text-slots.json:1: missing registered Playroom text table/u,
  );
  assert.match(deleted.stderr, /partial text diff: HEAD/u);
});

// Each write of `notation`'s stack is a row of its own, and the countdown reaches the page through a `computed` with a
// body and an optional prop that is passed in kebab case.
test("a thrown refusal, a work stack's texts and a Debug countdown are listed with their audience", (t) => {
  const { put, table, run, read } = fixture(t);
  table({
    debugGuards: ["debugLine"],
    propRoles: { "player/Line.vue": { forward: ["debug-line"] } },
    producers: [
      {
        file: "player/open.ts",
        symbol: "ops.openBuild",
        kind: "throw",
        constructors: ["player/refused.ts#BuildRefused"],
        component: "Problem",
      },
    ],
  });
  put(
    "player/refused.ts",
    "export class BuildRefused {\n  constructor(readonly text: string) {}\n}\n" +
      "export class Internal {\n  constructor(readonly text: string) {}\n}\n",
  );
  put(
    "player/open.ts",
    `import { BuildRefused, Internal } from "./refused.js";
export const ops = {
  openBuild(status: number) {
    const later = () => Promise.reject(new BuildRefused("No build comes later."));
    if (status === 0) return later();
    if (status === 1) throw new Error("The package request failed with HTTP " + status);
    if (status === 2) throw new BuildRefused("This host loads no build.");
    throw new Internal("Internal wording");
  },
};
export function elsewhere() {
  throw new Error("Outside wording");
}
`,
  );
  put(
    "player/text.ts",
    `export function countdown(kind: "wait" | "button", seconds: number): string {
  if (seconds === 0) return "Wait elapsed";
  switch (kind) {
    case "wait":
      return \`Continues in \${seconds} s\`;
    case "button":
      return \`Press within \${seconds} s\`;
  }
}
type Work = { value: string } | { text: string };
const quoted = (text: string): string => JSON.stringify(text);
export function notation(value: string): string {
  const output: string[] = [];
  const work: Work[] = [{ value }];
  while (work.length > 0) {
    const next = work.pop()!;
    if ("text" in next) {
      output.push(next.text);
      continue;
    }
    work.push({ text: "]" }, { value }, { text: \`\${output.length > 1 ? ", " : ""}\${quoted(value)}: \` });
    work.push({ text: "dict{ " });
    if (value === "") work.push({ text: \`\${value}: \` });
  }
  return output.join("");
}
`,
  );
  put(
    "player/countdown-line.ts",
    `import { computed } from "vue";
import { countdown } from "./text";
export function useCountdown(seconds: number) {
  const line = computed(() => {
    const left = Math.ceil(seconds);
    return left < 0 ? null : countdown("wait", left);
  });
  return { line };
}
`,
  );
  put(
    "player/Line.vue",
    `<script setup lang="ts">defineProps<{ debugLine?: string | null }>();</script>
<template><p v-if="debugLine">{{ debugLine }}</p></template>
`,
  );
  put(
    "player/Room.vue",
    `<script setup lang="ts">
import Line from "./Line.vue";
import { useCountdown } from "./countdown-line";
import { notation } from "./text";
const countdown = useCountdown(3);
</script>
<template>
  <Line :debug-line="countdown.line.value" />
  <p>{{ notation("a") }}</p>
</template>
`,
  );
  const { entries, problems } = JSON.parse(run("check", "--explain-inputs", "--json").stdout);
  // The stack's own value, which this fixture's table does not admit, is all that stays unread.
  assert.deepEqual(
    problems.map(({ file, unresolved }) => [file, unresolved]),
    [["player/Room.vue", "work.pop().text"]],
  );
  for (const text of [
    "The package request failed with HTTP",
    "This host loads no build.",
    "No build comes later.",
    "dict{",
    "]",
  ])
    assert.ok(
      entries.some((row) => row.text.includes(text) && row.audience === "player"),
      `${text} in ${JSON.stringify(entries.map((row) => row.text))}`,
    );
  for (const text of ["Internal wording", "Outside wording"])
    assert.ok(!entries.some((row) => row.text.includes(text)), text);
  for (const text of [
    "Wait elapsed",
    "Continues in {{ seconds }} s",
    "Press within {{ seconds }} s",
  ])
    assert.deepEqual(
      [
        ...new Set(
          entries
            .filter((row) => row.text === text)
            .map(({ audience, at }) => `${audience} at ${at.file}`),
        ),
      ],
      ["debug at player/Line.vue"],
      text,
    );
  const lines = read("player/text.ts").split("\n");
  for (const [text, ...codes] of [
    [":", 'work.push({ text: "]" }', 'if (value === "") work.push'],
    ["Press within {{ seconds }} s", "Press within"],
  ])
    assert.deepEqual(
      entries
        .filter((row) => row.text === text)
        .map(({ file, line }) => `${file}:${line}`)
        .sort(),
      codes
        .map((code) => `player/text.ts:${lines.findIndex((line) => line.includes(code)) + 1}`)
        .sort(),
      text,
    );
});
