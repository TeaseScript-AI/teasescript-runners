import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/index.js";

// What the parser says where a part of a statement stands in the wrong place or form (#8114, #7876).

/** The errors of `source`, each as its code, its line and column from 1, and its message. */
function errors(source: string): [string, string][] {
  return compileSource(source).diagnostics.flatMap(({ severity, code, span, message }) =>
    severity === "error"
      ? [[`${code} ${span.start.line + 1}:${span.start.column + 1}`, message]]
      : [],
  );
}

test("a part in the wrong place or form is one error that shows how such a statement is written", () => {
  const examples = new Set<string>();
  for (const [message, ...slips] of [
    [
      `As settings of a timer, 'async', 'visible', 'mystery' and 'hidden' stand directly after 'timer', before the duration, and 'async' comes first, as in 'timer hidden 5 s' or 'timer async hidden 5 s'. A label is a text between double quotes after the duration, as in 'timer 5 s "Tea"'.`,
      ['timer 5 s async { say "x" }', "TSP002 1:11"],
      ["timer (5..10) s, hidden", "TSP002 1:16"],
      ['let t = timer async 5 s "Tea ${1 + 2}" mystery', "TSP002 1:40"],
    ],
    [
      `After its duration, a timer without parentheses takes only a label and then a block, with no comma. The label is one text between double quotes and can hold a number or a text from a variable, as in 'timer 5 s "Score: \${score}"'. The script waits for this timer and then goes on with the next line. A block needs 'async' after 'timer', as in 'timer async 5 s { say "Done" }', and then the script goes on while the timer runs.`,
      ['timer 5 s, "Tea"', "TSP002 1:10"],
      ['timer showButton("Go"), "Tea"', "TSP002 1:23"],
      ['timer async 5 s "Tea", { say "x" }', "TSP002 1:22"],
      ["timer 5 s title", "TSP002 1:11"],
      ["timer 5 s, title", "TSP002 1:10"],
      ["timer async 5 s title { exit }", "TSP002 1:17"],
      ["timer (5..10) s title + 1", "TSP002 1:17"],
      ["timer 5 s then openDoor", "TSP002 1:11"],
      ['timer 5 s "Round " + 3', "TSP002 1:20"],
      ['timer pause "Tea" title', "TSP002 1:19"],
    ],
    [
      `The label of a timer stands directly after the duration, as in 'timer 5 s "Tea"'.`,
      ['timer async "Tea" 5 s { exit }', "TSP002 1:19"],
      ['timer "Tea", 5 s', "TSP002 1:12"],
    ],
    [
      `A timer takes names such as 'label:' and 'persist:' only in the form with parentheses, where every part has its name, as in 'timer(duration: 5 s, async: true, display: "hidden", label: "Tea", persist: true) { say "Done" }'. Without parentheses, the label is a text after the duration, as in 'timer 5 s "Tea"'.`,
      ['timer 5 s, label: "Tea"', "TSP002 1:10"],
      ["timer 5 s async: true { exit }", "TSP002 1:11"],
      ["timer async 5 s persist { exit }", "TSP002 1:17"],
    ],
    [
      "A length of time has no ':' in it. Write it in one unit, as in '90 s' for a minute and a half, or '90 min' for an hour and a half.",
      ["timer async hidden 1:30 { exit }", "TSP002 1:21"],
      ["wait 1:30", "TSP002 1:7"],
    ],
    [
      "'chance' takes a percentage as a plain number, without '%', as in 'chance(50)'.",
      ["if chance(50%) { exit }", "TSP012 1:14"],
    ],
    [
      `In a 'say', 'as' and the speaker stand directly after 'say', as in 'say as vera "Good girl"'.`,
      ['say "Hi" as vera, 2 s', "TSP002 1:10"],
      ["say line as vera", "TSP002 1:10"],
    ],
    [
      `In an 'askImage', 'as' and the speaker stand directly after 'askImage', as in 'askImage as vera ("Show me")'.`,
      ['let photo = askImage("Show me") as vera', "TSP002 1:33"],
      ['askImage prose ("Show me") as vera', "TSP002 1:28"],
      ['photo = askImage("Show me") as vera', "TSP002 1:29"],
      ['function ask { return askImage("Show me") as vera }', "TSP002 1:43"],
    ],
    [
      `The name of a speaker takes 'as' before it, as in 'say as vera "Hello"'. To show a number from a variable in a text, write it as in 'say "Score: \${score}"'.`,
      ['say vera "Hello"', "TSP002 1:10"],
    ],
    [
      `The path of a file stands between double quotes, as in 'goto "rooms/hall.tease"' or 'call "rooms/hall.tease"'.`,
      ["goto hall.tease // the hall", "TSP002 1:10"],
      ["if true { call corner-time/short.tease }", "TSP002 1:22"],
    ],
    [
      "The name of a label is one word, without a space or a sign such as '-' or '.' in it, as in 'label darkRoom'. A 'goto' takes the same word, as in 'goto darkRoom'.",
      ["label my room", "TSP002 1:10"],
      ["label room 2", "TSP002 1:12"],
      ["label my-room", "TSP002 1:9"],
    ],
    [
      `A button written as in 'showButton "Continue"' takes only 'background:' and 'timeout:' after its text, as in 'showButton "Continue", timeout: 5 s'. A button that stays while the script goes on is written as in 'showPermanentButton "Stop" { exit }', with what a click does in its block.`,
      ['showButton "Bag", permanent', "TSP032 1:17"],
    ],
    [
      `The options of a button, 'background:' and 'timeout:', stand inside its parentheses, as in 'showButton("Continue", timeout: 5 s)'. A button that stays while the script goes on is written as in 'showPermanentButton "Stop" { exit }', with what a click does in its block.`,
      ['showButton("Bag"), permanent', "TSP002 1:18"],
    ],
    [
      `A button written as in 'showButton "Continue"' takes only 'background:' and 'timeout:' after its text, as in 'showButton "Continue", timeout: 5 s'. A button that stays while the script goes on is written as in 'showPermanentButton "Stop", persist: true { exit }', with what a click does in its block.`,
      ['showButton "Bag", persist: true', "TSP032 1:19"],
    ],
    [
      `To let the player choose between buttons, give a variable the answer, as in '= askChoice "Yes", "No"'. Another statement stands on a line of its own.`,
      ['showButton "Yes", showButton "No"', "TSP032 1:17"],
      ['showButton("Yes"), showButton("No")', "TSP002 1:18"],
    ],
    [
      `askImage takes its question in parentheses after 'as vera', as in 'askImage as vera ("Show me")'.`,
      ['askImage as vera "Show me"', "TSP017 1:18"],
      ['if askImage as vera "Show me", hint: "Now" { exit } else { exit }', "TSP017 1:21"],
      ['let photos = [askImage as vera "Front", hint: "Now", "b"]', "TSP017 1:32"],
    ],
    [
      `askImage takes its question in parentheses after 'as nora prose', as in 'askImage as vera prose ("Show me")'.`,
      ['askImage as nora prose "Show me"', "TSP017 1:24"],
    ],
  ] as const) {
    for (const [slip, place] of slips)
      assert.deepEqual(errors(`${slip}\nexit`), [[place, message]], slip);
    for (const [, example] of message.matchAll(
      /'((?:say|timer|= askChoice|askImage|showButton|showPermanentButton)[ (].+?)'(?=[.,]| or| takes)/g,
    ))
      examples.add(example!.replace(/^= /, "let answer = "));
  }
  assert.equal(examples.size, 17);
  for (const example of examples)
    assert.deepEqual(
      errors(`global speaker vera { firstName: "Vera" }\nlet score = 3\n${example}\nexit`),
      [],
      example,
    );
  assert.deepEqual(errors("label darkRoom\nif chance(50) { goto darkRoom }\nexit"), []);
});

