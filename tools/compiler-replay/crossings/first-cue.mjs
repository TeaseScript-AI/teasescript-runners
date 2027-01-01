// A crossing for `compiler-replay.mjs crossing`: the `{` lost of the first cue of a sound or video, whose position then can
// read as a call (#9055). Each by the head of the play block, the cue, its body, the cues below it and the statement around
// the block, alone and, for a part of them, with another mistake above, in the body, in the next cue or below. Beside them
// the same blocks as ordinary ones, whose first line is a call and is right: those have to stay as they are.
const HEADS = {
  audio: 'playAudio "a.mp3" {',
  video: 'playVideo "a.mp4" {',
  named: 'playAudio(file: "a.mp3") {',
  async: 'playAudio async "a.mp3" {',
  handle: 'let m = playAudio async "a.mp3" {',
};
const CUES = {
  at: "at (1 s + 2 s)",
  one: "at (1 s)",
  end: "beforeEnd (2 s)",
  lines: "at (1 s\n    + 2 s)",
  name: "at (pos)",
  tail: "at (1 s) + 2 s",
  plain: "at 1 s",
  word: "finish",
  sum: "at (1 s) +\n    2 s",
};
const BODIES = {
  say: 'say "Hi"',
  two: 'say "Hi"\n    say "Ho"',
  block: 'if pos > 1 s {\n      say "Hi"\n    }\n    say "Ho"',
  call: "at (3 s)",
  empty: "",
  note: 'say "Hi" // then',
  inner: 'playAudio "b.mp3" {\n      at (1 s) { say "In" }\n      finish { say "Out" }\n    }',
};
const NEXT = {
  finish: "finish { exit }",
  plain: 'at 5 s { say "B" }',
  group: 'beforeEnd (2 s) { say "B" }',
  groups: 'at (5 s) { say "B" }\n  beforeEnd (2 s) { say "C" }',
  three:
    'at (5 s) { say "B" }\n  at (6 s) { say "C" }\n  beforeEnd (2 s) { say "D" }\n  finish { exit }',
  lines: 'at (5 s\n    + 1 s) {\n    say "B"\n  }',
  tail: 'at (5 s) + 1 s { say "B" }',
  full: 'at (5 s) {\n    say "B"\n    say "C"\n  }\n  finish {\n    exit\n  }',
};
const indented = (text, by = "  ") => text.replaceAll("\n", `\n${by}`);
const AROUND = {
  file: (block) => block,
  function: (block) => `function play {\n  ${indented(block)}\n}\nplay()`,
  if: (block) => `if pos > 1 s {\n  ${indented(block)}\n}`,
  else: (block) => `if pos > 1 s {\n  say "no"\n} else {\n  ${indented(block)}\n}`,
  case: (block) =>
    `switch 1 {\n  case 1 {\n    ${indented(block, "    ")}\n  }\n  default { say "q" }\n}`,
  timer: (block) => `timer async 1 s {\n  ${indented(block)}\n}`,
};
/** Another mistake: a line of its own, or the brace of a block at `~`. */
const OTHER = {
  comma: "let v = [1 2]",
  equals: "let o = { a = 1 }",
  name: "let = 5",
  closer: "let v = max(1, 2",
  kind: "let v = [1, 2)",
  lost: 'if pos > 1 s~\n  say "x"\n}',
  doubled: 'if pos > 1 s {~\n  say "x"\n}',
  spare: 'say "x" }',
  text: 'say "x',
};
/** The errors of each of these, but for the `}` of `spare`. */
const TOLD = {
  comma: { code: "TSP017", at: 11 },
  equals: { code: "TSP005", at: 12 },
  name: { code: "TSP013", at: 4 },
  closer: { code: "TSP017", at: 16 },
  kind: { code: "TSP017", at: 13 },
  lost: { code: "TSP018", at: 0 },
  doubled: { code: "TSP001", at: 0 },
  text: { code: "TSL003", at: 4 },
};
/** What stands below a play block that begins with a call; `~` is before a mistake. */
const BELOW = {
  nothing: "",
  call: "\nat (3 s)",
  end: "\nbeforeEnd (2 s)",
  finish: "\nfinish()",
  bare: "\n~finish",
  say: '\nsay "z"',
  brace: "\n~}",
  callBrace: "\nat (3 s)\n~}",
  cue: "\n~finish { exit }",
  grouped: '\n~at (5 s) { say "z" }',
  object: "\nlet at = { at: 1 }",
  index: "\n~at [1]",
};
/** The error of each mistake there, where no block is open around it. */
const TOLD_BELOW = {
  bare: { code: "TSP001", at: 0 },
  brace: { code: "TSP001", at: 0 },
  callBrace: { code: "TSP001", at: 0 },
  cue: { code: "TSP001", at: 0 },
  grouped: { code: "TSP002", at: 9 },
  index: { code: "TSP016", at: 0 },
};
const CALLS = ["at (3 s)", "at(3 s)", "beforeEnd (2 s)", "finish()", "at (1 s\n    + 2 s)"];
const BLOCKS = [
  ...Object.values(HEADS),
  "timer async 1 s {",
  "if pos > 1 s {",
  "repeat 2 {",
  "function f {",
];

const whole = (block) => `let pos = 4 s\n${block}\nexit\n`;
/** What stands behind a play block in the script, which `text` follows there. */
const behindBlock = (wrap, text = "") => whole(wrap(`‹${text}`)).split("‹")[1];

