// condition/integer/fixed, condition/integer/variable-index and related fixed cases.
export const cases = (() => {
  const cases = [];
  const add = (name, source) => cases.push([name, source + "\nexit\n"]);
  const variants = [
    ["integer", "19"],
    ["number", "1.75"],
    ["text", '"Orchid"'],
    ["list", "[19]"],
    ["set", "set[19]"],
    ["dict", "dict{petal: 19}"],
  ];
  for (const [type, init] of variants) {
    const prefix = `let value = 404\nlet grove = [{petal: ${init}}]\nlet pos = 0\nfunction bloom { return grove[0] }\n`;
    for (const [shape, expr] of [
      ["fixed", "grove[0].petal"],
      ["variable-index", "grove[pos].petal"],
      ["computed", "grove[pos + 0].petal"],
      ["nested-random", "grove.random().petal"],
      ["call-path", "bloom().petal"],
      ["parenthesized", "(grove[0]).petal"],
    ])
      add(`condition/${type}/${shape}`, `${prefix}if ${expr} { say "open" }`);
  }
  const prefix = 'let value = "unrelated"\nlet garden = [{item: 19}]\n';
  add("number-convert", prefix + "say garden.random().item.length");
  add("elapsed-member", "let clips = [{span: 9 s}]\nsay clips.random().span.minutes");
  add(
    "absolute-member",
    'let dates = [{stamp: toAbsoluteDateTime("2027-04-11T12:30:00Z")}]\nsay dates.random().stamp.hour',
  );
  add("set-method", "let baskets = [{seeds: set[19]}]\nsay baskets.random().seeds.indexOf(19)");
  for (const [type, init] of [
    ["object", '{label: "Iris"}'],
    ["dict", 'dict{label: "Iris"}'],
    ["set", "set[19, 23]"],
  ]) {
    add(
      "shown/" + type,
      `let value = set[404]\nlet holders = [{payload: ${init}}]\nsay "\${holders.random().payload}"`,
    );
  }
  add("number-key", 'let keys = [19]\nlet names = dict{"19": "Iris"}\nsay names[keys.random()]');
  add("string-store", "let keys = [19]\nlet placard: string = keys.random()");
  add("null-comment", "let leaves: list[integer?] = [null, 19]\nsay (leaves[ /* select */ 0]) * 3");
  add(
    "selection-comment",
    "let baskets: list[list[integer]] = [[], [19]]\nsay (baskets[ /* select */ 0]).first",
  );
  add(
    "absolute-calendar",
    'let moments = [toAbsoluteDateTime("2027-04-11T12:30:00Z")]\nsay moments.random() + 2 calendar weeks',
  );
  add(
    "local-elapsed",
    'let moments = [toDateTime("2027-04-11T12:30:00")]\nsay moments.random() - 2 s',
  );
  add(
    "local-difference",
    'let moments = [toDateTime("2027-04-11T12:30:00")]\nsay moments[0] - moments.random()',
  );
  add(
    "date-compare",
    'let moments = [toDateTime("2027-04-11T12:30:00")]\nsay toDate("2027-04-11") >= moments.random()',
  );
  for (const [shape, pre, expr] of [
    ["alias", "let guide = player", "guide"],
    ["path", "let packet = {guide: player}", "packet.guide"],
    ["selected", "let cast = [player]", "cast.random()"],
    ["returned", "function messenger { return player }", "messenger()"],
  ]) {
    for (const method of ["clear()", "removeAt(0)", "get(0, default: 19)", "contains(19)"])
      add(`speaker/${shape}/${method}`, `${pre}\n${expr}.${method}`);
    add(`speaker/${shape}/property`, `${pre}\n${expr}.orchid = 19\nsay ${expr}.orchid`);
  }
  add("speaker/union/method", "let audience: speaker | object = player\naudience.add(19)");
  add("speaker/union/store", "let audience: speaker | object = player\naudience.orchid = 19");
  add("speaker/index-store", "let guide = player\nguide[0] = 19");
  add("property-plain", 'let badge = {tags: ["orchid"], count: 19}\nsay "${badge}"');
  add("property-list-only", 'let badge = {tags: ["orchid"]}\nsay "${badge}"');
  add("literal-condition", 'if -19 { say "open" }');
  add("union-variable", 'let blossom = 19\nblossom = "Iris"');
  add("union-list", 'let blossoms = [19]\nblossoms.add("Iris")');
  add("union-dict", 'let blossoms = dict{a: 19}\nblossoms["b"] = "Iris"');
  add("property-typo", 'let badge = {label: "Iris"}\nsay badge.lable');
  add("join-comment", 'let petal = 19\nsay "Petals: " + (petal /* selected */ + 3)');
  add("join-sum", 'let petal = 19\nsay "Petals: " + (petal + 3)');
  return cases;
})();
export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node review.mjs <root> 0", "R/astra-m4-s8d-review-r4.md:74"],
    ["node review.mjs ROOT 0", "R/astra-m4-s8d-r4-evidence/review-0.log:1"],
    ["node review.mjs ROOT 1", "R/astra-m4-s8d-r4-evidence/review-1.log:1"],
  ],
  sources: 83,
  sha256: "2ca3f9692709ca8faff03f37c3720a46cdada0f6d89863dccbc55fbcb28e6458",
};
