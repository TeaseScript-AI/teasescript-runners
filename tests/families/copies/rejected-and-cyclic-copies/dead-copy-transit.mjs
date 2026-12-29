// #1188: its 40 dead-transit cases, as `dead-transit.json` holds them, run by `b1.mjs`: both orders of the rejected
// list, five clean leaves, four routes from the list to the outer one.
// [route, its lines after the list, the name the outer list reads]
const ROUTES = [
  ["direct", [], "rejected"],
  ["copy", ["let copy=rejected"], "copy"],
  ["nested", ["let box={slot:rejected}", "let copy=box.slot"], "copy"],
  ["twice", ["let copy=rejected", "let again=copy"], "again"],
];
export const cases = ["b,a", "a,b"].flatMap((order) =>
  ["1", "1.5", '"y"', "false", "null"].flatMap((leaf) =>
    ROUTES.map(([route, lines, read]) => [
      `small::dead-transit::dead-transit/${order}/${leaf}/${route}`,
      [
        "let t:integer=1",
        "let a={f:t}",
        'let b={f:"x"}',
        `let rejected=[${order}]`,
        ...lines,
        `let clean={f:${leaf}}`,
        `let outer=[${read}.first,clean]`,
        "exit\n",
      ].join("\n"),
    ]),
  ),
);

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node b1.mjs dead-transit.json <main> <pr1> <proto>", "<evidence>/m4/i1188/sol-r3.md:72"],
  ],
  sources: 40,
  sha256: "cdf2d923256c19c8047518d4112e4fe2054196edbf5f6079b9864133e543e9bf",
};
