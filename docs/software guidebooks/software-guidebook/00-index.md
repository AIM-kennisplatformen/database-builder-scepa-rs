# Literature Platform software guidebook

The Literature Platform ingests PDF documents, extracts text and bibliographic metadata, lets domain editors repair and classify records, stores the resulting graph and passage vectors, and serves semantic literature search to [Studio](https://github.com/AIM-kennisplatformen/studio) (ChatEP).

This guidebook explains what the repository cannot tell you quickly and links to the source files for exact details. It follows [Simon Brown's guidebook method](https://softwarearchitecturefordevelopers.com/) from *Software Architecture for Developers, Volume 2*, and his [C4 model](https://c4model.com/) for diagrams.

The text describes the `main` branch of `database-builder-scepa-rs` at commit `5d9db7b` of 29 November 2026. It does not describe what runs on staging or production today. [Deployment](11-deployment.md) explains how environment branches and server deployments relate to `main`.

## Where to start

| You want to | Read |
| --- | --- |
| Understand what the Literature Platform does and who uses it | [Context](01-context.md), then [Functional overview](02-functional-overview.md) |
| Find where code lives before editing | [Software architecture](06-software-architecture.md), then [Code](08-code.md) |
| Run the stack and tests on a clean machine | [Development environment](13-development-environment.md) |
| Deploy a release or roll one back | [Deployment](11-deployment.md) |
| Check health, forward admin ports, or diagnose failures | [Operation and support](12-operation-and-support.md) |
| Integrate with the HTTP API or the Literature MCP tool | [External interfaces](07-external-interfaces.md) |
| Inspect schemas, storage ownership, or retention | [Data](09-data.md) |
| Judge whether a design change fits existing rules | [Quality attributes](03-quality-attributes.md), [Constraints](04-constraints.md), [Principles](05-principles.md) |
| See why major choices were made | [Decision log](14-decision-log.md) |

## Chapters

| Chapter | Question it answers |
| --- | --- |
| [1. Context](01-context.md) | Why does the Literature Platform exist, who uses it, and what surrounds it? |
| [2. Functional overview](02-functional-overview.md) | What can people and connected systems do, and what is still unbuilt? |
| [3. Quality attributes](03-quality-attributes.md) | What measurable limits hold today, and what remains unmeasured or out of scope? |
| [4. Constraints](04-constraints.md) | Which imposed technical and operational limits restrict the design? |
| [5. Principles](05-principles.md) | Which recurring engineering rules does the team follow in this codebase? |
| [6. Software architecture](06-software-architecture.md) | What are the containers and components, and what state stays in process memory? |
| [7. External interfaces](07-external-interfaces.md) | What do the HTTP API, Literature MCP, and external providers expect from each other? |
| [8. Code](08-code.md) | How do ingestion, chunking, and retrieval work in code, and how do I extend them? |
| [9. Data](09-data.md) | What lives in PostgreSQL, TypeDB, Qdrant, Garage, and Restate, and who owns it? |
| [10. Infrastructure architecture](10-infrastructure-architecture.md) | Which machines, networks, ports, and volumes host the system? |
| [11. Deployment](11-deployment.md) | How does a release reach staging or production, and what happens on rollback? |
| [12. Operation and support](12-operation-and-support.md) | How do I verify health, inspect internal stores, and troubleshoot failures? |
| [13. Development environment](13-development-environment.md) | How do I configure, build, run, and test each workspace locally? |
| [14. Decision log](14-decision-log.md) | Which major design choices were made, and what evidence records their reasons? |

## Neighbouring repositories

| Repository | Contents |
| --- | --- |
| [database-builder-scepa-rs](https://github.com/AIM-kennisplatformen/database-builder-scepa-rs) | This system: Operator UI, Backend API, Pipeline CLI, Literature MCP, and Docker Compose stack |
| [studio](https://github.com/AIM-kennisplatformen/studio) | ChatEP web application and backend that queries Literature MCP |
| [scepa-deploy](https://github.com/AIM-kennisplatformen/scepa-deploy) (private) | Deployment scripts, Caddy reverse proxy templates, smoke tests, and deployment records for both stacks |

## How this guidebook was made

An AI coding agent drafted this first edition from commit `5d9db7b` of `database-builder-scepa-rs`, its GitHub issues and pull requests, and the deployment conventions maintained in `scepa-deploy`. The development team has not yet reviewed or accepted it. Remove this paragraph once the team reviews and accepts the text.

## Keeping it current

Update the affected chapter and diagram in the same pull request as any code or configuration change that makes them stale. Keep each fact in one chapter and link to it from elsewhere. Diagram sources live in [diagrams](diagrams/). After editing a `.puml` file, re-render its SVG:

```bash
cd "docs/software guidebooks/software-guidebook/diagrams"
plantuml -tsvg 06-containers.puml
```

Project-specific chapter instructions live in [software-guidebook-instructions](../software-guidebook-instructions/00-index.md).

Next: [Context](01-context.md)
