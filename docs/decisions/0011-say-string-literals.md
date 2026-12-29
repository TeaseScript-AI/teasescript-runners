# ADR 0011: `say` and string literals

**Status:** Accepted. Not built: #9308, [`say x` and `"${x}"` show the same](#say-x-and-x-show-the-same); #9310,
[a message's markup is GitHub's Markdown](#a-messages-markup-is-githubs-markdown)

## Decision

TeaseScript has one quote-based string family. `"..."` is single-line and `"""..."""` is a multiline block string.
Both forms support `${expression}` interpolation and the shared escapes `\\`, `\"`, `\n`, `\r`, `\t`, and `\${`.
Backticks are ordinary string content and do not delimit strings.

A physical LF or CRLF anywhere inside a single-line string's source extent is invalid. Block-string physical LF and
CRLF endings normalize to `\n`. The accepted syntax specification defines the complete dedent rule and edge cases.

`say` accepts strings through the general expression model. It uses the current default speaker;
`say as <speakerIdentifier>` overrides the speaker for one message.
[ADR 0032](0032-speakers-as-objects.md) decision 5 puts a `speak as` block before the default speaker when #7203 builds
it.

### `say x` and `"${x}"` show the same

For every kind of value, without exceptions; a list gives one random element in both (owner, 2026-12-29; #9308): "In
principe moet een variabele in die dollar teken met haakjes hetzelfde werken als een SAY kale variabele" (in principle a
variable in that dollar sign with brackets should work the same as a bare variable in a `say`).

Asked whether a bare `say petNames` gives one random element, just like `${}`, or the whole list as now, they chose the
first: "Vraag 2. Kies ik ook optie aan, net als net als jij" (question 2, I choose option A too, just like you). They
were shown with it:

```text
say "${mistress} is watching you."   // Mistress Vera is watching you.
say petNames                         // puppy
say "Good ${petNames}"               // Good toy (shown to them as "toy")
```

- a speaker shows the name above their messages; told right after their choice: `displayName`, else title, first and last
  name, as far as filled in;
- an object shows `{ name: "front" }`, and a timer or a sound a short description;
- `join` shows the player the whole list;
- October's reason to show it in `say`, handy while debugging, falls away with a `dump` command, shown beside both
  options. `dump` itself is only considered (#9309).

They were told what it costs: whoever writes `"Hi ${door}"` and means `${door.name}` gets no error any more, and sees it
only in play.

This replaces their decisions of 3 and 4 October (#511), that `say` shows a whole list and shows a speaker as
`<speaker mistress>`, and of 29 November, that a list holding an object is a compile error in a sentence.

The assistant's reading, not the owner's words: a kind they were not shown, such as a range or a message handle, shows in
both as `say` shows it today.

Not decided: an empty list. They saw that `say []` shows `[]` today and that `"${[]}"` stops the Tease, and were not
asked which it becomes.

### A message's markup is GitHub's Markdown

[GitHub's Markdown](https://github.github.com/gfm/) as in a GitHub comment, where every new line stays a new line, with
these differences (owner, 2026-12-29; #9310):

- HTML shows as plain text;
- our own `[color]`, `[bg]`, `[u]`, `[size]` and `[weight]` stay;
- a picture by address, `![text](https://…)`, shows as a link and is not loaded by itself.

"Ja, laten wij getup volgen, dat lijkt mij het beste" (yes, let us follow GitHub, that seems best to me; "getup" is GitHub
through speech-to-text). On the picture: "Ik kies op optie A hier zo" (I choose option A here), a link, over B, loading it
at once, by which that site could see the player's IP address without a click.

What they want it for: "iets wat agents kennen, zonder dat ze het hoeven te leren" (something agents know, without having
to learn it), "niet allemaal losse regeltjes" (not all kinds of loose rules), and no questions to them on whether our
Markdown should support something.

They were told that text right under a list belongs to its last item unless a blank line stands between.

**It differs from GitHub in six more places, and the rest stays as on GitHub** (owner, later the same day; #9310). They
went through a picture of seven messages, GitHub beside the advice, and took the advice at each: "Dus dat is optie A
kies ik daarbij" (so I choose option A there).

Four of GitHub's forms are ordinary text:

- text with four spaces or a tab in front, which GitHub can make a code block. They had found it odd that spaces can do
  that;
- `---` or `===` under a line, which makes that line a heading: `---` is a line across, `===` is text;
- `[Anna]: Hello`, which GitHub hides as the address of a link;
- a single `~`, as in `10~20 or 5~6 minutes`, which strikes through the text between two of them.

Code between two lines of three backticks, `# Round 1`, `[text](https://…)`, and `~~text~~` keep working.

Two rules are our own:

- **A numbered list shows the numbers as written:** 3, 2, 1 stays 3, 2, 1, where GitHub shows 3, 4, 5, and also right
  under a line of text. Where every item is written `1. `, it counts on as on GitHub, which they had called a
  good idea.
- **Blank lines inside a message stay,** for suspense between "Wait..." and "Now!"; GitHub makes one small gap of them.

They could also have taken only the four forms (B), by which a countdown shows 3, 4, 5 and blank lines shrink to one
small gap, or only the code block (C), by which `[Anna]: Hello` can vanish without a trace.

The assistant's reading, not the owner's words: what belongs to GitHub's website and not to its Markdown, such as `@name`
and `#123`, is no part of this, `escapeMarkup()` and reading time keep what they promise, and only an `http` or `https`
address becomes a link ([ADR 0034](0034-a-website-is-a-link-in-a-message.md)).

The study's readings, not the owner's words: a footnote (`[^1]`) is ordinary text too; another number that every
item repeats counts on as `1. ` does; 1, 1, 3 stays 1, 1, 3; blank
lines at the start and end of a message go; `:heart:` stays as typed; and a mail address becomes a link, as on GitHub,
against the reading above.

## Rationale and consequences

One delimiter family removes the plain-string/template distinction while keeping interpolation available in ordinary
text. The explicit block form makes source newlines visible and predictable, and deterministic dedent lets blocks
follow surrounding TeaseScript indentation. The change intentionally removes backtick templates and implicit
physical-newline-to-space folding during the language/runtime POC.

Strings without interpolation still lower to the existing literal plan expression. Interpolated strings still lower
to the existing `template` plan expression, so this source and AST change does not alter the versioned instruction-plan,
snapshot, or checkpoint formats. Playroom message text preserves resulting newlines when rendered.

This decision replaces ADR 0011's 2026-07-21 selection of double-quoted plain strings and backtick interpolation
templates. Existing source must migrate to the quote-based forms; no compatibility alias is retained.
