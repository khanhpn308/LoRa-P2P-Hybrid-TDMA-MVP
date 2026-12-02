# Harness MCP Onboarding — Codex + AGY (Issue #95)

> **Status:** PROPOSED_OPTIONAL_BRIDGE (pending real WSL2 multi-client verification & Human Security Review).
> **Security Boundary:** Optional read-only P1 Host inspection (`harness_preflight`, `harness_status`, `harness_verify_candidate`); does **not** run Native Fast Lane coding tasks or authorize autonomous/signed execution.

## TRIGGER
- Explicit operator opt-in (`bash scripts/setup_harness.sh --install-mcp` or choosing MCP inside `--bootstrap`) to expose the 3 read-only P1 tools to installed Codex/AGY CLIs.

## INPUT
- Interactive operator confirmation (`INSTALL MCP`) or dry-run `--plan` (`python3 scripts/harness_mcp_setup.py --plan`).
- Existing Codex / AGY local MCP configuration files.

## REQUIRED_CONTEXT
- **Tier 1 (Hot):** [`AGENTS.md`](../../../AGENTS.md).
- **Tier 2 (Task):** This SOP + [`harness-onboarding.md`](harness-onboarding.md).
- **Tier 4 (Human-facing):** [`HARNESS_USER_GUIDE.md`](../HARNESS_USER_GUIDE.md).

## PRECONDITIONS
1. Python 3.11+ (`python3 -m venv` available) and optional `gh auth` (required only for `harness_preflight`).
2. Existing Codex (`codex mcp add`) and/or AGY (`~/.gemini/config/mcp_config.json`) installation; absent CLIs are recorded as `SKIP`.
3. Never run `--install-mcp` noninteractively (`--json` and noninteractive runs stay read-only) or as `root`.

## EXECUTE

### 1. Plan & Explicit Install
```bash
cd ~/projects/iot/LoRa-P2P-Hybrid-TDMA-MVP
python3 scripts/harness_mcp_setup.py --plan    # dry-run without mutations
bash scripts/setup_harness.sh --install-mcp    # interactive confirmation: INSTALL MCP
```
1. Creates/reuses isolated user venv at `~/.local/share/lora-harness/mcp-venv` (never inside Git working tree).
2. Installs pinned `mcp==2.3.0` with `pip --no-input` (requires network on first install; no `sudo`).
3. Launches temporary **stdio** MCP server to verify protocol negotiation, exact 3 tools in `tools/list`, and fail-closed `BLOCKED` on invalid Issue `#0` (offline, zero GitHub requests).
4. Registers `lora_harness`:
   - **Codex:** `codex mcp add lora_harness -- <venv-python> <server.py>` then re-reads config.
   - **AGY:** Updates only `mcpServers.lora_harness` in `~/.gemini/config/mcp_config.json` (creates `0600` backup and writes atomically `0600`).

### 2. MCP Tool Surface & Limits
| MCP Tool | Allowed Operation | Not Implied |
|---|---|---|
| `harness_preflight(issue_number)` | P1 `prepare` dry-run for scoped OPEN Issue (needs local `gh auth`) | No worktree, no code, no approval |
| `harness_status(run_id)` | Read existing Host SQLite journal (may touch WAL metadata outside repo) | No agent execution |
| `harness_verify_candidate(run_id)` | Read scope/hash check with trusted `host_gate.py` | No build/audit/security sign-off |

MCP does **not** create an Agent; `Chạy Issue #N` still runs via the Native Fast Lane Coordinator under `AGENTS.md` and [`harness-fast-lane.md`](harness-fast-lane.md).

### 3. Client Verification
Restart existing Codex/AGY sessions to reload MCP configs, check `codex mcp list` / `/mcp` in Codex TUI and `/mcp` in AGY, and run offline stdio smoke:
```bash
~/.local/share/lora-harness/mcp-venv/bin/python scripts/agent_harness/mcp_smoke.py scripts/agent_harness/mcp_server.py
```
Expected: `MCP_STDIO_SMOKE_PASS` (zero Issue mutations, Docker, edits, or RF tests).

## MUST_NOT
- Never overwrite conflicting `lora_harness` entries, malformed AGY JSON, or symlinked config files (`BLOCKED`).
- Never install Codex/AGY, request passwords/tokens, edit shell profiles, use `root` / `sudo pip`, add Docker permissions, initialize signers, start services, or push/merge PRs.
- Never treat separate CLI conversations or setup smoke as filesystem/credential/provider isolation or CI/Build/HIL/RF PASS.

## STOP_CONDITIONS
- Conflicting `lora_harness` config, malformed AGY JSON, symlinked config, or failed stdio smoke => **`BLOCKED`** (existing unrelated MCP configs preserved; client config untouched if smoke fails).

## OUTPUT_CONTRACT
- Setup plan/result summary reporting `SKIP` for missing CLIs, backup paths, `MCP_STDIO_SMOKE_PASS`, and `NOT_VERIFIED` for live interactive `/mcp` client connections until checked separately.

## VERIFICATION
```bash
bash -n scripts/setup_harness.sh
python3 -m unittest discover -s tests/agent_harness -p test_mcp_host.py -v
python3 -m unittest discover -s tests/agent_harness -p test_harness_mcp_setup.py -v
python3 -m unittest discover -s tests/agent_harness -v
python3 scripts/harness_mcp_setup.py --plan
git diff --check
```
*(Real WSL2 acceptance additionally requires live Codex/AGY `/mcp` evidence, config backup check, and independent security review; `OWNER_WAIVED` GitHub Actions != `CI_PASS`.)*

## HANDOFF
- Restart Codex/AGY, verify `/mcp` shows `lora_harness`, and proceed with Native Fast Lane commands (`Tạo Issue, yêu cầu: ...`, `Chạy Issue #N`, `Nghiệm thu PR #N`).
