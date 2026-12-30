# 9. Data

This chapter covers all four persistent data stores owned by the Literature Platform, plus Restate's durable journal: what each store holds, how schemas are enforced, which store is authoritative, and what is missing for retention and backups.

## Ownership and source-of-truth hierarchy

| Store | Container | Authoritative for | Derived / rebuildable? |
| --- | --- | --- | --- |
| PDF Object Store (Garage) | `garage` | Immutable raw PDF binaries | No (primary binary archive) |
| Artifact & Review Database (PostgreSQL) | `postgres` | Raw TEI XML, `grobid_extraction_data`, Curator `manual_data`, `published_artifact` snapshots, PDF index, and `review_cases` | No (primary curation record) |
| Knowledge Graph Database (TypeDB) | `typedb` | Canonical bibliographic graph queried by Literature MCP | Reconstructible from `published_artifact` in PostgreSQL by re-running TypeDB publication |
| Vector Store (Qdrant) | `qdrant` | 4096-dim source and combined passage vectors and PDF bounding boxes | Reconstructible from `published_artifact` in PostgreSQL by re-running vector publication (costs Embedding Provider API calls) |
| Restate journal | `restate` | In-flight and completed durable workflow execution history | Operational log; completed history is not queried by the application |

The Backend API (`scepa-api`) is the sole writer to all four data stores. Literature MCP (`scepa-mcp`) holds read-only access to TypeDB and Qdrant and never touches PostgreSQL, Garage, or Restate.

## Artifact & Review Database (PostgreSQL)

![Entity-relationship schema of PostgreSQL tables document_artifacts, pdf_files, workflow_pdfs, and review_cases](diagrams/09-schema-postgres.svg)

[PlantUML source](diagrams/09-schema-postgres.puml)

Migrations live in [backend/crates/core/migrations/](../../../backend/crates/core/migrations/) (`0001` through `0007`). `scepa-api` runs them automatically via SQLx at startup (`review_store.migrate()` in [api/src/main.rs](../../../backend/crates/api/src/main.rs)), and [compose.yaml](../../../compose.yaml) also mounts the directory into `/docker-entrypoint-initdb.d:ro` for fresh database initialization.

- **`document_artifacts`** (PK `pdf_hash`, checked `^[0-9a-f]{64}$`): Root row per uploaded document. Holds `tei_xml` (text), `draft_artifact` (JSONB), `published_artifact` (JSONB), `published_at`, `created_at`, and `updated_at`. Partial index `document_artifacts_published_at_idx` speeds up listing published documents (`published_at DESC WHERE published_artifact IS NOT NULL`). Both JSONB columns use the envelope `{ "pdf_hash": "...", "grobid_extraction_data": {...}, "manual_data": { "description": ..., "bibliography": {...}, "classification": {...} } }`.
- **`pdf_files`** (PK/FK `pdf_hash` -> `document_artifacts` `ON DELETE CASCADE`): Maps each SHA-256 hash to its Garage `bucket`, `object_key` (`{pdf_hash}.pdf`), `content_type`, and `size_bytes > 0` with `UNIQUE (bucket, object_key)`.
- **`workflow_pdfs`** (PK `workflow_id`, FK `pdf_hash` -> `document_artifacts` `ON DELETE CASCADE`): Binds each Restate workflow ID to one PDF hash so a workflow ID cannot be reused against a different PDF (`Conflict::WorkflowPdf`).
- **`review_cases`** (PK identity `id`, FK `pdf_hash` -> `document_artifacts` `ON DELETE SET NULL`): Stores staged terminal failures with `workflow_id`, `service`, `phase` (`input_validation`, `processing`, `output_validation`), `error_message`, `artifact_content_type`, `artifact_bytes` (`bytea`), `retryable` (default `false`), `status` (`pending`, `retry_requested`, `skipped`, `resolved`, `aborted`), `resolution` (JSONB), `created_at`, and `resolved_at`. `UNIQUE (workflow_id, service, phase)` keeps failure staging idempotent; partial index `review_cases_pending_idx` indexes pending cases by `created_at`.

## Knowledge Graph Database (TypeDB)

![TypeDB entity and relation schema derived from schema.tql](diagrams/09-schema-typedb.svg)

[PlantUML source](diagrams/09-schema-typedb.puml)

