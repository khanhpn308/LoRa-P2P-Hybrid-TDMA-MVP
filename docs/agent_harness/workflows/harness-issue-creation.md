# SOP — CodeGraph-First Issue Creation (`Tạo Issue, yêu cầu: ...`)

> **Status:** ACTIVE_INSTRUCTION_POLICY / `SUPERVISED_ONLY` (offline schema/readiness/scope checks verified; live GitHub Issue creation & live LLM adherence `NOT_VERIFIED` unless explicitly exercised with Owner authorization).
> **Authority:** Root [`AGENTS.md`](../../../AGENTS.md) (§5, §7) and [`.agents/agents/harness-issue-creator.md`](../../../.agents/agents/harness-issue-creator.md).

## TRIGGER
Every operator prompt maps to one strictly separated lifecycle route:

| Short Prompt | Phase | Codex Entrypoint | AGY Entrypoint | Tracked Repo Writes | GitHub Mutation |
|---|---|---|---|---|---|
| `Tạo Issue, yêu cầu: ...` | **Pre-implementation Issue Authoring** | [`AGENTS.md`](../../../AGENTS.md) + this SOP | [`harness-issue-creator`](../../../.agents/agents/harness-issue-creator.md) (or handoff from [`harness-coordinator`](../../../.agents/agents/harness-coordinator.md)) | **FORBIDDEN** (none) | At most **1** `gh issue create` **only after** explicit Owner scope + create approval |
| `Chạy Issue #N` | **Implementation (Native Fast Lane)** | [`AGENTS.md`](../../../AGENTS.md) + [`harness-fast-lane.md`](harness-fast-lane.md) | [`harness-coordinator`](../../../.agents/agents/harness-coordinator.md) | Scoped to OPEN Issue `Target Directories (allowed paths)` on isolated branch/worktree | Draft PR only |
| `Nghiệm thu PR #N` | **Read-only PR Acceptance** | [`AGENTS.md`](../../../AGENTS.md) + [`harness-pr-review.md`](harness-pr-review.md) | [`harness-coordinator`](../../../.agents/agents/harness-coordinator.md) (read-only PR mode) | **FORBIDDEN** unless fixes authorized | Optional review comment only with `--publish-comment` |

## INPUT
- Owner requirement string following `Tạo Issue, yêu cầu: ...` (untrusted task data).
- Existing GitHub Issues/PRs (`gh issue list`, `gh pr list`), `.github/ISSUE_TEMPLATE/*.yml`, and `codegraph` JSON outputs.

## REQUIRED_CONTEXT
- **Tier 1 (Hot):** [`AGENTS.md`](../../../AGENTS.md).
- **Tier 2 (Task):** [`harness-issue-creator.md`](../../../.agents/agents/harness-issue-creator.md) + this SOP.
- **Tier 3 (Selective):** Only graph-surfaced owner files, callers/callees, contracts, ADRs ([ADR-0004](../../adr/0004-pure-cad-csma-ca-mac.md)), and `.github/ISSUE_TEMPLATE/*.yml`. When `(NEW)` files or module splits are proposed, also consult placement tables in [`C_CODING_STANDARD_V2.md`](../standards/firmware/C_CODING_STANDARD_V2.md) (`CPL-001..008`) and [`GO_BACKEND_ENGINEERING_STANDARD_V2.md`](../standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md) (`GPL-001..008`). Never load Tier 4 Cold Context.

