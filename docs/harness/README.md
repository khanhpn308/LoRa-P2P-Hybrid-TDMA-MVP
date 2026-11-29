# Harness V2 Layout & Relocation Map

> **Authority:** Root [`AGENTS.md`](../../AGENTS.md) remains the sole global instruction router. This index documents the responsibility-based layout consolidated under Issue `#452` without changing security rules, acceptance verdicts (`FINAL_ACCEPTANCE_REPORT.md` remains `FAIL` pending `#424`/`gofmt`/`#427`/`H2-TOL-02`/`OD-09`), or historical P01/P08/P09/P10 evidence.

## 1. Canonical Directory Structure

| Surface | Canonical Path | Responsibility |
|---|---|---|
| **Global Router** | [`AGENTS.md`](../../AGENTS.md) | Compact global invariants, G0 context gate, domain routing |
| **Agent Roles** | [`.agents/agents/`](../../.agents/agents/harness-coordinator.md) | `harness-coordinator.md`, `worker.md`, `auditor.md` (`Fresh-Independent-Auditor`), `c-structural-refactor.md`, `gocars-refactor/agent.md` |
| **Skills Extension Point** | [`.agents/skills/README.md`](../../.agents/skills/README.md) | Version-pinned repo skill extension policy (no third-party skills activated) |
| **Normative Standards** | [`docs/standards/`](../standards/coding-standards.md) | `firmware/C_CODING_STANDARD_V2.md` (technical + `CPL-001..008` placement), `backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md` (technical + `GPL-001..008` placement), `coding-standards.md`; thin cleanup workflows `firmware/c-clean-code-refactoring-standard.md` (CCARS v1.4) & `backend-go/GOCARS.md` (GOCARS v2.0) |
| **Harness SOPs & Reports** | [`docs/harness/`](ADVANCED_PACK.md) | Active SOPs (`harness-fast-lane.md`, `harness-quality-gates.md`, `harness-pr-review.md`, `harness-onboarding.md`, `harness-mcp-onboarding.md`), `standards-migration.md` (`#453` ID crosswalk), `provider-decision.md`, `AI_TASK_START_PROTOCOL.md`, `ccars-graph-first-adoption.md`, `gocars-agy-workflow.md`, `HARNESS_SPEC.md`, `HARNESS_MASTER_PLAN.md`, `ADVANCED_PACK.md`, `EXPERIMENT_LOG.md`, `OVERHEAD_EVALUATION.md`, `PATTERN_ASSESSMENT.md`, `FINAL_ACCEPTANCE_REPORT.md`, `archive/`, `phase-01/` |
| **Runtime — Core** | [`scripts/agent_harness/core/`](../../scripts/agent_harness/core/orchestrator.py) | `agent_context.py`, `scope.py`, `snapshot.py`, `process.py`, `runtime_boundary.py`, `orchestrator.py`, `run.py`, `cli.py`, `auto_issue.py` |
| **Runtime — State** | [`scripts/agent_harness/state/`](../../scripts/agent_harness/state/feature_state.py) | `journal.py` (SQLite `Journal`), `feature_state.py`, `worktrees.py` |
| **Runtime — Verification** | [`scripts/agent_harness/verification/`](../../scripts/agent_harness/verification/quality_gates.py) | `standards_policy.py`, `dependency_checks.py`, `quality_gates.py`, `check.py`, `pr_review_policy.py`, `pr_review.py`, `advanced_pack.py`, `verify.py`, `host_gate.py`, `draft_preview.py` |
| **Runtime — Adapters & Toolchains** | [`scripts/agent_harness/adapters/`](../../scripts/agent_harness/adapters/antigravity.py) & [`toolchains/`](../../scripts/agent_harness/toolchains/resolver.py) | `antigravity.py`, `codex.py`, `audit.schema.json`, `mcp_host.py`, `mcp_server.py`, `mcp_smoke.py`, `mcp-requirements.txt`; `toolchains/{check,resolver}.py` |
| **Runtime — Observability & Experiments** | [`observability/`](../../scripts/agent_harness/observability/observability.py) & [`experiments/`](../../scripts/agent_harness/experiments/improvement.py) | `observability.py`, `improvement.py`, `overhead.py`, `pilot.py`, `pilot_demo.py` |

