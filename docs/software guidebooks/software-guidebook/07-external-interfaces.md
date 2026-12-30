# 7. External interfaces

This chapter documents the contracts crossing the Literature Platform boundary: the HTTP API and Literature MCP endpoints it provides, and the external providers it calls.

## Provided interface: Operator HTTP API

In development and release, Curators reach the Backend API through the Web Server under `/upload/api/`, which strips `/upload/api` before forwarding to `scepa-api` on port `3000`. OpenAPI 3.1 metadata is generated at runtime from `utoipa` annotations and served at `/openapi.json` and `/swagger-ui/` (both require an authenticated session).

### Authentication routes (unprotected)

| Method | Path (behind `/upload/api`) | Behaviour |
| --- | --- | --- |
| `GET` | `/auth/login` | Generates SHA-256 PKCE verifier, CSRF `state`, and `nonce`, saves `pending_login` in `scepa_session`, and redirects (`307`) to Authentik's authorization endpoint (`openid email profile`). |
| `GET` | `/auth/callback?code=...&state=...` | Validates `state`, exchanges code with PKCE verifier, verifies ID-token signature and `nonce`, calls Authentik UserInfo, checks `sub` match and `OAUTH_REQUIRED_ROLE` (`SCEPA:EDITOR`) inside `OAUTH_REQUIRED_CLAIM` (`roles`). Returns `403` (flushing session) if unauthorized; cycles session ID and redirects to `FRONTEND_BASE_URL` on success. |
| `GET` | `/auth/logout` | Flushes the local session and redirects to `OAUTH_LOGOUT_URL`. |
| `GET` | `/me` | Returns `200` with `{ sub, email, name }` when signed in, or `401` when unauthenticated. |

### Document, draft, PDF, and review routes (protected by `require_user`)

Every route below returns `401 Unauthorized` without a valid `scepa_session` cookie. Maximum request body size is `64 MiB` (`413 Payload Too Large` above that).

| Method | Path | Used by Operator UI? | Purpose and contract |
| --- | --- | --- | --- |
| `POST` | `/pdfs` | Yes | Raw `application/pdf` body. Stores PDF in Garage, runs `NewDocumentWorkflow` synchronously, returns `201 Created` (`{ workflow_id, result }`). Returns `409 Conflict` with `pdf_hash` on duplicate PDF, or `422` (`document_validation_failed`) with `review_case_id`, `pdf_hash`, and `missing_fields` when canonical validation fails. |
| `POST` | `/pdfs/submissions/{workflow_id}` | No (CLI target) | Raw `application/pdf` body. Stores PDF in Garage and submits `NewDocumentWorkflow` asynchronously, returning `202 Accepted` (`{ workflow_id }`). **Currently unreachable from `scepa-cli`** because `scepa-cli` sends no session cookie and receives `401`. |
| `GET` | `/pdfs/{pdf_hash}` | Yes (`PdfViewer`) | Returns raw PDF bytes inline with `Content-Type: application/pdf`, `Cache-Control: private, max-age=31536000, immutable`, and `ETag: "{pdf_hash}"`. |
| `GET` | `/documents/update-list` | Yes (`UpdateDocumentListPage`) | Server-side library listing. Query params: `search`, `status` (`all` \| `published` \| `requiresFixing`), `sort_by` (`title` \| `publication_date`), `descending` (bool), `page` (`>= 1`), `page_size` (`1..=100`, default `7`). |
| `GET` | `/documents/{pdf_hash}` | Yes (`UpdateDocumentPage`) | Returns `PublishedDocument` (`pdf_hash`, `artifact`, `published_at`) or `404`. |
| `PUT` | `/documents/{pdf_hash}` | Yes (`UpdateDocumentPage`) | Accepts `ManualDocument` JSON (`description`, `bibliography`, `classification`). Requires `Idempotency-Key` header whenever the payload introduces an object without an existing UUID. Runs `UpdateDocumentWorkflow` and returns `UpdateDocumentWorkflowResponse`. |
| `GET` | `/documents/requiring-fixing/{case_id}` | Yes (`UpdateDocumentPage` in repair mode) | Loads pending `review_cases` row, `DraftDocument`, and computed `missing_fields`. Returns `404` if not pending, `409` if unlinked to a PDF. |
| `PUT` | `/documents/requiring-fixing/{case_id}` | Yes (`UpdateDocumentPage` in repair mode) | Accepts `{ manual_data, enrich }`. Requires `Idempotency-Key` if creating objects without IDs. Runs `FixDocumentWorkflow` (`enrich: true` returns `422` because external enrichment is unimplemented; note root `README.md` still states `501`). |
| `GET` | `/documents` | No (legacy) | Lists all `PublishedDocumentSummary` records ordered by `published_at DESC`. |
| `GET` | `/documents/requiring-fixing` | No (legacy) | Lists all pending `ReviewCaseDocumentSummary` records newest first. |
| `GET` | `/drafts/{pdf_hash}` | No (legacy) | Returns `DraftResponse` (`pdf_hash`, `draft`) or `404`. |
| `PUT` | `/drafts/{pdf_hash}` | No (legacy) | Accepts `ManualDocument` JSON (+ `Idempotency-Key` if creating IDs), runs `UpdateDocumentWorkflow` under key `draft:{pdf_hash}:...`, returns `PublishResponse`. |

