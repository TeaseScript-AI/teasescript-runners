// The browser smoke's layout-shift check for the stable-layout rule (docs/ui/DESIGN-AND-REVIEW-UI.md "A stable layout",
// #5615), which a scenario opts into for one action at a time: `layoutWindow(cdp, contract)` plays the action in a
// window of its own and throws where the layout moved. The contract, declared beside the action:
//
//   name     what the window plays, for its failure's message;
//   stay     the CSS selectors of the protected controls, each matching exactly one element at every read, whose box
//            (x, y, width and height in the window's CSS pixels, transforms included) must not change;
//   action   an async function, the input the window measures;
//   reached  the states the action leads to, in order, as { name: expression }: each is read at the first animation
//            frame its expression holds, within `bound` ms (8 s, at most 20 s) of the one before, the first from the
//            window's start, several states of one frame from one read; the last again two frames later while it
//            still holds. A state that holds before the action is refused;
//   shifts   "protected", the default: a layout-shift entry fails where one of its sources is or holds a protected
//            control, read as the entry arrives (a source already gone, by its old rectangle, which Chromium clips to
//            the viewport); "none": any entry in the window fails.
//
// A move that is intended has no allowance: what moves is left out of `stay`, or the move gets a window of its own.
//
// Once the protected controls keep the same boxes for two frames and none is in a glide, which can hold its first frame
// a while before it moves (#7926), with the fonts loaded, the window reads them, starts a `layout-shift` observer and
// plays the action. It waits for no other animation: an action that breaks off a colour's fade is part of what it
// measures. A changed box fails without an entry (a transform makes none), and an entry fails although the boxes are
// back by the next read. Its message names the viewport, each fault with the boxes and scroll offsets before and after,
// and the entries. A window that a navigation ends fails.
import { evaluate, value } from "./driver.mjs";

const PROPERTIES = ["x", "y", "width", "height"];
const BOUND_MS = 8_000;
const LONGEST_BOUND_MS = 20_000;

/** Plays `contract.action` in a measured window and throws naming every fault `layoutFaults` finds. */
export async function layoutWindow(cdp, contract) {
  const { name, stay, reached, action, bound } = checkedContract(contract);
  const id = `${Date.now()}-${Math.random()}`;
  // A tab behind another runs no animation frames (#6244).
  await cdp.call("Page.bringToFront");
  const states = Object.entries(reached)
    .map(([state, expression]) => `[${JSON.stringify(state)}, () => (${expression})]`)
    .join(", ");
  const opened = await evaluate(
    cdp,
    `return (${inPage})(${JSON.stringify(stay)}, ${JSON.stringify(id)}, [${states}], ${bound});`,
  );
  let record = opened;
  if (opened.fault === undefined && opened.heldBefore === undefined) {
    const open = `window.__layoutWindow?.id === ${JSON.stringify(id)}`;
    try {
      await action();
      // In slices of 8 s, so that each reply comes within the connection's 30 s.
      let ended = null;
      while (ended === null)
        ended = await evaluate(
          cdp,
          `if (!(${open})) throw new Error("the window's page is gone");
          return Promise.race([window.__layoutWindow.ended, new Promise((resolve) => setTimeout(() => resolve(null), 8000))]);`,
        );
      record = { ...opened, ...ended };
    } catch (error) {
      // A navigation replaces the page the window lives in, and a read waiting there fails with it.
      if (await value(cdp, open).catch(() => false)) {
        await evaluate(cdp, `window.__layoutWindow.close(); delete window.__layoutWindow;`);
        throw error;
      }
      record = { ...opened, fault: "a navigation ended the window" };
    }
  }
  await evaluate(cdp, `window.__layoutWindow?.close(); delete window.__layoutWindow;`);
  const faults = layoutFaults(contract, record);
  if (faults.length > 0)
    throw new Error(
      `The layout window "${name}" at ${record.viewport?.join(" × ") ?? "an unread size"}: ${faults.join("; ")}`,
    );
}

/** `contract` with its defaults, or a TypeError naming what the form in this file's header does not admit. */
export function checkedContract(contract) {
  const { name, stay, action, reached, shifts = "protected", bound } = contract;
  const known = new Set(["name", "stay", "action", "reached", "shifts", "bound"]);
  const refuse = (what) => {
    throw new TypeError(`A layout window's contract: ${what}`);
  };
  if ("allow" in contract)
    refuse(
      "allow is no field: leave what moves on purpose out of stay, or give that move a window of its own",
    );
  for (const key of Object.keys(contract)) if (!known.has(key)) refuse(`unknown field ${key}`);
  if (typeof name !== "string" || name === "") refuse("name is no text");
  if (
    !Array.isArray(stay) ||
    stay.length === 0 ||
    stay.some((each) => typeof each !== "string" || each === "")
  )
    refuse("stay is no list of selectors");
  if (new Set(stay).size !== stay.length) refuse("stay names a selector twice");
  if (typeof action !== "function") refuse("action is no function");
  const states = Object.entries(reached ?? {});
  if (
    states.length === 0 ||
    states.some(([, expression]) => typeof expression !== "string" || expression === "")
  )
    refuse("reached is no object of states and their expressions");
  if (shifts !== "protected" && shifts !== "none") refuse(`shifts is ${JSON.stringify(shifts)}`);
  if (bound !== undefined && !(Number.isInteger(bound) && bound > 0 && bound <= LONGEST_BOUND_MS))
    refuse(`bound is not a whole number of milliseconds up to ${LONGEST_BOUND_MS}`);
  return { name, stay, action, reached, shifts, bound: bound ?? BOUND_MS };
}

