// The case and domain files of `probe.mjs --route` (`probe-route.mjs`' header gives their form), read and refused in one
// place for it, for `--syntax`, `--matrix` and `--time`, and for `refusal-count.mjs --cases`; and the compile options a
// case gives.

/**
 * The options each compile of the case `each` is given, with its `inputs`, `--globals`' names `globals` and
 * `--work-limit`'s `workLimit` (the header): the host globals and functions it declares, its images and its work limit.
 */
export function compileOptionsFor(each, inputs, globals, workLimit) {
  const declared = [
    ...new Set([
      ...globals,
      ...(each.globals ?? []),
      ...inputs.flatMap((input) => Object.keys(input.globals ?? {})),
    ]),
  ];
  const functions = [
    ...new Set([
      ...Object.keys(each.hostFunctions ?? {}),
      ...inputs.flatMap((input) => Object.keys(input.hostFunctions ?? {})),
    ]),
  ];
  const limit = each.workLimit ?? workLimit;
  return {
    globals: declared,
    ...(functions.length === 0 ? {} : { builtins: functions }),
    ...(each.images === undefined ? {} : { images: each.images }),
    ...(limit === undefined ? {} : { typeAnalysisWorkLimit: limit }),
  };
}

/** Whether `value` is a work limit, a whole number from 1. */
const isWorkLimit = (value) => Number.isSafeInteger(value) && value > 0;

/** The inputs of a domain file's `text`, read for `option`, or `fail`'s end where it has another form. */
export function domainInputs(text, option, fail) {
  return inputsOf(parsed(text, option, fail), option, fail);
}

/** The cases of a case file's `text`, read for `--cases`, or `fail`'s end where it has another form. */
export function caseList(text, fail) {
  return casesOf(parsed(text, "--cases", fail), fail);
}

/**
 * The cases `--shard I/N`'s `shard` leaves of `cases`, every Nth from the Ith (from 0), or `fail`'s end where I and N
 * are out of range or leave none; all of them without a `shard`.
 */
export function shardOf(cases, shard, fail) {
  if (shard === undefined) return cases;
  const [, part, parts] = /^(\d+)\/(\d+)$/u.exec(shard)?.map(Number) ?? [];
  if (!(part < parts)) fail(`--shard is I/N with 0 <= I < N, not ${shard}.`);
  if (part >= cases.length)
    fail(`--shard ${shard} has no case: --cases holds ${cases.length}, so N is at most that.`);
  return cases.filter((_, index) => index % parts === part);
}

function parsed(text, option, fail) {
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${option}: ${error.message}`);
  }
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether `value` is a `hostFunctions` field: each name `"argument"`, or `{ "value": value }` alone. */
const isHostFunctions = (value) =>
  isRecord(value) &&
  Object.values(value).every(
    (each) =>
      each === "argument" || (isRecord(each) && Object.keys(each).length === 1 && "value" in each),
  );

/** Whether `value` is an `axes` field: each name non-empty, without `,` or `:`, to a string. */
const isAxes = (value) =>
  isRecord(value) &&
  Object.entries(value).every(
    ([name, place]) => /^[^,:]+$/u.test(name) && typeof place === "string",
  );

/** Whether `value` is an `advice` field (`follow.mjs`' header). */
function isAdvice(value) {
  if (!isRecord(value) || Object.keys(value).sort().join() !== "from,says,to") return false;
  const { says, from, to } = value;
  if (![says, from, to].every((each) => typeof each === "string")) return false;
  try {
    // (by itself first: a `\` at its end would take the `|` that makes it match anything)
    new RegExp(says, "u");
    return from !== "" && to.includes("{}") && new RegExp(`${says}|`, "u").exec("").length > 1;
  } catch {
    return false;
  }
}

/** The cases a case file's JSON `value` holds, or `fail`'s end, whose message quotes no text of a case. */
export function casesOf(value, fail) {
  if (!Array.isArray(value)) fail("--cases: a case file is a JSON array of cases.");
  return value.map((each, index) => {
    const at = `--cases: case ${index}`;
    if (!isRecord(each) || typeof each.name !== "string") fail(`${at} has no name.`);
    if (each.images !== undefined && !Array.isArray(each.images))
      fail(`${at}: images are a JSON array.`);
    if (
      each.globals !== undefined &&
      !(Array.isArray(each.globals) && each.globals.every((name) => typeof name === "string"))
    )
      fail(`${at}: globals are a JSON array of names.`);
    if (each.hostFunctions !== undefined && !isHostFunctions(each.hostFunctions))
      fail(
        `${at}: hostFunctions are a JSON object of names, each "argument" or { "value": value }.`,
      );
    if (each.axes !== undefined && !isAxes(each.axes))
      fail(`${at}: axes are a JSON object of names without "," or ":", each to a string.`);
    if (each.workLimit !== undefined && !isWorkLimit(each.workLimit))
      fail(`${at}: workLimit is a whole number from 1.`);
    if (each.advice !== undefined && !isAdvice(each.advice))
      fail(
        `${at}: advice is { "says": a regex with a group, "from": a text, "to": a text with {} }, and no other field.`,
      );
    const files =
      typeof each.source === "string" && each.files === undefined
        ? [{ path: "main.tease", source: each.source }]
        : Array.isArray(each.files) &&
            each.source === undefined &&
            each.files.every(
              (file) =>
                isRecord(file) && typeof file.path === "string" && typeof file.source === "string",
            )
          ? each.files.map(({ path, source }) => ({ path, source }))
          : fail(`${at} has not exactly one of a source and files of { path, source }.`);
    return {
      name: each.name,
      files,
      ...(each.images === undefined ? {} : { images: each.images }),
      ...(each.globals === undefined ? {} : { globals: each.globals }),
      ...(each.hostFunctions === undefined ? {} : { hostFunctions: each.hostFunctions }),
      ...(each.inputs === undefined ? {} : { inputs: inputsOf(each.inputs, at, fail) }),
      ...(each.workLimit === undefined ? {} : { workLimit: each.workLimit }),
      ...(each.axes === undefined ? {} : { axes: each.axes }),
      ...(each.advice === undefined ? {} : { advice: each.advice }),
    };
  });
}

/** The inputs `value` holds, a case's or a domain file's as `at` names it, or `fail`'s end. */
export function inputsOf(value, at, fail) {
  if (!Array.isArray(value)) fail(`${at}: inputs are a JSON array.`);
  for (const [index, input] of value.entries())
    if (
      !isRecord(input) ||
      (input.label !== undefined && typeof input.label !== "string") ||
      (input.globals !== undefined && !isRecord(input.globals)) ||
      (input.storage !== undefined && !Array.isArray(input.storage)) ||
      (input.answers !== undefined && !Array.isArray(input.answers)) ||
      (input.readingMs !== undefined && !isTime(input.readingMs)) ||
      (input.hostFunctions !== undefined && !isHostFunctions(input.hostFunctions))
    )
      fail(
        `${at}: input ${index} is no { label?: string, globals?: object, storage?: array, answers?: array, hostFunctions?: { NAME: "argument" | { value } }, readingMs?: whole number from 0 }.`,
      );
  for (const [index, { answers = [] }] of value.entries())
    if (answers.some((each) => isRecord(each) && "press" in each && !isTime(each.at ?? 0)))
      fail(`${at}: input ${index} has a press whose at is no whole number from 0.`);
  return value;
}

/** Whether `value` is a script time or a duration in milliseconds, a whole number from 0. */
function isTime(value) {
  return Number.isSafeInteger(value) && value >= 0;
}
