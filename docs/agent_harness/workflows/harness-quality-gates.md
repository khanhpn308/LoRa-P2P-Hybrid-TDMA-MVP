# Native Fast Lane Quality Gates & Verification Runner

> **Status:** ACTIVE_RUNBOOK (offline, read-only Host checker & receipt validator; CLI is not a GitHub branch-rule daemon and never executes receipt commands).
> **Authority:** [`AGENTS.md`](../../../AGENTS.md), Owner #137 (mandatory C/Go v2 rules), and [`harness-fast-lane.md`](harness-fast-lane.md).

## TRIGGER
- Run automatically by Coordinator/Host **before and after** Fresh Independent Audit during `Chạy Issue #N` and `Nghiệm thu PR #N`, or standalone when reproducing Host verification.

## INPUT
- Candidate repository worktree (`--repo`), trusted `--base <sha>`, and external `--evidence-dir` containing `manifest.json` + sanitized command logs (kept strictly outside the candidate worktree).
- Frozen check plan (`check.py --freeze-checks`) and Host-frozen rule selection (`agent_context.py` / `standards_policy.py`).

## REQUIRED_CONTEXT
- **Tier 1 (Hot):** [`AGENTS.md`](../../../AGENTS.md).
- **Tier 2 (Task):** This runbook + [`harness-fast-lane.md`](harness-fast-lane.md) (or [`harness-pr-review.md`](harness-pr-review.md) for PR review).
- **Tier 3 (Selective):** [`provider-decision.md`](../governance/provider-decision.md), [`ADR-0005`](../governance/adr/0005-verified-bounded-mandatory-rule-partitions.md), [`ADVANCED_PACK.md`](../governance/ADVANCED_PACK.md), [`QUALITY_SCORE.md`](../verification/QUALITY_SCORE.md), and [`schema.json`](../state/features/schema.json) when touching Advanced Pack, migrations, or feature state.

## PRECONDITIONS
1. Run from a **trusted checkout** (especially when a PR modifies the checker itself); inspect Git configuration first (`quality_gates.py` disables fsmonitor/external diffs/textconv and blocks Git clean/process filters, `assume-unchanged`, and `skip-worktree` flags without weakening user config).
2. Keep all evidence artifacts outside the candidate worktree (an in-repo manifest mutates its own `candidate_sha256` fingerprint).
3. Verify tracked standards/indexes/hashes (`agent_context.py` / `standards_policy.py`) per Owner #137: Coordinator proposes Rule IDs; Host deterministically unions safety core (`GOV`, `MEM`, `ERR`, `QA`), module, and dependency/operation rules. Missing standards, unknown/duplicate/drifted IDs, or missing injection block acceptance.

## EXECUTE

### 1. Core Host Commands
```bash
python3 scripts/agent_harness/check.py --repo /path/to/candidate --base <trusted-base-sha> --profile software --evidence-dir /path/to/host-evidence
python3 scripts/agent_harness/dependency_checks.py --repo /path/to/candidate --json
python3 scripts/agent_harness/quality_gates.py --repo /path/to/candidate --base <trusted-base-sha> --fingerprint-only
python3 scripts/agent_harness/quality_gates.py --repo /path/to/candidate --base <trusted-base-sha> --evidence-dir /path/to/host-evidence --manifest manifest.json
python3 -m unittest discover -s tests/agent_harness -p test_quality_gates.py -v
```

### 2. Unified Check Runner (`check.py`), Dependency Boundaries & Unit Receipts
- **`check.py` (OD-03):** Supports `--profile quick|software|integration|bench`. Freezes required checks from approved scope before edits (`--freeze-checks`), recomputes on full diff (`--verify-frozen`), runs actual commands (never skips missing prerequisites as PASS), and writes `manifest.json` (`checks`, `command_receipts`, `mandatory_checks`, `planned_checks`) with precedence `FAIL > NOT_VERIFIED/NOT_RUN > PASS` bound to `source_sha`, `candidate_sha256`, `diff_sha256`, `tool_version`, `command_sha256`, and recomputed log hashes. `--profile bench` (`OD-07`) fails closed as `NOT_VERIFIED` without `--allow-bench` and external `--bench-auth`.
- **`dependency_checks.py` (H2-INS-06/FBK-04):** Enforces C 3-tier (`CMakeLists.txt` + `#include`), Go Modular Monolith (`go.mod` + `import`), web client (`package.json` + TS `import`), and contract `$ref` boundaries, failing with actionable `rule_id`, `path`, `source`, `reason`, and `fix`.
- **Complete Unit Receipts (`feature_state.py verify-unit`):** Transitions to `PASSING` (`verify_host_gate_evidence`, `verify_unit_passing`, CLI `verify-unit`, `run.py --journal --unit-id`, verified `import`) require frozen external `--trusted-definitions` (`trusted_definition_sha256`) and Host-collected receipts for every command in `verification.commands` bound to command identity, exit `0`, `source_sha`, `candidate_sha256`, `diff_sha256`, `verification_sha256`, `tool_version`, and recomputed log hash.
- **Observability (`observability.py`):** `check.py --journal`, `run.py --journal`, and `pr_review.py --journal` record redacted, bounded (`4096`-byte excerpt, `500`-row retention) signals to external Host SQLite without weakening secret-scan failures or pruning required review evidence. Use `query --diagnose` and `runtime-map` to separate captured signals from `NOT_VERIFIED` layers.
- **P07 Advanced Pack (`advanced_pack.py`):** Validates [`ADVANCED_PACK.md`](../governance/ADVANCED_PACK.md) links, [`QUALITY_SCORE.md`](../verification/QUALITY_SCORE.md) domain grades/debt (scores never override hard gates), and [`docs/generated/db-schema.md`](../../generated/db-schema.md) freshness from `backend-go/migrations/` + `backend-go/Dockerfile` (`check.py` triggers `advanced-pack-freshness` under `TOOLING-CHECK`).

