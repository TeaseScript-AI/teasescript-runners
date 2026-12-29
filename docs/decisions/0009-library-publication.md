# ADR 0009: TypeScript library publication

**Status:** Accepted

Normal TypeScript named exports form the public library API. Tooling generates signatures, documentation, manifests, and editor metadata. Private helpers remain unexported. Built-in engine APIs do not require duplicate registration or permissions.

Every library's source is public, so that anybody who has to trust a library can read what it does (owner, 2026-12-23).
Not built.
