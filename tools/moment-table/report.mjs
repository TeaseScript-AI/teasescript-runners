// What `run.mjs` prints (its header) of the rows its jobs made (`compare.mjs`' header).

/** How many scripts a list names, one of a sort of answers fewer, and how many places of one of them. */
const [NAMED, SORTED, PLACES] = [20, 10, 3];
/** What can become of an answer (`sortOf`, `table.mjs`), in words, what matters most first. */
const SORTS = {
  lost: "LOST, now not known",
  kinds: "OTHER KINDS, some more and some less",
  narrower: "NARROWER, less may arrive",
  wider: "WIDER, more may arrive",
  gained: "GAINED, was not known",
  marks: "other marks, the same kinds",
  inside: "no other answer, another value inside",
};

const number = (count) => count.toLocaleString("en-US");
const some = (count, what) => `${number(count)} ${what}${count === 1 ? "" : "s"}`;
const sum = (list, of) => list.reduce((total, each) => total + of(each), 0);
/** How many scripts and packages `rows` are, with `more` of the rows of each. */
const counted = (rows, more = () => "") =>
  [
    ["script", rows.filter((row) => !row.package)],
    ["package", rows.filter((row) => row.package)],
  ]
    .filter(([what, own]) => own.length > 0 || (what === "script" && rows.length === 0))
    .map(([what, own]) => `${some(own.length, what)}${more(own)}`)
    .join(" and ");
/** The lines of `title` and the first `most` of `rows`; none where there are no rows. */
const list = (title, rows, linesOf, most = NAMED) =>
  rows.length === 0
    ? []
    : [
        title,
        ...rows.slice(0, most).flatMap(linesOf),
        ...(rows.length > most ? [`  and ${number(rows.length - most)} more`] : []),
      ];

/** What became of the answers in this way: the scripts with the most of them first. */
function answers(rows, sort) {
  const own = rows
    .filter(({ apart }) => sort in apart.sorts)
    .map(({ name, package: packaged, apart }) => ({
      name,
      package: packaged,
      ...apart.sorts[sort],
    }))
    .sort((a, b) => b.count - a.count);
  const what = sort === "inside" ? "place" : "answer";
  const all = sum(own, ({ count }) => count);
  return list(
    ` ${SORTS[sort]}: ${some(all, what)} in ${counted(own)}`,
    own,
    ({ name, count, first }) => [
      `  ${name}: ${some(count, what)}`,
      ...first.slice(0, PLACES).map((text) => `    ${text}`),
    ],
    SORTED,
  );
}

function tables(rows) {
  const both = rows.filter(({ steps }) => steps !== undefined);
  const same = both.filter(({ apart }) => apart.count === 0);
  const apart = both.filter((row) => row.apart.count > 0);
  const otherwise = rows.filter(({ ended: [base, head] }) => base !== head);
  const neither = rows.filter(
    ({ steps, ended: [base, head] }) => steps === undefined && base === head,
  );
  // (as where the walk has a form that this tool does not know: nothing was compared)
  const threw = neither.filter(({ ended }) => ended[0].startsWith("threw"));
  const none = Map.groupBy(
    neither.filter((row) => !threw.includes(row)),
    ({ ended }) => ended[0],
  );
  const places = (of) => (own) => ` (${some(sum(own, of), "place")})`;
  return {
    lines: [
      `the same table: ${counted(
        same,
        places((row) => row.places),
      )}`,
      ...[...none].map(([how, own]) => `no table on either tree (${how}): ${counted(own)}`),
      ...list(`NOT COMPARED, as it throws: ${counted(threw)}`, threw, ({ name, ended }) => [
        `  ${name}: ${ended[0]}`,
      ]),
      ...(apart.length === 0
        ? []
        : [
            `ANOTHER TABLE, base | head: ${counted(
              apart,
              places((row) => row.apart.count),
            )}`,
          ]),
      ...Object.keys(SORTS).flatMap((sort) => answers(apart, sort)),
      ...list(
        `ENDS OTHERWISE, base | head: ${counted(otherwise)}`,
        otherwise,
        ({ name, ended }) => [`  ${name}: ${ended.join(" | ")}`],
      ),
    ],
    clean: [apart, otherwise, threw].every((wrong) => wrong.length === 0),
  };
}

function steps(rows) {
  const moved = rows.filter(({ limit }) => limit !== undefined);
  const fewer = moved.filter(({ steps: [base, head] }) => head < base);
  // (the most of them first, which the list's end must not cut off)
  const more = moved
    .filter(({ steps: [base, head] }) => head > base)
    .sort((a, b) => b.steps[1] / b.steps[0] - a.steps[1] / a.steps[0]);
  const must = ({ steps: charged }, side) =>
    charged[side] === Math.min(...charged) ? "its table" : "stopped at work";
  const wrong = moved.filter((row) => row.limit.some((gave, side) => gave !== must(row, side)));
  const change = ({ name, steps: charged }) => [`  ${name}: ${charged.map(number).join(" to ")}`];
  return {
    lines: [
      ...(moved.length === 0 ? ["the same steps everywhere"] : []),
      ...list(`fewer steps: ${counted(fewer)}`, fewer, change),
      ...list(`MORE steps: ${counted(more)}`, more, change),
      ...(moved.length === 0
        ? []
        : [
            `with the fewer steps as the limit: ${moved.length - wrong.length} of ${moved.length} as they must`,
          ]),
      ...list(`WRONG at that limit, base | head: ${counted(wrong)}`, wrong, (row) => [
        `  ${row.name}: ${row.limit.map((gave, side) => (gave === must(row, side) ? gave : `${gave}, not ${must(row, side)}`)).join(" | ")}`,
      ]),
    ],
    clean: wrong.length === 0,
  };
}

function audits(rows) {
  const audited = rows.filter(({ audit }) => audit !== undefined);
  if (audited.length === 0) return { lines: [], clean: true };
  const found = audited.filter(({ audit }) => audit.found.length > 0);
  const byRule = Object.keys(audited[0].audit.compared).map((rule) => {
    const missing = sum(
      audited,
      ({ audit }) => audit.found.filter((text) => text.startsWith(`${rule} `)).length,
    );
    return `${rule} ${number(missing)} of ${number(sum(audited, ({ audit }) => audit.compared[rule]))}`;
  });
  const over = `the audit of the head, ${some(audited.length, "package")}`;
  const rules = `by rule, of the values it compared: ${byRule.join(", ")}`;
  return {
    lines: [
      ...(found.length === 0 ? [`${over}: nothing found; ${rules}`] : []),
      ...list(
        `${over}: FINDINGS in ${some(found.length, "package")}; ${rules}`,
        found,
        ({ name, audit }) => [
          `  ${name}: ${some(audit.found.length, "finding")}`,
          ...audit.found.slice(0, PLACES).map((text) => `    ${text}`),
        ],
      ),
    ],
    clean: found.length === 0,
  };
}

/** The report's lines over every subject's `rows`, and whether nothing in it is wrong. */
export function report(rows) {
  const parts = [tables(rows), steps(rows), audits(rows)];
  return { lines: parts.flatMap(({ lines }) => lines), clean: parts.every(({ clean }) => clean) };
}