test("a form that may mean something else keeps the general answer", () => {
  for (const [slip, place] of [
    // After the label, `timer hidden seconds "Tea"` would count the variable 'seconds', in a hidden timer.
    ['timer "Tea" hidden seconds', "1:13"],
    // The call would run before the label is read.
    ['timer "Rest ${breaks.first}" 1 s * breaks.removeFirst()', "1:30"],
    ['timer visible hidden "Tea" 2 s', "1:28"],
    ['timer "Tea".length, 2 s', "1:19"],
    ['timer "Tea" "Coffee" 2 s', "1:22"],
    ['timer 5 s "Tea" "Two"', "1:17"],
    ["timer 5 s, volume: 0.5", "1:10"],
    // The word may be a wrong unit or the start of a second statement.
    ["timer 5 sek", "1:9"],
    ["timer 5 s greet()", "1:11"],
    ["timer 5 s hidden.pause()", "1:11"],
    // No short timer ends before the word: `timer` is a type, or the timer has its block, parentheses or a list around it.
    ["let t: timer? = null, visible = true", "1:21"],
    ["let t: timer? = null, display: string", "1:21"],
    ["let all: list[timer] = [], repeat", "1:26"],
    ["let same = t is timer, hidden", "1:22"],
    ['timer async 5 s { say "x" } hidden', "1:29"],
    ["timer(duration: 5 s) async", "1:22"],
    ["let all = [timer async 5 s] hidden", "1:29"],
    ["let ratio = 4:3", "1:14"],
    ["let left = card.timer s:30", "1:24"],
    ["wait 5:", "1:7"],
    ["goto room.name", "1:10"],
    ["goto my hall.tease", "1:9"],
    ["label room:", "1:11"],
    ['say instant "Hello"', "1:13"],
    ['say 3 "points"', "1:7"],
    ['let line = say "Hi" as vera', "1:21"],
    // Meant for the key of a store.
    ['let photo = askImage("Show me") as "photo"', "1:33"],
    // Vera may be meant for the message around the request.
    ['let line = say "Photo: " + askImage("Show me") as vera', "1:48"],
    // Vera may be meant for the message, whose pacing the button is.
    ['say "Hi", showButton("Go") as vera', "1:28"],
    // What an inner button notes at its comma is not said of a later one.
    ['let all = [showButton("A"), showButton("B")]\nlet second = 3, timeout: 2 s', "2:15"],
  ] as const) {
    const [first] = errors(`${slip}\nexit`);
    assert.equal(first?.[0], `TSP002 ${place}`, slip);
    assert.match(first[1], /^The statement is already complete before /, slip);
  }
  // The statement after an option without its value is read, an assignment too, and a value on that line stays one.
  for (const [next, expected] of [
    ["n += )", ["TSP017 1:16", "TSP012 2:6"]],
    ["tags[0].name = )", ["TSP017 1:16", "TSP012 2:16"]],
    ["title", ["TSP017 1:16"]],
  ] as const)
    assert.deepEqual(
      errors(`askImage prose "Show me", hint:\n${next}\nexit`).map(([code]) => code),
      expected,
      next,
    );
  for (const [slip, place] of [
    ['askImage as vera "Show me", hint:', "TSP017 1:18"],
    ['let photo = askImage as vera "Show me", hint:', "TSP017 1:30"],
  ] as const)
    assert.deepEqual(
      errors(`${slip}\nexit 5`).map(([code]) => code),
      [place, "TSP002 2:6"],
      slip,
    );
  // The `as` belongs to the save.
  assert.deepEqual(
    errors('save askImage as "photo"\nexit').map(([code]) => code),
    ["TSV028 1:6"],
  );
  for (const slip of ["let half = (50%)", "let y = o.chance(50%)", "let y = chance(2 * 5%)"])
    assert.equal(
      errors(slip)[0]?.[1],
      "Expected an expression after the arithmetic operator.",
      slip,
    );
});
