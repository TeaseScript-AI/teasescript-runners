// A crossing for `compiler-replay.mjs crossing`: a bracket that is not closed on the last line of a block, or has a `}`
// typed for its closer, where the block has lost its `{` or has it (#9065). Each by the head of the block, the statement
// around it, the bracket, another mistake above, behind or below the block, or none, and the lines between. Its
// `told` counts the bracket's own error: at the bracket's line where the closer is forgotten, in the words "ends with …,
// not with '}'" where a `}` was typed.
const HEADS = {
  if: "if true",
  repeat: "repeat 2",
  for: "for x in [1, 2]",
  dict: 'for k, v in dict{ "a": 1 }',
  while: "while true",
  elseif: 'if false {\n  say "x"\n} else if true',
  button: 'showPermanentButton "Go"',
  function: "function g(a)",
  case: "switch 2 {\ncase 2",
};
const OPEN = {
  "say (2 + 3": ")",
  "let v = [1, 2": "]",
  "let v = max(1, 2": ")",
  "let v = set[1, 2": "]",
  "let v = [{ a: 1 }, { a: 2 }": "]",
  'say askText("Name?"': ")",
  "let v = [max(1, 2), 3": "]",
};
const AROUND = {
  file: "@\n",
  if: "if true {\n@\n}\n",
  else: 'if true {\n@\n} else {\n say "Bye"\n}\n',
  case: 'switch 1 {\n case 1 {\n@\n }\n default { say "q" }\n}\n',
  deep: 'if true {\nrepeat 2 {\n@\n}\nsay "between"\n}\n',
  function: "function f(a) {\n@\n}\nf(1)\n",
};
/** Another mistake: wrong, right. */
const OTHER = {
  wait: ["wait", "wait 1 s"],
  comma: ["let u = [3 4]", "let u = [3, 4]"],
  assign: ["let = 5", "let w = 5"],
  object: ["let o = { a: 1", "let o = { a: 1 }"],
  brace: ['if false {\n say "n"', 'if false {\n say "n"\n}'],
  option: ['let o = (askForm "Q", yep: { y: 1 })', 'let o = (askForm "Q", fields: { y: 1 })'],
};
const onLinesOfTheirOwn = (text) =>
  text.replace(/(?<!dict) \{\n/gu, "\n{\n").replace(/^(\s*)\} else/gmu, "$1}\nelse");
const isWrongCloser = ({ message }) => /ends with '.', not with '\}'/u.test(message);

export default function* brackets(mistake) {
  for (const [around, wrap] of Object.entries(AROUND))
    for (const [head, first] of Object.entries(HEADS)) {
      if (head === "function" && around !== "file") continue;
      // (a compile of these has an error of the checker, which #9065 left out: the loop never ends)
      if (head === "while" && around !== "function") continue;
      for (const isLost of [true, false])
        for (const [open, closer] of Object.entries(OPEN)) {
          // (and of these: `v` is declared twice)
          if (head === "dict" && open.startsWith("let v")) continue;
          for (const isTyped of [false, true])
            for (const [other, where] of [
              ["", "alone"],
              ...Object.keys(OTHER).flatMap((each) =>
                ["above", "behind", "at the end"].map((at) => [each, at]),
              ),
            ])
              for (const isOwnLine of [false, true])
                for (const gap of other === "" && !isOwnLine
                  ? ["\n", "\n\n", "\n// next\n"]
                  : ["\n"]) {
                  // `<` is the block's `{`, `>` the bracket's closer, `§` the other mistake
                  const block = `${first}<\n${where === "above" ? " §\n" : ""} say "Go"\n ${open}`;
                  const tail = isTyped ? `${gap}>\n}` : `>${gap}}`;
                  const ends = `${head === "case" ? "\n}" : ""}${where === "behind" ? "\n §" : ""}`;
                  const text =
                    wrap.replace("@", () => `${block}${tail}${ends}`) +
                    `${where === "at the end" ? "§\n" : ""}${head === "function" ? "g(1)\n" : ""}exit\n`;
                  const laid = isOwnLine ? onLinesOfTheirOwn(text) : text;
                  const brace = isOwnLine ? "\n{" : " {";
                  const lost = isLost ? mistake({ right: brace, wrong: "" }) : brace;
                  const said = isTyped
                    ? { wrong: "}", told: isWrongCloser }
                    : {
                        wrong: "",
                        told: ({ code, line, column, message }) =>
                          code === "TSP017" &&
                          line === 0 &&
                          column > 0 &&
                          !isWrongCloser({ message }),
                      };
                  const close = mistake({ right: closer, ...said });
                  const [wrong, right] = (OTHER[other] ?? []).map((line) =>
                    isOwnLine ? onLinesOfTheirOwn(line) : line,
                  );
                  const script = laid.replace("<", () => lost).replace(">", () => close);
                  yield {
                    group: `'{' ${isLost ? "lost" : "there"}, closer ${isTyped ? "typed as '}'" : "forgotten"}, ${where === "alone" ? "alone" : `another mistake ${where}`}`,
                    name: `${head} in ${around}: ${open}${other === "" ? "" : `; ${where}: ${other}`}${isOwnLine ? "; on its own line" : ""}${gap === "\n" ? "" : `; ${gap.trim() || "a blank line"} between`}`,
                    script:
                      other === "" ? script : script.replace("§", () => mistake({ right, wrong })),
                  };
                }
        }
    }
}
