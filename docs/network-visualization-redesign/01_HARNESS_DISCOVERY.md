# 01 — Harness & Swarm Capabilities Discovery

- **Repository Harness Root:** `scripts/agent_harness/` & `docs/agent_harness/`
- **Authoritative SOP:** [`docs/agent_harness/workflows/harness-fast-lane.md`](../../docs/agent_harness/workflows/harness-fast-lane.md) (`SOP v1.2 — Native Harness Fast Lane`, `SUPERVISED_ONLY`)

---

## 1. Verified Agent Harness Components

1. **G0 Host Context Gate (`scripts/agent_harness/agent_context.py` -> `core/agent_context.py`):**
   - Verifies tracked `AGENTS.md` bytes (`12,757`), Git blob SHA (`717136e6c730d4758a252934fc1e03634f136083`), and SHA-256 (`438812a1808eeccc2b40cf1974e11c074d97e51e8d08b5b4d0391136439ddc8b`), returning `HOST_CONTEXT_LOADED`.
   - Fails closed (`BLOCKED`) on missing, dirty, symlinked, or drifted `AGENTS.md`.
2. **Quality, Scope & Standards Tooling (`scripts/agent_harness/`):**
   - `scope.py` — Enforces allowlist path boundaries (`Target Directories (allowed paths)`).
   - `quality_gates.py` & `check.py` — Runs Host-verified checks (`--profile quick|software|integration`) and emits external evidence manifests/receipts before and after audit.
   - `dependency_checks.py`, `feature_state.py`, `pr_review.py`, `observability.py`, `orchestrator.py` — Session continuity (`WIP=1` / CAS transitions), bounded redacted logging, and PR acceptance tooling.
   - Note: For frontend/docs-only work under `$WT/clients/web-dashboard/` and `$WT/docs/network-visualization-redesign/`, C/Go standard IDs (`C_CODING_STANDARD_V2.md`, `GO_BACKEND_ENGINEERING_STANDARD_V2.md`) are omitted unless cross-component C/Go changes occur (`AGENTS.md` §4).

---

## 2. Verified Antigravity Native Swarm Orchestration

- **Title:** `LoRa Network Visualization Redesign` (`board: local`)
- **Tools Available & Verified:**
  - `swarm` (`status`, `models`, `add`, `model`, `kill`, `title`) — Spawns role-named workers pinned to specific models, supports `workspace: inherit|share|branch`, and manages lifecycle.
  - `post_message` / `read_board` / `swarm_wait` — Shared sequential message board (`seq`-ordered) with `@name` wakeup doorbells and zero-token `swarm_wait` idling.
  - `swarm_monitor` skill — Stall-detection worker (`@monitor`) monitoring board progress.
- **Task State Schema (`/home/khanh/.gemini/antigravity/brain/68d0453b-17ed-4913-8499-affc069eb998/scratch/harness_state.json`):**
  - Supports lifecycle states `PENDING`, `READY`, `RUNNING`, `REVIEW_REQUIRED`, `BLOCKED`, `FAILED`, `VERIFIED`, `COMPLETED`, explicit `dependencies` DAG edges, and per-task `requested_model` vs `actual_model` tracking.

---

## 3. Verified Browser & Test Automation Tooling

- **Unit Test Runner:** `node --test --experimental-strip-types tests/*.test.ts` (`109` tests / `34` suites passing at baseline).
- **Linter:** `eslint .` (`EXIT_CODE: 0` at baseline).
- **Zero-Dependency Chrome CDP Driver:** [`clients/web-dashboard/e2e/cdp_driver.mjs`](../../clients/web-dashboard/e2e/cdp_driver.mjs) driving `/usr/bin/google-chrome` (`Chrome/155.0.8059.84`, CDP v1.3) using Node v22 built-in `WebSocket` and `fetch`. Supports:
  - Deterministic viewport sizing (`1440x900`, `1280x800`), DPR switching, Light/Dark theme toggling (`setTheme`), `prefers-reduced-motion` emulation (`setReducedMotion`), network capture (`startNetworkCapture` / `stopNetworkCapture` for 0-write verification), DOM/bounding-box measurement, and full-window PNG capture (`captureScreenshot`).
- **Full-Stack E2E Reference Suite:** [`clients/web-dashboard/e2e/spatial_fullstack_e2e.mjs`](../../clients/web-dashboard/e2e/spatial_fullstack_e2e.mjs) (`E2E-01..E2E-25`).

---

## 4. Honest Limitations & Environment Constraints

1. **Turbopack Worktree Symlink Constraint (Observed in Baseline):** `$WT/clients/web-dashboard/node_modules` is a symlink to the root repo's `clients/web-dashboard/node_modules`. Next.js `16.4.5` default `next build` (Turbopack) fails with exit code `1` because symlink targets outside `$WT/clients/web-dashboard` are rejected by Turbopack's hermetic filesystem root. Running `./node_modules/.bin/next build --webpack` inside `$WT/clients/web-dashboard` succeeds (`EXIT_CODE: 0`, all 13 routes compiled). Verification logs must distinguish `next build` (Turbopack) vs `next build --webpack` honestly, or run inside a worktree with materialized `node_modules` / Docker build context.
2. **Hardware & Air-Interface Boundary:** Without physical SX1276 nodes connected during UI preview waves, `HIL_VERIFIED` and `RF_VERIFIED` remain `NOT_VERIFIED`; browser validation covers `SIMULATION_VERIFIED` (synthetic Demo + deterministic 1..100 node fixtures) and live read-only UI inspection.
3. **Instruction Policy vs OS Isolation:** Native swarm routing is `SUPERVISED_ONLY`; file ownership isolation relies on strict per-agent allowlists in briefs rather than separate OS containers per agent.
