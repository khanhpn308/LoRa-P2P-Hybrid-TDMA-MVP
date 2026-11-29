# Product Documentation Index

This directory contains the human- and product-facing documentation for the **LoRa P2P Event-Only MVP** (ESP32-WROOM-32E + SX1276 firmware, Go Modular Monolith + PostgreSQL + Mosquitto MQTT 5.0 backend, and Web/Android clients).

> **Agent Harness Documentation:** AI coding agent workflows, standards, governance, knowledge playbooks, reference corpus, verification evidence, and archives live separately under [`docs/agent_harness/`](agent_harness/README.md). Ordinary product tasks do **not** need to load the Harness reference corpus or archive.

## Product Documentation Map

| Area | Canonical Entrypoints | Scope & Authority Notes |
|---|---|---|
| **Architecture & ADRs** | [`docs/adr/README.md`](adr/README.md), [`0004-pure-cad-csma-ca-mac.md`](adr/0004-pure-cad-csma-ca-mac.md), [`interfaces.md`](architecture/interfaces.md), [`deployment.md`](architecture/deployment.md), [`event-driven-edge-design.md`](architecture/event-driven-edge-design.md), [`backlog-rebaseline-ledger.md`](architecture/backlog-rebaseline-ledger.md) | Active MAC V2 authority is ADR-0004 (`#273`: CAD + CSMA/CA + Gateway Continuous RX 24/7). [`system-overview.md`](architecture/system-overview.md) (`R1 DRAFT`) and [`0001-hybrid-tdma.md`](adr/0001-hybrid-tdma.md) are retained for historical provenance only. |
| **Requirements & Decisions** | [`docs/requirements/requirements.md`](requirements/requirements.md), [`contracts/README.md`](../contracts/README.md), [`contracts/OPEN_DECISIONS.md`](../contracts/OPEN_DECISIONS.md) | Versioned contracts and `D01..D13` open decisions govern cross-component boundaries per approval status. |
| **Hardware & SX1276** | [`HARDWARE_INTEGRATION_AND_JOIN_GUIDE.md`](hardware/HARDWARE_INTEGRATION_AND_JOIN_GUIDE.md), [`sx1276/README.md`](hardware/sx1276/README.md) | Selective SX1276 profile/driver/register references; vendor datasheets remain authoritative for silicon/pins. |
| **Development & Operations** | [`monorepo-guide.md`](development/monorepo-guide.md), [`task-breakdown-readiness.md`](development/task-breakdown-readiness.md), [`POSTGRESQL_OPERATIONS_GUIDE.md`](development/POSTGRESQL_OPERATIONS_GUIDE.md), [`wave1-issues.md`](development/wave1-issues.md), [`wave2-issues.md`](development/wave2-issues.md) | Team onboarding, path-scoped Issue workflow, PostgreSQL operations, and wave planning guides. |
| **Deployment & Provisioning** | [`gateway-mtls-provisioning.md`](deploy/gateway-mtls-provisioning.md), [`deploy/README.md`](../deploy/README.md) | Gateway mTLS provisioning and stack deployment guides. |
| **Generated Metadata** | [`docs/generated/db-schema.md`](generated/db-schema.md) | Source-derived deterministic schema metadata from `backend-go/migrations/` (`SOURCE_DERIVED_ONLY`; not live DB introspection). |
| **Product Verification & Audits** | [`acceptance-gates.md`](verification/acceptance-gates.md), [`HARDWARE_TEST_SCENARIOS.md`](verification/HARDWARE_TEST_SCENARIOS.md), [`rf-timing-methodology-and-harness.md`](verification/rf-timing-methodology-and-harness.md), [`ARCHITECTURE_DOCUMENTATION_AUDIT.md`](audits/firmware/ARCHITECTURE_DOCUMENTATION_AUDIT.md) | Product release gates (`G0–G6`), RF/HIL test matrices, and Issue verification records (`docs/verification/issue-*.md`). |
| **Agent Harness Maintenance** | [`docs/agent_harness/README.md`](agent_harness/README.md) | Harness instructions, workflows, governance, coding standards, knowledge playbooks, reference corpus, quality projection ([`QUALITY_SCORE.md`](agent_harness/verification/QUALITY_SCORE.md)), and historical archives. |
