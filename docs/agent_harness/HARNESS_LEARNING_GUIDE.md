# Harness V2 — Learning & Implementation Guide

**Repository:** `khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP`
**Baseline:** `3d74f74634200593b8e03e308d4cf73d4b5b08cb` (chuẩn hóa tài liệu theo Issue `#480`, sau PR `#479`).
**Tier & Purpose:** **Tier 4 — Cold Context.** Bản đồ kiến thức cho người học, NotebookLM và Agent nghiên cứu read-only; hướng dẫn vận hành hằng ngày xem [`HARNESS_USER_GUIDE.md`](HARNESS_USER_GUIDE.md). Không phải instruction router, SOP hay policy mới; không nạp mặc định vào Worker. Nguồn chính thức: [AGENTS.md](../../AGENTS.md), [Harness Map](README.md). Khi khác biệt, kiểm tra source và commit hiện hành.

## 1. System overview

Harness là lớp điều phối và kiểm soát coding agent: context, scope, state, execution, verification, evidence và human approval. Không phải LoRa MAC hay cơ chế chứng minh RF/HIL.

| Role | Responsibility |
|---|---|
| Coordinator | Đọc Issue, lập plan, đề xuất Rule IDs và điều phối handoff; không tự phê duyệt scope. |
| Worker / Maker | Sửa đúng approved paths, báo cáo diff và bằng chứng; công bố Coordinator fallback nếu Worker unavailable. |
| Host | Chạy deterministic checks, quản lý admission/lease/state, xác minh receipts. |
| Fresh Auditor / Checker | Review read-only trên frozen candidate; findings, limitations, rubric; không sửa candidate. |
| Owner / Reviewer | Duyệt scope, contract, ngoại lệ và merge; technical sign-off khi áp dụng. |

```mermaid
flowchart TD
 A[OPEN Issue + approved scope] --> B[Coordinator + Host G0]
 B --> C[Isolated branch / worktree]
 C --> D[Worker]
 D --> E[Host checks + receipts]
 E --> F[Fresh Auditor]
 F --> G{Verdict}
 G -->|Repair within scope| D
 G -->|Accept| H[Draft PR]
 G -->|Blocked / budget exhausted| I[STOP and report]
 H --> J[Human review / merge]
 E -.-> K[External SQLite + evidence]
 F -.-> K
```

## 2. Execution flow

Three separate operator routes: `Tạo Issue, yêu cầu: ...` (pre-implementation CodeGraph-first Issue Authoring; see [Issue Creation](workflows/harness-issue-creation.md) and `.agents/agents/harness-issue-creator.md`), `Chạy Issue #N` (default implementation route; see [Native Fast Lane](workflows/harness-fast-lane.md) and [Quality Gates](workflows/harness-quality-gates.md)), and `Nghiệm thu PR #N` (read-only PR review; see [PR Review](workflows/harness-pr-review.md)).

| Gate | Input → output |
|---|---|
| G0 Intake | OPEN Issue, AC, allowed paths, AGENTS.md, relevant standards → verified agent_input, hashes. |
| G1 Workspace | Clean source → isolated branch/worktree, base SHA. |
| G2 Worker | Verified context + scope → candidate diff. |
| G3 Host checks | Changed paths + frozen check plan → tests/builds and receipts. |
| G4 Auditor | Frozen candidate + evidence → independent review; recheck fingerprints/gates. |
| G5 Delivery | Applicable gates/evidence → commit, push, linked Draft PR. |
| G6 Human review | Required approvals → human merge decision. |

Native Fast Lane is supervised by default. Host `run.py --execute --journal <external.sqlite>` supports structured Worker/Auditor partition receipts; native UI instructions alone do not mechanically enforce all gates.

## 3. Knowledge map

Paths relative to repository root.

