# Harness V2.0 — P09 Pattern Assessment & Conditional Graph / Fleet Deferral

**Issue:** [#448](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/448) (`[Harness V2][P09]`) · **Assessed Baseline:** `29e4cc0c365ca5f60f8428a8399729bd71091c6c` (PR `#447` merged, 2026-11-28)
**Authoritative Spec & Plan:** [HARNESS_SPEC.md](HARNESS_SPEC.md) (`v0.2.0`, §4.5, §4.7, §6.4–6.6, §8) · [HARNESS_MASTER_PLAN.md](HARNESS_MASTER_PLAN.md) (`v0.2.0`, §12)
**Evidence & Companion Surfaces:** [OVERHEAD_EVALUATION.md](../verification/OVERHEAD_EVALUATION.md) · [EXPERIMENT_LOG.md](../verification/EXPERIMENT_LOG.md) · [ADVANCED_PACK.md](ADVANCED_PACK.md) · [QUALITY_SCORE.md](../verification/QUALITY_SCORE.md)
**Requirements Scope:** `H2-ORC-06`, `H2-ORC-08`, graph portion of `H2-FBK-09`, `OD-08`, and `OD-09`

> [!IMPORTANT]
> **Authority, Scope & Honest Evidence Boundary (`OWNER_APPROVED_CONDITIONAL_DEFERRAL` recorded 2026-11-29):**
> - **Documentation-only assessment:** No new graph engine, fleet scheduler, Linear integration, provider, product code, CI, G0, scanner, or policy change is introduced or authorized here.
> - **Owner Disposition Recorded (`#448` / `#449`):** On 2026-11-29, Owner explicitly approved both conditional deferrals ([Issue #448 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/448#issuecomment-7243178700), [PR #449 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/pull/449#issuecomment-7243179209)): (A) Advanced Graph / Dynamic Fan-out (`H2-ORC-06`, graph portion of `H2-FBK-09`) and (B) Level 5 Fleet / Parallel Execution / Shared Memory (`H2-ORC-08`) are **`OWNER_APPROVED_CONDITIONAL_DEFERRAL`**. See [FINAL_ACCEPTANCE_REPORT.md](../verification/FINAL_ACCEPTANCE_REPORT.md) for P10 system acceptance (`#450`).
> - **Core P08 stays mandatory:** Core orchestration (`H2-ORC-01..05`, `H2-ORC-07`, `H2-FBK-09..11`) is **mandatory** and is **never** marked `N/A` (`H2-ORC-06`).
> - **`WIP=1` enforced:** Sequential `WIP=1` remains enforced on the same Host SQLite `Journal`; no parallel/graph pilot is started unless separately authorized by the Owner.
> - **Controlled-fixture boundary:** P08-E figures (`P08E-COHORT-MATCHED-V1`) come from deterministic fixtures (`18` runs, `mode: CONTROLLED_FIXTURE`) and are **not** production proof. Live LLM productivity, token/cost metering, human review bandwidth, `#424`/`gofmt` resolution, and `OD-09` calibration remain `NOT_VERIFIED`.

---

## 1. Baseline Evidence & Empirical Context (`29e4cc0c` / P08-A…E)

### 1.1 Implemented P08-A…E Foundation on `main`
At `29e4cc0c365ca5f60f8428a8399729bd71091c6c`, mandatory core orchestration (`P08-A..E`) is implemented across Host Python modules and verified on deterministic software/fixture suites:
- **P08-A (`#437` / PR `#438`, `2921a11`):** Unified Host admission (`admit_run`), Role ACLs (`authorize_role_action`), frozen `RunPolicy` (`build_run_policy`, `wip_limit=1`, `sequential_only=True`), and SQLite `Journal` persistence (`control_runs`, `control_events`) in [`orchestrator.py`](../../../scripts/agent_harness/core/orchestrator.py) and [`state/journal.py`](../../../scripts/agent_harness/state/journal.py).
- **P08-B (`#439` / PR `#440`, `571061d`):** Multi-round Maker–Checker loop (`run_maker_checker_loop`, `record_round_result`, `classify_round_outcome`, `verify_round_evidence`), immutable per-round evidence, same-candidate `N`-pass streak, finite `max_rounds` / `no_progress_threshold`, and 6-dimension `0–2` rubric validation ([`audit.schema.json`](../../../scripts/agent_harness/adapters/audit.schema.json), [`antigravity.py`](../../../scripts/agent_harness/adapters/antigravity.py)).
- **P08-C (`#441` / PR `#442`, `500acba`):** Transactional CAS crash/restart reconciliation (`reconcile_run`, `assess_process_liveness`), `resume_phase` persistence, and redacted P06 runtime signal/status observability ([`observability.py`](../../../scripts/agent_harness/observability.py)).
- **P08-D (`#443` / PR `#444`, `077233f`):** Isolated OD-10 meta-improvement ratchet (`KEEP`/`REJECT`, SHA-bound frozen oracle/holdout/negative controls, owned disposable workspace discard) in [`improvement.py`](../../../scripts/agent_harness/improvement.py) and [EXPERIMENT_LOG.md](../verification/EXPERIMENT_LOG.md).
- **P08-E (`#445` / PR `#447`, `29e4cc0`):** Matched sequential vs. orchestrated benchmark ([`overhead.py`](../../../scripts/agent_harness/overhead.py), [OVERHEAD_EVALUATION.md](../verification/OVERHEAD_EVALUATION.md)) and bounded global queue cap (`max_active_global=1`).

### 1.2 P08-E Controlled Benchmark & Unresolved Baseline Constraints
From [`P08E-COHORT-MATCHED-V1`](../verification/OVERHEAD_EVALUATION.md#2-measured-results-p08e-cohort-matched-v1-n3-repetitions) (`N=3` repetitions across `T-DOC-01`, `T-CON-01`, `T-REC-01`; `18` trials; `report_sha256: 6dc482fadd079e95f675d22daade041fc46e0e5b49f27e7143321f9c95c89b56`):

| Metric | `sequential_baseline` (`9` trials) | `p08_orchestrated` (`9` trials) | Delta (`Orch - Seq`) | Analytical Takeaway |
|---|---|---|---|---|
| **VCR** | `3/9` (`0.333333`) | `6/9` (`0.666667`) | `+3` (`+100.0%`) | Multi-round `REVISE -> repair` rescues `T-CON-01` (`0/3 -> 3/3`). |
| **Elapsed Wall (`s`)** | `8.152183` | `17.662953` | `+9.510770 s` (`+116.67%`) | Confirmation + bounded retry rounds more than double wall time. |
| **Dispatch/Coordination (`s`)** | `5.179023` | `9.977668` | `+4.798645 s` (`+92.66%`) | Fixed per-round admission/snapshot/verification setup tax. |
| **Verified Throughput** | `22.079975 slices/min` | `20.381643 slices/min` | `-1.698332` (`-7.69%`) | Net verified throughput drops because `T-DOC-01` (`-40.90%`) & `T-REC-01` (`+72.38%` wall) outweigh `T-CON-01`. |
| **Rounds / Retries** | `9` / `0` | `21` / `12` | `+12` / `+12` | Policies differ intentionally (`seq`: `max_rounds=1, N=1` vs. `orch`: `max_rounds=3, N=2`). |
| **Context Injected (`B`)** | `1122` | `4068` | `+2946 B` (`+262.57%`) | Multi-round context injection grows `3.63x` even on small fixtures. |
| **Tokens / Cost / Human Review** | `NOT_VERIFIED` | `NOT_VERIFIED` | `NOT_VERIFIED` | No live LLM metering or `human_review_person_min` measured. |

**Unresolved Baseline & Audit Gaps:**
- **Open P0/P1 Baseline Blockers:** `#424` (`SECRET-SCAN` false positives in `clients/web-dashboard/tests/integration.test.ts:31` & `verify_no_secrets.py`) and `backend-go/internal/presence/rf_tracker.go:140-145` `gofmt` drift remain unresolved on `main`; clean-worktree firmware (`#427`) and live PG/MQTT/HIL/RF remain `NOT_VERIFIED`.
- **P08-E Delta Audit:** Latest P08-E delta audit remains `NOT_VERIFIED` (`HARNESS_RTM.json` records `P08-E` prior to PR `#447` audit receipt).
- **Concurrency Lock:** `WIP=1` (`max_active_global=1`, `sequential_only=True`) remains enforced on the shared Host SQLite `Journal`.

---

## 2. Pattern Mapping & Five Master Plan Criteria (`H2-ORC-06`)

### 2.1 Current Implementation Mapped to Anthropic's Five Patterns & Sequential State Machine

| Pattern / Architecture | Authoritative Repo Paths & Symbols | P08 / Baseline Evidence | Current Status |
|---|---|---|---|
| **1. Prompt Chaining** | [`.agents/agents/harness-coordinator.md`](../../../.agents/agents/harness-coordinator.md) (G0→G6 SOP), [`docs/agent_harness/workflows/harness-fast-lane.md`](../workflows/harness-fast-lane.md), [`scripts/agent_harness/run.py`](../../../scripts/agent_harness/run.py) (`run`), [`scripts/agent_harness/observability.py`](../../../scripts/agent_harness/observability.py) (`run_golden_journey`) | Deterministic Host pre/post-audit chain (`agent_context -> standards_policy -> scope -> check -> quality_gates`) verified in `test_orchestrator.py`, `test_standards_policy.py`, & `test_observability.py`; Fast Lane native CLI chaining remains instruction-routed. | **`IMPLEMENTED` / `VERIFIED_SOFTWARE_CONTROLLED`** (Host chain); **`PARTIAL` / `E2E_NOT_VERIFIED`** (Native Fast Lane) |
| **2. Routing** | [`scripts/agent_harness/scope.py`](../../../scripts/agent_harness/scope.py), [`scripts/agent_harness/verification/standards_policy.py`](../../../scripts/agent_harness/verification/standards_policy.py) (`select_rules`), [`scripts/agent_harness/check.py`](../../../scripts/agent_harness/check.py) (`plan_checks`), [`scripts/agent_harness/dependency_checks.py`](../../../scripts/agent_harness/dependency_checks.py), [`docs/agent_harness/governance/ADVANCED_PACK.md`](ADVANCED_PACK.md), [`scripts/agent_harness/orchestrator.py`](../../../scripts/agent_harness/orchestrator.py) (`classify_round_outcome`) | Deterministic path/dependency/rule routing (`ADR-0005` / Owner `#137`), OD-03 profile selection (`quick\|software\|integration\|bench`), and Maker–Checker outcome routing (`ACCEPT`/`REVISE`/`BLOCK`) verified in `test_standards_policy.py`, `test_check.py`, `test_orchestrator.py`. | **`IMPLEMENTED` / `VERIFIED_SOFTWARE_CONTROLLED`** (live multi-model routing `NOT_VERIFIED`) |
| **3. Sequential State Machine** | [`scripts/agent_harness/orchestrator.py`](../../../scripts/agent_harness/orchestrator.py) (`admit_run`, `transition_state`, `reconcile_run`, `cancel_run`, `build_run_policy`), [`scripts/agent_harness/state/journal.py`](../../../scripts/agent_harness/state/journal.py) (`Journal`, `control_runs`, `control_rounds`, `control_events`), [`scripts/agent_harness/feature_state.py`](../../../scripts/agent_harness/feature_state.py) (`activate_unit`, `verify_unit_passing`), [`scripts/agent_harness/advanced_pack.py`](../../../scripts/agent_harness/advanced_pack.py) (`transition_plan_lifecycle`) | CAS-guarded `PLANNED -> RUNNING -> REVISE/BLOCK/ACCEPT`, `WIP=1`, finite budgets, stale-SHA invalidation, and local crash reconciliation verified across P08-A/B/C/E (`test_orchestrator.py`, `test_p1_state.py`, `test_feature_state.py`, `test_overhead.py`). | **`IMPLEMENTED` / `VERIFIED_CONTROLLED_FIXTURE`** (cross-machine recovery `NOT_VERIFIED`) |
| **4. Orchestrator-Workers** | [`scripts/agent_harness/orchestrator.py`](../../../scripts/agent_harness/orchestrator.py) (`admit_run`, `dispatch_role`, `authorize_role_action`, `probe_role_capabilities`), [`scripts/agent_harness/p1/cli.py`](../../../scripts/agent_harness/p1/cli.py), [`.agents/agents/harness-coordinator.md`](../../../.agents/agents/harness-coordinator.md), [`scripts/agent_harness/pr_review.py`](../../../scripts/agent_harness/pr_review.py) (`run_auto_audit`), [`scripts/agent_harness/improvement.py`](../../../scripts/agent_harness/improvement.py) (`create_disposable_workspace`) | Host + Coordinator logical Orchestrator enforces Role ACLs (`planner`, `orchestrator`, `maker`, `host`, `checker`, `owner`) and read-only Auditor separation (`test_orchestrator.py`, `test_pr_review.py`). Native Full Access lacks OS sandbox (`H2-TOL-02` `SUPERVISED_ONLY`). | **`IMPLEMENTED` / `PARTIAL`** (software ACLs verified; live multi-model & OS isolation `NOT_VERIFIED`; dynamic subagent fan-out `PLANNED`) |
| **5. Evaluator-Optimizer** | [`scripts/agent_harness/orchestrator.py`](../../../scripts/agent_harness/orchestrator.py) (`run_maker_checker_loop`, `record_round_result`, `verify_round_evidence`, `build_rubric_report`), [`scripts/agent_harness/adapters/audit.schema.json`](../../../scripts/agent_harness/adapters/audit.schema.json), [`scripts/agent_harness/adapters/antigravity.py`](../../../scripts/agent_harness/adapters/antigravity.py) (`validate_rubric`), [`scripts/agent_harness/pr_review.py`](../../../scripts/agent_harness/pr_review.py) (`calibrate_rubric`), [`scripts/agent_harness/improvement.py`](../../../scripts/agent_harness/improvement.py) (`run_improvement_experiment`, `decide_experiment`), [`docs/agent_harness/verification/EXPERIMENT_LOG.md`](../verification/EXPERIMENT_LOG.md) | Two bounded loops exist: (a) product Maker–Checker (`pilot_scenarios.json` `>=5` rounds, `P08E-COHORT-MATCHED-V1` rescuing `T-CON-01` `0/3 -> 3/3`), and (b) OD-10 meta-improvement ratchet (`EXP-DEMO-KEEP-001`, `REJECT-002`, `GAMING-003`). Human rubric calibration (`OD-09`) & live `REPRESENTATIVE_TASK` remain `NOT_VERIFIED`. | **`IMPLEMENTED` / `VERIFIED_CONTROLLED_FIXTURE` / `PARTIAL`** (calibration & live LLM `NOT_VERIFIED`) |
| **6. Parallelization (Fan-out / Fleet)** | [`scripts/agent_harness/pr_review.py`](../../../scripts/agent_harness/pr_review.py) (`partition_diff_batches`, `partition_rule_batches` — single-PR read-only batching only). **Execution blocked fail-closed by:** `orchestrator.py` (`build_run_policy`, `admit_run`), `overhead.py` (`compute_concurrency_ceiling`), `feature_state.py` (`WIPViolation`) | `build_run_policy(wip_limit=2)` raises `PolicyError`; `admit_run(max_active_global=2)` raises `AdmissionError`; `demonstrate_bounded_queue` proves sequential slot locking (`EXPANSION_JUSTIFIED: false`). | **`PLANNED` / `CONDITIONAL_NOT_EXERCISED`** (runtime multi-unit parallelism **`REJECTED_FAIL_CLOSED`**) |

### 2.2 Five Master Plan §12 / L14 Criteria Assessment

Per [HARNESS_MASTER_PLAN.md §12](HARNESS_MASTER_PLAN.md#12-p09--pattern-assessment--advanced-graph--fleet-pilot-conditional-implementation) and [05-orchestration-loops-and-graphs.md §2](../references/harness-engineering/knowledge/05-orchestration-loops-and-graphs.md#the-orchestration-tax--five-graph-criteria-l14-pp-127129), dynamic graph / parallelization requires passing `>= 3/5` criteria with real empirical justification (`benefits > coordination + review cost`):

| Pattern | 1. Independent Units | 2. Rollback / Branches | 3. Valuable Intermediate State | 4. Verifiable Outputs | 5. Benefits > Coordination Cost | Score & Assessment |
|---|---|---|---|---|---|---|
| **Prompt Chaining** | **No** *(single serial chain)* | **Partial** *(fail-closed abort before commit; no multi-hop graph rollback)* | **Partial** *(Host evidence directory & snapshots)* | **Yes** *(`agent_context`, `check.py`, `quality_gates.py`)* | **Yes** *(for routine clean docs/single-pass slices: `T-DOC-01` seq `1.161 s` vs orch `1.964 s`)* | **2.5 / 5** — Sufficient as Host inner execution spine; cannot replace multi-round repair or crash recovery alone. |
| **Routing** | **No** *(classification step)* | **Yes** *(deterministic path/profile/outcome dispatch)* | **Partial** *(frozen selection/check plan SHA)* | **Yes** *(`standards_policy.py`, `check.py`, `dependency_checks.py`)* | **Yes** *(avoids running ESP-IDF/Go builds on docs-only PRs; bounded context injection)* | **3.5 / 5** — High ROI deterministic control; already implemented without a graph engine. |
| **Sequential State Machine** | **No** *(intentionally `WIP=1`)* | **Yes** *(CAS transitions, `REVISE`/`BLOCK`/`CANCELLED`, stale-SHA invalidation)* | **Yes** *(SQLite `Journal`: `control_runs`, `control_rounds`, `resume_phase`)* | **Yes** *(per-round immutable receipts + `reconcile_run`)* | **Yes** *(provides crash recoverability & replayability without graph/scheduler overhead)* | **4 / 5** — **Load-bearing core** (`iii.dev` principle); satisfies current single-operator needs. |
| **Orchestrator-Workers** | **Partial** *(roles isolated logically; `SUPERVISED_ONLY` on Native)* | **Yes** *(Maker worktree isolation, read-only Auditor, disposable `improvement.py` clones)* | **Yes** *(`control_runs` + external evidence dir outside candidate)* | **Yes** *(Host-verified receipts, Role ACLs, independent `pr_review.py`)* | **Yes** *(for single-slice role separation; dynamic subagent fan-out unnecessary at `WIP=1`)* | **4 / 5** — Core role split essential (`H2-ORC-02`); multi-worker parallel dispatch not justified. |
| **Evaluator-Optimizer** | **Partial** *(single slice Maker vs. fresh Checker)* | **Yes** *(`REVISE` repair loop, `no_progress_threshold`, OD-10 `REJECT` workspace discard)* | **Yes** *(`control_rounds`, `rubric`, `improvement_experiments`)* | **Yes** *(6-dim rubric + hard gates; frozen oracle/holdout)* | **Conditional** *(Rescues `T-CON-01` `0/3->3/3`, but adds `+69.2%` wall on clean `T-DOC-01` due to `N=2` pass policy)* | **4 / 5** — Justified when bounded (`max_rounds`, `no_progress_threshold`); tuning `consecutive_passes_required` belongs to P10/post-calibration, not graph expansion. |
| **Parallelization / Dynamic Graph & Fleet** | **Not Met** *(high FW↔Contracts↔Go↔Web coupling; `#424`/`gofmt` shared baseline blockers; no lease/ownership lock engine)* | **Partial** *(worktree isolation exists per slice, but no deterministic multi-branch fan-in or cross-loop conflict rollback)* | **Yes** *(Host `Journal` persists checkpoints)* | **Yes** *(per-slice Host gates exist, though cross-slice integration & `human_review_person_min` are unverified)* | **Not Met** *(P08-E shows `-7.69%` net throughput & `+116.67%` wall even at `WIP=1`; human review capacity & live LLM cost `NOT_VERIFIED`)* | **2 / 5 (< 3/5 threshold)** — **Not justified.** Adding dynamic graph/fan-out or Fleet now increases coordination & review tax with zero proven net gain. |

### 2.3 Industry Reference Comparison (`REF-ORC`)
Per [05-orchestration-loops-and-graphs.md §3](../references/harness-engineering/knowledge/05-orchestration-loops-and-graphs.md#3-extended-industry-orchestration-references-ref-orc) and [HARNESS_MASTER_PLAN.md §12](HARNESS_MASTER_PLAN.md#12-p09--pattern-assessment--advanced-graph--fleet-pilot-conditional-implementation):
- **OpenAI `Symphony` / Linear-style control planes:** Designed for multi-ticket autonomous fleets backed by an external board. This repository already uses **GitHub Issues** (`scope.py`) + **Host SQLite `Journal`** (`p1/state.py`), and `HARNESS_MASTER_PLAN.md §12` explicitly forbids adding Linear, a new graph engine, or a new provider by default.
- **Claude Code subagent fan-out / Anthropic parallel teams:** Require decoupled independent work units, container/sandbox isolation, task locks, and sufficient review bandwidth. Today, Native Full Access is `SUPERVISED_ONLY` (`H2-TOL-02`), `#424` blocks clean baseline `AUTO_CHECK_PASS`, and human review is a single-operator serial bottleneck (`"you are the GIL"`).
- **Stripe `Minions` / Cognition / `iii.dev`:** Confirm that deterministic blueprint steps + clean-context verifiers + replayability/crash recoverability are the load-bearing primitives—all of which are already realized in `orchestrator.py` + `quality_gates.py` + `pr_review.py` without dynamic graph infrastructure.

---

## 3. Maturity Assessment: Level 4 vs. Level 5 & Core P08 Preservation

Per [HARNESS_SPEC.md §6.6](HARNESS_SPEC.md#66-fleet-orchestration-and-meta-improvement) (`L13 p. 110`), Level 4 and Level 5 are assessed **separately** and neither may be claimed without direct runtime evidence:

| Maturity Level | Definition (`L13 p. 110` / `SPEC §6.6`) | Repo Evidence & Gaps | Honest Status (`29e4cc0c`) |
|---|---|---|---|
| **L1–L2: Goal Runner / Scheduled Single-Task** | Single-task goal execution with bounded verification (`run.py`, Fast Lane) | Active for single-Issue Native Fast Lane and `run.py`. | **L1 Operational** (`L2` cron not primary workflow) |
| **L3: Multi-Agent Loop (+ OD-10 Improvement)** | Maker/Checker split, isolated worktrees, external round state, bounded loops, crash recovery, controlled `KEEP`/`REJECT` improvement (`P08-A..E`) | Verified in software/controlled fixtures (`test_orchestrator.py`, `test_improvement.py`, `test_overhead.py`); **live multi-model E2E, human rubric calibration (`OD-09`), and P08-E delta audit remain `NOT_VERIFIED`**. | **`IMPLEMENTED_SOFTWARE_CONTROLLED` / `PARTIAL_LIVE`** *(Mandatory baseline)* |
| **L4: Self-Feeding Loop** | Automated selection of next ready, Owner-approved work from external state (`GitHub Issues` / `feature_state.py` / `Journal`) without manual per-slice dispatch | **Primitives exist:** `scope.py` (Issue allowlists), `feature_state.py` (dependency DAG, `WIP=1`), `p1/state.py` (`Journal`), `orchestrator.py` (`admit_run`). **Missing / Blocked:** No autonomous Issue polling/selection daemon (`p1/auto_issue.py` gated behind `HARNESS_ENTERPRISE_READY` & `/etc/lora-harness/`), `#424` P0 blocks unattended `AUTO_CHECK_PASS`, live LLM reliability is `NOT_VERIFIED`, and Owner intake remains manual per `H2-GOV-01`. | **`NOT_IMPLEMENTED / NOT_VERIFIED`** *(Do NOT claim achieved)* |
| **L5: Fleet Orchestration** | Multiple independent parallel loops sharing a governed, versioned memory/state layer with lease/ownership locks, deterministic fan-in, and serialized human integration | **Not built and blocked by design:** `orchestrator.py` (`PolicyError`/`AdmissionError`) and `overhead.py` (`recommended_wip_limit=1`, `sequential_only=True`) reject concurrent admission; no cross-worktree file/ownership lease locks, no versioned shared-state merge engine, no deterministic fan-in, and unmeasured `human_review_person_min`. | **`CONDITIONAL_NOT_EXERCISED / NOT_VERIFIED`** *(Do NOT claim achieved)* |

> [!NOTE]
> **Mandatory Core P08 Preservation (`H2-ORC-06`):** Deferring Level 4 automation, dynamic graphs, and Level 5 Fleet **never** relaxes mandatory core P08 controls (`H2-ORC-01..05`, `H2-ORC-07`, `H2-FBK-09..11`). Unified admission, Role ACLs, fresh read-only Auditor separation, bounded retry/wall budgets, crash/restart reconciliation, overhead measurement, and Draft PR human review gates remain non-negotiable.

---

## 4. Separate Conditional Deferral Dispositions (`OWNER_APPROVED_CONDITIONAL_DEFERRAL`)

### 4.1 Disposition A — Advanced Graph / Dynamic Fan-Out (`H2-ORC-06`, Graph Portion `H2-FBK-09`, `OD-08`)
- **Disposition:** **`OWNER_APPROVED_CONDITIONAL_DEFERRAL`** ([Issue #448 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/448#issuecomment-7243178700), [PR #449 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/pull/449#issuecomment-7243179209), 2026-11-29; originally proposed `PENDING_OWNER_APPROVAL` in `#448`).
- **Why Current Sequential Coordinator/Host State Machine Suffices:**
  1. `orchestrator.py` (`run_maker_checker_loop`, `transition_state`, `reconcile_run`) + `p1/state.py` (`Journal`) already implement explicit state transitions, conditional outcomes (`ACCEPT` / `REVISE` / `BLOCK`), bounded retries, stale-SHA invalidation, and crash recovery without a graph engine.
  2. Single-slice work in this repository (e.g., ESP32 firmware, contracts, Go backend, Web dashboard, or Harness) flows cleanly through `Maker -> Host Checks -> Fresh Checker -> Post-Audit Integrity -> Draft PR`; routing rules (`scope.py`, `standards_policy.py`, `check.py`) are deterministic lookups rather than multi-branch dynamic agent topologies.
  3. Introducing dynamic fan-out/fan-in edges now would add node-merge and rollback failure modes while baseline `#424` (`SECRET-SCAN` P0) and `gofmt` drift remain unresolved.
- **Tradeoffs & Residual Risks:**
  - *Tradeoff:* Sacrifices potential wall-clock parallelism on rare multi-module tasks (e.g., frozen contract enabling parallel Go + Web slices) to avoid fan-in state complexity and coordination overhead.
  - *Residual risks:* Rollbacks remain coarse-grained at the Maker–Checker round boundary (no sub-node partial retry across heterogeneous worker nodes); if future multi-component epics span decoupled modules, serial execution may incur avoidable wall latency.
- **Measurable Revisit Triggers (all required before authorizing a Graph Pilot):**
  1. **Mandatory Blockers Cleared:** `#424` (`SECRET-SCAN` FP) and `rf_tracker.go` `gofmt` drift resolved; P08-E / P10 baseline audits closed cleanly.
  2. **Representative Matched Gain (`REPRESENTATIVE_TASK`):** Live multi-model benchmark demonstrates positive net verified throughput (`verified_throughput_delta > 0`), metered `tokens_used` / `cost_usd`, `0` escaped defects, `0` mandatory safety regressions, and calibrated rubric (`OD-09`).
  3. **Independent Units & Dependencies (`>= 3/5` Graph Criteria):** Target workload decomposes into `>= 2` non-overlapping slices with frozen contracts and explicit DAG dependencies.
  4. **Ownership & Conflict Isolation:** Separate git worktrees, Host-enforced path ownership boundaries, and typed shared state merge rules (no shared prompt history).
  5. **Validated Recovery & Fan-In:** Controlled fixture proof of stale-state rejection, node rollback, crash reconciliation, and deterministic fan-in before production use.
  6. **Human Review Capacity Measured:** `human_review_person_min` and `reconciliation_integration_conflict_person_min` empirically measured showing reviewer capacity supports multi-branch fan-in.
  7. **Explicit Owner Authorization:** Dedicated scoped Issue and explicit Owner approval (`approved_by`) without adding external graph engines/Linear by default (`OD-08`).

### 4.2 Disposition B — Level 5 Fleet / Parallel Execution / Shared Memory (`H2-ORC-08`, `OD-09`)
- **Disposition:** **`OWNER_APPROVED_CONDITIONAL_DEFERRAL`** ([Issue #448 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/448#issuecomment-7243178700), [PR #449 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/pull/449#issuecomment-7243179209), 2026-11-29; originally proposed `PENDING_OWNER_APPROVAL` in `#448`).
- **Why `WIP=1` on the Same Host `Journal` Suffices:**
  1. **Empirical Throughput & Coordination Tax (`P08-E`):** Even at `WIP=1`, multi-round orchestration increased wall time by `+116.67%`, coordination time by `+92.66%`, and context bytes by `+262.57%`, reducing net fixture throughput by `-7.69%` (`22.080 -> 20.382 slices/min`).
  2. **Human Review Bottleneck (`c_review_bandwidth`):** Per [OVERHEAD_EVALUATION.md §3.1](../verification/OVERHEAD_EVALUATION.md#31-concurrency-ceiling-model), $c_{\max} = \min(c_{\text{review\_bandwidth}}, c_{\text{net\_throughput}}, c_{\text{safety\_cap}})$. Because `human_review_person_min` and `reconciliation_integration_conflict_person_min` are `NOT_VERIFIED`, expanding `WIP > 1` violates `H2-ORC-07` and risks Comprehension Rot and merge-conflict pileups.
  3. **Safety & Shared-Baseline Coupling:** Concurrent loops on a repo with open baseline `P0` (`#424`), `gofmt` drift, offline firmware build gaps (`#427`), and `SUPERVISED_ONLY` Native Full Access (`H2-TOL-02`) would multiply false blocks and cross-worktree conflict risk.
- **Tradeoffs & Residual Risks:**
  - *Tradeoff:* Strict `WIP=1` serializes independent Issues at admission (`AdmissionError` on concurrent `admit_run`), sacrificing multi-Issue calendar throughput in exchange for zero inter-loop conflict, deterministic state, and bounded human review load.
  - *Residual risks:* Backlog queue wait latency increases if multiple independent Issues are ready simultaneously; Level 4 self-feeding (`scope`/`Journal` polling) and Level 5 conflict-rejection / lease-lock / deterministic fan-in mechanics remain unexercised under real concurrency.
- **Measurable Revisit Triggers (all required before authorizing a Fleet Pilot):**
  1. **Mandatory Blockers Cleared:** `#424`, `gofmt` drift, `#427` offline toolchain cache dispositioned, and P10 independent system acceptance completed.
  2. **Representative Matched Gain (`REPRESENTATIVE_TASK`):** Live multi-model benchmark shows positive net verified throughput over coordination + conflict tax with metered tokens/cost and `0` safety regressions.
  3. **Independent Units & Dependencies:** `>= 2` non-overlapping ready Issues with verified disjoint `scope.py` allowlists and dependency ordering.
  4. **Ownership & Conflict Isolation:** Per-Issue isolated worktrees, Host lease/ownership locks (`control_runs`), and versioned shared-state conflict rejection verified via negative fixtures.
  5. **Validated Recovery & Fan-In:** Multi-run crash reconciliation, stale-candidate rejection, and serialized human integration approval verified end-to-end.
  6. **Human Review Capacity Measured:** Empirical `c_review_bandwidth >= 2` (`c_max >= 2`) measured with `human_review_person_min` and `reconciliation_integration_conflict_person_min`.
  7. **Explicit Owner Authorization:** Explicit Owner approval (`approved_by`) raising `max_active_global` / `recommended_wip_limit` above `1` on a bounded pilot while keeping `WIP=1` per execution slice (`HARNESS_MASTER_PLAN.md §12`).

### 4.3 `WIP=1` Lock & P09 Exit Rule
- **`WIP=1` Remains Locked:** No code or policy in P09 alters `orchestrator.py` (`max_active_global=1`, `sequential_only=True`), `overhead.py` (`recommended_wip_limit=1`), or `feature_state.py` (`WIP=1`) on the shared `Journal`. No pilot runs in P09 unless separately authorized.
- **P09 Exit Criterion:** Met on 2026-11-29 via explicit Owner approval ([Issue #448 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/448#issuecomment-7243178700), [PR #449 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/pull/449#issuecomment-7243179209)); routed to **P10 Independent System Acceptance** ([FINAL_ACCEPTANCE_REPORT.md](../verification/FINAL_ACCEPTANCE_REPORT.md), Issue `#450`).

---

## 5. P10 Verification Inputs, Preserved Quality Score `C`, & Remaining Mandatory Gaps

*(This section identifies inputs and gaps for P10; no P10 audit is performed in Issue `#448`.)*

### 5.1 Quality Score Disposition
- **Agent Harness & Control Plane Grade Preserved at `C`:** In [QUALITY_SCORE.md](../verification/QUALITY_SCORE.md), Agent Harness remains **`C`** despite completing the P09 assessment. Per the non-override invariant, a documentation assessment never upgrades a domain grade while baseline `P0` `#424`, `rf_tracker.go` `gofmt` drift, uncalibrated rubric (`OD-09`), and unverified live-provider telemetry remain open.

### 5.2 Inputs Required for P10 Independent Acceptance
1. **Frozen Baseline & Traceability:** [HARNESS_SPEC.md](HARNESS_SPEC.md), [HARNESS_MASTER_PLAN.md](HARNESS_MASTER_PLAN.md), [HARNESS_BASELINE_REPORT.md](../archive/phase-01/HARNESS_BASELINE_REPORT.md), [HARNESS_RTM.json](../archive/phase-01/HARNESS_RTM.json), and [EVIDENCE_MANIFEST.json](../archive/phase-01/EVIDENCE_MANIFEST.json) (including `p08_evidence_linkage` and `p09_evidence_linkage`).
2. **P08-A…E & P09 Deliverables:** `orchestrator.py`, `improvement.py`, `overhead.py`, `observability.py`, `feature_state.py`, `pr_review.py`, [EXPERIMENT_LOG.md](../verification/EXPERIMENT_LOG.md), [OVERHEAD_EVALUATION.md](../verification/OVERHEAD_EVALUATION.md), [PATTERN_ASSESSMENT.md](PATTERN_ASSESSMENT.md), and explicit **Owner disposition** on P09 deferrals (`OD-08`, `OD-09`, `H2-ORC-06/08`).
3. **Preserved Blind Holdouts:** `P10-HOLDOUT-01` (cross-component FW↔MQTT) and `P10-HOLDOUT-02` (Go Auth/RBAC) ([OVERHEAD_EVALUATION.md §1.2](../verification/OVERHEAD_EVALUATION.md#12-p01-71-cohort-disposition--p10-blind-holdout-preservation)), untouched during P08/P09.

### 5.3 Remaining Mandatory Gaps Before P10 `PASS`

| Gap Category | Specific Unresolved / `NOT_VERIFIED` Item | Linked ID / Issue |
|---|---|---|
| **Baseline Hard Gates** | `SECRET-SCAN` false positives (`integration.test.ts:31` & `verify_no_secrets.py`); `rf_tracker.go:140-145` `gofmt` drift | `#424` (`P0`), Baseline §5.2 (`P1`) |
| **Offline Toolchain / Cohort** | Clean-worktree ESP-IDF v6.1 `espressif/mqtt` cache (`T-FW-01/02`), host Go `1.27.3` alignment (`T-GO-01`), clean `node_modules` (`T-WEB-01`) | `#427` (`P1`), `OD-03`, `OD-06` |
| **Independent Audits** | Latest P08-E delta audit (`NOT_VERIFIED` on `29e4cc0c`); full P10 independent audit + negative tests (out-of-scope, stale SHA, false PASS, missing G0, permission escape, crash recovery) | `H2-FBK-03`, `H2-GOV-01/02` |
| **Rubric Calibration (`OD-09`)** | Human-labeled calibration dataset (`3–5` tuning rounds + blind held-out agreement via `pr_review.py --calibrate-rubric`) | `H2-ORC-04`, `OD-09` |
| **Live-Provider & Human Metrics** | Live multi-model `REPRESENTATIVE_TASK` paired benchmark (`VCR`, `tokens_used`, `cost_usd`, `human_review_person_min`, `reconciliation_integration_conflict_person_min`, `KEEP`/`REJECT` replay) | `H2-ORC-07`, `H2-FBK-08/10/11`, `OD-06/10` |
| **Fresh-Session & E2E Delivery** | Fresh Session Test (`5/5`), full-cycle Draft PR rehearsal, cross-machine recovery (`H2-ORC-05`), and runtime permission/sandbox boundary proof (`H2-TOL-02`) | `H2-GOV-01/03`, `H2-FBK-05`, `OD-04` |
| **Owner P09 Disposition** | Explicit Owner approval of conditional Graph (`H2-ORC-06`) & Fleet (`H2-ORC-08`) deferrals (or authorized pilot) | `H2-ORC-06`, `H2-ORC-08`, `OD-08`, `OD-09` |
| **Separated Product / HIL Gaps** | Physical RF/HIL timing (`#169`), NVS power-loss (`#175`), Gateway mTLS (`#411`), full-stack Join V2 (`#341`), Android (`#80`), `OPEN_DECISIONS.md` (`D01..D13`) — kept strictly separate from Harness acceptance | Product Release Gates `G1–G6` |
