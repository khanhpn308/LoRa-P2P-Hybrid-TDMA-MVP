# 02 — Swarm Execution Plan & Wave DAG

- **Execution Topology:** 9-Wave Directed Acyclic Graph (`T-00 .. T-10`) inside `$WT` (`experiment/542-network-viz-redesign`)
- **Source of Truth:** `/home/khanh/.gemini/antigravity/brain/68d0453b-17ed-4913-8499-affc069eb998/scratch/harness_state.json`

---

## 1. Wave 0..8 Execution DAG

```mermaid
flowchart LR
  T00["Wave 0: T-00 Bootstrap & G0 (AG-00, AG-13)"] --> T01["Wave 1: T-01 Repo Discovery (AG-01)"]
  T00 --> T02["Wave 1: T-02 UX Research (AG-02)"]
  T00 --> T03["Wave 1: T-03 Baseline Evidence (AG-11/12)"]
  T01 --> T04["Wave 2: T-04 Design Tokens, Arch & Anim Spec (AG-03/04/08)"]
  T02 --> T04
  T03 --> T04
  T04 --> T05["Wave 3a: T-05 Shared Core & 1..100 Fixtures (AG-08 + AG-11)"]
  T05 --> T06A["Wave 3b: T-06A Concept A (AG-05)"]
  T05 --> T06B["Wave 3b: T-06B Concept B (AG-06)"]
  T05 --> T06C["Wave 3b: T-06C Concept C (AG-07)"]
  T06A --> T07["Wave 4: T-07 Preview Route & Sidebar Sync (AG-09)"]
  T06B --> T07
  T06C --> T07
  T07 --> T08["Wave 5: T-08 Tests, 1..100 Perf & CDP Evidence (AG-10 + AG-11/12)"]
  T08 --> T09["Wave 6: T-09 Independent Design & Code Review (AG-14 + AG-15)"]
  T09 --> T10["Wave 7-8: T-10 Refinement & Human Acceptance Gate (AG-13 + AG-00)"]
```

| Wave | Task ID | Scope & Key Deliverables | Dependencies | Checkpoint / Exit Gate |
|---|---|---|---|---|
| **Wave 0** | `T-00` | G0 Gate, isolated worktree, swarm bootstrap, governance docs `00_..03_` | — | `HOST_CONTEXT_LOADED`, clean `$WT`, `00_..03_` verified |
| **Wave 1** | `T-01`, `T-02`, `T-03` | Parallel discovery: `04_REPOSITORY_DISCOVERY.md`, `06_UI_REFERENCE_RESEARCH.md`, `05_BASELINE_ASSESSMENT.md` + baseline test/lint/build logs + 3 baseline 1440x900 PNGs | `T-00` | All 3 Wave 1 docs + baseline screenshots verified |
| **Wave 2** | `T-04` | Unified Design Direction, tokens, shared rendering contracts, 4-phase packet animation spec, Concept A/B/C briefs | `T-01`, `T-02`, `T-03` | Specs reviewed by Coordinator before coding |
| **Wave 3a** | `T-05` | Shared visualization core, event-driven packet animation engine, deterministic 1..100 node fixtures | `T-04` | Unit tests pass; zero edits to prod `/network-map` |
| **Wave 3b** | `T-06A`, `T-06B`, `T-06C` | Parallel isolated implementations of Concept A (Minimal Signal Flow), Concept B (Curved Data Stream), Concept C (RF Radar Network) | `T-05` | Each concept compiles & exports clean adapter |
| **Wave 4** | `T-07` | Isolated `/dev/network-visualization-preview` route + Concept A/B/C switcher + sidebar sync + 1/10/25/50/100 node density controls | `T-06A`, `T-06B`, `T-06C` | Preview route renders cleanly in Light/Dark & Demo |
| **Wave 5** | `T-08` | Unit tests, lint, webpack/next build, 1..100 node FPS/DOM/frame-time profiling, CDP screenshots for A/B/C | `T-07` | Perf evidence & screenshots archived under `evidence/` |
| **Wave 6** | `T-09` | Independent Design Review (100-pt rubric) & Independent Code Review (different reviewer roles, read-only audit) | `T-08` | Rubric score + findings report recorded |
| **Wave 7–8** | `T-10` | Refinement loop (target `>=85/100`, `0` Critical/High findings), final docs packaging, and human acceptance handoff | `T-09` | **`READY_FOR_HUMAN_DESIGN_ACCEPTANCE`** |

---

## 2. File-Ownership Isolation Rules (Zero Concurrent Write Conflicts)

1. **Disjoint Write Sets:** No two active workers may own or write to the same file simultaneously.
   - Wave 0/1 docs: `repo-analyst` owns `04_*`; `ux-researcher` owns `06_*`; `baseline-evidence` owns `05_*`, `evidence/baseline/*`, `evidence/tests/baseline_*`, and `00_..03_*` sequentially.
   - Wave 3b concepts: `concept-a`, `concept-b`, and `concept-c` each own strictly separate concept directories/files and evidence folders (`evidence/concept-a/`, `evidence/concept-b/`, `evidence/concept-c/`).
2. **Shared Core Freeze Before Fan-Out:** Wave 3b (`T-06A/B/C`) does not begin until `T-05` (shared core & contracts) is frozen and verified.
3. **Production `/network-map` Non-Regression Boundary:** Workers must NOT modify production `/network-map` behavior or break existing `data-testid` contracts (`spatial-viewport`, `layer-01..07`, `marker-*`, `network-link-*`, `signal-wave-*`, `node-list-*`), `<5.0px` click vs `>=5.0px` drag FSM, `MAX_ACTIVE_ANIMATIONS = 24`, or 0-write Demo Mode.

---

## 3. Checkpoints, Recovery & Mandatory Human Acceptance Gate

- **Checkpoints & Stall Monitoring:** `@monitor` watches for stalls; Coordinator updates `harness_state.json` at every wave boundary.
- **Recovery / Re-Verification:** Any scope or contract adjustment in Wave 3+ triggers re-verification of unit tests (`npm test`), `npm run lint`, and impacted CDP visual checks.
- **Mandatory Gate (`READY_FOR_HUMAN_DESIGN_ACCEPTANCE`):** Reaching `>=85/100` with `0` Critical/High findings in Wave 7 unlocks `READY_FOR_HUMAN_DESIGN_ACCEPTANCE` for human comparison of Concepts A, B, and C on `/dev/network-visualization-preview`. **Zero auto-promotion** to production `/network-map` and **zero auto-merge** to `main` are permitted without explicit human owner selection and approval.
