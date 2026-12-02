# Harness Documentation Context Optimization & Standardization Report (Issue #480)

> **Tier & Purpose:** **Tier 4 — Cold Context (Historical Evaluation Report)**. Summarizes deterministic structural, line, and UTF-8 byte measurements before and after Issue `#480` standardization without altering semantic rules, security gates, or pinned C/Go standard hashes.
> **Baseline `HEAD` SHA:** `3d74f74634200593b8e03e308d4cf73d4b5b08cb`
> **Live Token Consumption:** **`NOT_VERIFIED`** (no reproducible provider/tokenizer session telemetry was recorded; only deterministic UTF-8 byte, line, and file counts are reported below).

---

## 1. Classification & 4-Tier Context Layering Summary

All Harness and operator documentation is classified into 7 categories across 4 progressive-disclosure tiers (see [`docs/agent_harness/README.md`](../README.md)):

1. **Tier 1 — HOT CONTEXT:** Global Instructions ([`AGENTS.md`](../../../AGENTS.md) + Host G0 `agent_input`).
2. **Tier 2 — TASK CONTEXT:** Agent Role Instructions ([`.agents/agents/*.md`](../../../.agents/agents/harness-coordinator.md)) + **only** the Execution Workflows ([`workflows/*.md`](../workflows/harness-fast-lane.md)) required by the active route (`Tạo Issue`, `Chạy Issue`, `Nghiệm thu PR`, `Structural Refactor`).
3. **Tier 3 — SELECTIVE KNOWLEDGE:** Host-selected C/Go standard rows (`standards_policy.py`), [`coding-standards.md`](../standards/coding-standards.md), [`standards-migration.md`](../standards/standards-migration.md), domain playbooks, SX1276 4-file references, product `contracts/` & ADRs, plus active normative governance (`ADR-0005`, `provider-decision.md`, `ADVANCED_PACK.md`, `HARNESS_SPEC.md`, `HARNESS_MASTER_PLAN.md`, `PATTERN_ASSESSMENT.md`) and active verification contracts (`QUALITY_SCORE.md`, `harness-pr-review-acceptance.md`, `state/features/schema.json`).
4. **Tier 4 — COLD CONTEXT:** Human-facing docs ([`HARNESS_USER_GUIDE.md`](../HARNESS_USER_GUIDE.md), [`HARNESS_LEARNING_GUIDE.md`](../HARNESS_LEARNING_GUIDE.md), [`docs/README.md`](../../README.md), [`README.md`](../../../README.md)), historical verification reports (`FINAL_ACCEPTANCE_REPORT.md`, `OVERHEAD_EVALUATION.md`, `EXPERIMENT_LOG.md`, `agent-conformance-scenarios.md`, this report), [`archive/`](../archive/AI_TASK_START_PROTOCOL.md) (including moved `AI_TASK_START_PROTOCOL.md`), and [`references/`](../references/harness-engineering/README.md) — excluded from default Worker/Auditor prompts.

---

## 2. Deterministic Before/After Measurements (`wc -l -c`)

### 2.1 Active Agent & Workflow Surface (`HOT + TASK` Inventory)

| Metric | Baseline (`3d74f74`) | After `#480` | Delta |
|---|---:|---:|---:|
| Active Agent + Workflow files (`AGENTS.md`, `.agents/agents/*.md`, `workflows/*.md`) | `12` files | `11` files | `-1` file (`AI_TASK_START_PROTOCOL.md` archived) |
| Total Lines (`wc -l`) | `1,431` lines | `859` lines | `-572` lines (`-39.97%`) |
| Total UTF-8 Bytes (`wc -c`) | `163,974` bytes | `103,346` bytes | `-60,628` bytes (`-36.97%`) |

### 2.2 Per-Workflow `HOT + TASK` Load (Deterministic Bytes & Lines)

| Workflow Route | Files Loaded (`HOT + TASK`) | Baseline (Lines / Bytes) | After `#480` (Lines / Bytes) | Byte Delta |
|---|---|---:|---:|---:|
| **`Tạo Issue, yêu cầu: ...`** | `AGENTS.md` + `harness-issue-creator.md` + `harness-issue-creation.md` | `253` / `34,303` | `211` / `30,539` | `-3,764` (`-10.97%`) |
| **`Chạy Issue #N`** | `AGENTS.md` + `harness-coordinator.md` + `harness-fast-lane.md` + `harness-quality-gates.md` | `684` / `88,928` | `336` / `53,932` | `-34,996` (`-39.35%`) |
| **`Nghiệm thu PR #N`** | `AGENTS.md` + `harness-coordinator.md` + `harness-pr-review.md` | `251` / `41,581` | `233` / `34,677` | `-6,904` (`-16.60%`) |
| **`Structural Refactor`** | `AGENTS.md` + `harness-coordinator.md` + `harness-fast-lane.md` + `harness-quality-gates.md` | `684` / `88,928` | `336` / `53,932` | `-34,996` (`-39.35%`) |

