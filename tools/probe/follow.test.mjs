// `probe.mjs --follow` (`follow.mjs`' header): what the messages of a project say to write, done and compiled again.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));

/** What `--follow` answers for `cases`, with `options`, in a folder that ends with the test `t`. */
function followed(t, cases, ...options) {
  const folder = mkdtempSync(join(tmpdir(), "probe-follow-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "cases.json");
  writeFileSync(file, JSON.stringify(cases));
  const ran = spawnSync(process.execPath, [probe, "--follow", "--cases", file, ...options], {
    encoding: "utf8",
  });
  assert.equal(ran.stderr, "");
  return { status: ran.status, lines: ran.stdout.trimEnd().split("\n") };
}

test("probe --follow writes the '}', the tokens and the lines that the compiler's messages say, a project's together, and names an error that says none", (t) => {
  const lost = 'repeat 3 {\n  if true {\n    say "a"\n  say "b"\n}\n';
  const commas = "let sizes = [1 2]\nlet toys = { a = 1, b: 2 }\nsay sizes[0] + toys.a\nexit\n";
  const { status, lines } = followed(t, [
    // (the `}` goes on a line of its own, not into the comment that ends the file)
    { name: "brace", source: 'f()\nexit\nfunction f {\n  if true { say "c" } // }' },
    { name: "lines", source: commas },
    // (a line that is too long to show)
    { name: "token", source: `let long = ["${"a".repeat(70)}" "b"]\nsay long[0]\nexit\n` },
    { name: "lost", source: 'if true\n  say "a"\n}\nexit\n' },
    { name: "spare", source: 'if true {{\n  say "a"\n}\nexit\n' },
    {
      name: "above",
      source: 'if true {\n  say "a"\n  else { say "b" }\nexit\n'.replaceAll("\n", "\r\n"),
    },
    // (the line that the message shows holds the words of the other hint)
    {
      name: "quoted",
      source: `f(1 2)//close the '{' on line 1 with a '}' on a line of its own below line 1.\nexit\nfunction f(a, b) {\n  say a + b\n}\n`,
    },
    {
      name: "two files",
      files: [
        { path: "main.tease", source: `${lost}goto "room.tease"\n`.replaceAll("\n", "\r\n") },
        { path: "room.tease", source: commas },
      ],
    },
    // ("Write '2 seconds'" shows a part of the line)
    { name: "part", source: "wait 2seconds\nexit\n" },
    { name: "right", source: "exit\n" },
  ]);
  assert.deepEqual(lines, [
    `"brace": compiles once followed: main.tease, '}' below line 4`,
    `"lines": compiles once followed: main.tease, line 1; main.tease, line 2`,
    `"token": compiles once followed: main.tease, ',' at 1:86`,
    `"lost": compiles once followed: main.tease, '{' at 1:8`,
    `"spare": compiles once followed: main.tease, no '{' at 1:10`,
    `"above": compiles once followed: main.tease, '}' above line 3`,
    `"quoted": compiles once followed: main.tease, line 1`,
    `"two files": compiles once followed: main.tease, '}' below line 3; room.tease, line 1; room.tease, line 2`,
    `"part": nothing followed`,
    `"part": not followed: main.tease:1:7 error TSP033 A unit needs a space before it. Write '2 seconds'.`,
    `"right": no hint`,
    "10 cases: 8 compile once followed (0 beside an error not followed), 0 do not, 0 say another repair than the compiler's or name no place, 1 follow nothing, 1 show no hint; 1 errors and 0 warnings not followed",
  ]);
  assert.equal(status, 0);
});

test("probe --follow fails on a hint whose project does not compile once followed, on one that says another repair than the compiler's, and on one that names no line", (t) => {
  const tree = mkdtempSync(join(tmpdir(), "probe-follow-tree-"));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const src = join(tree, "dist/src");
  mkdirSync(src, { recursive: true });
  // (a build whose hint puts the `}` below line 2, where `card` is then out of reach, beside an error with no hint; for
  // `shifted` it knows its own repair, below line 1)
  writeFileSync(
    join(src, "compiler.js"),
    `const error = (code, line, message) =>
       ({ path: "main.tease", severity: "error", code, message, span: { start: { line, column: 0, offset: line } } });
     export const hint = error("TSP007", 0, "If so, close the '{' on line 1 with a '}' on a line of its own below line 2.");
     export const compileProject = ([{ source }]) => {
       const lines = source.split("\\n");
       const none = error("TSP001", 1, "Expected a statement.");
       return { plan: null, diagnostics: lines[2] === "}" ? [error("TSV002", 3, "Unknown variable 'card'.")] : [hint, none] };
     };\n`,
  );
  writeFileSync(
    join(src, "parser.js"),
    `import { hint } from "./compiler.js";
     export const parse = (source) =>
       source.startsWith("shifted")
         ? { repair: { source: source.replace("\\n", "\\n}\\n"), shown: new Map([[{ ...hint, message: "" }, hint]]) } }
         : {};\n`,
  );
  const body = "if big {\n  let card = 1\nsay card\n";
  const cases = [
    { name: "out of reach", source: body },
    { name: "shifted", source: `shifted ${body}` },
    { name: "one line", source: "if big { say card" },
  ];
  const answer = followed(t, cases, "--tree", tree);
  assert.deepEqual(answer.lines, [
    `"out of reach": DOES NOT COMPILE once followed: main.tease, '}' below line 2`,
    `"out of reach": not followed: main.tease:2:1 error TSP001 Expected a statement.`,
    `"out of reach": main.tease:4:1 error TSV002 Unknown variable 'card'.`,
    `"shifted": SAYS ANOTHER REPAIR than the compiler's: main.tease, '}' below line 2`,
    `"shifted": not followed: main.tease:2:1 error TSP001 Expected a statement.`,
    `"one line": NAMES NO LINE of its file: main.tease, '}' below line 2`,
    `"one line": not followed: main.tease:2:1 error TSP001 Expected a statement.`,
    "3 cases: 0 compile once followed (0 beside an error not followed), 1 do not, 2 say another repair than the compiler's or name no place, 0 follow nothing, 0 show no hint; 3 errors and 0 warnings not followed",
  ]);
  assert.equal(answer.status, 1);
  assert.equal(followed(t, cases, "--tree", tree, "--shard", "1/2").status, 1);
});

test("probe --follow puts the parts of a line that the messages of a case say where the case says, all of them together, names what it leaves, and writes the cases that then compile", (t) => {
  const four = 'say findImages(where: "level: 4").length\n';
  const advice = (from, to) => ({ says: "such as (.*)\\.$", from, to });
  const folder = mkdtempSync(join(tmpdir(), "probe-follow-into-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const into = join(folder, "into.json");
  const kept = { images: [{ path: "a.jpg", keywords: ["level: 4"] }], axes: { place: "where" } };
  const { status, lines } = followed(
    t,
    [
      { name: "one", source: `${four}exit\n`, advice: advice('"level: 4"', "({})"), ...kept },
      // (each advice is right alone, and the two do not go together)
      {
        name: "two",
        source: `${four}say findImages(where: "speed: 2").length\nexit\n`,
        advice: advice('"level: 4").length\nsay findImages(where: "speed: 2"', "{}"),
      },
      // (the advice for one is right, and the other error goes with the text that it replaces)
      {
        name: "beside",
        source: `${four}wait 2seconds\nexit\n`,
        advice: advice('"level: 4").length\nwait 2seconds', "{}).length"),
      },
      { name: "left", source: `${four}exit\n` },
      { name: "warned", source: 'say "a"\nexit\nsay "b"\n' },
      { name: "not said", source: 'say "a"\nexit\n', advice: advice('"a"', "{}") },
      { name: "no place", source: `${four}exit\n`, advice: advice('"level: 5"', "{}") },
      // (each two of the three lines are one place, and they overlap)
      {
        name: "overlap",
        source: `say "a"\nsay "a"\nsay "a"\n${four}exit\n`,
        advice: advice('say "a"\nsay "a"\n', "{}"),
      },
      // (the place is there only once the compiler's own repair is done)
      { name: "made", source: `let sizes = [1 2]\n${four}exit\n`, advice: advice("[1 ,2]", "{}") },
      { name: "no file", files: [], advice: { ...advice("a", "{}"), says: "(.*)" } },
    ],
    "--into",
    into,
  );
  assert.deepEqual(lines, [
    String.raw`"one": compiles once followed: main.tease, "(\"level\" == 4)" for "\"level: 4\""`,
    String.raw`"two": DOES NOT COMPILE once followed: main.tease, "\"level\" == 4, \"speed\" == 2" for "\"level: 4\").length\nsay findImages(where: \"speed: 2\""`,
    '"two": main.tease:1:37 error TSP019 A positional argument may not follow a named argument. Move it before the named arguments, or name it too.',
    '"two": main.tease:1:37 error TST001 findImages takes named arguments: where:, all:, none:, and any:.',
    String.raw`"beside": compiles once followed: main.tease, "\"level\" == 4).length" for "\"level: 4\").length\nwait 2seconds"`,
    `"beside": not followed: main.tease:2:7 error TSP033 A unit needs a space before it. Write '2 seconds'.`,
    '"left": nothing followed',
    `"left": not followed: main.tease:1:23 error TST001 Compare the tag's number instead, such as "level" == 4.`,
    '"warned": nothing followed',
    `"warned": not followed: main.tease:3:1 warning TSV065 This code never runs, because the 'exit' on line 2 always ends the session first. Remove it, or move it before the 'exit'.`,
    '"not said": SAYS NO SUCH ADVICE',
    String.raw`"no place": HAS NOT ONE PLACE FOR ADVICE, "\"level: 5\""`,
    `"no place": not followed: main.tease:1:23 error TST001 Compare the tag's number instead, such as "level" == 4.`,
    String.raw`"overlap": HAS NOT ONE PLACE FOR ADVICE, "say \"a\"\nsay \"a\"\n"`,
    `"overlap": not followed: main.tease:4:23 error TST001 Compare the tag's number instead, such as "level" == 4.`,
    `"made": HAS NOT ONE PLACE FOR ADVICE, "[1 ,2]": main.tease, ',' at 1:16`,
    `"made": not followed: main.tease:2:23 error TST001 Compare the tag's number instead, such as "level" == 4.`,
    '"no file": HAS NOT ONE PLACE FOR ADVICE, "a"',
    '"no file": not followed: main.tease:1:1 error TSC009 The project has no main.tease. Every session starts there.',
    "10 cases: 2 compile once followed (1 beside an error not followed), 1 do not, 5 say another repair than the compiler's or name no place, 2 follow nothing, 0 show no hint; 6 errors and 1 warnings not followed",
  ]);
  assert.equal(status, 1);
  const main = (where) => [
    { path: "main.tease", source: `say findImages(where: ${where}).length\nexit\n` },
  ];
  assert.deepEqual(JSON.parse(readFileSync(into, "utf8")), [
    { name: "one", files: main('("level" == 4)'), ...kept },
    { name: "beside", files: main('"level" == 4') },
  ]);
});
