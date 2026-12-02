# Agent Harness Documentation Map & Relocation Ledger

> **Authority:** Root [`AGENTS.md`](../../AGENTS.md) remains the sole global instruction router. Product and human-facing documentation lives under [`docs/README.md`](../README.md). This directory (`docs/agent_harness/`) consolidates all Harness-specific workflows, governance, canonical standards, agent knowledge, reference corpus, verification reports, state schemas, and cold archives under Issue `#456` without altering rule semantics, security gates, or historical acceptance verdicts (`FINAL_ACCEPTANCE_REPORT.md` remains `FAIL` pending `#424`/`gofmt`/`#427`/`H2-TOL-02`/`OD-09`).

## 1. Progressive Disclosure & Canonical Structure

Load **only** the tier needed for the active task; ordinary C/Go implementation tasks receive only Host-selected rows from `standards/` plus relevant product sources (`AGENTS.md §5`) and MUST NOT load `references/`, `archive/`, or `verification/agent-conformance-scenarios.md`:

| Category | Canonical Path | Purpose & Loading Policy |
|---|---|---|
| **Global Router** | [`AGENTS.md`](../../AGENTS.md) | Compact global invariants, mandatory G0 context gate, domain routing |
| **Agent Roles & Skills** | [`.agents/agents/harness-coordinator.md`](../../.agents/agents/harness-coordinator.md), [`harness-issue-creator.md`](../../.agents/agents/harness-issue-creator.md), [`worker.md`](../../.agents/agents/worker.md), [`auditor.md`](../../.agents/agents/auditor.md), [`.agents/skills/README.md`](../../.agents/skills/README.md) | Coordinator, CodeGraph-first Issue Creator (`Tạo Issue, yêu cầu: ...`), scoped Maker, read-only `Fresh-Independent-Auditor`, and version-pinned skill extension policy |
| **Workflows** | [`workflows/`](workflows/harness-fast-lane.md) | Active SOPs: [`harness-issue-creation.md`](workflows/harness-issue-creation.md), `harness-fast-lane.md`, `harness-quality-gates.md`, `harness-pr-review.md`, `harness-onboarding.md`, `harness-mcp-onboarding.md`, and `AI_TASK_START_PROTOCOL.md` (`DRAFT`) |
| **Governance** | [`governance/`](governance/ADVANCED_PACK.md) | `HARNESS_SPEC.md`, `HARNESS_MASTER_PLAN.md`, `ADVANCED_PACK.md` (`OD-05`), `provider-decision.md` (`OD-04`), `PATTERN_ASSESSMENT.md` (P09), and [`governance/adr/0005-verified-bounded-mandatory-rule-partitions.md`](governance/adr/0005-verified-bounded-mandatory-rule-partitions.md) |
| **Normative Standards** | [`standards/coding-standards.md`](standards/coding-standards.md) | Sole canonical standards (Host-selected per task): [`firmware/C_CODING_STANDARD_V2.md`](standards/firmware/C_CODING_STANDARD_V2.md) (`112` rules: `CPL-001..008` + `104` V2 + `§0.1`), [`backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md`](standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md) (`156` rules: `GPL-001..008` + `148` V2 + `§0.1`), and [`standards-migration.md`](standards/standards-migration.md) (`#453` crosswalk) |
| **Task Knowledge** | [`knowledge/firmware/`](knowledge/firmware/ESP32_LORA_ENGINEERING_PLAYBOOK.md) | `ESP32_LORA_ENGINEERING_PLAYBOOK.md` (task-indexed firmware troubleshooting) and `ESP32_SKILL_GAP_ANALYSIS_PLAN.md` (read-only skill audit policy; no skills activated) |
| **Reference Corpus** | [`references/harness-engineering/README.md`](references/harness-engineering/README.md) | Offline coursebook corpus (`REFERENCE_INDEX.md` + `knowledge/01..06.md`) — Harness tasks only |
| **Verification & Quality** | [`verification/QUALITY_SCORE.md`](verification/QUALITY_SCORE.md) | `QUALITY_SCORE.md` (grades & GitHub debt projection), `FINAL_ACCEPTANCE_REPORT.md` (P10), `OVERHEAD_EVALUATION.md` (P08-E), `EXPERIMENT_LOG.md` (P08-D), `harness-pr-review-acceptance.md`, and evaluation-only `agent-conformance-scenarios.md` |
| **State Schemas** | [`state/features/schema.json`](state/features/schema.json) | One-way durable feature-handoff schema (`feature_state.py`) |
| **Historical Archive** | [`archive/`](archive/phase-01/HARNESS_BASELINE_REPORT.md) | Cold provenance & byte-preserved historical records (`phase-01/`, `audits/firmware/`, `standards/GO_BACKEND_ENGINEERING_STANDARD_V1.0.md`, superseded pilot SOPs) — never hot Worker input |
| **Runtime CLI & Tests** | [`scripts/agent_harness/`](../../scripts/agent_harness/core/orchestrator.py) & [`tests/agent_harness/`](../../tests/agent_harness/test_layout_consolidation.py) | Host gates (`agent_context.py`, `standards_policy.py`, `scope.py`, `check.py`, `quality_gates.py`, `pr_review.py`, `advanced_pack.py`, `feature_state.py`, `observability.py`, `orchestrator.py`, `improvement.py`, `overhead.py`) |