The authoritative schema is [backend/crates/core/schema.tql](../../../backend/crates/core/schema.tql). At startup, `TypeDbStore::ensure_schema()` ([pipeline/typedb.rs](../../../backend/crates/core/src/pipeline/typedb.rs)) creates the database if absent, installs `schema.tql` if needed, and runs a read-transaction `analyze` query across all core types and attributes so schema drift fails fast before traffic arrives.

Key modeling rules:

- **Document subtypes represent literature kinds.** Unclassified documents use the exact base `document` entity. Classified documents use one of the mutually exclusive subtypes `grey_literature`, `scientific_literature`, or `project_report`. `doi` (`@unique`) and `isbn` (`@unique @card(0..)`) belong to base `document` so they work on every subtype.
- **User personas are boolean marker attributes.** `strategic_overview`, `best_practices`, and `target_groups` subtype `user_persona` (`@values(true)`), each with cardinality `0..1` (0 to 3 per document).
- **Entities and relations use deterministic UUIDv5 keys.** Every entity (`document`, `person`, `organization` and its `institution` / `publisher` subtypes, abstract `publication_venue` -> `journal` / `conference`) has a `@key` string ID (`document_id`, `person_id`, `organization_id`, `venue_id`). Every relation (`contribution` -> `authorship` / `peer_review`, abstract `publication_event` -> `submission` / `acceptance` / `publication`, `affiliation`) has a `@unique` string ID. `affiliation` requires at least one `document` playing `evidence` (`@card(1..)`).

## Vector Store (Qdrant) and PDF Object Store (Garage)

![Schema diagram of Qdrant source and combined passage points and Garage PDF objects](diagrams/09-schema-qdrant.svg)

[PlantUML source](diagrams/09-schema-qdrant.puml)

### Qdrant (`scepa` collection)

`QdrantStore::connect` ([pipeline/qdrant.rs](../../../backend/crates/core/src/pipeline/qdrant.rs)) creates collection `scepa` with unnamed `4096`-dimensional Cosine vectors if missing, validates dimension and distance on existing collections, and ensures three payload indexes: `is_abstract` (`Bool`), `is_combined` (`Bool`), and `pdf_hash` (`Keyword`). Wrong index types or named vectors abort startup.

- **Source Passage Points** (`is_combined: false`): Hold `id`, `pdf_hash`, unprefixed `text`, `is_abstract`, `combined_point_ids` (UUID array), `bounding_boxes`, and optional `section` / `heading`.
- **Combined Passage Points** (`is_combined: true`): Hold the same identity, unprefixed 500 to 800 token `text`, `is_abstract`, `source_point_ids` (UUID array), and optional `section` / `heading` (no bounding boxes).

Updating a document deletes stale points and upserts the entire new point set with `wait(true)`. Any breaking change to the payload or index contract requires dropping and recreating the collection and republishing documents; there is no automatic backfill.

### Garage (`scepa-pdfs` bucket)

Garage runs in single-node mode (`replication_factor = 1`, `db_engine = "sqlite"` in [garage.toml](../../../garage.toml)) using volumes `garage_meta` and `garage_data`. Every uploaded PDF is stored once at `{pdf_hash}.pdf` with `Content-Type: application/pdf`. Because keys are SHA-256 content hashes, objects are immutable.

## Volume, retention, backups, and personal data

- **Storage sizing:** Actual corpus size and disk capacity are not recorded in this public repository; host capacity inventories live in the private `scepa-deploy` repository.
- **Retention and deletion:** No retention schedule, archival job, or document-deletion API exists. Uploaded PDFs, PostgreSQL rows, TypeDB entities, Qdrant vectors, and Restate invocation logs accumulate indefinitely until manually removed.
- **Backups:** Neither `database-builder-scepa-rs` nor `scepa-deploy` implements automated backups or snapshots. Manual `typedb console` export/import and Qdrant migration commands are documented in [backend/README.md](../../../backend/README.md) and summarized in [Operation and support](12-operation-and-support.md).
- **Personal data:** Bibliographic records contain author names (`given_name`, `family_name`) and institutional affiliations from public/curated publications. Curator `sub`, `email`, and `name` claims from Authentik live only in `scepa-api`'s in-memory `MemoryStore` session and are never written to PostgreSQL, TypeDB, or Qdrant.

Previous: [Code](08-code.md) · Next: [Infrastructure architecture](10-infrastructure-architecture.md)
