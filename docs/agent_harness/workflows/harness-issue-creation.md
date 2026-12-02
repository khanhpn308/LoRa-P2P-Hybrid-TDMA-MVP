# SOP — CodeGraph-First Issue Creation (`Tạo Issue, yêu cầu: ...`)

> **Status:** ACTIVE_INSTRUCTION_POLICY / `SUPERVISED_ONLY` (deterministic schema/readiness/scope checks verified offline; live GitHub Issue creation and live LLM provider execution remain `NOT_VERIFIED` unless explicitly exercised with Owner authorization).
> **Authority:** Root [`AGENTS.md`](../../../AGENTS.md) (§5, §7) and [`.agents/agents/harness-issue-creator.md`](../../../.agents/agents/harness-issue-creator.md).

## 1. Three-Command Route Separation (Codex & AGY)

Every operator prompt maps to a single, strictly separated lifecycle route:

| Short Prompt | Phase | Codex Entrypoint | AGY Entrypoint | Tracked Repo Writes | GitHub Mutation |
|---|---|---|---|---|---|
| `Tạo Issue, yêu cầu: ...` | **Pre-implementation Issue Authoring** | [`AGENTS.md`](../../../AGENTS.md) + this SOP | [`harness-issue-creator`](../../../.agents/agents/harness-issue-creator.md) (or handoff from [`harness-coordinator`](../../../.agents/agents/harness-coordinator.md)) | **FORBIDDEN** (none) | At most **1** `gh issue create` **only after** explicit Owner scope + create approval |
| `Chạy Issue #N` | **Implementation (Native Fast Lane)** | [`AGENTS.md`](../../../AGENTS.md) + [`harness-fast-lane.md`](harness-fast-lane.md) | [`harness-coordinator`](../../../.agents/agents/harness-coordinator.md) | Scoped to OPEN Issue `Target Directories (allowed paths)` on isolated branch/worktree | Draft PR only |
| `Nghiệm thu PR #N` | **Read-only PR Acceptance** | [`AGENTS.md`](../../../AGENTS.md) + [`harness-pr-review.md`](harness-pr-review.md) | [`harness-coordinator`](../../../.agents/agents/harness-coordinator.md) (read-only PR mode) | **FORBIDDEN** unless fixes authorized | Optional review comment only with `--publish-comment` |

`Tạo Issue, yêu cầu: ...` MUST stop after verifying the newly created Issue and MUST NOT auto-trigger `Chạy Issue #N`.

## 2. Permission Boundary & Supervision Model

- **Zero implementation side effects:** During `Tạo Issue, yêu cầu: ...`, agents MUST NOT modify tracked files, create branches/worktrees, dispatch coding Workers, run product builds/tests, or open/merge PRs.
- **GitHub auth handling:** Reuse the operator's existing `gh` authentication session for read-only duplicate search and (when approved) `gh issue create`. Never print, dump, or inspect tokens, `.env` secrets, or private local machine paths.
- **Instruction policy vs. mechanical enforcement:** [`harness-issue-creator.md`](../../../.agents/agents/harness-issue-creator.md) restricts its AGY static frontmatter allowlist to `run_command` and `view_file`. However, because `run_command` and Codex Full Access operate under the operator's OS session (`SUPERVISED_ONLY` per [`provider-decision.md`](../governance/provider-decision.md)), instruction routing is **not** an OS/network sandbox. Report actual capability limits honestly.

## 3. Mandatory CodeGraph-First Discovery Gate (`#476` Integration)

Before running exploratory `view_file` reads on repository source files:

