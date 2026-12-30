# 8. Code

This chapter traces the three hardest parts of the codebase: durable PDF ingestion with Restate, combined-passage vector publication, and two-stage retrieval with ONNX reranking. It finishes with instructions for common changes and a short list of code and documentation quirks to watch out for.

## Components with a Code diagram

Three components from [Software architecture](06-software-architecture.md) have C4 Code diagrams:

- **Document & Pipeline Services** and **Restate Workflow Orchestrators** (in the Backend API component diagram): `PipelineService` lifecycle and Restate adapters, plus vector chunking and rate-limited embedding.
- **Literature Search Service** (in the Literature MCP component diagram): five-stage retrieval, reranking, and source grouping.

## One synchronous PDF upload end to end

![Sequence diagram of a synchronous PDF upload from Operator UI through Backend API, Garage, Restate, GROBID, PostgreSQL, TypeDB, Embedding Provider, and Qdrant](diagrams/08-sequence-ingestion.svg)

[PlantUML source](diagrams/08-sequence-ingestion.puml)

When a Curator uploads a PDF on `/upload/`, `POST /pdfs` ([upload_pdf.rs](../../../backend/crates/api/src/endpoints/pdfs/upload_pdf.rs)) hands the raw bytes to `DocumentUpload::run` ([document_upload.rs](../../../backend/crates/core/src/document_upload.rs)):

1. **Pre-workflow PDF persistence.** `GaragePipelineService::store` ([pipeline/garage.rs](../../../backend/crates/core/src/pipeline/garage.rs)) computes `pdf_hash = sha256_hex(bytes)`. If `pdf_files` already has that hash, it returns `Conflict::DuplicatePdf`, which `upload_pdf` maps to HTTP `409` containing `pdf_hash`. Otherwise it writes `{pdf_hash}.pdf` to Garage via S3 SigV4 and inserts rows into `document_artifacts` and `pdf_files` in one PostgreSQL transaction.
2. **Workflow launch.** `DocumentUpload::run` mints a unique workflow ID `upload:{uuid_v4}` so repeated operations never collide on Restate keys, then calls `RestateClient::run_new_document` against Restate ingress (`:8080`). Only `pdf_hash` enters the Restate journal.
3. **Extraction (`DocumentExtractionWorkflow`).** `NewDocumentWorkflow` ([new_document.rs](../../../backend/crates/core/src/restate/workflows/new_document.rs)) verifies the PDF exists, links `(workflow_id, pdf_hash)` in `workflow_pdfs`, and invokes `DocumentExtractionWorkflow` at key `{workflow_id}:extraction` ([document_extraction.rs](../../../backend/crates/core/src/restate/workflows/document_extraction.rs)):
   - `GrobidRestateService` loads the PDF bytes from Garage and posts them to GROBID (`/api/processFulltextDocument`).
   - `ArtifactRestateService::store_tei` saves raw TEI XML in `document_artifacts.tei_xml`.
   - `TeiRestateService` parses TEI XML via `quick-xml` ([pipeline/tei/parser.rs](../../../backend/crates/core/src/pipeline/tei/parser.rs)) into a `TeiDocument`.
   - `assign_extracted_ids(&pdf_hash)` assigns deterministic UUIDv5 identifiers to every document, contributor, organization, venue, passage, figure, and relation.
   - If an earlier draft or published artifact already exists for `pdf_hash`, extraction preserves its `manual_data` overrides before calling `store_draft`.
4. **Canonicalization and publication.** Back in `NewDocumentWorkflow`, the workflow loads the draft, calls `draft.validate_ids()`, and checks `get_published(pdf_hash)`:
   - If previously published, it calls `TypeDbRestateService::update` and `VectorRestateService::update`.
   - Otherwise it calls `TypeDbRestateService::execute` and `VectorRestateService::execute`.
   - Finally it calls `ArtifactRestateService::store_published(pdf_hash, draft)` and returns `201 Created`.
