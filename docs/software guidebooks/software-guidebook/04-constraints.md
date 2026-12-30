# 4. Constraints

This chapter records the external, platform, and technical limits imposed on the Literature Platform, where each limit comes from, and which design choices it restricts.

## Infrastructure and hosting constraints

| Constraint | Source | Architectural impact |
| --- | --- | --- |
| Shared single-VM hosting with Studio | SCEPA operations setup ([README.md](../../../README.md), [PR #28](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/28), and `scepa-deploy`) | The Operator UI must run under the `/upload/` base path and its API under `/upload/api/`, while Literature MCP sits at `/mcp`, sharing one HTTPS hostname and one Caddy reverse proxy with Studio (`/chatep/`). All release containers must bind to `127.0.0.1` so internal data stores are unreachable from the internet. |
| Studio container access to Literature MCP | Shared-host Docker networking ([compose.release.yaml](../../../compose.release.yaml), commit `9693b64`) | Literature MCP binds to `${DOCKER_HOST_GATEWAY:-172.17.0.1}:8002` in addition to `127.0.0.1:8002` and disables `rmcp` allowed-host checks (`disable_allowed_hosts()`) so proxied and bridge requests are accepted. |
| No cloud-managed databases or object stores | Single-VM Compose deployment | PostgreSQL, TypeDB, Qdrant, Garage, GROBID, and Restate all run as single-node Docker containers backed by local Docker named volumes on the VM's data disk. |

## Identity and external service constraints

| Constraint | Source | Architectural impact |
| --- | --- | --- |
| Shared Authentik Identity Provider with custom `roles` claim | SCEPA security requirement ([Issue #30](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/30), [PR #34](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/34)) | Authentik's default `profile` scope does not emit role names. Deployments require a custom SCEPA `profile` scope mapping returning `"roles": [role.name for role in request.user.all_roles()]`. `scepa-api` must fetch UserInfo at callback time (rather than relying on ID-token claims alone) and cannot start unless `OAUTH_DISCOVERY_URL` is reachable. |
| External OpenAI-compatible Embedding Provider rate limits and fixed vector width | Provider API (default Nebius `Qwen/Qwen3-Embedding-8B`, 4096 dimensions) | Changing the embedding model or dimension breaks compatibility with existing Qdrant vectors and requires recreating the collection. Rate limits force process-wide concurrency capping (`Semaphore`) and `429` retry handling in `backend/`. |
| GROBID 0.9.0-crf extraction limits | Off-the-shelf GROBID service ([pipeline/grobid.rs](../../../backend/crates/core/src/pipeline/grobid.rs)) | GROBID needs raw PDF bytes and returns HTTP 500 with `NO_BLOCKS` or `BAD_INPUT_DATA` for unreadable or scanned PDFs. The pipeline must inspect response bodies to treat those codes as terminal failures rather than retrying indefinitely. |
| Cold-start download from Hugging Face Hub | Local ONNX reranker (`cross-encoder/ms-marco-MiniLM-L6-v2`) in `mcp/` | The host needs outbound HTTPS access to Hugging Face on first startup unless `mcp_model_cache` is pre-populated. |

## Engine and storage constraints

| Constraint | Source | Architectural impact |
| --- | --- | --- |
| Restate workflow replay determinism | Restate 1.7.2 durable execution model ([backend/README.md](../../../backend/README.md) and `scepa-deploy`) | Changing step order or request types inside an active workflow breaks replay. Deployments must drain all in-flight invocations (`sys_invocation` count = 0) before updating `scepa-api`; the deployment tooling enforces this as a blocking preflight check. |
| Qdrant schema changes have no automatic backfill | Qdrant collection design ([README.md](../../../README.md), [PR #20](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/20), [PR #28](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/28)) | Breaking changes to vector dimension, distance metric, or payload fields/indexes require recreating the `scepa` collection and republishing all documents. |
| TypeDB 3.12 strict schema typing | TypeDB driver and [schema.tql](../../../backend/crates/core/schema.tql) | Document subtypes (`grey_literature`, `scientific_literature`, `project_report`) are mutually exclusive and checked at query analysis time. Structural schema changes require offline migration while `scepa-api` and `scepa-mcp` are stopped. |
| Standalone portability of `mcp/` | Project layout rule ([mcp/README.md](../../../mcp/README.md)) | `mcp/` must remain a self-contained Rust crate with its own `Cargo.toml`, `Cargo.lock`, and `Dockerfile`, and zero path dependency on `backend/crates/core`. Schema knowledge (TypeDB labels, Qdrant payload field names) is therefore duplicated across `backend/` and `mcp/` and must be kept in sync manually. |

## Toolchain and build constraints

- **Rust 1.97 and Edition 2024.** Both `backend/Cargo.toml` (`resolver = "3"`) and `mcp/Cargo.toml` target Rust Edition 2024 and build inside `lukemathwalker/cargo-chef:0.1.78-rust-1.97-*` containers (`bookworm` for backend, `trixie` for MCP).
- **Node 24 and Nginx 1.29.** [frontend/Dockerfile](../../../frontend/Dockerfile) builds the React bundle on `node:24-alpine` and serves it from `nginx:1.29-alpine`. Nginx's default MIME table omits `.mjs`, so [nginx.conf](../../../frontend/nginx.conf) must explicitly serve `.mjs` files as `application/javascript` or browsers reject the PDF.js module worker.
- **Docker Compose feature requirements.** [compose.release.yaml](../../../compose.release.yaml) and [compose.development.yaml](../../../compose.development.yaml) rely on Compose `include`, `!override`, and `!reset` directives (supported by Docker Compose v2.24+ / v5.x).

Previous: [Quality attributes](03-quality-attributes.md) · Next: [Principles](05-principles.md)
