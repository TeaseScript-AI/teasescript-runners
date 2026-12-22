// The family of ways into a root label from a function region (#4438): each way in crossed with where its site and the
// label stand; per way in a site that never runs, a dead `goto`, a site after `return`, two sites that meet, a site at a
// label only a block reaches; and single rows of more than one edge, region or `goto` (`twoEdges` to `deadThenLive`).
// Each source binds `a` (or `b`) before its sites. The played jumps reach the label before `v` is bound.

type Way = "timer" | "button" | "mediaAt" | "mediaCompact" | "mediaFinish" | "function";
type From = "root" | "function" | "block" | "scope";
type Label = "afterLet" | "afterExit";
type Variant =
  | "plain"
  | "unreachable"
  | "deadGoto"
  | "siteUnreached"
  | "twoSites"
  | "chained"
  | "twoEdges"
  | "twoCues"
  | "twoRegions"
  | "deadThenLive";

interface LabelWay {
  readonly way: Way;
  readonly from: From;
  readonly label: Label;
  readonly variant: Variant;
}

const WAYS: readonly Way[] = [
  "timer",
  "button",
  "mediaAt",
  "mediaCompact",
  "mediaFinish",
  "function",
];
const FROM: readonly From[] = ["root", "function", "block", "scope"];
const LABELS: readonly Label[] = ["afterLet", "afterExit"];

const indent = (text: string): string => text.replace(/^(?=.)/gm, "    ");

function creatorOf(way: Exclude<Way, "function">, body: string): string {
  switch (way) {
    case "timer":
      return `timer async 100 ms {\n${body}}\n`;
    case "button":
      return `showPermanentButton "B" {\n${body}}\n`;
    case "mediaAt":
      return `playAudio async "a.mp3" {\n    at 100 ms {\n${indent(body)}    }\n}\n`;
    case "mediaCompact":
      return `playAudio async "a.mp3" {\n${body}}\n`;
    case "mediaFinish":
      return `playAudio async "a.mp3" {\n    finish {\n${indent(body)}    }\n}\n`;
  }
}

/**
 * The row's source, saying `read` after the label (`null`: no variable), or `null` where no source writes the
 * combination: a function called in an `if`, with the label after the `let`, whose unfinished `let` would be a local.
 */
