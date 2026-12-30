# 6. Software architecture

This chapter maps the Literature Platform into containers and components so you can find the code behind any behaviour before opening an editor. It finishes with the state held inside process memory, which determines what happens on restart or if anyone tries to run multiple replicas. Step-by-step code walkthroughs live in [Code](08-code.md).

## Containers

![Container diagram of the Literature Platform showing Web Server, Operator UI, Pipeline CLI, Backend API, Literature MCP, Restate Server, GROBID, PDF Object Store, Artifact & Review Database, Knowledge Graph Database, and Vector Store](diagrams/06-containers.svg)

[PlantUML source](diagrams/06-containers.puml)

The Curator uses the Operator UI in a browser, which talks only to the Web Server under `/upload/`. The Web Server serves the static bundle and proxies `/upload/api/` to the Backend API. The Backend API is the single write path for ingestion, repair, and updates: it runs both the public Axum HTTP server (`:3000`) and the Restate SDK worker endpoint (`:9080`) inside one Rust binary (`scepa-api`). Studio never talks to the Backend API or any database; it calls only Literature MCP (`:8002`), which reads TypeDB and Qdrant directly.

| Container | Technology | What it does | Code / config |
| --- | --- | --- | --- |
| Web Server | Nginx 1.29-alpine (release), Vite dev server (development) | Serves the built Operator UI under `/upload/`, sets `application/javascript` on `.mjs` workers, and proxies `/upload/api/` to Backend API with a 64 MiB body limit and 30-minute timeouts. | [frontend/nginx.conf](../../../frontend/nginx.conf), [frontend/vite.config.js](../../../frontend/vite.config.js) |
| Operator UI | React 19, Vite, Tailwind CSS v4, React Router 7, `react-pdf` | Runs in the Curator's browser. Checks session state before mounting, uploads PDFs, browses and filters documents, displays PDFs beside the metadata/classification editor, and submits repairs. | [frontend/src](../../../frontend/src) |
| Pipeline CLI | Rust, Clap, `reqwest` (`scepa-cli`) | Workstation binary for single or flat-directory asynchronous PDF submission (`POST /pdfs/submissions/{workflow_id}`). Not packaged in the release Docker image; currently blocked by API auth (`401`). | [backend/crates/cli/src/main.rs](../../../backend/crates/cli/src/main.rs) |
| Backend API | Rust (Edition 2024), Axum, Restate SDK, SQLx (`scepa-api`) | One process serving HTTP API (`:3000`) and Restate endpoint (`:9080`). Handles Authentik OIDC login, Restate workflows, pipeline execution, and all writes to Garage, PostgreSQL, TypeDB, and Qdrant. | [backend/crates/api](../../../backend/crates/api), [backend/crates/core](../../../backend/crates/core) |
| Literature MCP | Rust (Edition 2024), Axum, `rmcp`, ONNX Runtime (`scepa-mcp`) | Standalone Streamable HTTP MCP server (`:8002`) with static bearer-token auth. Runs `search_literature` across TypeDB, Qdrant, Embedding Provider, and a local ONNX cross-encoder. | [mcp/src](../../../mcp/src) |
| Restate Server | `restatedev/restate:1.7.2` | Durable execution engine (`:8080` ingress, `:9070` admin, `:5122` fabric). Journals workflow state and retries retryable service invocations against Backend API (`:9080`). | [compose.yaml](../../../compose.yaml) |
| GROBID | `grobid/grobid:0.9.0-crf` | Extracts TEI XML and PDF coordinates (`p`, `s`, `figure`, `formula`, `persName`) over HTTP (`:8070`). | [compose.yaml](../../../compose.yaml) |
| PDF Object Store | Garage `v2.3.0` (single-node S3, SQLite backend) | Stores immutable raw PDF bytes keyed by SHA-256 (`{pdf_hash}.pdf`) in bucket `scepa-pdfs` (`:3900` S3, `:3903` admin). | [garage.toml](../../../garage.toml), [compose.yaml](../../../compose.yaml) |
| Artifact & Review Database | PostgreSQL (`postgres:18-alpine`) | Stores `document_artifacts` (TEI XML, draft JSONB, published JSONB), `pdf_files`, `workflow_pdfs`, and `review_cases` (`:5432`). | [backend/crates/core/migrations](../../../backend/crates/core/migrations) |
| Knowledge Graph Database | TypeDB (`typedb/typedb:3.12.2`) | Stores canonical document, person, organization, venue, contribution, affiliation, and publication-event graph (`:1729` gRPC, `:8000` HTTP). | [backend/crates/core/schema.tql](../../../backend/crates/core/schema.tql) |
| Vector Store | Qdrant (`qdrant/qdrant:v1.18`) | Stores 4096-dimensional cosine vectors and payloads for source and combined passages in collection `scepa` (`:6333` HTTP, `:6334` gRPC). | [pipeline/qdrant.rs](../../../backend/crates/core/src/pipeline/qdrant.rs) |

