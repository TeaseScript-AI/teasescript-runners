// The rows of `tools/refusal-count.mjs count --hash-names` (its header): a row without its package's name, its files'
// and functions' names or any text of its source, so that it can stand in an evidence folder as it is.
import { hashOf, sentence } from "./refusal-count-modes.mjs";
import { namelessUse } from "./refusal-count-uses.mjs";

/** A package as printed without its name: `hashOf` its name, which a `--hash-names` row already holds in its place. */
export const packageHash = (row) => (row.hashed === true ? row.name : hashOf(row.name));

/** Whether `rows` are of `--hash-names`, `null` where some are and some are not: a package has two names there. */
export function hashedRows(rows) {
  const hashed = rows.filter((row) => row.hashed === true).length;
  return hashed === 0 ? false : hashed === rows.length ? true : null;
}

/**
 * `row` with its package named by its hash and marked `hashed`; each path as `file N`, its place in the package's
 * sorted `paths`; each function `(name)`; a refusal's words as its sentence; and of a plan's check its field and place,
 * the rest (a type, a storage key, a field's name) as one hash, so that two sides' checks compare as they did. The other
 * fields (`warnings`' sentences too, `warningSentence`) hold none of these.
 */
export function hashedRow(row, paths) {
  const at = (path) => {
    if (path === null) return null;
    const index = paths.indexOf(path);
    return index < 0 ? hashOf(path) : `file ${index + 1}`;
  };
  const placed = (one) => ({ ...one, path: at(one.path) });
  const check = ({ field, path, line, offset, end, ...rest }) => ({
    field,
    path: at(path),
    line,
    offset,
    end,
    rest: hashOf(JSON.stringify(rest)),
  });
  const answer = ({ refusal, diagnostics, plan, ...rest }) => ({
    ...rest,
    ...(refusal === undefined
      ? {}
      : { refusal: { ...placed(refusal), what: sentence(refusal.what) } }),
    ...(diagnostics === undefined ? {} : { diagnostics: diagnostics.map(placed) }),
    ...(plan === undefined ? {} : { plan: { hash: plan.hash, checks: plan.checks.map(check) } }),
  });
  const gate = ({ because, use, ...rest }) => ({
    ...placed(rest),
    ...(because === undefined ? {} : { because: sentence(because) }),
    ...(use === undefined ? {} : { use: namelessUse(use) }),
  });
  const { name, functions, gates, modes, ...rest } = row;
  return {
    name: hashOf(name),
    hashed: true,
    ...rest,
    ...(functions === undefined
      ? {}
      : { functions: functions.map((one) => ({ ...placed(one), name: "(name)" })) }),
    ...(gates === undefined ? {} : { gates: { ...gates, met: gates.met.map(gate) } }),
    ...(modes === undefined
      ? {}
      : {
          modes: Object.fromEntries(
            Object.entries(modes).map(([mode, given]) => [mode, answer(given)]),
          ),
        }),
  };
}
