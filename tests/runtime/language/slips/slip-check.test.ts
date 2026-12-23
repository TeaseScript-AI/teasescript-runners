import assert from "node:assert/strict";
import test from "node:test";

import { checkKnownSlip, checkRightScript, checkSlip, type Slip } from "../../../helpers/slips.js";

// What a wrong row of the table of slips fails with.

const loop = (target: string, after = "") => `let rounds = 0
label beginning
say "a"
rounds += 1
if rounds < 2 { goto ${target} }
say "done"
${after}exit`;

/** The compiler's advice for a new label, followed for a misspelt one, compiles, and the Tease then ends early. */
const LABEL: Slip = {
  name: "a label with a letter missing",
  slip: loop("begining"),
  hears: "For a new label, write 'label' followed by its name",
  line: 5,
  errors: 1,
  from: "exit",
  to: "label begining\nexit",
  meant: loop("beginning"),
  comesOut: ["a", "a", "done"],
};

/** Each word that the error quotes stands elsewhere in the slip too. */
const PROPERTY: Slip = {
  name: "a property with two letters swapped",
  slip: `let pet = { name: "Rex", age: 4 }
say pet.nmae
exit`,
  hears: "Did you mean 'name'?",
  line: 2,
  errors: 1,
  from: "pet.nmae",
  to: "pet.name",
  meant: `let pet = { name: "Rex", age: 4 }
say pet.name
exit`,
  comesOut: ["Rex"],
};

test("advice that compiles and does something else than was meant fails its row", async () => {
  await assert.rejects(
    checkSlip(LABEL),
    /^Error: \n.*\n- the slip with `to` in place of `from` gives, other than it must from number 2 on:\n {4}"a"\n {2}and must give:\n {4}"a"\n {4}"a"\n {4}"done"\n- the compiler says:/su,
  );
});

test("a row fails on each thing it states that is not so", async () => {
  const wrong: [Partial<Slip>, RegExp][] = [
    [{ hears: ["mean 'name'", "'age'"] }, /does not say in its place: 'age'\n/u],
    [{ line: 1 }, /the first error must stand at line 1\n/u],
    [{ file: "hall.tease" }, /the first error must stand at hall\.tease, line 2\n/u],
    [{ errors: 2 }, /there must be this many errors: 2, not 1\n/u],
    [{ slip: PROPERTY.meant, from: "pet.name" }, /- the slip gives no error\n/u],
    [{ to: '"Rex"' }, /`to` does not do what `hears` says; it lacks: name\n/u],
    [{ takes: "nme" }, /`hears` does not hold what the row takes from it: nme\n/u],
    [{ from: "pet" }, /`from` must stand once in the slip, not 2 times\n/u],
    [{ to: "pet.name +" }, /in place of `from` does not compile clean:\n {4}line 3: error /u],
    [
      { comesOut: ["Bo"] },
      /`meant` gives, .* from number 1 on:\n {4}"Rex"\n {2}and must give:\n {4}"Bo"\n/u,
    ],
  ];
  for (const [change, says] of wrong)
    await assert.rejects(checkSlip({ ...PROPERTY, ...change }), says);
});

test("a row fails where other advice stands before what the creator must hear", async () => {
  await assert.rejects(
    checkSlip({
      ...LABEL,
      slip: loop("again"),
      hears: "outer level",
      from: "goto again",
      to: "goto beginning",
    }),
    /before what the creator must hear, the first error shows: label again\n/u,
  );
});

test("a poor row fails once its answer is good, without an error, and while its scripts are wrong", async () => {
  const poor = { ...PROPERTY, hears: "Write 'name' here", poor: "#8114" };
  await checkKnownSlip(poor);
  const wrong: [Partial<Slip>, RegExp][] = [
    [{ hears: PROPERTY.hears }, /take `poor: "#8114"` out/u],
    [{ slip: PROPERTY.meant, from: "pet.name" }, /- the slip gives no error\n/u],
    [{ to: '"Rex"' }, /`to` does not do what `hears` says; it lacks: name\n/u],
    [{ comesOut: [] }, /`meant` gives, /u],
  ];
  for (const [change, says] of wrong)
    await assert.rejects(checkKnownSlip({ ...poor, ...change }), says);
});

test("a right script fails on a warning", async () => {
  await assert.rejects(
    checkRightScript({ name: "a text", right: 'say "a"\nexit\nsay "b"', comesOut: ["a"] }),
    /the script does not compile clean:\n {4}line 3: warning /u,
  );
});

test("what comes out keeps apart who says a text, the kinds and a question's buttons", async () => {
  await checkRightScript({
    name: "each kind",
    right: `speaker vera { name: "Vera" }
showImage "hall.jpg"
playAudio async "bell.mp3"
showPermanentButton "Stop" { say "Stopped" }
timer async 5 s { say "Time" }
say as vera "Hi"
let ready = askChoice "Yes | No", "Later"
wait 6 s
let name = askText "Name?", hint: "First name"
say name
let numbers = [1]
say "\${numbers[load("place", default: 3)]}"
exit`,
    comesOut: [
      ["audio", "bell.mp3", "volume: 1"],
      ["picture", "hall.jpg"],
      ["permanent button", "Stop"],
      ["timer", 5],
      ["say as", "vera", "Hi"],
      ["choice", "Yes | No", "Later"],
      ["wait", 6],
      "Time",
      "Name?",
      ["text", "hint: First name"],
      "test",
      [
        "stops with an error",
        "Cannot read index 3: 'numbers' has 1 element, so its only index is 0. Check the index against 'numbers.length' first.",
      ],
    ],
  });
});

test("a play that goes on ends, and the report shows where it differs", async () => {
  for (const step of ['say "a"', "wait 1 s", 'say askText "a"'])
    await assert.rejects(
      checkRightScript({
        name: "endless",
        right: `label start
${step}
if load("done", default: false) { exit }
goto start`,
        comesOut: [],
      }),
      /from number 1 on:\n(?: {4}.+\n){12} {4}… \d+ more\n {2}and must give:\n {4}\(nothing\)$/u,
    );
});
