# ADR 0039: What we guarantee: whoever stays with our tools can count on it

**Status:** Accepted
**Decision source:** the owner's decision of 30 December 2026, about 14:28Z, given to their assistant and also written
down in comment **198880** on #9457. Dutch in quotation marks is their own wording (speech to text); the English after
it is this record's rendering. *(Assistant)* marks their assistant's reading, and *(Record)* what this record adds.

## Context

It came up at the lasting IDs that stand in a script's raw text ([ADR 0040](0040-lasting-ids-under-names.md)): somebody
can take one out or change it by hand. The owner made one general rule of it.

## Decision

**Whoever uses our tools as they are meant can count on it that things go well. Whoever changes things under the hood
gets our best effort to make it work and to warn them, but no guarantee.**

"wij garanderen gewoon dat als je zolang je onze tools gebruikt en het happy pad bewandelt, dat het goed gaat. Kies jij
ervoor om van het happy pad af te stappen, dan hebben wij een best effort om het te laten werken en jou te waarschuwen.
Maar het is een best effort en geen garantie. Ik denk dat dat ook goed is als een algemene regel." ("we simply guarantee
that as long as you use our tools and walk the happy path, it goes well. If you choose to step off the happy path, we
make a best effort to let it work and to warn you. But it is a best effort and no guarantee. I think that is good as a
general rule too.")

- **Why:** "Want anders gaan wij altijd eindeloos issues krijgen. Want je kunt oneindig niet happy pats gaan bedenken."
  ("Otherwise we will always get endless issues, since you can think up unhappy paths without end.")
- **Where we see that something was changed and no longer fits,** they would like us to say so and not accept it: "het
  zou mooie zijn als we dat zien en dat we dan zeggen van hé, dit klopt niet. Wordt niet geaccepteerd." ("it would be
  nice if we see that and then say: hey, this is not right. Not accepted.")
- *(Assistant)* A script that somebody writes by hand is no change under the hood, so what the compiler promises about a
  script stays. Our `tease` program is one of our tools: a rename done with it outside the editor has to go well. The
  owner was told both at once, and went on to the next question.
- *(Record)* It takes nothing away from the checks at a security or trust boundary, which are not about whether
  somebody's own change keeps working.
