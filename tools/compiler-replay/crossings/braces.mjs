// A crossing for `compiler-replay.mjs crossing`: the `{` of a block lost or doubled (#9052, #9062). Each form of a block, by
// what is wrong with its `{`, by the statement around it, by a second mistake in the block, below or above it, or none;
// each with the other blocks' `{` on their line and on lines of their own.

const S = `  say "a"\n#`;
/** `<` is the `{` that the mistake is about, `#` where a second mistake may stand in the block. */
const FORMS = {
  if: `if true<\n${S}}`,
  "if-else": `if true<\n${S}} else {\n  say "b"\n}`,
  "if-else-below": `if true<\n${S}}\nelse {\n  say "b"\n}`,
  "if-elseif-else": `if true<\n${S}} else if false {\n  say "b"\n} else {\n  say "c"\n}`,
  else: `if true {\n  say "b"\n} else<\n${S}}`,
  "else-below": `if true {\n  say "b"\n}\nelse<\n${S}}`,
  elseif: `if true {\n  say "b"\n} else if false<\n${S}}`,
  "elseif-else": `if true {\n  say "b"\n} else if false<\n${S}} else {\n  say "c"\n}`,
  while: `while true<\n${S}  break\n}`,
  repeat: `repeat 3<\n${S}}`,
  for: `for x in [1, 2]<\n${S}}`,
  "for-two": `for k, v in dict{ "a": 1 }<\n${S}}`,
  function: `function f<\n${S}}`,
  "function-args": `function f(a: integer, b)<\n${S}}`,
  "function-type": `function f(a): integer<\n${S}  return 1\n}`,
  switch: `switch 2<\ncase 1 {\n${S}}\ncase 2 {\n  say "b"\n}\n}`,
  "switch-default": `switch 2<\ndefault {\n${S}}\n}`,
  "switch-inline": `switch 2<\ncase 1 { say "a" }\ndefault { say "b" }\n}`,
  "case-first": `switch 2 {\ncase 1<\n${S}}\ncase 2 {\n  say "b"\n}\ndefault {\n  say "c"\n}\n}`,
  "case-middle": `switch 2 {\ncase 1 {\n  say "b"\n}\ncase 2, 3<\n${S}}\ncase 4 {\n  say "c"\n}\n}`,
  "case-last": `switch 2 {\ncase 1 {\n  say "b"\n}\ncase 2<\n${S}}\n}`,
  "case-is": `switch 2 {\ncase is integer<\n${S}}\ndefault {\n  say "c"\n}\n}`,
  "case-default": `switch 2 {\ncase 1<\n${S}}\ndefault {\n  say "c"\n}\n}`,
  default: `switch 2 {\ncase 1 {\n  say "b"\n}\ndefault<\n${S}}\n}`,
  button: `showPermanentButton "Go"<\n${S}}`,
  "button-option": `showPermanentButton "Go", persist: true<\n${S}}`,
  "button-value": `let b = showPermanentButton "Go"<\n${S}}`,
  speaker: `speaker bo<\n  name: "Bo"\n}`,
  "speaker-two": `speaker bo<\n  name: "Bo"\n  color: "red"\n}`,
  media: `playAudio "a.mp3"<\nat 5 s {\n${S}}\n}`,
  "media-two": `playVideo "a.mp4"<\nat 5 s {\n${S}}\nfinish {\n  say "b"\n}\n}`,
  "media-value": `let m = playAudio async "a.mp3"<\nbeforeEnd 5 s {\n${S}}\n}`,
  cue: `playAudio "a.mp3" {\nat 5 s<\n${S}}\n}`,
  "cue-second": `playAudio "a.mp3" {\nat 5 s {\n  say "b"\n}\nfinish<\n${S}}\n}`,
  "cue-first": `playAudio "a.mp3" {\nbeforeEnd 5 s<\n${S}}\nfinish {\n  say "b"\n}\n}`,
  // the head over several lines, with a comment, and a block that holds more than a line
  "head-comment": `if true< // why\n${S}}`,
  "head-lines": `if true and\n  true<\n${S}}`,
  "head-ask": `if askChoice "Ready?"<\n${S}}`,
  "head-group": `if (1 + 2) == 3<\n${S}}`,
  "head-list": `for x in [\n  1,\n  2\n]<\n${S}}`,
  "body-assign": `let score = 0\nif true<\n  score = 1\n#}`,
  "body-ask": `if true<\n  let answer = askText "Name?"\n#}`,
  "body-list": `if true<\n  let v = [\n    1,\n    2\n  ]\n#}`,
  "body-if": `if true<\n  if false {\n    say "b"\n  } else {\n    say "c"\n  }\n#}`,
  "body-switch": `if true<\n  switch 2 {\n  case 1 { say "b" }\n  default { say "c" }\n  }\n#}`,
  "body-object": `if true<\n  let v = { a: 1 }\n#}`,
  "body-button": `if true<\n  showPermanentButton "x" {\n    say "b"\n  }\n#}`,
  "body-timer": `if true<\n  timer 5 s {\n    say "b"\n  }\n#}`,
  "body-call": `function g(a) { say a }\nif true<\n  g(1)\n#}`,
  "body-inline": `if true<\n  if false { say "b" }\n#}`,
  "one-line": `if true< say "a" }`,
  "one-line-else": `if true { say "a" } else< say "b" }`,
  "one-line-else-later": `if true< say "a" } else { say "b" }`,
  "one-line-case": `switch 2 {\ncase 1< say "a" }\ndefault { say "b" }\n}`,
  // a speaker, a sound and a cue-like line in a case: where the switch ends too early, the parser skips them
  "in-case-speaker": `switch 2 {\ncase 1<\n  if true { say "x" }\n  speaker player\n${S}  say "y"\n}\ncase 2 {\n  say "b"\n}\n}`,
  "in-case-media": `switch 2 {\ncase 1<\n  if true { say "x" }\n  playAudio "a.mp3" {\n    at 5 s {\n      say "y"\n    }\n  }\n${S}}\ncase 2 {\n  say "b"\n}\n}`,
  "in-case-setter-last": `switch 2 {\ncase 1 {\n  say "x"\n}\ncase 2<\n  speaker player\n${S}  wait 5 s\n}\n}`,
  "empty-case": `switch 1 {\ncase 1<}\ndefault { exit }\n}`,
  "empty-default": `switch 1 {\ncase 1 { exit }\ndefault<}\n}`,
  "empty-if": `if true<}`,
  "empty-if-else": `if true<} else { exit }`,
  "cue-two-lines": `playAudio "a.mp3" {\nat 1 s +\n  2 s<\n${S}}\n}`,
  "cue-on-line": `playAudio "a.mp3" { finish<\n${S}}\n}`,
  "cue-inline": `playVideo "a.mp4" {\nfinish< say "a" }\n}`,
  "media-on-line": `playAudio "a.mp3"< at 5 s {\n${S}}\n}`,
  // blocks that need another form of what follows
  "cue-empty": `playAudio "a.mp3" {\nfinish<}\n}`,
  "cue-empty-first": `playVideo "a.mp4" {\nat 5 s<}\nfinish { exit }\n}`,
  "cue-paren-first": `playAudio "a.mp3" {\nat (1 s + 2 s)<\n${S}}\nfinish {\n  say "b"\n}\n}`,
  "cue-paren-later": `playAudio "a.mp3" {\nat 1 s {\n  say "b"\n}\nat (1 s +\n  2 s)<\n${S}}\n}`,
  "button-empty": `showPermanentButton "Hi"<}`,
  "while-empty": `while false<}`,
  "for-empty": `for x in [1, 2]<}`,
  "function-empty": `function f<}`,
  "body-object-lines": `if true<\n  let v = {\n    a: 1,\n    b: 2\n  }\n#}`,
  "body-object-else": `if true<\n  let v = {\n    a: 1\n  }\n#} else {\n  say "b"\n}`,
  "body-dict-lines": `repeat 2<\n  let v = dict{\n    "a": 1,\n    "b": 2\n  }\n#}`,
  "head-object": `if { a: 1 }.a == 1<\n${S}}`,
  "head-dict": `for k, v in dict{\n  "a": 1\n}<\n${S}}`,
  "case-object": `switch 2 {\ncase 1<\n  let v = {\n    a: 1\n  }\n#}\ndefault {\n  say "c"\n}\n}`,
  timer: `timer 5 s {\n${S}}\nif true<\n  say "z"\n}`,
};
const AROUND = {
  file: "@",
  if: "if true {\n@\n}",
  else: 'if false {\n  say "p"\n} else {\n@\n}',
  function: "function outer {\n@\n}",
  repeat: "repeat 2 {\n@\n}",
  case: 'switch 1 {\ncase 1 {\n@\n}\ndefault {\n  say "q"\n}\n}',
  deep: "if true {\nrepeat 2 {\n@\n}\n}",
};
/**
 * A second mistake with its errors, which may depend on where it stands: a line of its own, or a block whose own brace is
 * lost or doubled at `~`, the error of which `secondOf` names.
 */
