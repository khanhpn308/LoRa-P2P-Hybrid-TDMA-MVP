# Agent Harness Documentation Map & Context Layering

> **Authority:** Root [`AGENTS.md`](../../AGENTS.md) remains the sole global instruction router. Product documentation lives under [`docs/README.md`](../README.md), and operator setup/usage lives in [`HARNESS_USER_GUIDE.md`](HARNESS_USER_GUIDE.md). This directory (`docs/agent_harness/`) organizes all Harness documentation under the **7-Category Classification** and **4-Tier Context Layering** standardized in Issue `#480` without altering rule semantics, security gates, pinned C/Go standard hashes, or historical acceptance verdicts (`FINAL_ACCEPTANCE_REPORT.md` remains `FAIL` pending `#424`/`gofmt`/`#427`/`H2-TOL-02`/`OD-09`).

## 1. Four-Tier Context Layering (Progressive Disclosure)

Load **only** the tier and files actually required for the active workflow/task (no fixed "1-SOP" cap; progressive disclosure governs actual task needs):

| Context Tier | Included Categories & Files | Loading Policy |
|---|---|---|
| **Tier 1 — HOT CONTEXT** | **1. Global Instructions:** [`AGENTS.md`](../../AGENTS.md) + Host G0 `agent_input` (`agent_context.py`) | Always injected into Coordinator, Worker, and Auditor before any edit or review. |
| **Tier 2 — TASK CONTEXT** | **2. Agent Role Instructions:** [`.agents/agents/*.md`](../../.agents/agents/harness-coordinator.md)<br>**3. Execution Workflows (SOPs):** Only required files in [`workflows/`](workflows/harness-fast-lane.md) | Load active role + **only** the SOPs needed for the current command:<br>• `Tạo Issue, yêu cầu: ...` → `harness-issue-creator.md` + `harness-issue-creation.md`<br>• `Chạy Issue #N` → `harness-coordinator.md` + `harness-fast-lane.md` (+ `harness-quality-gates.md`, `worker.md`, `auditor.md` as needed)<br>• `Nghiệm thu PR #N` → `harness-coordinator.md` + `harness-pr-review.md` (+ `auditor.md`)<br>• `Structural Refactor` → `harness-coordinator.md` + `harness-fast-lane.md` + `§0/§0.1` + CodeGraph |
| **Tier 3 — SELECTIVE KNOWLEDGE** | **4. Coding Standards** (Host-selected rows only via `standards_policy.py`)<br>**5. Selective Knowledge & Active Governance/Verification Contracts:** Playbooks, SX1276 4-file, product `contracts/` & ADRs, active normative governance (`ADR-0005`, `provider-decision.md`, `ADVANCED_PACK.md`, `HARNESS_SPEC.md`, `HARNESS_MASTER_PLAN.md`, `PATTERN_ASSESSMENT.md`) & active verification contracts (`QUALITY_SCORE.md`, `harness-pr-review-acceptance.md`, `state/features/schema.json`) | Loaded on demand **only** when triggered by domain paths or Harness/contract surfaces. Never inject full `C_CODING_STANDARD_V2.md` / `GO_BACKEND_ENGINEERING_STANDARD_V2.md` files or full ID inventories. Normative policies & active verification contracts are explicitly separated from historical reports. |
| **Tier 4 — COLD CONTEXT** | **6. Human-Facing Documentation:** [`HARNESS_USER_GUIDE.md`](HARNESS_USER_GUIDE.md), [`HARNESS_LEARNING_GUIDE.md`](HARNESS_LEARNING_GUIDE.md)<br>**7. Historical Evidence & Archives:** [`FINAL_ACCEPTANCE_REPORT.md`](verification/FINAL_ACCEPTANCE_REPORT.md), [`OVERHEAD_EVALUATION.md`](verification/OVERHEAD_EVALUATION.md), [`EXPERIMENT_LOG.md`](verification/EXPERIMENT_LOG.md), [`agent-conformance-scenarios.md`](verification/agent-conformance-scenarios.md), [`CONTEXT_OPTIMIZATION_REPORT.md`](verification/CONTEXT_OPTIMIZATION_REPORT.md), [`archive/`](archive/AI_TASK_START_PROTOCOL.md), [`references/`](references/harness-engineering/README.md) | Human reading, onboarding, learning, or dedicated audit/research tasks only. **NEVER** injected into default Worker or Auditor prompts. |

---

## 2. Seven-Category Documentation Inventory

