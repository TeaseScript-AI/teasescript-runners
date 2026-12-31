// The Playroom browser smoke's lock scenarios: the lock dialogs, passwords, a kept lock and a public key, each taking
// the driver's `cdp`.
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  fromBase64,
  openAge,
  x25519Identity,
} from "../../../dist/tests/helpers/player/age-keyholder.js";
import {
  addInitScript,
  assertEqual,
  clickLabelled,
  delay,
  evaluate,
  key,
  navigate,
  physicalClick,
  pressAt,
  pressEnter,
  pressEscape,
  pressPoint,
  reloadKept,
  removeInitScript,
  savedValues,
  setViewport,
  typeInto,
  value,
  waitFor,
} from "../driver.mjs";
import { layoutWindow } from "../layout-shift.mjs";
import { PAGE_CLOCK, advanceClock } from "../page-clock.mjs";

/** An expression: whether a transcript entry's text, trimmed, ends with `text`. */
const said = (text) =>
  `[...document.querySelectorAll('.transcript-entry')].some((entry) => entry.textContent.trim().endsWith(${JSON.stringify(text)}))`;

/**
 * A stand-in for the pinned drand relays on the next pages, which gives quicknet's beacon of round 1: round 1 is out, the
 * latest round is round 1, and no later round is. Returns the identifier of the script that installs it.
 */
async function standInRelays(cdp) {
  const round1 = {
    round: 1,
    randomness: "1466a6cd24e327188770752f6134001c64d6efcc590ccc26b721611ad96f165a",
    signature:
      "b55e7cb2d5c613ee0b2e28d6750aabbb78c39dcc96bd9d38c2c2e12198df95571de8e8e402a0cc48871c7089a2b3af4b",
  };
  return addInitScript(
    cdp,
    `(() => {
      const beacon = ${JSON.stringify(round1)};
      const original = window.fetch.bind(window);
      window.__drandRequests = [];
      window.fetch = (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!/^https:\\/\\/(api[23]?\\.drand\\.sh|drand\\.cloudflare\\.com)\\//u.test(url)) return original(input, init);
        window.__drandRequests.push(url);
        return Promise.resolve(
          /\\/public\\/(1|latest)$/u.test(url)
            ? new Response(JSON.stringify(beacon), { headers: { "content-type": "application/json" } })
            : new Response("Requested future beacon", { status: 425 }),
        );
      };
    })();`,
  );
}

/**
 * Whether `element` (an expression) is a password field that no browser takes for a login field: browsers offer, fill
 * and save passwords in a `type="password"` field whatever its `autocomplete`, and a phone's Chrome shows its key bar on
 * a masked `<input>`, so the Playroom's is a textarea, masked by style while hidden, with completion off.
 */
function noLoginField(element) {
  return `${element} instanceof HTMLTextAreaElement && ${element}.autocomplete === 'off' && getComputedStyle(${element}).webkitTextSecurity === 'disc'`;
}

/**
 * Pastes `text` from the clipboard into the field `selector`, as Ctrl+V does. The text is copied from a field next to
 * it, inside any open dialog, whose focus trap would keep a field elsewhere from being selected.
 */
async function pasteText(cdp, selector, text) {
  const selected = await value(
    cdp,
    `(() => { const source = document.createElement('textarea'); source.id = 'smoke-clipboard'; source.value = ${JSON.stringify(text)}; document.querySelector(${JSON.stringify(selector)}).parentElement.append(source); source.focus(); source.select(); return document.activeElement === source; })()`,
  );
  assertEqual(selected, true, "The text to paste could not be selected");
  await key(cdp, "c", { modifiers: 2, commands: ["copy"] });
  await value(cdp, `(document.getElementById('smoke-clipboard').remove(), true)`);
  await physicalClick(cdp, selector);
  await key(cdp, "v", { modifiers: 2, commands: ["paste"] });
}

/**
 * Asserts that the masked password field `selector` gives nothing to copy, cut or drag: it keeps its text, and a paste
 * over it brings what the clipboard held before, not its dots, which would become the password (#8634). Leaves it empty.
 */
async function assertNothingCopied(cdp, selector) {
  const field = `document.querySelector(${JSON.stringify(selector)})`;
  const text = `${field}.value`;
  await pasteText(cdp, selector, "held before");
  await typeInto(cdp, selector, "masked text");
  await key(cdp, "a", { modifiers: 2, commands: ["selectAll"] });
  await key(cdp, "c", { modifiers: 2, commands: ["copy"] });
  await key(cdp, "x", { modifiers: 2, commands: ["cut"] });
  assertEqual(await value(cdp, text), "masked text", "A masked password was cut");
  await key(cdp, "v", { modifiers: 2, commands: ["paste"] });
  assertEqual(await value(cdp, text), "held before", "A masked password was copied");
  const drag = "new DragEvent('dragstart', { bubbles: true, cancelable: true })";
  assertEqual(
    await value(cdp, `${field}.dispatchEvent(${drag})`),
    false,
    "A masked password drags",
  );
  await typeInto(cdp, selector, "");
}

