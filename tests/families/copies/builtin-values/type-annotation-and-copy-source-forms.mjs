// list[integer] copy, list<integer> copy and related fixed cases.
export const cases = (() => {
  const snippets = {
    "list[integer] copy": `let source = [1]\nlet local: list[integer] = source`,
    "list<integer> copy": `let source = [1]\nlet local: list<integer> = source`,
    "nullable integer": `let n: integer? = null`,
    "number type": `let i: number = 1`,
    "is integer check": `let x = 1\nif x is integer { say "ok" }`,
    "union type": `let v: integer | string = 1`,
    "typed scalar copy": `let state = {n: 1}\nlet count: integer = state.n`,
  };
  return Object.entries(snippets);
})();
export const checks = ["publication"];
// (its run asked which of these spellings the parser takes)
export const meantUnparsed = {
  "list<integer> copy":
    "the type core's own `list<integer>` notation, which is no TeaseScript type",
};

// the globals the recorded run passed
export const globals = [];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node parse-check.mjs (no command recorded: its run without arguments)",
      "R/3a-newcore/checkpoint-9/spike8/parse-check.mjs",
    ],
  ],
  sources: 7,
  sha256: "1439ff2e389619056c9b4e327d7beb25baa7870f7f5ff119eb3f9b881c99f41a",
};
