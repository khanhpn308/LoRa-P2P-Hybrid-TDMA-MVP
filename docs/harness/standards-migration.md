# Standards Unification & Placement Migration Crosswalk (Issue #453)

> **Status:** Active disposition & migration ledger for Issue `#453` (post-`#452` layout at `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3`).
> **Sole Active Canonical Standards:** [`docs/standards/firmware/C_CODING_STANDARD_V2.md`](../standards/firmware/C_CODING_STANDARD_V2.md) (`112` rules: `CPL-001..008` + `104` existing V2 rules + `§0.1` structural refactoring obligations) and [`docs/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md`](../standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md) (`156` rules: `GPL-001..008` + `148` existing V2 rules + `§0.1` structural refactoring obligations).
> **Consolidated Structural Workflow:** [`harness-coordinator.md`](../../.agents/agents/harness-coordinator.md) and [`harness-fast-lane.md`](harness-fast-lane.md).

---

## 1. Purpose, Removed Redundant Files & Immutable Provenance

Issue `#453` eliminates duplicate coding/structural standards, redundant refactoring agents, and superseded CCARS/GOCARS runbooks so there is **exactly one canonical active standard per language** and **one unified Coordinator/SOP workflow**:

- **Ordinary implementation (`Chạy Issue #N`):** Host selector (`scripts/agent_harness/verification/standards_policy.py`) automatically includes `CPL-001..008` for C (`firmware/`) or `GPL-001..008` for Go (`backend-go/`) alongside scoped technical rules—including previously unrecognized generic component/package paths. Requires a compact pre-edit placement decision (`CPL-007` / `GPL-007`), recomputes on final diff, and is reviewed by `Fresh-Independent-Auditor`. CodeGraph remains **optional** (`AGENTS.md §5`).
- **Behavior-preserving structural refactoring (`Refactor lại codebase này.` / `Chạy CCARS Refactor Issue #N` / `Refactor backend #N`):** Handled directly by `harness-coordinator` under `C_CODING_STANDARD_V2.md §0.1`, `GO_BACKEND_ENGINEERING_STANDARD_V2.md §0.1`, and `harness-fast-lane.md`, preserving mandatory CodeGraph discovery, impact analysis, and post-patch refresh (`BLOCKED_CODEGRAPH`/`DEFER`) without imposing full-codebase graph audits on routine new features.
- **No archival copies; Git history preserves source:** All existing active C V2 (`104`) and Go V2 (`148`) Rule IDs remain intact byte-for-byte. Non-normative zero-rule relocation pointers in `docs/development/{firmware/C_CODING_STANDARD_V2.md,backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md,coding-standards.md}` remain solely for outside-scope historical links (`docs/adr/README.md`, `docs/requirements/requirements.md`) per `#452`.

### Removed Redundant Files & Immutable Git Source Revisions

| Removed Path (deleted in `#453`) | Role Before Removal | Immutable Recovery Reference |
|---|---|---|
| `docs/standards/firmware/c-clean-code-refactoring-standard.md` | Standalone CCARS v1.4 standard (`REF-001..011`, `CG-01..08`) | `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3` (upstream CCARS baseline `18d9eedd2b2cdc5a0b8ad2f886e491c587126a3b`) |
| `docs/standards/backend-go/GOCARS.md` | Standalone GOCARS v2.0 standard (`52` active + `34` retired IDs) | `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3` (upstream Go V1 baseline `da566695a92bd54ee9226141c2340cfe6e67b399`) |
| `.agents/agents/c-structural-refactor.md` | Redundant C refactor coordinator agent | `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3` |
| `.agents/agents/gocars-refactor/agent.md` | Redundant Go refactor coordinator agent (`CG-001..010`) | `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3` |
| `docs/harness/ccars-graph-first-adoption.md` | Superseded CCARS adoption runbook | `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3` |
| `docs/harness/gocars-agy-workflow.md` | Superseded GOCARS AGY workflow runbook | `214d85f0ab2d3eeae9c1e6d827f99c8e0993cbb3` |

---