/**
 * The `locks` package's dialogs (V30 §13, docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md
 * "Foreground interaction presentation"), coarsely: the lock dialog
 * shows the openers the player chooses and locks with a password, which opens it in the unlock dialog; a dialog for a
 * password alone shows no time lock; and a passed time lock opens without a dialog. No typed password is kept.
 */
export async function lockScenario(cdp, origin) {
  const identifier = await standInRelays(cdp);
  try {
    // Locking and opening move neither the dialog's password fields nor its buttons while busy (#5613): the first pair
    // at a phone's size.
    await setViewport(cdp, 360, 667);
    await navigate(cdp, `${origin}/player/?package=locks`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    const dialog = (kind) => `!!document.querySelector('[data-lock-dialog="${kind}"]')`;
    const openers = `['time', 'password'].filter((name) => !!document.querySelector('[data-lock-' + name + ']')).join()`;
    const field = (selector) => `document.querySelector('${selector} [data-password-input]')`;
    const lockWith = async (password, locked) => {
      assertEqual(
        await value(cdp, noLoginField(field("[data-lock-password]"))),
        true,
        "A login field",
      );
      await typeInto(cdp, "[data-lock-password] [data-password-input]", password);
      await waitFor(
        cdp,
        `!!document.querySelector('[data-lock-repeat]')`,
        2_000,
        "No repeat field",
      );
      assertEqual(
        await value(cdp, noLoginField(field("[data-lock-repeat]"))),
        true,
        "A login field",
      );
      await typeInto(cdp, "[data-lock-repeat] [data-password-input]", password);
      // The press scrolls Lock into view first where it is not: before the window, so that the window sees no scroll.
      await pressPoint(cdp, `document.querySelector('[data-lock-submit]')`);
      await layoutWindow(cdp, {
        name: "Lock pressed",
        stay: [
          "[data-lock-password] [data-password-input]",
          "[data-lock-repeat] [data-password-input]",
          "[data-lock-submit]",
        ],
        action: () => physicalClick(cdp, "[data-lock-submit]"),
        reached: {
          busy: `document.querySelector('[data-lock-submit]')?.getAttribute('aria-disabled') === 'true'`,
        },
      });
      await waitFor(cdp, said(locked), 15_000, `The lock dialog did not lock: ${locked}`);
    };
    const openWith = async (password, opened) => {
      await waitFor(cdp, dialog("unlock"), 8_000, "The unlock dialog did not open");
      assertEqual(
        await value(cdp, noLoginField(field("[data-unlock-password]"))),
        true,
        "A login field",
      );
      // A password pasted with a line break opens without it, and Enter in the field submits the dialog.
      await pasteText(cdp, "[data-unlock-password] [data-password-input]", `${password}\n`);
      assertEqual(
        await value(cdp, `${field("[data-unlock-password]")}.value`),
        password,
        "A pasted line break stayed in the password",
      );
      await layoutWindow(cdp, {
        name: "Enter in the unlock dialog",
        stay: [
          "[data-unlock-password] [data-password-input]",
          "[data-unlock-cancel]",
          "[data-unlock-submit]",
        ],
        action: () => pressEnter(cdp),
        reached: {
          busy: `document.querySelector('[data-unlock-submit]')?.getAttribute('aria-disabled') === 'true'`,
        },
      });
      await waitFor(cdp, said(opened), 15_000, `The password did not open it: ${opened}`);
    };

    // No opener written: the player chooses a time lock or a password.
    await waitFor(cdp, dialog("lock"), 8_000, "The lock dialog did not open");
    assertEqual(await value(cdp, openers), "time,password", "The lock dialog's openers");
    await lockWith("corner pass", "Locked.");
    await waitFor(cdp, dialog("unlock"), 8_000, "The unlock dialog did not open");
    await assertNothingCopied(cdp, "[data-unlock-password] [data-password-input]");
    await openWith("corner pass", "Opened: A secret note");

    // `password: true, timeLock: false`: the dialog asks for the password alone.
    await setViewport(cdp, 1280, 800);
    await waitFor(cdp, dialog("lock"), 8_000, "The password's lock dialog did not open");
    assertEqual(await value(cdp, openers), "password", "The password's lock dialog's openers");
    await lockWith("only words", "Locked with a password.");
    await openWith("only words", "Password: Only a password");

    // A passed time lock opens with its round's beacon, without a dialog.
    await waitFor(cdp, said("Time lock: From the past"), 15_000, "The time lock did not open");
    assertEqual(
      await value(cdp, `window.__drandRequests.some((url) => url.endsWith('/public/1'))`),
      true,
      "No relay was asked for the round",
    );
    assertEqual(
      await value(
        cdp,
        `/corner pass|only words/u.test(JSON.stringify([document.body.innerText, localStorage, ${JSON.stringify(await savedValues(cdp))}]))`,
      ),
      false,
      "A typed password was kept",
    );
  } finally {
    await removeInitScript(cdp, identifier);
  }
}

/**
 * Whether the composer's placeholder shows whole beside its buttons, at the layout's width and at 360 px on a touch
 * screen (narrow phones, whose buttons are larger): the placeholder's text, measured in the field's own font, against
 * the field's content width.
 */
async function assertPlaceholderWhole(cdp, expected) {
  const measure = `(() => {
    const field = document.querySelector('[data-composer-input]');
    const style = getComputedStyle(field);
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
    for (const name of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing']) probe.style[name] = style[name];
    probe.textContent = field.placeholder;
    document.body.append(probe);
    const text = probe.getBoundingClientRect().width;
    probe.remove();
    return {
      placeholder: field.placeholder,
      text: Math.ceil(text),
      room: Math.floor(field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
      eye: !!document.querySelector('[data-composer-password-toggle]'),
      send: !!document.querySelector('.composer-send'),
    };
  })()`;
  try {
    for (const width of [1280, 360]) {
      await setViewport(cdp, width, 800);
      await cdp.call("Emulation.setTouchEmulationEnabled", {
        enabled: width < 600,
        maxTouchPoints: 1,
      });
      await delay(200);
      const shown = await value(cdp, measure);
      assertEqual(shown.placeholder, expected, `The placeholder at ${width} px`);
      assertEqual(
        shown.eye && shown.send && shown.text <= shown.room,
        true,
        `"${expected}" does not show whole at ${width} px: ${JSON.stringify(shown)}`,
      );
    }
  } finally {
    await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: false });
    await setViewport(cdp, 1280, 800);
  }
}

