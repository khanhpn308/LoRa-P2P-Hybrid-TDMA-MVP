# 03 — Model Allocation, Escalation Policy & Execution Log

- **Swarm Title:** `LoRa Network Visualization Redesign`
- **Governing Policy:** Assign models from the live verified registry (`swarm{action:"models", all:true}`) matching task reasoning depth; record actual model IDs transparently with **zero silent model substitutions**.

---

## 1. Verified 3-Tier Live Model Registry

Observed live via `swarm{action:"models", all:true}` (`95%` quota remaining across all Gemini 4 tiers at bootstrap):

| Tier | Model ID | Display Name | Intended Workload Class |
|---|---|---|---|
| **Tier 1 — Architect / Coordinator / Reviewer** | `gemini-4-carbon-high` | Gemini 4 Carbon (High) | Swarm coordination (`AG-00`), system/animation architecture (`AG-03/04/08`), independent design & code review (`AG-14`, `AG-15`), stall monitor |
| **Tier 2 — Specialist Research & Implementation** | `gemini-4-neon-high` | Gemini 4 Neon (High) | Deep repo/pipeline analysis (`AG-01`), UX research (`AG-02`), Concept A/B/C builds (`AG-05..07`), preview integration (`AG-09`), performance engineering (`AG-10`) |
| **Tier 3 — Test, Evidence & Documentation** | `gemini-4-hydrogen-high` | Gemini 4 Hydrogen (High) | Baseline & QA test execution, CDP visual screenshot collection (`AG-11/AG-12`), governance & final documentation packaging (`AG-13`) |

---

## 2. Logical Role (`AG-00..AG-15`) to Swarm Member Mapping

| Logical Role | Swarm Member(s) | Model ID | Primary Phase / Responsibility |
|---|---|---|---|
| `AG-00` | `coordinator` | `gemini-4-carbon-high` | Wave orchestration, G0 verification, decision gates, state & non-regression enforcement |
| `AG-01 / AG-09 / AG-10` | `repo-analyst` | `gemini-4-neon-high` | Wave 1 (`04_REPOSITORY_DISCOVERY.md`), GSAP Spike (`#22`, `#26`), Option B Migration (`#33`), Phase 4 Preview Integration (`#43`), Phase 5 Perf (`#46`), Wave 7 shared fixes (`#58`) |
| `AG-02 / UI-06` | `ux-researcher` | `gemini-4-neon-high` | Wave 1 (`06_UI_REFERENCE_RESEARCH.md`), UI-06 `VizRealtimeSidebar.tsx` (`#32`), Wave 7 compact inspector (`#57`) |
| `AG-03 / AG-04 / AG-08 / AG-14` | `arch-anim` | `gemini-4-carbon-high` | Wave 2 Specs & Shared Core (`#11`), Phase 6 Independent Design Review Round 1 (`#51`) & Round 2 (`#67`), Wave 8 `20_FINAL_RECOMMENDATION.md` (`#69`) |
| `AG-05` | `concept-a` *(paused/killed Wave 3a)* -> `concept-a-v2` | `gemini-4-neon-high` | Concept A — Minimal Signal Flow (`#37`) & Wave 7 refinement (`#60`) |
| `AG-06` | `concept-b` *(paused/killed Wave 3a)* -> `concept-b-v2` | `gemini-4-neon-high` | Concept B — Curved Data Stream (`#39`) & Wave 7 refinement (`#61`) |
| `AG-07` | `concept-c` *(paused/killed Wave 3a)* -> `concept-c-v2` | `gemini-4-neon-high` | Concept C — RF Radar Network (`#38`) & Wave 7 refinement (`#59`) |
| `AG-11 / AG-12 / AG-13` | `baseline-evidence` | `gemini-4-hydrogen-high` | Wave 0 (`00_..03_`), Wave 1 Baseline (`05_BASELINE_ASSESSMENT.md`), Wave 2 Fixtures (`#16`), GSAP PoC CDP Verify (`#28`), Wave 3 `11_VISUAL_CONCEPTS.md` (`#42`), Wave 5 QA (`#49`), Wave 7 Re-Verify (`#64`), Wave 8 `18_ACCEPTANCE_MATRIX.md` & packaging |
| `AG-15` | `anim-reviewer` | `gemini-4-carbon-high` | Animation Library Audit (`#21`), `ADR-VIZ-004` + `MIGRATION_PLAN.md` (`#27`), Phase 7 Independent Code Review Round 1 (`#48`) & Round 2 (`#66`) |
| `Monitor` | `monitor` | `gemini-4-carbon-high` | Swarm stall detection (`swarm_monitor`) |

