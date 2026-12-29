function partitionMatches(base, head, key) {
  const before = Map.groupBy(base, key);
  const added = [];
  for (const entry of head) {
    const same = before.get(key(entry));
    if (same?.length) same.pop();
    else added.push(entry);
  }
  return { added, removed: [...before.values()].flat() };
}

function context(entry) {
  return [
    entry.audience,
    entry.guards,
    entry.sourceGuards ?? [],
    entry.mounts.map(({ component, file, tag, name, guards }) => [
      component,
      file,
      tag,
      name,
      guards,
    ]),
  ];
}

function pairUnique({ added, removed }, key, changed) {
  const oldGroups = Map.groupBy(removed, key);
  const newGroups = Map.groupBy(added, key);
  const used = new Set();
  for (const [name, before] of oldGroups) {
    const after = newGroups.get(name);
    if (before.length === 1 && after?.length === 1) {
      changed.push({ before: before[0], after: after[0] });
      used.add(before[0]);
      used.add(after[0]);
    }
  }
  return {
    added: added.filter((entry) => !used.has(entry)),
    removed: removed.filter((entry) => !used.has(entry)),
  };
}

export function textDiff(base, head) {
  const key = (entry) =>
    JSON.stringify([entry.component, entry.at.file, entry.slot, !!entry.source]);
  const oldGroups = Map.groupBy(base, key);
  const newGroups = Map.groupBy(head, key);
  const groups = new Map();
  for (const name of new Set([...oldGroups.keys(), ...newGroups.keys()])) {
    const { added, removed } = partitionMatches(
      oldGroups.get(name) ?? [],
      newGroups.get(name) ?? [],
      (entry) => JSON.stringify([entry.text, context(entry)]),
    );
    if (!added.length && !removed.length) continue;
    const component = (added[0] ?? removed[0]).component;
    if (!groups.has(component))
      groups.set(component, { component, added: [], changed: [], removed: [] });
    const group = groups.get(component);
    const sameText = pairUnique({ added, removed }, (entry) => entry.text, group.changed);
    const sameContext = pairUnique(
      sameText,
      (entry) => JSON.stringify(context(entry)),
      group.changed,
    );
    const remaining = pairUnique(sameContext, () => "", group.changed);
    group.added.push(...remaining.added);
    group.removed.push(...remaining.removed);
  }
  return [...groups.values()].sort((a, b) => a.component.localeCompare(b.component));
}
