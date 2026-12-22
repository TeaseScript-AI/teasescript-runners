import { readFileSync } from "node:fs";

// The repository's label list, `.github/labels.json`: a JSON list of `{ "name", "color", "description" }`, the one
// source of the forge's labels (docs/DEVELOPMENT-WORKFLOW.md#issue-sizing). An area label is one whose name starts with
// `area:`.

export const LABELS_FILE = new URL("../../.github/labels.json", import.meta.url);
export const AREA_PREFIX = "area:";

/** A colour as the forge returns it: six lowercase hex digits, no `#`. */
export const colorKey = (color) => String(color).replace(/^#/u, "").toLowerCase();

/** What is wrong with a parsed label list, one sentence each; empty when it is well formed. */
export function labelListProblems(list) {
  if (!Array.isArray(list)) return ["the label list is not a JSON list"];
  const problems = [];
  const seen = new Set();
  list.forEach((label, index) => {
    const where = `label ${index + 1}`;
    if (typeof label !== "object" || label === null || Array.isArray(label)) {
      problems.push(`${where} is not an object`);
      return;
    }
    const keys = Object.keys(label).filter(
      (key) => !["name", "color", "description"].includes(key),
    );
    if (keys.length > 0) problems.push(`${where} has unknown fields: ${keys.join(", ")}`);
    const { name, color, description } = label;
    // A comma would split the name in the forge's `labels=` filter, which counts a label's issues.
    if (typeof name !== "string" || name.trim() !== name || name === "" || name.includes(","))
      problems.push(`${where}: the name is not a non-empty string without commas or outer spaces`);
    else if (seen.has(name)) problems.push(`${where}: "${name}" is listed twice`);
    else seen.add(name);
    if (typeof color !== "string" || !/^[0-9a-f]{6}$/u.test(color))
      problems.push(`${where}: the color is not six lowercase hex digits`);
    if (typeof description !== "string" || description.trim() === "")
      problems.push(`${where}: the description is empty`);
  });
  return problems;
}

/** The label list in `file`; throws an Error naming every problem when it is malformed. */
export function readLabelList(file = LABELS_FILE) {
  let list;
  try {
    list = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file}: ${error.message}`, { cause: error });
  }
  const problems = labelListProblems(list);
  if (problems.length > 0) throw new Error(`${file}:\n${problems.join("\n")}`);
  return list;
}

/**
 * How the forge's labels (`current`, as its API lists them) differ from `wanted`, matched by name: `create` (wanted
 * labels it lacks), `update` (`{ id, label, changed }` for one whose colour or description differs; `changed` names the
 * fields) and `extra` (its labels the list does not name).
 */
export function labelChanges(wanted, current) {
  const byName = new Map(current.map((label) => [label.name, label]));
  const create = [];
  const update = [];
  for (const label of wanted) {
    const present = byName.get(label.name);
    if (present === undefined) {
      create.push(label);
      continue;
    }
    const changed = [];
    if (colorKey(present.color) !== label.color) changed.push("color");
    if ((present.description ?? "") !== label.description) changed.push("description");
    if (changed.length > 0) update.push({ id: present.id, label, changed });
  }
  const names = new Set(wanted.map((label) => label.name));
  const extra = current.filter((label) => !names.has(label.name));
  return { create, update, extra };
}
