// What `integration.mjs` squashes a stacked head from, and the order it proposes for a list whose changes share paths
// (`assemble --dry-run`, #8711), read from Git's objects alone.

export class GitError extends Error {}
/**
 * The lists in which two changes that Git joins need no stack, each with the check that judges the whole file: `check`
 * runs it on what lands together, so it must be among check-changed's quick checks (`lightPlan`).
 */
export const LINE_LISTS = {
  "tools/README.md": "check:tools-readme",
  "tools/check/player-readers.txt": "check:player-readers",
  "tests/families/baseline-inputs.txt": "check:baseline-inputs",
};
export const short = (sha) => sha.slice(0, 10);
/** Whether the commit `sha` holds `ancestor`, both full SHAs: a list asks it of each pair of heads, so Git once a head. */
export const isAncestor = (ctx, ancestor, sha) => {
  if (!ctx.histories.has(sha))
    ctx.histories.set(sha, new Set(ctx.git(["rev-list", sha, "--"]).split("\n")));
  return ctx.histories.get(sha).has(ancestor);
};

/** The tree `git merge-tree` makes of `ours` and `theirs` (from `base`, if given), and the paths that conflict, if any (marked in the tree). */
export function mergeTree(ctx, ours, theirs, base) {
  const merged = ctx.spawn([
    // (the attributes, as the accepted record's merge=union (#5350), of the tree merged into, not of this checkout)
    `--attr-source=${ours}`,
    "merge-tree",
    "--write-tree",
    "--name-only",
    ...(base === undefined ? [] : [`--merge-base=${base}`]),
    ours,
    theirs,
  ]);
  if (merged.status !== 0 && merged.status !== 1)
    throw new GitError(`git merge-tree ${ours} ${theirs}: ${merged.stderr.trim()}`);
  const [tree, ...conflicts] = merged.stdout.split("\n\n")[0].split("\n");
  return merged.status === 0 ? { tree } : { tree, conflicts };
}

/**
 * The lines that differ from `from` to `to` in `paths` (none given: anywhere), as `to` has them, each
 * `{ path, line, text, was }`: `was` is the line of `from` it replaces with other numbers alone, if it does.
 */
function linesSince(ctx, from, to, paths) {
  const found = [];
  const diff = [
    "--no-renames",
    "--no-ext-diff",
    "--no-color",
    "-U0",
    "--src-prefix=a/",
    "--dst-prefix=b/",
  ];
  const said = ctx.git(["--literal-pathspecs", "diff", ...diff, from, to, "--", ...paths]);
  const unnumbered = (text) => text.replace(/\d+/gu, "0");
  let path;
  let line = 0;
  let [removed, added] = [0, 0];
  let old = [];
  for (const each of said.split("\n")) {
    const text = each.slice(1);
    if (removed > 0 && each.startsWith("-")) {
      removed -= 1;
      old.push(text);
    } else if (added > 0 && each.startsWith("+")) {
      added -= 1;
      const at = old.findIndex((was) => unnumbered(was) === unnumbered(text));
      const [was] = at === -1 ? [] : old.splice(at, 1);
      found.push({ path, line, text, was });
      line += 1;
    } else if (each.startsWith("+++ ")) path = each.slice("+++ b/".length);
    else {
      const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(each);
      if (hunk === null) continue;
      [removed, line, added] = [Number(hunk[1] ?? 1), Number(hunk[2]), Number(hunk[3] ?? 1)];
      old = [];
    }
  }
  return found;
}

/**
 * The lines in `paths` that `from`..`head` gives another number and that `tip` gives the same, as `linesSince` has them:
 * `tree`, the merge of `head` into `tip`, takes each once, without a word, also beside a conflict. A stored count that
 * both raise then stands one too low (Q-764).
 */
