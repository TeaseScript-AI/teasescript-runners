# Tests before the stable release

What is to be tested before the stable release, collected in one place as it comes up, so that none of it is forgotten
and no issue has to stand open for years to hold it (owner, 2026-12-19,
[131437 on #6366](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/6366#issuecomment-131437)).
It serves every part of the platform the stable release ships; each entry names the parts it tests. The list grows
little by little, and the [release roadmap](RELEASE-ROADMAP.md#10--stable-release) holds the item that everything in it
is done before the stable release.

Each entry says what is tested, on what, and what must exist first. A listed entry is not scheduled
([planning](README.md)). Before an entry is run, its plan names the scenarios, devices and measurements and the result
that passes. The entry is done when it has run and each failure is filed as its own issue with its witness; it then
leaves this list, and the issue or pull request that ran it keeps the result.

## Long-running play

- **Tested:** sessions of hours; Continue again and again after reloads and browser restarts; storage growth over time,
  the receipts of committed writes among it ([Committed-operation
  receipts](../RESOURCE-LIMITS.md#committed-operation-receipts)); large conversations; and interrupted connections.
- **On:** real phones and desktops of the
  [supported sizes](../ui/DESIGN-AND-REVIEW-UI.md#supported-sizes-and-capability), in Chromium, Firefox and WebKit.
- **Parts:** the runtime, the Playroom and its storage, and the host.
- **First:** the host through which a player plays.

## One complete route from maker to player

- **Tested:** a creator writes and publishes a Tease, a player plays it, it is saved, and it is continued later on the
  same device and on another one, through the real host.
- **On:** a phone and a desktop as above: played on one, continued on it and then on the other.
- **Parts:** the editor and the compiler, publishing, the host, the Playroom and the runtime.
- **First:** the publication route and the host, and a way for a player's save to reach another device.
