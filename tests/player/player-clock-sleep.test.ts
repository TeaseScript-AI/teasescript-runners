import assert from "node:assert/strict";
import baseTest from "node:test";

import { mount, mountClock, settle } from "../helpers/player/clock-host.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import type { ClockTicket } from "../../player/runtime/clock-ticket.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The device sleeps while a Tease is open: the wall clock runs on and the page's running clock stands still (#8560). The
 * next press reads the right moment (V30 §35, "the current moment"), and never an earlier one than before it.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A button to press again and again, each press saying the moment the Tease reads. */
const NOW =
  'for step in 1..=20 {\n  showButton "Now"\n  say getAbsoluteDateTime().toISO(), instant\n}\nexit';

type Clocked = Awaited<ReturnType<typeof mountClock>>;

/** Presses the shown button through the clock's section, as an answer is, and gives what the Tease then said. */
async function said({ clock, bridge, shown }: Clocked): Promise<string> {
  await clock.section(
    "inputAnswer",
    shown.value,
    () => true,
    async (section) => {
      const action = section.session.state.foregroundAction;
      assert.ok(action?.kind === "interaction");
      const { actionId } = action;
      await section.send("activateButton", { actionId, input: "button" });
    },
  );
  shown.value = bridge.latest(shown.value)!;
  const event = shown.value.events.filter(({ kind }) => kind === "say").at(-1);
  assert.ok(event?.kind === "say");
  return event.text;
}

/** `said`, where that is a moment: how far it is ahead of the device's clock. */
const press = async (clocked: Clocked) => Date.parse(await said(clocked)) - Date.now();

/** Each sleep or change of the device's clock, and by how much the Tease's moment is then ahead of that clock. */
const CASES: readonly {
  readonly name: string;
  readonly moves: readonly (readonly [ms: number, aheadMs: number])[];
}[] = [
  {
    name: "a night asleep with the clock corrected back meanwhile",
    moves: [[8 * HOUR - 7 * MINUTE, 0]],
  },
  {
    name: "short sleeps count once they add up to a second",
    moves: [900, 900, 900, 900].map((ms, index) => [ms, index % 2 === 0 ? -900 : 0] as const),
  },
  {
    name: "a clock set back leaves the moment where it is, until a sleep makes up for it",
    moves: [
      [-7 * MINUTE, 7 * MINUTE],
      [2 * MINUTE, 5 * MINUTE],
      [10 * MINUTE, 0],
    ],
  },
  {
    name: "a clock set ahead and right again: the lead stays, and a sleep shortens it",
    moves: [
      [2 * DAY, 0],
      [-2 * DAY, 2 * DAY],
      [8 * HOUR, 2 * DAY - 8 * HOUR],
    ],
  },
];
for (const { name, moves } of CASES)
  test(`after the device slept, a press reads the current moment: ${name}`, async (context) => {
    const clocked = await mountClock(context, false, NOW);
    // The Start's few milliseconds between the clock it read and the session shown.
    const startedMs = await press(clocked);
    for (const [ms, aheadMs] of moves) {
      clocked.sleep(ms);
      await clocked.advance(1);
      const off = (await press(clocked)) - startedMs;
      assert.ok(Math.abs(off - aheadMs) <= 1, `${off} ms ahead, not ${aheadMs}`);
    }
  });

test("a sleep the engine did not record goes with the next observation", async (context) => {
  const clocked = await mountClock(context, false, NOW);
  const startedMs = await press(clocked);
  const client = untypedClient(clocked.bridge.client);
  const section = client.section.bind(client);
  const slept: unknown[] = [];
  context.mock.method(
    client,
    "section",
    (session: string, ticket: ClockTicket, body: Parameters<typeof section>[2]) =>
      section(session, ticket, (send) =>
        body(async (op, args, basis, onReply) => {
          if (op !== "observeInput") return send(op, args, basis, onReply);
          // EVIDENCE: fixture: `observeInput`'s arguments, as the clock sends them.
          const { sleptMs, ...observation } = args as { readonly sleptMs?: number };
          slept.push(sleptMs);
          if (slept.length > 1) return send(op, args, basis, onReply);
          // The host refuses the first, as while a random draw waits.
          const reply = await send(op, observation, basis);
          return { ...reply, result: { kind: "randomDrawPending", drawId: 1 } };
        }),
      ),
  );
  clocked.sleep(8 * HOUR);
  assert.ok(Math.abs((await press(clocked)) - startedMs + 8 * HOUR) <= 1, "nothing was recorded");
  assert.ok(Math.abs((await press(clocked)) - startedMs) <= 1, "recorded once, with the next");
  await press(clocked);
  assert.deepEqual(slept, [8 * HOUR, 8 * HOUR]);
});

test("a press just before the button's timeout, after a sleep, counts when it was made", async (context) => {
  const clocked = await mountClock(
    context,
    false,
    'let elapsed = showButton "Go", timeout: 1 s\nif elapsed < 1 s {\n  say "Tapped", instant\n} else {\n  say "Timeout", instant\n}\nexit',
  );
  await clocked.advance(980);
  clocked.sleep(8 * HOUR);
  // The host takes longer over the sleep's observation than the button had left.
  clocked.gate.hold("observeInput");
  const answer = said(clocked);
  await settle();
  await clocked.advance(40);
  clocked.gate.release();
  assert.equal(await answer, "Tapped");
});

test("an observation the engine refuses takes no sleep with it", async (context) => {
  let progressMs = 0;
  const clocked = await mountClock(context, true, NOW, { played: () => progressMs });
  clocked.stopSampling();
  const startedMs = await press(clocked);
  clocked.sleep(8 * HOUR);
  progressMs = -1;
  await clocked.clock.observe();
  progressMs = 0;
  assert.ok(Math.abs((await press(clocked)) - startedMs) <= 1, "counted once, with the next");
});

for (const activation of ["start", "continue"] as const)
  test(`a ${activation} after a sleep counts none: it read the clock itself`, async (context) => {
    const player = await mount(context);
    player.sleep(8 * HOUR);
    const from = player.posts.length;
    // The same script again continues the session kept; another one starts.
    await player.start(activation === "start" ? NOW : undefined);
    await player.host.observe();
    await settle();
    const posted = player.posts.slice(from);
    const activated = posted.filter(({ op }) => op === "start" || op === "continue");
    assert.deepEqual(
      activated.map(({ op }) => op),
      [activation],
    );
    const observed = posted.filter(({ op }) => op === "observeTime");
    assert.ok(observed.length > 0 && !JSON.stringify(observed).includes("sleptMs"));
  });

test("work that came due unseen around a sleep reads no moment before it, and none past the device's clock", async (context) => {
  // A phone's browser freezes the hidden page: the timer comes due while the phone is awake, and is observed after it
  // slept. Which came first is not known; a moment from before a sleep would open a time lock too early.
  const player = await mount(
    context,
    'timer async 2 s {\n  say getAbsoluteDateTime().toISO(), instant\n}\nshowButton "Done"\nexit',
  );
  player.sleep(8 * HOUR);
  player.late(5 * SECOND);
  await settle();
  const said = player.host.session.value!.events.filter((event) => event.kind === "say");
  assert.equal(said.length, 1);
  const off = Date.parse(said[0]!.text) - Date.now();
  assert.ok(off <= 0 && off >= -5 * SECOND, `${off} ms ahead of the device's clock`);
});