export function sameNumbers(ctx, { from, head, tip, tree }, paths) {
  const own = linesSince(ctx, from, head, paths).filter(({ was }) => was !== undefined);
  if (own.length === 0) return [];
  const key = ({ path, text }) => `${path}\0${text}`;
  const taken = linesSince(ctx, tip, tree, [...new Set(own.map(({ path }) => path))]).map(key);
  return own.filter((each) => {
    const at = taken.indexOf(key(each));
    if (at !== -1) taken.splice(at, 1);
    return at === -1;
  });
}

/** `lines` of `sameNumbers` as `PATH:LINE (OLD → NEW)`, the first number that differs in each, the first three lines. */
export const numbersText = (lines) => {
  const shown = lines.slice(0, 3).map(({ path, line, text, was }) => {
    const [old, now] = [was, text].map((each) => each.match(/\d+/gu));
    const at = now.findIndex((each, place) => each !== old[place]);
    return `${path}:${line} (${old[at]} → ${now[at]})`;
  });
  return shown.join(", ") + (lines.length > 3 ? ` and ${lines.length - 3} more` : "");
};

/**
 * What to compare HEAD with for its own change alone, given its base branch `on` (#9691): `{ base, from }`, the merge
 * base or, for a branch that is not on `main`, all that HEAD holds of both, one commit or the tree they merge to, and
 * `from`, which says which. A `refusal` where no one base is right: a merge that conflicts, or a rewritten `on`.
 */
export function heldBase(ctx, on, main = "origin/main") {
  const lines = (...args) => ctx.spawn(args).stdout.split("\n").filter(Boolean);
  const isOnMain = (commit) =>
    ctx.spawn(["merge-base", "--is-ancestor", commit, main]).status === 0;
  let parts = lines("merge-base", "HEAD", on);
  if (parts.length > 0 && !isOnMain(on)) {
    // (a rebase or an amend keeps a commit's author, its time and its subject)
    const own = (range) => lines("log", "--no-merges", "--format=%an %at %s", range, `^${main}`);
    const upper = new Set(own(`${on}..HEAD`));
    if (own(`HEAD..${on}`).some((line) => upper.has(line)))
      return {
        refusal:
          `HEAD holds other copies of commits of ${on}, as after a rebase: rebase onto it, or give its head from ` +
          "before as --base",
      };
    const shared = lines("merge-base", "--all", "HEAD", on);
    parts = lines("merge-base", "--independent", ...shared, ...lines("merge-base", "HEAD", main));
  }
  if (parts.length === 0) return { refusal: `HEAD and ${on} have no merge base` };
  if (parts.length === 1) return { base: parts[0], from: `merge base ${short(parts[0])}` };
  parts.sort((a, b) => isOnMain(a) - isOnMain(b));
  const held = parts.map(short).join(" and ");
  const from = `what HEAD holds of it and of ${main}: ${held}`;
  if (parts.length > 2)
    return { refusal: `no one base for ${on} (${from}): give the tree below the change as --base` };
  const { tree, conflicts } = mergeTree(ctx, ...parts);
  if (conflicts === undefined) return { base: tree, from };
  return {
    refusal:
      `no one base for ${on} (${from}; conflict on ${conflicts.join(", ")}): give a tree as --base, such as the ` +
      `first line of git merge-tree --write-tree ${held.replace(" and", "")}, which lists those files too`,
  };
}

/**
 * What a head stacked on `below` is squashed from: `below`, or, where the head's own commits hold one merge of `main`
 * and the head one best common ancestor with `main` that `below` does not, `below` merged with it, so main's part is
 * not the head's own (#5199). Any other history, or a conflict in that merge, is refused, a narrowed claim (#5214).
 */
