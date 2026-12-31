// S8d: the programs compiled after applying each offered fix to its cases; the originals fixed are not compiled by this
// run.

// Each fix but the 21st and the 41st is applied after the same lines declaring its sample and the places a fix reads it
// from: applied(sample, ...the fixed lines).
const SAMPLES = {
  record: '{tags: ["omitted"], title: "Harbor", count: 8}',
  dict: 'dict{"a": 73}',
  set: "set[73, 91]",
  integer: "73",
  duration: "4 s",
  absolute: 'toAbsoluteDateTime("2028-03-04T12:00:00Z")',
  local: 'toDateTime("2028-03-04T12:00:00")',
  text: '"Harbor"',
  list: "[73]",
};
const applied = (sample, ...lines) =>
  [
    'let value = "unrelated"',
    `let sample = ${SAMPLES[sample]}`,
    "let rack = [sample]",
    "let cabinet = {rack: rack}",
    "let boxes = [{item: sample}]",
    "let position = 0",
    "function readSample { return rack[0] }",
    ...lines,
    "exit\n",
  ].join("\n");
export const cases = [
  ["applied-1", applied("record", 'say "${sample.title}"')],
  ["applied-2", applied("record", 'say "${rack[position].title}"')],
  ["applied-3", applied("dict", 'say "${rack[0].values.join()}"')],
  ["applied-4", applied("set", 'say "${sample.toList().join()}"')],
  ["applied-5", applied("set", 'say "${rack[position].toList().join()}"')],
  ["applied-6", applied("integer", 'let caption: string = "${sample}"', "say caption")],
  ["applied-7", applied("integer", 'let caption: string = "${rack[position]}"', "say caption")],
  [
    "applied-8",
    applied("integer", 'let labels = dict{"73": "Harbor"}', 'say labels["${rack[0]}"]'),
  ],
  ["applied-9", applied("integer", "say toString(sample).length")],
  ["applied-10", applied("integer", "say toString(rack[position]).length")],
  ["applied-11", applied("duration", "say rack[0] / 1 second")],
  ["applied-12", applied("absolute", "say sample.toDateTime().year")],
  ["applied-13", applied("absolute", "say rack[position].toDateTime().year")],
  [
    "applied-14",
    applied("absolute", "say (rack[0].toDateTime() + 2 calendar days).toAbsoluteDateTime()"),
  ],
  ["applied-15", applied("local", "say (sample.toAbsoluteDateTime() + 4 s).toDateTime()")],
  ["applied-16", applied("local", "say (rack[position].toAbsoluteDateTime() + 4 s).toDateTime()")],
  ["applied-17", applied("integer", 'if rack[0] > 0 { say "selected" }')],
  ["applied-18", applied("text", 'if sample != "" { say "selected" }')],
  ["applied-19", applied("text", 'if rack[position] != "" { say "selected" }')],
  ["applied-20", applied("list", 'if rack[0].length > 0 { say "selected" }')],
  ["applied-21", 'let count = 8\nsay "Count: ${count + 3}"\nexit\n'],
  ["applied-22", applied("record", 'say "${rack[0].title}"')],
  ["applied-23", applied("dict", 'say "${sample.values.join()}"')],
  ["applied-24", applied("dict", 'say "${rack[position].values.join()}"')],
  ["applied-25", applied("set", 'say "${rack[0].toList().join()}"')],
  ["applied-26", applied("integer", 'let caption: string = "${rack[0]}"', "say caption")],
  [
    "applied-27",
    applied("integer", 'let labels = dict{"73": "Harbor"}', 'say labels["${sample}"]'),
  ],
  [
    "applied-28",
    applied("integer", 'let labels = dict{"73": "Harbor"}', 'say labels["${rack[position]}"]'),
  ],
  ["applied-29", applied("integer", "say toString(rack[0]).length")],
  ["applied-30", applied("duration", "say sample / 1 second")],
  ["applied-31", applied("duration", "say rack[position] / 1 second")],
  ["applied-32", applied("absolute", "say rack[0].toDateTime().year")],
  [
    "applied-33",
    applied("absolute", "say (sample.toDateTime() + 2 calendar days).toAbsoluteDateTime()"),
  ],
  [
    "applied-34",
    applied("absolute", "say (rack[position].toDateTime() + 2 calendar days).toAbsoluteDateTime()"),
  ],
  ["applied-35", applied("local", "say (rack[0].toAbsoluteDateTime() + 4 s).toDateTime()")],
  ["applied-36", applied("integer", 'if sample > 0 { say "selected" }')],
  ["applied-37", applied("integer", 'if rack[position] > 0 { say "selected" }')],
  ["applied-38", applied("text", 'if rack[0] != "" { say "selected" }')],
  ["applied-39", applied("list", 'if sample.length > 0 { say "selected" }')],
  ["applied-40", applied("list", 'if rack[position].length > 0 { say "selected" }')],
  ["applied-41", 'let marks = [8,9]\nsay "Count: ${marks.random()}"\nexit\n'],
];

// the globals the recorded run passed
export const globals = [];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [["node applied.mjs <root>", "R/astra-m4-s8d-review-r3.md:66"]],
  sources: 41,
  sha256: "27f0817fca34d72e8c6308cc39bb9505d3fbffd3a9c4b32049d57d098db8cc5e",
};