### Error envelope and status codes

`normalize_error_response` ([api/src/error.rs](../../../backend/crates/api/src/error.rs)) turns handler and framework failures into JSON:

- Standard `ErrorResponse`: `{ "error": "...", "action": "...", "workflow_id"?: "...", "pdf_hash"?: "...", "review_case_id"?: 123 }`.
- Missing canonical fields on `POST /pdfs` (`422`): `DocumentValidationErrorResponse` adds `"code": "document_validation_failed"` and `"missing_fields": [{ "path": "bibliography.title", "message": "..." }]`.
- Status semantics: `400` invalid parameters or missing `Idempotency-Key`, `401` unauthenticated, `403` missing `SCEPA:EDITOR` role, `404` missing artifact/PDF/pending case, `409` duplicate PDF or identity/workflow conflict, `413` > 64 MiB, `415` wrong content type, `422` invalid document/classification or unimplemented enrichment, `500` internal error, `502` malformed upstream response, `503`/`504` upstream outage or timeout.

## Provided interface: Literature MCP

`scepa-mcp` exposes two endpoints on port `8002` (publicly routed via Caddy at `/mcp*` with `flush_interval -1`):

- `GET /health`: unauthenticated, returns plain text `OK`.
- `/mcp`: Streamable HTTP MCP transport (`rmcp` 3.1.4, `json_response = true`, `legacy_session_mode = false`, `disable_allowed_hosts()`). Requires header `Authorization: Bearer <MCP_BEARER_TOKEN>`, validated with constant-time SHA-256 comparison (`401` on mismatch).

### Tool `search_literature`

Server name: `scepa-literature` (`0.1.0`). Accepts flat JSON arguments for broad LLM tool-calling compatibility ([mcp/src/main.rs](../../../mcp/src/main.rs)):

| Parameter | Type | Default / constraints | Filtering rule |
| --- | --- | --- | --- |
| `query` | `string` | Required, non-empty after trim | Embedded via Embedding Provider and matched in Qdrant |
| `top_k` | `integer` | `30`, valid `1..=50` | Number of reranked combined passages returned (Qdrant fetches `4 * top_k` source hits) |
| `publication_date_from` | `YYYY-MM-DD` \| null | Omitted | Inclusive lower bound on `publication_date` |
| `publication_date_to` | `YYYY-MM-DD` \| null | Omitted | Inclusive upper bound on `publication_date` |
| `document_types` | `string[]` | `[]` | OR within list: `document` (unclassified base type only), `grey_literature`, `scientific_literature`, `project_report` |
| `user_personas` | `string[]` | `[]` | OR within list: `strategic_overview`, `best_practices`, `target_groups` |
| `organization_names` | `string[]` | `[]` | OR within list (case-sensitive/substring match in TypeDB query) |
| `organization_roles` | `string[]` | `[]` | OR within list: `any`, `publisher`, `affiliation`, `contributor` |
| `organization_types` | `string[]` | `[]` | OR within list (parent includes subtypes): `organization`, `institution`, `government_institution`, `educational_institution`, `nonprofit_institution`, `publisher` |