const SECOND = {
  wait: { code: "TSP012", at: 4 },
  "let = 42": { code: "TSP013", at: 4 },
  say: { code: "TSP006", at: 3 },
  "score + 1": { code: "TSP016", at: 0 },
  goto: { code: "TSP039", at: 4 },
  "let v = [1 2]": { code: "TSP017", at: 11 },
  "let v = [1, 2": { code: "TSP017", at: 13 },
  "f(1": { code: "TSP017", at: 3 },
  "let w = {a: }": { code: "TSP012", at: 12 },
  "a b": { code: "TSP001", at: 0 },
  "x =": (place, { noValue }) => noValue(place),
  'let q = (askText "A", nam: 1)': { code: "TSP032", at: 22 },
  'let o = {name: "Bo"': (place, { unclosed }) => unclosed(place),
  "let o = {a: 1, b: 2": (place, { unclosed }) => unclosed(place),
  "let k = max(1, 2": { code: "TSP017", at: 16 },
  'if true~\n  say "y"\n}': undefined,
  'if true {~{\n  say "y"\n}': undefined,
  "}": (place, { spare }) => spare(place, [{ code: "TSP001", at: 0 }]),
};
/** More of them, not played with every form in #9052. */
const MORE = {
  "let x = {{\n  a: 1,\n  b: 2\n}": ({ isInBlock }) => [
    { code: "TSP004", at: 9 },
    { code: "TSP001", at: 21 },
    ...(isInBlock
      ? []
      : [
          { code: "TSP017", at: 17 },
          { code: "TSP001", at: 26 },
        ]),
  ],
  "let x = {{ a: 1, b: 2 }": (place, { spare }) => [
    { code: "TSP004", at: 9 },
    { code: "TSP017", at: 15 },
    ...spare(place, []),
  ],
  'let d = dict{{ "a": 1 }': { code: "TSP004", at: 13 },
  'let d = dict{ "a": 1 }}': (place, { spare }) => spare(place, [{ code: "TSP002", at: 22 }]),
  "let x = { a: 1 }}": (place, { spare }) => spare(place, [{ code: "TSP002", at: 16 }]),
  "let v = [1, 2]]": { code: "TSP002", at: 14 },
  "let v = [1, 2)": { code: "TSP017", at: 13 },
  "f(1]": { code: "TSP017", at: 3 },
  "let x = {\n  a: 1\n  b: 2\n}": { code: "TSP017", at: 16 },
  "let v = [\n  1 2,\n  3\n]": { code: "TSP017", at: 14 },
  // (at the next word, or at the end of the line)
  'if (1 + 2 == 3 {\n  say "y"\n}': ({ isOwnLine }) => ({
    code: "TSP017",
    at: isOwnLine ? 14 : 15,
  }),
  'if true } {\n  say "y"\n}': { code: "TSP018", at: 7 },
  'for k, v in dict{ "a": 1 }} {\n  say k\n}': { code: "TSP018", at: 26 },
  'if 1 = 1 {\n  say "y"\n}': { code: "TSP018", at: 5 },
  'showPermanentButton "Hi" {{ }': { code: "TSP001", at: 26 },
};
/** What stands in place of ` {`. */
const LOST = { lost: "", "lost above a blank line": "\n" };
const DOUBLED = {
  "{{": " {{",
  "{ {": " { {",
  "{ and { below": " {\n{",
  "{ and {, each below": "\n{\n{",
};
const onLinesOfTheirOwn = (text) =>
  text.replace(
    /^(§?\s*(?:\} )?(?:if|else|switch|case|default|while|repeat|for|function)\b[^\n{]*?) \{(?=\n| )/gmu,
    "$1\n{",
  );

export default function* braces(mistake, errorsOf) {
  for (const [layout, laid] of [
    ["on the line", (text) => text],
    ["on its own line", onLinesOfTheirOwn],
  ])
    for (const [form, text] of Object.entries(FORMS))
      for (const [around, wrap] of Object.entries(AROUND)) {
        if (around !== "file" && /^(?:function|speaker|body-call)/u.test(form)) continue;
        for (const [second, told] of Object.entries({ "": undefined, ...SECOND, ...MORE }))
          for (const where of second === "" ? ["alone"] : ["inside", "below", "above"]) {
            if (where === "inside" && !text.includes("#")) continue;
            // (`§`: the second mistake, put in once the lines are laid out)
            const inside = text.replace("#", where === "inside" ? "§\n" : "");
            const with2 = { alone: inside, inside, below: `${inside}\n§`, above: `§\n${inside}` }[
              where
            ];
            const whole = laid(`${wrap.replace("@", () => with2)}\nexit\n`);
            const place = {
              around,
              isInBlock: around !== "file" || where === "inside",
              isOwnLine: laid === onLinesOfTheirOwn,
              length: second.length,
              behind: whole.slice(whole.indexOf("§") + 1).replace("<", " {"),
            };
            const errors = typeof told === "function" ? told(place, errorsOf) : told;
            for (const [kind, wrong] of Object.entries({ ...LOST, ...DOUBLED })) {
              const isLost = Object.hasOwn(LOST, kind);
              // (these blocks take no `{` on a line of its own)
              if (wrong === "\n{\n{" && /^(?:button|speaker|media|cue|timer)/u.test(form)) continue;
              const first = mistake({
                right: " {",
                wrong,
                told: ({ at }) => at === (isLost ? 0 : wrong.lastIndexOf("{")),
              });
              yield {
                group: `${layout}, ${isLost ? "lost" : "doubled"}, ${second === "" ? "one mistake" : "two mistakes"}`,
                name: `${form} in ${around}: ${kind}${second === "" ? "" : `; ${where}: ${second}`}`,
                script: whole
                  .replace("<", () => first)
                  .replace("§", () => secondOf(mistake, laid(second), errors)),
              };
            }
          }
      }
}

function secondOf(mistake, text, told) {
  const isDoubled = text.includes("~{");
  if (!isDoubled && !text.includes("~")) return mistake({ right: "", wrong: text, told });
  const brace = isDoubled
    ? { right: "", wrong: "{", told: { code: "TSP001", at: 0 } }
    : { right: " {", wrong: "", told: { code: "TSP018", at: 0 } };
  return text.replace(isDoubled ? "~{" : "~", () => mistake(brace));
}