export function stackBase(ctx, main, head, below) {
  // every best common ancestor: one alone may be a commit `below` holds too
  const unheld = ctx
    .git(["merge-base", "--all", main, head])
    .split("\n")
    .filter((sha) => !isAncestor(ctx, sha, below));
  if (unheld.length === 0) return { base: below };
  if (unheld.length > 1) {
    // the paths on which the head below and those bases conflict, pair by pair
    const commits = [below, ...unheld];
    const paths = new Set(
      commits.flatMap((ours, at) =>
        commits.slice(at + 1).flatMap((theirs) => mergeTree(ctx, ours, theirs).conflicts ?? []),
      ),
    );
    return {
      refusal: `its head holds ${unheld.length} merge bases with main that the head below does not (${unheld.map(short).join(", ")}), which conflict on: ${[...paths].join(", ") || "no path"} (#5214)`,
    };
  }
  const merges = ctx
    // (main's own merges, its landings since the head below's base, are not the head's)
    .git(["rev-list", "--merges", head, `^${below}`, `^${main}`])
    .split("\n")
    .filter(
      (sha) =>
        sha !== "" &&
        ctx
          .git(["rev-list", "--parents", "-n", "1", sha])
          .split(" ")
          .slice(1)
          .some((parent) => isAncestor(ctx, parent, main) && !isAncestor(ctx, parent, below)),
    );
  if (merges.length > 1)
    return {
      refusal: `its own commits hold ${merges.length} merges of main (${merges.map(short).join(", ")}), where one is supported (#5214)`,
    };
  const { tree, conflicts } = mergeTree(ctx, below, unheld[0]);
  if (conflicts !== undefined)
    return {
      refusal: `the main its head holds, ${short(unheld[0])}, conflicts with the head below: ${conflicts.join(", ")} (#5214)`,
    };
  return { base: tree };
}

/** The orders kept of each length while the best is sought: every one of them up to 14 changes that conflict. */
const KEPT = 4000;

/**
 * An order of `nodes`, each `{ after: Set, conflicts: Map }` by their places in it, in which each stands after those it
 * must (`after`), and the fewest paths conflict: a path counts once for a change, whichever of
 * the earlier ones it conflicts with. Where nothing tells two apart they stay in the order given.
 */
function fewestConflicts(nodes) {
  const conflicting = [...nodes.keys()].filter((at) => nodes[at].conflicts.size > 0);
  let kept = [{ order: [], cost: 0 }];
  for (let length = 0; length < conflicting.length; length += 1) {
    const next = new Map();
    for (const { order, cost } of kept)
      for (const at of conflicting) {
        const { after, conflicts } = nodes[at];
        if (order.includes(at)) continue;
        if (conflicting.some((each) => after.has(each) && !order.includes(each))) continue;
        const { size } = new Set(order.flatMap((each) => conflicts.get(each) ?? []));
        const now = cost + size;
        const key = [...order, at].sort((a, b) => a - b).join();
        if (!(next.get(key)?.cost <= now)) next.set(key, { order: [...order, at], cost: now });
      }
    kept = [...next.values()].sort((a, b) => a.cost - b.cost).slice(0, KEPT);
  }
  // (the others among them, each as early as those it must stand after let it)
  const [{ order: found }] = kept;
  const order = [];
  while (order.length < nodes.length)
    order.push(
      [...nodes.keys()].find(
        (at) =>
          !order.includes(at) &&
          [...nodes[at].after].every((each) => order.includes(each)) &&
          (!found.includes(at) ||
            found.slice(0, found.indexOf(at)).every((each) => order.includes(each))),
      ),
    );
  return order;
}

/** The paths that differ over `range`, two commits or trees or one `a...b`. */
const pathsSince = (ctx, ...range) =>
  ctx
    .git(["diff", "--name-only", "--no-renames", "-z", ...range])
    .split("\0")
    .filter(Boolean);

/**
 * Moves each of `nodes` that another one's branch merges with an earlier listed one, neither standing on the other, to
 * that merge (`node.head`): a head is squashed from the last listed one it holds, so at its own head the lines of the
 * earlier one count as that branch's. A merge with other work below it is not theirs, and moves none. Returns a line for
 * each, of two branches that merge the same two for the first alone.
 */