5. **Validation failure handoff.** If `TypeDbService::validate_input` finds missing required fields (missing `bibliography.title`, zero contributors, or a contributor without any name in `canonical_missing_fields` at [models/canonical/model.rs](../../../backend/crates/core/src/models/canonical/model.rs)), `PipelineService::execute` stages a pending `review_cases` row (`service = "typedb"`, `phase = "input_validation"`, `retryable = false`) before returning a `TerminalError`. `upload_pdf` detects that pending case and responds with HTTP `422` (`document_validation_failed`, `review_case_id`, `missing_fields`), causing `UploadDocumentPage.jsx` to redirect to `/update/{review_case_id}?requiresFixing=true`.

## `PipelineService` and Restate adapters

![Code diagram of PipelineService trait, pipeline implementations, ReviewStore, and Restate workflow/service adapters](diagrams/08-code-pipeline-service.svg)

[PlantUML source](diagrams/08-code-pipeline-service.puml)

`PipelineService` ([pipeline/mod.rs](../../../backend/crates/core/src/pipeline/mod.rs)) enforces a uniform execution sequence (`validate_input -> process -> validate_output`) across `GaragePipelineService`, `GrobidExtractionService`, `TeiConversionService`, and `TypeDbService`:

- Non-fatal validation findings accumulate in `ValidationReport<W>` and travel back in `PipelineOutcome`.
- Every error passes through `failure_disposition(phase, error)` returning either `FailureDisposition::Retryable` or `FailureDisposition::Terminal`.
  - For example, `GrobidRequestError::is_document_rejection` ([pipeline/grobid.rs](../../../backend/crates/core/src/pipeline/grobid.rs)) marks HTTP `400/413/415/422` and any response body containing `NO_BLOCKS` or `BAD_INPUT_DATA` as terminal, even when GROBID responds with HTTP `500`. Network transport errors stay retryable.
  - TypeDB duplicate key violations (`COW5` with `DVL13` cause in [conflict.rs](../../../backend/crates/core/src/conflict.rs)) map to terminal HTTP `409`.
- When an error is `Terminal`, `PipelineService::execute` calls `ReviewStore::stage(...)` before returning `PipelineExecutionError`. If PostgreSQL rejects the staging insert, `execute` returns the staging error so Restate treats it as retryable until the failure record is safely stored.

### Updates, repairs, and drift from root `workflows.puml`

`FixDocumentWorkflow` ([fix_document.rs](../../../backend/crates/core/src/restate/workflows/fix_document.rs)) rejects `enrich: true` with `TerminalError(422)`, loads the pending review case via `get_repair`, and delegates to `UpdateDocumentWorkflow` at key `{key}:update` passing `review_case`.

`UpdateDocumentWorkflow` ([update_document.rs](../../../backend/crates/core/src/restate/workflows/update_document.rs)) runs in this exact order:

1. `link_workflow`
2. Load `old_artifact` (`get_published`, falling back to `get_draft`, else `404`)
3. Replace `manual_data`, call `validate_ids()`, and call `store_draft`
4. Compute `effective_document()`; if `old_artifact` existed, call `TypeDbRestateService::update` and `VectorRestateService::update`, else call `TypeDbRestateService::execute` and `VectorRestateService::execute`
5. Call `store_published`
6. If `review_case` was provided, call `resolve_review_case` (returning `409` if another workflow already resolved it)

Note that the repository's root [workflows.puml](../../../workflows.puml) drifts slightly from the current code (for example, it simplifies intermediate draft/TEI persistence and references a TypeDB retry loop that does not exist inside `UpdateDocumentWorkflow`). Treat the Rust workflow files as authoritative.

## Deterministic identities and the manual override layer

Every domain object in `DraftDocument` carries a UUIDv5 computed by `stable_id(scope, kind, locator)` in [models/draft/identity.rs](../../../backend/crates/core/src/models/draft/identity.rs) under `SCEPA_ID_NAMESPACE` (`59f13bb5-524f-5e53-8b30-61e9ef3bcce8`).