/** The errors of the `}` too many of `spare`, `where` a second mistake stands in or beside a play block. */
const toldOfSpare = (where, around, wrap, spare) =>
  spare(
    {
      around,
      isInBlock: around !== "file" || where.startsWith("in "),
      behind: `}${behindBlock(wrap)}`,
    },
    [{ code: "TSP002", at: 8 }],
  );

/** The same in a block that begins with a call, above the `lines` of `BELOW`. */
function toldOfSpareAbove(lines, around, wrap, spare) {
  const rest = behindBlock(wrap, lines.replace("~", ""));
  if (around === "file") return [{ code: "TSP001", rest: `}${rest}` }];
  const errors = spare({ around, isInBlock: true, behind: rest });
  // (a right line below then stands in the `switch` itself)
  return around === "case" && /^\n[^~]/u.test(lines)
    ? [...errors, { code: "TSP038", rest: rest.trimStart() }]
    : errors;
}

/** The errors of the mistake `below` the block, which a `}` too many in it `isClosed`, and the statement around it. */
function toldBelow(below, { around, isClosed, behind }, spare) {
  const isBrace = below === "brace" || below === "callBrace";
  if (isClosed && around === "case")
    return isBrace ? { code: "TSP001", rest: behind.trimStart() } : { code: "TSP038", at: 0 };
  const own = TOLD_BELOW[below];
  const place = { around, isInBlock: around !== "file" && !isClosed, behind };
  if (isBrace) return spare(place, [own]);
  // (the `}` of a cue that no play block holds is one too many)
  return below === "cue" || below === "grouped" ? [own, ...spare(place, [])] : own;
}

export default function* firstCue(mistake, { spare }) {
  const otherOf = (name, by, behind, spareTold) => {
    const text = indented(OTHER[name], by);
    const told = { ...TOLD, spare: spareTold }[name];
    if (name === "lost" || name === "doubled") {
      const [right, wrong] = name === "lost" ? [" {", ""] : ["", "{"];
      return `${text.replace("~", () => mistake({ right, wrong, told }))}${behind}`;
    }
    return `${mistake({ right: "", wrong: text, told })}${behind}`;
  };
  for (const [head, open] of Object.entries(HEADS))
    for (const [cue, position] of Object.entries(CUES))
      for (const [body, inside] of Object.entries(BODIES))
        for (const [next, below] of Object.entries(NEXT)) {
          if (cue === "word" && below.includes("finish")) continue;
          const isCrossed =
            ["at", "end", "plain"].includes(cue) &&
            ["say", "block"].includes(body) &&
            ["audio", "named"].includes(head);
          for (const [around, wrap] of Object.entries(AROUND))
            for (const [other, where] of [
              [undefined, "alone"],
              ...(isCrossed ? Object.keys(OTHER) : []).flatMap((each) =>
                ["above", "in the body", "in the next cue", "below"].map((at) => [each, at]),
              ),
            ]) {
              const spareTold = toldOfSpare(where, around, wrap, spare);
              const put = (at, by, behind) =>
                at === where ? otherOf(other, by, behind, spareTold) : "";
              const lost = mistake({
                right: " {",
                wrong: "",
                // (where the `{` belongs, or, as `first-cue.ts` tells it, on the line of the cue's word)
                told: ({ code, message, at, line }) =>
                  code === "TSP018" &&
                  (at === 0 ||
                    (line === 1 - position.split("\n").length &&
                      /^If '\w+' starts a cue/u.test(message))),
              });
              const second = put("in the next cue", "    ", "\n    ");
              const nextCue =
                second === "" ? below : below.replace(/ \{[ \n]/u, () => ` {\n    ${second}`);
              const block =
                `${put("above", "", "\n")}${open}\n  ${position}${lost}` +
                `\n    ${put("in the body", "    ", "\n    ")}${inside}\n  }\n  ${nextCue}\n}` +
                (where === "below" ? `\n${put("below", "", "")}` : "");
              yield {
                group: where === "alone" ? "lost, alone" : `lost, another mistake ${where}`,
                name: `${head}, ${cue}, ${body}, ${next} in ${around}${other === undefined ? "" : `; ${where}: ${other}`}`,
                script: whole(wrap(block)),
              };
            }
        }
  for (const open of BLOCKS)
    for (const call of CALLS)
      for (const [body, inside] of Object.entries(BODIES))
        for (const [below, lines] of Object.entries(BELOW))
          for (const [around, wrap] of Object.entries(AROUND))
            for (const other of [undefined, ...Object.keys(OTHER)]) {
              const [behind, wrong] = lines.split("~");
              const spareTold = toldOfSpareAbove(lines, around, wrap, spare);
              const second =
                other === undefined ? "" : `\n  ${otherOf(other, "  ", "", spareTold)}`;
              const place = { around, isClosed: other === "spare", behind: behindBlock(wrap) };
              const third =
                wrong === undefined
                  ? ""
                  : mistake({ right: "", wrong, told: toldBelow(below, place, spare) });
              yield {
                group: `a call, ${below === "cue" || below === "grouped" ? "a cue" : "no cue"} below`,
                name: `${open} ${call}, ${body}, below ${below} in ${around}${other === undefined ? "" : `; ${other}`}`,
                script: whole(wrap(`${open}\n  ${call}\n  ${inside}${second}\n}${behind}${third}`)),
              };
            }
}