### 2.3 Per-File Measurements (All Baseline & `#480` Files)

| File | Category / Tier | Baseline (Lines / Bytes) | After `#480` (Lines / Bytes) | Disposition & Notes |
|---|---|---:|---:|---|
| `AGENTS.md` | Global / Hot | `55` / `11,864` | `55` / `12,757` | Preserved `55 <= 120` lines, `8 <= 10` `## ` headings; added 4-tier note & `INDEX_STALE` recovery; updated archived protocol pointer |
| `.agents/agents/harness-coordinator.md` | Role / Task | `82` / `19,614` | `93` / `13,529` | Standardized 10 sections; removed verbatim SOP duplication & stale `(owner-selected)`/`PR #84` phrasing (`-6,085` B) |
| `.agents/agents/harness-issue-creator.md` | Role / Task | `70` / `9,141` | `62` / `6,949` | Standardized 10 sections; added `INDEX_STALE` recovery; deferred detailed tables/examples to SOP (`-2,192` B) |
| `.agents/agents/worker.md` | Role / Task | `24` / `2,092` | `59` / `4,295` | Standardized 10 sections; removed `Codex pilot` label; added Go invariants alongside C invariants |
| `.agents/agents/auditor.md` | Role / Task | `32` / `3,375` | `64` / `5,122` | Standardized 10 sections; removed `Antigravity (agy) pilot` label; explicit 6-dim rubric & ACL contract |
| `docs/agent_harness/workflows/harness-fast-lane.md` | Workflow / Task | `158` / `25,458` | `98` / `14,695` | Standardized 10 sections; moved human setup redundancy to `HARNESS_USER_GUIDE.md`; added `INDEX_STALE` recovery (`-10,763` B) |
| `docs/agent_harness/workflows/harness-issue-creation.md` | Workflow / Task | `128` / `13,298` | `94` / `10,833` | Standardized 10 sections; added `INDEX_STALE` recovery (`-2,465` B) |
| `docs/agent_harness/workflows/harness-quality-gates.md` | Workflow / Task | `389` / `31,992` | `90` / `12,951` | Standardized 10 sections; condensed historical `#88` raw log dump to provenance note; clarified legacy guard paths (`-19,041` B) |
| `docs/agent_harness/workflows/harness-pr-review.md` | Workflow / Task | `114` / `10,103` | `85` / `8,391` | Standardized 10 sections; fixed stale `TDMA MAC` risk row -> `ADR-0004 radio MAC` (`-1,712` B) |
| `docs/agent_harness/workflows/harness-onboarding.md` | Workflow / Task | `154` / `18,313` | `82` / `8,906` | Standardized 10 sections; linked `HARNESS_USER_GUIDE.md` while keeping all pin/cache/CodeGraph/Docker contracts (`-9,407` B) |
| `docs/agent_harness/workflows/harness-mcp-onboarding.md` | Workflow / Task | `81` / `5,626` | `77` / `4,918` | Standardized 10 sections; removed stale `Draft PR #84` phrasing (`-708` B) |
| `docs/agent_harness/archive/AI_TASK_START_PROTOCOL.md` | Archive / Cold | `144` / `13,098` *(was `workflows/`)* | `144` / `13,098` | **Byte-preserved** (`git mv` from `workflows/`); zero mandatory runtime dependencies |
| `docs/agent_harness/README.md` | Index / Selective-Cold | `55` / `10,225` | `64` / `12,353` | Encoded 7-category & 4-tier progressive disclosure ledger |
| `docs/agent_harness/HARNESS_USER_GUIDE.md` | Human / Cold | `—` (NEW) | `138` / `12,148` | Dedicated human operator guide (install, CodeGraph, Codex/AGY, 3 routes, recovery, troubleshooting) |
| `docs/agent_harness/HARNESS_LEARNING_GUIDE.md` | Human / Cold | `145` / `11,943` | `146` / `12,602` | Updated baseline SHA/PR note, archived protocol pointer, and `HARNESS_USER_GUIDE.md` link |
| `docs/agent_harness/standards/coding-standards.md` | Standard / Selective | `23` / `3,056` | `23` / `3,140` | Fixed `task-breakdown-readiness.md` link & `scope.py` enforcement note |
| `docs/agent_harness/standards/standards-migration.md` | Standard / Selective | `91` / `13,436` | `91` / `13,436` | Unchanged; canonical crosswalk verified |
| `docs/README.md` | Human / Cold | `18` / `3,582` | `18` / `3,757` | Linked `HARNESS_USER_GUIDE.md` |
| `README.md` | Human / Cold | `51` / `6,170` | `51` / `6,234` | Linked `HARNESS_USER_GUIDE.md` in Repository map only (product architecture text untouched) |
| `.agents/skills/README.md` | Policy / Selective | `9` / `862` | `9` / `862` | Untouched (read-only) |

