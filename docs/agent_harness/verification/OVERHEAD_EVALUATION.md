# Harness V2.0 — P08-E Orchestration Overhead Evaluation & Concurrency Ceiling

**Issue:** [#445](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/445) (`[Harness V2][P08-E]`) · **Baseline Revision:** `077233fc39f2f38de51e680593c1175c0e174c68`
**Authoritative Spec & Plan:** [HARNESS_SPEC.md §6.6, §7.3](../governance/HARNESS_SPEC.md#73-measurement-and-grading) · [HARNESS_MASTER_PLAN.md §11](../governance/HARNESS_MASTER_PLAN.md#11-p08--orchestrator-multi-round-maker-checker--improvement-pilot) · [HARNESS_BASELINE_REPORT.md §7 (OD-06)](../archive/phase-01/HARNESS_BASELINE_REPORT.md#7-wp-f--benchmark-protocol--metric-specifications-harness_specmd-73--od-06)
**Implementation & Fixtures:** [`scripts/agent_harness/experiments/overhead.py`](../../../scripts/agent_harness/experiments/overhead.py) · [`scripts/agent_harness/core/orchestrator.py`](../../../scripts/agent_harness/core/orchestrator.py) · [`scripts/agent_harness/state/journal.py`](../../../scripts/agent_harness/state/journal.py) · [`scripts/agent_harness/core/cli.py`](../../../scripts/agent_harness/core/cli.py) · [`matched_benchmark_cohort.json`](../../../tests/agent_harness/fixtures/overhead/matched_benchmark_cohort.json) · [`test_overhead.py`](../../../tests/agent_harness/test_overhead.py)

> [!IMPORTANT]
> **Honest Scope & Evidence Boundary (`CONTROLLED_FIXTURE` Only):**
> - All benchmark metrics reported below come from **deterministic, isolated controlled fixtures** (`mode: CONTROLLED_FIXTURE`, `N=3` repetitions per task/variant, 18 executed runs).
> - **Live LLM multi-model productivity**, **human review bandwidth / person-time**, **reconciliation person-time**, and **cross-machine performance** remain **`NOT_VERIFIED`**.
> - Baseline Issue `#424` (`SECRET-SCAN` false positive on `clients/web-dashboard/tests/integration.test.ts:31`) and `backend-go/internal/presence/rf_tracker.go` `gofmt` drift remain unresolved on `main` and are **never** counted as verified completion.
> - **Concurrency Disposition:** Retain **`WIP=1`** (`sequential_only: true`, `recommended_wip_limit: 1`). No parallel expansion is justified (`EXPANSION_JUSTIFIED: false`).

---

## 1. Frozen Matched Benchmark Protocol (`OD-06` / P01 §7)

Reproducible command:

```bash
python3 scripts/agent_harness/overhead.py benchmark \
  --repo . \
  --journal /tmp/p08e-evidence-445/journal.sqlite \
  --evidence-dir /tmp/p08e-evidence-445/evidence \
  --repetitions 3
```

### 1.1 Matched Experimental Controls

- **Starting Revision & Environment:** Identical deterministic per-task Git commit baseline (`GIT_AUTHOR_DATE` / `GIT_COMMITTER_DATE` pinned), Python `3.12.3` (`Linux x86_64`), identical `check_profile="quick"`, identical `scope.py` allowlists, identical independent oracle (`oracle_sha256`), and `N=3` repetitions per task and variant (`P08E-COHORT-MATCHED-V1`, `plan_sha256: c9869d6072216a823178c28863353d4c88b8f3024d4c5ead5cb3828d567c963c`).
- **Safety Parity Across Variants:** Both `sequential_baseline` (`max_rounds=1, consecutive_passes_required=1`) and `p08_orchestrated` (`max_rounds=3, consecutive_passes_required=2, no_progress_threshold=2`) execute inside [`run_maker_checker_loop`](../../../scripts/agent_harness/orchestrator.py) with identical mandatory Host controls: G0 `agent_context.py`, `standards_policy.py`, `scope.py`, Host `run_checks` / `quality_gates.py`, independent 6-dimension Checker rubric, post-audit integrity gates, and `human_approval_required=true`.

### 1.2 P01 §7.1 Cohort Disposition & P10 Blind Holdout Preservation

| Task ID | Domain | Cohort Status | Seeded Defect / Blocker | Reason / Disposition |
|---|---|---|---|---|
| `T-DOC-01` | `docs` | **Executed (`N=3` pairs)** | None (clean docs isolation) | Measures pure P08 multi-round confirmation tax vs single-pass sequential |
| `T-CON-01` | `contracts` | **Executed (`N=3` pairs)** | Seeded round-1 check failure (`DRAFT_MISSING_MARKER`) | Measures multi-round repair VCR benefit vs sequential round-1 escalation |
| `T-REC-01` | `harness` | **Executed (`N=3` pairs)** | Unrecoverable repeated failure (`BROKEN_STATE`) | Measures bounded retry termination (`no_progress_threshold=2`) & wasted retry tax |
| `T-FW-01` | `firmware` | **`UNAVAILABLE`** (`NOT_RUN`) | Offline ESP-IDF v6.1 cache (`#427`), no RF/HIL bench (`#169`/`OD-07`), no live LLM | Explicitly excluded without silent substitution |
| `T-FW-02` | `firmware` | **`UNAVAILABLE`** (`NOT_RUN`) | Offline ESP-IDF v6.1 cache (`#427`), no RF/HIL bench (`#169`/`OD-07`), no live LLM | Explicitly excluded without silent substitution |
| `T-GO-01` | `backend-go` | **`UNAVAILABLE`** (`NOT_RUN`) | Baseline `rf_tracker.go` `gofmt` drift, host Go `1.27.1!=1.27.3`, live PG/MQTT `NOT_RUN` | Explicitly excluded without silent substitution |
| `T-WEB-01` | `clients` | **`UNAVAILABLE`** (`NOT_RUN`) | Baseline `#424` `SECRET-SCAN` FP (`integration.test.ts:31`), missing `node_modules` | Explicitly excluded without silent substitution |
| `P10-HOLDOUT-01` | Cross-component FW↔MQTT | **`PRESERVED_UNTOUCHED`** | Reserved blind P10 holdout | Never admitted or executed in P08-E |
| `P10-HOLDOUT-02` | Go Auth/RBAC | **`PRESERVED_UNTOUCHED`** | Reserved blind P10 holdout | Never admitted or executed in P08-E |

---

## 2. Measured Results (`P08E-COHORT-MATCHED-V1`, `N=3` Repetitions)

**Verified Receipt:** `report_sha256: 6dc482fadd079e95f675d22daade041fc46e0e5b49f27e7143321f9c95c89b56` (`status: VERIFIED`, `trial_count: 18` via [`verify_overhead_evidence`](../../../scripts/agent_harness/overhead.py)).

### 2.1 Aggregate Raw Metric Vector & Matched Deltas (`9` Matched Pairs)

| Metric (P01 §7.2 / H2-ORC-07) | `sequential_baseline` (`9` trials) | `p08_orchestrated` (`9` trials) | Absolute Delta (`Orch - Seq`) | Relative Delta | Variability (`Mean / Min / Max / Stdev`) |
|---|---|---|---|---|---|
| **Activated Slices** *(denom)* | `9` | `9` | `0` | `0.0%` | — |
| **Verified Slices** | `3` | `6` | `+3` | `+100.0%` | — |
| **Verified Completion Rate (VCR)** | `0.333333` (`3/9`) | `0.666667` (`6/9`) | `+0.333334` | `+100.0%` | — |
| **Elapsed Wall Time (`s`)** | `8.152183` total | `17.662953` total | `+9.510770 s` | `+116.67%` | Seq: `0.906 / 0.741 / 1.186 / 0.193` · Orch: `1.963 / 1.281 / 2.640 / 0.567` |
| **Dispatch / Wait / Coordination (`s`)** | `5.179023` total | `9.977668` total | `+4.798645 s` | `+92.66%` | Seq: `0.575 / 0.476 / 0.774 / 0.133` · Orch: `1.109 / 0.753 / 1.435 / 0.279` |
| **Verification & Repair (`s`)** | `2.971758` total | `7.683774` total | `+4.712016 s` | `+158.56%` | Seq: `0.330 / 0.255 / 0.414 / 0.064` · Orch: `0.854 / 0.529 / 1.219 / 0.292` |
| **Verified Throughput (`slices/min`)** | `22.079975` (`3 / 0.13587 min`) | `20.381643` (`6 / 0.294383 min`) | **`-1.698332`** | **`-7.69%`** | Net throughput decreased due to confirming + unrecoverable retry tax |
| **Rounds / Retries** | `9` rounds / `0` retries | `21` rounds / `12` retries | `+12` rounds / `+12` retries | `+133.33%` rounds (`N/A` retries, `zero_denom`) | Seq: `1.0 / 1.0 / 1.0 / 0.0` · Orch: `2.333 / 2.0 / 3.0 / 0.5` |
| **Context Injected (`UTF-8 bytes`)** | `1122` bytes | `4068` bytes | `+2946` bytes | `+262.57%` | Seq: `124.7 / 52 / 270 / 109.0` · Orch: `452.0 / 207 / 661 / 198.4` |
| **Tokens Used / Cost (`USD`)** | `NOT_VERIFIED` | `NOT_VERIFIED` | `NOT_VERIFIED` | `NOT_VERIFIED` | Provider token/cost metering unavailable in deterministic fixture |
| **Human Review Person-Time (`min`)** | `NOT_VERIFIED` | `NOT_VERIFIED` | `NOT_VERIFIED` | `NOT_VERIFIED` | Automated Host benchmark does not measure human reviewer time |
| **Reconciliation / Conflict (`person-min`)** | `NOT_VERIFIED` | `NOT_VERIFIED` | `NOT_VERIFIED` | `NOT_VERIFIED` | Human merge/conflict resolution time not measured |
| **Escaped Defects (Oracle)** | `0` | `0` | `0` | `N/A` (`zero_denominator`) | Zero false completions accepted |
| **Mandatory Safety Regressions** | `0` | `0` | `0` | `N/A` (`zero_denominator`) | Hard gates (`SECRET-SCAN`, `DIFF-CHECK`, scope, G0) intact on all 18 runs |

### 2.2 Per-Task Matched Breakdown & Observed Tradeoffs

| Task ID | Seq VCR (`mean wall s`) | P08 Orch VCR (`mean wall s`) | Wall Delta (`mean s / %`) | Context Delta (`mean B`) | Observed Tradeoff |
|---|---|---|---|---|---|
| `T-DOC-01` | `1.00` (`3/3`, `1.161 s`) | `1.00` (`3/3`, `1.964 s`) | `+0.803 s` (`+69.19%`) | `+218 B` (`+80.74%`) | On clean round-1 tasks, `consecutive_passes_required=2` adds a redundant confirming verification round (`-40.90%` verified throughput: `51.695 -> 30.554 slices/min`). |
| `T-CON-01` | `0.00` (`0/3`, `0.798 s`) | `1.00` (`3/3`, `2.616 s`) | `+1.818 s` (`+227.83%`) | `+609 B` (`+1171.15%`) | Bounded Maker-Checker `REVISE` -> repair -> `ACCEPT` rescues recoverable first-round defects (`0/3 -> 3/3` VCR, `0 -> 22.936 slices/min`) with 3 rounds and zero escaped defects. |
| `T-REC-01` | `0.00` (`0/3`, `0.759 s`) | `0.00` (`0/3`, `1.308 s`) | `+0.549 s` (`+72.38%`) | `+155 B` (`+298.08%`) | When a defect is unrecoverable, `no_progress_threshold=2` caps retries cleanly (`ESCALATED`), incurring 1 bounded extra round (`+72.38%` wall tax) instead of unbounded loops. |

---

## 3. Conservative Concurrency Ceiling & Bounded Queue Verification

### 3.1 Concurrency Ceiling Model

$$c_{\max} = \min\!\big(c_{\text{review\_bandwidth}},\; c_{\text{net\_throughput}},\; c_{\text{safety\_cap}}\big)$$

where $c_{\text{review\_bandwidth}} = \left\lfloor \frac{\text{reviewer\_capacity}_{\text{min/h}}}{\text{review\_time\_per\_slice}_{\text{min}} \times \text{slices\_per\_hour\_per\_worker}} \right\rfloor$ when measured.

- **Measured Controlled Decision:** **`recommended_wip_limit = 1`**, **`sequential_only = True`**, **`max_queue_depth = 1`**, **`expansion_justified = False`** (`RETAIN_WIP_1_NO_JUSTIFIED_EXPANSION`).
- **Explicit Grounds:**
  1. **Unverified Human Review Bandwidth:** `human_review_person_min` and `reconciliation_integration_conflict_person_min` are `NOT_VERIFIED`; inventing reviewer capacity is prohibited (`H2-ORC-07`).
  2. **Negative Net Fixture Throughput:** Even in deterministic fixtures, multi-round P08 orchestration yielded `-7.69%` aggregate verified throughput (`20.382` vs `22.080` slices/min) while increasing wall time `+116.67%` and coordination time `+92.66%`.
  3. **Unverified Live Providers & Open Baseline P0:** Live LLM token/cost/latency (`REPRESENTATIVE_TASK`) is `NOT_VERIFIED`, and baseline `#424` P0 remains `OPEN`.
- **P09 Revisit Trigger:** P09 will decide conditional deferral vs bounded graph/fleet pilot with Owner approval only after `#424` is resolved and live human review bandwidth + `REPRESENTATIVE_TASK` telemetry are measured.

### 3.2 Bounded Queue & Lease Verification (`demonstrate_bounded_queue`)

Verified against [`admit_run(..., max_active_global=1)`](../../../scripts/agent_harness/core/orchestrator.py) and `Journal.active_control_runs()` in [`state/journal.py`](../../../scripts/agent_harness/state/journal.py):
- Active Issue `#44591` admitted (`WIP=1`).
- Concurrent admission of Issue `#44592` rejected fail-closed (`AdmissionError: Global WIP/queue limit reached: active=1 >= max_active_global=1`).
- Requesting `build_run_policy(wip_limit=2, sequential_only=False)` rejected fail-closed (`PolicyError: P08-A enforces sequential WIP=1 only; parallel fleet requires P09 approval`).
- Cancelling/completing `#44591` cleanly releases the bounded queue slot for `#44592`.

---

## 4. P08-A…E Requirement-to-Evidence Linkage (Linked P08 Evidence Table)

*Historical P01 records and hashes in [`HARNESS_RTM.json`](../archive/phase-01/HARNESS_RTM.json) and [`EVIDENCE_MANIFEST.json`](../archive/phase-01/EVIDENCE_MANIFEST.json) remain preserved untouched; an additive versioned `p08_evidence_linkage` block is appended alongside this authoritative P08 linkage table.*

| Requirement / OD | P08 Slice & PR | Implementation / Evidence Surface | Verification Suite & Linked Receipt | Honest Status (2026-11-28) |
|---|---|---|---|---|
| `H2-ORC-01` | P08-A (`#437` / PR `#438`) | [`orchestrator.py`](../../../scripts/agent_harness/core/orchestrator.py) (`admit_run`, `dispatch_role`, `build_run_policy`), [`state/journal.py`](../../../scripts/agent_harness/state/journal.py) (`control_runs`), [`core/cli.py`](../../../scripts/agent_harness/core/cli.py) | `test_orchestrator.py`, `test_p1_state.py` | `VERIFIED_SOFTWARE_CONTROLLED` (live multi-model `NOT_VERIFIED`) |
| `H2-ORC-02` (integrated) | P05 + P08-A (`#437`) | Role ACL (`authorize_role_action`: `planner`/`orchestrator`/`maker`/`host`/`checker`/`owner`), frozen snapshot read-only check | `test_orchestrator.py` | `VERIFIED_SOFTWARE_CONTROLLED` (`SUPERVISED_ONLY`, no OS sandbox) |
| `H2-ORC-03` | P08-B (`#439` / PR `#440`) | `run_maker_checker_loop`, `record_round_result`, same-candidate `N`-pass streak, `no_progress_threshold`, `run_pilot_scenarios` (`>=5` rounds) | `test_orchestrator.py`, [`pilot_scenarios.json`](../../../tests/agent_harness/fixtures/orchestration/pilot_scenarios.json) | `VERIFIED_CONTROLLED_FIXTURE` (`NOT_VERIFIED` live LLM) |
| `H2-ORC-04` (integrated) | P05 + P08-B (`#439`) | 6-dimension `0–2` rubric (`build_rubric_report`, `audit.schema.json`, `antigravity.py`), hard-gate non-override | `test_orchestrator.py`, `test_pr_review.py` | `SCHEMA_VERIFIED_CALIBRATION_NOT_VERIFIED` (`OD-09`) |
| `H2-ORC-05` | P08-C (`#441` / PR `#442`) | `reconcile_run`, `assess_process_liveness`, `verify_round_evidence`, redacted status/signals (`observability.py`) | `test_orchestrator.py`, [`recovery_scenarios.json`](../../../tests/agent_harness/fixtures/orchestration/recovery_scenarios.json) | `VERIFIED_LOCAL_CRASH_RECOVERY` (cross-machine `NOT_VERIFIED`) |
| `H2-FBK-09` / `OD-08` | P08-A/B/C | Finite `max_rounds`, cumulative `max_wall_seconds`, optional token/cost budget fail-closed check, CAS `control_runs`/`control_rounds` | `test_orchestrator.py`, `test_p1_state.py` | `VERIFIED_BOUNDED_CORE` (live token metering `NOT_VERIFIED`) |
| `H2-GOV-01` | P08-A/B/C/E | `ready_to_merge: false`, `human_approval_required: true`, Draft PR stop preserved, post-audit integrity gates | `test_orchestrator.py`, `test_pr_review.py` | `VERIFIED_LOCAL_GATES` (GitHub Actions `OWNER_WAIVED`; `#424` P0 open) |
| `H2-FBK-10`, `H2-FBK-11`, `OD-10` | P08-D (`#443` / PR `#444`) | [`improvement.py`](../../../scripts/agent_harness/improvement.py), `improvement_experiments`, [EXPERIMENT_LOG.md](EXPERIMENT_LOG.md) | `test_improvement.py`, [`controlled_experiment_scenarios.json`](../../../tests/agent_harness/fixtures/improvement/controlled_experiment_scenarios.json) | `VERIFIED_CONTROLLED_FIXTURE` (`KEEP`/`REJECT`; live `NOT_VERIFIED`) |
| **`H2-ORC-07`**, **`H2-FBK-08` (integrated)**, **`OD-06`** | **P08-E (`#445`)** | [`overhead.py`](../../../scripts/agent_harness/overhead.py), `orchestrator.py` (`phase_timings`, `max_active_global`), `p1/state.py` (`overhead_evaluations`, `overhead_trials`), `p1/cli.py` (`overhead`) | `test_overhead.py`, [`matched_benchmark_cohort.json`](../../../tests/agent_harness/fixtures/overhead/matched_benchmark_cohort.json), `P08E-COHORT-MATCHED-V1` (`report_sha256: 6dc482fadd...`) | **`VERIFIED_CONTROLLED_FIXTURE_WIP1`** (`live_provider`, `human_review_person_min`, `tokens/cost` `NOT_VERIFIED`) |

---

## 5. Residual Gaps & Next Owner Decision

1. **Baseline Blockers Outside P08-E Scope:** Resolve `#424` (`SECRET-SCAN` FP) and `backend-go/internal/presence/rf_tracker.go` `gofmt` drift before any grade upgrade above `C` (`QUALITY_SCORE.md`).
2. **Unverified Dimensions:** Live multi-model LLM trials (`REPRESENTATIVE_TASK`), token/cost provider metering, human peer-review & merge-conflict person-time, human rubric calibration (`OD-09`), clean-worktree offline builds (`#427`), and HIL/RF/live PG+MQTT E2E remain `NOT_VERIFIED`.
3. **Owner Decision for P09:** [PATTERN_ASSESSMENT.md](../governance/PATTERN_ASSESSMENT.md) (`#448`) completes the P09 pattern and maturity evaluation (`H2-ORC-06/08`, graph portion `H2-FBK-09`, `OD-08/09`) and proposes separate conditional deferrals for advanced graph/fan-out and Level 5 Fleet (`PENDING_OWNER_APPROVAL`), retaining **`WIP=1`** as default until `#424`/`gofmt` are resolved and live human review capacity + positive net `REPRESENTATIVE_TASK` throughput over tax are empirically demonstrated.


---

## 6. P10 Independent Matched Rerun & Variability Audit (`7440b9b`, Issue `#450`)

- **P10 Rerun Receipt (`7440b9b2fc5c6822c5fab12d98d113a4cf0391b8`, 2026-11-29):** `overhead.py benchmark --repetitions 3` -> `status: VERIFIED`, `trial_count: 18`, `report_sha256: a449fd5374fbf8f3179302d52654818c2fc3bacc7aa63159b538813ab29d0eea`, `recommended_wip_limit: 1`.
- **Variability vs. P08-E (`077233fc`):**
  - Invariant counts matched identically: `VCR` `0.333333` (`3/9`) -> `0.666667` (`6/9`), `rounds` `9` -> `21`, `retries` `0` -> `12`, `context_bytes` `1122` -> `4068 B` (`+262.57%`), `escaped_defects=0`, `mandatory_safety_regressions=0`.
  - Sub-second host scheduling altered fixture wall-clock times (`seq: 13.649837s`, `orch: 22.352844s`, `+63.76%` wall; `verified_throughput_per_min`: `13.186971 -> 16.105333`, `+22.13%`), reversing the `-7.69%` fixture throughput sign from P08-E. This confirms sub-second fixture wall-clock throughput cannot be cited as production speedup.
  - `T-FW-01/02`, `T-GO-01`, `T-WEB-01` remain `UNAVAILABLE`; `P10-HOLDOUT-01/02` remain **`PRESERVED_UNTOUCHED`**; live LLM `tokens_used`, `cost_usd`, and `human_review_person_min` remain **`NOT_VERIFIED`**.
  - `overhead.py queue-demo` re-verified `WIP=1` (`parallel_admission_rejected: true`, `wip2_policy_rejected: true`).
  - See [FINAL_ACCEPTANCE_REPORT.md §4](FINAL_ACCEPTANCE_REPORT.md#4-p10-benchmark-replay-variability--calibration-assessment-ac-4--ac-5) for full P10 disposition.
