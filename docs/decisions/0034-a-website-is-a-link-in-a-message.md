# ADR 0034: A website is a link in a message

**Status:** Accepted; not yet built
**Decision source:** the owner's decision of 24 December 2026, relayed by his assistant and written down in two
comments on #8610: **171070** and **171119**. Dutch in quotation marks is his own wording (speech to text; "watchdis" is
the example `[Watch this](…)` he was shown); the English after it is this record's rendering. *(Assistant)* marks what
the comments give as his assistant's account.

Not built: #8610

## Decision

**`openUrl` goes out of TeaseScript.** "Ik stel voor dat je gewoon de watchdis gebruikt. [...] Dan open URL er maar uit"
("I propose that you just use the 'watch this'. [...] Then just take openUrl out") (171070). A website is an
ordinary link in a message, which works today:

```tease
say "[Watch this](https://example.com/video)"
```

**Every web address is allowed,** also one that the script works out (171070). "Wat kan mij uitschelen van welke
adressen tease opent?" ("What do I care which addresses a Tease opens?") (171070)

**The player can read where a link goes before following it:** "dat je de link kunt lezen, de URL, de volledige link"
("that you can read the link, the URL, the whole link") (171119). On a computer the address shows when the mouse is over
the link; the tooltip is his means for it. What a phone does is not settled (171119).

What he was shown, and accepted (*Assistant*, 171070):

- The script no longer waits until the website is open; where it must wait, a button after the link does it.
- A choice no longer opens a website by itself.

## What it replaces

The owner decisions of 2026-10-13 on `openUrl` in
[V30 §33](../specifications/accepted-syntaxes-v30.md#33-browser-api-file-folder-camera-and-url-references), its wait
until the URL is open included (171070). Their limit to `http` and `https` stays for a link: he spoke of websites (the
compiler coordinator, 171369 on #8610). V30 and the reference keep their text until the build; each place there that
this decision replaces has a line naming this record and #8610. The change that builds it brings its text to both, and
removes those lines and the `Not built:` line above.
