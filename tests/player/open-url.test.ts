import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createPlayerRuntimeRestorePoint,
  openPlayerRuntimeUrl,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import type { GeneratedPlayerRunner } from "../../player/runtime/generated-runner.js";
import { debugNow } from "../helpers/debug-readers.js";
import {
  playerRuntimeForeground,
  playerRuntimeUrlRequest,
} from "../../player/runtime/runtime-view.js";
import { openUrlTab, type UrlTab } from "../../player/url-tab.js";
import { compileSource } from "../../src/compiler.js";
import {
  generatedRunner as started,
  generatedStart,
  restoredFrom,
  saveOf,
} from "../helpers/player/generated-builds.js";
import { keptStateOf } from "../helpers/player/state-values.js";
import { skipping } from "../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

function pendingUrl(runner: GeneratedPlayerRunner) {
  const action = runner.view().foregroundAction;
  assert.ok(
    action?.kind === "interaction" && action.ui.kind === "url",
    `expected an openUrl, got ${action?.kind}`,
  );
  return { ...action, ui: action.ui };
}

function opened(runner: GeneratedPlayerRunner, actionId?: number) {
  return runner.completeAction({
    actionId: actionId ?? pendingUrl(runner).actionId,
    actionKind: "interaction",
    interactionKind: "url",
    payload: { kind: "opened" },
  });
}

/** The root's value `name` after `runner` runs on to its end. */
function bindingAtEnd(runner: GeneratedPlayerRunner, name: string) {
  runner.run();
  assert.equal(runner.view().status, "halted");
  return keptStateOf(saveOf(runner)).values[name];
}

function transcript(session: PlayerRuntimeSession): string[] {
  return session.transcriptEntries.flatMap((entry) =>
    entry.kind === "message" ? [`${entry.speakerId}: ${entry.text}`] : [],
  );
}

test("openUrl waits until the Playroom opened its web address, and nothing enters the transcript", async () => {
  for (const [form, url] of [
    ['openUrl("https://example.com")', "https://example.com/"],
    ['openUrl("HTTPS://Example.COM:8443/a b?x=1#top")', "https://example.com:8443/a%20b?x=1#top"],
    ['let site = "http://example.org/page"\nopenUrl(site)', "http://example.org/page"],
    ['let host = "example.net"\nopenUrl("https://${host}/")', "https://example.net/"],
  ] as const) {
    let { session } = await generatedStart(
      `say "Before", instant\n${form}\nsay "After", instant\nexit`,
    );
    assert.equal(session.state.status, "waiting", form);
    // The Playroom opens the canonical address; its button, when it shows one, says "Open link".
    assert.deepEqual(
      playerRuntimeForeground(session),
      { kind: "open-url", accessibleName: "Continue", url, buttonText: "Open link" },
      form,
    );
    assert.deepEqual(playerRuntimeUrlRequest(session), { actionId: 1, url, atOnce: true }, form);
    assert.equal(debugNow(session, 0).waitingAt?.kind, "url");
    const result = openPlayerRuntimeUrl(session);
    assert.equal(result?.outcome.kind, "completed", form);
    session = result.session;
    assert.equal(session.state.status, "halted", form);
    assert.deepEqual(transcript(session), ["narrator: Before", "narrator: After"], form);
  }
});