## 2. ID-Level Disposition & Crosswalk

Disposition categories: `MERGED` (unified into canonical `CPL-*`/`GPL-*` Host rules), `RETAINED` (`WORKFLOW_ONLY` migrated into canonical `§0.1` + Coordinator/SOPs), `DUPLICATE` (covered by existing V2 rule), `RETIRED_RESERVED` (never reused/rejected by Host), `CONFLICT` (historical TDMA wording superseded by ADR-0004).

### 2.1 C / ESP-IDF Directives (Retired CCARS v1.4 + `c-structural-refactor` -> Unified C V2 & Coordinator)

| Source ID(s) | Disposition | Canonical / Target Home | Notes & Safety / Scope Boundary |
|---|---|---|---|
| `REF-001` | `MERGED` | `CPL-001` (+ `DEP-FW-005`) | `main/` limited to `main.c`, `CMakeLists.txt`, entrypoint configs; `app_main()` bootstrap only. |
| `REF-002` | `MERGED` | `CPL-002`, `CPL-003` | Three-tier layout (`main/`, `firmware/<app>/components/`, `firmware/components/`) + multi-file component cohesion (no 1-file=1-component dogma). |
| `REF-003` | `MERGED` | `CPL-004` | Single clear owner for function, type, mutable state, and radio/SPI/IRQ/RTOS context under ADR-0004. |
| `REF-004` | `MERGED` | `CPL-005` | Public headers in `include/`, private implementation in `src/` or component root with `static` helpers; reinforces `C-003/004/015`, `ARCH-007`. |
| `REF-005` | `MERGED` | `CPL-006` (+ `DEP-FW-001..003`) | Acyclic 3-tier dependency direction (no shared->app, cross-app, or component->`main/`); accurate `REQUIRES`/`PRIV_REQUIRES` (`C-006`). |
| `REF-007` | `MERGED` / `WORKFLOW_ONLY` | `CPL-003` + C V2 `§0.1` | Arbitrary LOC splits forbidden in `CPL-003`; complexity triggers stay non-blocking review heuristics in C V2 `§0.1`. |
| `REF-006`, `REF-008`, `REF-009`, `REF-010` | `RETAINED` (`WORKFLOW_ONLY`) | C V2 `§0.1` + `harness-coordinator.md` | Refactor behavior preservation, incremental move separation, before/after delta reporting, no baseline re-certification. Ordinary work uses `CPL-007/008`, `ARCH-004`, `GOV-007`, `C-019`. |
| `REF-011`, `CG-01..CG-08` | `RETAINED` (`WORKFLOW_ONLY`) | C V2 `§0.1` + `harness-coordinator.md` + `harness-fast-lane.md` | Mandatory CodeGraph preflight/impact/refresh (`BLOCKED_CODEGRAPH` on unavailable graph, no bulk-read fallback) applies **only** to structural refactoring; NOT imposed on routine new features and NOT registered in Host C/Go selector. |
| `ARCH-001..003`, `TDMA-001..010` | `CONFLICT` | C V2 §§6, 10 (retained IDs) | Historical Hybrid TDMA / `tdma_common` wording conflicts with ADR-0004 Pure CAD/CSMA-CA + Gateway Continuous RX 24/7 (Owner `#273`). IDs and non-TDMA safety constraints preserved; do not revive TDMA. |

### 2.2 Go Backend Directives (Retired GOCARS v2.0 + `gocars-refactor` -> Unified Go V2 & Coordinator)

