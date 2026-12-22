import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { PLAYER_TEXT_TABLE } from "./inputs.mjs";

/**
 * Makes the worktree table's originSites what the check's moved pins ask: each pin's entry added and the unreached
 * entries of its fields removed. Only the originSites block is rewritten; the rest of the file keeps its bytes.
 */
export function writePins(root, pins) {
  const path = join(root, PLAYER_TEXT_TABLE);
  const text = readFileSync(path, "utf8");
  const sites = JSON.parse(text).originSites ?? {};
  const removals = new Set(
    pins.flatMap(({ unreached }) => unreached.map((e) => JSON.stringify(e))),
  );
  for (const removal of removals) {
    const [site, fields, receiving] = JSON.parse(removal);
    const list = sites[site][fields];
    list.splice(list.indexOf(receiving), 1);
    if (!list.length) delete sites[site][fields];
    if (!Object.keys(sites[site]).length) delete sites[site];
  }
  let added = 0;
  for (const { site, fields, receivingSite } of pins) {
    const list = ((sites[site] ??= {})[fields] ??= []);
    if (list.includes(receivingSite)) continue;
    list.push(receivingSite);
    added += 1;
  }
  const file = ts.parseJsonText(path, text);
  const { properties } = file.statements[0].expression;
  const property = properties.find((p) => p.name?.text === "originSites");
  const value = layout(sites);
  writeFileSync(
    path,
    property
      ? text.slice(0, property.initializer.getStart(file)) +
          value +
          text.slice(property.initializer.end)
      : `${text.slice(0, properties.end)}${properties.length ? "," : ""}\n  "originSites": ${value}${text.slice(properties.end)}`,
  );
  return { added, removed: removals.size };
}

// The table's layout of originSites: Prettier's JSON output at print width 100 with every object kept expanded.
function layout(sites) {
  const blocks = Object.keys(sites)
    .sort()
    .map((site) => {
      const lists = Object.keys(sites[site])
        .sort()
        .map((fields, index, all) => {
          const list = sites[site][fields];
          const key = `      ${JSON.stringify(fields)}: `;
          const items = list.toSorted().map((item) => JSON.stringify(item));
          const comma = index < all.length - 1 ? "," : "";
          const inline = `${key}[${items.join(", ")}]${comma}`;
          if (inline.length <= 100) return inline;
          return `${key}[\n${items.map((item) => `        ${item}`).join(",\n")}\n      ]${comma}`;
        });
      return `    ${JSON.stringify(site)}: {\n${lists.join("\n")}\n    }`;
    });
  return blocks.length ? `{\n${blocks.join(",\n")}\n  }` : "{}";
}