### 3. Risk Matrix & Routing Precedence
Routing inspects the full diff from `--base` to the worktree (committed, staged, unstaged, nonignored untracked, renames/deletions). **Harness control paths precede the ordinary Markdown fast path:**
- **Active Harness control paths:** `AGENTS.md`, `.agents/`, `.codex/`, `scripts/agent_harness/`, and `docs/agent_harness/**` select both `TOOLING-CHECK` and `SECURITY-CHECK` regardless of `.md` extension (defensive guards in `quality_gates.py` also cover retired legacy paths such as `.github/copilot-instructions.md`, `.github/instructions/`, `.agent-harness/`, `docs/harness/`, `docs/standards/`, and `docs/development/` harness docs so reintroducing them cannot bypass gates).
- **Authority & Contract paths:** `contracts/**` and `docs/adr/**` bypass the Markdown exemption and require `SECURITY-CHECK` + human security review (MQTT/TLS contracts and ADR-0002 also require infra/runtime receipts).
- **Standalone scanner test exemption:** `tests/integration/test_verify_no_secrets.py` maps via exact reviewed SHA-256 (`STANDALONE_TOOLING_INTEGRATION_TESTS` / `is_standalone_tooling_integration_test()`) to `tooling` + `security` without `infra`/`mqtt`; missing context or hash mismatch fails closed to full `infra` + `mqtt` + `integration-suite`. All other `tests/integration/` paths retain conservative `infra` + `mqtt` routing.

| Rule ID | Selection | Evidence for PASS | Failure or missing proof |
|---|---|---|---|
| `SECRET-SCAN` | Every candidate | Built-in scan of tracked/nonignored worktree files and index blobs | Remove secret from worktree **and index**; rotate via Owner; never print values |
| `DIFF-CHECK` | Every candidate | `git diff --check <base>` exit `0` | Fix whitespace/conflict markers; stage new files |
| `FIRMWARE-CHECK` | `firmware/` implementation | Reviewed module tests/build receipts, exact ESP-IDF v6.1, contracts | Missing compiler/HIL/RF evidence stays separate |
| `BACKEND-CHECK` | `backend-go/` implementation | Go tests/build & contract receipts, pinned Go `1.27.3` | Scope and Go V2 routing still apply |
| `TOOLING-CHECK` | Harness control paths, `scripts/`, `tests/agent_harness/`, workflows | Targeted tests for affected tool and callers | Never run uninspected candidate shell commands |
| `INFRA-CHECK` | `deploy/`, `tests/integration/`, `.env*`, Compose, MQTT/TLS/ACL | Local integration receipts including PostgreSQL health/persistence | Docker unavailable => `NOT_VERIFIED` |
| `SEC-KEY-MOUNT` | Infrastructure/MQTT paths | Complete expanded mount inventory, client isolation, modes (`0600` client keys, `0600`/`0640` broker `server.key`) | Reject wrong identity keys, writable mounts, unresolved dirs |
| `MQTT-ACL-PERM` | Infrastructure/MQTT paths | Non-root broker UID/GID, matching ACL owner/group `0600`, complete startup logs | Fix ownership/rebuild; warnings/ACL errors FAIL even on exit `0` |
| `NET-LOOPBACK` | Infrastructure/MQTT paths | All resolved bindings loopback, localhost PASS, non-loopback rejected with active control probe | Missing context or WSL2-only proof for LAN => `NOT_VERIFIED` |
| `TLS-AUTH/ACL-NEGATIVE` | Infrastructure/MQTT paths | Server verification, allowed flow, wrong-cert & anonymous rejection, cross-Gateway deny | Config diff or connection drop alone cannot certify |
| `SECURITY-CHECK` | Harness controls, `contracts/`, `docs/adr/`, auth/crypto/checker paths | Reviewed risk-specific local security test receipt | Human security review still required |