Different filter categories combine with `AND`; empty arrays impose no filter.

Response shape (`LiteratureSearchResponse`):

```json
{
  "sources": [
    {
      "ieee_reference": "A. Author, \"Title,\" Journal, 2025.",
      "description": "Optional Curator description or null",
      "passages": ["Combined passage 1 text...", "Combined passage 2 text..."]
    }
  ]
}
```

Internal `pdf_hash` identifiers and ONNX reranker scores are intentionally omitted.

### Known contract mismatch with Studio

Studio's prompt builder ([`studio/backend/src/config.py`](https://github.com/AIM-kennisplatformen/studio/blob/main/backend/src/config.py), lines 69 to 73) instructs its agent to call `search_literature` with parameter `literature_kinds=[...]`, whereas Literature MCP's schema ([mcp/src/main.rs](../../../mcp/src/main.rs), line 65) expects `document_types`. Because the JSON schema advertised by `scepa-mcp` names `document_types`, an LLM receiving Studio's prompt can either omit the filter or pass an unexpected field name unless Studio's prompt or MCP's parameter alias is aligned.

## Consumed external interfaces

| External system | Caller container | Protocol and endpoint | Auth and failure semantics |
| --- | --- | --- | --- |
| Identity Provider (Authentik) | Backend API | HTTPS OIDC discovery (`OAUTH_DISCOVERY_URL`), authorization redirect, token exchange (`POST`), UserInfo (`GET`), logout redirect (`OAUTH_LOGOUT_URL`). | Client ID + secret (`OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`), PKCE SHA-256. Discovery failure aborts `scepa-api` startup. Token/UserInfo failures return HTTP `502`. |
| Embedding Provider (default Nebius) | Backend API & Literature MCP | `POST {OPENAI_HOST}/embeddings` (`{ model, input }`, default `Qwen/Qwen3-Embedding-8B`, 4096 dims). | `Authorization: Bearer {OPENAI_API_KEY}`. Backend API caps concurrency with `EMBEDDING_MAX_CONCURRENCY` (default `4`) and retries HTTP `429` up to 5 times (1s to 30s); other non-2xx errors fail immediately. Literature MCP does not retry failed query embeddings and returns an MCP internal error. |
| Hugging Face Hub | Literature MCP | HTTPS download via `hf-hub` sync API (`RERANK_MODEL_ID`, default `cross-encoder/ms-marco-MiniLM-L6-v2`, revision `main`). | Unauthenticated public download on cold `mcp_model_cache`. Download failure aborts `scepa-mcp` startup. |
| Zotero Web API | Offline script only (`zotero_classify.py`) | HTTPS `https://api.zotero.org` (page size 100). | Manual operator invocation only; not part of any running service. |

## Internal container interfaces

Internal protocols between Literature Platform containers are detailed in [Software architecture](06-software-architecture.md) and [Infrastructure architecture](10-infrastructure-architecture.md):

- **Web Server -> Backend API:** HTTP/1.1 to `http://app:3000/`, `proxy_request_buffering off`, 30m timeouts, dynamic Docker DNS resolution (`resolver 127.0.0.11 valid=10s`).
- **Backend API <-> Restate Server:** Registration `POST :9070/deployments`, workflow calls `POST :8080/{Workflow}/{key}/run` (or `/send` for async), Restate callbacks to `http://app:9080`.
- **Backend API -> GROBID:** `POST http://grobid:8070/api/processFulltextDocument` (`multipart/form-data`, `generateIDS=1`, `includeRawCitations=0`, `includeRawAffiliations=1`, `teiCoordinates` for `p`, `s`, `figure`, `formula`, `persName`).
- **Backend API -> Garage:** Path-style S3 HTTP on `:3900` signed with AWS Signature Version 4 (`HMAC-SHA256`).
- **Backend API / Literature MCP -> TypeDB:** gRPC on `:1729` with username/password credentials and TLS disabled.
- **Backend API / Literature MCP -> Qdrant:** gRPC on `:6334` with `QDRANT_API_KEY`.
- **Backend API -> PostgreSQL:** TCP on `:5432` via SQLx (`DATABASE_URL`).

Previous: [Software architecture](06-software-architecture.md) · Next: [Code](08-code.md)