---

## 2. Relocation Ledger (`#456` Consolidation & Prior `#452`–`#453` History)

**Pinned pre-move baseline revision (Issue `#456`):** `5078ad7af18477ba8adf7e90a325c1774d605b3d` (merged PR `#455`). Any frozen historical file under `archive/` whose preserved bytes contain historical relative links resolves against that pinned revision and the mapping below.

### 2.1 Issue `#456` Move & Disposition Map (from `5078ad7`)

| Previous Path (`5078ad7`) | New Canonical Path / Disposition | Notes & Preservation Status |
|---|---|---|
| `docs/harness/README.md` | `docs/agent_harness/README.md` | Updated canonical map, progressive disclosure, and relocation ledger |
| `docs/harness/{harness-fast-lane,harness-onboarding,harness-mcp-onboarding,harness-pr-review,harness-quality-gates,AI_TASK_START_PROTOCOL}.md` | `docs/agent_harness/workflows/*.md` | Active SOPs + `AI_TASK_START_PROTOCOL.md` (`DRAFT` retained) |
| `docs/harness/{HARNESS_SPEC,HARNESS_MASTER_PLAN,ADVANCED_PACK,provider-decision,PATTERN_ASSESSMENT}.md` | `docs/agent_harness/governance/*.md` | Active governance & architecture specs (`OD-04`, `OD-05`, P09) |
| `docs/adr/0005-verified-bounded-mandatory-rule-partitions.md` | [`docs/agent_harness/governance/adr/0005-verified-bounded-mandatory-rule-partitions.md`](governance/adr/0005-verified-bounded-mandatory-rule-partitions.md) | ADR ID/status preserved; linked from central [`docs/adr/README.md`](../adr/README.md) |
| `docs/standards/{coding-standards.md,firmware/C_CODING_STANDARD_V2.md,backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md}` | `docs/agent_harness/standards/...` | All `112` C and `156` Go rule rows, IDs, counts, and row SHA-256 preserved; only prose relative links updated (`C`: `732e65e646483b56cb8f1a2bf8693354bc915ea1f2d905b52b53dcd539668f90` → `23e1daf7225522ae6619ce051fdff048fc3c6c01910e566d0251bc11df711609`; `GO`: `506b78c4f16f885687e5af32ad642955e2362971859a731f01df6b68ecb4d222` → `4d961a22ec6d2f5b8147c284972370324092c6c1124bbace933fc969dccd969d`) |
| `docs/harness/standards-migration.md` | [`docs/agent_harness/standards/standards-migration.md`](standards/standards-migration.md) | `#453` rule crosswalk consolidated under `standards/` |
| `docs/development/firmware/{ESP32_LORA_ENGINEERING_PLAYBOOK,ESP32_SKILL_GAP_ANALYSIS_PLAN}.md` | `docs/agent_harness/knowledge/firmware/*.md` | Task-indexed playbook & read-only skill audit policy |
| `docs/references/harness-engineering/**` | `docs/agent_harness/references/harness-engineering/**` | Pinned offline coursebook corpus (`#419`); provenance/anchors preserved |
| `docs/QUALITY_SCORE.md` | [`docs/agent_harness/verification/QUALITY_SCORE.md`](verification/QUALITY_SCORE.md) | Linked from [`docs/README.md`](../README.md); grades/debt unchanged |
| `docs/harness/{FINAL_ACCEPTANCE_REPORT,OVERHEAD_EVALUATION,EXPERIMENT_LOG}.md` | `docs/agent_harness/verification/*.md` | P10/P08-E/P08-D verification reports |
| `docs/verification/{agent-conformance-scenarios,harness-pr-review-acceptance}.md` | `docs/agent_harness/verification/*.md` | Evaluation scenarios & PR review acceptance matrix |
| `docs/harness/features/schema.json` | [`docs/agent_harness/state/features/schema.json`](state/features/schema.json) | Durable feature-state schema |
| `docs/harness/phase-01/*` (`5` files) | `docs/agent_harness/archive/phase-01/*` | **Byte-for-byte preserved** frozen P01 evidence & manifests |
| `docs/harness/archive/*` (`5` files) | `docs/agent_harness/archive/*` | **Byte-for-byte preserved** superseded pilot SOPs |
| `docs/audits/firmware/{UPSTREAM_SKILL_AUDIT_ISSUE_102,C_STANDARD_SOURCE_TRACEABILITY}.md` | `docs/agent_harness/archive/audits/firmware/*.md` | **Byte-for-byte preserved** cold provenance archives |
| `docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V1.0.md` | `docs/agent_harness/archive/standards/GO_BACKEND_ENGINEERING_STANDARD_V1.0.md` | **Byte-for-byte preserved** superseded v1.0 draft |
| `docs/development/{firmware/C_CODING_STANDARD_V2.md,backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md,coding-standards.md}` | **Removed (`git rm`)** | Legacy zero-rule pointers retired after updating all active consumers |
| *(New)* | [`docs/README.md`](../README.md) | Concise human/product documentation index |