### 4. Scoped Selection & Receipt Contract (`ADR-0005` / `manifest.json`)
- **Partition bounds (Owner #137 / ADR-0005):** Single-selection schema v1 is capped at `128` rules / `48,000` bytes. Larger selections partition deterministically into up to `4` disjoint Host partitions (schema v2), each `<= 128` rules / `<= 48,000` UTF-8 bytes, aggregate union `<= 256` unique mandatory Rule IDs / `<= 192,000` bytes (no AST pruning or rule dropping). Pre-edit Worker prompts are capped at `110,000` bytes; structured per-invocation reports are capped at `128` rules and `160,000` bytes; Auditor batching covers all partitions across the union.
- **Manifest & Observations (`tests/agent_harness/fixtures/quality_gates/{safe,unsafe,missing}.json`):**
  - Freeze selection under `standards.selection`; separate `standards.worker`, `standards.auditor`, and `standards.rules`. Every scoped `rule_results` item requires `rule_id`, `rule_sha256`, `status` (`PASS|FAIL|NOT_RUN|NOT_VERIFIED|WAIVED_WITH_REASON`), `evidence` (`receipt_path`, `receipt_sha256`), and `reason`.
  - Capture direct process exit (never `tee` or `|| true`), exact command, `source_sha`, `candidate_sha256`, `tool_version`, and SHA-256 of sanitized log bytes. Commands render as SHA-256 digests in outputs; never pass secrets on CLI.
  - Observation schemas: `SEC-KEY-MOUNT` (`runtime_inventory_complete`, `clients` anonymous/gw-a/gw-b/backend, `broker.mounts` with absolute `source`/`target`, `read_only`, `kind`, `mode`); `MQTT-ACL-PERM` (`runtime`, `startup_logs_complete`, `broker_uid/gid`, `acl_uid/gid/mode/readable`); `NET-LOOPBACK` (`runtime`, `inventory_complete`, `bindings`, `network_context`, `representative`, `non_loopback_address`, `control_reachable`); `TOOLING-CHECK`/`SECURITY-CHECK`/module tests (`checks_complete: true` after verifying real non-skipped execution).
- **Patch & Audit Integrity:** Run gates before and after Auditor handoff. Include `changes.patch` (full PR diff) and `remediation.patch` (fixes from reviewed HEAD) in external Host evidence with exact Git commands, direct exits, base/head SHAs, and SHA-256 hashes; compare all hashes after audit.

## MUST_NOT
- Never execute commands inside `manifest.json`, copy fixture observations as measured facts, or stage/commit/fingerprint known credential paths (remove from worktree and index first).
- Never treat `OWNER_WAIVED` GitHub Actions, `git --fingerprint-only`, `ready_to_merge: false`, or model prose as `AUTO_CHECK_PASS` or human security review.
- Never allow reads outside regular files within repo/evidence root (symlink components, traversal, `>8 MB/file`, `>64 MB` total fail closed).

## STOP_CONDITIONS
- Exit `1`: any selected rule `FAIL` or lacks required receipt/observations (`NOT_RUN`).
- Exit `2`: Git filter/symlink/index-flag/source/evidence inspection error (`NOT_VERIFIED/BLOCKED`).
- Any selected `FAIL`, missing receipt, `NOT_VERIFIED` check, unresolved P0/P1 finding, candidate/evidence drift, or pending human security review (including Issue #16 audit surfaces) blocks `READY_TO_MERGE`.

## OUTPUT_CONTRACT
Report three evidence dimensions separately (`ready_to_merge` always `false`):
- `AUTO_CHECK_PASS`: deterministic checks + Host receipts passed.
- `AUDIT_PASS` (or `NOT_VERIFIED`): fresh Auditor source/evidence verdict with model/provider/isolation limits disclosed.
- `HUMAN_SECURITY_REVIEW_PENDING` / `HUMAN_SECURITY_REVIEW_PASS`: real authorized human reviewer sign-off with review URL and exact reviewed SHA.

## VERIFICATION
- Self-test suite: `python3 -m unittest discover -s tests/agent_harness -p test_quality_gates.py -v`.
- **Provenance note (Issue #88 / PR #89):** Historical Issue #88 disposable Docker receipt and PR #89 remediation established control-path precedence over the ordinary Markdown fast path and external patch/hash verification; raw historical logs reside in Git history (`6b49ba09` / PR #89), not as active runtime claims for later commits.

## HANDOFF
- Re-run `quality_gates.py` after any repair (`remediation.patch`) and after fresh Auditor return; attach external `manifest.json` + hashes to Draft PR (recording `PARTIAL`/`BLOCKED` accurately if findings remain).
