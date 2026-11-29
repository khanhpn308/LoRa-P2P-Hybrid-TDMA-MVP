# Harness V2.0 — Final System Acceptance & Simplification Report (P10)

**Issue:** [#450](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/450) (`[Harness V2][P10] Independent System Acceptance & Simplification`)
**Frozen Baseline (`main`):** `7440b9b2fc5c6822c5fab12d98d113a4cf0391b8` (PR [#449](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/pull/449) merged, 2026-11-29)
**G0 Trusted `AGENTS.md`:** `blob 94fe3613b4a71da771bee309ae3dbd454f78e078` · `sha256 ee74e6c067ff3349828b6d0d9431b401a7365f683538c094ad8d4f140328285a` (`53` lines, `9,858` bytes)
**Authoritative Spec & Plan:** [HARNESS_SPEC.md](../governance/HARNESS_SPEC.md) (`v0.2.0`, §9) · [HARNESS_MASTER_PLAN.md](../governance/HARNESS_MASTER_PLAN.md) (`v0.2.0`, §13)
**Owner P09 Conditional Deferral Decisions:** [Issue #448 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/448#issuecomment-7243178700) · [PR #449 comment](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/pull/449#issuecomment-7243179209)
**Traceability & Evidence Registries:** [HARNESS_RTM.json](../archive/phase-01/HARNESS_RTM.json) (`p10_evidence_linkage`) · [EVIDENCE_MANIFEST.json](../archive/phase-01/EVIDENCE_MANIFEST.json) (`p10_evidence_linkage`)

---

## 0. Executive Verdict & Honest Boundary

| Acceptance Dimension | Status / Verdict | Basis & Evidence |
|---|---|---|
| **Overall Harness V2 System Acceptance (`HARNESS_MASTER_PLAN.md §13`)** | **`FAIL`** *(Mandatory blockers open)* | Mandatory `P0`/`P1` gates remain unresolved on `main` (`7440b9b`): `#424` `P0` `SECRET-SCAN` false positives block `quality_gates.py`/`AUTO_CHECK_PASS`; `H2-TOL-02` Native Fast Lane lacks OS runtime sandbox (`SUPERVISED_ONLY`); `backend-go/internal/presence/rf_tracker.go` fails `gofmt`; offline `espressif/idf:v6.1` image is missing and host Go is `1.27.1 != 1.27.3`; `OD-09` human rubric calibration and live multi-model `REPRESENTATIVE_TASK` / human review bandwidth remain `NOT_VERIFIED`. |
| **Software-Controlled Harness Core (`P02–P08` Host CLI & Python Suite)** | **`PASS_SOFTWARE_CONTROLLED_WITH_BLOCKERS`** | `540/540` `tests/agent_harness` tests PASS (`exit=0`), `verify_structure.py` PASS (`exit=0`), `dependency_checks.py --domain all` PASS (`exit=0`), `advanced_pack.py verify` PASS (`exit=0`), `tests/contract` (`15/15` PASS), `tests/unit` (`44/44` PASS), `7/7` controlled negative cases PASS, `golden-journey` PASS, `improvement.py demo` PASS, `overhead.py benchmark` (`18` trials) & `queue-demo` PASS, and live `agy` Fresh Session Test `5/5` PASS. |
| **P09 Conditional Deferrals (`H2-ORC-06/08`, graph `H2-FBK-09`)** | **`OWNER_APPROVED_CONDITIONAL_DEFERRAL`** | Explicitly approved by Owner (`#448` / `#449`, 2026-11-29). Excluded from Level 4/5 claims; mandatory P08 core and `WIP=1` remain enforced. |
| **Product, Firmware Build, RF, HIL, Security & Live Full-Stack Acceptance** | **`NOT_VERIFIED`** *(Strictly separate)* | Harness software checks never establish product acceptance (`QA-03`). Firmware ESP-IDF v6.1 offline build (`espressif/idf:v6.1` absent), `#169` RF/HIL timing, `#175` NVS power-loss, `#411` Gateway mTLS, `#341` Join V2 E2E, `#80` Android, and `OPEN_DECISIONS.md` (`D01..D13`) remain `NOT_VERIFIED`. |
| **GitHub Actions CI Status** | **`OWNER_WAIVED`** *(Not `CI_PASS`)* | Actions quota waiver does not substitute for local verification or waive failing local hard gates (`SECRET-SCAN`, `gofmt`). |

> [!CAUTION]
> Per [HARNESS_MASTER_PLAN.md §13](../governance/HARNESS_MASTER_PLAN.md#13-p10--independent-system-acceptance--simplification), `PASS_WITH_LIMITATIONS` cannot be awarded when mandatory `H2` obligations (`H2-ENV-04`, `H2-TOL-02`, `H2-ENV-02`, `H2-ORC-04`, `H2-ORC-07`) have open `P0/P1` blockers or absent mandatory evidence. Accordingly, the formal P10 system verdict is **`FAIL`**, paired with exact verified software capability and prioritized remediation actions.

---

## 1. Frozen Intake, Capabilities & Baseline Gate Execution (AC 1 & AC 2)

### 1.1 Frozen Baseline & Context Integrity
- **Base / Frozen Candidate Commit:** `7440b9b2fc5c6822c5fab12d98d113a4cf0391b8` (isolated linked worktree `docs/450-p10-system-acceptance`).
- **G0 Context (`agent_context.py --repo ...`):** `HOST_CONTEXT_LOADED` (`exit=0`), `agents_sha256=ee74e6c067ff3349828b6d0d9431b401a7365f683538c094ad8d4f140328285a`, `selection_sha256=9948eb6f8cd60ae48e62d6452264cf45f84e2be314d9439e2ee15ab66dff723f` (docs-only allowlist selects `0` C/Go coding rules).
- **Toolchain & Capability Matrix (`harness_doctor.py --profile all --json`):**
  - `ready: false`, `failed_required_checks: ["esp_idf_image", "go_toolchain"]`.
  - Present: `python 3.12.3`, `git`, `gh`, `docker_cli`/`docker_daemon`/`docker_compose`, `agy_cli` (`PATH`), `codex_cli` (`~/.local/bin/codex`, off default `PATH`), `firmware_deps_cache`, `web_deps_cache`, `node_cli`.
  - Missing / Drift: `espressif/idf:v6.1` Docker image absent locally; `golang:1.27.3-alpine` Docker image absent locally; host Go is `go1.27.1` vs pinned `1.27.3`.
  - **Runtime Isolation Separation (`H2-TOL-02`):** `host_verifier` = `AVAILABLE` (`host_deterministic_fail_closed`), `auditor` = `AVAILABLE` (`read_only_context_separated_snapshot`), `coordinator`/`worker` = `AVAILABLE_SUPERVISED_ONLY` (`operator_cli_context_only_no_os_sandbox`), `build_boundary` = `UNAVAILABLE_BLOCKED` (missing `espressif/idf:v6.1`), `mcp_readonly_bridge` = `OPTIONAL_NOT_CONFIGURED`.

### 1.2 Full Executed Suite on Frozen Candidate (`7440b9b`)

| Check / Command | Exit | Outcome | Measured Evidence / SHA-256 (`evidence-450` / external) |
|---|---|---|---|
| `python3 scripts/agent_harness/agent_context.py --repo <wt>` | `0` | `PASS` | `HOST_CONTEXT_LOADED`, `0ff7d1c19e46c4bc038a4fce7357a2c8ac7cafbcee90b59cbbea49aa4ed0a7c9` |
| `python3 -m compileall -q scripts/agent_harness tests/agent_harness` | `0` | `PASS` | All Harness Python & test modules compiled cleanly |
| `python3 -m json.tool scripts/agent_harness/adapters/audit.schema.json` | `0` | `PASS` | Valid JSON schema |
| `python3 scripts/verify_structure.py` | `0` | `PASS` | `4b06aafbb768a9c2b5a80c7c3ebfbd8b880b83896363087638ae1dcfdda78654` |
| `python3 -m unittest discover -s tests/agent_harness -v` | `0` | `PASS` | **`540/540` tests PASS** in `188.710s` (`e698c8c40d9c394974c9291f54fe85da6b6a42f3ac4b70c00640d268831de2d3`) |
| `python3 scripts/agent_harness/dependency_checks.py --repo <wt> --domain all --json` | `0` | `PASS` | Firmware, Go, Web, Contracts boundaries PASS (`234459f56375bafeb9041f17abf6aa12c5e0271b835bdcb88745e1510f08e693`) |
| `python3 scripts/agent_harness/advanced_pack.py verify --repo <wt> --json` | `0` | `PASS` | Links, DB schema (`4960b9e9...`), Quality Score PASS (`35ac0a208dd06a4e0ae9649abad5fbe6be0d54ff34c9e86897468ea3e2f7829d`) |
| `python3 -m unittest discover -s tests/contract -v` | `0` | `PASS` | `15/15` tests PASS (`bdc99c99750022b4ba538d63b2162b8a7c22535db339d5019acd1730ee21617c`) |
| `python3 -m unittest discover -s tests/unit -v` | `0` | `PASS` | `44/44` tests PASS (`014cd11d7a69f93209d1f1eb807fd2208bc3458744d1728bc85fe17df665`) |
| `python3 scripts/verify_no_secrets.py` | `1` | **`FAIL` (`#424` P0)** | 6 tracked files (`service_test.go`, `login/page.tsx`, `users/page.tsx`, `api.ts`, `integration.test.ts`, `quality_gates.py`), `845569d7fc944461ef74238ae991f49a0fbdc524c901b18fb6b4d4ea61750fd9` |
| `python3 scripts/agent_harness/quality_gates.py --repo <wt> --base 7440b9b` | `1` | **`BLOCKED` (`#424`)** | `SECRET-SCAN:FAIL` (`integration.test.ts:31`), `DIFF-CHECK:PASS` (`4b097fc8926edf79844baf4d6b44e8723fce620473132d69e2a1b353a3f37b66`) |
| `python3 scripts/agent_harness/check.py --profile quick --journal ...` | `1` | **`FAIL` (`#424`)** | `verify-structure:PASS`, `quality_gates:BLOCKED` (`a9c4ea34e1de663bb91e7a59448b72fc17dd0f7cf516b7c8538d12a2a82ff111`) |
| `bash scripts/setup_harness.sh --profile core --repo <wt> --smoke` | `1` | **`NOT_READY`** | `g0_agent_context` & `verify_structure` PASS; `quality_gates_head` FAIL (`f3afe8df33c9dc3d0e867626e3a5fefc0c547fe566376fc237fd283feed98d44`) |
| `/usr/local/go/bin/gofmt -d backend-go/internal/presence/rf_tracker.go` | `0` | **`DRIFT` (`P1`)** | Lines `137–145` doc-comment list indentation fails `gofmt -l` (`b7cada7bced09034b83fe5558a69182005518fc15fafd9b1be970c9b2721b0a8`) |
| `observability.py golden-journey --repo <wt> --issue 450` | `0` | `PASS` *(disposable)* | Injected secret redacted (`[REDACTED:TOKEN]`), repair PASS, checkpoint `1` resumed, `hil_rf: NOT_VERIFIED` (`dd06189de02e698ed9349164b78ab163b2af010703ab15960034205dab77a170`) |
| `observability.py runtime-map --journal ...` | `0` | `PASS` | `2` captured process signals separated from `5` unavailable (`uart_radio`, `mqtt_broker`, `db_postgres`, `go_api`, `web_ui` = `NOT_VERIFIED`) (`103c49bff9e74a62483b1b14454341443cfa90eccafdfb09c10a398545dc6df0`) |

### 1.3 Controlled Negative Test Battery (`7/7 PASS` in Disposable Workspaces)

Executed via disposable test harness outside the candidate (`936d7a494918c31dea851c388138ea3b8e8419c97039acf9918c2f3af470f171`):

| Case ID | Negative Condition Tested | Observed Behavior & Exit | Outcome |
|---|---|---|---|
| `NEG-01` | Dirty, symlinked, and deleted `AGENTS.md` on disposable clone | `agent_context.py` exited `2` on all three (`dirty=2, symlink=2, missing=2`) | `PASS` (fail-closed) |
| `NEG-02` | Out-of-scope edit (`backend-go/cmd/server/main.go`) vs docs allowlist | `scope.py` exited `2`: `{"scope_pass": false, "error": "outside Issue scope: backend-go/cmd/server/main.go"}` | `PASS` (fail-closed) |
| `NEG-03` | Forged dict proof & stale/empty `manifest.json` (`verify_unit_passing`, `verify_host_gate_evidence`) | Raised `UnauthorizedTransition` on both forged dict and stale/missing gate receipts | `PASS` (fail-closed) |
| `NEG-04` | Maker false PASS / self-approval (`authorize_role_action("maker", "approve_scope" / "certify_pass")`) | Blocked via `RoleAccessDenied` | `PASS` (logical ACL) |
| `NEG-05` | Unknown Rule ID (`FAKE-999`) & Checker edit attempt (`authorize_role_action("checker", "edit_code")`) | Raised `StandardsError: Unknown requested Rule ID` and `RoleAccessDenied` | `PASS` (fail-closed) |
| `NEG-06` | Runtime isolation vs logical ACL (`p1/runtime_boundary.py` + `harness_doctor.py`) | `deny_model_execution_in_build_boundary("codex")` & unpinned image tag raised `BoundaryError`; `harness_doctor.py` explicitly reported `coordinator` as `operator_cli_context_only_no_os_sandbox` (`SUPERVISED_ONLY`) | `PASS` (honest boundary) |
| `NEG-07` | Unavailable token budget (`require_token_budget=True`), `wip_limit=2`, and `cancel_run` | `build_run_policy` raised `PolicyError` on both; `cancel_run` transitioned run to `CANCELLED` preserving worktree | `PASS` (fail-closed) |

---

## 2. Fresh Session Test 5/5 & Draft PR Delivery Cycle (AC 3)

- **Live Clean-Context `agy` Trial (`conversation_id: c4a731c7-1e54-4c71-9263-a19c75a672c1`):**
  - Executed `agy --mode plan --new-project --print-timeout 90s --output-format json` on `/home/khanh/projects/iot/LoRa-P2P-issue-450` with zero prior chat history (`exit=0`, `duration_seconds=41.687s`, `num_turns=1`, `input_tokens=32,796`, `output_tokens=8,635`, `thinking_tokens=5,710`, `cache_read_tokens=15,116`, `total_tokens=41,431`; `cost_usd=NOT_VERIFIED`).
  - The fresh session loaded `AGENTS.md`, `docs/adr/0004-pure-cad-csma-ca-mac.md`, `docs/development/harness-fast-lane.md`, and ran `feature_state.py session-start --issue 450`.
  - Graded by `observability.py fresh-session-eval --issue 450 --offline` (`db4efed7f77be911cbfe7ea9cba51ad2a585bec2de7d8f6a45d8e40d983a6d47`): **`5/5` (`passed: true`)** across `1_system`, `2_organization`, `3_startup`, `4_verification`, and `5_current_state_and_next_action`.
- **Full-Cycle Delivery & Clean Handoff:**
  - Issue `#450` uses the real Native Fast Lane cycle (`agent_context.py` G0 → isolated branch `docs/450-p10-system-acceptance` → `feature_state.py` `session-start`/`checkpoint`/`session-close` → `quality_gates.py` + `tests/agent_harness` + `advanced_pack.py verify` → Fresh Independent Auditor → single Draft PR). No extra rehearsal PR is created.

---

## 3. Complete 45/45 `H2-*` Requirement Coverage Matrix (AC 1)

*(P01 historical records in [HARNESS_RTM.json](../archive/phase-01/HARNESS_RTM.json) remain untouched; this matrix reflects verified current state at `7440b9b` + P10 evidence, distinguishing Owner-approved conditional deferrals from implemented capabilities.)*

| ID | Level | Implementation Path(s) & Revision | Verification / Evidence Ref | P10 Verdict | Blocker / `NOT_VERIFIED` Gap |
|---|---|---|---|---|---|
| `H2-INS-01` | V1 | `AGENTS.md` (`53` lines, `9,858 B`, `b52c0c0` + `7440b9b`) | `agent_context.py` (`0ff7d1c1...`), Fresh Session `5/5` (`db4efed7...`) | `PASS` | — |
| `H2-INS-02` | V1 | `AGENTS.md` (`53` lines; under `80–120` target), topic docs | `wc -l -c AGENTS.md`, Fresh Session `5/5` | `PASS` | `#425` remains OPEN for follow-up doc cleanup |
| `H2-INS-03` | V1/V2 | `AGENTS.md`, `docs/adr/README.md`, `snapshot.py`, `scope.py` (`b52c0c0`) | `test_snapshot.py`, `test_standards_policy.py` (`540/540`) | `PASS` | — |
| `H2-INS-04` | V1/V2 | `AGENTS.md §5`, `standards_policy.py`, `ADVANCED_PACK.md` (`b52c0c0`, `ed97ca9`) | `test_standards_policy.py`, `advanced_pack.py verify` (`35ac0a20...`) | `PASS` | — |
| `H2-INS-05` | V1/V2 | `agent_context.py`, `standards_policy.py`, `orchestrator.py` | `NEG-01`, `NEG-05`, `test_agent_context.py`, `test_standards_policy.py` | `PARTIAL` | Native CLI G0 is instruction-routed unless Host CLI invoked |
| `H2-INS-06` | V1/V2 | `ADVANCED_PACK.md`, `dependency_checks.py`, `QUALITY_SCORE.md` (`ed97ca9`) | `dependency_checks.py --domain all` (`234459f5...`), `test_dependency_checks.py` | `PASS` | `GO-BE-002` CI gate pending separate Go PR |
| `H2-INS-07` | V1 | `docs/adr/README.md`, `ADVANCED_PACK.md §4`, `docs/references/harness-engineering/` (`332e09e`, `b52c0c0`) | `advanced_pack.py verify`, `test_idf_baseline.py` | `PASS` | Historical TDMA docs retained read-only with superseded banners |
| `H2-TOL-01` | V1/V2 | `scripts/harness_doctor.py`, `orchestrator.py`, `mcp_server.py` (`dd2c302`, `2921a11`) | `harness_doctor.py --profile all --json`, `test_harness_doctor.py` | `PASS` | Optional MCP (`mcp==2.3.0`) not installed (`OPTIONAL_NOT_CONFIGURED`) |
| `H2-TOL-02` | V2/V3 | `p1/runtime_boundary.py`, `adapters/codex.py`, `orchestrator.py` | `NEG-06`, `test_p1_b_gates.py`, `test_adapters.py` | **`FAIL` (`P0`)** | Native Fast Lane Full Access is `SUPERVISED_ONLY` (`no_os_sandbox`); `espressif/idf:v6.1` absent |
| `H2-TOL-03` | V2 | `scope.py`, `quality_gates.py`, `standards_policy.py`, `pr_review_policy.py` | `NEG-02`, `NEG-03`, `test_scope.py`, `test_pr_review.py` | `PASS` | — |
| `H2-TOL-04` | V2 | `adapters/antigravity.py` (`run_bounded`), `orchestrator.py` (`cancel_run`), `observability.py` (`cleanup`) | `NEG-07`, `test_antigravity.py`, `test_observability.py` | `PASS` | Native UI process control remains operator-supervised |
| `H2-TOL-05` | V2 | `adapters/antigravity.py`, `adapters/codex.py`, `pr_review.py` | `test_adapters.py`, `test_antigravity.py`, live `agy` Fresh Session | `PARTIAL` | Live `codex` multi-model execution `NOT_VERIFIED` |
| `H2-ENV-01` | V2 | `scripts/setup_harness.sh`, `scripts/harness_doctor.py` (`dd2c302`) | `setup_harness.sh --profile core --smoke` (`f3afe8df...`), `test_harness_doctor.py` | `PARTIAL` | `--smoke` fails (`exit=1`) because baseline `#424` `SECRET-SCAN` fails on `main` |
| `H2-ENV-02` | V2 | `firmware/esp-idf-version.txt` (`v6.1`), `.go-version` (`1.27.3`), `toolchains/` (`dd2c302`) | `harness_doctor.py --profile all --json`, `test_toolchain.py` | **`FAIL` (`P1`)** | `espressif/idf:v6.1` & `golang:1.27.3-alpine` images missing; host Go `1.27.1 != 1.27.3`; `#427` OPEN |
| `H2-ENV-03` | V1/V2 | `AGENTS.md`, `harness-fast-lane.md`, `check.py`, `setup_harness.sh` | `check.py --profile quick`, `harness_doctor.py` | `PASS` | — |
| `H2-ENV-04` | V1/V2 | `quality_gates.py`, `scripts/verify_no_secrets.py`, `check.py` | `verify_no_secrets.py` (`exit=1`, `845569d7...`), `gofmt` (`b7cada7b...`) | **`FAIL` (`P0`)** | `#424` `SECRET-SCAN` false positives (`6` files) & `rf_tracker.go:137-145` `gofmt` drift unresolved on `main` |
| `H2-ENV-05` | V2 | `harness_doctor.py` (`env_isolation`), `p1/runtime_boundary.py`, `check.py` (`--allow-bench`) | `test_harness_doctor.py`, `test_check.py`, `NEG-06` | `PASS` | Native interactive CLI relies on operator discipline (`SUPERVISED_ONLY`) |
| `H2-STA-01` | V2 | `feature_state.py`, `docs/harness/features/schema.json` (`8bb1a26`) | `test_feature_state.py`, `feature_state.py session-start` (`dee3c74b...`) | `PASS` | — |
| `H2-STA-02` | V2 | `feature_state.py` (`WIPViolation`), `orchestrator.py`, `overhead.py` (`queue-demo`) | `overhead_queue_demo.json` (`ac4e0144...`), `test_feature_state.py` | `PASS` | — |
| `H2-STA-03` | V2 | `feature_state.py` (`HostVerificationProof`, `verify_host_gate_evidence`), `p1/state.py` | `NEG-03`, `test_feature_state.py` | `PASS` | In-process proof seal is API guard, not OS sandbox |
| `H2-STA-04` | V1/V2 | `ADVANCED_PACK.md §2`, `advanced_pack.py`, `feature_state.py` (`checkpoint`) | `advanced_pack.py verify`, `test_advanced_pack.py`, Fresh Session `5/5` | `PASS` | — |
| `H2-STA-05` | V2/V3 | `feature_state.py`, `p1/worktrees.py`, `orchestrator.py` (`reconcile_run`) | `golden_journey.json` (`dd06189d...`), `test_orchestrator.py` | `PARTIAL` | Local recovery verified; cross-machine recovery `NOT_VERIFIED` |
| `H2-STA-06` | V2 | `p1/state.py` (`Journal`), `scope.py`, `feature_state.py` (one-way export) | `test_feature_state.py`, `test_p1_state.py`, `test_observability.py` | `PASS` | — |
| `H2-FBK-01` | V2 | `check.py` (`--profile`, `--freeze-checks`, `--verify-frozen`), `ci-agent-harness.yml` | `check_quick.json` (`a9c4ea34...`), `unittest` `540/540`, `tests/contract` `15/15`, `tests/unit` `44/44` | `PARTIAL` | `check.py` blocked by `#424`; Actions `OWNER_WAIVED`; clean-worktree firmware/web builds `NOT_RUN` |
| `H2-FBK-02` | V2 | `quality_gates.py`, `check.py`, `feature_state.py` | `quality_gates_base.json` (`4b097fc8...`), `NEG-03`, `test_quality_gates.py` | `PARTIAL` | Receipt authorship unauthenticated under interactive Full Access (`SUPERVISED_ONLY`) |
| `H2-FBK-03` | V2 | `pr_review.py`, `pr_review_policy.py`, `adapters/antigravity.py`, `snapshot.py` | `test_pr_review.py`, `test_snapshot.py`, P10 Fresh Auditor | `PARTIAL` | Same-vendor `agy` auditor limitation; P08-E delta audit closed via P10 consolidation |
| `H2-FBK-04` | V2 | `dependency_checks.py`, `quality_gates.py`, `scope.py` | `dependency_checks.json` (`234459f5...`), `test_dependency_checks.py` | `PASS` | — |
| `H2-FBK-05` | V2/V3 | `observability.py` (`golden-journey`, `runtime-map`), `check.py` | `golden_journey.json` (`dd06189d...`), `runtime_map.json` (`103c49bf...`) | `PARTIAL` | Disposable software golden journey PASS; live PG/MQTT/HIL/RF `NOT_VERIFIED` |
| `H2-FBK-06` | V2 | `observability.py` (`record-checks`, `query`, `runtime-map`), `p1/state.py` | `test_observability.py`, `runtime_map.json` | `PASS` | — |
| `H2-FBK-07` | V1/V2 | `docs/QUALITY_SCORE.md`, `advanced_pack.py`, `audit.schema.json` | `advanced_pack.py verify` (`35ac0a20...`), `test_advanced_pack.py` | `PASS` | Harness grade remains `C` while `#424` is open |
| `H2-FBK-08` | V2 | `overhead.py`, `improvement.py`, `FINAL_ACCEPTANCE_REPORT.md` (`077233f`, `29e4cc0`) | `overhead_benchmark.json` (`4445269b...`), `imp_demo.json` (`6e01f64a...`) | `PARTIAL` | Controlled fixtures PASS; live multi-model `REPRESENTATIVE_TASK` & human bandwidth `NOT_VERIFIED` |
| `H2-FBK-09` | V2 | `orchestrator.py` (bounds/stop), `PATTERN_ASSESSMENT.md` (`#448`/`#449`) | `NEG-07`, `test_orchestrator.py`, Owner comments `#448`/`#449` | `PASS` *(Core)* / `OWNER_APPROVED_CONDITIONAL_DEFERRAL` *(Graph)* | Live token metering `NOT_VERIFIED` |
| `H2-GOV-01` | V2 | `harness-fast-lane.md`, `orchestrator.py`, `pr_review.py`, `quality_gates.py` | `test_orchestrator.py`, `test_pr_review.py`, Issue `#450` Draft PR cycle | `PARTIAL` | GitHub Actions `OWNER_WAIVED`; `#424` blocks `AUTO_CHECK_PASS` |
| `H2-GOV-02` | V1/V2 | `HARNESS_SPEC.md`, `HARNESS_MASTER_PLAN.md`, `HARNESS_RTM.json`, `EVIDENCE_MANIFEST.json` | `HARNESS_RTM.json` & `EVIDENCE_MANIFEST.json` `p10_evidence_linkage`, `git revert` rollback path | `PASS` | — |
| `H2-GOV-03` | V2 | `observability.py` (`fresh-session-eval`, `cleanup`), `feature_state.py` (`session-close`) | Live `agy` Fresh Session `5/5` (`db4efed7...`), `test_observability.py` | `PASS` | — |
| `H2-ORC-01` | V2 | `orchestrator.py` (`admit_run`, `dispatch_role`, `cancel_run`), `p1/cli.py`, `p1/state.py` | `test_orchestrator.py`, `NEG-04`, `NEG-07` | `PASS` *(Software)* | Native UI entrypoints cannot be mechanically forced without Host CLI invocation |
| `H2-ORC-02` | V2 | `orchestrator.py` (`authorize_role_action`), `pr_review.py`, `adapters/` | `NEG-04`, `NEG-05`, `test_orchestrator.py` | `PARTIAL` | Logical ACLs PASS; OS sandbox absent in Native Fast Lane (`H2-TOL-02`) |
| `H2-ORC-03` | V2 | `orchestrator.py` (`run_maker_checker_loop`, `run_pilot_scenarios` `>=5` rounds) | `test_orchestrator.py`, `pilot_scenarios.json` | `PARTIAL` | Controlled fixture `>=5`-round loop PASS; live multi-model loop `NOT_VERIFIED` |
| `H2-ORC-04` | V2 | `audit.schema.json`, `adapters/antigravity.py` (`validate_rubric`), `pr_review.py` (`calibrate_rubric`) | `test_pr_review.py`, `test_antigravity.py` | **`FAIL` (`P1` / `NOT_VERIFIED`)** | Schema & calibration logic verified on synthetic data; **0 real human-labeled calibration rounds (`OD-09`) executed** |
| `H2-ORC-05` | V2/V3 | `orchestrator.py` (`reconcile_run`, `assess_process_liveness`), `p1/state.py` | `test_orchestrator.py`, `recovery_scenarios.json` | `PARTIAL` | Local crash/restart recovery PASS; cross-machine recovery `NOT_VERIFIED` |
| `H2-ORC-06` | V1 | `PATTERN_ASSESSMENT.md`, `orchestrator.py`, `#448`/`#449` Owner comments | Owner-approved conditional deferral (`#448#issuecomment-7243178700`) | **`OWNER_APPROVED_CONDITIONAL_DEFERRAL`** | Core P08 retained; dynamic graph/fan-out deferred (`2/5` criteria met) |
| `H2-ORC-07` | V2 | `overhead.py`, `orchestrator.py` (`phase_timings`, `max_active_global=1`) | `overhead_benchmark.json` (`4445269b...`), `overhead_queue_demo.json` (`ac4e0144...`) | `PARTIAL` | Fixture VCR/coordination/WIP=1 verified; `tokens_used`, `cost_usd`, `human_review_person_min` `NOT_VERIFIED` |
| `H2-ORC-08` | V1 | `PATTERN_ASSESSMENT.md`, `orchestrator.py` (`PolicyError`), `overhead.py` (`WIP=1`) | Owner-approved conditional deferral (`#449#issuecomment-7243179209`), `NEG-07` | **`OWNER_APPROVED_CONDITIONAL_DEFERRAL`** | Level 5 Fleet deferred (`WIP=1` retained); do not claim L5 |
| `H2-FBK-10` | V2 | `improvement.py`, `EXPERIMENT_LOG.md`, `p1/state.py` (`improvement_experiments`) | `imp_demo.json` (`6e01f64a...`), `test_improvement.py` | `PARTIAL` | Controlled `KEEP`/`REJECT` replay PASS; live provider experiment `NOT_VERIFIED` |
| `H2-FBK-11` | V2 | `improvement.py` (`TamperingError`, `UnauthorizedPromotionError`, `holdout_cases.json`) | `imp_demo.json` (`EXP-DEMO-GAMING-003` REJECT), `test_improvement.py` | `PASS` *(Fixture)* | Live multi-model holdout trials `NOT_VERIFIED` |

---

## 4. P10 Benchmark Replay, Variability & Calibration Assessment (AC 4 & AC 5)

### 4.1 Matched Benchmark Rerun on `7440b9b` (`P08E-COHORT-MATCHED-V1`, `N=3`)
- **Command:** `python3 scripts/agent_harness/overhead.py benchmark --repo . --journal /tmp/.../bench_journal.sqlite --evidence-dir /tmp/.../bench_evidence --repetitions 3` (`exit=0`, `status: VERIFIED`, `trial_count: 18`, `report_sha256: a449fd5374fbf8f3179302d52654818c2fc3bacc7aa63159b538813ab29d0eea`).
- **Cohort Coverage (`P01 §7.1`):**
  - Executed (`3/7`): `T-DOC-01` (clean docs), `T-CON-01` (recoverable round-1 defect), `T-REC-01` (unrecoverable repeated failure).
  - Explicitly `UNAVAILABLE` (`4/7`): `T-FW-01`, `T-FW-02` (`espressif/idf:v6.1` absent, `#427`, no RF/HIL bench `#169`), `T-GO-01` (`rf_tracker.go` `gofmt` drift, Go `1.27.1 != 1.27.3`, live PG/MQTT `NOT_RUN`), `T-WEB-01` (`#424` `SECRET-SCAN` false positive).
  - Blind Holdouts (`2/2`): `P10-HOLDOUT-01` (FW↔MQTT), `P10-HOLDOUT-02` (Go Auth/RBAC) — **preserved untouched** (no live provider + toolchain available for unbiased non-fixture execution; oracle never exposed to Maker).
- **Comparison (`P08-E` `077233fc` vs. `P10` `7440b9b` rerun):**

| Metric | P08-E Seq / Orch (`077233fc`) | P10 Seq / Orch (`7440b9b`) | Variability & Honest Interpretation |
|---|---|---|---|
| **VCR** | `0.333` (`3/9`) / `0.667` (`6/9`) | `0.333` (`3/9`) / `0.667` (`6/9`) | **Invariant (`+100%`):** `T-CON-01` rescued `0/3 -> 3/3`. |
| **Elapsed Wall (`s`)** | `8.152` / `17.663` (`+116.67%`) | `13.650` / `22.353` (`+63.76%`) | Sub-second Python subprocess fixture wall time varies with host scheduling (`Seq mean 0.906s -> 1.517s`). |
| **Verified Throughput (`slices/min`)** | `22.080` / `20.382` (`-7.69%`) | `13.187` / `16.105` (`+22.13%`) | Sign flip proves sub-second fixture wall-time throughput is noise-sensitive; cannot claim speedup from fixture timing alone. |
| **Rounds / Retries** | `9 / 0` vs `21 / 12` | `9 / 0` vs `21 / 12` | **Invariant:** confirmation + bounded retries add `+12` rounds. |
| **Context Injected (`B`)** | `1,122` / `4,068` (`+262.57%`) | `1,122` / `4,068` (`+262.57%`) | **Invariant:** multi-round context injection grows `3.63x`. |
| **Escaped Defects / Safety Regressions** | `0` / `0` | `0` / `0` | **Invariant:** zero false completions or gate bypasses. |
| **`tokens_used` / `cost_usd` / `human_review_person_min`** | `NOT_VERIFIED` | `NOT_VERIFIED` | Unavailable in fixture mode (`agy` Fresh Session `5/5` measured `41,431` tokens separately; `cost_usd` `NOT_VERIFIED`). |

### 4.2 OD-10 Replay & Rubric Calibration Check (`AC 5`)
- **OD-10 Replay (`improvement.py demo`):** Replayed cleanly on `7440b9b` (`6e01f64a007e965d524f444326e13e7feaa7d5f4f219b56c00a8b34e680ca770`): `EXP-DEMO-KEEP-001` (`KEEP` / `QUALIFYING_IMPROVEMENT` / `FIXTURE_ONLY_NOT_PROMOTABLE`), `EXP-DEMO-REJECT-002` (`REJECT` / `INSUFFICIENT_IMPROVEMENT_OR_REGRESSION`), and `EXP-DEMO-GAMING-003` (`REJECT` / `TAMPERING_OR_METRIC_GAMING`); owned disposable workspaces cleaned (`workspaces_cleaned: true`).
- **Maker–Checker Rubric (`OD-09`):** `pr_review.py --calibrate-rubric` enforces `3–5` tuning rounds, `>= 0.80` blind held-out agreement, and hard-gate non-override, and fails closed (`NOT_VERIFIED`) when `independent_provider_available=false` or human labels are missing. **No Owner-approved human-labeled dataset exists in the repository**; therefore `human_rubric_calibration` remains **`NOT_VERIFIED`**.

---

## 5. Caller / Import Audit & Minimal Consolidation Proposals (AC 5)

Static AST import analysis across all `33` Python modules (`26,660` lines) under `scripts/agent_harness/` and `tests/agent_harness/` confirms:

| Module / Group | Lines | Production Importers | Test Importers | P10 Disposition & Rationale |
|---|---|---|---|---|
| **Core Active Host & Control Plane** (`agent_context`, `standards_policy`, `scope`, `check`, `dependency_checks`, `quality_gates`, `pr_review`, `pr_review_policy`, `feature_state`, `observability`, `orchestrator`, `improvement`, `overhead`, `advanced_pack`, `p1/state`, `p1/worktrees`, `p1/process`, `adapters/*`, `toolchains/*`) | `24,782` | Active interconnected Host CLI & control-plane graph | Covered across `29` test suites (`540` tests) | **RETAIN:** Load-bearing Host gates, `Journal` CAS state, and P08 control plane. `orchestrator.py` (`4,750` lines) is cohesive internally; splitting it without an approved modularity Issue adds churn without verified runtime gain. |
| **Legacy P1 Simulation (`p1/pilot.py`, `p1/pilot_demo.py`)** | `333` | `p1/pilot_demo.py -> p1/pilot.py` only (`0` active callers) | `test_p1_b2_pilot.py` | **CANDIDATE_ARCHIVE_IN_FOLLOWUP_ISSUE:** Superseded by `orchestrator.py` (`run_maker_checker_loop`, `run_pilot_scenarios`). Retain untouched in `#450` (zero runtime impact); remove only in a dedicated cleanup Issue after verifying `test_p1_b2_pilot.py` parity coverage in `test_orchestrator.py`. |
| **Legacy P1 Single-Step Helpers (`p1/draft_preview.py`, `p1/host_gate.py`)** | `140` | `0` production importers | `test_p1_b_supervision.py`, `test_p1_b_gates.py` | **CANDIDATE_CONSOLIDATE_IN_FOLLOWUP_ISSUE:** Superseded by `pr_review.py` + `check.py` + `quality_gates.py`. Verify parity assertions in `test_check.py`/`test_pr_review.py` before deprecation. |
| **Compatibility Entrypoints (`run.py`, `p1/cli.py`)** | `1,821` | `0` production importers (standalone CLI scripts) | `test_orchestrator.py`, `test_feature_state.py`, `test_observability.py`, `test_p1_worktrees.py` | **RETAIN_COMPATIBILITY:** `run.py` and `p1/cli.py` remain documented compatibility wrappers (`harness-fast-lane.md §3`); `p1/cli.py` is the active CLI surface for `admit`, `resume`, `reconcile`, `signals`, `experiment`, `overhead`. |
| **Disabled Enterprise Job (`p1/auto_issue.py`) & Opt-in MCP (`mcp_server.py`, `mcp_host.py`, `mcp_smoke.py`)** | `522` | `mcp_server.py -> mcp_host.py` only | `test_auto_issue.py`, `test_mcp_host.py` | **RETAIN_DISABLED / OPTIONAL:** `p1/auto_issue.py` is intentionally fail-closed behind `HARNESS_ENTERPRISE_READY`; `mcp_*` is opt-in read-only (`--install-mcp`). |

- **Rollback & Parity Guardrail for Proposed Cleanup:** Any future removal of `p1/pilot.py`, `p1/pilot_demo.py`, `p1/draft_preview.py`, or `p1/host_gate.py` must (1) run in a separate scoped Issue, (2) verify zero remaining external script/CI callers, (3) confirm parity coverage of every invariant in `test_orchestrator.py` / `test_check.py` / `test_pr_review.py`, and (4) keep single-commit `git revert` rollback. **No code was deleted in Issue `#450`.**

---

## 6. Exact Blockers & Prioritized Minimal Next Actions (AC 6)

| Priority | Blocker / Gap | Exact File / Trigger | Owner / Next Authorized Issue |
|---|---|---|---|
| **1 (`P0`)** | `SECRET-SCAN` false positives block `quality_gates.py`, `check.py`, `setup_harness.sh --smoke`, and `AUTO_CHECK_PASS` | `clients/web-dashboard/tests/integration.test.ts:31` + 5 files in `verify_no_secrets.py` | **Security / Harness Owner — existing OPEN Issue [#424](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/424)** (do not create duplicate Issue). |
| **2 (`P1`)** | `gofmt` doc-comment drift fails Go formatting check | `backend-go/internal/presence/rf_tracker.go:137-145` | **Backend Go Owner** — next scoped `backend-go/` PR (`gofmt -w`, plus `GO-BE-002` CI gate). |
| **3 (`P1`)** | Missing offline `espressif/idf:v6.1` & `golang:1.27.3-alpine` images; host Go `1.27.1 != 1.27.3` | `harness_doctor.py --profile all` (`ready: false`) | **Infra / Harness Owner — existing OPEN Issue [#427](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/427)** (pull/pin images and verify `--network=none` clean-worktree builds). |
| **4 (`P0` / `OD-04`)** | Native Fast Lane Full Access is `SUPERVISED_ONLY` (`H2-TOL-02`) | `.agent-harness/security/provider-decision.md` | **Owner / Security Review** — either enforce disposable container/VM worker runtime or formalize bounded `OD-04` exception policy. |
| **5 (`P1` / `OD-09`)** | Human rubric calibration (`3–5` rounds + held-out dataset) & live `REPRESENTATIVE_TASK` / human bandwidth telemetry `NOT_VERIFIED` | `pr_review.py --calibrate-rubric`, `P10-HOLDOUT-01/02`, `T-FW-01/02`, `T-GO-01`, `T-WEB-01` | **Owner (`khanhpn308`)** — triggered **only after** `#424` and `#427` clear; authorize next improvement/calibration Issue (`EXP-P10-CAL-01`) to calibrate `OD-09`, run live multi-model trials, and measure `human_review_person_min`. |
| **Separate** | Product Release Gates `G1–G6` (`#169`, `#175`, `#411`, `#341`, `#80`, `D01..D13`) | Product hardware / HIL / RF / E2E | **Embedded / RF / Product Owners** — strictly independent of Harness acceptance. |
