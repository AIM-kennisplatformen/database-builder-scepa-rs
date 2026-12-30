# 1. Context

This chapter explains why the Literature Platform exists, who uses it, and which outside systems it depends on. After reading it you can place the system in the wider SCEPA setup and separate working behaviour on `main` from open work items.

## Purpose

The Literature Platform turns raw PDF publications about energy poverty into a curated, searchable evidence base. It accepts PDF uploads, extracts text and bibliographic metadata with GROBID, stores an immutable copy of the extraction alongside manual editor corrections, publishes structured metadata to TypeDB and passage vectors to Qdrant, and serves semantic passage search with formatted IEEE references over the Model Context Protocol (MCP).

In September 2026 ([PR #28](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/28)), this Rust repository replaced two earlier Python services: `database-builder-scepa` and `mcp_server_scepa`. Combining ingestion, curation, storage, and retrieval in one repository gave the team one Compose stack to deploy alongside [Studio](https://github.com/AIM-kennisplatformen/studio). Studio (shown to end users as ChatEP) handles the chat interface and topic graph, while the Literature Platform owns the document corpus and retrieval.

## Stakeholders

| Stakeholder | Interest | How they interact with the Literature Platform |
| --- | --- | --- |
| Curator (SCEPA editor) | Build and maintain an accurate, classified library of energy-poverty literature | Uses the Operator UI under `/upload/` after signing in through Authentik with the `SCEPA:EDITOR` role |
| Non-expert user (ChatEP user) | Get grounded answers with verifiable citations | Never touches the Literature Platform directly; asks questions in Studio, which calls Literature MCP |
| Administrator (IT operations) | Deploy releases, protect internal services, and troubleshoot stuck workflows | Runs `scepa-deploy` scripts, forwards internal ports over SSH (`tunnel.sh`), and runs offline migration tools |
| Development team | Extend ingestion, schema, editor forms, and retrieval safely | Works in the Rust (`backend/`, `mcp/`) and React (`frontend/`) workspaces |

No repository records who grants or revokes the `SCEPA:EDITOR` role in Authentik or who acts as the formal on-call owner for production incidents.

## System context

![System context of the Literature Platform showing Curator, Administrator, Studio, Identity Provider, Embedding Provider, and Hugging Face Hub](diagrams/01-system-context.svg)

[PlantUML source](diagrams/01-system-context.puml)

| Neighbour | What it is and what crosses the boundary |
| --- | --- |
| Curator | Signs in via the Identity Provider, uploads single PDFs, reviews failed extractions, edits metadata and descriptions, assigns personas and literature kinds, and inspects the rendered PDF beside the form. |
| Administrator | Deploys the Compose stack through `scepa-deploy`, inspects internal stores and Restate admin endpoints over SSH tunnels, and may run `scepa-cli` or `zotero_classify.py`. |
| Studio | Separate system (`AIM-kennisplatformen/studio`). Calls only Literature MCP at `POST /mcp` with a static bearer token and invokes one tool, `search_literature`. Studio never connects directly to TypeDB, Qdrant, PostgreSQL, Garage, or the Backend API. |
| Identity Provider | Authentik over OpenID Connect. Backend API performs OpenID Connect discovery at startup (`OAUTH_DISCOVERY_URL`), redirects browsers through PKCE authorization code login, exchanges codes for tokens, and verifies `SCEPA:EDITOR` in the UserInfo `roles` claim before issuing a session cookie. |
| Embedding Provider | External OpenAI-compatible embeddings API (default `https://api.tokenfactory.nebius.com/v1/`, model `Qwen/Qwen3-Embedding-8B`, 4096 dimensions). Backend API calls it during ingestion to embed source and combined passages; Literature MCP calls it during search to embed user queries. |
| Hugging Face Hub | Public model registry. Literature MCP downloads the ONNX cross-encoder reranker (`cross-encoder/ms-marco-MiniLM-L6-v2`, revision `main`) when its local cache volume (`mcp_model_cache`) is empty. |

An additional external service, the Zotero Web API (`https://api.zotero.org`), is called only by the standalone migration helper [zotero_classify.py](../../../backend/scripts/zotero_classify.py). No running service contacts Zotero.

## What works on `main` versus what is open

On `main` (`5d9db7b`), the full Curator workflow works end to end: Authentik sign-in with role check, synchronous PDF upload, GROBID and TEI extraction, durable Restate publication to TypeDB and Qdrant, duplicate PDF detection, side-by-side PDF viewing and editing, failure repair, server-side library search/filter/sort/pagination, and authenticated MCP retrieval.

Several gaps and open issues remain visible in the repository:

- **CLI uploads are blocked by API auth.** [PR #34](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/pull/34) placed `POST /pdfs/submissions/{workflow_id}` behind `require_user` session middleware in [endpoints/mod.rs](../../../backend/crates/api/src/endpoints/mod.rs), while [scepa-cli](../../../backend/crates/cli/src/main.rs) sends unauthenticated requests and receives HTTP 401.
- **No access-denied screen.** A user who logs into Authentik without `SCEPA:EDITOR` receives a raw HTTP 403 from `/upload/api/auth/callback` ([Issue #37](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/37)).
- **Studio-to-MCP filter name mismatch.** Studio's prompt ([`studio/backend/src/config.py`](https://github.com/AIM-kennisplatformen/studio/blob/main/backend/src/config.py)) tells its model to pass `literature_kinds`, whereas Literature MCP expects `document_types` ([mcp/src/main.rs](../../../mcp/src/main.rs)). [External interfaces](07-external-interfaces.md) details this mismatch.
- **External bibliographic enrichment is not built.** Sending `enrich: true` on repair returns HTTP 422 (`External enrichment is not available`), and automated ROR, OpenAlex, or Semantic Scholar reconciliation ([Issue #16](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs/issues/16)) does not exist.
- **Environment branches are deployed separately from `main`.** Releases deploy from `current-staging` and `current-production` rather than directly from `main`; check the private `scepa-deploy` records before assuming a commit on `main` is live.

Previous: [Index](00-index.md) · Next: [Functional overview](02-functional-overview.md)
