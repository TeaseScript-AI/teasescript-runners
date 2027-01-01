import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  CheckpointError,
  serializeValidatedRuntimeJson,
} from "../../../src/runtime/snapshot/checkpoint-json.js";
import {
  readSaveText,
  readSaveTextWithin,
  writeSave,
  writeSaveWithin,
} from "../../../src/runtime/snapshot/save-envelope.js";
import { readSaveOnce } from "../../../src/runtime/chain/save.js";
import { RUNTIME_ABI } from "../../../src/runtime/entries/abi.js";
import { SAVE_VERSION } from "../../../src/runtime/snapshot/snapshot-format.js";
import { ANOTHER_LEVEL, OLDER_LEVELS, OTHER_LEVELS } from "../../helpers/interface-levels.js";
import { CODE } from "./save-fixture.js";

// The save's envelope, code identity and checksum (ADR 0028 point 5): the writer's text, and each refusal's code in the
// order of the reader's steps. A save is the text the runtime wrote; any other text is refused whole.

const COVERED =
  `{"format":"teasescript-save","version":${SAVE_VERSION},"code":{"plan":"${CODE.plan}","generator":1,"runtimeAbi":${RUNTIME_ABI}},` +
  `"state":{"n":0,"text":"a"}`;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const CANONICAL = `${COVERED},"checksum":"sha256:${sha256(COVERED)}"}`;

/** Asserts that `read` refuses with `code` at `path`. */
function refuses(read: () => void, code: string, path: string): void {
  assert.throws(read, (error: unknown) => {
    assert.ok(error instanceof CheckpointError, String(error));
    assert.deepEqual([error.info.code, error.info.path], [code, path], error.message);
    return true;
  });
}

/** The text of a save whose envelope's fields `envelope` and `code`'s fields `code` replace, its checksum made again. */
function save(code: Record<string, unknown> = {}, envelope: Record<string, unknown> = {}): string {
  const covered = JSON.stringify({
    format: "teasescript-save",
    version: SAVE_VERSION,
    code: { ...CODE, ...code },
    state: {},
    ...envelope,
  }).slice(0, -1);
  return `${covered},"checksum":"sha256:${sha256(covered)}"}`;
}

test("the writer gives the envelope's keys in their order and the SHA-256 of the text before the checksum", () => {
  const reversed = { runtimeAbi: RUNTIME_ABI, generator: 1, plan: CODE.plan };
  assert.equal(writeSave(reversed, { n: 0, text: "a" }), CANONICAL);
  assert.deepEqual(readSaveText(CANONICAL, CODE), {
    code: CODE,
    state: { n: 0, text: "a" },
    checksum: `sha256:${sha256(COVERED)}`,
  });
});

test("a save with one character of its state changed, added or removed is refused by its checksum", () => {
  for (const [from, to] of [
    ['"n":0', '"n":1'],
    ['"text":"a"', '"text":"ab"'],
    ['"text":"a"', '"text":""'],
  ] as const) {
    const changed = CANONICAL.replace(from, to);
    assert.notEqual(changed, CANONICAL);
    refuses(() => readSaveText(changed, CODE), "TSK007", "$.checksum");
  }
});

test("a save of the revision before the checksum is refused as another version", () => {
  const before = `{"format":"teasescript-save","version":8,"code":{"plan":"${CODE.plan}","generator":1,"runtimeAbi":${RUNTIME_ABI}},"state":{}}`;
  refuses(() => readSaveText(before, CODE), "TSK001", "$.version");
});

test("a session file's checkpoint, parsed and written again, keeps the text the checksum covers", () => {
  const state: unknown = JSON.parse(
    `{"text":"\u00e9\\ud83d\\ude00\\ud800 <\\"\\\\>","numbers":[1e21,5e-324,-0,0.1,${2 ** 60}],` +
      `"keys":{"__proto__":1,"2":"b","1":"a","z":null}}`,
  );
  const text = writeSave(CODE, state);
  assert.equal(serializeValidatedRuntimeJson(JSON.parse(text)), text);
  assert.ok(readSaveText(serializeValidatedRuntimeJson(JSON.parse(text)), CODE));
});

test("a save at a debug stop is asked which form reads it only after its envelope, code and checksum", () => {
  const text = writeSave(CODE, { chain: [{ place: -1 }] });
  assert.equal(readSaveOnce(text, CODE).atDebugStop, true);
  refuses(
    () => readSaveOnce(text.replace('"place":-1', '"place":-2'), CODE),
    "TSK007",
    "$.checksum",
  );
});

test("a text whose UTF-8 equals the written one's but holds a lone surrogate is refused", () => {
  const text = writeSave(CODE, { text: "�" });
  refuses(() => readSaveText(text.replace("�", "\ud800"), CODE), "TSK007", "$.checksum");
});

test("each refusal has its code, in the order of the steps", () => {
  const text = save();
  refuses(() => readSaveTextWithin(text, CODE, text.length - 1), "TSK004", "$");
  assert.deepEqual(readSaveTextWithin(text, CODE, text.length).code, CODE);
  refuses(() => writeSaveWithin(CODE, {}, 10), "TSK004", "$");
  refuses(() => readSaveText(text.slice(0, -1), CODE), "TSK003", "$");
  refuses(() => readSaveText(save({}, { format: "other" }), CODE), "TSK001", "$.format");
  // The format and version come before the envelope's shape and the interface level.
  refuses(
    () => readSaveText(save({ runtimeAbi: 1 }, { version: 7, extra: 1 }), CODE),
    "TSK001",
    "$.version",
  );
  refuses(() => readSaveText(save({}, { extra: 1 }), CODE), "TSK002", "$");
  refuses(() => readSaveText(save({ extra: 1 }), CODE), "TSK002", "$.code");
  for (const runtimeAbi of [...OTHER_LEVELS, 0, `${RUNTIME_ABI}`, RUNTIME_ABI - 0.5, null])
    refuses(() => readSaveText(save({ runtimeAbi }), CODE), "TSK005", "$.code.runtimeAbi");
  for (const runtimeAbi of OLDER_LEVELS)
    assert.ok(readSaveText(save({ runtimeAbi }), { ...CODE, runtimeAbi }));
  refuses(
    () => readSaveText(save({ plan: `sha256:${"0".repeat(64)}` }), CODE),
    "TSK006",
    "$.code.plan",
  );
  refuses(() => readSaveText(save({ generator: 2 }), CODE), "TSK006", "$.code.generator");
  // The save's level is one the engine runs, and not the build's.
  refuses(
    () => readSaveText(save(), { ...CODE, runtimeAbi: ANOTHER_LEVEL }),
    "TSK006",
    "$.code.runtimeAbi",
  );
  // The code identity comes before the checksum.
  refuses(
    () => readSaveText(text.replace(CODE.plan.slice(-4), "0000"), CODE),
    "TSK006",
    "$.code.plan",
  );
  refuses(
    () => readSaveText(text.replace('"state":{}', '"state":{ }'), CODE),
    "TSK007",
    "$.checksum",
  );
});
