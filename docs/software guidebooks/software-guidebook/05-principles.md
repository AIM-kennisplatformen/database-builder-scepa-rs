# 5. Principles

This chapter lists the standing engineering rules the team applies across `database-builder-scepa-rs`. Use them to keep new endpoints, pipeline stages, schema changes, and UI features consistent with the existing codebase.

## 1. Keep HTTP handlers as thin transport adapters

HTTP handlers in [backend/crates/api/src/endpoints/](../../../backend/crates/api/src/endpoints/) validate transport inputs, assign missing IDs from `Idempotency-Key`, and delegate immediately:

- Write operations call `DocumentUpload` or `RestateClient` to run a typed Restate workflow.
- Read operations query `PostgresReviewStore` or `GaragePipelineService` directly.

Do not put GROBID calls, TEI parsing, canonicalization, TypeDB writes, or vector generation inside an Axum handler.

## 2. Build every pipeline stage on the three-phase `PipelineService` contract

Every stateful ingestion step in [backend/crates/core/src/pipeline/](../../../backend/crates/core/src/pipeline/) implements `PipelineService` ([pipeline/mod.rs](../../../backend/crates/core/src/pipeline/mod.rs)) with three explicit phases:

1. `validate_input`
2. `process`
3. `validate_output`

Non-fatal findings return as strongly typed `ValidationReport<W>` warnings (`#[must_use]`). Failures are classified explicitly by `failure_disposition(phase, error)` as `Retryable` (retried by Restate) or `Terminal` (staged durably in `review_cases` before returning a Restate `TerminalError`). Never swallow an error or treat an unparseable document as retryable.

## 3. Keep large binary payloads out of workflow journals

Store raw PDF bytes in Garage first, record metadata in `pdf_files`, and pass only the 64-character SHA-256 `pdf_hash` into Restate workflows ([document_upload.rs](../../../backend/crates/core/src/document_upload.rs), [new_document.rs](../../../backend/crates/core/src/restate/workflows/new_document.rs)). Persist intermediate TEI XML and draft artifacts in PostgreSQL before dependent stages run so retries and operators inspect the same inputs.

## 4. Keep extracted evidence immutable and apply manual overrides as a sparse layer

`DraftDocument` ([models/draft/document.rs](../../../backend/crates/core/src/models/draft/document.rs)) stores `grobid_extraction_data` separately from `manual_data`. Never overwrite `grobid_extraction_data` during Curator edits. Compute the merged view only through `DraftDocument::effective_document()` (and mirror that overlay in `effectiveBibliography()` inside [UpdateDocumentPage.jsx](../../../frontend/src/pages/UpdateDocumentPage.jsx)). When a manual field is present, it always wins over GROBID output.

## 5. Assign deterministic, PDF-scoped UUIDv5 identities

Documents, contributors, organizations, venues, passages, figures, and graph relations receive stable UUIDv5 identifiers derived from `(SCEPA_ID_NAMESPACE, scope, kind, locator)` in [models/draft/identity.rs](../../../backend/crates/core/src/models/draft/identity.rs). Identifiers stay stable when metadata text or list ordering changes. When a `PUT` request introduces new manual objects with empty IDs, require a non-empty `Idempotency-Key` header and derive deterministic IDs from `(pdf_hash, idempotency_key)` so retried saves never create duplicate graph nodes.

## 6. Fail fast on schema, index, and auth drift at startup

`scepa-api` validates every critical contract before opening port 3000 ([api/src/main.rs](../../../backend/crates/api/src/main.rs)): SQLx migrations, TypeDB `ensure_schema()` + query `analyze`, Qdrant collection dimension and payload indexes, Restate deployment registration (20 attempts, 1s apart), and Authentik OIDC discovery. `scepa-mcp` similarly verifies TypeDB database existence, Qdrant collection existence, and ONNX model loading before serving `/mcp` ([mcp/src/main.rs](../../../mcp/src/main.rs)). Add new startup checks whenever you add a required TypeDB label or Qdrant index.

## 7. Isolate retrieval from ingestion and hide internal identifiers

`mcp/` is a standalone workspace with read-only access to TypeDB and Qdrant and no link to `backend/crates/core`. `search_literature` returns citation-safe `ieee_reference`, optional `description`, and combined passage text, and intentionally strips internal `pdf_hash` values and reranker scores ([mcp/src/search.rs](../../../mcp/src/search.rs), [mcp/src/models.rs](../../../mcp/src/models.rs)).

## 8. Normalize errors into safe, actionable JSON at the API boundary

All API failures pass through [api/src/error.rs](../../../backend/crates/api/src/error.rs) and `normalize_error_response` middleware. Log detailed upstream/database errors internally with `tracing`, and return a structured JSON body (`error`, `action`, and optional `workflow_id`, `pdf_hash`, `review_case_id`, or `missing_fields`). Never leak raw SQL, TypeQL, S3, or Restate error strings to browsers.

## 9. Keep document classification manual and optional

User personas (`strategic_overview`, `best_practices`, `target_groups`) and literature kinds (`grey_literature`, `scientific_literature`, `project_report`) are set only by Curators or explicit migration runs (`zotero_classify.py`). Do not infer classifications automatically during PDF extraction, and keep unclassified documents valid everywhere in the pipeline and in `search_literature`.

Previous: [Constraints](04-constraints.md) · Next: [Software architecture](06-software-architecture.md)