---

## 3. Escalation Policy (`Hydrogen -> Neon -> Carbon`)

1. **Trigger Conditions:**
   - Unexpected source bug, non-trivial TypeScript/React debugging, or architectural ambiguity encountered by a Tier 3 (`Hydrogen`) agent -> escalate to `@coordinator` for reassignment/handoff to `Neon` (`gemini-4-neon-high`) or `Carbon` (`gemini-4-carbon-high`).
   - Cross-concept contract conflict or complex animation timing failure encountered by a Tier 2 (`Neon`) agent -> escalate to `@coordinator` / `Carbon` (`arch-anim`).
   - Model quota exhaustion or capacity failure on any waiting worker -> switch via `swarm{action:"model", name, model}` with explicit reason logged below (zero silent substitutions occurred in this run).

---

## 4. Complete Wave 0..8 Model Execution Log

| Task / Wave | Seq | Agent | Logical Role | Requested Model | Actual Model | Status | Key Evidence / Deliverable |
|---|---:|---|---|---|---|---|---|
| `T-00` (Wave 0) | `#1` | `monitor` | Stall Monitor | `gemini-4-carbon-high` | `gemini-4-carbon-high` | Active | Swarm stall monitor |
| `T-01` (Wave 1) | `#2/#8` | `repo-analyst` | `AG-01` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `04_REPOSITORY_DISCOVERY.md` |
| `T-02` (Wave 1) | `#3/#6` | `ux-researcher` | `AG-02` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `06_UI_REFERENCE_RESEARCH.md` |
| `T-03` (Wave 1) | `#4/#5` | `baseline-evidence` | `AG-11/12` | `gemini-4-hydrogen-high` | `gemini-4-hydrogen-high` | **DONE** | `05_BASELINE_ASSESSMENT.md`, `baseline_test_lint_build.log`, `evidence/baseline/*.png` |
| `T-00` Docs (Wave 0) | `#7/#9` | `baseline-evidence` | `AG-13` | `gemini-4-hydrogen-high` | `gemini-4-hydrogen-high` | **DONE** | `00_EXECUTION_CONTEXT.md`, `01_HARNESS_DISCOVERY.md`, `02_SWARM_PLAN.md`, `03_MODEL_ALLOCATION.md` |
| `T-04/05` (Wave 2) | `#10/#11` | `arch-anim` | `AG-03/04/08` | `gemini-4-carbon-high` | `gemini-4-carbon-high` | **DONE** | `07_..10_*.md`, `decisions/ADR-VIZ-001..003.md`, shared core + `116/116` tests |
| `T-05` Fixtures | `#15/#16` | `baseline-evidence` | `AG-11` | `gemini-4-hydrogen-high` | `gemini-4-hydrogen-high` | **DONE** | `src/lib/spatial/viz/fixtures.ts`, `tests/spatial_viz_fixtures.test.ts` (`119/119` pass) |
| **Wave 3 Pause — Arch Review** | `#17/#20/#21` | `anim-reviewer` | `AG-15` | `gemini-4-carbon-high` | `gemini-4-carbon-high` | **DONE** | `21_ANIMATION_LIBRARY_EVALUATION_AND_AUDIT.md`, `ARCHITECTURE_REVIEW.md` *(early `concept-a/b/c` retired clean)* |
| **Wave 3 Pause — GSAP PoC** | `#18/#19/#22/#26` | `repo-analyst` | `AG-01/08` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `gsap@3.15.1` + `@gsap/react@2.1.2` spike, `before_vs_gsap_spike.json`, `GSAP_POC_REPORT.md`, `CUSTOM_VS_GSAP_COMPARISON.md` |
| **GSAP PoC CDP Verify** | `#23/#28` | `baseline-evidence` | `AG-11/12` | `gemini-4-hydrogen-high` | `gemini-4-hydrogen-high` | **DONE** | `gsap_poc_verification.log`, `evidence/gsap-poc/*.png` (6 captures) |
| **Decision Gate (`ADR-VIZ-004`)** | `#25/#27` | `anim-reviewer` | `AG-15` | `gemini-4-carbon-high` | `gemini-4-carbon-high` | **APPROVED** | `ARCHITECTURE_DECISION_RECORD.md` (Owner approved **Option B**), `MIGRATION_PLAN.md` |
| **Option B Migration (1..3)** | `#30/#33` | `repo-analyst` | `AG-01/08` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `packetOrchestrator.ts`, `GsapPacketFlowLayer.tsx`, `useGsapPacketEngine.ts` (`-1,062` LOC net) |
| **UI-06 Sidebar** | `#31/#32` | `ux-researcher` | `UI-06` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `VizRealtimeSidebar.tsx` |
| `T-06A` (Wave 3b) | `#34/#37` | `concept-a-v2` | `AG-05` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `ConceptAStage.tsx`, `conceptAMeta.ts`, `11A_CONCEPT_A_MINIMAL_SIGNAL_FLOW.md` |
| `T-06B` (Wave 3b) | `#35/#39` | `concept-b-v2` | `AG-06` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `ConceptBStage.tsx`, `conceptBMeta.ts`, `11B_CONCEPT_B_CURVED_DATA_STREAM.md` |
| `T-06C` (Wave 3b) | `#36/#38` | `concept-c-v2` | `AG-07` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `ConceptCStage.tsx`, `conceptCMeta.ts`, `11C_CONCEPT_C_RF_RADAR_NETWORK.md` |
| `T-07` (Wave 4) | `#40/#43` | `repo-analyst` | `AG-09` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `index.ts`, `network-visualization-preview/page.tsx`, `12_IMPLEMENTATION_REPORT.md`, `19_PREVIEW_GUIDE.md` |
| Wave 3 Synthesis | `#41/#42` | `baseline-evidence` | `AG-13` | `gemini-4-hydrogen-high` | `gemini-4-hydrogen-high` | **DONE** | `11_VISUAL_CONCEPTS.md` |
| `T-08` Perf (Wave 5) | `#44/#46` | `repo-analyst` | `AG-10` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | `phase5_perf_matrix.mjs`, `phase5_perf_results.json`, `14_PERFORMANCE_REPORT.md` |
| `T-08` Functional & Visual | `#45/#49` | `baseline-evidence` | `AG-11/12` | `gemini-4-hydrogen-high` | `gemini-4-hydrogen-high` | **DONE** | `13_FUNCTIONAL_TEST_REPORT.md`, `15_NON_REGRESSION_REPORT.md`, `phase5_functional_nonregression.log`, 14 PNGs |
| `T-09` Code Review (R1) | `#47/#48` | `anim-reviewer` | `AG-15` | `gemini-4-carbon-high` | `gemini-4-carbon-high` | **DONE** | `17_INDEPENDENT_CODE_REVIEW.md` (`0` Crit/High, `2` Med) |
| `T-09` Design Review (R1) | `#50/#51` | `arch-anim` | `AG-14` | `gemini-4-carbon-high` | `gemini-4-carbon-high` | **DONE** | `16_INDEPENDENT_DESIGN_REVIEW.md` (`A=88.5`, `B=84.0`, `C=83.5` -> `W7-01..07`) |
| `T-10` Wave 7 Refinements | `#52..#61` | `concept-a/b/c-v2`, `ux-researcher`, `repo-analyst` | `AG-05..09`, `UI-06` | `gemini-4-neon-high` | `gemini-4-neon-high` | **DONE** | Resolved `W7-01..W7-07` & `CR-F01..04,06,07` |
| `T-10` Wave 7 Re-Verify | `#62/#64` | `baseline-evidence` | `AG-11/12` | `gemini-4-hydrogen-high` | `gemini-4-hydrogen-high` | **DONE** | `wave7_reverification.log`, 14 refreshed PNGs, `13_FUNCTIONAL_TEST_REPORT.md` §5 |
| `T-09` Round 2 Reviews | `#63/#66`, `#65/#67` | `anim-reviewer` & `arch-anim` | `AG-15` & `AG-14` | `gemini-4-carbon-high` | `gemini-4-carbon-high` | **DONE** | `17_INDEPENDENT_CODE_REVIEW.md` §16 (`0` Crit/High/Med), `16_INDEPENDENT_DESIGN_REVIEW.md` §5 (`A=96.5`, `B=94.5`, `C=96.5`) |
| `T-10` Wave 8 Final Package | `#68`, `#69` | `baseline-evidence` & `arch-anim` | `AG-13` & `AG-04` | `Hydrogen` / `Carbon` | `Hydrogen` / `Carbon` | **DONE** | `18_ACCEPTANCE_MATRIX.md`, `03_MODEL_ALLOCATION.md`, `12_IMPLEMENTATION_REPORT.md` §6, `20_FINAL_RECOMMENDATION.md` |
