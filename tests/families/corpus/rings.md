# The desktop corpus: rings

Kits and data on the desktop worker, under `<evidence>/corpus/<area>/` with one README per area unless an
entry names another path, indexed here and not imported: run each from its own folder there (`../README.md`, "Kept
outside the repository").

## Known problems

- #1293's review r3 (`<evidence>/1293/7d6c5fb2f/review-r3/`): its first `matrix.mjs` run used a version
  of the driver it then overwrote, whose source and arguments no archive keeps; its focused gate's cells run ended out of
  memory before saving which inputs it reached, and its candidate suite's inputs depend on answers no log keeps. The
  matrix's second run is `rings/ring-store-value-and-container-boundary-matrix`; the gates' inputs are the repository's tests' own.
