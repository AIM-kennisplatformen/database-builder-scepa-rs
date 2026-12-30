# 14. Decision log

This chapter records the major architectural and technology choices visible in `database-builder-scepa-rs`, using only reasons evidenced in GitHub issues, pull requests, commit messages, and READMEs. Where a reason, alternative, or tradeoff was never written down, the entry states "Not recorded".

## D1. Rewrite the database builder in Rust

| | |
| --- | --- |
| Date | 2026-06-29 to 2026-07-02 |
| Decision | Build the new SCEPA ingestion pipeline in Rust instead of continuing to maintain the earlier Python `database-builder-scepa`. |
| Context | The team evaluated GROBID extraction and datastore export in a Rust proof of concept ([PR #2](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/2)). |
| Stated reason | [Issue #1](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/1) and [Issue #3](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/3): "Due to performance limitations and issues with dynamic typing in Python the long term maintainability of the database_builder is difficult. We want to see if Rust would be a better choice for our development team and use case." |
| Alternatives | Continuing with the Python `database-builder-scepa` implementation. |
| Tradeoffs | Not recorded. Observed in the repo: strong compile-time validation across TEI, canonical, and OpenAPI models, paired with heavier Docker builds mitigated later via `cargo-chef` caching (commits `92da002`, `b1e4735`). |
| Today | Both `backend/` (3 crates) and `mcp/` are written in Rust Edition 2024 (Rust 1.97). |

## D2. Durable workflows with Restate and PDF bytes outside the journal

| | |
| --- | --- |
| Date | 2026-08-14, refined 2026-09-14 |
| Decision | Orchestrate ingestion, updates, and repairs through Restate durable workflows, store raw PDFs in Garage by SHA-256 hash before starting workflows, classify failures as retryable or terminal with PostgreSQL review-case staging, and mint unique workflow IDs for repeated operations. |
| Context | Initial pipeline rewrite needed strong data-state guarantees across GROBID, PostgreSQL, TypeDB, and Qdrant. |
| Stated reason | [PR #17](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/17): "It is build to be robust and have guarantees for the state the data is in... PDF bytes are kept outside the Restate journal and passed between workflow steps by content hash." [PR #26](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/26): "makes document workflows safely repeatable and improves recovery when extraction produces incomplete metadata." |
| Alternatives | Running synchronous in-process pipelines without durable orchestration (used briefly during early refactor commit `96e8673` before Restate was restored). |
| Tradeoffs | Changing workflow step sequences requires draining all in-flight Restate invocations before deploying ([PR #26](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/26), [PR #28](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/28)). |
| Today | Four workflows (`NewDocumentWorkflow`, `DocumentExtractionWorkflow`, `UpdateDocumentWorkflow`, `FixDocumentWorkflow`) and six Restate services run on `:9080` inside `scepa-api`. |

## D3. Immutable GROBID extraction paired with sparse manual overrides

| | |
| --- | --- |
| Date | 2026-08-14 |
| Decision | Store GROBID extraction output (`grobid_extraction_data`) separately from Curator edits (`manual_data`) in `document_artifacts` JSONB, computing the merged document via `effective_document()` where manual input always wins. |
| Context | GROBID frequently misses or misparses metadata, and future external sources could conflict with automated extraction. |
| Stated reason | [Issue #16](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/16): "Manual input should always be stored as the source of truth. All information must be stored in the artifact store (Postgres), and the canonical truth must be stored in TypeDB." [PR #17](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/17) keeps extraction evidence intact while allowing reviewer overrides. |
| Alternatives | Overwriting extracted fields in place. |
| Tradeoffs | Both backend (`DraftDocument::effective_document()`) and frontend (`effectiveBibliography()` in `UpdateDocumentPage.jsx`) must apply the same overlay rules. |
| Today | Active in [models/draft/document.rs](../../../backend/crates/core/src/models/draft/document.rs) and Migration `0006_wrap_draft_artifacts.sql`. |

## D4. Deterministic UUIDv5 graph identities and removal of unused TEI citation extraction

| | |
| --- | --- |
| Date | 2026-09-13 to 2026-09-16 |
| Decision | Assign PDF-scoped deterministic UUIDv5 identifiers to draft and canonical entities and relations (with `Idempotency-Key` for new manual objects), and drop unused TEI bibliography/citation span extraction. |
| Context | Editing or reordering contributors previously risked shifting derived IDs, and TEI citation parsing added complexity with no downstream consumer. |
| Stated reason | [Issue #23](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/23): "Some canonical IDs are derived from mutable metadata or list positions, and graph relations have no identity of their own." [Issue #24](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/24): "no downstream workflow consumes that structured citation data. Keeping it in the draft model adds parsing and validation complexity." |
| Alternatives | Deriving IDs from mutable metadata or array indexes (prior behaviour). |
| Tradeoffs | Every `PUT` creating an object without an existing UUID must send an `Idempotency-Key` header. |
| Today | Implemented in [models/draft/identity.rs](../../../backend/crates/core/src/models/draft/identity.rs), [endpoints/mod.rs](../../../backend/crates/api/src/endpoints/mod.rs), and [UpdateDocumentPage.jsx](../../../frontend/src/pages/UpdateDocumentPage.jsx). |

## D5. Small-chunk similarity search linked to combined passage windows and local ONNX reranking

| | |
| --- | --- |
| Date | 2026-08-24 to 2026-09-11 |
| Decision | Index both fine-grained source passages (with PDF coordinates) and 500 to 800 token combined windows (with ~80 token whole-passage overlap) in Qdrant, search `4 * top_k` source points, expand their linked combined points, and rerank locally with an ONNX cross-encoder (`ms-marco-MiniLM-L6-v2`). |
| Context | GROBID extracts sentence/paragraph chunks that are sharp for similarity matching but too short as standalone LLM evidence. |
| Stated reason | [Issue #19](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/19): "The goal is to figure out if the quality of the search improves when we do a similarity search on the smaller chunks, which are linked to combined chunks (estimated 500-800 tokens)." Implemented in [PR #20](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/20). |
| Alternatives | Returning raw sentence chunks directly, or embedding only large chunks (which would lose per-passage PDF coordinates). |
| Tradeoffs | Doubles point storage and embedding volume (source + combined points), introduces a breaking Qdrant payload contract requiring collection recreation on schema change, and serializes reranking through one local ONNX mutex. Evaluation results with stakeholders ("Check with Swarupa / Maya / Harmen" in Issue #19) are not recorded. |
| Today | Active in [pipeline/vector.rs](../../../backend/crates/core/src/pipeline/vector.rs) and [mcp/src/](../../../mcp/src/). |

## D6. Standalone Literature MCP service separated from backend crates

| | |
| --- | --- |
| Date | 2026-08-24, deployed 2026-09-28 |
| Decision | Place `scepa-mcp` in its own self-contained Rust workspace under `mcp/` with its own `Cargo.toml`, `Dockerfile`, and static bearer token, without depending on `backend/crates/core`. |
| Context | Retrieval serves Studio over Streamable HTTP MCP and replaced the earlier `mcp_server_scepa` repository. |
| Stated reason | [mcp/README.md](../../../mcp/README.md): "This directory is a self-contained Rust project and can be moved to its own repository without any backend source dependency." [PR #28](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/28) unified deployment with ingestion while keeping the crate independent. |
| Alternatives | Sharing `backend/crates/core` inside one workspace, or keeping a separate repository (`mcp_server_scepa`). |
| Tradeoffs | TypeDB schema labels and Qdrant payload schemas are duplicated across `backend/` and `mcp/` and must be kept consistent manually. |
| Today | `mcp/` builds and tests independently and exposes `/mcp` on `:8002`. |

## D7. Unified single-host deployment replacing legacy Python services

| | |
| --- | --- |
| Date | 2026-09-28 to 2026-10-21 |
| Decision | Deploy `database-builder-scepa-rs` as one Docker Compose stack (`upload-interface`) on the same Linux VM as Studio under Caddy (`/upload/` and `/mcp`), with loopback-only release ports and Docker named volumes. |
| Context | Replaced legacy `database-builder-scepa` and `mcp_server_scepa` deployments. |
| Stated reason | [PR #28](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/28): "replaces the previous `database-builder-scepa` and `mcp_server_scepa` deployments with one stack for ingestion, document management, classification, retrieval, and the public MCP endpoint." Release loopback binding prevents public exposure of internal databases and admin ports. |
| Alternatives | Separate VMs per service (earlier multi-host split). |
| Tradeoffs | All nine Literature Platform services and four Studio services compete for one VM's CPU, RAM, and disk, and the VM is a single point of failure. |
| Today | Defined in [compose.release.yaml](../../../compose.release.yaml) and deployed via `scepa-deploy` (private). |

## D8. Manual optional classifications and document subtypes in TypeDB

| | |
| --- | --- |
| Date | 2026-09-29 to 2026-09-30 |
| Decision | Model user personas (`strategic_overview`, `best_practices`, `target_groups`) as optional boolean marker attributes and literature kinds (`grey_literature`, `scientific_literature`, `project_report`) as mutually exclusive subtypes of base `document`, moving `doi` and `isbn` onto base `document`. Leave classifications optional and manual. |
| Context | Studio's 13-node focus graph filters search results by user persona and literature kind ([Issue #31](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/31)). |
| Stated reason | [Issue #31](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/31), [PR #28](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/28), and commit `62280ad`: "Move DOI and ISBN ownership to the base document type and represent the mutually exclusive literature kinds as concrete document subtypes." |
| Alternatives | Representing literature kinds as attributes or keeping legacy `research_paper` / `report` / `book` subtypes (replaced in commit `62280ad`). |
| Tradeoffs | Unclassified documents remain valid under exact base `document`, but Studio currently prompts its LLM with `literature_kinds` instead of MCP's `document_types`. |
| Today | Enforced in [schema.tql](../../../backend/crates/core/schema.tql), [UpdateDocumentPage.jsx](../../../frontend/src/pages/UpdateDocumentPage.jsx), and [mcp/src/typedb.rs](../../../mcp/src/typedb.rs). |

## D9. Authentik OIDC login with `SCEPA:EDITOR` role enforcement in Backend API

| | |
| --- | --- |
| Date | 2026-10-21 to 2026-11-12 |
| Decision | Protect Operator UI, OpenAPI/Swagger, and all document/PDF/draft/review routes with Authentik OIDC login handled by `scepa-api`, requiring `SCEPA:EDITOR` in the UserInfo `roles` claim. |
| Context | Earlier deployments left `/upload/` and its API publicly accessible without authentication. |
| Stated reason | [Issue #30](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/30): "Use the same Authentik login as Studio to add security." [PR #34](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/34): "I would prefer to merge this ASAP so that we can deploy this and have the deployed version protected." |
| Alternatives | Caddy Basic Auth or Authentik forward-auth proxy; not recorded as evaluated. |
| Tradeoffs | Merged without a no-access UI screen (deferred to [Issue #37](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/37)); broke unauthenticated `scepa-cli` submissions (`POST /pdfs/submissions/{workflow_id}` now returns `401`); requires Authentik reachability at `scepa-api` startup; uses in-memory sessions (`MemoryStore`). |
| Today | Merged on `main` (`5d9db7b`); check `scepa-deploy` records for environment rollout status. |

## D10. Move document library search, filter, sort, and pagination to Backend API

| | |
| --- | --- |
| Date | 2026-11-07 to 2026-11-29 |
| Decision | Serve the combined published-and-repair library list from one paginated backend endpoint (`GET /documents/update-list`) instead of fetching full lists and filtering in the browser. |
| Context | Growing document counts degraded library overview usability ([Issue #29](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/29), [Issue #35](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/35)). |
| Stated reason | Commit `8754886` ("Move update document list controls to backend") and [PR #38](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/38). Detailed benchmark or scaling rationale is not recorded. |
| Alternatives | Client-side merging and filtering of `/documents` and `/documents/requiring-fixing` (the earlier implementation). |
| Tradeoffs | Legacy `/documents` and `/documents/requiring-fixing` endpoints remain in the API alongside `/documents/update-list`. |
| Today | Active in [list_update_documents.rs](../../../backend/crates/api/src/endpoints/documents/list_update_documents.rs) and [UpdateDocumentListPage.jsx](../../../frontend/src/pages/UpdateDocumentListPage.jsx). |

## Choices present in code with no recorded rationale

The following technical choices are visible in the repository, but no issue, PR, commit message, or README records why they were chosen over alternatives:

- Using `tower_sessions::MemoryStore` instead of PostgreSQL-backed sessions in `scepa-api`.
- Applying `CorsLayer::permissive()` on all Axum routes.
- Choosing Garage over MinIO or local filesystem storage for raw PDFs.
- Choosing Nebius (`Qwen/Qwen3-Embedding-8B`) as the default Embedding Provider.
- Keeping `enrich: true` as a `422` stub in `FixDocumentWorkflow`.
- Omitting automated database and volume backups from `scepa-deploy`.

Previous: [Development environment](13-development-environment.md) · Next: [Index](00-index.md)
