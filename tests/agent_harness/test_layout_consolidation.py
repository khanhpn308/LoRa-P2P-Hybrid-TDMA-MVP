"""Parity and structural layout tests for Issue #452 consolidation."""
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
            "docs/standards/firmware/c-clean-code-refactoring-standard.md",
            "docs/standards/backend-go/GOCARS.md",
            "docs/harness/ccars-graph-first-adoption.md",
            "docs/harness/gocars-agy-workflow.md",
        ):
            self.assertFalse((REPO_ROOT / obsolete).exists(), f"Obsolete file still exists: {obsolete}")
        self.assertEqual(
            sorted(p.name for p in (REPO_ROOT / "docs/standards/firmware").glob("*.md")),
            ["C_CODING_STANDARD_V2.md"],
        )
        self.assertEqual(
            sorted(p.name for p in (REPO_ROOT / "docs/standards/backend-go").glob("*.md")),
            ["GO_BACKEND_ENGINEERING_STANDARD_V2.md"],
        )
        for rel in (
            ".agents/agents/harness-coordinator.md",
            ".agents/agents/worker.md",
            ".agents/agents/auditor.md",
            ".agents/skills/README.md",
            "docs/harness/README.md",
            "docs/harness/standards-migration.md",
            "docs/harness/provider-decision.md",
            "docs/harness/harness-fast-lane.md",
            "docs/harness/harness-quality-gates.md",
            "docs/standards/coding-standards.md",
            "docs/standards/firmware/C_CODING_STANDARD_V2.md",
            "docs/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
        ):
            path = REPO_ROOT / rel
            self.assertTrue(path.is_file(), f"Missing canonical file: {rel}")
            self.assertFalse(path.is_symlink(), f"Unexpected symlink: {rel}")

        # Legacy p1/ internals removed except intentional p1/cli.py compatibility wrapper
        p1_files = sorted(p.name for p in (HARNESS_DIR / "p1").glob("*.py"))
        self.assertEqual(p1_files, ["__init__.py", "cli.py"])

    def test_normative_standards_hashes_and_pointer_non_duplication(self):
        from verification import standards_policy

        c_std = (REPO_ROOT / "docs/standards/firmware/C_CODING_STANDARD_V2.md").read_bytes()
        go_std = (REPO_ROOT / "docs/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md").read_bytes()
        self.assertEqual(
            hashlib.sha256(c_std).hexdigest(),
            "732e65e646483b56cb8f1a2bf8693354bc915ea1f2d905b52b53dcd539668f90",
        )
        self.assertEqual(
            hashlib.sha256(go_std).hexdigest(),
            "506b78c4f16f885687e5af32ad642955e2362971859a731f01df6b68ecb4d222",
        )
        self.assertEqual(len(standards_policy.parse_standard(c_std, "C")), 112)
        self.assertEqual(len(standards_policy.parse_standard(go_std, "GO")), 156)

        # Retained pointers in docs/development/ must contain zero active rule tables
        for ptr in (
            "docs/development/firmware/C_CODING_STANDARD_V2.md",
            "docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
            "docs/development/coding-standards.md",
        ):
            text = (REPO_ROOT / ptr).read_text(encoding="utf-8")
            self.assertLessEqual(len(text.splitlines()), 10)
            self.assertNotIn("| GOV-001 |", text)
            self.assertNotIn("| GGS-001 |", text)
            self.assertNotIn("| CPL-001 |", text)
            self.assertNotIn("| GPL-001 |", text)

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
                "C": "docs/standards/firmware/C_CODING_STANDARD_V2.md",
                "GO": "docs/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
            },
        )
        self.assertIn("docs/standards/firmware/C_CODING_STANDARD_V2.md", snapshot.REFERENCES)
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
                "docs/standards/firmware/C_CODING_STANDARD_V2.md",
                "docs/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
                "docs/harness/README.md",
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
                repo, ["docs/harness/README.md"], base="HEAD"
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
            "docs/harness/**",
            "docs/standards/**",
        ):
            self.assertIn(required, paths)


if __name__ == "__main__":
    unittest.main()
