# Storage keys

The loads of each storage key written as one string literal, and the types the storage rules compare (ADR 0021 §6,
V30 §25 "Persistent storage and keys").

- `key-index.ts`: each literal key's loads in source order and the first that declares its type (`storageKeyIndex`,
  `keyDeclaration`), from the collector's load constraints; the consumers' first stage
  (`../consumers/operations/operations.ts`) makes it, and checks a load's default against its key's declaration.
- `plan-types.ts`: a load's published reader as a type (`staticTypeOfPlan`), the inverse of `typePlan`.

The errors of rules 6.2 to 6.4 and each key's type are made after the analysis, from this index, each load's reader or
its default's written type, and each save:
`../check-result/storage.ts`.