/**
 * askPassword (V30 §20) in the composer, coarsely: its answer is the hash of what was typed; written directly in
 * `password:` its field asks twice on one line for an encrypt call, with its placeholders whole, its focus and Caps Lock
 * warning kept, and Escape in the repeat asking again; and once for a decrypt call; and with an opener written `true`,
 * the lock dialog follows the field. No typed password is shown or kept.
 */
export async function passwordScenario(cdp, origin) {
  const identifier = await standInRelays(cdp);
  try {
    await setViewport(cdp, 1280, 800);
    await navigate(cdp, `${origin}/player/?package=passwords`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    const field = `document.querySelector('[data-composer-input]')`;
    const fieldOpen = (question) =>
      `${said(question)} && ${noLoginField(field)} && !${field}.disabled`;
    const repeatPhase = `${field}.getAttribute('aria-label') === 'Repeat password' && ${field}.value === ''`;

    // A password has one line: one pasted with a line break answers without it.
    await waitFor(cdp, fieldOpen("Your code?"), 8_000, "askPassword did not open a password field");
    await assertNothingCopied(cdp, "[data-composer-input]");
    await pasteText(cdp, "[data-composer-input]", "corner\n");
    assertEqual(
      await value(cdp, `${field}.value`),
      "corner",
      "A pasted line break stayed in the password",
    );
    // With the eye button on, the text is in clear, and it copies and cuts as any text does.
    await physicalClick(cdp, "[data-composer-password-toggle]");
    await typeInto(cdp, "[data-composer-input]", "in clear");
    await key(cdp, "a", { modifiers: 2, commands: ["selectAll"] });
    await key(cdp, "c", { modifiers: 2, commands: ["copy"] });
    await key(cdp, "Backspace");
    await key(cdp, "v", { modifiers: 2, commands: ["paste"] });
    assertEqual(await value(cdp, `${field}.value`), "in clear", "A shown password was not copied");
    await key(cdp, "a", { modifiers: 2, commands: ["selectAll"] });
    await key(cdp, "x", { modifiers: 2, commands: ["cut"] });
    assertEqual(await value(cdp, `${field}.value`), "", "A shown password was not cut");
    await typeInto(cdp, "[data-composer-input]", "corner");
    await pressEnter(cdp);
    await waitFor(cdp, said("Same: true"), 8_000, "askPassword did not give the typed text's hash");

    // In `password:` of an encrypt call the field asks twice on one line, of a decrypt call once.
    await waitFor(cdp, fieldOpen("Choose a code"), 8_000, "No password field to lock");
    await assertPlaceholderWhole(cdp, "Password");
    // The two entries are one field, so its focus and its Caps Lock warning stay from one to the other. CDP cannot turn
    // Caps Lock on: a key event the page dispatches reports it, and Send, a click, ends the first entry.
    await typeInto(cdp, "[data-composer-input]", "field pass");
    const capsLock = `document.querySelector('[data-composer-caps-lock]')?.textContent.trim()`;
    await evaluate(
      cdp,
      `${field}.smokeFirstEntry = true; ${field}.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', modifierCapsLock: true, bubbles: true })); return true;`,
    );
    await waitFor(cdp, `${capsLock} === 'Caps Lock is on'`, 2_000, "No Caps Lock warning");
    await physicalClick(cdp, ".composer-container button[type=submit]");
    await waitFor(
      cdp,
      `${repeatPhase} && ${noLoginField(field)} && !!document.querySelector('[data-composer-back]')`,
      8_000,
      "The field did not ask again on its line",
    );
    assertEqual(
      await value(
        cdp,
        `[${field}.smokeFirstEntry === true, document.activeElement === ${field}, ${capsLock}].join()`,
      ),
      "true,true,Caps Lock is on",
      "The repeat is not the first entry's field, focused, with its Caps Lock warning",
    );
    await assertPlaceholderWhole(cdp, "Repeat it");
    // Escape in the repeat asks for the password again: both entries go, and the lock still waits.
    await typeInto(cdp, "[data-composer-input]", "field pass");
    await pressEscape(cdp);
    await waitFor(
      cdp,
      `${field}?.getAttribute('aria-label') === 'Password' && ${field}.value === '' && !document.querySelector('[data-composer-back]')`,
      4_000,
      "Escape in the repeat did not ask for the password again",
    );
    await typeInto(cdp, "[data-composer-input]", "field pass");
    await pressEnter(cdp);
    await waitFor(cdp, repeatPhase, 8_000, "The field did not ask again after Escape");
    await typeInto(cdp, "[data-composer-input]", "field pass");
    await pressEnter(cdp);
    await waitFor(cdp, said("Locked."), 15_000, "The password field did not lock");
    await waitFor(cdp, fieldOpen("Type it again"), 8_000, "No field to open");
    await typeInto(cdp, "[data-composer-input]", "field pass");
    await pressEnter(cdp);
    await waitFor(cdp, said("Opened: Field note"), 15_000, "The password field did not open it");

    // With `timeLock: true` the lock dialog follows the field and asks for the time lock alone.
    await waitFor(cdp, fieldOpen("Choose another code"), 8_000, "No field before the dialog");
    await typeInto(cdp, "[data-composer-input]", "timed pass");
    await pressEnter(cdp);
    await waitFor(cdp, repeatPhase, 8_000, "The field did not ask again on its line");
    await typeInto(cdp, "[data-composer-input]", "timed pass");
    await pressEnter(cdp);
    await waitFor(
      cdp,
      `!!document.querySelector('[data-lock-dialog="lock"] [data-lock-time]') && !document.querySelector('[data-lock-password]')`,
      8_000,
      "The lock dialog did not follow the field with the time lock alone",
    );
    await physicalClick(cdp, "[data-lock-submit]");
    await waitFor(cdp, said("Locked with a time."), 15_000, "The field and dialog did not lock");
    assertEqual(
      await value(
        cdp,
        `/corner|field pass|timed pass/u.test(JSON.stringify([document.body.innerText, localStorage, sessionStorage, ${JSON.stringify(await savedValues(cdp))}]))`,
      ),
      false,
      "A typed password was shown or kept",
    );
  } finally {
    await removeInitScript(cdp, identifier);
  }
}

/**
 * A timer's question over a field in which an input method is composing (V30 §20): the password field and the text
 * field never share the composition, so a password being composed never shows unmasked nor answers a text question, and
 * text being composed never shows masked nor answers as a password. The fixture's timers wait an hour; the scenario
 * moves the page's clock past each once the composition is under way.
 */
export async function passwordCompositionScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  const clock = await addInitScript(cdp, PAGE_CLOCK);
  try {
    await navigate(cdp, `${origin}/player/?package=password-composition`);
  } finally {
    await removeInitScript(cdp, clock);
  }
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  const input = `document.querySelector('[data-composer-input]')`;
  const masked = `getComputedStyle(${input}).webkitTextSecurity !== 'none'`;
  const compose = async (text) => {
    await physicalClick(cdp, "[data-composer-input]");
    await cdp.call("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    // The composition is under way and the timer's question has not come: then its time comes.
    assertEqual(
      await value(
        cdp,
        `${input}.value + '|' + ${said("Interrupting text")} + '|' + ${said("Interrupting password")}`,
      ),
      `${text}|${text === "words"}|false`,
      "the field and the timers' questions, before the timer's time",
    );
    await advanceClock(cdp, 3_600_000);
  };

  await waitFor(cdp, `${said("Code?")} && ${noLoginField(input)} && !${input}.disabled`);
  await compose("secret");
  await waitFor(cdp, `${said("Interrupting text")} && !(${masked})`, 8_000, "No text question");
  assertEqual(
    await value(cdp, `${input}.value`),
    "",
    "The text field shows the password being composed",
  );
  await typeInto(cdp, "[data-composer-input]", "plain");
  await pressEnter(cdp);
  await waitFor(cdp, said("Text answer: plain"), 8_000, "The text answer was not the text typed");
  await waitFor(cdp, `${noLoginField(input)} && ${input}.value === ''`);
  await typeInto(cdp, "[data-composer-input]", "corner");
  await pressEnter(cdp);

  await waitFor(cdp, `${said("Ordinary text?")} && !(${masked}) && !${input}.disabled`);
  await compose("words");
  await waitFor(
    cdp,
    `${said("Interrupting password")} && ${noLoginField(input)}`,
    8_000,
    "No password question",
  );
  assertEqual(
    await value(cdp, `${input}.value`),
    "",
    "The password field holds the text being composed",
  );
  await typeInto(cdp, "[data-composer-input]", "p");
  await pressEnter(cdp);
  await waitFor(cdp, said("Password given"), 8_000, "The password was not answered");
  await waitFor(cdp, `!(${masked}) && !${input}.disabled`);
  await typeInto(cdp, "[data-composer-input]", "done");
  await pressEnter(cdp);
  await waitFor(cdp, said("Answer: done"), 8_000, "The text answer was not the text typed");
}

/**
 * The composer's edit path (#2430): a composition belongs to the field it is typed in. A switch (a timer's password
 * over the chat, a lock's over a form field) ends it there and starts the new field empty, the composed text kept in
 * its own; nothing is written after it. Send, or the Enter of a keyboard that does not commit with Enter, sends the
 * whole text shown, in the chat and the lock's first entry, and nothing is written after it.
 */
export async function composerEditPathScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  const clock = await addInitScript(cdp, PAGE_CLOCK);
  try {
    await navigate(cdp, `${origin}/player/?package=composer-edit-path`);
  } finally {
    await removeInitScript(cdp, clock);
  }
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  const input = `document.querySelector('[data-composer-input]')`;
  const masked = `getComputedStyle(${input}).webkitTextSecurity !== 'none'`;
  const ready = `!!${input} && !${input}.disabled && !${input}.readOnly`;
  const compose = (text) =>
    cdp.call("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  // The Enter of a keyboard that does not commit with Enter: not marked as composing while the composition is open.
  const uncommittedEnter = () =>
    evaluate(
      cdp,
      `${input}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))`,
    );
  // Every value an input event leaves in a composer field, from now.
  const watchEdits = () =>
    evaluate(
      cdp,
      `window.__edits = []; window.__editWatch ??= document.addEventListener('input', (event) => event.target.matches?.('[data-composer-input]') && window.__edits.push(event.target.value), true) ?? true`,
    );
  const nothingWrittenAfter = async (allowed, what) => {
    await delay(400);
    assertEqual(await value(cdp, `${input}.value`), "", `${what}: the field is not empty`);
    const edits = await value(cdp, "window.__edits");
    assertEqual(
      edits.every((edit) => allowed.includes(edit)),
      true,
      `${what}: written after it: ${JSON.stringify(edits)}`,
    );
  };
  // The fixture's timers wait an hour: once the composition is under way in its field and the timer's question has
  // not come, the page's clock moves past it.
  const timerDue = async (text, question) => {
    assertEqual(
      await value(cdp, `${input}.value + '|' + ${said(question)}`),
      `${text}|false`,
      `the field and ${question}, before the timer's time`,
    );
    await advanceClock(cdp, 3_600_000);
  };

  // A timer's password over a chat composition: the chat keeps the composed text, the password field starts empty.
  await waitFor(cdp, `${said("Chat?")} && ${ready}`, 8_000, "No chat question");
  await physicalClick(cdp, "[data-composer-input]");
  await cdp.call("Input.insertText", { text: "CHAT " });
  await compose("かな");
  await watchEdits();
  await timerDue("CHAT かな", "Timer password");
  await waitFor(cdp, `${said("Timer password")} && ${masked}`, 8_000, "No timer password");
  await nothingWrittenAfter(["CHAT かな"], "The switch to the password");
  await cdp.call("Input.insertText", { text: "pw" });
  await pressEnter(cdp);
  await waitFor(
    cdp,
    `${said("Timer password given")} && !(${masked}) && ${input}.value === "CHAT かな"`,
    8_000,
    "The chat lost its composed text",
  );
  await physicalClick(cdp, "[data-composer-input]");
  await pressEnter(cdp);
  await waitFor(cdp, said("Chat: CHAT かな"), 8_000, "The chat did not answer its text");

  // A lock's password over a form field's composition: the form keeps it for its return.
  await waitFor(cdp, `!!document.querySelector('[data-form-field="name"]')`, 8_000, "No form");
  await physicalClick(cdp, '[data-form-field="name"]');
  await waitFor(cdp, `${input}.value === "Ada" && document.activeElement === ${input}`);
  await compose("かな");
  await watchEdits();
  await timerDue("かな", "Timer lock");
  await waitFor(cdp, `${said("Timer lock")} && ${masked}`, 8_000, "No timer lock");
  await nothingWrittenAfter(["かな"], "The switch to the lock");
  await cdp.call("Input.insertText", { text: "pw" });
  await pressEnter(cdp);
  await waitFor(cdp, `${input}.getAttribute('aria-label') === "Repeat password"`);
  await cdp.call("Input.insertText", { text: "pw" });
  await pressEnter(cdp);
  await waitFor(
    cdp,
    `${said("Timer locked")} && !(${masked}) && ${input}.value === "かな"`,
    15_000,
    "The form lost its composed text",
  );
  await physicalClick(cdp, "[data-composer-input]");
  await pressEnter(cdp);
  await clickLabelled(cdp, "Continue", "[data-form-actions] button");
  await waitFor(cdp, said("Name: かな"), 8_000, "The form did not answer its text");

  // Sends while composing, in the chat.
  await waitFor(cdp, `${said("Send?")} && ${ready}`, 8_000, "No Send question");
  await physicalClick(cdp, "[data-composer-input]");
  await cdp.call("Input.insertText", { text: "SEND " });
  await compose("かな");
  await watchEdits();
  await physicalClick(cdp, ".composer-send");
  await waitFor(cdp, said("Sent: SEND かな"), 8_000, "Send did not send the whole text");
  await nothingWrittenAfter(["SEND かな"], "Send while composing");
  await waitFor(cdp, `${said("Enter?")} && ${ready}`, 8_000, "No Enter question");
  await physicalClick(cdp, "[data-composer-input]");
  await cdp.call("Input.insertText", { text: "ENTER " });
  await compose("かな");
  await watchEdits();
  await uncommittedEnter();
  await waitFor(cdp, said("Entered: ENTER かな"), 8_000, "Enter did not send the whole text");
  await nothingWrittenAfter(["ENTER かな"], "Enter while composing");

  // And in the lock's first entry: the repeat starts empty.
  const repeatPhase = `${input}.getAttribute('aria-label') === "Repeat password"`;
  await waitFor(cdp, `${said("Lock by Send")} && ${masked} && ${ready}`, 8_000, "No lock");
  await physicalClick(cdp, "[data-composer-input]");
  await compose("かな");
  await watchEdits();
  await physicalClick(cdp, ".composer-send");
  await waitFor(cdp, repeatPhase, 4_000, "Send did not ask the password again");
  await nothingWrittenAfter(["かな"], "Send while composing the lock's password");
  await cdp.call("Input.insertText", { text: "かな" });
  await pressEnter(cdp);
  await waitFor(cdp, said("Locked by Send"), 15_000, "The lock by Send did not lock");
  await waitFor(cdp, `${said("Lock by Enter")} && ${masked} && ${ready}`, 8_000, "No second lock");
  await physicalClick(cdp, "[data-composer-input]");
  await compose("かな");
  await watchEdits();
  await uncommittedEnter();
  await waitFor(cdp, repeatPhase, 4_000, "Enter did not ask the password again");
  await nothingWrittenAfter(["かな"], "Enter while composing the lock's password");
  await compose("かな");
  await uncommittedEnter();
  await waitFor(cdp, said("Locked by Enter"), 15_000, "The lock by Enter did not lock");
}

/**
 * askPassword's fields and blocks, a focused input check: a block that returns at once leaves askPassword's field empty
 * again, and a lock's password field that a block asks over a form leaves the form's text being typed as it was.
 */
export async function passwordInterruptionScenario(cdp, origin) {
  await setViewport(cdp, 1280, 800);
  await navigate(cdp, `${origin}/player/?package=password-interruptions`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  const input = `document.querySelector('[data-composer-input]')`;
  const field = (id) => `document.querySelector('[data-form-field="${id}"]')`;
  await waitFor(
    cdp,
    `${said("Code?")} && ${noLoginField(input)} && !${input}.disabled`,
    8_000,
    "askPassword did not open its field",
  );
  await typeInto(cdp, "[data-composer-input]", "unsent password");
  await clickLabelled(cdp, "Ping", "[data-permanent-button]");
  await waitFor(cdp, said("Pinged"), 8_000, "The block did not run");
  await waitFor(
    cdp,
    `${noLoginField(input)} && ${input}.value === ''`,
    8_000,
    "askPassword kept a password typed before a block that returned at once",
  );
  await typeInto(cdp, "[data-composer-input]", "corner");
  await pressEnter(cdp);

  // A lock's password field over a form leaves the form's text being typed for when it returns. The field is one: the
  // form's text is never masked, and the password field starts empty.
  const masked = `getComputedStyle(${input}).webkitTextSecurity !== 'none'`;
  await waitFor(cdp, `!!${field("name")}`, 8_000, "The form did not appear");
  await physicalClick(cdp, '[data-form-field="name"]');
  await waitFor(
    cdp,
    `${input}.value === "Ada" && document.activeElement === ${input} && !(${masked})`,
  );
  // The page's time of the last edit and of the lock's click: the form stores a draft 400 ms after an edit
  // (`useComposerState`'s `draftDelayMs`), and the case is about a draft the lock interrupts before that.
  await evaluate(
    cdp,
    `window.__edited = null; window.__locked = null;
    document.addEventListener('input', (event) => { window.__edited = event.timeStamp; }, true);
    document.addEventListener('click', (event) => { if (event.target.closest?.('[data-permanent-button]')) window.__locked ??= event.timeStamp; }, true);`,
  );
  // Found before the edit, so that only the delay, sooner than the form takes the text from the composer, lies between.
  const lock = await pressPoint(
    cdp,
    `[...document.querySelectorAll('[data-permanent-button]')].find((element) => element.textContent.trim() === 'Lock it')`,
    'the "Lock it" button',
  );
  await cdp.call("Input.insertText", { text: "Bea" });
  await delay(100);
  await pressAt(cdp, lock);
  await waitFor(
    cdp,
    `${said("Interrupting password")} && ${input}.getAttribute('aria-label') === 'Password' && !${input}.disabled && ${noLoginField(input)}`,
    8_000,
    "The lock's password field did not open",
  );
  const before = await value(cdp, `window.__locked - window.__edited`);
  if (!(before < 400))
    throw new Error(
      `The lock came ${before} ms after the edit: the form had stored the draft first`,
    );
  assertEqual(await value(cdp, `${input}.value`), "", "The password field took the form's text");
  await typeInto(cdp, "[data-composer-input]", "p");
  await pressEnter(cdp);
  await waitFor(cdp, `${input}.getAttribute('aria-label') === 'Repeat password'`);
  await typeInto(cdp, "[data-composer-input]", "p");
  await pressEnter(cdp);
  await waitFor(
    cdp,
    `!!${field("name")} && ${input}.value === "Bea" && !(${masked})`,
    15_000,
    "The form's text being typed was lost after a lock's password field",
  );
}

/**
 * A lock's dialog that asks again after a block that waited is the session's newly presented interaction, so a reload
 * continues at the dialog, not at the block's button. The fixture's timer waits an hour; the scenario moves the page's
 * clock past it once the dialog is open.
 */
export async function lockKeptScenario(cdp, origin) {
  const identifier = await standInRelays(cdp);
  try {
    await setViewport(cdp, 1280, 800);
    const clock = await addInitScript(cdp, PAGE_CLOCK);
    try {
      await navigate(cdp, `${origin}/player/?package=lock-kept`);
    } finally {
      await removeInitScript(cdp, clock);
    }
    const start = "[data-session-start]";
    await waitFor(cdp, `!!document.querySelector('${start}')`);
    await physicalClick(cdp, start);
    const dialog = `document.querySelector('[data-lock-dialog="lock"]')`;
    const resume = `[...document.querySelectorAll('[data-foreground-controls] button')].some((button) => button.textContent.trim() === 'Resume')`;
    await waitFor(cdp, `!!${dialog}`, 8_000, "The lock dialog did not open");
    // A timer's block interrupts it and waits for its own button.
    assertEqual(await value(cdp, resume), false, "The block ran before the timer's time");
    await advanceClock(cdp, 3_600_000);
    await waitFor(cdp, `${resume} && !${dialog}`, 8_000, "The block did not interrupt the dialog");
    await clickLabelled(cdp, "Resume", "[data-foreground-controls] button");
    await waitFor(cdp, `!!${dialog}`, 8_000, "The lock dialog did not ask again");
    await reloadKept(cdp, "after the block returned");
    await waitFor(cdp, `document.querySelector('${start}')?.textContent.trim() === 'Continue'`);
    await physicalClick(cdp, start);
    await waitFor(cdp, `!!${dialog}`, 8_000, "Continue did not return to the lock dialog");
    assertEqual(await value(cdp, resume), false, "Continue returned to the block's button");
  } finally {
    await removeInitScript(cdp, identifier);
  }
}

/**
 * The `public-keys` package's dialogs, coarsely: `publicKey: true` alone shows the public key option, which locks with a
 * pasted key; the unlock dialog offers the unlock request to copy and download, and the unlock key that the matching
 * private key gives opens it.
 */
export async function publicKeyScenario(cdp, origin, profile) {
  const identifier = await standInRelays(cdp);
  const downloads = join(profile, "public-key-downloads");
  await mkdir(downloads, { recursive: true });
  await cdp.call("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  try {
    await setViewport(cdp, 1280, 800);
    await navigate(cdp, `${origin}/player/?package=public-keys`);
    await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
    await physicalClick(cdp, "[data-session-activation] button");
    const openers = `['time', 'password', 'keys'].filter((name) => !!document.querySelector('[data-lock-' + name + ']')).join()`;
    await waitFor(cdp, `!!document.querySelector('[data-lock-dialog="lock"]')`, 8_000, "No dialog");
    assertEqual(await value(cdp, openers), "keys", "The lock dialog's openers");
    const owner = x25519Identity();
    await typeInto(cdp, "[data-lock-public-keys]", owner.recipient);
    await physicalClick(cdp, "[data-lock-submit]");
    await waitFor(cdp, said("Locked."), 15_000, "The lock dialog did not lock with a public key");

    // The unlock request, copied or downloaded, opens with the private key into the unlock key, which opens the lock.
    const ageText = `document.querySelector('[data-unlock-age-text]')?.value ?? ''`;
    await waitFor(
      cdp,
      `(${ageText}).startsWith('-----BEGIN AGE ENCRYPTED FILE-----')`,
      8_000,
      "No unlock request",
    );
    await physicalClick(cdp, "[data-unlock-age-copy]");
    await waitFor(
      cdp,
      `document.querySelector('[data-unlock-age-status]').textContent.trim() !== ''`,
      2_000,
      "Copy said nothing",
    );
    await physicalClick(cdp, "[data-unlock-age-download]");
    const armor = await value(cdp, ageText);
    let downloaded = null;
    for (const deadline = Date.now() + 5_000; downloaded === null && Date.now() < deadline;) {
      if ((await readdir(downloads)).includes("unlock-request.age"))
        downloaded = await readFile(join(downloads, "unlock-request.age"), "utf8");
      else await delay(100);
    }
    assertEqual(downloaded, armor, "Download saved another file");
    const request = fromBase64(
      armor
        .split("\n")
        .filter((line) => line !== "" && !line.startsWith("-----"))
        .join(""),
    );
    const unlockKey = new TextDecoder().decode(openAge(request, owner)).trim();
    await typeInto(cdp, "[data-unlock-key]", unlockKey);
    await physicalClick(cdp, "[data-unlock-submit]");
    await waitFor(
      cdp,
      said("Opened: For the owner of the key"),
      15_000,
      "The unlock key did not open it",
    );
  } finally {
    await removeInitScript(cdp, identifier);
  }
}

// A session of generated code on a package address (the `lock-file` package) locks a file with a password field's
// password, a text with the lock dialog's, and opens the file
// with the field's again, which a wrong password would not: the last thing it says is the opened file.
export async function generatedLockScenario(cdp, origin) {
  const password = "corner seven";
  await setViewport(cdp, 1280, 800);
  await navigate(cdp, `${origin}/player/?package=lock-file`);
  await waitFor(cdp, `!!document.querySelector('[data-session-activation] button')`);
  await physicalClick(cdp, "[data-session-activation] button");
  const field = `document.querySelector('[data-composer-input]')`;
  const fieldOpen = (question) =>
    `${said(question)} && ${noLoginField(field)} && !${field}.disabled`;
  const enter = async () => {
    await typeInto(cdp, "[data-composer-input]", password);
    await pressEnter(cdp);
  };

  await waitFor(cdp, fieldOpen("Choose"), 8_000, "No password field to lock the file");
  await enter();
  await waitFor(
    cdp,
    `${field}.getAttribute('aria-label') === 'Repeat password' && ${field}.value === ''`,
    8_000,
    "The field did not ask for the password again",
  );
  await enter();
  await waitFor(
    cdp,
    `!!document.querySelector('[data-lock-dialog="lock"]')`,
    15_000,
    "The text's lock dialog did not open",
  );
  await typeInto(cdp, "[data-lock-password] [data-password-input]", password);
  await typeInto(cdp, "[data-lock-repeat] [data-password-input]", password);
  await physicalClick(cdp, "[data-lock-submit]");
  await waitFor(cdp, fieldOpen("Password"), 15_000, "No password field to open the file");
  await enter();
  await waitFor(
    cdp,
    `!!document.querySelector('[data-session-end-dialog]')`,
    15_000,
    "The generated session did not lock and open to its end",
  );
  assertEqual(
    await value(
      cdp,
      `/captured-media:[0-9a-f-]{36}:[1-9][0-9]*$/u.test([...document.querySelectorAll('.transcript-entry')].at(-1)?.textContent.trim() ?? '')`,
    ),
    true,
    "The file was not opened",
  );
}
