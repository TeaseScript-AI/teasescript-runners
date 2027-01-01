// A crossing for `compiler-replay.mjs crossing`: a mistake in brackets, in the head of a block, above it or in the branch
// before it (#9049). Each by the form of the block, the statement around it and a second mistake in the block, below or
// above it, or none; each with the blocks' `{` on their line and on lines of their own.

/** What is missing at the end of a value, where its line ends or its next word starts. */
const lacksCloser = (wrong, behind) => ({
  code: "TSP017",
  at: wrong.length + /^[ )]?/u.exec(behind)[0].length,
});
/** A value or a line: wrong, right, its errors. */
const NUMBER = [
  ["max(1 2)", "max(1, 2)", { code: "TSP017", at: 6 }],
  ["max(1, )", "max(1, 0)", { code: "TSP012", at: 7 }],
  ["max(1, 2]", "max(1, 2)", { code: "TSP017", at: 8 }],
  ["(1 + 2", "(1 + 2)", lacksCloser],
  ["[max(1, 2, 3].length", "[max(1, 2), 3].length", { code: "TSP017", at: 12 }],
];
const CONDITION = [
  [
    '((askForm "Q?", yes: { y: 1 }).y > 0)',
    '((askForm "Q?", fields: { y: 1 }).y > 0)',
    // (at the option, and at the call, which needs its fields)
    [
      { code: "TSP032", at: 16 },
      { code: "TSP032", at: 2 },
    ],
  ],
  ["(true]", "(true)", { code: "TSP017", at: 5 }],
  ["(max(1 2) > 0)", "(max(1, 2) > 0)", { code: "TSP017", at: 7 }],
  ["(max(1, 2 > 0)", "(max(1, 2) > 0)", lacksCloser],
  ["({low: , high: 6}.low == 1)", "({low: 0, high: 6}.low == 1)", { code: "TSP012", at: 7 }],
  ["({low = 1, high: 6}.low == 1)", "({low: 1, high: 6}.low == 1)", { code: "TSP005", at: 6 }],
];
const LIST = [
  ["[1 2]", "[1, 2]", { code: "TSP017", at: 3 }],
  ["[1, 2", "[1, 2]", lacksCloser],
  ["[1, 2)", "[1, 2]", { code: "TSP017", at: 5 }],
  ["[max(1, ), 2]", "[max(1, 0), 2]", { code: "TSP012", at: 8 }],
];
const LINE = [
  ["let t = {low: , high: 6}", "let t = {low: 0, high: 6}", { code: "TSP012", at: 14 }],
  ["let t = {low = 1, high: 6}", "let t = {low: 1, high: 6}", { code: "TSP005", at: 13 }],
  ["let t = [1 2]", "let t = [1, 2]", { code: "TSP017", at: 11 }],
  ["let t = [1, 2)", "let t = [1, 2]", { code: "TSP017", at: 13 }],
  ["let t = [1, 2", "let t = [1, 2]", lacksCloser],
  [
    'let t = (askText "N?", nam: "x")',
    'let t = (askText "N?", hint: "x")',
    { code: "TSP032", at: 23 },
  ],
  [
    "let t = {\n  low: 1\n  high: 6\n}",
    "let t = {\n  low: 1,\n  high: 6\n}",
    { code: "TSP017", at: 18 },
  ],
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
/** A second mistake with its errors, which may depend on where it stands. */
const SECOND = {
  wait: { code: "TSP012", at: 4 },
  "let = 42": { code: "TSP013", at: 4 },
  say: { code: "TSP006", at: 3 },
  "score + 1": { code: "TSP016", at: 0 },
  goto: { code: "TSP039", at: 4 },
  "let v = [1 2]": { code: "TSP017", at: 11 },
  "f(1": { code: "TSP017", at: 3 },
  "let w = {a: }": { code: "TSP012", at: 12 },
  "a b": { code: "TSP001", at: 0 },
  "x =": (place, { noValue }) => noValue(place),
  "let o = {a: 1, b: 2": (place, { unclosed }) => unclosed(place),
  // (at the next word, or at the end of the line)
  'if (1 + 2 == 3<\n  say "y"\n}': ({ isOwnLine }) => ({ code: "TSP017", at: isOwnLine ? 14 : 15 }),
  "if true<\n  wait\n}": { code: "TSP012", at: 16 },
  "}": (place, { spare }) => spare(place, [{ code: "TSP001", at: 0 }]),
};

/** The errors `told` names, which may depend on the `place`. */
const at = (told, ...place) => (typeof told === "function" ? told(...place) : told);
/** Where the second mistake `second` stands in the script `whole`, at the `§`. */
const placeOf = (second, { around, where, brace, whole, right }) => ({
  around,
  isInBlock: around !== "file" || where === "inside",
  isOwnLine: brace === "\n{",
  length: second.length,
  behind: whole.slice(whole.indexOf("§") + 1).replace("@", () => right),
});

export default function* heads(mistake, errorsOf) {
  for (const [layout, brace] of [
    ["on its own line", "\n{"],
    ["on the line", " {"],
  ])
    for (const [form, [values, text]] of Object.entries(FORMS))
      for (const [around, wrap] of Object.entries(AROUND)) {
        if (form.includes("function") && around !== "file") continue;
        for (const [second, told] of Object.entries({ "": undefined, ...SECOND }))
          for (const where of second === "" ? ["alone"] : ["inside", "below", "above"]) {
            if (where === "inside" && !text.includes("#")) continue;
            for (const [wrong, right, named] of values) {
              // (above a `}` too many, a list or an object that is not closed is closed by it: one `}` for the closer)
              if (second === "}" && /^let t = (?:\[1, 2|\{.*[^}])$/u.test(wrong)) continue;
              const inside = text.replace("#", where === "inside" ? "§\n" : "");
              const laid = { below: `${inside}\n§`, above: `§\n${inside}` }[where] ?? inside;
              const whole = `${wrap.replace("%", () => laid)}\nexit\n`.replaceAll("<", brace);
              const first = mistake({
                right,
                wrong,
                told: at(named, wrong, whole.slice(whole.indexOf("@") + 1)),
              });
              const place = placeOf(second, { around, where, brace, whole, right });
              const errors = at(told, place, errorsOf);
              yield {
                group: `${layout}, ${second === "" ? "one mistake" : `two mistakes, the second ${where}`}`,
                name: `${form} in ${around}: ${wrong}${second === "" ? "" : `; ${where}: ${second}`}`,
                script: whole
                  .replace("@", () => first)
                  .replace("§", () =>
                    mistake({ right: "", wrong: second.replaceAll("<", brace), told: errors }),
                  ),
              };
            }
          }
      }
}
