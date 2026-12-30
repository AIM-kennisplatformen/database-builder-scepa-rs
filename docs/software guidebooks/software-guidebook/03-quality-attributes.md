# 3. Quality attributes

This chapter records the measurable operational and architectural qualities enforced by the code today, the targets that remain unmeasured, and the qualities that fall outside the system's current scope.

## Reliability and durability

| Attribute | Enforced behaviour on `main` (`5d9db7b`) | Evidence / gap |
| --- | --- | --- |
| Workflow durability | Restate (`restatedev/restate:1.7.2`) journals every workflow and service call to `restate_data` and automatically retries non-terminal (`FailureDisposition::Retryable`) errors. | [pipeline/mod.rs](../../../backend/crates/core/src/pipeline/mod.rs), [compose.yaml](../../../compose.yaml) |
| Binary payload isolation | Raw PDF bytes are persisted in Garage and indexed in PostgreSQL (`pdf_files`) before `NewDocumentWorkflow` starts. Only the 64-char SHA-256 hash enters Restate journals. | [document_upload.rs](../../../backend/crates/core/src/document_upload.rs) |
| Durable failure handoff | Terminal pipeline failures stage a `review_cases` row in PostgreSQL before returning an error. If staging itself fails, `PipelineService::execute` returns the staging error so Restate keeps retrying until the review case is durable. | [pipeline/mod.rs](../../../backend/crates/core/src/pipeline/mod.rs) |
| Idempotent entity creation | `PUT` requests that create objects without existing UUIDs must supply a non-empty `Idempotency-Key` header; retrying the same payload with the same key yields identical UUIDv5 identifiers. | [endpoints/mod.rs](../../../backend/crates/api/src/endpoints/mod.rs), [UpdateDocumentPage.jsx](../../../frontend/src/pages/UpdateDocumentPage.jsx) |
| Startup schema verification | `scepa-api` runs SQLx migrations, executes TypeDB `ensure_schema()` + query `analyze`, and validates Qdrant collection existence, dimension (4096), cosine distance, and payload indexes before binding HTTP. | [api/src/main.rs](../../../backend/crates/api/src/main.rs), [pipeline/typedb.rs](../../../backend/crates/core/src/pipeline/typedb.rs), [pipeline/qdrant.rs](../../../backend/crates/core/src/pipeline/qdrant.rs) |
| Session persistence across restarts | **Not met.** `tower_sessions::MemoryStore` holds operator sessions in process RAM; restarting `scepa-api` logs out every active Curator. | [endpoints/auth.rs](../../../backend/crates/api/src/endpoints/auth.rs) |
| Availability / RPO / RTO targets | **Not recorded.** Single-VM deployment with no automated backups, no standby host, and no formal uptime SLA. | [compose.release.yaml](../../../compose.release.yaml) and `scepa-deploy` (private) |

## Security and access control

| Attribute | Enforced behaviour on `main` (`5d9db7b`) | Evidence / known gaps |
| --- | --- | --- |
| Curator authentication | OpenID Connect Authorization Code flow with SHA-256 PKCE, CSRF `state`, and ID-token `nonce` against Authentik. All document, PDF, draft, review, and Swagger/OpenAPI routes sit behind `require_user`. | [endpoints/auth.rs](../../../backend/crates/api/src/endpoints/auth.rs), [endpoints/mod.rs](../../../backend/crates/api/src/endpoints/mod.rs) |
| Curator authorization | Login callback fetches the OIDC UserInfo endpoint, verifies `user_info["sub"]` matches the verified ID-token subject, and requires exact membership of `OAUTH_REQUIRED_ROLE` (`SCEPA:EDITOR`) in `OAUTH_REQUIRED_CLAIM` (`roles`). Failure flushes the session and returns HTTP 403. | [endpoints/auth.rs](../../../backend/crates/api/src/endpoints/auth.rs) |
| Session cookie hardening | Signed cookie named `scepa_session`, scoped to path `/upload/api`, `SameSite=Lax`, key derived via SHA-512 of `SESSION_SECRET`, `Secure` enabled automatically when `OAUTH_REDIRECT_URI` uses `https`. | [endpoints/auth.rs](../../../backend/crates/api/src/endpoints/auth.rs) |
| MCP authentication | `/mcp` requires `Authorization: Bearer <token>`, compared against SHA-256 of `MCP_BEARER_TOKEN` in constant time (`subtle::ConstantTimeEq`). `GET /health` is unauthenticated. | [mcp/src/main.rs](../../../mcp/src/main.rs) |
| Release network isolation | `compose.release.yaml` binds every service port to `127.0.0.1` (plus `${DOCKER_HOST_GATEWAY:-172.17.0.1}:8002` for MCP). Public traffic enters only through host Caddy on ports 80/443. | [compose.release.yaml](../../../compose.release.yaml) |
| Client error hygiene | Raw upstream, TypeDB, Qdrant, Garage, and SQL errors are logged via `tracing` and mapped to safe JSON error messages without internal stack traces. | [api/src/error.rs](../../../backend/crates/api/src/error.rs) |
| Known security gaps | 1. Axum applies `CorsLayer::permissive()` on all routes ([endpoints/mod.rs](../../../backend/crates/api/src/endpoints/mod.rs)). 2. [garage.toml](../../../garage.toml) checks in static `rpc_secret`, `admin_token`, and `metrics_token` (mitigated in release only by loopback binding). 3. Internal TypeDB gRPC runs with `DriverTlsConfig::disabled()`. | Inspected repository files |

