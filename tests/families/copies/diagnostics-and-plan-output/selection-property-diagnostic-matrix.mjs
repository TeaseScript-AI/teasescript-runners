// complete selection/property matrix (`cases.mjs`).
// each sample's initializer with a use of it, the sample read through each of nine selections, numbered in order
const SELECTIONS = [
  "sample",
  "rack[0]",
  "rack[position]",
  "((rack[0]))",
  "rack.random()",
  "cabinet.rack.random()",
  "boxes.random().item",
  "rack[position + 0]",
  "readSample()",
];
const MATRIX = [
  ['{tags: ["omitted"], title: "Harbor", count: 8}', 'say "${@}"'],
  ['dict{"a": 73}', 'say "${@}"'],
  ["set[73, 91]", 'say "${@}"'],
  ['[{name: "Harbor"}]', 'say "${@}"'],
  ["73", "let caption: string = @\nsay caption"],
  ["73", 'let labels = dict{"73": "Harbor"}\nsay labels[@]'],
  ["73", "say @.length"],
  ["4 s", "say @.seconds"],
  ['toAbsoluteDateTime("2028-03-04T12:00:00Z")', "say @.year"],
  ['toAbsoluteDateTime("2028-03-04T12:00:00Z")', "say @ + 2 calendar days"],
  ['toDateTime("2028-03-04T12:00:00")', "say @ + 4 s"],
  ["73", 'if @ { say "selected" }'],
  ['"Harbor"', 'if @ { say "selected" }'],
  ["[73]", 'if @ { say "selected" }'],
  ["player", "say @.rank"],
  ["player", "@.add(1)"],
]
  .flatMap(([sample, use]) =>
    SELECTIONS.map(
      (selection) =>
        `let value = "unrelated"\nlet sample = ${sample}\nlet rack = [sample]\nlet cabinet = {rack: rack}\nlet boxes = [{item: sample}]\nlet position = 0\nfunction readSample { return rack[0] }\n${use.replaceAll("@", selection)}\nexit\n`,
    ),
  )
  .map((source, i) => [String(i).padStart(3, "0"), source]);
const generated = [
  ...MATRIX,
  [
    "144",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay baskets.random().first\nexit\n",
  ],
  [
    "145",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay containers.random().bin.last.first\nexit\n",
  ],
  [
    "146",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay cabinet.shelves.random().first\nexit\n",
  ],
  [
    "147",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay baskets[slots.random()].first\nexit\n",
  ],
  [
    "148",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay baskets[offset - 0].first\nexit\n",
  ],
  [
    "149",
    'let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay baskets[toInteger("1")].first\nexit\n',
  ],
  [
    "150",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay readSample().first\nexit\n",
  ],
  [
    "151",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay baskets.removeLast().first\nexit\n",
  ],
  [
    "152",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay baskets[1].first\nexit\n",
  ],
  [
    "153",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay baskets[offset].first\nexit\n",
  ],
  [
    "154",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay (baskets[1]).first\nexit\n",
  ],
  [
    "155",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay (baskets)[1].first\nexit\n",
  ],
  [
    "156",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay [baskets][0].last.first\nexit\n",
  ],
  [
    "157",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay [73].first\nexit\n",
  ],
  [
    "158",
    'let lookup = dict{"anchor\\"point": [73], "empty": []}\nsay lookup[ "anchor\\"point" ].first\nexit\n',
  ],
  [
    "159",
    'let lookup = dict{"cost$net": [73], "empty": []}\nsay lookup[ "cost$net" ].first\nexit\n',
  ],
  [
    "160",
    'let lookup = dict{"esc\\\\ape": [73], "empty": []}\nsay lookup[ "esc\\\\ape" ].first\nexit\n',
  ],
  [
    "161",
    'let lookup = dict{"has space": [73], "empty": []}\nsay lookup[ "has space" ].first\nexit\n',
  ],
  [
    "162",
    'let value = "untouched"\nlet baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay baskets.random().first\nsay value\nexit\n',
  ],
  [
    "163",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nsay (baskets /* retain */ .random()).first\nexit\n",
  ],
  [
    "164",
    'let value = "untouched"\nlet maybe: integer? = null\nlet row = [maybe]\nrepeat row[0] {}\nsay value\nexit\n',
  ],
  [
    "165",
    'let value = "untouched"\nlet row: list[integer | string] = ["words", 3]\nrepeat row[0] {}\nsay value\nexit\n',
  ],
  ["166", "let items: list[integer] = []\nsay items.first\nexit\n"],
  ["167", "player.rank = 73\nsay player.rank\nexit\n"],
  ["168", "say player.firstName\nexit\n"],
  ["169", 'let marks = [8,9]\nsay "Count: " + marks.random()\nexit\n'],
  ["170", 'let count = 8\nsay "Count: " + (count + 3)\nexit\n'],
  ["171", 'let count = 8\nsay "Count: " + (count /* comment */ + 3)\nexit\n'],
];