test("buttonText: names the button, and alwaysButton: true has the player click it also right after a click", async () => {
  for (const [form, buttonText, atOnce] of [
    ['openUrl("https://example.com", buttonText: "Claim your reward")', "Claim your reward", true],
    ['openUrl("https://example.com", alwaysButton: false)', "Open link", true],
    [
      'openUrl("https://example.com", alwaysButton: true, buttonText: "Claim your reward")',
      "Claim your reward",
      false,
    ],
    [
      'let n = 2\nlet always = n > 1\nopenUrl("https://example.com", buttonText: "Prize ${n}", alwaysButton: always)',
      "Prize 2",
      false,
    ],
    [
      'let always = false\nopenUrl("https://example.com", alwaysButton: (always))',
      "Open link",
      true,
    ],
  ] as const) {
    const { session } = await generatedStart(`${form}\nsay "After", instant\nexit`);
    assert.deepEqual(
      playerRuntimeForeground(session),
      { kind: "open-url", accessibleName: "Continue", url: "https://example.com/", buttonText },
      form,
    );
    assert.deepEqual(
      playerRuntimeUrlRequest(session),
      { actionId: 1, url: "https://example.com/", atOnce },
      form,
    );
    // Either way the script goes on once the tab is open.
    const result = openPlayerRuntimeUrl(session);
    assert.equal(result?.outcome.kind, "completed", form);
    assert.deepEqual(transcript(result.session), ["narrator: After"], form);
  }
  // The arguments are evaluated once, in written order, before the request opens, and a restore keeps them.
  const { held, runner } = await started(
    'let order: string[] = []\nfunction part(value: string): string {\n  order.add(value)\n  return value\n}\nfunction flag(value: boolean): boolean {\n  order.add("always")\n  return value\n}\nopenUrl(part("https://example.com/a"), alwaysButton: flag(true), buttonText: part("Go"))\nlet after = order\nexit',
  );
  assert.deepEqual(pendingUrl(runner).ui, {
    kind: "url",
    url: "https://example.com/a",
    buttonText: "Go",
    alwaysButton: true,
    accessibleName: { kind: "localizedDefault", key: "continue" },
  });
  const restored = held.restore(saveOf(runner));
  assert.equal(saveOf(restored), saveOf(runner));
  opened(restored);
  assert.deepEqual(bindingAtEnd(restored, "after"), {
    kind: "list",
    items: ["https://example.com/a", "always", "Go"],
  });
  // A value the compiler could not check fails as the request opens.
  const { session: failed } = await generatedStart(
    'function go(always) {\n  openUrl("https://example.com", alwaysButton: always)\n}\ngo("yes")\nexit',
  );
  assert.equal(failed.state.failure?.code, "TSR050");
  assert.equal(
    failed.state.failure?.message,
    `'alwaysButton:' of openUrl takes true or false, but this is text (string) "yes". Write true or false.`,
  );
});

test("a restored openUrl is no live request, and opening it from its button continues once", async () => {
  const source = 'openUrl("https://example.com/next")\nsay "After", instant\nexit';
  const start = await generatedStart(source);
  const { session } = start;
  assert.equal(playerRuntimeUrlRequest(session)?.atOnce, true);
  // A reload or a rewind brings the request back as history: the Playroom never opens it by itself.
  const reloaded = restoredFrom(start.held, createPlayerRuntimeRestorePoint(session));
  assert.deepEqual(playerRuntimeUrlRequest(reloaded), {
    actionId: 1,
    url: "https://example.com/next",
    atOnce: false,
  });
  assert.equal(playerRuntimeForeground(reloaded)?.kind, "open-url");
  const after = openPlayerRuntimeUrl(reloaded);
  assert.equal(after?.outcome.kind, "completed");
  assert.deepEqual(transcript(after.session), ["narrator: After"]);
  assert.equal(openPlayerRuntimeUrl(after.session), null);
  assert.equal(playerRuntimeUrlRequest(after.session), null);

  // The engine keeps it across a save, settles it once, and replays the settlement.
  const { held, runner } = await started(source);
  const save = saveOf(runner);
  const id = pendingUrl(runner).actionId;
  const restored = held.restore(save);
  assert.equal(saveOf(restored), save);
  const original = opened(runner);
  assert.equal(original.outcome.kind, "completed");
  assert.deepEqual(
    original.events.map((event) => event.kind),
    ["actionCompleted"],
  );
  assert.deepEqual(opened(restored).events, original.events);
  const settled = saveOf(runner);
  held.readSave(settled);
  // EVIDENCE: fixture: a save the session just wrote at the openUrl's settlement.
  const { lastSettlement } = (
    JSON.parse(settled) as {
      state: { lastSettlement: { actionKind: string; transcriptText: string | null } };
    }
  ).state;
  assert.equal(lastSettlement.actionKind, "interaction");
  assert.equal(lastSettlement.transcriptText, null);
  assert.equal(opened(runner, id).outcome.kind, "alreadySettled");
  for (const payload of [{ kind: "activate" }, { kind: "opened", url: "https://x.example/" }]) {
    const waiting = held.restore(save);
    const refused = waiting.completeAction({
      actionId: id,
      actionKind: "interaction",
      interactionKind: "url",
      payload,
    });
    assert.equal(refused.outcome.kind, "invalidPayload", JSON.stringify(payload));
    assert.equal(saveOf(waiting), save);
  }
});

test("a timer block interrupts a waiting openUrl, which returns with its identity when the block ends", async () => {
  const { held, runner } = await started(
    'let ticks = 0\ntimer async 1 s {\n  wait 1 s\n  ticks = ticks + 1\n}\nopenUrl("https://example.com")\nlet seen = ticks\nexit',
  );
  const id = pendingUrl(runner).actionId;
  runner.observeTime(1500);
  runner.run();
  assert.equal(runner.view().foregroundAction?.kind, "delay");
  assert.equal(opened(runner, id).outcome.kind, "suspendedAction");
  runner.observeTime(2500);
  runner.run();
  assert.equal(pendingUrl(runner).actionId, id);
  held.readSave(saveOf(runner));
  opened(runner);
  assert.equal(bindingAtEnd(runner, "seen"), 1);
});

