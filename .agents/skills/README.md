# Repository Skills Extension Point

**Status:** Extension point only — **no third-party skills are installed or automatically activated** (`AGENTS.md §5`, [ESP32_SKILL_GAP_ANALYSIS_PLAN.md](../../docs/agent_harness/knowledge/firmware/ESP32_SKILL_GAP_ANALYSIS_PLAN.md)).

## Governance & Policy

1. Any future repository skill MUST live under `.agents/skills/<skill-name>/` with a declarative, version-pinned manifest reviewed and approved through a scoped GitHub Issue.
2. Host skill routing is strictly independent of mandatory G0 `AGENTS.md` context and deterministic C/Go standard rule selection (`scripts/agent_harness/verification/standards_policy.py`).
3. Changes anywhere under `.agents/` automatically trigger `TOOLING-CHECK` and `SECURITY-CHECK` in `scripts/agent_harness/verification/quality_gates.py` and `.github/workflows/ci-agent-harness.yml`.