function movedToMerges(ctx, nodes, main) {
  const lines = [];
  const held = new Map();
  const commits = ctx
    .git([
      "rev-list",
      "--parents",
      "--topo-order",
      "--reverse",
      ...nodes.map(({ head }) => head),
      `^${main}`,
    ])
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "));
  for (const [sha, ...parents] of commits) {
    const below = new Set(parents.flatMap((parent) => [...(held.get(parent) ?? [])]));
    const own = nodes.find(({ head }) => head === sha);
    const tops = nodes.filter(
      (node) =>
        below.has(node) &&
        ![...below].some((other) => held.get(other.head).has(node) && other !== node),
    );
    const last = tops.at(-1);
    // (at the merge that joins them, not at what stands on it)
    const joined = parents.some((parent) => tops.every((top) => held.get(parent)?.has(top)));
    if (own === undefined && tops.length > 1 && !joined) {
      const beside = tops
        .slice(0, -1)
        .map(({ key }) => key)
        .join(" and ");
      const others = [...tops.map(({ head }) => head), main].map((head) => `^${head}`);
      if (ctx.git(["rev-list", "--no-merges", sha, ...others]) === "") {
        lines.push(
          `${last.key}: list it at ${sha}, where it is merged with ${beside}, not at its own head ${last.head}`,
        );
        last.head = sha;
      } else
        lines.push(
          `${last.key}: merge ${beside} into it and list that merge: a later change stands on both, and merges them at ${sha} above work of its own`,
        );
    }
    held.set(sha, own === undefined ? below : below.add(own));
  }
  return lines;
}

/**
 * How `changes`, each `{ key, head }`, can stand on each other on `main`: `lines` to print, none where no two of them
 * share a path without one standing on the other (one of `LINE_LISTS` counts where they conflict); `atPath(a, b, path)`,
 * what two of them do at a path both touch.
 */