Why some containers have no Component diagram:

- **Web Server** is off-the-shelf Nginx (Vite in development) holding only routing and proxy configuration.
- **Pipeline CLI** (`scepa-cli`) is a single 174-line file ([cli/src/main.rs](../../../backend/crates/cli/src/main.rs)) containing one `UploadClient` and two Clap subcommands, with no internal component structure worth drawing.
- **Restate Server**, **GROBID**, **PDF Object Store**, **Artifact & Review Database**, **Knowledge Graph Database**, and **Vector Store** are off-the-shelf services or data stores, not team-built code. Data store structure lives in [Data](09-data.md).

## Operator UI components

![Component diagram of Operator UI showing Auth Gate & Router, Header & Navigation, Upload Page, Document Library List, Document Editor & Repair Form, PDF Viewer, and Validation & API Helpers](diagrams/06-components-operator-ui.svg)

[PlantUML source](diagrams/06-components-operator-ui.puml)

All API requests pass through the Web Server's `/upload/api/` proxy, which the component diagram omits for clarity. Paths below sit under `frontend/src/`.

| Component | Responsibility | Where in code | Talks to |
| --- | --- | --- | --- |
| Auth Gate & Router | Calls `GET /upload/api/me` before mounting React; redirects 401 to `/upload/api/auth/login`. Declares routes `/`, `/updatelist`, and `/update/:pdf_hash`. | `main.jsx`, `App.jsx` | Backend API, Header & Navigation, all three page components |
| Header & Navigation | Renders the "ChatEP Document Library" top bar, conditional "Back to library" button on `/update/:pdf_hash`, and Logout button redirecting to `/upload/api/auth/logout`. | `components/Header.jsx` | Backend API |
| Upload Page | Validates single `application/pdf` file selection, posts raw PDF bytes to `POST /pdfs`, and routes on `201` (editor), `409` (existing document + info toast), or `422` (`document_validation_failed` -> repair mode). | `pages/UploadDocumentPage.jsx` | Validation & API Helpers, Backend API |
| Document Library List | Fetches server-filtered, sorted, paginated summaries (`pageSize = 6`, 300 ms debounce) from `GET /documents/update-list` and opens either normal edit or repair mode on row click. | `pages/UpdateDocumentListPage.jsx`, `components/CustomTable.jsx`, `components/SearchBox.jsx`, `components/DocumentStatusSortMenu.jsx` | Validation & API Helpers, Backend API |
| Document Editor & Repair Form | Resizable split-pane view (`20%` to `80%` width). Overlays `manual_data` over `grobid_extraction_data` client-side, manages contributors/affiliations, classifications, description, dirty-state snapshot, and `PUT` with stable `Idempotency-Key` per payload. | `pages/UpdateDocumentPage.jsx`, `components/AuthorDisplay.jsx`, `components/CustomSuccessToast.jsx` | PDF Viewer, Validation & API Helpers, Backend API |
| PDF Viewer | Virtualized continuous-scroll PDF renderer (`react-pdf` + PDF.js `.mjs` worker) using `IntersectionObserver` (`100%` viewport margin), debounced `ResizeObserver`, and zoom (0.5x to 2.5x). | `components/PdfViewer.jsx` | Backend API (`GET /pdfs/{pdf_hash}`) |
| Validation & API Helpers | Constructs `/upload/api/...` URLs from `import.meta.env.BASE_URL` and validates text inputs against `TEXT_REGEX`. | `utils/api.js`, `utils/validation.js` | None |

## Backend API components

![Component diagram of Backend API showing Auth & Sessions, HTTP Endpoint Adapters, Error Normalizer, Restate Client & Upload Coordinator, Restate Workflow Orchestrators, Restate Service Adapters, Document & Pipeline Services, Domain & Canonical Models, and Artifact & Review Store](diagrams/06-components-backend-api.svg)

