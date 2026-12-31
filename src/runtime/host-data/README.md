# Host data

What the host gives a session or keeps for it.

- `last-version.ts`: what `lastVersion` reads for a session.
- `player-profile.ts`: the player profile fields.
- `temporal-captures.ts`: the zone, presentation, and wall clock the host recorded for the player, and the clock functions that read it.
- `script-storage.ts`: the session's view of script storage.
- `stored-files.ts`: files in the Playroom's file store.
- `capabilities.ts`: the host's functions a session takes, and how a session admits them.