/**
 * Each fault of a window's `record`, as `inPage` gives it, against its `contract`; none where the layout held. A box
 * read is `{ box: [x, y, width, height], scroll: [x, y] }`, or `{ count }` where its selector did not match one
 * element; an entry's source `holds` the indexes in `stay` of the protected controls its node is or holds.
 */
export function layoutFaults(contract, record) {
  const { stay, shifts, bound } = checkedContract(contract);
  if (record.fault !== undefined) return [record.fault];
  const faults = [];
  // Whether `read` found its control once; where not, the fault is said.
  const found = (read, selector, where) => {
    if (read.count !== undefined)
      faults.push(`${selector} matches ${read.count} elements ${where}`);
    return read.count === undefined;
  };
  record.before.forEach((read, index) => found(read, stay[index], "before the action"));
  if (record.heldBefore !== undefined) faults.push(`"${record.heldBefore}" held before the action`);
  for (const { state, boxes } of record.reads ?? [])
    boxes.forEach((read, index) => {
      const selector = stay[index];
      const before = record.before[index];
      if (!found(read, selector, `at "${state}"`) || before.count !== undefined) return;
      const moved = PROPERTIES.flatMap((property, at) => {
        const delta = read.box[at] - before.box[at];
        return delta === 0
          ? []
          : [`${property} ${delta > 0 ? "+" : ""}${Math.round(delta * 1000) / 1000}`];
      });
      if (moved.length > 0)
        faults.push(
          `${selector} changed at "${state}": ${moved.join(", ")} (box ${before.box.join(", ")} → ${read.box.join(", ")}, scroll ${before.scroll.join(", ")} → ${read.scroll.join(", ")})`,
        );
    });
  if (record.unreached !== undefined)
    faults.push(`"${record.unreached}" was not reached within ${bound} ms`);
  for (const entry of record.entries ?? []) {
    if (shifts === "none" || entry.sources.some(({ holds }) => holds.length > 0))
      faults.push(
        `a layout-shift entry of ${entry.value} at ${Math.round(entry.start)} ms${entry.recentInput ? " after input" : ""} moved ${entry.sources.map(({ node, holds }) => `${node}${holds.length > 0 ? ` (holding ${holds.map((index) => stay[index]).join(", ")})` : ""}`).join(", ") || "no named node"}`,
      );
  }
  return faults;
}

/**
 * The window's part in the page, `__layoutWindow`, over the protected controls' `selectors`, its `id`, its `states` as
 * [name, test] and their `bound`; it closes over nothing. It resolves to `fault`, or, once the boxes kept still for two
 * frames in no glide, to `before` (their reads), `heldBefore` and `viewport`; its `ended`, to `reads`
 * ({ state, boxes }), `entries` (with `start` in ms from the window's start) and `unreached` or `fault`.
 */
