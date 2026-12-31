// A crossing for `compiler-replay.mjs crossing`: one mistake in brackets, in the head or in the branch of an `if` or a
// `switch`, before every clause of it (#9049): each by the clauses below, how they are laid out, the statement around it
// and a broken line in the branch, or none; each with the blocks' `{` on their line and on lines of their own.

/** A value or a line: before the mistake, wrong, right, behind it. The last of each list is right. */
const CONDITION = [
  ["(true", "]", ")", ""],
  ['((askForm "Q?", ', "yes", "fields", ": { y: 1 }).y > 0)"],
  ["(max(1, ", "", "0", ") > 0)"],
  ["(max(1, 2", "", ")", " > 0)"],
  ["true"],
];
const LINE = [
  ["let t = {low: ", "", "0", ", high: 6}"],
  ["let t = {low: ", "", "0", ", high: 6\n}"],
  ["let t = [1, 2", ")", "]", ""],
  ['let t = (askText "N?", ', "nam", "hint", ': "x")'],
  ["let t = [max(1, 2", "", ")", ", 3]"],
  ["let t = max(1,\n", "", "2", ")"],
  ['say "a"'],
];
const SUBJECT = [
  ["(max(1, 2)", "]", ")", ""],
  ["(max(1, ", "", "0", "))"],
  ["(max(1, 2", "", ")", ")"],
  ["2"],
];
/** A broken line, or none. */
const BROKEN = ["", "\nwait", "\nlet = 42", "\nsay", "\nscore + 1", "\ngoto"];
/** What stands before a clause, at `@`. */
const JOINS = ["\n", " ", "\n\n", "\n// a comment\n"];
const ELSES = [
  "",
  "@else { exit }",
  '@else {\n say "n"\n}',
  "@else if false { exit }",
  '@else if false {\n say "n"\n}@else {\n exit\n}',
  "@else {\n wait~\n}",
];
const CASES = [
  "",
  "@case 3 { exit }",
  '@case 3 {\n say "n"\n}',
  "@default { exit }",
  '@default {\n say "n"\n}',
  "@case 3 {\n exit\n}@default {\n exit\n}",
  "@default {\n wait~\n}",
];
const AROUND = ["@", "if true {\n@\n}", 'repeat 2 {\n@\n}\nsay "z"'];

export default function* clauses(mistake) {
  const put = ([before, wrong, right, behind]) =>
    wrong === undefined
      ? before
      : `${before}${mistake({ right, wrong, told: ({ line }) => line === 0 })}${behind}`;
  for (const [layout, laid] of [
    ["on the line", (text) => text],
    ["on its own line", (text) => text.replace(/ \{(?=\n| exit)/gu, "\n{")],
  ])
    for (const wrap of AROUND)
      for (const broken of BROKEN)
        for (const join of JOINS)
          for (const [heads, tails, write] of [
            [CONDITION, ELSES, (head, body, tail) => `if ${head} {\n${body}\n}${tail}`],
            [
              SUBJECT,
              CASES,
              (head, body, tail) => `switch ${head} {\ncase 2 {\n${body}\n}${tail}\n}`,
            ],
          ])
            for (const head of heads)
              for (const line of LINE) {
                // (one of the two has the mistake)
                if ((head.length === 1) === (line.length === 1)) continue;
                for (const tail of tails) {
                  const whole = write("‹", `›§`, tail.replaceAll("@", join));
                  yield {
                    group: layout,
                    name: `${head.join("|")} above ${line.join("|")}; ${broken.trim()}; ${tail}`,
                    script: laid(`${wrap.replace("@", () => whole)}\nexit\n`)
                      .replace("‹", () => put(head))
                      .replace("›", () => put(line))
                      .replace("§", () =>
                        broken === "" ? "" : mistake({ right: "", wrong: broken }),
                      )
                      .replace("~", () => mistake({ right: " 1 s", wrong: "" })),
                  };
                }
              }
}