| Path | Purpose |
|---|---|
| `AGENTS.md` | Global invariants, authority, G0, selective routing, stop rules. |
| `.agents/agents/harness-coordinator.md` | Coordinator workflow and role boundaries. |
| `.agents/agents/harness-issue-creator.md` | CodeGraph-first pre-implementation Issue Authoring role (`Tạo Issue, yêu cầu: ...`). |
| `.agents/agents/worker.md`, `.agents/agents/auditor.md` | Maker and read-only Checker instructions. |
| `.agents/skills/README.md` | Version-pinned skill policy; no automatic third-party activation. |
| `docs/agent_harness/README.md` | Canonical documentation map, 7-category & 4-tier context layering, relocation ledger. |
| `docs/agent_harness/HARNESS_USER_GUIDE.md` | Human operator guide (install, CodeGraph, Codex/AGY, 3 routes, troubleshooting; Cold Context). |
| `docs/agent_harness/governance/` | SPEC, MASTER_PLAN, Advanced Pack, provider decision, pattern assessment, ADR 0005. |
| `docs/agent_harness/workflows/harness-issue-creation.md` | Pre-implementation Issue Creation SOP (`Tạo Issue, yêu cầu: ...`). |
| `docs/agent_harness/workflows/` | Active 10-section SOPs: Issue creation, Fast Lane, quality gates, PR review, onboarding, MCP. |
| `docs/agent_harness/standards/` | Canonical C v2 (112 rules) and Go v2 (156 rules); migration crosswalk. |
| `docs/agent_harness/knowledge/firmware/` | Selective engineering playbook and skill-gap analysis. |
| `docs/agent_harness/references/harness-engineering/` | Coursebook knowledge and REFERENCE_INDEX. |
| `docs/agent_harness/verification/` | Active contracts (`QUALITY_SCORE`, PR review acceptance) + historical reports (`FINAL_ACCEPTANCE`, `OVERHEAD`, `EXPERIMENT_LOG`, `CONTEXT_OPTIMIZATION_REPORT`). |
| `docs/agent_harness/state/features/schema.json` | Durable feature-state schema. |
| `docs/agent_harness/archive/` | Historical provenance (`AI_TASK_START_PROTOCOL.md` `1.0.0-DRAFT`, `phase-01/`, superseded SOPs); not hot Worker context. |
| `docs/README.md`, `docs/adr/`, `contracts/` | Product documentation and interfaces, separate from Harness. |

## 4. Runtime map — theory to implementation

Paths relative to `scripts/agent_harness/`. Top-level compatibility wrappers are not canonical implementation.

| Concept | Source / entrypoint | Responsibility |
|---|---|---|
| Context Engineering | `core/agent_context.py`: load_context | Verify tracked AGENTS.md, prepare G0 context. |
| Selective context | `verification/standards_policy.py`: select_rules, verify_selection | Mandatory union, bounded partitions, hash validation. |
| Scope & snapshot | `core/scope.py`, `core/snapshot.py` | Scope guard, frozen review boundary. |
| Orchestration | `core/orchestrator.py`: admit_run, dispatch_role, run_maker_checker_loop, reconcile_run | Admission, role ACL, WIP=1, bounded loops, recovery. |
| Host execution | `core/run.py`, `core/cli.py` | Controlled execution, Worker/Auditor handoffs, receipts, CLI. |
| Process boundary | `core/process.py`, `core/runtime_boundary.py` | Subprocess control and capability/isolation boundaries. |
| State | `state/journal.py`: Journal | SQLite WAL, transactions, state transitions, admission and leases. |
| Session continuity | `state/feature_state.py`: session_start, session_checkpoint, session_close | Durable feature progress, checkpoint, handoff, revision drift. |
| Workspace | `state/worktrees.py` | Isolated Issue worktrees. |
| Verification | `verification/check.py`: plan_checks, freeze_checks, run_checks | Risk/profile-based checks, frozen plans, execution receipts. |
| Quality Gates | `verification/quality_gates.py`: route, evaluate | Risk routing and evidence-bound acceptance. |
| Dependencies & PR | `verification/dependency_checks.py`, `verification/pr_review.py`, `verification/pr_review_policy.py` | Dependency boundaries, PR assessment and rubric. |
| Advanced Pack | `verification/advanced_pack.py` | Quality/debt/reliability/security/product checks. |
| Providers | `adapters/codex.py`, `adapters/antigravity.py`, `adapters/audit.schema.json` | Coding provider calls and structured audit reports. |
| MCP | `adapters/mcp_host.py`, `mcp_server.py`, `mcp_smoke.py` | Optional read-only bridge and handshake. |
| Toolchains | `toolchains/check.py`, `toolchains/resolver.py` | Environment and pinned toolchain verification. |
| Observability | `observability/observability.py` | Bounded/redacted signals, diagnostics, runtime map. |
| Evaluation | `experiments/overhead.py`, `improvement.py`, `pilot.py` | Matched benchmark, controlled improvement, pilot. |

Tests: `tests/agent_harness/`. Global entrypoints: `scripts/setup_harness.sh`, `scripts/harness_doctor.py`, `scripts/verify_no_secrets.py`, `scripts/verify_structure.py`. CI: `.github/workflows/`.

## 5. Core mechanisms to study

