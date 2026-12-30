# 13. Development environment

This chapter gives everything needed to go from a clean workstation to building, running, and testing the Literature Platform locally.

## Prerequisites

- **Docker and Docker Compose** (Compose v2.24+ or v5.x supporting `include`, `!override`, and `!reset`).
- **Rust 1.97** (Edition 2024, Cargo resolver 3) if building or testing `backend/` or `mcp/` outside Docker.
- **Node.js 24 and npm** if running or building `frontend/` outside Docker.
- **Optional tools:** `typedb` console CLI (for manual TypeDB export/import), Python 3 (for `backend/scripts/zotero_classify.py`), PlantUML (for re-rendering guidebook diagrams).

## Repository layout

```text
database-builder-scepa-rs/
├── backend/                 Rust workspace (crates/api, crates/cli, crates/core, scripts/)
├── mcp/                     Standalone Rust project (scepa-mcp)
├── frontend/                React 19 + Vite operator UI (base path /upload/)
├── compose.yaml             Default local development stack with hot reload
├── compose.development.yaml Optional tools profile (typedb-mcp, sonarqube)
├── compose.release.yaml     Release build and loopback-only port overrides
├── .env.example             Complete environment template
├── garage.toml              Single-node Garage configuration
└── workflows.puml           Historical workflow sequence overview (partially drifted)
```

## Access and credentials required before first run

Copy `.env.example` to `.env` at the repository root and supply these external values:

1. **Authentik OIDC credentials (`OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_DISCOVERY_URL`, `OAUTH_LOGOUT_URL`).** Because `scepa-api` executes `AuthState::discover(...)` during startup ([api/src/main.rs](../../../backend/crates/api/src/main.rs)), the API will **not start** without a reachable OIDC discovery URL and non-empty `OAUTH_REQUIRED_ROLE` (`SCEPA:EDITOR`) and `SESSION_SECRET`. Ask a team administrator for the `kg-dev` Authentik client secret and the `SCEPA:EDITOR` role (see [PR #34](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/34)). For local development, keep `OAUTH_REDIRECT_URI=http://localhost:5173/upload/api/auth/callback` and `FRONTEND_BASE_URL=http://localhost:5173/upload/`.
2. **Embedding Provider key (`OPENAI_API_KEY`).** Required for vector publication in `scepa-api` and query embedding in `scepa-mcp` (default host `https://api.tokenfactory.nebius.com/v1/`, model `Qwen/Qwen3-Embedding-8B`).
3. **Outbound HTTPS to Hugging Face Hub** on first boot of `mcp` so `cross-encoder/ms-marco-MiniLM-L6-v2` downloads into the `mcp_model_cache` Docker volume.

## Running the full local stack

Start all nine services with hot reload (`cargo-watch` for `app` and `mcp`, Vite HMR for `frontend`):

```bash
cp .env.example .env
# Fill in OAUTH_* and OPENAI_API_KEY in .env
docker compose up --build
```

Key local URLs once healthy:

- Operator UI: `http://localhost:5173/upload/`
- Backend API: `http://localhost:3000` (Swagger UI at `/swagger-ui/`, OpenAPI at `/openapi.json`, both requiring login)
- Literature MCP: `http://localhost:8002/mcp` (health at `http://localhost:8002/health`)
- Restate Admin UI: `http://localhost:9070`
- Qdrant HTTP / Dashboard: `http://localhost:6333`
- TypeDB HTTP / gRPC: `http://localhost:8000` / `localhost:1729`
- GROBID: `http://localhost:8070`
- Garage S3 / Admin: `http://localhost:3900` / `http://localhost:3903`
- PostgreSQL: `localhost:5432`

Optional development tools (`typedb-mcp` on `:8001`, `sonarqube` on `:9000`):

```bash
docker compose -f compose.development.yaml --profile tools up --build
```

Verify the release Docker build and loopback bindings locally:

```bash
docker compose -f compose.release.yaml config --quiet
docker compose -f compose.release.yaml up --build
```

## Building and testing each workspace natively

### Backend (`backend/`)

```bash
cd backend
cargo check --workspace
cargo test --workspace
cargo run --package scepa-api -- --env-file ../.env
cargo run --package scepa-cli -- --help
```

Unit tests run without external services. Service-dependent integration tests (for example live PostgreSQL, Garage, GROBID, TypeDB, or Qdrant tests) are marked `#[ignore]` and skipped by default.

### Literature MCP (`mcp/`)

```bash
cd mcp
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build --locked --release
```

### Frontend (`frontend/`)

```bash
cd frontend
npm ci
npm run dev
npm run build
```

Note two quirks in `frontend/`:

- [package.json](../../../frontend/package.json) defines only `dev`, `build`, and `preview`. There is no automated frontend test runner or linter configured.
- [frontend/README.md](../../../frontend/README.md) is slightly stale: it mentions `/api` and `VITE_API_URL`, whereas [vite.config.js](../../../frontend/vite.config.js) actually serves under `/upload/`, proxies `/upload/api`, and reads `VITE_API_PROXY_TARGET` (default `http://localhost:3000`).

Previous: [Operation and support](12-operation-and-support.md) · Next: [Decision log](14-decision-log.md)