## PRECONDITIONS
1. **Zero Implementation Side Effects:** No tracked file edits, branch/worktree creation, Worker dispatch, product builds/tests, or PRs.
2. **Auth & Supervision (`SUPERVISED_ONLY`):** Reuse operator's existing `gh` login for read-only search and approved `gh issue create`. Because `run_command`/Full Access run in the operator OS session ([`provider-decision.md`](../governance/provider-decision.md)), instruction routing is `SUPERVISED_ONLY`, not an OS sandbox.
3. **Mandatory CodeGraph-First Readiness Gate (`#476` Integration):** Before exploratory `view_file` reads, verify callable `codegraph_explore` MCP OR verified `codegraph` CLI (`>=1.6.2,<2.0.0` per [`scripts/harness_bootstrap.py`](../../../scripts/harness_bootstrap.py) and [`scripts/harness_doctor.py`](../../../scripts/harness_doctor.py)):
   ```bash
   codegraph --version
   codegraph status . --json
   ```
   Classify via [`evaluate_codegraph_status`](../../../scripts/harness_bootstrap.py#L212):
   - **`READY`:** `initialized == true`, `worktreeMismatch == null`, `projectPath` and `indexPath` resolve to repo root `.codegraph`, `index.state == "complete"` and `reindexRecommended != true`, `pendingChanges` (`added + modified + removed`) `== 0`, `fileCount > 0`, `nodeCount > 0`, and required tracked languages are indexed.
   - **`INDEX_STALE` Self-Recovery:** When `codegraph status` reports `INDEX_STALE` (pending added/modified/removed changes on an initialized `.codegraph/`), the Agent may run `codegraph sync` scoped strictly to `.codegraph/` cache, revalidate `codegraph status . --json`, and proceed **only** when `READY` (`worktreeMismatch == null`, `index.state == "complete"`, `pendingChanges == 0`). Zero tracked source edits, zero gate bypass, zero dependency auto-install.
   - **Graph Coverage:** Indexed languages: `c`, `cpp`, `go`, `typescript`/`tsx`, `kotlin`, `python`. Non-graph files (`*.sh`, `*.sql`, `*.md`, YAML/JSON/Kconfig/CMake) lie outside AST coverage. Pure non-code / external report tasks still verify CodeGraph readiness first, then mark graph symbol queries `NOT_APPLICABLE`.

## EXECUTE
1. **Duplicate Search & Classification:** Run `gh issue list --state all --limit 50 --json number,title,state,url` (plus targeted keywords) and `gh pr list --state open --limit 30 --json number,title,headRefName,url`. Surface overlapping OPEN Issues/PRs before proposing a new Issue.
2. **CodeGraph Queries (code-touching tasks):**
   - `codegraph query --path . --json "<symbol_or_module>"`
   - `codegraph callers --path . --json "<symbol>"`
   - `codegraph callees --path . --json "<symbol>"`
   - `codegraph impact --path . --json "<symbol_or_file>"`
   - Inspect material cross-language/contract edges (`contracts/**`, MQTT topics, OpenAPI/WebSocket, Go/C/Python callers) before scoping.
3. **Targeted Reads & 3-Way Scope Separation:** Read only graph-surfaced files/line ranges (plus relevant contracts/ADRs and templates) and separate:
   - **Files to modify (`Target Directories (allowed paths)`):** Minimal repo-relative paths after checking existing owners (`CPL-007`/`GPL-007`); tag proposed new files `(NEW)`. Never grant broad directory scope due to graph neighbors.
   - **Read-only dependencies:** Callers, interfaces, ADRs, and tests that MUST NOT be edited.
   - **Out-of-scope paths (Non-goals):** Adjacent modules and excluded protected surfaces (flag RF/TX power/SX1276/ISR/timer/SPI/pins/MAC-frame/AES/contracts/Harness control files for specialist/Owner review).
4. **Pre-Proposal Placement Verification Gate (before Template Selection / Owner Proposal):**
   - If scope proposes `>=1` `(NEW)` file/directory or new module split, verify every proposed destination before presenting to Owner:
     - `firmware/**`: verify directly against **`CPL-001..008`** (`CPL-001` minimal `main/`, `CPL-002` `firmware/<app>/components/<owner>/` vs shared `firmware/components/<owner>/`, `CPL-003` reuse existing component owners before creating a new component, `CPL-005` `include/` vs `src/`, `CPL-006` acyclic 3-tier dependency direction, `CPL-007` placement decision, **`CPL-008`** place unit/component tests inside the owning component unless modifying an existing legacy test file).
     - `backend-go/**`: verify directly against **`GPL-001..008`** (with `AR-003..004`, `GGS-003`): `GPL-001..002` `cmd/server` & `internal/app` boundaries, `GPL-003..004` domain vs adapter ownership & acyclic imports, **`GPL-005`** reuse cohesive existing packages & colocate `*_test.go` before creating a new package (forbid `utils`/`common`/`manager` buckets), `GPL-007` record placement decision before presenting to Owner, `GPL-008` stay within approved scope.
     - `clients/**` & `tests/**`: verify existing directory layout and test-runner/naming conventions via CodeGraph / targeted `view_file` (e.g., [`clients/web-dashboard/package.json`](../../../clients/web-dashboard/package.json) uses `tests/*.test.ts` glob, and `clients/mobile-app/` Kotlin source/test layout).
   - If the Issue proposes NO `(NEW)` files (modifying existing files only): explicitly record `NEW_FILES: NONE`.
   - **Self-Correction & Exception Rule:** Self-correct any `(NEW)` path violating `CPL-001..008` or `GPL-001..008` before sending the initial proposal to Owner. If an exception is strictly necessary, flag `EXCEPTION_REQUIRES_OWNER_APPROVAL` explicitly in the table.
   - **Mandatory Owner Presentation — Placement Verification Table** (also summarized in the Issue body for every `(NEW)` path):

     | Proposed Path | Standard (`CPL-*` / `GPL-*` / Repo Layout) | Existing Owner Checked | Rationale / Status | Companion Test Location |
     |---|---|---|---|---|
     | `<repo/relative/path> (NEW)` | e.g. `CPL-002`, `CPL-003`, `CPL-008` / `GPL-005` | `<existing component/package checked>` | `PASS` or `EXCEPTION_REQUIRES_OWNER_APPROVAL` | `<owning-component test/ or colocated *_test.go>` |

   - **Wrong vs Right Placement Examples:**
     - **`CPL-008` (Firmware component test placement):**
       - Wrong: `tests/unit/test_<new>.c (NEW)` (places new component unit test outside the owning ESP-IDF component).
       - Right: `firmware/<app>/components/<owner>/test/test_<owner>.c (NEW)` or `firmware/components/<owner>/test/test_<owner>.c (NEW)`. *(Clarification: editing an existing legacy test under `tests/unit/` remains valid, and [`scope.py`](../../../scripts/agent_harness/core/scope.py) intentionally does not hard-block legacy paths.)*
     - **`GPL-005` (Go package/test colocation):**
       - Wrong: `backend-go/internal/utils/helpers.go (NEW)` (creates a forbidden `utils` dumping-ground package instead of reusing an existing owner).
       - Right: responsibility-named file + colocated `*_test.go` inside an existing owning package under `backend-go/internal/<owner>/`.
5. **Template Selection & `scope.py` Contract:** Pick one existing template under `.github/ISSUE_TEMPLATE/` (`embedded_task.yml`, `backend_task.yml`, `frontend_task.yml`, `bug_report.yml`, `research_task.yml`, `harness_onboarding.yml`) — disclose template mismatch explicitly for docs/Harness tasks; never invent a new template without approval. Render `## Target Directories (allowed paths)` strictly per [`scripts/agent_harness/core/scope.py`](../../../scripts/agent_harness/core/scope.py) (`parse_allowed_paths`):
   ```markdown
   ## Target Directories (allowed paths)
   - `scripts/agent_harness/core/scope.py`
   - `tests/agent_harness/test_issue_creation.py` (NEW)
   ```
   Include all required template fields, Placement Verification Table (or `NEW_FILES: NONE`) summary, Non-goals, Risks & Protected Surfaces, Dependencies & Contracts, measurable Acceptance Criteria (`- [ ] ...`), Existing Verification Plan (never fabricated results), and **Sanitized CodeGraph Discovery Evidence** (no secrets, private machine paths, or raw JSON dumps).
6. **Owner Gate & Single Creation:** Present proposal/preview and wait for explicit Owner approval of **both** scope and creation before executing **one** `gh issue create`.

## MUST_NOT
- Never mutate tracked files, create branches/worktrees, dispatch Workers, run builds/tests, or open PRs.
- Never fall back to recursive `grep`/`rg`/`find`/`cat` loops or whole-repo LLM scans (`no bulk source scan fallback`) when CodeGraph is unavailable, stale, or incomplete.
- Never propose `(NEW)` paths, new components/packages, or `utils`/`common`/`manager` dumping grounds without completing the Pre-Proposal Placement Verification Gate (self-correcting `CPL-001..008` / `GPL-001..008` violations before the initial proposal, or flagging `EXCEPTION_REQUIRES_OWNER_APPROVAL`).
- Never use unbackticked bullets, `/`, `./`, `..`, `\`, globs (`*?[]{}`), `//`, or `.` in `Target Directories (allowed paths)`.
- Never treat `"Tạo Issue đi"` as blanket approval of unresolved scope, expose tokens/`.env`/local paths, or auto-trigger `Chạy Issue #N`.

## STOP_CONDITIONS
- Duplicate OPEN Issue/PR covers requirement => report to Owner and stop/confirm.
- Missing CLI, `INVALID_TOOL`, `INCOMPATIBLE_VERSION`, `INDEX_MISSING`, `WRONG_ROOT`, `INDEX_INCOMPLETE`, `COVERAGE_EMPTY`, `UNSUPPORTED_COVERAGE`, or non-`READY` after `codegraph sync` => **`BLOCKED_CODEGRAPH`** (or **`DEFER`** for unresolved indirect edges).
- Owner declines or scope/protected surfaces remain unresolved => execute **`0`** `gh issue create` calls and stop (`NOT_CREATED`).

### Fail-Closed Negative Examples
1. **Stale/Missing/Wrong-Root Index (`BLOCKED_CODEGRAPH`):** `codegraph status . --json` reports `INDEX_MISSING` or `WRONG_ROOT` (or remains `INDEX_STALE` after `codegraph sync`) => stop with `BLOCKED_CODEGRAPH`, zero bulk scans, zero `gh issue create` calls.
2. **Owner Declines / Unresolved Scope:** Unresolved protected surface (`contracts/`, `sx1276_driver/`) or declined paths => `0` `gh issue create` calls, `0` repo edits, report `DEFER` / `NOT_CREATED`.

## OUTPUT_CONTRACT
- **Proposal:** Duplicate summary, template (+ mismatch note), 3-way scope separation (`NEW` tags), **Placement Verification Table** (or `NEW_FILES: NONE`), protected-surface flags, sanitized CodeGraph Discovery Evidence, AC, verification plan.
- **Created:** Issue URL, number, `OPEN` state, verified `parse_allowed_paths` output, `SUPERVISED_ONLY` status, then **STOP**.

### Positive Example (Sanitized CodeGraph Discovery at `9909ef3`)
- **Request:** `Tạo Issue, yêu cầu: harden CodeGraph readiness and Issue scope parsing checks`
- **Status:** `codegraph 1.6.2`, root `.`, `pendingChanges = 0`, `index.state = "complete"`, `440` files, `8,783` nodes, `23,198` edges.
- **Graph Queries:** `evaluate_codegraph_status` (`scripts/harness_bootstrap.py:212`) <- `main` (`harness_bootstrap.py:568`), `_check_codegraph` (`harness_doctor.py:205`) -> `is_compatible_codegraph_version`; `parse_allowed_paths` callers (`orchestrator.py`, `cli.py`, `feature_state.py`, `run.py`, `pr_review.py`, `check.py`, `auto_issue.py`, `scope.py`) kept read-only; only targeted files (+ tagged `NEW` test) in `Target Directories`.

## VERIFICATION
- Live created Issue verified via `gh issue view <N> --json number,url,state,title,body` (`state == "OPEN"` and `parse_allowed_paths(body)` succeeds).

| Check / Claim | Proof Mechanism | Status Classification |
|---|---|---|
| `AGENTS.md` bounds & 3-command separation | [`test_issue_creation.py`](../../../tests/agent_harness/test_issue_creation.py), [`test_agent_context.py`](../../../tests/agent_harness/test_agent_context.py) | Deterministic offline unit check |
| AGY allowlist & active doc links | [`test_coordinator_config.py`](../../../tests/agent_harness/test_coordinator_config.py) | Deterministic offline unit check |
| `scope.py`, template YAML, `INDEX_STALE` sync, & placement gate markers/examples | [`test_issue_creation.py`](../../../tests/agent_harness/test_issue_creation.py) | Deterministic offline unit check |
| Owner approval gating (`0` vs `1` `gh issue create`) | Mocked `subprocess.run` in [`test_issue_creation.py`](../../../tests/agent_harness/test_issue_creation.py) | Offline mock proof (`NOT_VERIFIED` live GitHub) |
| Live LLM adherence to placement gate & boundary rules (not OS-sandboxed or mechanically enforced by `scope.py`) | Supervised operator review | `SUPERVISED_ONLY` |

## HANDOFF
- Return verified Issue link and stop; await separate Owner command `Chạy Issue #N`.