test("an address that is not an http or https URL fails when openUrl runs", async () => {
  for (const address of ["ftp://example.com", "example.com", "javascript:alert(1)", "https://"]) {
    const { session } = await generatedStart(
      `let address = ${JSON.stringify(address)}\nopenUrl(address)\nexit`,
    );
    assert.equal(session.state.status, "failed", address);
    assert.equal(session.state.failure?.code, "TSR050", address);
    assert.equal(
      session.state.failure?.message,
      `openUrl opens only web addresses that start with 'http://' or 'https://', but this is text (string) ${JSON.stringify(address)}. Write a full address, such as 'https://example.com'.`,
    );
  }
});

test("openUrl is a reserved statement whose web address the compiler checks", () => {
  const diagnostics = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.code);
  for (const address of ["mailto:a@example.com", "example.com", "javascript:alert(1)", "https://"])
    assert.deepEqual(diagnostics(`openUrl(${JSON.stringify(address)})`), ["TSV043"], address);
  // A list is never a web address (V30 §16); an element is.
  assert.deepEqual(diagnostics('let urls = ["https://example.com"]\nopenUrl(urls)'), ["TSV043"]);
  assert.deepEqual(diagnostics('let urls = ["https://example.com"]\nopenUrl(urls[0])'), []);
  assert.deepEqual(diagnostics("openUrl(3)"), ["TSV043"]);
  assert.deepEqual(diagnostics('openUrl(url: "https://example.com")'), ["TSV020"]);
  assert.deepEqual(diagnostics('openUrl("https://example.com", url: "https://other.example")'), [
    "TSV022",
  ]);
  // Its button's text is shown text, and alwaysButton: is true or false.
  assert.deepEqual(diagnostics('openUrl("https://example.com", buttonText: ["Go"])'), ["TSV040"]);
  assert.deepEqual(diagnostics('openUrl("https://example.com", alwaysButton: "yes")'), ["TSV043"]);
  assert.deepEqual(diagnostics('openUrl("https://example.com", target: "_self")'), ["TSV022"]);
  assert.deepEqual(
    diagnostics('openUrl("https://example.com", buttonText: "a", buttonText: "b")'),
    ["TSV023"],
  );
  assert.deepEqual(diagnostics('openUrl(buttonText: "Go")'), ["TSV020"]);
  assert.deepEqual(diagnostics('openUrl("https://example.com", "https://example.org")'), [
    "TSV020",
  ]);
  assert.deepEqual(diagnostics("openUrl()"), ["TSV020"]);
  assert.deepEqual(diagnostics('openUrl "https://example.com"'), ["TSP017"]);
  assert.deepEqual(diagnostics('let shown = openUrl("https://example.com")'), ["TSV028"]);
  assert.deepEqual(diagnostics("let openUrl = 1"), ["TSV001"]);
});

test("openUrlTab opens a blank tab, cuts its opener, and only then sends it to the address, without a referrer", () => {
  const calls: string[] = [];
  const tab: UrlTab = {
    set opener(value: unknown) {
      calls.push(`opener ${String(value)}`);
    },
    get opener() {
      return null;
    },
    document: {
      createElement: (name) => ({
        href: "",
        rel: "",
        click() {
          calls.push(`${name} ${this.rel} ${this.href}`);
        },
      }),
    },
  };
  const browser = (isActive: boolean | undefined, result: UrlTab | null) => ({
    open: (url: string, target: string) => {
      calls.push(`open ${url} ${target}`);
      return result;
    },
    userActivation: isActive === undefined ? undefined : { isActive },
  });
  assert.equal(openUrlTab("https://example.com/", browser(true, tab)), true);
  assert.deepEqual(calls, ["open  _blank", "opener null", "a noreferrer https://example.com/"]);
  // Without the player's recent activation it tries nothing, so the browser shows no blocked popup.
  calls.length = 0;
  assert.equal(openUrlTab("https://example.com/", browser(false, tab)), false);
  assert.deepEqual(calls, []);
  // A browser that blocks the tab, or does not report activation and blocks it, opens nothing.
  assert.equal(openUrlTab("https://example.com/", browser(true, null)), false);
  assert.equal(openUrlTab("https://example.com/", browser(undefined, null)), false);
  assert.deepEqual(calls, ["open  _blank", "open  _blank"]);
});