export function stackOrder(ctx, changes, main) {
  const nodes = changes
    .filter(({ head }) => ctx.spawn(["cat-file", "-e", `${head}^{commit}`]).status === 0)
    .filter(({ head }) => !isAncestor(ctx, head, main))
    .map(({ key, head }) => ({ key, head }));
  const lines = nodes.length === 0 ? [] : movedToMerges(ctx, nodes, main);
  for (const [at, node] of nodes.entries()) {
    node.after = new Set(
      nodes.flatMap(({ head }, other) =>
        other !== at && isAncestor(ctx, head, node.head) ? [other] : [],
      ),
    );
    node.conflicts = new Map();
  }
  // (the one below that itself stands on the most)
  const highest = (all) =>
    [...all].reduce(
      (best, at) =>
        best === undefined || nodes[at].after.size > nodes[best].after.size ? at : best,
      undefined,
    );
  for (const node of nodes) {
    node.paths = new Set(pathsSince(ctx, `${main}...${node.head}`));
    const onto = mergeTree(ctx, main, node.head);
    node.tree = onto.tree;
    node.onMain = onto.conflicts ?? [];
  }
  const unknownAt = (pair, path) => pair.some((at) => nodes[at].onMain.includes(path));
  // (two branches that each hold a copy of one commit, as of the change both began on, set nothing twice: a rebase and
  // a cherry-pick keep its author's date)
  const setBy = ({ head }, { path, text }) =>
    ctx.git(["log", "-1", "--format=%an %at %s", `-S${text}`, `${main}..${head}`, "--", path]);
  const copied = (one, two, line) =>
    setBy(one, line) !== "" && setBy(one, line) === setBy(two, line);
  const shared = nodes.flatMap((node, at) =>
    nodes.slice(0, at).flatMap((other, before) => {
      const common = [...node.paths].filter((path) => other.paths.has(path));
      if (common.length === 0 || node.after.has(before) || other.after.has(at)) return [];
      // (from the change that both stand on, whose lines are neither's)
      const both = highest([...node.after].filter((each) => other.after.has(each)));
      const base = both === undefined ? main : nodes[both].tree;
      const { tree, conflicts: met = [] } = mergeTree(ctx, other.tree, node.tree, base);
      const paths = common.filter((path) => !Object.hasOwn(LINE_LISTS, path) || met.includes(path));
      if (paths.length === 0) return [];
      return [
        {
          pair: [before, at],
          paths,
          conflicts: met.filter((path) => !unknownAt([at, before], path)),
          numbers: sameNumbers(
            ctx,
            { from: base, head: node.tree, tip: other.tree, tree },
            paths,
          ).filter((each) => !copied(node, other, each)),
        },
      ];
    }),
  );
  const between = (one, two) => shared.find(({ pair }) => pair.includes(one) && pair.includes(two));
  // (what a change below has with `other` already, and what this one adds to it merges: named there alone)
  const heldBelow = (at, other, path) => {
    const below = highest(nodes[at].after);
    if (below === undefined || !between(below, other)?.conflicts.includes(path)) return false;
    const added = mergeTree(ctx, nodes[other].tree, nodes[at].tree, nodes[below].tree);
    return !added.conflicts?.includes(path);
  };
  for (const {
    pair: [one, two],
    conflicts,
  } of shared) {
    const named = conflicts.filter(
      (path) => !heldBelow(one, two, path) && !heldBelow(two, one, path),
    );
    if (named.length === 0) continue;
    nodes[one].conflicts.set(two, named);
    nodes[two].conflicts.set(one, named);
  }
  const atPath = (a, b, path) => {
    const [one, two] = [a, b].map((key) => nodes.findIndex((node) => node.key === key));
    const { paths, conflicts, numbers } = between(one, two) ?? {};
    if (paths === undefined) return "";
    if (unknownAt([one, two], path))
      return "; whether they conflict there is not known, as one conflicts with main there";
    const same = numbers.filter((each) => each.path === path);
    const twice =
      same.length === 0
        ? ""
        : `; both set ${numbersText(same)}, which a merge keeps once: a count that both raise must count both`;
    if (conflicts.includes(path)) return ` and conflict there${twice}`;
    // (a file that one of them moves: Git names the conflict at its new place)
    const elsewhere = conflicts.filter((each) => !paths.includes(each));
    return (
      (elsewhere.length > 0 ? ` and conflict in ${elsewhere.join(", ")}` : ", which merges") + twice
    );
  };
  if (shared.length === 0) return { lines, atPath };
  for (const { key, onMain } of nodes)
    if (onMain.length > 0)
      lines.push(
        `${key} conflicts with main in ${onMain.join(", ")}: whether it conflicts with another there is not known`,
      );
  // (those tied by a path they share or a stack, as the one below changes which conflict)
  const groups = [];
  for (const at of nodes.keys()) {
    const tied = groups.filter((group) =>
      group.some(
        (other) =>
          nodes[at].after.has(other) ||
          nodes[other].after.has(at) ||
          shared.some(({ pair }) => pair.includes(at) && pair.includes(other)),
      ),
    );
    for (const group of tied) groups.splice(groups.indexOf(group), 1);
    groups.push([...tied.flat(), at].sort((a, b) => a - b));
  }
  groups.sort(([a], [b]) => a - b);
  const alone = groups.filter((group) => group.length === 1).flat();
  lines.push(
    "an order to stack them in, with the fewest conflicts (two that share a path land only with one standing on the other):",
  );
  for (const group of groups.filter(({ length }) => length > 1)) {
    const order = fewestConflicts(
      group.map((at) => ({
        after: new Set([...nodes[at].after].map((each) => group.indexOf(each))),
        conflicts: new Map(
          [...nodes[at].conflicts].map(([other, paths]) => [group.indexOf(other), paths]),
        ),
      })),
    ).map((each) => group[each]);
    lines.push(`  ${order.map((at) => nodes[at].key).join(" ")}`);
    for (const [place, at] of order.entries())
      for (const other of order.slice(0, place)) {
        const paths = nodes[at].conflicts.get(other);
        if (paths !== undefined)
          lines.push(
            `    ${nodes[at].key} conflicts with ${nodes[other].key} in ${paths.join(", ")}`,
          );
      }
  }
  if (alone.length > 0) lines.push(`  side by side: ${alone.map((at) => nodes[at].key).join(" ")}`);
  return { lines, atPath };
}