function inPage(selectors, id, states, bound) {
  const {
    document,
    requestAnimationFrame,
    cancelAnimationFrame,
    Document,
    Element,
    Node,
    Performance,
  } = globalThis;
  if (!PerformanceObserver.supportedEntryTypes.includes("layout-shift"))
    return { fault: "this browser gives no layout-shift entries" };
  // The entries' clock: a scenario's page clock (`page-clock.mjs`) shifts `performance.now` alone.
  const now = () => Performance.prototype.now.call(performance);
  const seen = selectors.map(() => new Set());
  const offsets = (element) => {
    const scroll = [globalThis.scrollX, globalThis.scrollY];
    for (let parent = element.parentElement; parent !== null; parent = parent.parentElement)
      if (parent !== document.scrollingElement) {
        scroll[0] += parent.scrollLeft;
        scroll[1] += parent.scrollTop;
      }
    return scroll;
  };
  const read = () =>
    selectors.map((selector, index) => {
      const found = document.querySelectorAll(selector);
      if (found.length !== 1) return { count: found.length };
      seen[index].add(found[0]);
      const { x, y, width, height } = found[0].getBoundingClientRect();
      return { box: [x, y, width, height], scroll: offsets(found[0]) };
    });
  const holds = (test) => {
    try {
      return Boolean(test());
    } catch {
      return false;
    }
  };
  // Whether a protected control or what holds it is in a glide: an animation of `translate` or `transform` that ends.
  // Past a scenario's own `getAnimations`.
  const gliding = () => {
    const controls = selectors.flatMap((selector) => [...document.querySelectorAll(selector)]);
    return Document.prototype.getAnimations
      .call(document)
      .some(
        ({ playState, effect }) =>
          playState === "running" &&
          effect?.pseudoElement === null &&
          effect.getComputedTiming().endTime !== Infinity &&
          effect.getKeyframes().some((frame) => "translate" in frame || "transform" in frame) &&
          controls.some((control) => effect.target?.contains(control)),
      );
  };
  const describe = (node) =>
    !(node instanceof Element)
      ? (node?.nodeName ?? "a removed node")
      : `${node.localName}${node.id === "" ? "" : `#${node.id}`}${[...node.attributes]
          .filter(({ name }) => name.startsWith("data-") && !name.startsWith("data-v-"))
          .slice(0, 2)
          .map(({ name, value }) => `[${name}${value === "" ? "" : `="${value.slice(0, 30)}"`}]`)
          .join("")}`;
  const rect = ({ x, y, width, height }) => [x, y, width, height];
  return document.fonts.ready.then(
    () =>
      new Promise((resolve) => {
        const settleBy = now() + 8000;
        let [last, still] = ["", 0];
        const settle = () => {
          const before = read();
          const shown = JSON.stringify(before);
          still = shown === last && !gliding() ? still + 1 : 0;
          last = shown;
          if (still < 1 && now() < settleBy) return requestAnimationFrame(settle);
          if (still < 1)
            return resolve({
              fault: `the protected controls did not keep still for two frames: ${shown}`,
            });
          // The protected controls a source's node is or holds, read as the entry arrives; a node already gone holds
          // those whose visible box before the action lies within its old rectangle, which Chromium clips to the
          // viewport.
          const holding = (source) =>
            selectors.flatMap((selector, index) => {
              if (source.node instanceof Node && source.node.isConnected) {
                const elements = new Set([...seen[index], ...document.querySelectorAll(selector)]);
                return [...elements].some((element) => source.node.contains(element))
                  ? [index]
                  : [];
              }
              const [x, y, width, height] = before[index].box ?? [];
              const [visibleLeft, visibleTop] = [Math.max(x, 0), Math.max(y, 0)];
              const visibleRight = Math.min(x + width, globalThis.innerWidth);
              const visibleBottom = Math.min(y + height, globalThis.innerHeight);
              const { left, top, right, bottom } = source.previousRect;
              return visibleLeft >= left - 1 &&
                visibleTop >= top - 1 &&
                visibleRight <= right + 1 &&
                visibleBottom <= bottom + 1
                ? [index]
                : [];
            });
          const window_ = { id, entries: [], reads: [], frame: 0 };
          const start = now();
          const entry = (shift) => ({
            start: shift.startTime - start,
            value: shift.value,
            recentInput: shift.hadRecentInput,
            sources: shift.sources.map((source) => ({
              node: describe(source.node?.isConnected ? source.node : null),
              holds: holding(source),
              from: rect(source.previousRect),
              to: rect(source.currentRect),
            })),
          });
          const observer = new PerformanceObserver((list) =>
            window_.entries.push(...list.getEntries().map(entry)),
          );
          observer.observe({ type: "layout-shift" });
          let finish;
          window_.ended = new Promise((resolve_) => (finish = resolve_));
          let [at, deadline] = [0, start + bound];
          let over = false;
          const end = (outcome) => {
            if (over) return;
            over = true;
            window_.entries.push(...observer.takeRecords().map(entry));
            observer.disconnect();
            cancelAnimationFrame(window_.frame);
            finish({ ...outcome, reads: window_.reads, entries: window_.entries });
          };
          // Each frame credits, in order, every state that holds within its bound, from one read.
          const watch = () => {
            const frame = now();
            let boxes;
            while (at < states.length && frame <= deadline && holds(states[at][1])) {
              boxes ??= read();
              window_.reads.push({ state: states[at][0], boxes });
              at += 1;
              deadline = frame + bound;
            }
            if (at === states.length) {
              const [state, test] = states.at(-1);
              window_.frame = requestAnimationFrame(() => {
                window_.frame = requestAnimationFrame(() => {
                  if (holds(test))
                    window_.reads.push({ state: `${state}, two frames later`, boxes: read() });
                  end({});
                });
              });
            } else if (frame > deadline) end({ unreached: states[at][0] });
            else window_.frame = requestAnimationFrame(watch);
          };
          window_.close = () => end({ fault: "the window closed before its last state" });
          globalThis.__layoutWindow = window_;
          const heldBefore = states.find(([, test]) => holds(test))?.[0];
          if (heldBefore === undefined) window_.frame = requestAnimationFrame(watch);
          else end({});
          resolve({
            before,
            heldBefore,
            viewport: [globalThis.innerWidth, globalThis.innerHeight],
          });
        };
        requestAnimationFrame(settle);
      }),
  );
}