| Source ID(s) | Disposition | Canonical / Target Home | Notes & Safety / Scope Boundary |
|---|---|---|---|
| `GO-ARCH-001`, `GO-BE-002`, `GO-BE-003` | `MERGED` | `GPL-001` (+ `DEP-GO-001`, `DEP-GO-002`) | Minimal `cmd/server/main.go` (`func main()` only, no business/SQL/MQTT logic); `internal/` must not import `cmd/`. Staged `GO-BE-002` AST CI activation remains separate. |
| `GO-BE-004`, `GO-BE-005`, `GO-BE-006`, `GO-BE-008`, `GO-BE-009` | `MERGED` | `GPL-002` | Composition/lifecycle near executable (`internal/app` when appropriate), config in `internal/config`, no relocated God Function; preserves `AR-001`, `AR-002`. |
| `GO-ARCH-002`, `GO-ARCH-003`, `GO-ARCH-010`, `GO-HTTP-001`, `GO-HTTP-003`, `GO-DB-001`, `GO-MQTT-001` | `MERGED` | `GPL-003` (+ `DEP-GO-003`, `DEP-GO-004`) | Single domain owner per invariant; transport in HTTP/MQTT adapters; SQL/transactions in `internal/storage` or approved persistence owner; reinforces `AR-004`, `AR-007`, `CT-001`, `MQ-012`. |
| `GO-ARCH-004`, `GO-ARCH-011`, `GO-LORA-001`, `GO-LORA-003` | `MERGED` | `GPL-004` (+ `DEP-GO-005`, `DEP-GO-006`) | Modular Monolith preserved, no import cycles or global indirection, ADR-0004 Gateway-owns-RF boundary; reinforces `AR-005`, `AR-008`, `DB-001`, `SE-005`. |
| `GO-ARCH-006`, `GO-SRC-001` | `MERGED` | `GPL-005` | Prefer cohesive existing package and responsibility-named files with colocated `*_test.go` before new packages. |
| `GO-ARCH-009` | `DUPLICATE` / `MERGED` | `GPL-005` + `GGS-003` + `GB-008` | Prohibits `utils`/`common`/`helpers`/`manager` dumping-ground packages. |
| `GO-ARCH-005`, `GO-ARCH-012`, `GO-SRC-003`, `GO-API-006`, `GO-API-012` | `MERGED` | `GPL-006` | Private helpers/types/state next to single owner behind narrow public APIs (consumer-owned interface only when justified); reinforces `GGS-009`, `GB-006`. |
| `GO-SRC-002` | `DUPLICATE` | `GGS-001` / `GO-001` | `gofmt` on touched files. |
| `GO-AGT-001..011`, `CG-001..010` | `RETAINED` (`WORKFLOW_ONLY`) | Go V2 `§0.1` + `harness-coordinator.md` + `harness-fast-lane.md` | `AUDIT_ONLY`/`PLAN_ONLY`/`REFACTOR`/`VERIFY`, R0–R3 risk tiers, mandatory CodeGraph for cleanup; NOT imposed on routine new features and NOT registered in Host C/Go selector. |
| `GO-ARCH-007`, `GO-ARCH-008`, `GO-SRC-004..010`, `GO-API-001/002/005/007` | `RETAINED` (`WORKFLOW_ONLY`) | Go V2 `§0.1` | Refactor equivalence, dead-code caller proof, build-tag preservation; ordinary pre-edit placement decision & no-arbitrary-LOC guard captured in `GPL-007`, `GPL-008`. |
| `34` retired GOCARS v1.1 IDs (`GO-API-003/004/008..011`, `GO-SAFE-001..010`, `GO-BE-001/007`, `GO-HTTP-002/004..006`, `GO-DB-002..006`, `GO-MQTT-002..005`, `GO-LORA-002/004/005`) | `RETIRED_RESERVED` | `standards_policy.py` (rejected) | Reserved; never reused and always rejected by Host selector (`standards_policy.py`). |
| `SC-001..008` | `CONFLICT` | Go V2 §2.6 (retained IDs) | Historical TDMA scheduler planning rules conflict with ADR-0004; Backend MUST_NOT time RF slots or restore TDMA (`AGENTS.md §3`, `GPL-004`). |

---

## 3. Deterministic vs. Semantic / Auditor Checks

Automated Host checks and semantic review are reported separately; never claim semantic placement checks are automated:

| Check Surface | Deterministic / Automated (`dependency_checks.py` / `standards_policy.py` / `scope.py`) | Semantic / Auditor & Human Review (`Fresh-Independent-Auditor` / Owner) |
|---|---|---|
| **Pre-edit rule routing** | Host selects `CPL-001..008` / `GPL-001..008` + technical rules before edits; recomputes on full diff (`verify_selection`); rejects unknown/retired IDs and stale hashes. | Verifies `PLACEMENT_DECISION` searched existing owners first, avoided duplication, and matches Issue AC. |
| **Entrypoint isolation** | `DEP-FW-005` rejects non-`main.c` `.c`/`.cpp` files in `firmware/<app>/main/`; `DEP-GO-002` rejects direct transport/SQL imports in `backend-go/cmd/server/main.go`. | Reviews `main.c` (`app_main()`) and `cmd/server/main.go` (`func main()`) for embedded subsystem algorithms (`CPL-001`, `GPL-001`) or relocated God Functions (`GPL-002`). |
| **Component / package boundaries** | `DEP-FW-001..003` rejects shared->app, cross-app, component->`main/`, and component cycles; `DEP-GO-001/003/004/005` rejects `internal->cmd`, `domain->adapter/http`, `storage->transport`, and Go import cycles. | Reviews semantic ownership (`firmware/<app>/components/` vs `firmware/components/`; domain vs adapter vs `utils`/`common` dumping grounds), `include/` vs `src/` (`static`) visibility, narrow interfaces, and ADR-0004 boundaries (`CPL-002..008`, `GPL-003..008`). |
| **Scope & compatibility** | `scope.py` + `quality_gates.py` fail closed on edits outside `Target Directories` and on unverified/stale receipts. | Reviews API/ABI, contract compatibility, and technical owner sign-off (RF/ISR/SPI/crypto/schemas). |

---

## 4. Worked Ordinary Feature Flows (Illustrative)

*Note: Paths like `node_battery_mon` or `internal/devicehealth` below are illustrative examples of generic feature tasks, not claims of existing product code.*

1. **Ordinary C Feature (`firmware/sensor_node/components/node_battery_mon/`):**
   - **G0 & Pre-edit Selection:** Host runs `agent_context.py` + `select_rules(..., allowed_paths=["firmware/sensor_node/components/node_battery_mon/"])` -> selects `CPL-001..008` + `GOV`, `C`, `MEM`, `ERR`, `ARCH`, `RTOS`, `QA` baseline (zero Go rules).
   - **Placement Decision (`CPL-007`):** Search existing owners (`firmware/components/` vs `firmware/sensor_node/components/`); choose app-specific component `firmware/sensor_node/components/node_battery_mon/` (`include/node_battery_mon.h`, `src/node_battery_mon.c`, `CMakeLists.txt` with `PRIV_REQUIRES`, colocated unit test if scoped); state single owner, `static` internal helpers, and `main.c` bootstrap-only wiring (if `main.c` is in allowed paths).
   - **Diff Reselect & Audit:** If implementation adds `esp_timer` or ADC DMA, final `select_rules` pulls `C-018`/`RTOS-004..005` or `MEM-008` before `Fresh-Independent-Auditor` reviews diff + `dependency_checks.py` + `quality_gates.py`.
2. **Ordinary Go Feature (`backend-go/internal/devicehealth/`):**
   - **G0 & Pre-edit Selection:** Host runs `select_rules(..., allowed_paths=["backend-go/internal/devicehealth/service.go", "backend-go/internal/devicehealth/service_test.go"])` -> selects `GPL-001..008` + `GGS`, `GB`, `GO`, `QG`, `AI`, `TS-001` (zero C rules, zero `DB`/`MQ`/`SC` unless actually used).
   - **Placement Decision (`GPL-007`):** Search `backend-go/internal/` owners first; place feature business logic in `internal/devicehealth/health.go` + `health_test.go`, narrow exported API, no `utils/` package, no `net/http` or SQL driver imports in domain logic; request scope amendment if `cmd/server/main.go` or `internal/app` wiring is not yet in allowlist.
   - **Diff Reselect & Audit:** Final `select_rules` + `dependency_checks.py --domain backend-go` + `quality_gates.py` feed `Fresh-Independent-Auditor`, which checks `GPL-001..008` and technical rules against the frozen diff.