- **G0:** verify tracked AGENTS.md bytes/blob/SHA-256; inject exact agent_input. HOST_CONTEXT_LOADED proves context preparation, not semantic compliance.
- **Progressive Disclosure:** task-relevant knowledge only. Rule selection is conservative and independent of Coordinator suggestions. ADR 0005 supports up to 4 partitions, each ≤128 rules and ≤48,000 bytes; aggregate ≤256 rules and ≤192,000 bytes. No arbitrary rule dropping.
- **Evidence:** source SHA, candidate/diff fingerprints, frozen command identity, exit code, tool version, log hash. Mandatory missing/failed checks block acceptance. CI, audit, build, HIL and RF are distinct dimensions.
- **State & recovery:** SQLite external Journal, CAS transitions, atomic admission, global WIP=1 in current control-plane policy. Bounded Maker–Checker loops stop on budget/no progress/blocked decision.
- **Security:** scope guard, secret scan, read-only audit, no auto-merge. Logical ACL and same-host CLI sandbox do not establish independent OS/network isolation.
- **CodeGraph:** optional for ordinary tasks, mandatory for Issue Authoring (`Tạo Issue, yêu cầu: ...`) and structural refactors (`INDEX_STALE` may self-recover via `codegraph sync` scoped to `.codegraph/` + revalidation; other failures remain `BLOCKED_CODEGRAPH`).
- **Evaluation:** compare verified throughput and quality against coordination overhead, not number of agents. Graph/Fleet deferred; avoid expanding Harness unless product work is blocked.

## 6. Learning sequence — read selectively

| Lesson | Theory → implementation sources |
|---|---|
| 1. Fundamentals | HARNESS_SPEC.md + this guide. |
| 2. Instructions | AGENTS.md + role files. |
| 3. Context & knowledge | agent_context.py, standards_policy.py, ADR 0005. |
| 4. Tools | setup_harness.sh, harness_doctor.py, toolchains/, adapters/. |
| 5. State & memory | journal.py, feature_state.py, worktrees.py. |
| 6. Verification | check.py, quality_gates.py, tests for the selected check. |
| 7. Multi-agent orchestration | orchestrator.py, run.py, provider-decision.md. |
| 8. Evaluation | OVERHEAD_EVALUATION.md, EXPERIMENT_LOG.md, FINAL_ACCEPTANCE_REPORT.md. |

For each lesson: define the concept → problem solved → actual file/function flow → positive and negative test → limits → one read-only or disposable practice exercise. Use the coursebook for theory and pinned repo source for implementation. Do not assume a link imports its content into NotebookLM; attach selected files if unavailable. Keep the learning guide out of default Worker context.

## 7. Evidence and current limitations

| Evidence | Status at baseline |
|---|---|
| P00–P10 phase delivery | Merged; historical P10 acceptance remains FAIL, not regraded. |
| #424 / #460 / #462 | Secret scanner remediation, risk routing and deterministic merge-conflict fixture merged. |
| #464 | SQLite initialization contention remediation merged; Linux/POSIX scope. |
| #466 | Pinned Go formatting restored; Go CI pass. Historical STANDARDS-CHECK NOT_RUN not retroactively changed. |
| #468 / PR #469 | Go build output isolation merged; candidate Harness CI 556 tests, 5/5 workflows PASS. |
| Operational readiness | READY_WITH_LIMITATIONS for supervised development, not full system acceptance. |

Remaining: live C/Go partition receipts require verification through existing Host route; pinned toolchain availability/caches must be verified per task; OS isolation SUPERVISED_ONLY, human rubric calibration and live multi-provider acceptance NOT_VERIFIED; RF/HIL/timing require separate evidence. Graph/Fleet conditionally deferred. P10 matched/replay fixture elapsed overhead +116.67% / +63.76%; not a measured production token/cost saving.

## 8. Source anchors

- [Specification](governance/HARNESS_SPEC.md) · [Master Plan](governance/HARNESS_MASTER_PLAN.md) · [ADR 0005](governance/adr/0005-verified-bounded-mandatory-rule-partitions.md)
- [Fast Lane](workflows/harness-fast-lane.md) · [Quality Gates](workflows/harness-quality-gates.md) · [PR Review](workflows/harness-pr-review.md)
- [Final acceptance](verification/FINAL_ACCEPTANCE_REPORT.md) · [Overhead](verification/OVERHEAD_EVALUATION.md) · [Issue #468](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/468) · [PR #469](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/pull/469)

Learning summary, not new authority. Claims of implementation or PASS require actual source/receipt evidence; missing evidence is NOT_VERIFIED.
