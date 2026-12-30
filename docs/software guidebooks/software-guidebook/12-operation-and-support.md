# 12. Operation and support

This chapter explains how to verify that the Literature Platform is healthy, how to reach internal administrative tools safely, how to diagnose common failures, and where operational gaps remain.

## Health checks and monitoring

### Container health checks (`compose.yaml`)

| Service | Health check | Interval / retries |
| --- | --- | --- |
| `app` | TCP connect to `127.0.0.1:3000` | 5s / 20 retries (10s start period) |
| `postgres` | `pg_isready -U $POSTGRES_USER -d $POSTGRES_DB` | 5s / 10 retries |
| `typedb` | TCP connect to `127.0.0.1:1729` | 5s / 20 retries |
| `qdrant` | TCP connect to `127.0.0.1:6334` | 5s / 20 retries |
| `garage` | `/garage status` | 5s / 20 retries |
| `grobid` | `curl --fail --silent http://localhost:8070/api/isalive \| grep --quiet true` | 10s / 30 retries (30s start period) |
| `restate` | `restatectl status` | 5s / 20 retries |
| `mcp` | No Compose healthcheck; exposes unauthenticated `GET http://127.0.0.1:8002/health` (`OK`) | Checked during post-deploy verification |
| `frontend` | No Compose healthcheck; checked via `GET /upload/` (`200`) | Checked during post-deploy verification |

### Smoke test and observability gaps

- **Post-deploy verification:** The read-only smoke test in `scepa-deploy` (private) checks public routes (`/upload/`, `/mcp` auth enforcement), container health and restart counts, the Qdrant `scepa` collection, and Restate registration and in-flight invocation count.
- **Logs:** `scepa-api` and `scepa-mcp` log structured tracing output to container stdout (`RUST_LOG=scepa=info` and `scepa_mcp=info` in release). Inspect them on the VM with `docker compose -f compose.release.yaml logs -f app mcp`.
- **What is missing:** No centralized log shipping, metrics collection (Prometheus/Grafana), uptime probing, or alerting is configured in `database-builder-scepa-rs` or `scepa-deploy`. (Langfuse traces Studio chat interactions only, not the Literature Platform.)

## Administrative access over SSH tunnels

Because release ports bind to `127.0.0.1`, inspect internal tools from a workstation using [backend/scripts/tunnel.sh](../../../backend/scripts/tunnel.sh):

```bash
./backend/scripts/tunnel.sh user@<environment-host>
```

This forwards both Literature Platform and Studio admin ports in one SSH session (API `13000->3000`, Literature MCP `18002->8002`, TypeDB gRPC `11729->1729` and HTTP `18000->8000`, PostgreSQL `15432->5432`, Qdrant `16333->6333` / `16334->6334`, Garage admin `13903->3903`, Restate ingress `18080->8080` and fabric `15122->5122`). To open Restate Admin UI locally, add `-L 9070:127.0.0.1:9070` (see [README.md](../../../README.md)).

## Diagnosing common failures

| Symptom | Where to check | Likely cause and remedy |
| --- | --- | --- |
| `scepa-api` fails to start or crash-loops | `docker compose logs app` | Check startup fail-fast steps in order: PostgreSQL connection/migrations, TypeDB `ensure_schema()` / `verify_schema()`, Qdrant dimension/index check, Restate registration (`POST :9070/deployments`, 20 retries), or Authentik `OAUTH_DISCOVERY_URL` reachability. |
| Curator sees `403 Forbidden` after Authentik login | `docker compose logs app` (search `OIDC role check rejected login`) | Log includes `reason`: `subject_mismatch`, `claim_missing_or_not_array` (Authentik provider missing custom SCEPA `profile` scope mapping for `roles`), or `required_role_absent` (user lacks `SCEPA:EDITOR` role in Authentik). |
| PDF upload returns `422` or stalls in review | Operator UI `/updatelist` (filter `requiresFixing`) or PostgreSQL `review_cases` | Canonical validation missed title or contributor (Curator fixes in UI), or GROBID returned `NO_BLOCKS` / `BAD_INPUT_DATA` (scanned/unreadable PDF; terminal failure staged in `review_cases`). |
| Ingestion retries slowly or fails with `503`/`504` | Restate Admin UI (`:9070`) and `docker compose logs app` | Embedding Provider rate limiting (`429` retried up to 5 times, capped by `EMBEDDING_MAX_CONCURRENCY`) or transient GROBID/TypeDB/Qdrant outage. Inspect `sys_invocation` in Restate before restarting or deploying. |
| `scepa-mcp` returns `500` or fails on startup | `docker compose logs mcp` | Cold start could not download `cross-encoder/ms-marco-MiniLM-L6-v2` from Hugging Face, `TYPEDB_DATABASE` or Qdrant `scepa` collection does not exist yet (start `app` first), or Embedding Provider returned non-200 on query embedding. |
| `scepa-cli` returns `401 Unauthorized` | Known bug on `main` | `POST /pdfs/submissions/{workflow_id}` sits behind `require_user` cookie middleware while `scepa-cli` sends no credentials. No workaround exists without changing API auth or CLI. |
| Studio search ignores literature-kind filter | Studio config vs MCP logs | Studio prompts for `literature_kinds` while `scepa-mcp` expects `document_types` ([External interfaces](07-external-interfaces.md)). |

## Routine tasks and migration scripts

- **Zotero classification migration:** [backend/scripts/zotero_classify.py](../../../backend/scripts/zotero_classify.py) matches local PDFs against a Zotero collection (by MD5/DOI/title) and maps Zotero tags to `user_personas` and `literature_kind`. Default mode is read-only; pass `--apply` to update published documents and `--ingest-missing` to upload missing PDFs. Note: against `main` (`5d9db7b`), any HTTP write to `scepa-api` must satisfy session auth.
- **Missing script reference in `backend/README.md`:** [backend/README.md](../../../backend/README.md) (line 77) references `./backend/scripts/migrate_typedb_document_hierarchy/run.sh`, which does **not** exist in the repository at `5d9db7b`.

## Backup, restore, and disaster recovery

There is **no automated backup or restore pipeline** in `database-builder-scepa-rs` or `scepa-deploy`. `scepa-deploy` deployment records explicitly warn that they are inventories, not backups.

Manual export and migration procedures documented in [backend/README.md](../../../backend/README.md):

- **TypeDB export/import** (requires `typedb` console CLI; target DB must not exist on import):
  ```bash
  typedb console --address localhost:1729 --username admin --password password --tls-disabled \
    --command="database export scepa typedb-backup/schema.typeql typedb-backup/data.typedb"
  ```
- **Qdrant collection copy:** Uses `registry.cloud.qdrant.io/library/qdrant-migration` (see [backend/README.md](../../../backend/README.md)).
- **PostgreSQL, Garage, and Restate:** No backup or restore runbook is recorded. Back up PostgreSQL (`pg_dump`) and the Garage volume (`garage_data`, `garage_meta`) before any destructive host maintenance, and never run `docker compose down -v`.

## Support ownership

Formal support roster, on-call rotation, and incident response SLAs are **not recorded** in the repositories.

Previous: [Deployment](11-deployment.md) · Next: [Development environment](13-development-environment.md)
