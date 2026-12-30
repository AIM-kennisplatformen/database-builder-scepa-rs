# 11. Deployment

This chapter maps the Literature Platform's containers onto a release VM, explains how configuration and releases work through `scepa-deploy` (private), highlights what changed on `main` since earlier releases, and states what rollback does and does not undo.

## Software-to-infrastructure mapping

All nine runtime services run inside one Docker Compose project (`upload-interface`) on the environment VM via `docker compose -f compose.release.yaml`. No CPU or memory limits are declared per container in `compose.yaml` or `compose.release.yaml`; all nine services share the VM's CPU and RAM with the four Studio containers.

| Container | Compose service | Build source / image | Runtime role |
| --- | --- | --- | --- |
| Web Server + Operator UI | `frontend` | [frontend/Dockerfile](../../../frontend/Dockerfile) (`release`: Node 24 builder -> `nginx:1.29-alpine`) | Single active instance; serves static React bundle and proxies `/upload/api/` |
| Backend API | `app` | [backend/Dockerfile](../../../backend/Dockerfile) (`release`: `cargo-chef` Rust 1.97 -> `debian:bookworm-slim`, `scepa-api`) | Single active process (`restart: unless-stopped`); cannot scale horizontally because sessions live in RAM |
| Literature MCP | `mcp` | [mcp/Dockerfile](../../../mcp/Dockerfile) (`release`: `cargo-chef` Rust 1.97 -> `debian:trixie-slim`, `scepa-mcp`) | Single active process; depends on healthy `app`, `typedb`, `qdrant` |
| Restate Server | `restate` | `docker.restate.dev/restatedev/restate:1.7.2` | Single node (`--node-name=restate-1`) |
| GROBID | `grobid` | `grobid/grobid:0.9.0-crf` | Single stateless extractor (`init: true`, `core` ulimit 0) |
| Artifact & Review Database | `postgres` | `postgres:18-alpine` (floating tag) | Single instance |
| PDF Object Store | `garage` | `dxflrs/garage:v2.3.0` (`--single-node --default-bucket`) | Single node (`replication_factor = 1`) |
| Knowledge Graph Database | `typedb` | `typedb/typedb:3.12.2` | Single node |
| Vector Store | `qdrant` | `qdrant/qdrant:v1.18` (floating minor tag) | Single node |
| Pipeline CLI | None (off-host) | Built locally from `backend/crates/cli` | Not included in `backend/Dockerfile` release image |

Images for `app`, `frontend`, and `mcp` are built directly on the target VM during deployment (`docker compose up -d --build`).

## Runtime configuration and secrets

Each environment VM keeps an untracked `.env` file in its `upload-interface` checkout directory based on [.env.example](../../../.env.example) (exact host paths are documented in `scepa-deploy`). Release deployments must set environment-specific values for:

- **Database and store credentials:** `POSTGRES_USER`, `POSTGRES_PASSWORD`, `TYPEDB_USERNAME`, `TYPEDB_PASSWORD`, `QDRANT_API_KEY`, `GARAGE_ACCESS_KEY`, `GARAGE_SECRET_KEY`.
- **External AI and MCP secrets:** `OPENAI_HOST`, `OPENAI_API_KEY`, `OPENAI_EMBEDDING_MODEL`, `MCP_BEARER_TOKEN` (must match Studio's local `mcp_tools.local.json`).
- **Authentik OIDC (required on `main` since PR #34):** `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_DISCOVERY_URL`, `OAUTH_LOGOUT_URL`, `OAUTH_REDIRECT_URI` (matching the environment's public `/upload/api/auth/callback` URL; see [README.md](../../../README.md) for the production example), `OAUTH_REQUIRED_CLAIM=roles`, `OAUTH_REQUIRED_ROLE=SCEPA:EDITOR`, `FRONTEND_BASE_URL` (`https://<host>/upload/`), and a strong `SESSION_SECRET`. Authentik's OAuth provider for SCEPA must use the custom `profile` scope mapping returning `"roles": [role.name for role in request.user.all_roles()]` ([README.md](../../../README.md)).

## Release workflow (`scepa-deploy`)

Deployment scripts, host inventory, reverse-proxy templates, smoke tests, and deployment records live in the private `scepa-deploy` repository. A push to `main` deploys nothing; environments track the `current-staging` and `current-production` branches in both repositories.

1. **Stage first (plan then apply):** Operators run the deployment tooling in `scepa-deploy` against `staging`. It resolves `current-staging` to exact commit SHAs, verifies that Restate has **zero** in-flight invocations (`sys_invocation`, blocking the deploy if any are active), checks out the target SHA on the VM, builds and starts the release stack with `docker compose -f compose.release.yaml up -d --build --wait` (`upload-interface` before `studio`), updates the host Caddy configuration if changed, runs read-only smoke tests, and writes a deployment record in `scepa-deploy`.
2. **Promote tested SHAs:** After staging verification, operators promote the exact staging commit SHAs for both `studio` and `database-builder-scepa-rs` to `current-production` via `scepa-deploy`.
3. **Production deploy:** Operators repeat the plan-and-apply deployment flow against `production` with explicit confirmation.

## Deploying `main` after PR #34

Because releases deploy from environment branches rather than `main`, check the latest record in `scepa-deploy` before assuming which commit is currently running on staging or production.

When advancing an environment from a commit predating [PR #34](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/34) to `main` (`5d9db7b`), operators must:

- Populate the new `OAUTH_*`, `FRONTEND_BASE_URL`, and `SESSION_SECRET` variables in the environment's `.env` file.
- Configure the Authentik OAuth client and custom `profile` scope mapping for `roles` (`SCEPA:EDITOR`).
- Update post-deploy smoke checks in `scepa-deploy` so they account for authenticated API endpoints.

## Breaking-change deployment rules

- **Restate workflow changes:** Always drain active Restate invocations before deploying (the deployment preflight checks `sys_invocation` automatically). Completed workflow history requires no migration.
- **Qdrant payload or vector-dimension changes:** Drop and recreate the `scepa` collection and republish documents; there is no automatic backfill.
- **TypeDB schema hierarchy changes:** Stop `app` and `mcp` before applying schema migrations so neither service writes against a partially migrated graph.

## Rollback

Code rollback re-runs the `scepa-deploy` deployment tooling pinned to the previous commit SHAs recorded in the deployment log for both `upload-interface` and `studio`.

Rollback is **non-atomic and code-only**:

- It rebuilds and restarts containers at the earlier SHA and can restore the previous host Caddy configuration from its pre-deploy backup.
- It does **not** undo PostgreSQL migrations (`0001` to `0007`), TypeDB schema changes, Qdrant collection changes, or Restate workflow history. Never run `docker compose down -v` or `docker volume prune` during recovery.

Previous: [Infrastructure architecture](10-infrastructure-architecture.md) · Next: [Operation and support](12-operation-and-support.md)