### 2.2 Prior Consolidation Provenance (`#452` & `#453`)
- `.agent-harness/` removed in `#452`: worker/auditor roles moved to `.agents/agents/`; `provider-decision.md` moved to `docs/harness/provider-decision.md` (now `governance/provider-decision.md`).
- Standalone CCARS/GOCARS standards (`c-clean-code-refactoring-standard.md`, `GOCARS.md`), runbooks (`ccars-graph-first-adoption.md`, `gocars-agy-workflow.md`), and refactoring agents (`.agents/agents/c-structural-refactor.md`, `.agents/agents/gocars-refactor/`) were **removed in `#453`** after merging `CPL-001..008`, `GPL-001..008`, and `§0.1` into the two canonical standards (recoverable at `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3`; see [`standards-migration.md`](standards/standards-migration.md)).
- Product documentation remains in [`docs/architecture/`](../architecture/interfaces.md), [`docs/adr/`](../adr/README.md), [`docs/requirements/`](../requirements/requirements.md), [`docs/hardware/`](../hardware/sx1276/README.md), [`docs/deploy/`](../deploy/gateway-mtls-provisioning.md), [`docs/development/`](../development/monorepo-guide.md), [`docs/generated/db-schema.md`](../generated/db-schema.md), [`docs/audits/firmware/ARCHITECTURE_DOCUMENTATION_AUDIT.md`](../audits/firmware/ARCHITECTURE_DOCUMENTATION_AUDIT.md), and [`docs/verification/`](../verification/acceptance-gates.md) (RF/HIL/product verification, distinct from Agent Harness).