| # | Category | Tier | Canonical Paths | Notes & Authority |
|---|---|---|---|---|
| 1 | **Global Instructions** | Hot | [`AGENTS.md`](../../AGENTS.md) | Global invariants, authority hierarchy, G0 gate, selective routing, `INDEX_STALE` recovery, stop rules |
| 2 | **Agent Role Instructions** | Task | [`harness-coordinator.md`](../../.agents/agents/harness-coordinator.md), [`harness-issue-creator.md`](../../.agents/agents/harness-issue-creator.md), [`worker.md`](../../.agents/agents/worker.md), [`auditor.md`](../../.agents/agents/auditor.md) | Standardized 10-section role contracts (`TRIGGER`..`HANDOFF`) with canonical AGY tool allowlists |
| 3 | **Execution Workflows (SOPs)** | Task | [`harness-issue-creation.md`](workflows/harness-issue-creation.md), [`harness-fast-lane.md`](workflows/harness-fast-lane.md), [`harness-quality-gates.md`](workflows/harness-quality-gates.md), [`harness-pr-review.md`](workflows/harness-pr-review.md), [`harness-onboarding.md`](workflows/harness-onboarding.md), [`harness-mcp-onboarding.md`](workflows/harness-mcp-onboarding.md) | Standardized 10-section active operational SOPs (`AI_TASK_START_PROTOCOL.md` moved to `archive/`) |
| 4 | **Coding Standards** | Selective | [`coding-standards.md`](standards/coding-standards.md), [`standards-migration.md`](standards/standards-migration.md), [`C_CODING_STANDARD_V2.md`](standards/firmware/C_CODING_STANDARD_V2.md) (`112` rules), [`GO_BACKEND_ENGINEERING_STANDARD_V2.md`](standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md) (`156` rules) | Sole canonical standards per language (Host-selected per task; SHA-256 pinned) |
| 5 | **Selective Knowledge & Active Contracts** | Selective | [`.agents/skills/README.md`](../../.agents/skills/README.md), [`ESP32_LORA_ENGINEERING_PLAYBOOK.md`](knowledge/firmware/ESP32_LORA_ENGINEERING_PLAYBOOK.md), [`ESP32_SKILL_GAP_ANALYSIS_PLAN.md`](knowledge/firmware/ESP32_SKILL_GAP_ANALYSIS_PLAN.md), [`governance/`](governance/ADVANCED_PACK.md) (`HARNESS_SPEC.md`, `HARNESS_MASTER_PLAN.md`, `ADVANCED_PACK.md`, `provider-decision.md`, `PATTERN_ASSESSMENT.md`, [`ADR-0005`](governance/adr/0005-verified-bounded-mandatory-rule-partitions.md)), [`QUALITY_SCORE.md`](verification/QUALITY_SCORE.md), [`harness-pr-review-acceptance.md`](verification/harness-pr-review-acceptance.md), [`state/features/schema.json`](state/features/schema.json) | Active domain knowledge, normative governance policies, and active verification/state contracts |
| 6 | **Human-Facing Documentation** | Cold | [`HARNESS_USER_GUIDE.md`](HARNESS_USER_GUIDE.md), [`HARNESS_LEARNING_GUIDE.md`](HARNESS_LEARNING_GUIDE.md), [`docs/README.md`](../README.md), [`README.md`](../../README.md) | Operator guides, learning maps, and human entrypoints |
| 7 | **Historical Evidence & Archives** | Cold | [`FINAL_ACCEPTANCE_REPORT.md`](verification/FINAL_ACCEPTANCE_REPORT.md), [`OVERHEAD_EVALUATION.md`](verification/OVERHEAD_EVALUATION.md), [`EXPERIMENT_LOG.md`](verification/EXPERIMENT_LOG.md), [`agent-conformance-scenarios.md`](verification/agent-conformance-scenarios.md), [`CONTEXT_OPTIMIZATION_REPORT.md`](verification/CONTEXT_OPTIMIZATION_REPORT.md), [`archive/`](archive/phase-01/HARNESS_BASELINE_REPORT.md) (incl. [`AI_TASK_START_PROTOCOL.md`](archive/AI_TASK_START_PROTOCOL.md)), [`references/`](references/harness-engineering/REFERENCE_INDEX.md) | Historical evidence, byte-preserved provenance archives, and offline coursebook corpus |

- **Runtime CLI & Tests:** [`scripts/agent_harness/`](../../scripts/agent_harness/core/orchestrator.py) and [`tests/agent_harness/`](../../tests/agent_harness/test_layout_consolidation.py).

---

## 3. Relocation Ledger (`#456`, `#480` & Prior `#452`–`#453` History)

**Pinned `#456` pre-move revision:** `5078ad7af18477ba8adf7e90a325c1774d605b3d` (merged PR `#455`). Historical files under `archive/` retain links relative to that revision and the mapping below.

### 3.1 Issue `#456` & `#480` Move & Disposition Map

