# 2. Functional overview

This chapter summarizes what Curators, Administrators, and Studio can do with the Literature Platform, which domain concepts the system models, and which capabilities shaped the architecture.

## Core capabilities

### Upload and ingest a PDF

A Curator opens the Operator UI at `/upload/` and uploads one PDF file (up to 64 MiB). The Backend API hashes the file with SHA-256, stores the immutable bytes in Garage, and runs `NewDocumentWorkflow` synchronously through Restate:

1. GROBID extracts structured TEI XML with per-element PDF coordinates (`p`, `s`, `figure`, `formula`, `persName`).
2. The TEI parser converts XML into a typed `DraftDocument` with deterministic UUIDv5 identifiers and stores both TEI XML and the draft in PostgreSQL.
3. Canonical validation checks that required fields exist (a non-empty title and at least one named contributor).
4. Valid documents are written to TypeDB, split into source and combined passage windows, embedded through the Embedding Provider, upserted into Qdrant, and recorded as published in PostgreSQL.
5. The Operator UI redirects the Curator to `/update/{pdf_hash}` so they can inspect the PDF, add a description, choose classifications, or correct extracted fields.

Two alternate paths trigger immediately during upload:

- **Duplicate PDF.** If `pdf_hash` already exists in `pdf_files`, the API returns HTTP `409 Conflict` with `pdf_hash`. The UI redirects to `/update/{pdf_hash}` and displays an informational toast.
- **Missing required fields.** If canonical validation fails during `TypeDbRestateService`, the pipeline stages a pending `review_cases` row in PostgreSQL before propagating a terminal error. The API returns HTTP `422` (`document_validation_failed`) with `review_case_id` and `missing_fields`. The UI redirects to `/update/{review_case_id}?requiresFixing=true` and highlights the missing inputs.

### Browse, search, filter, and sort the document library

On `/updatelist`, Curators view both published documents and pending repair cases in one unified table backed by `GET /documents/update-list` ([list_update_documents.rs](../../../backend/crates/api/src/endpoints/documents/list_update_documents.rs)). The backend applies title search (debounced 300 ms in the browser), status filtering (`all`, `published`, `requiresFixing`), sorting (`title` or `publication_date`, ascending or descending), and pagination (6 rows per page in the UI, API cap 100).

### Inspect, edit, classify, and repair documents

Opening a document at `/update/{pdf_hash}` (or `/update/{case_id}?requiresFixing=true`) displays a resizable split-pane layout:

- **Left pane:** Continuous-scroll PDF viewer (`PdfViewer.jsx`) rendered with `react-pdf` and a PDF.js module worker, virtualized via `IntersectionObserver`, with zoom controls (50% to 250%).
- **Right pane:** Editable form for bibliography (`title`, `publication_date` split into year/month/day, `journal`, `journal_abbreviation`, `publisher`), contributors (`forename`, `surname`, `role`, `affiliation` organization with automatic stripping of leading affiliation numbers), optional `description`, and optional manual classification.