[PlantUML source](diagrams/06-components-backend-api.puml)

`scepa-api` binds two TCP servers in one Tokio process ([api/src/main.rs](../../../backend/crates/api/src/main.rs)): the public Axum HTTP router on `API_ADDRESS` (`0.0.0.0:3000`) and the Restate SDK HTTP server on `RESTATE_ENDPOINT_ADDRESS` (`0.0.0.0:9080`). On startup it registers `RESTATE_DEPLOYMENT_URL` (`http://app:9080`) with Restate Admin (`POST /deployments`, `force: true`).

| Component | Responsibility | Where in code | Talks to |
| --- | --- | --- | --- |
| Auth & Sessions | Performs OIDC discovery at startup, handles `/auth/login`, `/auth/callback`, `/auth/logout`, `/me`, verifies `SCEPA:EDITOR` in UserInfo `roles`, manages `MemoryStore` signed cookies, and enforces `require_user`. | `crates/api/src/endpoints/auth.rs` | Identity Provider |
| HTTP Endpoint Adapters | Thin Axum handlers for PDFs, documents, drafts, and review cases; serves OpenAPI 3.1 (`/openapi.json`) and Swagger UI (`/swagger-ui/`); enforces 64 MiB body limit, `Idempotency-Key` ID assignment, and pre-workflow validation. | `crates/api/src/endpoints/{mod,pdfs/,documents/,drafts/,review/}` | Error Normalizer, Restate Client & Upload Coordinator, Artifact & Review Store, Document & Pipeline Services, Domain & Canonical Models |
| Error Normalizer | Converts `ApiError`, `DocumentUploadError`, `RestateError`, `Conflict`, and Axum framework errors into safe JSON envelopes (`ErrorResponse` or `DocumentValidationErrorResponse`). | `crates/api/src/error.rs` | Artifact & Review Store (looks up pending `review_cases` for context) |
| Restate Client & Upload Coordinator | Stores raw PDF bytes in Garage before starting ingestion (`DocumentUpload`) and invokes or submits Restate workflows over HTTP ingress (`RestateClient`). | `crates/core/src/document_upload.rs`, `crates/core/src/restate/client.rs` | Document & Pipeline Services (Garage), Restate Server (`:8080`) |
| Restate Workflow Orchestrators | Four durable Restate workflows served on `:9080`: `NewDocumentWorkflow`, `DocumentExtractionWorkflow`, `UpdateDocumentWorkflow`, and `FixDocumentWorkflow`. | `crates/core/src/restate/workflows/` | Restate Service Adapters (via `WorkflowContext`) |
| Restate Service Adapters | Six durable Restate RPC services (`Garage`, `Grobid`, `Tei`, `TypeDb`, `Vector`, `Artifact`) translating `PipelineExecutionError` into `TerminalError` (409/422/500) or retryable `HandlerError`. | `crates/core/src/restate/services/` | Document & Pipeline Services, Artifact & Review Store |
| Document & Pipeline Services | Three-phase `PipelineService` implementations, Garage S3 SigV4 client, GROBID multipart client, TEI XML parser (`quick-xml`), TypeDB schema/graph writer, combined-passage chunker, concurrency-limited OpenAI embedder, and Qdrant client. | `crates/core/src/pipeline/` | Domain & Canonical Models, Artifact & Review Store, Garage, GROBID, TypeDB, Qdrant, Embedding Provider |
| Domain & Canonical Models | `TeiDocument`, `DraftDocument`, `ManualDocument`, `effective_document()`, deterministic UUIDv5 IDs (`identity.rs`), `CanonicalModel`, `canonical_missing_fields()`, and `Conflict` classification. | `crates/core/src/models/`, `crates/core/src/conflict.rs` | None |
| Artifact & Review Store | SQLx pool wrapper (`PostgresReviewStore`, `PostgresPdfStore`) running 7 migrations on startup and managing `document_artifacts`, `pdf_files`, `workflow_pdfs`, and `review_cases`. | `crates/core/src/postgres.rs`, `crates/core/src/pipeline/garage.rs`, `crates/core/migrations/` | Artifact & Review Database (PostgreSQL) |

## Literature MCP components

![Component diagram of Literature MCP showing HTTP & Bearer Auth Layer, MCP Tool Handler, Literature Search Service, Metadata Store, Passage Store, Embedding Client, ONNX Reranker, and Citation & Search Models](diagrams/06-components-literature-mcp.svg)

