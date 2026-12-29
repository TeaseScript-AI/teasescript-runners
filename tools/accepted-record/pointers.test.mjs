import assert from "node:assert/strict";
import { test } from "node:test";

import { pointers } from "./pointers.mjs";

const README = `# Record

## Index

| entry | page | rule |
| --- | --- | --- |
| [r4-1](a.md#r4-1) | a | An old title. |
| [r4-2](b.md#r4-2) | b | Two. |
| [r4-2](b.md#r4-2) | b | Two. |
| [r4-7](a.md#r4-7) | a | Gone. |

## After
`;
const A = `# A

### r4-1

**One \`x | y\`.**

**Rule.** Old.

### section-old

**Old.**

**Changed by [r4-2](b.md#r4-2)** for the other words: old.

**Changed by [r4-2](b.md#r4-2)** for the same: again.

**Changed by [r4-1](#r4-1)** for what no newer entry says.

**Changed by the owner** (2026-10-28).
`;
const B = `# B

### r4-2

**Two.**

**Changes [r4-1](a.md#r4-1)** for its rule: see [r4-3](#r4-3) and [section-old](a.md#section-old), whose words run on past
the width of one line, so that the pointer is filled again.

**Changes [section-old](a.md#section-old)** for a part: new.

**Rule.** New.
### r4-3

**Rule.** No title.

**Changes [r4-1](b.md#r4-1)** for a wrong page.

\`\`\`
**Changes [r4-9](a.md#r4-9)** in a code block.
\`\`\`
`;
const messages = (pages) =>
  pointers(pages).findings.map(({ page, line, message }) => `${page}:${line}: ${message}`);

test("a pointer or index row that is missing, doubled, stale or without its source is found, and --write gives each the entries decide", () => {
  const pages = new Map([
    ["README.md", README],
    ["a.md", A],
    ["b.md", B],
  ]);
  const { written } = pointers(pages);
  assert.deepEqual(
    messages(pages).map((message) => message.replace(/: run node .*$/u, "")),
    [
      `b.md:17: r4-3 holds a "Changes" paragraph that is not "**Changes [ENTRY](PAGE.md#ENTRY)** for WHAT: what holds instead", with an entry of the record`,
      "a.md:3: r4-1 does not say that r4-2 changed it",
      "a.md:13: section-old says in other words than r4-2 what that changed",
      "a.md:15: section-old says twice that r4-2 changed it",
      `a.md:17: section-old holds a "Changed by" paragraph that no "Changes" paragraph gives: write "**Changes [section-old](…)** …" in the newer entry, one for each, and run node tools/accepted-record/pointers.mjs --write; or take this one out, where that entry has another number now`,
      "README.md:9: the index holds a second row of r4-2",
      "README.md:10: the index holds a row of r4-7, which is no entry",
      "README.md:7: the index's row of r4-1 is not its page and title",
      "a.md:9: section-old has no row in the index",
      "b.md:13: r4-3 has no title: begin it with a sentence in bold that says its rule",
    ],
  );
  assert.equal(
    written.get("README.md"),
    README.replace(
      /\| \[r4-1\][^]*?\n\n/u,
      `| [r4-1](a.md#r4-1) | a | One \`x \\| y\`. |
| [r4-2](b.md#r4-2) | b | Two. |
| [section-old](a.md#section-old) | a | Old. |

`,
    ),
  );
  assert.equal(
    written.get("a.md"),
    A.replace(
      "**Rule.** Old.\n",
      `**Rule.** Old.

**Changed by [r4-2](b.md#r4-2)** for its rule: see [r4-3](b.md#r4-3) and [section-old](#section-old), whose words run on
past the width of one line, so that the pointer is filled again.
`,
    )
      .replace("for the other words: old.", "for a part: new.")
      .replace("\n**Changed by [r4-2](b.md#r4-2)** for the same: again.\n", ""),
  );
  assert.equal(written.get("b.md"), B);
  // what a person has to repair is all that is left
  assert.equal(messages(written).length, 3);
});

test("--write takes out no words but a pointer's own, and settles where a line begins with bold words", () => {
  const long = "x".repeat(74);
  const older = "### r4-1\n\n**One.**\n";
  const pointer = `**Changed by [r4-2](#r4-2)** for its rule: ${long}\n**bold** words.`;
  const page = (first) =>
    `${first}\n### r4-2\n\n**Two.**\n\n**Changes [r4-1](#r4-1)** for its rule: ${long}\n**bold** words.\n`;
  const run = (first) => {
    const { findings, written } = pointers(new Map([["a.md", page(first)]]));
    const said = findings.filter(({ message }) => !/ has no row in the index/u.test(message));
    return [said.map(({ line, message }) => `${line}: ${message}`), written.get("a.md")];
  };
  const pointed = `${older}\n${pointer}\n`;
  assert.equal(run(older)[1], page(pointed));
  assert.deepEqual(run(pointed), [[], page(pointed)]);

  // (a merge by union puts the paragraph of another change right under the pointer)
  const [joined, parted] = run(`${pointed}Another change's note.\n`);
  assert.match(joined.join("\n"), /^7: r4-1 has text right under the pointer to r4-2/u);
  assert.equal(parted, page(`${pointed}\nAnother change's note.\n`));
  assert.deepEqual(run(`${pointed}\nAnother change's note.\n`)[0], []);

  // (under a full last line the note stands as if the tool had wrapped it there)
  for (const old of ["words of old.", `${"y".repeat(105)}.`]) {
    const stale = `${pointed.replace("words.", old)}Another change's note.\n`;
    const [byHand, left] = run(stale);
    assert.match(byHand.join("\n"), /^5: r4-1 says in other words than r4-2 .* by hand/u);
    assert.equal(left, page(stale));
  }
});