Manual classification has two independent dimensions ([Issue #31](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/31)):

- **User personas** (0 to 3 selections): `strategic_overview`, `best_practices`, `target_groups`.
- **Literature kind** (0 or 1 selection): `grey_literature`, `scientific_literature`, `project_report`.

Classification is always manual; PDF ingestion leaves both fields unset and keeps unclassified documents valid under the base `document` TypeDB type.

Saving sends `PUT /documents/{pdf_hash}` (for published updates) or `PUT /documents/requiring-fixing/{case_id}` (for repairs) with an `Idempotency-Key` header. `UpdateDocumentWorkflow` persists the updated draft, computes and applies the TypeDB diff (or inserts on first publication), refreshes the document's complete Qdrant vector set, stores the new `published_artifact`, and resolves the review case when repairing.

### Re-upload a previously processed PDF

If a workflow runs `DocumentExtractionWorkflow` on a `pdf_hash` that already has a saved draft or published artifact, extraction preserves existing `manual_data` overrides instead of discarding Curator edits ([document_extraction.rs](../../../backend/crates/core/src/restate/workflows/document_extraction.rs)). Note that `POST /pdfs` currently rejects duplicate raw PDFs at Garage storage before extraction starts (`409 Conflict`).

### Asynchronous CLI submission (currently blocked by auth)

`scepa-cli` ([backend/crates/cli/src/main.rs](../../../backend/crates/cli/src/main.rs)) provides `single <pdf> [--identifier <id>]` and `batch <dir>` (flat directory, non-recursive) commands that call `POST /pdfs/submissions/{workflow_id}` for `202 Accepted` asynchronous ingestion. Because [PR #34](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/34) placed that route behind cookie-based `require_user` middleware and `scepa-cli` sends no credentials, CLI submissions fail with HTTP `401` on `main`.

### Semantic literature search over MCP

Studio queries `POST /mcp` using a static bearer token and invokes `search_literature`. Given a natural-language `query`, optional `top_k` (1 to 50, default 30), and optional filters (`publication_date_from`, `publication_date_to`, `document_types`, `user_personas`, `organization_names`, `organization_roles`, `organization_types`), Literature MCP:

1. Queries TypeDB to collect eligible `pdf_hash` values (categories combine with `AND`; values within a category combine with `OR`).
2. Embeds the query through the Embedding Provider.
3. Searches Qdrant for `4 * top_k` matching source passages (`is_combined = false`) restricted to eligible `pdf_hash` values.
4. Fetches the linked combined passages (`is_combined = true`, 500 to 800 tokens) referenced by those source passages.
5. Reranks the combined passages locally with an ONNX cross-encoder (`cross-encoder/ms-marco-MiniLM-L6-v2`), takes the top `top_k`, fetches bibliographic metadata from TypeDB, formats a deterministic `ieee_reference` per document, and returns passages grouped by source. Internal `pdf_hash` values and reranker scores are stripped from the response.

## Domain model

![High-level domain model of the Literature Platform showing ingestion artifacts, canonical bibliographic entities and relations, and retrieval passages](diagrams/02-domain.svg)

[PlantUML source](diagrams/02-domain.puml)

The domain separates three concerns that map directly onto the data stores in [Data](09-data.md):

- **Ingestion and review.** A Source PDF is extracted into a Draft Document. Curators author a sparse Manual Override rather than overwriting raw extraction output. Terminal pipeline failures create Review Cases linked to the source PDF so Curators can repair them later.
- **Canonical bibliographic graph.** A validated document becomes a `Document` entity (optionally typed as `grey_literature`, `scientific_literature`, or `project_report`, and optionally tagged with up to three `User Persona` markers) connected to `Person` and `Organization` entities via `Contribution`, `Affiliation`, and `Publication Event` relations (`Publication Venue` covers journals and conferences).
- **Retrieval index.** Each document's abstract and body passages are indexed as Source Passages (carrying PDF bounding boxes) linked many-to-many with overlapping Combined Passages (carrying fuller context for RAG). Retrieval formats each cited document into an IEEE Reference.

## Capabilities that shaped the architecture

| Capability | Architectural effect |
| --- | --- |
| Multi-step PDF extraction and external embedding calls can fail mid-flight | Restate journals every workflow step; large PDF bytes stay in Garage and move by SHA-256 hash; terminal errors stage a `review_cases` row before aborting. |
| Curators must correct GROBID errors without losing original evidence | PostgreSQL stores `grobid_extraction_data` and `manual_data` separately inside `DraftDocument`; `effective_document()` overlays manual edits on read and publish. |
| Sentence/paragraph search precision conflicts with LLM context length | Qdrant stores both fine-grained source points (with PDF coordinates) and 500 to 800 token combined windows, linked by point UUIDs, followed by local ONNX reranking in Literature MCP. |
| Curated metadata must filter vector search accurately | TypeDB evaluates publication-date, subtype, persona, and organization filters first, producing an allowlist of `pdf_hash` values for Qdrant. |
| Retrieval must deploy or evolve independently of ingestion | `mcp/` is a standalone Rust project with no dependency on `backend/crates/core`, reading only TypeDB and Qdrant. |

## Implemented versus planned capabilities

| Capability | Status on `main` (`5d9db7b`) | Source reference |
| --- | --- | --- |
| Single PDF upload, extraction, publication, edit, and repair | Implemented | [UploadDocumentPage.jsx](../../../frontend/src/pages/UploadDocumentPage.jsx), [UpdateDocumentPage.jsx](../../../frontend/src/pages/UpdateDocumentPage.jsx) |
| Authentik login with `SCEPA:EDITOR` role enforcement | Implemented | [PR #34](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/34) |
| Manual persona and literature-kind classification + description | Implemented | [Issue #31](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/31), [PR #28](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/28) |
| Server-side search, filter, sort, pagination on library list | Implemented | [Issue #29](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/29), [PR #38](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/38) |
| Bulk PDF upload in Operator UI | Not implemented (single file only) | [Issue #18](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/18) |
| Visual highlighting of extracted passage bounding boxes in PDF Viewer | Not implemented (boxes stored in Qdrant/draft only) | [Issue #18](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/18), [PdfViewer.jsx](../../../frontend/src/components/PdfViewer.jsx) |
| DOCX upload support | Commented out in UI; unsupported by backend | [UploadDocumentPage.jsx](../../../frontend/src/pages/UploadDocumentPage.jsx) |
| No-access UI screen for authenticated users without `SCEPA:EDITOR` | Open issue (raw HTTP 403 today) | [Issue #37](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/37) |
| Variable metadata forms per document type, multi-step forms, field tooltips | Open issues | [Issue #36](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/36), [Issue #39](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/39), [Issue #40](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/40) |
| External enrichment (ROR, Semantic Scholar, OpenAlex) and conflict resolution | Open issue; `enrich: true` returns HTTP 422 | [Issue #16](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/16), [fix_document.rs](../../../backend/crates/core/src/restate/workflows/fix_document.rs) |
| Working authenticated CLI batch upload | Broken on `main` (401 Unauthorized) | [cli/src/main.rs](../../../backend/crates/cli/src/main.rs), [endpoints/mod.rs](../../../backend/crates/api/src/endpoints/mod.rs) |

Previous: [Context](01-context.md) · Next: [Quality attributes](03-quality-attributes.md)
