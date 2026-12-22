# The desktop corpus: tooling

Kits and data on the desktop worker, under `<evidence>/corpus/<area>/` with one README per area unless an
entry names another path, indexed here and not imported: run each from its own folder there (`../README.md`, "Kept
outside the repository").

- `<evidence>/corpus/tooling/property-families/`: the owner's reviewer's property-family pilot (#1442;
  `property-family-pilot.zip`, sha256 `59ea4c55…`), whose portable parts are `tests/families/property/`. It also holds
  the pilot's phase-A evidence, its JSON schemas and its five historical calibrations (`calibration/`, not blinded;
  #1411's is test infrastructure). It is untrusted input, never imported into a build.
- `<evidence>/1463/retained/`: copies of the generators, case files and records that modules cite from
  agents' scratch folders on the main LXC (`/tmp/agent-work/...`, under the same paths), with `SHA256SUMS`.
- `<evidence>/corpus/tooling/`: one master copy of each kit that briefs hand out, the split kit (`split/`,
  with `cycles.cjs`) and the #1423 probe kit (`g3-probe/`, with `queue-final.sh`). Its `README.md` says what each
  master fixes. `g3-probe/disagree-kind.py` counts a row's exceptions apart and rejects them, never classifying them
  (#1514), and counts a disagreeing row whose text `publication.mjs` omitted as `unclassifiable: text omitted` and
  exits 1 (#1515); `g3-probe/canary-1515.sh`, which runs `canary-1514.sh`, checks that, and its originals stay beside it
  as `disagree-kind.py.pre-1514` and `.pre-1515` (`PORTED-1514.md`, `PORTED-1515.md`).
- `<evidence>/corpus/tooling/astra-1486/`: Astra's r1 of #1486 (its `README.md` gives the commands),
  whose `progress.mjs` records any value a publication throws, as `unprintable <type>` where its conversion to text
  throws, through the folder's `describeCaught.mjs` (#1523; `canary-1523.sh`, `progress.mjs.pre-1523`,
  `PORTED-1523.md`).
- `<evidence>/corpus/tooling/{astra-1457,astra-1490,g3-probe}/`: their readers, the probe kit's master
  `publication.mjs` among them, record any thrown value, as `unprintable <type>` where its conversion to text throws,
  through a `describeCaught.mjs` in the folder (#1532). Each folder's `PORTED-1532.md` lists the changed files, whose
  originals stay beside them as `<file>.pre-1532`.
- The plans kit (`plans.mjs` and its job scripts, #1526 phase A's, copied into the evidence of the PRs after it, last
  #1678's, sha256 `54eacfbb…`): its portable part is `tests/families/plans.mjs` (`../README.md`, "Plans"), which
  later runs use instead of a copy; the copies stay their PRs' evidence.
