import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { findings, listed, runtimeOnlyMessages } from "./runtime-only-messages.mjs";

const FILES = {
  "src/rules.ts": `
    const words = (name: string) => \`no \${name}\`;
    export function askedMessage() { return words("a"); }
    export function lateMessage() { return words("b"); }
    export function helpedMessage() { return words("c"); }`,
  "src/shared.ts": `
    import { helpedMessage } from "./rules.js";
    export function helper() { return helpedMessage(); }`,
  "src/runtime/run.ts": `
    import * as rules from "../rules.js";
    export function run() { return [rules.askedMessage(), rules.lateMessage(), rules.helpedMessage()]; }`,
  "src/semantic/check.ts": `
    import { askedMessage as asked } from "../rules.js";
    import { helper } from "../shared.js";
    export function check() { return [asked(), helper()]; }`,
};

test("a message only the run gives is found, one the compiler reaches by another name or through a shared helper is not", () => {
  assert.deepEqual(runtimeOnlyMessages(new Map(Object.entries(FILES))), [
    "src/rules.ts#lateMessage",
  ]);
});

test("a message off the list and an entry without its message both fail", () => {
  const list = listed("message\tcompile\twhy\nsrc/a.ts#aMessage\tnobody\t#1\n");
  assert.match(
    findings(["src/a.ts#bMessage"], list).join("\n"),
    /^src\/a\.ts#bMessage: only the run[^\n]*\nsrc\/a\.ts#aMessage: the compiler reaches[^\n]*$/u,
  );
  assert.throws(
    () => listed("message\tcompile\twhy\nsrc/a.ts#aMessage\tsomebody\t#1\n"),
    /not a message/u,
  );
});

test("the list names exactly the messages that only the run gives", () => {
  const check = fileURLToPath(new URL("./runtime-only-messages.mjs", import.meta.url));
  const ran = spawnSync(process.execPath, [check], { encoding: "utf8" });
  assert.deepEqual([ran.status, ran.stderr], [0, ""]);
});