[PlantUML source](diagrams/06-components-literature-mcp.puml)

`scepa-mcp` sits in its own workspace under `mcp/src/` and opens only read connections to TypeDB and Qdrant.

| Component | Responsibility | Where in code | Talks to |
| --- | --- | --- | --- |
| HTTP & Bearer Auth Layer | Binds Axum on `MCP_ADDRESS` (`0.0.0.0:8002`), serves unauthenticated `GET /health`, and protects `/mcp` with constant-time SHA-256 bearer-token verification. | `mcp/src/main.rs` (`authorize`, `BearerToken`) | MCP Tool Handler |
| MCP Tool Handler | Configures `rmcp` Streamable HTTP (`json_response = true`, `legacy_session_mode = false`, `disable_allowed_hosts()`) and exposes `search_literature`. | `mcp/src/main.rs` (`LiteratureMcp`, `SearchLiteratureParameters`) | Literature Search Service |
| Literature Search Service | Validates `top_k` (`1..=50`) and filters, orchestrates TypeDB filtering, query embedding, Qdrant two-stage passage retrieval, ONNX reranking, and grouping by document. | `mcp/src/search.rs` | Metadata Store, Embedding Client, Passage Store, ONNX Reranker, Citation & Search Models |
| Metadata Store | Connects to TypeDB without TLS, verifies database existence on startup, queries eligible `pdf_hash` values, and loads bibliographic details for ranked documents. | `mcp/src/typedb.rs` | Knowledge Graph Database (TypeDB) |
| Passage Store | Verifies Qdrant collection existence on startup, searches `4 * top_k` source points (`is_combined = false`) filtered by eligible hashes, and fetches linked combined points (`is_combined = true`). | `mcp/src/qdrant.rs` | Vector Store (Qdrant) |
| Embedding Client | Sends `POST {OPENAI_HOST}/embeddings` with bearer auth for a single query string and verifies index `0` in the response. | `mcp/src/embedding.rs` | Embedding Provider |
| ONNX Reranker | Downloads and caches `cross-encoder/ms-marco-MiniLM-L6-v2` from Hugging Face on startup, runs batched inference (`batch_size = 32`, `max_len = 512`) inside `spawn_blocking`, and applies sigmoid scoring. | `mcp/src/reranker.rs` | Hugging Face Hub (cold cache only) |
| Citation & Search Models | Filter enums (`DocumentTypeFilter`, `UserPersonaFilter`, `OrganizationRoleFilter`, `OrganizationTypeFilter`), `DocumentMetadata::refresh_ieee_reference()`, and citation-safe `LiteratureSearchResponse`. | `mcp/src/models.rs` | None |

## State held in process memory

| Process | In-memory state | What happens on restart or scaling |
| --- | --- | --- |
| `scepa-api` | `tower_sessions::MemoryStore` (`pending_login` PKCE/CSRF state and authenticated `User` sessions) | Restarting `scepa-api` logs out all Curators and aborts any in-flight OIDC login redirect. Running more than one `scepa-api` replica breaks session lookup unless sticky sessions or a shared session store is introduced. |
| `scepa-api` | OIDC `CoreProviderMetadata` / JWKS keys loaded once by `AuthState::discover` at startup | Signing key rotation on Authentik requires restarting `scepa-api` if the OIDC client does not refresh metadata dynamically. |
| `scepa-api` | `Arc<tokio::sync::Semaphore>` in `EmbeddingSource` (`EMBEDDING_MAX_CONCURRENCY`, default 4) | Caps embedding concurrency per process only; multiple replicas would multiply outbound concurrency. |
| `scepa-mcp` | `Arc<Mutex<RerankerModel>>` holding ONNX `Session` + `Tokenizer` | Loaded once at startup from `mcp_model_cache` (or downloaded from Hugging Face). Concurrent `search_literature` calls serialize on the mutex during reranking. |
| `scepa-mcp` | `rmcp` `LocalSessionManager` | Tracks Streamable HTTP MCP sessions in memory. Restarting `scepa-mcp` drops active MCP sessions until clients reconnect. |

Workflow progress itself does **not** depend on `scepa-api` memory: Restate Server journals workflow state to `restate_data` and replays it when `scepa-api` returns.

Previous: [Principles](05-principles.md) · Next: [External interfaces](07-external-interfaces.md)