export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

// the applied repairs the runs compiled (globals []), as the capture shows them
const captured = [
  [
    "selection/root-random/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = baskets.random()\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    "selection/deep-random/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = cabinet.shelves.random()\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    "selection/computed-index/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = baskets[offset - 0]\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    "selection/call-root/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = readSample()\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    "selection/fixed/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\n\nif baskets[1].length > 0 { say baskets[1].first }\n\nexit\n",
    [],
  ],
  [
    "selection/parenthesised/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\n\nif baskets[1].length > 0 { say (baskets[1]).first }\n\nexit\n",
    [],
  ],
  [
    "selection/first-after-index/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = [baskets][0].last\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    'selection/key-anchor\\"point/applied.fixed',
    'let lookup = dict{"anchor\\"point": [73], "empty": []}\n\nif lookup[ "anchor\\"point" ].length > 0 { say lookup[ "anchor\\"point" ].first }\n\nexit\n',
    [],
  ],
  [
    "selection/key-esc\\\\ape/applied.fixed",
    'let lookup = dict{"esc\\\\ape": [73], "empty": []}\n\nif lookup[ "esc\\\\ape" ].length > 0 { say lookup[ "esc\\\\ape" ].first }\n\nexit\n',
    [],
  ],
  [
    "selection/new-variable/applied.fixed",
    'let value = "untouched"\nlet baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = baskets.random()\nif checkedSelection.length > 0 { say checkedSelection.first }\nsay value\nexit\n',
    [],
  ],
  [
    "selection/middle-random/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = containers.random().bin.last\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    "selection/index-random/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = baskets[slots.random()]\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    "selection/call-index/applied.fixed",
    'let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = baskets[toInteger("1")]\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n',
    [],
  ],
  [
    "selection/remove-call/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = baskets.removeLast()\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    "selection/plain-index/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\n\nif baskets[offset].length > 0 { say baskets[offset].first }\n\nexit\n",
    [],
  ],
  [
    "selection/inner-parenthesised/applied.fixed",
    "let baskets: list[list[integer]] = [[], [73]]\nlet cabinet = {shelves: baskets}\nlet containers = [{bin: baskets}]\nlet slots = [0, 1]\nlet offset = 1\nfunction readSample { return baskets.random() }\nlet checkedSelection = (baskets)[1]\nif checkedSelection.length > 0 { say checkedSelection.first }\n\nexit\n",
    [],
  ],
  [
    "selection/key-cost$net/applied.fixed",
    'let lookup = dict{"cost$net": [73], "empty": []}\n\nif lookup[ "cost$net" ].length > 0 { say lookup[ "cost$net" ].first }\n\nexit\n',
    [],
  ],
  [
    "selection/key-has space/applied.fixed",
    'let lookup = dict{"has space": [73], "empty": []}\n\nif lookup[ "has space" ].length > 0 { say lookup[ "has space" ].first }\n\nexit\n',
    [],
  ],
];
export const cases = [...generated, ...captured];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node review.mjs <root> 0", "R/astra-m4-s8d-review-r3.md:64"],
    ["node review.mjs <root> 1", "R/astra-m4-s8d-review-r3.md:64"],
  ],
  sources: 190,
  sha256: "e8a7dd2f402fc44ed24c4196f1cf5b3523bf7c4326920a7c1604e1f5e0f711b4",
};