---

## 3. Duplication & Inconsistency Disposition

- **Archived Draft Protocol:** Moved `AI_TASK_START_PROTOCOL.md` (`1.0.0-DRAFT`, `13,098` bytes) from `workflows/` to `archive/AI_TASK_START_PROTOCOL.md` preserving exact bytes; verified zero mandatory runtime dependencies (`observability.py:1025` & `test_observability.py:59` guard copies with `if src_file.is_file():`).
- **Eliminated Stale Terms:** Removed `Codex pilot` (`worker.md`), `Antigravity (agy) pilot` (`auditor.md`), `(owner-selected)` & `PR #84` pilot references (`harness-coordinator.md`, `harness-mcp-onboarding.md`), `TDMA MAC` risk label (`harness-pr-review.md`), `.github/copilot-instructions.md`/`.github/instructions/` active framing (`harness-quality-gates.md`, retained only as defensive-guard explanation), and stale `34fcdbf` baseline (`HARNESS_LEARNING_GUIDE.md`).
- **Separated Human vs Agent Context:** Extracted user-oriented setup/troubleshooting walkthrough into Tier 4 [`HARNESS_USER_GUIDE.md`](../HARNESS_USER_GUIDE.md) and linked it from `README.md`, `docs/README.md`, `docs/agent_harness/README.md`, and `workflows/harness-onboarding.md`.
- **Standardized CodeGraph `INDEX_STALE` Self-Recovery:** Encoded consistent `codegraph sync` (strictly `.codegraph/` cache) -> revalidate `READY` -> fail-closed `BLOCKED_CODEGRAPH` semantics across `AGENTS.md`, `harness-coordinator.md`, `harness-issue-creator.md`, `harness-issue-creation.md`, `harness-fast-lane.md`, `HARNESS_USER_GUIDE.md`, and conformance tests in `test_issue_creation.py`.

---

## 4. Behavior & Gate Preservation Verification

- **Pinned Normative Standards Preserved:** `C_CODING_STANDARD_V2.md` (`112` rules, SHA-256 `23e1daf7225522ae6619ce051fdff048fc3c6c01910e566d0251bc11df711609`) and `GO_BACKEND_ENGINEERING_STANDARD_V2.md` (`156` rules, SHA-256 `4d961a22ec6d2f5b8147c284972370324092c6c1124bbace933fc969dccd969d`) untouched.
- **Deterministic Offline Verification (executed on isolated worktree branch `docs/480-standardize-harness-docs`):**
  - `python3 -m unittest discover -s tests/agent_harness -v` (includes 10-section standardization checks, link validation, `INDEX_STALE` conformance, `test_agent_context.py`, `test_layout_consolidation.py`)
  - `python3 scripts/verify_structure.py`
  - `python3 scripts/agent_harness/agent_context.py --repo . --allowed-path docs/agent_harness/README.md`
  - `python3 scripts/agent_harness/check.py --repo . --base 3d74f74634200593b8e03e308d4cf73d4b5b08cb --profile software --verify-frozen <frozen_checks.json> --evidence-dir <host-evidence-outside-candidate>` (includes `quality_gates.py` + `dependency_checks.py`)
  - `python3 scripts/harness_doctor.py --profile core --repo . --json`
- **Explicit Limits:** Live token consumption, live GitHub Issue creation, and cross-provider E2E runtime latency remain **`NOT_VERIFIED`**.
