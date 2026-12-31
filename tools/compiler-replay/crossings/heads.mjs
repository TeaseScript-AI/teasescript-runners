// A crossing for `compiler-replay.mjs crossing`: a mistake in brackets, in the head of a block, above it or in the branch
// before it (#9049). Each by the form of the block, the statement around it and a second mistake in the block, below or
// above it, or none; each with the blocks' `{` on their line and on lines of their own.

/** A value or a line: wrong, right. */
const NUMBER = [
  ["max(1 2)", "max(1, 2)"],
  ["max(1, )", "max(1, 0)"],
  ["max(1, 2]", "max(1, 2)"],
  ["(1 + 2", "(1 + 2)"],
  ["[max(1, 2, 3].length", "[max(1, 2), 3].length"],
];
const CONDITION = [
  ['((askForm "Q?", yes: { y: 1 }).y > 0)', '((askForm "Q?", fields: { y: 1 }).y > 0)'],
  ["(true]", "(true)"],
  ["(max(1 2) > 0)", "(max(1, 2) > 0)"],
  ["(max(1, 2 > 0)", "(max(1, 2) > 0)"],
  ["({low: , high: 6}.low == 1)", "({low: 0, high: 6}.low == 1)"],
  ["({low = 1, high: 6}.low == 1)", "({low: 1, high: 6}.low == 1)"],
];
const LIST = [
  ["[1 2]", "[1, 2]"],
  ["[1, 2", "[1, 2]"],
  ["[1, 2)", "[1, 2]"],
  ["[max(1, ), 2]", "[max(1, 0), 2]"],
];
const LINE = [
  ["let t = {low: , high: 6}", "let t = {low: 0, high: 6}"],
  ["let t = {low = 1, high: 6}", "let t = {low: 1, high: 6}"],
  ["let t = [1 2]", "let t = [1, 2]"],
  ["let t = [1, 2)", "let t = [1, 2]"],
  ["let t = [1, 2", "let t = [1, 2]"],
  ['let t = (askText "N?", nam: "x")', 'let t = (askText "N?", hint: "x")'],
  ["let t = {\n  low: 1\n  high: 6\n}", "let t = {\n  low: 1,\n  high: 6\n}"],
];
const S = '  say "a"\n#';
/** `<` is the `{` of a block, `#` where a second mistake may stand in it, `@` the value or line with the mistake. */
const FORMS = {
  if: [CONDITION, `if @<\n${S}}`],
  "if-else": [CONDITION, `if @<\n${S}}\nelse<\n  say "b"\n}`],
  "if-elseif": [CONDITION, `if false<\n  say "b"\n}\nelse if @<\n${S}}\nelse<\n  say "c"\n}`],
  "if-first-of-three": [
    CONDITION,
    `if @<\n${S}}\nelse if false<\n  say "b"\n}\nelse<\n  say "c"\n}`,
  ],
  while: [CONDITION, `while @<\n${S}  break\n}`],
  repeat: [NUMBER, `repeat @<\n${S}}`],
  for: [LIST, `for x in @<\n${S}}`],
  switch: [NUMBER, `switch @<\ncase 1<\n${S}}\ndefault<\n  say "b"\n}\n}`],
  case: [NUMBER, `switch 2<\ncase @<\n${S}}\ncase 7<\n  say "b"\n}\ndefault<\n  say "c"\n}\n}`],
  "case-last": [NUMBER, `switch 2<\ncase 7<\n  say "b"\n}\ncase @<\n${S}}\n}`],
  "function-default": [NUMBER, `function f(a = @)<\n${S}}`],
  "body-if": [CONDITION, 'if @<\n  if true<\n    say "b"\n  }\n  else<\n    say "c"\n  }\n#}'],
  "body-object": [CONDITION, "if @<\n  let v = { a: 1 }\n#}"],
  "body-assign": [CONDITION, "let score = 0\nif @<\n  score = 1\n#}"],
  "body-call": [CONDITION, 'if @<\n  play("a")\n#}'],
  "body-ask": [CONDITION, 'if @<\n  showButton "Go"\n#}'],
  "body-comment": [CONDITION, `if @<\n  // a note\n${S}}`],
  "body-empty": [CONDITION, "if @<\n#}"],
  "body-inline": [CONDITION, 'if @\n{ say "a" }'],
  "blank-line": [CONDITION, `if @\n\n<\n${S}}`],
  "above-if": [LINE, `@\nif true<\n${S}}`],
  "above-else": [LINE, `@\nif true<\n  say "b"\n}\nelse<\n${S}}`],
  "above-switch": [LINE, `@\nswitch 2<\ncase 1<\n${S}}\ndefault<\n  say "b"\n}\n}`],
  "above-while": [LINE, `@\nwhile false<\n${S}}`],
  "above-for": [LINE, `@\nfor x in [1, 2]<\n${S}}`],
  "above-function": [LINE, `@\nfunction g<\n${S}}`],
  "branch-if-else": [LINE, 'if true<\n  @\n#}\nelse<\n  say "b"\n}'],
  "branch-elseif-else": [
    LINE,
    'if true<\n  @\n#}\nelse if false<\n  say "b"\n}\nelse<\n  say "c"\n}',
  ],
  "branch-case": [
    LINE,
    'switch 2<\ncase 1<\n  @\n#}\ncase 2<\n  say "b"\n}\ndefault<\n  say "c"\n}\n}',
  ],
  "branch-default": [LINE, 'switch 2<\ncase 1<\n  @\n#}\ndefault<\n  say "b"\n}\n}'],
  "above-nested": [LINE, 'repeat 2<\n  @\n  if true<\n    say "b"\n  }\n#}'],
  "below-block": [LINE, `if true<\n${S}}\n@\nif false<\n  say "b"\n}`],
};
const AROUND = {
  file: "%",
  if: "if true<\n%\n}",
  else: 'if false<\n  say "p"\n}\nelse<\n%\n}',
  function: "function outer<\n%\n}",
  repeat: "repeat 2<\n%\n}",
  case: 'switch 1<\ncase 1<\n%\n}\ndefault<\n  say "q"\n}\n}',
  deep: "if true<\nrepeat 2<\n%\n}\n}",
};
const SECOND = [
  "wait",
  "let = 42",
  "say",
  "score + 1",
  "goto",
  "let v = [1 2]",
  "f(1",
  "let w = {a: }",
  "a b",
  "x =",
  "let o = {a: 1, b: 2",
  'if (1 + 2 == 3<\n  say "y"\n}',
  "if true<\n  wait\n}",
  "}",
];