- Extracted objects derive their IDs from `pdf_hash`, object kind, and extraction locator, so reordering authors or editing text does not mint new entity IDs in TypeDB.
- When a Curator adds a new author, affiliation, journal, or publisher in `UpdateDocumentPage.jsx`, the browser sends an empty string `""` for its ID along with an `Idempotency-Key` header (reused verbatim on retry of an unchanged JSON body, regenerated when the body changes). `assign_request_ids` ([endpoints/mod.rs](../../../backend/crates/api/src/endpoints/mod.rs)) rejects missing keys with HTTP `400` and fills missing IDs deterministically from `(pdf_hash, idempotency_key)`.
- `DraftDocument::effective_document()` ([models/draft/document.rs](../../../backend/crates/core/src/models/draft/document.rs)) overlays non-`None` fields from `manual_data.bibliography` onto `grobid_extraction_data.bibliography`. Because the API returns the split artifact rather than a pre-merged document, `effectiveBibliography()` in [UpdateDocumentPage.jsx](../../../frontend/src/pages/UpdateDocumentPage.jsx) replicates the exact same merge logic in JavaScript. If you add a new editable bibliography field, you must update both functions.

## Vector publication and combined-passage chunking

![Code diagram of DocumentVectorPipeline, EmbeddingSource, QdrantStore, and Passage models](diagrams/08-code-vector-chunking.svg)

[PlantUML source](diagrams/08-code-vector-chunking.puml)

`DocumentVectorPipeline` ([pipeline/vector.rs](../../../backend/crates/core/src/pipeline/vector.rs)) builds two linked sets of Qdrant points from every non-empty abstract and body passage:

1. **Source points** (`is_combined = false`): One point per source passage, keeping its PDF `bounding_boxes` intact. Point UUID = `Uuid::new_v5(NAMESPACE_OID, "scepa-document-passages-v1:{pdf_hash}:{is_abstract}:{id}")`. Duplicate `(is_abstract, id)` raises `VectorPipelineError::DuplicateIdentity` (HTTP `409`).
2. **Combined points** (`is_combined = true`): Adjacent complete source passages grouped into windows targeting `500` estimated tokens and capping at `800`, with whole-passage trailing overlap targeting `80` tokens (cap `100`). Section and heading changes always close the current window. A single source passage over `800` tokens remains whole so PDF coordinates never leak across passages. Point UUID uses namespace `scepa-document-combined-passages-v1`.
3. **Embedding prefix vs stored text.** Embedding inputs sent to `EmbeddingSource` ([pipeline/embedding.rs](../../../backend/crates/core/src/pipeline/embedding.rs)) are prefixed with available document title, section, and heading lines, while the stored Qdrant `text` payload remains unprefixed.
4. **Concurrency and rate limits.** `EmbeddingSource` acquires a permit from an `Arc<Semaphore>` (`EMBEDDING_MAX_CONCURRENCY`, default `4`). On HTTP `429`, it releases the permit before sleeping (`1s` doubling up to `30s`, up to `5` attempts, honouring `Retry-After` or body `after N` hints). Any other non-2xx status fails immediately.
5. **Atomic-per-document refresh.** `QdrantStore::apply` ([pipeline/qdrant.rs](../../../backend/crates/core/src/pipeline/qdrant.rs)) deletes obsolete point IDs and upserts the refreshed point set with `wait(true)`.

## Literature MCP retrieval pipeline

![Code diagram of LiteratureSearchService and its TypeDB, Qdrant, embedding, and ONNX reranker dependencies](diagrams/08-code-mcp-search.svg)

[PlantUML source](diagrams/08-code-mcp-search.puml)

`LiteratureSearchService::search` ([mcp/src/search.rs](../../../mcp/src/search.rs)) runs five sequential steps:

