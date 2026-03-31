# Contract Versioning Strategy

## 1. Semantic Versioning
All JSON contracts utilize **Semantic Versioning** (`MAJOR.MINOR.PATCH`) in the `contract_version` field.

- **MAJOR**: Breaking changes.
  - Examples: Removing a mandatory field, changing data type of a field (string -> int).
  - *Effect*: Requires code changes in the Consumer/Producer logic.
- **MINOR**: Backward-compatible new features.
  - Examples: Adding a new optional available field, adding a new allowed value to an Enum.
  - *Effect*: Consumers can safely ignore the new data if they don't need it.
- **PATCH**: Backward-compatible fixes.
  - Examples: Clarifying a description in schema, fixing a typo in documentation (no schema logic change).

## 2. Schema Evolution
The Gateway is designed to be **tolerant** ("Postel's Law").
- **Strict Send**: The Gateway always produces output confirming strictly to the latest schema version it implements.
- **Lenient Receive**: The Gateway should validate incoming payloads but ignore unknown extra fields to allow for non-breaking forward compatibility.

## 3. Deprecation Policy
1.  Mark field as `deprecated: true` in JSON Schema.
2.  Maintain support for at least 1 MAJOR version cycle.
3.  Log warnings when deprecated fields are used.