export default function* heads(mistake) {
  for (const [layout, brace] of [
    ["on its own line", "\n{"],
    ["on the line", " {"],
  ])
    for (const [form, [values, text]] of Object.entries(FORMS))
      for (const [around, wrap] of Object.entries(AROUND)) {
        if (form.includes("function") && around !== "file") continue;
        for (const second of ["", ...SECOND])
          for (const where of second === "" ? ["alone"] : ["inside", "below", "above"]) {
            if (where === "inside" && !text.includes("#")) continue;
            for (const [wrong, right] of values) {
              // (above a `}` too many, a list or an object that is not closed is closed by it: one `}` for the closer)
              if (second === "}" && /^let t = (?:\[1, 2|\{.*[^}])$/u.test(wrong)) continue;
              const inside = text.replace("#", where === "inside" ? "§\n" : "");
              const laid = { below: `${inside}\n§`, above: `§\n${inside}` }[where] ?? inside;
              const whole = `${wrap.replace("%", () => laid)}\nexit\n`.replaceAll("<", brace);
              const first = mistake({
                right,
                wrong,
                // (in the value, or at the end of its line, where a closer is missing)
                told: ({ at }) => at >= -1 && at <= wrong.length + 1,
              });
              yield {
                group: `${layout}, ${second === "" ? "one mistake" : `two mistakes, the second ${where}`}`,
                name: `${form} in ${around}: ${wrong}${second === "" ? "" : `; ${where}: ${second}`}`,
                script: whole
                  .replace("@", () => first)
                  .replace("§", () => mistake({ right: "", wrong: second.replaceAll("<", brace) })),
              };
            }
          }
      }
}
