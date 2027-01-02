// #1268: the three cases its stop repair checked (stop-repair.mjs:67) and the fixed programs of their saved pastes.
const generated = [
  [
    "function-region",
    'function show(v) {\n  let data: list[integer] = ["x"]\n  say v + 2\n  return data\n}\nlet outsideData: list[integer] = ["x"]\nsay show(hostValue)\nexit\n',
  ],
  [
    "function-check",
    "function show(v) {\n  let data = [5,null]\n  say data[1] * 2\n  say v + 2\n  return 3\n}\nlet outsideData = [5,null]\nsay outsideData[1] * 2\nsay show(hostValue)\nexit\n",
  ],
  ["own-site", "let delayValue = 2 s\nsay 7 / delayValue.seconds\nsay hostValue + 2\nexit\n"],
];
export const checks = ["publication", "stops"];

// The fixed programs of its saved pastes.
const captured = [
  [
    "stop-repair-pastes.json/0/fixed",
    'function show(v) {\n  let data: list[integer | string] = ["x"]\n  say v + 2\n  return data\n}\nlet outsideData: list[integer] = ["x"]\nsay show(hostValue)\nexit\n',
  ],
  [
    "stop-repair-pastes.json/1/fixed",
    'function show(v) {\n  let data: list[integer] = ["x"]\n  if v is number { say v + 2 }\n  return data\n}\nlet outsideData: list[integer] = ["x"]\nsay show(hostValue)\nexit\n',
  ],
  [
    "stop-repair-pastes.json/2/fixed",
    'function show(v) {\n  let data: list[integer] = ["x"]\n  say v + 2\n  return data\n}\nlet outsideData: list[integer | string] = ["x"]\nsay show(hostValue)\nexit\n',
  ],
  [
    "stop-repair-pastes.json/3/fixed",
    "function show(v) {\n  let data = [5,null]\n  let value = data[1]\nif value != null { say value * 2 }\n  say v + 2\n  return 3\n}\nlet outsideData = [5,null]\nsay outsideData[1] * 2\nsay show(hostValue)\nexit\n",
  ],
  [
    "stop-repair-pastes.json/4/fixed",
    "function show(v) {\n  let data = [5,null]\n  say (data[1] otherwise 0) * 2\n  say v + 2\n  return 3\n}\nlet outsideData = [5,null]\nsay outsideData[1] * 2\nsay show(hostValue)\nexit\n",
  ],
  [
    "stop-repair-pastes.json/5/fixed",
    "function show(v) {\n  let data = [5,null]\n  say data[1] * 2\n  if v is number { say v + 2 }\n  return 3\n}\nlet outsideData = [5,null]\nsay outsideData[1] * 2\nsay show(hostValue)\nexit\n",
  ],
  [
    "stop-repair-pastes.json/6/fixed",
    "function show(v) {\n  let data = [5,null]\n  say data[1] * 2\n  say v + 2\n  return 3\n}\nlet outsideData = [5,null]\nlet value = outsideData[1]\nif value != null { say value * 2 }\nsay show(hostValue)\nexit\n",
  ],
  [
    "stop-repair-pastes.json/7/fixed",
    "function show(v) {\n  let data = [5,null]\n  say data[1] * 2\n  say v + 2\n  return 3\n}\nlet outsideData = [5,null]\nsay (outsideData[1] otherwise 0) * 2\nsay show(hostValue)\nexit\n",
  ],
  [
    "stop-repair-pastes.json/8/fixed",
    "let delayValue = 2 s\nsay 7 / (delayValue / 1 second)\nsay hostValue + 2\nexit\n",
  ],
  [
    "stop-repair-pastes.json/9/fixed",
    "let delayValue = 2 s\nsay 7 / delayValue.seconds\nif hostValue is number { say hostValue + 2 }\nexit\n",
  ],
];
export const cases = [...generated, ...captured];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node stop-repair.mjs", "R/astra-m4-i1268-review-r4-evidence/COMMANDS.txt:32"]],
  sources: 13,
  sha256: "2ca94e76b97f90b17fd383d99edde9192f2518b86b4ec266a7cfabc8468f2dea",
};