| Previous Path | Canonical Path / Disposition | Notes & Preservation Status |
|---|---|---|
| `docs/harness/README.md` (`5078ad7`) | `docs/agent_harness/README.md` | Updated with 7-category & 4-tier architecture (`#480`) |
| `docs/harness/{harness-fast-lane,harness-onboarding,harness-mcp-onboarding,harness-pr-review,harness-quality-gates}.md` | `docs/agent_harness/workflows/*.md` | Active SOPs standardized to 10-section structure (`#480`) |
| `docs/agent_harness/workflows/AI_TASK_START_PROTOCOL.md` | [`docs/agent_harness/archive/AI_TASK_START_PROTOCOL.md`](archive/AI_TASK_START_PROTOCOL.md) | **Byte-preserved** `1.0.0-DRAFT` moved out of active `workflows/` in `#480` |
| *(New in `#480`)* | [`docs/agent_harness/HARNESS_USER_GUIDE.md`](HARNESS_USER_GUIDE.md) | Dedicated human operator guide (Tier 4 Cold Context) |
| *(New in `#480`)* | [`docs/agent_harness/verification/CONTEXT_OPTIMIZATION_REPORT.md`](verification/CONTEXT_OPTIMIZATION_REPORT.md) | Deterministic Before/After context evaluation report |
| `docs/harness/{HARNESS_SPEC,HARNESS_MASTER_PLAN,ADVANCED_PACK,provider-decision,PATTERN_ASSESSMENT}.md` | `docs/agent_harness/governance/*.md` | Active governance specs (`OD-04`, `OD-05`, P09) |
| `docs/adr/0005-verified-bounded-mandatory-rule-partitions.md` | [`docs/agent_harness/governance/adr/0005-verified-bounded-mandatory-rule-partitions.md`](governance/adr/0005-verified-bounded-mandatory-rule-partitions.md) | ADR ID/status preserved; linked from [`docs/adr/README.md`](../adr/README.md) |
| `docs/standards/{coding-standards.md,firmware/C_CODING_STANDARD_V2.md,backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md}` | `docs/agent_harness/standards/...` | All `112` C and `156` Go rule rows, IDs, counts, and row SHA-256 preserved (`C`: `23e1daf7225522ae6619ce051fdff048fc3c6c01910e566d0251bc11df711609`; `GO`: `4d961a22ec6d2f5b8147c284972370324092c6c1124bbace933fc969dccd969d`) |
| `docs/harness/standards-migration.md` | [`docs/agent_harness/standards/standards-migration.md`](standards/standards-migration.md) | `#453` rule crosswalk consolidated under `standards/` |
| `docs/development/firmware/{ESP32_LORA_ENGINEERING_PLAYBOOK,ESP32_SKILL_GAP_ANALYSIS_PLAN}.md` | `docs/agent_harness/knowledge/firmware/*.md` | Task-indexed playbook & read-only skill audit policy |
| `docs/references/harness-engineering/**` | `docs/agent_harness/references/harness-engineering/**` | Pinned offline coursebook corpus (`#419`) |
| `docs/QUALITY_SCORE.md` | [`docs/agent_harness/verification/QUALITY_SCORE.md`](verification/QUALITY_SCORE.md) | Active verification score & debt projection |
| `docs/harness/{FINAL_ACCEPTANCE_REPORT,OVERHEAD_EVALUATION,EXPERIMENT_LOG}.md` | `docs/agent_harness/verification/*.md` | Historical P10/P08-E/P08-D verification reports |
| `docs/verification/{agent-conformance-scenarios,harness-pr-review-acceptance}.md` | `docs/agent_harness/verification/*.md` | Evaluation scenarios & active PR review acceptance matrix |
| `docs/harness/features/schema.json` | [`docs/agent_harness/state/features/schema.json`](state/features/schema.json) | Active durable feature-state schema |
| `docs/harness/phase-01/*`, `docs/harness/archive/*`, `docs/audits/firmware/*`, `GO_BACKEND_ENGINEERING_STANDARD_V1.0.md` | `docs/agent_harness/archive/**` | **Byte-for-byte preserved** cold provenance archives |
| `docs/development/{firmware/C_CODING_STANDARD_V2.md,backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md,coding-standards.md}` | **Removed (`git rm`)** | Retired legacy zero-rule pointers |
| *(New in `#456`)* | [`docs/README.md`](../README.md) | Concise human/product documentation index |

### 3.2 Prior Consolidation Provenance (`#452` & `#453`)
- `.agent-harness/` removed in `#452`: worker/auditor moved to `.agents/agents/`; `provider-decision.md` moved to `governance/provider-decision.md`.
- Standalone CCARS/GOCARS standards, runbooks, and refactoring agents removed in `#453` after merging `CPL-001..008`, `GPL-001..008`, and `§0.1` into the two canonical standards (recoverable at `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3`; see [`standards-migration.md`](standards/standards-migration.md)).
- Product documentation remains under [`docs/architecture/`](../architecture/interfaces.md), [`docs/adr/`](../adr/README.md), [`docs/requirements/`](../requirements/requirements.md), [`docs/hardware/`](../hardware/sx1276/README.md), [`docs/deploy/`](../deploy/gateway-mtls-provisioning.md), [`docs/development/`](../development/monorepo-guide.md), [`docs/generated/db-schema.md`](../generated/db-schema.md), [`docs/audits/firmware/ARCHITECTURE_DOCUMENTATION_AUDIT.md`](../audits/firmware/ARCHITECTURE_DOCUMENTATION_AUDIT.md), and [`docs/verification/`](../verification/acceptance-gates.md).