export function labelWaySource(row: LabelWay, read: string | null = null): string | null {
  const { way, from, label, variant } = row;
  const jump =
    variant === "deadGoto"
      ? way === "function"
        ? "    return 1\n    goto done\n"
        : "    exit\n    goto done\n"
      : "    wait 300 ms\n    goto done\n";
  const said = read === null ? "arrived" : `arrived \${${read}}`;
  const after = `label done\nsay "${said}", instant\nwait 1 s\nsay "after", instant\nexit`;
  if (variant === "twoEdges") {
    // The first edge leads to `other` and never runs (the cue lies past the medium's end; `n` is 0); the second runs.
    const start =
      way === "function"
        ? "function jumps(n) {\n    wait 300 ms\n    if n > 0 {\n        goto other\n    }\n    goto done\n}\nlet a = 1\nlet v = jumps(0)"
        : 'let a = 1\nplayAudio async "a.mp3" {\n    at 5000 ms {\n        goto other\n    }\n    finish {\n        goto done\n    }\n}\nlet v = askText("q")';
    return `${start}\nexit\nlabel other\nsay "other", instant\nexit\n${after}\n`;
  }
  if (variant === "twoCues")
    // Two cues of one medium to two labels; the first jumps only if `a > 1`, so the second's jump to `done` is played.
    return `let a = 1\nplayAudio async "a.mp3" {\n    at 50 ms {\n        if a > 1 {\n            goto other\n        }\n    }\n    at 150 ms {\n        goto done\n    }\n}\nlet v = askText("q")\nexit\nlabel other\nsay "other", instant\nexit\n${after}\n`;
  if (variant === "twoRegions")
    // Two timers' regions to `done`, made before and after `let b`; the first jumps during the `wait`.
    return `let a = 1\ntimer async 100 ms {\n    goto done\n}\nwait 1 s\nlet b = 1\ntimer async 100 ms {\n    goto done\n}\nlet v = askText("q")\nexit\n${after}\n`;
  if (variant === "deadThenLive")
    // In one region, a `goto` of `done` after `return`, then a played one.
    return `function jumps(n) {\n    if n > 0 {\n        return 1\n        goto done\n    }\n    wait 300 ms\n    goto done\n}\nlet a = 1\nlet v = jumps(0)\nexit\n${after}\n`;
  if (variant === "chained") {
    // The site at `stage`, which only the timer's `goto` reaches, while `let v` waits; then `let w` waits.
    const start =
      way === "function" ? `function jumps {\n${jump}    return 1\n}\nlet a = 1` : "let a = 1";
    const site =
      way === "function" ? "let w = jumps()" : `${creatorOf(way, jump)}let w = askText("r")`;
    return `${start}\ntimer async 100 ms {\n    goto stage\n}\nlet v = askText("q")\nexit\nlabel stage\n${site}\nexit\n${after}\n`;
  }
  const lines = [variant === "twoSites" ? "let b = 1" : "let a = 1"];
  let wait = 'askText("q")';
  if (way === "function") {
    lines.unshift(`function jumps {\n${jump}    return 1\n}`);
    if (variant === "twoSites") {
      lines.push("timer async 100 ms {\n    wait 200 ms\n    jumps()\n}", "let a = 1");
      wait = "jumps()";
    } else if (variant === "siteUnreached") {
      lines.unshift("function outer {\n    return 1\n    let q = jumps()\n}");
      wait = "outer()";
    } else if (variant === "unreachable") {
      // The way's site after `exit`, below.
    } else if (from === "root") wait = "jumps()";
    else if (from === "function") {
      lines.unshift("function outer {\n    return jumps()\n}");
      wait = "outer()";
    } else if (from === "block")
      lines.push("timer async 100 ms {\n    wait 200 ms\n    jumps()\n}");
    else if (label === "afterLet") return null;
    else lines.push(`if a > 0 {\n    let x = 2\n    jumps()\n    say "x \${x}", instant\n}`);
  } else {
    const creator = creatorOf(way, jump);
    // Two calls of `make`: in a timer's block made after `let b` (`{b}`, numbered after the root) and in the root after
    // `let a` (`{a, b}`, numbered first).
    if (variant === "twoSites")
      lines.push(
        `function make {\n${indent(creator)}}`,
        "timer async 10 ms {\n    make()\n}",
        "let a = 1",
        "make()",
      );
    else if (variant === "siteUnreached")
      lines.push(`function make {\n    return\n${indent(creator)}}\nmake()`);
    else if (from === "root") lines.push(creator.trimEnd());
    else if (from === "function") lines.push(`function make {\n${indent(creator)}}\nmake()`);
    else if (from === "block") lines.push(`timer async 50 ms {\n${indent(creator)}}`);
    else lines.push(`if a > 0 {\n    let x = 2\n${indent(creator)}    say "x \${x}", instant\n}`);
  }
  if (variant === "unreachable") {
    const site = way === "function" ? "let w = jumps()" : lines.pop()!;
    return `${lines.join("\n")}\nlet v = ${wait}\nsay "on", instant\n${after}\nexit\n${site}\n`;
  }
  if (label === "afterLet")
    return `${lines.join("\n")}\nlet v = ${wait}\nsay "unreachable", instant\n${after}\n`;
  return `${lines.join("\n")}\nlet v = ${wait}\nexit\n${after}\n`;
}

/** Every row: the axes' product, then per way in one row of each other variant, then the single rows. */
export function labelWays(): readonly LabelWay[] {
  const rows: LabelWay[] = [];
  for (const way of WAYS) {
    for (const from of FROM)
      for (const label of LABELS) rows.push({ way, from, label, variant: "plain" });
    rows.push({ way, from: "root", label: "afterLet", variant: "unreachable" });
    rows.push({ way, from: "root", label: "afterLet", variant: "deadGoto" });
    rows.push({ way, from: "function", label: "afterLet", variant: "siteUnreached" });
    rows.push({ way, from: "function", label: "afterExit", variant: "twoSites" });
    rows.push({ way, from: "root", label: "afterExit", variant: "chained" });
  }
  for (const way of ["mediaFinish", "function"] as const)
    rows.push({ way, from: "root", label: "afterExit", variant: "twoEdges" });
  rows.push({ way: "mediaAt", from: "root", label: "afterExit", variant: "twoCues" });
  rows.push({ way: "timer", from: "root", label: "afterExit", variant: "twoRegions" });
  rows.push({ way: "function", from: "root", label: "afterExit", variant: "deadThenLive" });
  return rows;
}

export const labelWayTitle = (row: LabelWay): string =>
  `${row.way}:${row.from}:${row.label}${row.variant === "plain" ? "" : `:${row.variant}`}`;
