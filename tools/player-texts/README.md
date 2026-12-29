# Playroom texts

Run from the repository root.

```sh
node tools/player-texts.mjs list
node tools/player-texts.mjs list --at origin/main
node tools/player-texts.mjs diff origin/main HEAD
node tools/player-texts.mjs check
node tools/player-texts.mjs check --against origin/main
node tools/player-texts.mjs check --write-pins
node tools/player-texts.mjs check --explain-inputs --json
```

`list` shows sources the extractor recognizes, with their render sites, guards, audience, mounts and quoting
documents under `docs/ui/`. Patterns use `{{ expression }}` placeholders. The audience is who can see the text.
A Debug room, Debug control or requirement for Debug availability makes the text Debug-only. Shared components
inherit the audience of each resolved mount and get a row per mount and audience.

`diff` compares text and context, including audience, conditions and named mounts. It groups changes by component
and ignores line movement. Ambiguous changes stay as additions and removals. Use `--json` on either command for
structured output. Both print the proved portion and exit 1 if a snapshot has unresolved inputs. They report the
affected ref and opaque fields separately on stderr. A commit predating the table uses the worktree table and
reports the fallback.

The Playroom maintains [text-slots.json](../../player/text-slots.json). It names visible and spoken attributes,
component prop roles, producer declarations and Debug boundaries. Document an external source at the producer and
selected field. An opaque declaration also names each destination and links the issue tracking the unchecked
authorship. An exception declaration identifies the caught operations and guards. The `originSites` table pins
each reported field to the resolved source declaration and receiving syntax site; after an edit that moves one, the
check's failure names the entry to add and the entries of that field it no longer reaches, to remove.
`check --write-pins` makes those changes, rewriting only the `originSites` block, and then checks again; while any
other failure stands it writes nothing. In a rebase conflict inside `originSites`, keep the base's side of it and run it.
`check --against REF` checks the commit `git merge REF` would make on HEAD, read from git without a checkout, so a
builder learns whether its pins hold once a change that lands first is merged. It refuses a merge with conflicts, and
one whose text tool or package files differ from the checkout it runs in, since the check runs with those.
Use `--explain-inputs` to
review the source and receiving sites, the selected field, its outcome and any failed declarations after a
structural edit. The human report groups a verified source field with all of its receiving locations.

Both HTML pages, Vue text nodes and directives, component props, Vue render calls, declared DOM text writes, and
named result and argument slots contribute to the overview. The source walk follows imports, re-exports, literal
lazy imports and module Worker URLs under `player/`, `src/` and `playground/`. The quick and full change checks use
the same input paths to schedule the check. Vue binds, local calls, assignments, finite member selections and
pattern operands use the same expression admission. HTML directives and DOM HTML writes require a proved literal
fragment. Quote matches look for exact wording in quotation marks, inline code or Markdown emphasis. Use the
[UI topic documents](../../docs/ui/PLAYROOM-UI.md) for what the person does in the flow.

For each candidate on the documented Vue/HTML, component-prop, render-call, DOM text and named producer surfaces,
the check lists statically established first-party wording and fails on unresolved values except for individually
reported opaque fields. The overview and diff can miss newly authored words in those callback, mutable state,
exception and Worker fields. Runtime issue #5842 tracks that gap. The Tease's content, raw browser and UI-library
wording, compiler diagnostics, logs, class names, `data-*`, CSS `content:` and assistive-technology speech are
outside the inventory. The Playroom's additions around those values still enter the check.

`check` also fails a player's text that holds a word the owner's term rule leaves out; [terms.mjs](terms.mjs) lists
the words and their exceptions. A word is found within one entry; a two-word term with markup between its words is not,
and what stands between double braces is read as an operand and is not checked.
