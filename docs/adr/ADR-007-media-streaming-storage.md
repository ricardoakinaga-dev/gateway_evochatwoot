# ADR-007 — Media streaming/storage strategy

- Status: accepted. Date: 2026-09-11.
- Context: media must flow both directions without unbounded memory, untrusted
  filenames/URLs, or MIME confusion — while staying deployable without S3.
- Decision: pipeline `download → validate (allowlist + magic bytes + size) →
  store (internal `yyyy/mm/dd/uuid` keys, hashed) → attach`; filesystem adapter now
  behind a storage contract (`storeBuffer/storeStream`) ready for S3/MinIO;
  SSRF guard on untrusted URLs; orphan-temp cleanup CLI.
- Consequences: Evolution's base64 download is capped by `MEDIA_MAX_BYTES` before
  use; very large files need provider streaming endpoints in the future.
