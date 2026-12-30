# Syntax design and review guide

- **Use when:** discussing how to extend TeaseScript, or creating, designing, proposing or reviewing syntax: a new form,
  a change to an accepted one, or a family of forms. This guide is for creating syntax as well as reviewing it: read it
  when extending the language so you understand what TeaseScript is meant to be and can think along about what fits the
  language (owner, 2026-12-18). The goal is the [language design intent](TEASESCRIPT.md#language-design-intent) and
  [Product scope](PRODUCT.md): creators turn an idea into an interactive story, including people who have never
  programmed (no prior development experience is assumed); they write a story without worrying about how things work
  under the hood; what a feature promises holds everywhere; and a beginner gets an easy start and then programs by feel
  within fixed, natural patterns, with room for experienced developers (low floor and high ceiling; a direction, not a
  hard requirement). This guide builds on that intent and does not repeat it.
- **Does not define:** syntax or semantics, which
  [`accepted-syntaxes-v30.md`](specifications/accepted-syntaxes-v30.md) and the accepted ADRs define; the wording of a
  message, which [Messages](DIAGNOSTICS.md#messages) defines; or how the editor or the Playroom shows a message and how
  the person recovers from it, which is UI work ([UI guide](ui/DESIGN-AND-REVIEW-UI.md)). New syntax still needs
  the owner's explicit acceptance, and a proposal reaches the owner with its cases played as
  [Requirement authority](DEVELOPMENT-WORKFLOW.md#requirement-authority-and-review-proportionality) says. It is well
  considered and rests on what is shown to work best for creators, not on a first idea. Meanwhile a prototype may use
  temporary syntax to make things work; none of it lands before the owner's yes (owner, 2026-12-23).

## Perspectives and starter questions

When discussing an extension, creating syntax or reviewing a proposal, think and judge from the view of language
designers and schools whose vision fits the situation and TeaseScript's goals (owner, 2026-12-05, #5548); the tables
below are a start, not the list (owner, 2026-12-18, #5496). Each designer stands for their whole body of work as you
know it, and the question beside a name is only a means, where a view starts rather than the bar or its limit (owner,
2026-12-18, #5496). At each choice, while discussing and designing and not only in review, ask what they would do here
and whether they would be satisfied, and bring in any other relevant designer whose vision fits the question.

| From | Starter question |
| --- | --- |
| **Jon Ingold**, ink | Can a creator write the scene first, in reading order, and add a choice, a rejoin or later state without rebuilding it? |
| **Felienne Hermans**, Hedy | What does the next step assume a creator already understands, and does it bring more than one new idea? |
| **Anders Hejlsberg**, TypeScript | Do completion, the compiler's checks and the language agree, so that each implemented form compiles where completion offers it? |
| **Evan Czaplicki**, Elm | Does the first message a mistake in the form gets tell the creator how to go on? |

**Countercheck, Graham Nelson**, Inform 7: where the form reads like ordinary English, does an ordinary sentence suggest
only what the grammar accepts, or does it invite near-synonyms and word orders that the parser refuses?

**Additional checks:**

- **The form's family (compiler coordinator, adopted by the owner's assistant, 2026-12-05):** within its family, does
  the form give the same thing the same way as its siblings (order, named and positional parts, units, defaults), and
  does it add a second spelling of something a creator can already write?
- **The engine countercheck (compiler coordinator, adopted by the owner's assistant, 2026-12-05):** where the form can
  wait for the player or the clock, can a creator see from the source where the script stops, and is each such place one
  the engine can save and resume?
- **Typing is no argument (owner, 2026-11-29, 2026-12-01):** that a form is longer to type does not count against it,
  since the editor will have a good autocomplete that takes that work away. How well it reads does count.
- **Parentheses (owner, 2026-12-30):** a name after a dot has `()` when it does something or makes something new, and
  none when it is what a thing has ([ADR 0042](decisions/0042-parentheses.md)).

## Three scenes

The owner's intent, the perspectives and the means above are tried on three scenes written with the form (owner,
2026-12-05):

1. **A first playable scene:** what a creator who has never programmed writes first, relying on defaults.
2. **A later change to it:** the same scene with a choice added, a branch moved or a default overridden, read as a
   diff.
3. **An advanced version:** explicit settings, function calls or a TypeScript library, still reading as the same
   language and growing out of the first scene rather than replacing it.

One way to try a scene, for example: read its finished source with the completion list closed, then open the list
again and see whether the next valid step can be found.

The answers come from the scenes, the grammar and the messages. The project has no users, so no question rests on how
creators behave, such as whether they repeat a mistake after a correct message (owner, 2026-12-05).

## Messages

For each form, ask whether a mistake in it can be reported clearly, in the language's own words, with the message
worded as [Messages](DIAGNOSTICS.md#messages) says (owner, 2026-12-05). Representative mistakes, for example, are a
part left out, a wrong order or a value of the wrong type.

Also ask which mistakes in the form are themselves valid source with another meaning, since those get no message and the
form has to rule them out, not the message (compiler coordinator, adopted by the owner's assistant, 2026-12-05).

## The designers

This table is a starting set of designers whose whole bodies of work inform TeaseScript's syntax, not a closed list
(owner, 2026-12-18, #5496). Each row notes what fits the language design intent and what was another language's
answer, or no longer holds for creators who write mostly by hand with completion, some with agents (owner, 2026-12-05).

| Designer | Kept | Left out |
| --- | --- | --- |
| **Jon Ingold**, [ink](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md) | Draft in reading order, then add a branch, a rejoin or later state without reorganizing the scene; a changed choice stays readable in a diff. | Ink's punctuation and its default text-first source model. |
| **Joseph Humfrey**, [ink](https://www.gdcvault.com/play/1022944/Ink-The-Narrative-Scripting-Language) | The source a creator writes stays recognizable in what they try and inspect. | Ink's Unity-oriented integration and separate runtime API; TeaseScript keeps its own deterministic state and pause and resume. |
| **Felienne Hermans**, [Hedy](https://hedy.org/research/Hedy_A_Gradual_Language_for_Programming_Education_2020.pdf) | One new idea at a time, introduced through examples. | Syntax that changes from level to level: TeaseScript's forms stay stable, so a first project stays valid as its creator advances. |
| **Anders Hejlsberg**, [TypeScript](https://github.com/microsoft/TypeScript-wiki/blob/main/TypeScript-Design-Goals.md) | Language and editor designed together: completion, signatures and checks from the same language facts, responsive while typing. | Fully erasable types and fidelity to JavaScript: TeaseScript still checks outside values when it runs. Quick completion does not remove the cost of reading an option. |
| **Evan Czaplicki**, [Elm](https://elm-lang.org/news/compiler-errors-for-humans) | The compiler as assistant: point at the source, name the operand or rule in the creator's words, give the next sound step. | Elm's terminal colours, banners and long examples; a correction stated as what the creator meant, where a question ("Did you mean …?") or a suggestion proved valid at its place stays (compiler coordinator, adopted by the owner's assistant, 2026-12-05). |
| **Graham Nelson**, [Inform 7](https://worrydream.com/refs/Nelson_G_2006_-_Natural_Language,_Semantic_Analysis_and_Interactive_Fiction.pdf) | Story words that mean the same to the creator and in the story. | A controlled English subset with a parser world model, and English-looking near-synonyms that mean nothing to the grammar. |
| **Guido van Rossum**, [Python](https://www.python.org/doc/essays/cp4e/) | A readable entry path; short runnable examples beside the rules they teach; explicit forms for surprising effects and overrides. | Dynamic typing and a mature ecosystem's compatibility concerns. |
| **Tony Hoare**, [null references](https://www.infoq.com/presentations/Null-References-The-Billion-Dollar-Mistake-Tony-Hoare/) | Absence is not a member of every type: a value known to be present differs from one whose absence the creator must handle. | Universal implicit null, and formal notation or hand proofs on a beginner's path. |
| **Seymour Papert**, [Logo](https://www.media.mit.edu/publications/mindstorms/) | A first thing that matters to its maker, with each instruction's effect visible at once. | The turtle and school geometry. |
| **Mitchel Resnick**, [Scratch](https://edpt200.mcgill.ca/newreadings/Scratch-CACM-final.pdf) | Low floor, high ceiling and wide walls: many kinds of stories from the same core concepts. | Blocks that rule out syntax mistakes: TeaseScript stays text, readable outside the editor, with completion and examples instead. |
| **Shriram Krishnamurthi**, [Pyret](https://pyret.org/) | A worked example that teaches a rule differs from a test that catches the rule breaking. | Classroom exercises and Pyret's built-in test notation. |
| **Chris Klimas**, [Twine and Chapbook](https://chrisklimas.com/blog/2019-06-21-twine-past-present-future/) | Write a passage, connect it and play it at once, then add variables to the same playable work; recipes for tasks that reference pages cannot teach. | Several macro dialects and a browser JavaScript escape route: TeaseScript has one language and its library boundary. |
| **Roberto Ierusalimschy, Luiz Henrique de Figueiredo and Waldemar Celes**, [Lua](https://www.lua.org/doc/hopl.pdf) | A small language with a clear extension boundary; a special form earns its place by the repeated authoring work it removes. | Dynamic metaprogramming and host-defined capabilities, which would hide what the compiler understands and what the engine can resume. |