1. **Validate and filter in TypeDB.** `validate_top_k` (`1..=50`) and `validate_filters` run first; `MetadataStore::eligible_pdf_hashes` ([mcp/src/typedb.rs](../../../mcp/src/typedb.rs)) queries TypeDB and returns a sorted, deduplicated list of matching `pdf_hash` strings. An empty list short-circuits with `{ "sources": [] }` without calling the Embedding Provider or Qdrant.
2. **Embed query.** `EmbeddingClient::embed_query` ([mcp/src/embedding.rs](../../../mcp/src/embedding.rs)) requests one 4096-dimensional vector from the Embedding Provider.
3. **Two-stage Qdrant lookup.** `PassageStore::combined_candidates` ([mcp/src/qdrant.rs](../../../mcp/src/qdrant.rs)) searches up to `4 * top_k` source points matching `is_combined = false` and `pdf_hash IN eligible`, collects their deduplicated `combined_point_ids`, fetches those combined points via `get_points`, verifies `is_combined == true`, and re-checks `pdf_hash` eligibility.
4. **Local ONNX cross-encoder reranking.** `OnnxReranker::rerank` ([mcp/src/reranker.rs](../../../mcp/src/reranker.rs)) locks `Arc<Mutex<RerankerModel>>` on a Tokio blocking thread, tokenizes `(query, passage)` pairs (truncated to `512` tokens) in batches of `RERANK_BATCH_SIZE` (`32`), runs the ONNX session, and converts logits with `sigmoid`. `rank_candidates` sorts descending by score (tie-breaking by `point_id`) and keeps `top_k`.
5. **Hydrate metadata and format IEEE citations.** `MetadataStore::document_metadata` loads titles, descriptions, DOIs/ISBNs, contributors, affiliations, and publication events for the surviving `pdf_hash` values, calls `refresh_ieee_reference()` ([mcp/src/models.rs](../../../mcp/src/models.rs)), and `group_sources` groups passages under each source while dropping `pdf_hash` and scores.

## How to make common changes

- **Add a new editable document metadata field:**
  1. Add the field to `Bibliography` / `ManualDocument` and `DraftDocument::effective_document()` in [models/draft/](../../../backend/crates/core/src/models/draft/).
  2. Parse it from TEI XML in [pipeline/tei/parser/metadata.rs](../../../backend/crates/core/src/pipeline/tei/parser/metadata.rs) if GROBID supplies it.
  3. Add the attribute/relation to [schema.tql](../../../backend/crates/core/schema.tql), `verify_schema()` and insert/update queries in [pipeline/typedb.rs](../../../backend/crates/core/src/pipeline/typedb.rs), and [models/canonical/model.rs](../../../backend/crates/core/src/models/canonical/model.rs).
  4. Mirror the merge and form input in [UpdateDocumentPage.jsx](../../../frontend/src/pages/UpdateDocumentPage.jsx).
  5. If Literature MCP must filter on or cite it, update [mcp/src/typedb.rs](../../../mcp/src/typedb.rs) and [mcp/src/models.rs](../../../mcp/src/models.rs) separately (`mcp/` shares no crate with `backend/`).
- **Change a Restate workflow sequence:** Edit the workflow in `backend/crates/core/src/restate/workflows/`, update tests, and drain all active Restate invocations before deploying (see [Deployment](11-deployment.md)).
- **Change Qdrant payload fields or indexes:** Update `QdrantStore` in [pipeline/qdrant.rs](../../../backend/crates/core/src/pipeline/qdrant.rs), `DocumentVectorPipeline` in [pipeline/vector.rs](../../../backend/crates/core/src/pipeline/vector.rs), and `PassageStore` in [mcp/src/qdrant.rs](../../../mcp/src/qdrant.rs), then recreate the Qdrant collection and republish all documents.

## Divergent or incomplete code to watch out for

- **Enrichment status code drift:** Root [README.md](../../../README.md) (line 268) states external enrichment returns `501`, while [fix_document.rs](../../../backend/crates/core/src/restate/workflows/fix_document.rs) (line 45) returns `TerminalError::new_with_code(422, "External enrichment is not available")`.
- **Legacy endpoints still mounted:** `GET /documents`, `GET /documents/requiring-fixing`, `GET /drafts/{pdf_hash}`, and `PUT /drafts/{pdf_hash}` remain wired and documented in OpenAPI even though the current Operator UI uses `GET /documents/update-list`, `GET/PUT /documents/{pdf_hash}`, and `GET/PUT /documents/requiring-fixing/{case_id}`.
- **Unauthenticated CLI:** [cli/src/main.rs](../../../backend/crates/cli/src/main.rs) has no cookie store or auth header and fails with `401` against `require_user`.

Previous: [External interfaces](07-external-interfaces.md) · Next: [Data](09-data.md)
