"""Parity and structural layout tests for Issue #452/#453/#456 consolidation."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import unittest

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
HARNESS_DIR = REPO_ROOT / "scripts" / "agent_harness"
if str(HARNESS_DIR) not in sys.path:
    sys.path.insert(0, str(HARNESS_DIR))


class LayoutConsolidationParityTests(unittest.TestCase):
    def test_canonical_packages_and_role_files_exist_without_legacy_agent_harness(self):
        self.assertFalse((REPO_ROOT / ".agent-harness").exists())
        for obsolete in (
            ".agents/agents/c-structural-refactor.md",
            ".agents/agents/gocars-refactor",
            "docs/harness",
            "docs/standards",
            "docs/references/harness-engineering",
            "docs/QUALITY_SCORE.md",
            "docs/development/firmware/C_CODING_STANDARD_V2.md",
            "docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
            "docs/development/coding-standards.md",
            "docs/development/firmware/ESP32_LORA_ENGINEERING_PLAYBOOK.md",
            "docs/development/firmware/ESP32_SKILL_GAP_ANALYSIS_PLAN.md",
            "docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V1.0.md",
            "docs/audits/firmware/C_STANDARD_SOURCE_TRACEABILITY.md",
            "docs/audits/firmware/UPSTREAM_SKILL_AUDIT_ISSUE_102.md",
            "docs/adr/0005-verified-bounded-mandatory-rule-partitions.md",
            "docs/verification/agent-conformance-scenarios.md",
            "docs/verification/harness-pr-review-acceptance.md",
        ):
            self.assertFalse((REPO_ROOT / obsolete).exists(), f"Obsolete path still exists: {obsolete}")
        self.assertEqual(
            sorted(p.name for p in (REPO_ROOT / "docs/agent_harness/standards/firmware").glob("*.md")),
            ["C_CODING_STANDARD_V2.md"],
        )
        self.assertEqual(
            sorted(p.name for p in (REPO_ROOT / "docs/agent_harness/standards/backend-go").glob("*.md")),
            ["GO_BACKEND_ENGINEERING_STANDARD_V2.md"],
        )
        for rel in (
            ".agents/agents/harness-coordinator.md",
            ".agents/agents/worker.md",
            ".agents/agents/auditor.md",
            ".agents/skills/README.md",
            "docs/README.md",
            "docs/agent_harness/README.md",
            "docs/agent_harness/standards/standards-migration.md",
            "docs/agent_harness/standards/coding-standards.md",
            "docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md",
            "docs/agent_harness/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
            "docs/agent_harness/governance/provider-decision.md",
            "docs/agent_harness/governance/ADVANCED_PACK.md",
            "docs/agent_harness/governance/HARNESS_SPEC.md",
            "docs/agent_harness/governance/HARNESS_MASTER_PLAN.md",
            "docs/agent_harness/governance/PATTERN_ASSESSMENT.md",
            "docs/agent_harness/governance/adr/0005-verified-bounded-mandatory-rule-partitions.md",
            "docs/agent_harness/workflows/harness-fast-lane.md",
            "docs/agent_harness/workflows/harness-quality-gates.md",
            "docs/agent_harness/knowledge/firmware/ESP32_LORA_ENGINEERING_PLAYBOOK.md",
            "docs/agent_harness/knowledge/firmware/ESP32_SKILL_GAP_ANALYSIS_PLAN.md",
            "docs/agent_harness/references/harness-engineering/REFERENCE_INDEX.md",
            "docs/agent_harness/verification/QUALITY_SCORE.md",
            "docs/agent_harness/state/features/schema.json",
            "docs/agent_harness/archive/phase-01/EVIDENCE_MANIFEST.json",
            "docs/agent_harness/archive/standards/GO_BACKEND_ENGINEERING_STANDARD_V1.0.md",
        ):
            path = REPO_ROOT / rel
            self.assertTrue(path.is_file(), f"Missing canonical file: {rel}")
            self.assertFalse(path.is_symlink(), f"Unexpected symlink: {rel}")

        # Legacy p1/ internals removed except intentional p1/cli.py compatibility wrapper
        p1_files = sorted(p.name for p in (HARNESS_DIR / "p1").glob("*.py"))
        self.assertEqual(p1_files, ["__init__.py", "cli.py"])

    def test_normative_standards_hashes_and_pointer_non_duplication(self):
        from verification import standards_policy

        c_std = (REPO_ROOT / "docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md").read_bytes()
        go_std = (REPO_ROOT / "docs/agent_harness/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md").read_bytes()
        self.assertEqual(
            hashlib.sha256(c_std).hexdigest(),
            "23e1daf7225522ae6619ce051fdff048fc3c6c01910e566d0251bc11df711609",
        )
        self.assertEqual(
            hashlib.sha256(go_std).hexdigest(),
            "4d961a22ec6d2f5b8147c284972370324092c6c1124bbace933fc969dccd969d",
        )
        self.assertEqual(len(standards_policy.parse_standard(c_std, "C")), 112)
        self.assertEqual(len(standards_policy.parse_standard(go_std, "GO")), 156)

    def test_canonical_package_imports_and_cli_wrappers_parity(self):
        from core import agent_context, cli, orchestrator, run, scope, snapshot
        from experiments import improvement, overhead
        from observability import observability
        from state import feature_state, journal, worktrees
        from verification import (
            advanced_pack,
            check,
            dependency_checks,
            pr_review,
            pr_review_policy,
            quality_gates,
            standards_policy,
        )

        self.assertEqual(
            standards_policy.STANDARDS,
            {
                "C": "docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md",
                "GO": "docs/agent_harness/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
            },
        )
        self.assertIn("docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md", snapshot.REFERENCES)
        for mod in (
            agent_context, cli, orchestrator, run, scope, snapshot,
            improvement, overhead, observability, feature_state, journal,
            worktrees, advanced_pack, check, dependency_checks, pr_review,
            pr_review_policy, quality_gates, standards_policy,
        ):
            self.assertTrue(hasattr(mod, "__file__"))

        for rel in (
            "scripts/agent_harness/core/agent_context.py",
            "scripts/agent_harness/agent_context.py",
            "scripts/agent_harness/core/cli.py",
            "scripts/agent_harness/cli.py",
            "scripts/agent_harness/p1/cli.py",
            "scripts/agent_harness/verification/advanced_pack.py",
            "scripts/agent_harness/advanced_pack.py",
            "scripts/agent_harness/verification/check.py",
            "scripts/agent_harness/check.py",
            "scripts/agent_harness/observability/observability.py",
            "scripts/agent_harness/observability.py",
        ):
            res = subprocess.run(
                [sys.executable, str(REPO_ROOT / rel), "--help"],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            self.assertEqual(res.returncode, 0, f"{rel} --help failed: {res.stderr}")

    def test_standards_routing_c_go_and_docs_negative_parity(self):
        import shutil
        import tempfile
        from verification import standards_policy

        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
            for rel in (
                "AGENTS.md",
                "docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md",
                "docs/agent_harness/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
                "docs/agent_harness/README.md",
            ):
                dst = repo / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(REPO_ROOT / rel, dst)
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
            subprocess.run(
                ["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base"],
                check=True,
            )

            c_sel = standards_policy.select_rules(
                repo, ["firmware/components/sx1276_driver/sx1276.c"], base="HEAD"
            )
            self.assertTrue(any(r.startswith("RTOS-") for r in c_sel["selected_ids"]))
            self.assertFalse(any(r.startswith(("GO-", "DB-", "MQ-")) for r in c_sel["selected_ids"]))

            go_sel = standards_policy.select_rules(
                repo, ["backend-go/internal/storage/postgres.go"], base="HEAD"
            )
            self.assertTrue(any(r.startswith("DB-") for r in go_sel["selected_ids"]))
            self.assertFalse(any(r.startswith(("RTOS-", "MEM-", "RAD-")) for r in go_sel["selected_ids"]))

            docs_sel = standards_policy.select_rules(
                repo, ["docs/agent_harness/README.md"], base="HEAD"
            )
            self.assertEqual(docs_sel["selected_ids"], [])

    def test_ci_workflow_triggers_cover_relocated_surfaces(self):
        wf = yaml.safe_load(
            (REPO_ROOT / ".github/workflows/ci-agent-harness.yml").read_text(encoding="utf-8")
        )
        triggers = wf.get("on", wf.get(True))
        paths = set(triggers["pull_request"]["paths"])
        for required in (
            "AGENTS.md",
            ".agents/**",
            "scripts/agent_harness/**",
            "tests/agent_harness/**",
            "docs/agent_harness/**",
            "docs/harness/**",
            "docs/standards/**",
            "docs/references/harness-engineering/**",
            "docs/QUALITY_SCORE.md",
            "docs/development/coding-standards.md",
            "docs/development/firmware/C_CODING_STANDARD_V2.md",
            "docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
        ):
            self.assertIn(required, paths)

        from verification import check as check_mod
        planned = [s.check_id for s in check_mod.plan_checks(["scripts/agent_harness/verification/advanced_pack.py"], profile="quick")]
        self.assertIn("advanced-pack-freshness", planned)
        for retired_harness in (
            "docs/harness/README.md",
            "docs/standards/coding-standards.md",
            "docs/development/harness-fast-lane.md",
            "docs/development/harness-quality-gates.md",
            "docs/development/harness-pr-review.md",
        ):
            self.assertIn(
                "harness-compile",
                [s.check_id for s in check_mod.plan_checks([retired_harness], profile="quick")],
            )
        self.assertIn(
            "advanced-pack-freshness",
            [s.check_id for s in check_mod.plan_checks(["docs/QUALITY_SCORE.md"], profile="quick")],
        )


if __name__ == "__main__":
    unittest.main()
