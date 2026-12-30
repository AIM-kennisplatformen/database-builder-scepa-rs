# 10. Infrastructure architecture

This chapter describes the virtual machine topology, network exposure, persistent volumes, and resilience posture that host the Literature Platform in staging and production, based on [compose.release.yaml](../../../compose.release.yaml) and the deployment conventions in `scepa-deploy` (private).

## Deployment topology

![Deployment diagram showing a release environment VM with Caddy, the upload-interface and studio Docker Compose stacks, the separate Identity Provider, and external Embedding Provider and Hugging Face Hub](diagrams/10-infrastructure.svg)

[PlantUML source](diagrams/10-infrastructure.puml)

## Environments and hosts

Each release environment (staging and production) runs on a single Linux virtual machine shared between two Docker Compose projects: `upload-interface` (this repository) and `studio`.

| Environment | Role | Isolation | Deployment branch |
| --- | --- | --- | --- |
| Staging | Pre-release verification before promoting to production | Separate VM, data volumes, and credentials from production | `current-staging` |
| Production | Live service (public hostname documented in [README.md](../../../README.md)) | Dedicated VM, data volumes, and credentials | `current-production` |
| Identity Provider | Authentik OIDC provider | Runs on a separate host, managed outside this repository | Separate from this repo |

Hostnames (other than the production URL in [README.md](../../../README.md)), IP addresses, filesystem paths, VM specifications, and exact host package versions are intentionally kept in the private `scepa-deploy` repository rather than here. Hardware selection criteria and capacity calculations are **not recorded** in this repository.

## Network and port exposure

Caddy runs directly on the host, terminates HTTPS (ports 80 and 443), and routes traffic by path prefix (configured from templates in `scepa-deploy`; [README.md](../../../README.md) shows an illustrative Caddyfile):

- `/upload*` -> `127.0.0.1:5173` (Web Server container, Nginx port 80; note Caddy preserves `/upload/`).
- `/mcp*` -> `127.0.0.1:8002` (Literature MCP, with `flush_interval -1` for Streamable HTTP).
- `/chatep*` -> `127.0.0.1:10090` (Studio frontend).
- Any other path -> `302` redirect to `/chatep`.

In `compose.release.yaml`, every Literature Platform container port is bound to `127.0.0.1` so internal data stores and admin endpoints are never exposed on the VM's public interface. Literature MCP additionally binds to `${DOCKER_HOST_GATEWAY:-172.17.0.1}:8002` so containers in the separate `studio` Compose network can reach it via the Docker host bridge if configured to do so.

| Compose service | Container port(s) | Development binding (`compose.yaml`) | Release binding (`compose.release.yaml`) |
| --- | --- | --- | --- |
| `frontend` (Web Server) | `5173` (dev) / `80` (release) | `0.0.0.0:${FRONTEND_PORT:-5173}` | `127.0.0.1:${FRONTEND_PORT:-5173}:80` |
| `app` (Backend API) | `3000` (HTTP), `9080` (Restate internal) | `0.0.0.0:${API_PORT:-3000}` | `127.0.0.1:${API_PORT:-3000}:3000` |
| `mcp` (Literature MCP) | `8002` | `0.0.0.0:${MCP_PORT:-8002}` | `127.0.0.1:8002` and `172.17.0.1:8002` |
| `typedb` | `1729` (gRPC), `8000` (HTTP) | `0.0.0.0:${TYPEDB_GRPC_PORT}`, `:8000` | `127.0.0.1:${TYPEDB_GRPC_PORT}`, `:8000` |
| `postgres` | `5432` | `0.0.0.0:${POSTGRES_PORT}` | `127.0.0.1:${POSTGRES_PORT}:5432` |
| `qdrant` | `6333` (HTTP), `6334` (gRPC) | `0.0.0.0:6333`, `:6334` | `127.0.0.1:6333`, `:6334` |
| `garage` | `3900` (S3), `3903` (Admin) | `0.0.0.0:3900`, `:3903` | `127.0.0.1:3900`, `:3903` |
| `grobid` | `8070` | `0.0.0.0:${GROBID_PORT}` | `127.0.0.1:${GROBID_PORT}:8070` |
| `restate` | `8080` (ingress), `9070` (admin), `5122` (fabric) | `0.0.0.0:8080`, `:9070`, `:5122` | `127.0.0.1:8080`, `:9070`, `:5122` |

Administrators reach loopback-only services remotely through SSH local port forwarding using [backend/scripts/tunnel.sh](../../../backend/scripts/tunnel.sh).

## Persistent volumes

All persistent data lives in Docker-managed named volumes under the `upload-interface` Compose project prefix on the VM's Docker data-root:

- `upload-interface_postgres_data` (`/var/lib/postgresql`)
- `upload-interface_typedb_data` (`/var/lib/typedb/data`)
- `upload-interface_qdrant_data` (`/qdrant/storage`)
- `upload-interface_garage_data` (`/var/lib/garage/data`) and `upload-interface_garage_meta` (`/var/lib/garage/meta`)
- `upload-interface_restate_data` (`/restate-data`)
- `upload-interface_mcp_model_cache` (`/models/huggingface`, caches the downloaded ONNX reranker)

## Resilience, security posture, and ownership

- **Single point of failure.** Each environment is one VM with single instances of every container (`replication_factor = 1` in Garage, single-node PostgreSQL, TypeDB, Qdrant, Restate, GROBID). There is no automatic failover, clustering, or standby host.
- **Host hardening and firewalling.** Release containers bind only to loopback (`127.0.0.1`, plus the Docker host gateway for Literature MCP), leaving Caddy as the sole public HTTP/HTTPS listener. Host firewall rules, SSH access controls, and OS patching policy are managed outside this repository and recorded in `scepa-deploy` (private) or are **not recorded**.
- **Ownership.** Formal infrastructure ownership, SSH access rosters, escalation contacts, and maintenance windows are **not recorded** in this public repository; operators use the private `scepa-deploy` repository for environment-specific details.

Previous: [Data](09-data.md) · Next: [Deployment](11-deployment.md)
