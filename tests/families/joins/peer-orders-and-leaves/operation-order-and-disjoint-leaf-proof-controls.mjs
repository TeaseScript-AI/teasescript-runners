// node-key-order, disjoint-leaf-groups and related fixed cases; #1357.
export const cases = (() => {
  const { shapes, controls } = (() => {
    const many = (n, f, sep = "\n") => Array.from({ length: n }, (_, i) => f(i)).join(sep);
    const program = (...s) => s.join("\n") + "\nexit\n";
    const choice = (n, global = "hostValue", wrap = (x) => x) =>
      `askChoice ${many(n, (i) => `{text: "option${i}", value: ${wrap(`${global}.p${i}`)}}`, ", ")}`;
    const shapes = {};
    shapes["three-leaf-classes-rotating"] = (n) =>
      program(
        `let a = ${choice(n)}`,
        `let b = ${choice(n)}`,
        `let c = ${choice(n, "otherHost")}`,
        `let d = ${choice(n, "otherHost")}`,
        `let e = ${choice(n, "hostValue", (x) => `load("${x}", default: ${x})`)}`,
        `let f = ${choice(n, "hostValue", (x) => `load("${x}", default: ${x})`)}`,
        many(
          n,
          (i) => `let s${i} = [${["a,b,c,d,e,f", "f,e,d,c,b,a", "c,a,e,d,b,f"][i % 3]}]
let n${i}: integer = s${i}[hostValue.i]`,
        ),
      );
    shapes["leaf-choices-in-properties"] = (n) =>
      program(
        `let a = ${choice(n)}`,
        `let b = ${choice(n)}`,
        many(
          n,
          (i) => `let s${i} = [{p:a}, {p:b}]
let n${i}: integer = s${i}[hostValue.i].p`,
        ),
      );
    const controls = [
      [
        "disjoint-leaf-groups",
        program(
          `let a = ${choice(3)}`,
          `let b = ${choice(3)}`,
          `let c = ${choice(3, "otherHost")}`,
          `let d = ${choice(3, "otherHost")}`,
          "let x = [a,b]",
          "let y = [c,d]",
          "let z = [a,b,c,d]",
          "let i: integer = x[hostValue.i]",
          "let j: integer = y[hostValue.i]",
          "let k: integer = z[hostValue.i]",
        ),
      ],
      [
        "different-property-leaves",
        program(
          "let a = {p: hostValue.p, q: otherHost.q}",
          "let b = {p: hostValue.p, q: otherHost.q}",
          "let c = {p: otherHost.p, q: hostValue.q}",
          "let d = {p: otherHost.p, q: hostValue.q}",
          "let x = [a,b,c,d]",
          "let i: integer = x[hostValue.i].p",
          "let j: integer = x[hostValue.i].q",
        ),
      ],
    ];
    return { shapes, controls };
  })();
  const ownChoice = 'askChoice {text:"a", value:hostValue.a}, {text:"b", value:hostValue.b}';
  const extra = `let a = ${ownChoice}\nlet b = ${ownChoice}\nlet c = ${ownChoice}\nlet x = [a,b,c]\nlet y = [a,c]\nlet z = [a,c,b]\nlet n: integer = x[hostValue.i]\nlet m: integer = y[hostValue.i]\nlet p: integer = z[hostValue.i]\nexit\n`;
  const cases = [
    ["node-key-order", extra],
    controls[0],
    controls[1],
    ["property-peers", shapes["leaf-choices-in-properties"](3)],
    ["three-classes", shapes["three-leaf-classes-rotating"](3)],
  ];
  return cases.map(([name, source]) => [name, source]);
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue", "otherHost"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node proof-controls.mjs",
      "R/astra-m4-i1357-review-evidence/vps/proof-controls.json:2 (its result's header)",
    ],
  ],
  sources: 5,
  sha256: "8c30dac9c6e25b12e08e18c62092afbbeb0289c5f2e295214a5216e15c73cc35",
};
