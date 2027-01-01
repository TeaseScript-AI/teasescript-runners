// A crossing for `compiler-replay.mjs crossing`: one mistake in brackets, in the head or in the branch of an `if` or a
// `switch`, before every clause of it (#9049): each by the clauses below, how they are laid out, the statement around it
// and a broken line in the branch, or none; each with the blocks' `{` on their line and on lines of their own.

/** Without the `)` of `max(1, 2`, one is missing at the end of the head, or at the `{` behind it on the line. */
const unclosed = (length) => (isOwnLine) => ({ code: "TSP017", at: length + (isOwnLine ? 0 : 1) });
const noValue = { code: "TSP012", at: 0 };
/** A value or a line: before the mistake, wrong, right, behind it, its errors. The last of each list is right. */
const CONDITION = [
  ["(true", "]", ")", "", { code: "TSP017", at: 0 }],
  [
    '((askForm "Q?", ',
    "yes",
    "fields",
    ": { y: 1 }).y > 0)",
    // (at the option, and at the call, which needs its fields)
    [
      { code: "TSP032", at: 0 },
      { code: "TSP032", at: -14 },
    ],
  ],
  ["(max(1, ", "", "0", ") > 0)", noValue],
  ["(max(1, 2", "", ")", " > 0)", unclosed(5)],
  ["true"],
];
const LINE = [
  ["let t = {low: ", "", "0", ", high: 6}", noValue],
  ["let t = {low: ", "", "0", ", high: 6\n}", noValue],
  ["let t = [1, 2", ")", "]", "", { code: "TSP017", at: 0 }],
  ['let t = (askText "N?", ', "nam", "hint", ': "x")', { code: "TSP032", at: 0 }],
  ["let t = [max(1, 2", "", ")", ", 3]", { code: "TSP017", at: 3 }],
  ["let t = max(1,\n", "", "2", ")", noValue],
  ['say "a"'],
];
const SUBJECT = [
  ["(max(1, 2)", "]", ")", "", { code: "TSP017", at: 0 }],
  ["(max(1, ", "", "0", "))", noValue],
  ["(max(1, 2", "", ")", ")", unclosed(1)],
  ["2"],
];
/** A broken line with its error, or none. */
const BROKEN = {
  "": undefined,
  "\nwait": { code: "TSP012", at: 5 },
  "\nlet = 42": { code: "TSP013", at: 5 },
  "\nsay": { code: "TSP006", at: 4 },
  "\nscore + 1": { code: "TSP016", at: 1 },
  "\ngoto": { code: "TSP039", at: 5 },
};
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
  const put = ([before, wrong, right, behind, errors], isOwnLine) => {
    if (wrong === undefined) return before;
    const told = typeof errors === "function" ? errors(isOwnLine) : errors;
    return `${before}${mistake({ right, wrong, told })}${behind}`;
  };
  for (const [layout, laid] of [
    ["on the line", (text) => text],
    ["on its own line", (text) => text.replace(/ \{(?=\n| exit)/gu, "\n{")],
  ])
    for (const wrap of AROUND)
      for (const [broken, told] of Object.entries(BROKEN))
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
                    name: `${head.slice(0, 4).join("|")} above ${line.slice(0, 4).join("|")}; ${broken.trim()}; ${tail}`,
                    script: laid(`${wrap.replace("@", () => whole)}\nexit\n`)
                      .replace("‹", () => put(head, layout === "on its own line"))
                      .replace("›", () => put(line))
                      .replace("§", () =>
                        broken === "" ? "" : mistake({ right: "", wrong: broken, told }),
                      )
                      .replace("~", () => mistake({ right: " 1 s", wrong: "", told: noValue })),
                  };
                }
              }
}