## Performance, limits, and throughput

No load-test results, throughput benchmarks, or p95/p99 latency SLAs are recorded in the repository or in `scepa-deploy`. [Issue #18](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/18) states an unmeasured user-story goal: a Curator should be able to upload a document into the database within 5 minutes.

The codebase enforces these concrete operational bounds:

| Limit or parameter | Value | Where enforced |
| --- | --- | --- |
| Maximum PDF upload size | 64 MiB (`67,108,864` bytes) | `MAX_PDF_BYTES` in [endpoints/mod.rs](../../../backend/crates/api/src/endpoints/mod.rs) and `client_max_body_size 64m` in [nginx.conf](../../../frontend/nginx.conf) |
| Web Server upstream proxy timeout | 30 minutes (`proxy_read_timeout`, `proxy_send_timeout`) | [nginx.conf](../../../frontend/nginx.conf) |
| Embedding HTTP concurrency | Default `4` concurrent requests per `scepa-api` process (`EMBEDDING_MAX_CONCURRENCY`) | `Semaphore` in [pipeline/embedding.rs](../../../backend/crates/core/src/pipeline/embedding.rs) |
| Embedding rate-limit retry policy | Retries HTTP `429` only, up to `5` attempts, backoff `1s` to `30s` (honouring `Retry-After` or body delay hint); semaphore permit released during sleep. Query embedding in `scepa-mcp` does not retry. | [pipeline/embedding.rs](../../../backend/crates/core/src/pipeline/embedding.rs), [mcp/src/embedding.rs](../../../mcp/src/embedding.rs) |
| Combined-passage window sizing | Target `500` estimated tokens, hard max `800` (single oversized passage kept whole), overlap target `80`, overlap max `100` | [pipeline/vector.rs](../../../backend/crates/core/src/pipeline/vector.rs) |
| Vector dimension and similarity | `4096` dimensions (`QDRANT_VECTOR_SIZE`), Cosine distance | [pipeline/qdrant.rs](../../../backend/crates/core/src/pipeline/qdrant.rs), [mcp/src/qdrant.rs](../../../mcp/src/qdrant.rs) |
| MCP retrieval candidate fan-out | Queries `4 * top_k` source passages in Qdrant (`top_k` valid `1..=50`, default `30`, so up to `200` source hits) | [mcp/src/search.rs](../../../mcp/src/search.rs), [mcp/src/main.rs](../../../mcp/src/main.rs) |
| ONNX cross-encoder inference | `MAX_SEQUENCE_LENGTH = 512`, `RERANK_BATCH_SIZE = 32`, serialized through one `Arc<Mutex<RerankerModel>>` on Tokio blocking threads | [mcp/src/reranker.rs](../../../mcp/src/reranker.rs) |
| Document library list pagination | Page size `6` in Operator UI; API accepts `1..=100` (default `7`); 300 ms search debounce | [UpdateDocumentListPage.jsx](../../../frontend/src/pages/UpdateDocumentListPage.jsx), [list_update_documents.rs](../../../backend/crates/api/src/endpoints/documents/list_update_documents.rs) |
| CLI batch concurrency | **Unbounded.** `scepa-cli batch` spawns one Tokio task per PDF in the directory with no concurrency limit and reads each entire PDF into RAM. | [cli/src/main.rs](../../../backend/crates/cli/src/main.rs) |

## Maintainability and data integrity

- **Static typing across pipeline stages.** Rewriting the earlier Python pipeline in Rust ([Issue #1](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/1), [Issue #3](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/3)) gave compile-time checking of TEI drafts, canonical graph entities/relations, and API schemas (`utoipa` generates `/openapi.json` directly from Rust structs and handlers).
- **Automated test coverage.** Unit and contract tests exist across `backend/` (24 test modules; some service-dependent integration tests are marked `#[ignore]`) and `mcp/` (unit tests covering parameter validation, IEEE formatting, ranking, and grouping). `frontend/` has no automated test suite or linter configured in [package.json](../../../frontend/package.json).
- **Reproducible source preservation.** Raw PDFs in Garage and `grobid_extraction_data` in PostgreSQL are never overwritten by manual edits, so canonicalization or vectorization can be re-run without losing source evidence.

## Explicit exclusions (out of scope today)

- **Horizontal scaling of `scepa-api`.** Multiple `scepa-api` replicas are not supported because operator sessions live in `MemoryStore` inside one process.
- **Multi-tenancy or per-document access control.** Every authenticated `SCEPA:EDITOR` sees and can edit every document and review case.
- **Internationalization.** The Operator UI, validation messages, and IEEE citation formatter are English-only.
- **Automated backups, point-in-time recovery, and high availability.** Neither this repository nor `scepa-deploy` implements automated snapshots, replication, or failover.
- **Document deletion.** No HTTP endpoint or UI action deletes a published document across Garage, PostgreSQL, TypeDB, and Qdrant.

Previous: [Functional overview](02-functional-overview.md) · Next: [Constraints](04-constraints.md)