## 2. Old-to-New Relocation & Compatibility Map

### 2.1 Agents & Security Policy (`.agent-harness/` Removed)
- `.agent-harness/worker.md` → [`.agents/agents/worker.md`](../../.agents/agents/worker.md)
- `.agent-harness/auditor.md` → [`.agents/agents/auditor.md`](../../.agents/agents/auditor.md)
- `.agent-harness/security/provider-decision.md` → [`docs/harness/provider-decision.md`](provider-decision.md)

### 2.2 Standards & Harness SOPs (`docs/development/` → `docs/standards/` & `docs/harness/`)
- `docs/development/firmware/C_CODING_STANDARD_V2.md` → [`docs/standards/firmware/C_CODING_STANDARD_V2.md`](../standards/firmware/C_CODING_STANDARD_V2.md) *(SHA-256 unchanged during `#452` move; unified with `CPL-001..008` in `#453`)*
- `docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md` → [`docs/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md`](../standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md) *(SHA-256 unchanged during `#452` move; unified with `GPL-001..008` in `#453`)*
- `docs/development/c-clean-code-refactoring-standard.md` → [`docs/standards/firmware/c-clean-code-refactoring-standard.md`](../standards/firmware/c-clean-code-refactoring-standard.md)
- `docs/development/backend-go/GOCARS.md` → [`docs/standards/backend-go/GOCARS.md`](../standards/backend-go/GOCARS.md)
- `docs/development/coding-standards.md` → [`docs/standards/coding-standards.md`](../standards/coding-standards.md)
- `docs/development/{harness-fast-lane,harness-quality-gates,harness-pr-review,harness-onboarding,harness-mcp-onboarding,ccars-graph-first-adoption,AI_TASK_START_PROTOCOL}.md` → `docs/harness/`
- `docs/development/backend-go/gocars-agy-workflow.md` → [`docs/harness/gocars-agy-workflow.md`](gocars-agy-workflow.md)
- `docs/development/{agent-harness-firmware,agent-harness-p1,agy-native-coordinator-sop,agy-supervised-pilot,harness-automatic-issue}.md` → `docs/harness/archive/`

### 2.3 Intentional Compatibility Wrappers & Retained Paths
- **Top-level CLI wrappers (`scripts/agent_harness/*.py`):** Thin CLI wrappers at `agent_context.py`, `scope.py`, `orchestrator.py`, `run.py`, `cli.py`, `feature_state.py`, `dependency_checks.py`, `quality_gates.py`, `check.py`, `pr_review.py`, `advanced_pack.py`, `observability.py`, `improvement.py`, `overhead.py` delegate directly to their canonical subpackage `main()` entrypoints so existing SOPs, `docs/generated/db-schema.md`, and operator commands retain identical arguments and exit codes.
- **Documented `p1/cli.py` wrapper:** [`scripts/agent_harness/p1/cli.py`](../../scripts/agent_harness/p1/cli.py) is retained solely as a 14-line compatibility CLI forwarder to `core/cli.py` (all active `p1/*` internals moved to `core/`, `state/`, `verification/`, `experiments/`).
- **Retained non-normative standard pointers in `docs/development/`:** `docs/development/firmware/C_CODING_STANDARD_V2.md`, `docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md`, and `docs/development/coding-standards.md` hold zero-rule relocation pointers solely because active authority files outside Issue `#452` scope (`docs/adr/README.md`, `docs/requirements/requirements.md`) still link to those legacy paths. `docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V1.0.md` stays retained as superseded historical draft referenced by `backend-go/README.md`.
- **Historical records preserved byte-for-byte:** `docs/harness/phase-01/*`, `docs/verification/issue-*.md`, `docs/audits/*`, and `docs/adr/*` retain their historical paths/revisions untouched.