1. **Check tool availability & readiness:**
   - Use callable `codegraph_explore` MCP if exposed in the active session, OR the verified `codegraph` CLI (`>=1.6.2,<2.0.0`, coordinated with `#476` in [`scripts/harness_bootstrap.py`](../../../scripts/harness_bootstrap.py) and [`scripts/harness_doctor.py`](../../../scripts/harness_doctor.py)):
     ```bash
     codegraph --version
     codegraph status . --json
     ```
   - Readiness classification follows [`evaluate_codegraph_status`](../../../scripts/harness_bootstrap.py#L212):
     - `READY`: `initialized == true`, `worktreeMismatch == null`, `projectPath` and `indexPath` resolve to the active repo root `.codegraph`, `index.state == "complete"` and `reindexRecommended != true`, `pendingChanges` sum (`added + modified + removed`) `== 0`, `fileCount > 0`, `nodeCount > 0`, and required tracked languages are indexed.
2. **Fail-closed `BLOCKED_CODEGRAPH` / `DEFER` states (NO bulk source scan fallback):**
   - Any missing CLI, `INVALID_TOOL`, `INCOMPATIBLE_VERSION`, `INDEX_MISSING`, `INDEX_STALE`, `WRONG_ROOT`, `INDEX_INCOMPLETE`, `COVERAGE_EMPTY`, or `UNSUPPORTED_COVERAGE` MUST stop Issue scoping as **`BLOCKED_CODEGRAPH`** (or **`DEFER`** when material indirect/cross-language edges remain unresolved).
   - Report exact remediation (e.g., `codegraph sync .`, `codegraph index .`, or `python3 scripts/harness_doctor.py --profile all --repo . --json`) without mutating the repo or falling back to recursive `grep`/`rg`/`find`/`cat` loops or whole-repo LLM scans.
3. **Graph scope & non-graph files:**
   - Indexed CodeGraph languages in `#476`: `c` (`.c`/`.h`), `cpp`, `go` (`.go`), `typescript`/`tsx` (`.ts`/`.tsx`), `kotlin` (`.kt`/`.kts`), and `python` (`.py`).
   - Non-graph files (`*.sh`, `*.sql`, `*.md`, YAML/JSON/Kconfig/CMake) lie outside AST graph coverage.
   - **Pure non-code / external report tasks:** Still run the CodeGraph readiness check first; once verified, mark symbol/impact graph queries `NOT_APPLICABLE` in Discovery Evidence and proceed to targeted doc/template reads.
4. **Required graph queries (for code-touching requirements):**
   - `codegraph query --path . --json "<symbol_or_module>"`
   - `codegraph callers --path . --json "<symbol>"`
   - `codegraph callees --path . --json "<symbol>"`
   - `codegraph impact --path . --json "<symbol_or_file>"`
   - Verify material cross-language or contract edges (e.g., `contracts/**`, MQTT topics, OpenAPI/WebSocket, Go/C/Python callers) before finalizing scope.

## 4. Duplicate Prevention, Targeted Reads & Scope Hygiene

1. **Duplicate search first:** Run `gh issue list --state all --limit 50 --json number,title,state,url` (plus targeted keyword search) and `gh pr list --state open --limit 30 --json number,title,headRefName,url`. Surface overlapping OPEN Issues/PRs to the Owner before proposing a new Issue.
2. **Targeted `view_file` reads only after graph discovery:** Read only the candidate owner files, callers/callees, contracts, ADRs, and templates surfaced by CodeGraph.
3. **Strict 3-way path separation:**
   - **Files to modify (`Target Directories (allowed paths)`):** Minimal repository-relative files/directories required. Inspect existing owners first (`CPL-007`/`GPL-007` placement principles); explicitly tag proposed **`NEW`** files (`path/to/new_file (NEW)`). Never grant broad directories (such as `scripts/` or `firmware/`) merely because neighbors appeared in graph output.
   - **Read-only dependencies:** Related callers, interfaces, ADRs, and tests that inform design but MUST NOT be edited.
   - **Out-of-scope paths (Non-goals):** Adjacent modules and protected surfaces explicitly excluded.
4. **Protected surfaces requiring specialist/Owner review:** RF band/TX power, SX1276 driver/ISR/timer/SPI ownership, PCB pin maps, custom MAC wire frames, AES key/replay handling, versioned MQTT/API/DB contracts (`contracts/**`), and Harness control files (`AGENTS.md`, `.agents/**`, `scripts/agent_harness/**`, `.github/workflows/**`).

## 5. Template Selection & `scope.py` Contract

Select one existing template under `.github/ISSUE_TEMPLATE/` (do **not** add new templates without separate approval):
- [`embedded_task.yml`](../../../.github/ISSUE_TEMPLATE/embedded_task.yml) (`[FW] `)
- [`backend_task.yml`](../../../.github/ISSUE_TEMPLATE/backend_task.yml) (`[GO] `)
- [`frontend_task.yml`](../../../.github/ISSUE_TEMPLATE/frontend_task.yml) (`[CLIENT] `)
- [`bug_report.yml`](../../../.github/ISSUE_TEMPLATE/bug_report.yml) (`[BUG] `)
- [`research_task.yml`](../../../.github/ISSUE_TEMPLATE/research_task.yml) (`[RESEARCH] `)
- [`harness_onboarding.yml`](../../../.github/ISSUE_TEMPLATE/harness_onboarding.yml) (`[ONBOARD] `)

For docs or Harness tasks that do not cleanly fit a product/bug/research form, choose the closest existing template and **explicitly disclose the template mismatch** in the proposal.

Every rendered Issue body MUST satisfy [`scripts/agent_harness/core/scope.py`](../../../scripts/agent_harness/core/scope.py) (`parse_allowed_paths`):
- Exact heading: `## Target Directories (allowed paths)`
- First contiguous bullet list directly under that heading formatted as backticked repository-relative paths:
  ```markdown
  ## Target Directories (allowed paths)
  - `scripts/agent_harness/core/scope.py`
  - `tests/agent_harness/test_issue_creation.py` (NEW)
  ```
- Forbidden by `scope.py`: unbackticked list items, leading `/`, `./`, `..`, `\`, globs (`*?[]{}`), `//`, or `.`.
- Every Issue body MUST include: all required template fields, Non-goals, Risks & Protected Surfaces, Dependencies & Contracts, measurable Acceptance Criteria (`- [ ] ...`), Existing Verification Plan (never fabricated test results), and **Sanitized CodeGraph Discovery Evidence** (no secrets, no private local paths, no raw JSON dumps).

## 6. Owner Approval Boundary & Post-Creation Verification

1. Present the concise proposal and rendered Issue preview to the Owner.
2. **Wait for explicit Owner approval of BOTH scope and Issue creation:**
   - An instruction like `"Tạo Issue đi"` is **not** blanket approval of unverified or inferred scope if open scope/protected-surface questions remain unresolved.
   - If the Owner declines or scope remains unresolved: execute **`0`** `gh issue create` calls and stop cleanly.
3. Upon explicit Owner approval:
   - Execute **one** `gh issue create` command with title, labels (if applicable), and the approved Markdown body.
   - Verify the live Issue with `gh issue view <N> --json number,url,state,title,body` and confirm `state == "OPEN"` and `parse_allowed_paths(body)` succeeds cleanly.
   - Return the Issue URL, number, verified `allowed_paths`, and `SUPERVISED_ONLY` status, then **STOP** (do not start `Chạy Issue #N`).

## 7. Verification Honesty Matrix

| Check / Claim | Proof Mechanism | Status Classification |
|---|---|---|
| `AGENTS.md` bounds & 3-command separation | [`test_issue_creation.py`](../../../tests/agent_harness/test_issue_creation.py), [`test_agent_context.py`](../../../tests/agent_harness/test_agent_context.py) | Deterministic offline unit check |
| AGY tool allowlist & active doc links | [`test_coordinator_config.py`](../../../tests/agent_harness/test_coordinator_config.py) | Deterministic offline unit check |
| `scope.py::parse_allowed_paths` & template YAML syntax | [`test_issue_creation.py`](../../../tests/agent_harness/test_issue_creation.py) | Deterministic offline unit check |
| `evaluate_codegraph_status` (`READY` & `BLOCKED_CODEGRAPH` states) | [`test_issue_creation.py`](../../../tests/agent_harness/test_issue_creation.py) | Deterministic offline unit check |
| Owner approval gating (`0` vs `1` `gh issue create` calls) | Mocked `subprocess.run` in `test_issue_creation.py` | Offline mock proof only (`NOT_VERIFIED` for live GitHub) |
| Live LLM adherence without OS sandbox | Supervised operator review | `SUPERVISED_ONLY` (instructions alone cannot enforce OS boundaries) |

## 8. Documented Positive & Negative Examples

### Positive Example (Sanitized Real CodeGraph Discovery at `9909ef3640a445cf57cb7eaa6b78931cb8f2568b`)

- **Request:** `Tạo Issue, yêu cầu: harden CodeGraph readiness and Issue scope parsing checks`
- **CodeGraph Status (sanitized):** `codegraph 1.6.2`, root `.`, `pendingChanges = 0`, `index.state = "complete"`, `440` files, `8,783` nodes, `23,198` edges.
- **Graph Discovery (`query` / `callers` / `callees` / `impact`):**
  - `evaluate_codegraph_status` -> defined at `scripts/harness_bootstrap.py:212`
  - Callers: `main` (`scripts/harness_bootstrap.py:568`), `_check_codegraph` (`scripts/harness_doctor.py:205`)
  - Callees: `is_compatible_codegraph_version` (`scripts/harness_bootstrap.py`)
  - `parse_allowed_paths` (`scripts/agent_harness/core/scope.py`) callers across `orchestrator.py`, `cli.py`, `feature_state.py`, `run.py`, `pr_review.py`, `check.py`, `auto_issue.py`, `scope.py`
- **Resulting Scope Separation:**
  - *Modify (`Target Directories (allowed paths)`):* only the explicitly targeted files (plus tagged `NEW` test file).
  - *Read-only dependencies:* `orchestrator.py`, `cli.py`, `feature_state.py`, `run.py`, `pr_review.py`, `check.py`, `auto_issue.py`, `scripts/harness_doctor.py`.
  - *Outcome:* Owner explicitly approves scope + creation -> exactly `1` `gh issue create` call -> verified `OPEN` Issue -> stopped without triggering `Chạy Issue #N`.

### Negative Examples (Fail Closed)

1. **Stale / Missing / Wrong-Root CodeGraph Index (`BLOCKED_CODEGRAPH`):**
   - `codegraph status . --json` reports `initialized: false` (`INDEX_MISSING`), `pendingChanges.modified > 0` (`INDEX_STALE`), or mismatched `projectPath` (`WRONG_ROOT`).
   - **Action:** Stop immediately with `BLOCKED_CODEGRAPH` and exact remediation (`codegraph sync .` or `codegraph init -y .`). Perform **zero** recursive `grep`/`find`/`cat` source scans and **zero** `gh issue create` calls.
2. **Owner Declines or Scope Unresolved:**
   - Proposal highlights an unresolved protected surface (e.g., `contracts/` or `firmware/components/sx1276_driver/`) or Owner rejects/defers the proposed paths.
   - **Action:** Perform **zero** `gh issue create` calls, make **zero** repo edits, and report `DEFER` / `NOT_CREATED`.
