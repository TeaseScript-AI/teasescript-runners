import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { parentInput } from "../../player/vue/src/parentInput.js";

/*
 * A hosted Playroom's own hold of its input (docs/DATA-AND-API.md "The parent's port"): it takes input only on the
 * parent's grant that follows its start or last request. The document is a stub with what the hold
 * uses: its body's `inert`, its focused element, Start, and whether it has focus.
 */

class Element extends EventTarget {
  isConnected = true;
  // Behind a dialog: its own `closest` hidden ancestor (`aria-hidden`) is itself.
  hidden = false;
  focus() {
    if (!page.body.inert) page.activeElement = this;
  }
  closest(selector: string) {
    return this.hidden && selector.includes('[aria-hidden="true"]') ? this : null;
  }
}
interface Page {
  readonly body: Element & { inert: boolean };
  activeElement: Element | null;
  start: Element | null;
  focused: boolean;
  querySelector(selector: string): Element | null;
  hasFocus(): boolean;
}
const page: Page = {
  body: Object.assign(new Element(), { inert: false }),
  activeElement: null,
  start: null,
  focused: true,
  querySelector: (selector: string) => (selector === "[data-session-start]" ? page.start : null),
  hasFocus: () => page.focused,
};

function stubbed(context: TestContext) {
  const window = new EventTarget();
  const globals = { document: page, window, HTMLElement: Element };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  Object.assign(page, { activeElement: page.body, start: null, focused: true });
  page.body.inert = false;
  // The port: its grants, delivered by `grant`, and the acknowledgments the hold sent.
  let granted: (after: number, focus: boolean) => void = () => {};
  const acknowledged: boolean[] = [];
  let next = 1;
  const input = parentInput({
    onGrant: (handler) => {
      granted = handler;
    },
    granted: (focused) => acknowledged.push(focused),
    nextRequestId: () => next,
  });
  const key = () => {
    const event = new Event("keydown", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return {
    input,
    acknowledged,
    key,
    grant: (after: number, focus = true) => granted(after, focus),
    sent: () => (next += 1),
  };
}

test("a hosted document holds its input from its start until the parent's grant, which focuses Start where the parent gave the frame focus", (context) => {
  const { input, acknowledged, key, grant } = stubbed(context);
  assert.equal(input.held.value, true);
  assert.equal(page.body.inert, true);
  assert.equal(key(), true, "a key reaches nothing while held");
  page.start = new Element();
  grant(0);
  assert.equal(input.held.value, false);
  assert.equal(page.body.inert, false);
  assert.equal(page.activeElement, page.start);
  assert.equal(key(), false);
  assert.deepEqual(acknowledged, [true]);
});

test("a grant sent before the parent received the request that began the hold ends nothing; the next one focuses the control pressed, or one the frame focused while held, as a dialog opening does, and none a dialog hides", (context) => {
  const { input, acknowledged, grant, sent } = stubbed(context);
  grant(0, false);
  const pressed = new Element();
  pressed.focus();
  void input.request(async () => sent());
  assert.equal(input.held.value, true);
  // A grant the parent sent before it received request 1: stale.
  grant(0);
  assert.equal(input.held.value, true);
  page.activeElement = page.body;
  grant(1);
  assert.equal(input.held.value, false);
  assert.equal(page.activeElement, pressed);
  assert.deepEqual(acknowledged, [false, true]);
  void input.request(async () => sent());
  pressed.hidden = true;
  const opened = new Element();
  opened.focus();
  assert.equal(page.activeElement, pressed, "held, the focus call does nothing yet");
  grant(2);
  assert.equal(page.activeElement, opened);
  void input.request(async () => sent());
  opened.hidden = true;
  page.start = new Element();
  grant(3);
  assert.equal(page.activeElement, page.start);
  assert.deepEqual(acknowledged, [false, true, true, true]);
});

test("a grant while the document has no focus gives input without focus, and one while not held does nothing", (context) => {
  const { input, acknowledged, grant, sent } = stubbed(context);
  page.start = new Element();
  grant(0);
  void input.request(async () => sent());
  assert.equal(input.held.value, true);
  page.activeElement = page.body;
  page.focused = false;
  grant(1);
  assert.equal(input.held.value, false);
  assert.equal(page.activeElement, page.body);
  grant(1);
  assert.deepEqual(acknowledged, [true, false]);
});
