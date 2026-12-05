"""Regression and conformance tests for CodeGraph-first Issue Creation (#477).

Scope and honesty boundary:
- Verifies AGENTS.md invariants, 3-command separation, AGY frontmatter allowlist,
  .github/ISSUE_TEMPLATE/*.yml parsing, core.scope.parse_allowed_paths syntax,
  harness_bootstrap.evaluate_codegraph_status readiness/BLOCKED_CODEGRAPH states,
  and Owner approval gating with mocked subprocess.run.
- Offline unit tests do NOT prove live GitHub Issue creation (NOT_VERIFIED unless
  explicitly authorized) or mechanical OS sandboxing of live LLM sessions
  (SUPERVISED_ONLY).
"""
from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
HARNESS_DIR = SCRIPTS_DIR / "agent_harness"
TESTS_DIR = Path(__file__).resolve().parent

for path_entry in (str(SCRIPTS_DIR), str(HARNESS_DIR), str(TESTS_DIR)):
    if path_entry not in sys.path:
        sys.path.insert(0, path_entry)

from core.scope import parse_allowed_paths
import harness_bootstrap
from test_coordinator_config import load_agent_frontmatter, validate_tool_allowlist


EXPECTED_TEMPLATES = (
    "embedded_task.yml",
    "backend_task.yml",
    "frontend_task.yml",
    "bug_report.yml",
    "research_task.yml",
    "harness_onboarding.yml",
)


def _recover_codegraph_index_stale(
    repo: Path,
    *,
    expected_langs: set[str] | None = None,
    runner=subprocess.run,
) -> dict[str, object]:
    """Reference offline CodeGraph readiness + bounded INDEX_STALE sync helper."""
    initial_cmd = ["codegraph", "status", str(repo), "--json"]
    initial_res = runner(initial_cmd, check=True, capture_output=True, text=True, timeout=15)
    initial_status = harness_bootstrap.evaluate_codegraph_status(
        initial_res.stdout, repo, expected_langs=expected_langs
    )
    if initial_status["state"] == "READY":
        return {"status": "READY", "sync_calls": 0, "codegraph": initial_status}
    if initial_status["state"] != "INDEX_STALE":
        return {"status": "BLOCKED_CODEGRAPH", "sync_calls": 0, "codegraph": initial_status}

    sync_cmd = ["codegraph", "sync", str(repo)]
    sync_res = runner(sync_cmd, check=False, capture_output=True, text=True, timeout=30)
    if sync_res.returncode != 0:
        return {"status": "BLOCKED_CODEGRAPH", "sync_calls": 1, "codegraph": initial_status}

    recheck_res = runner(initial_cmd, check=True, capture_output=True, text=True, timeout=15)
    final_status = harness_bootstrap.evaluate_codegraph_status(
        recheck_res.stdout, repo, expected_langs=expected_langs
    )
    if final_status["state"] == "READY":
        return {"status": "READY", "sync_calls": 1, "codegraph": final_status}
    return {"status": "BLOCKED_CODEGRAPH", "sync_calls": 1, "codegraph": final_status}


def _create_issue_with_owner_gate(
    *,
    owner_scope_approved: bool,
    owner_create_approved: bool,
    unresolved_scope: bool,
    title: str,
    body: str,
    runner=subprocess.run,
) -> dict[str, object]:
    """Reference offline gate matching the Issue Creation SOP approval boundary."""
    if not owner_scope_approved or not owner_create_approved or unresolved_scope:
        return {
            "status": "NOT_CREATED",
            "gh_calls": 0,
            "live_github_write": "NOT_VERIFIED",
            "enforcement_mode": "SUPERVISED_ONLY",
        }
    allowed = parse_allowed_paths(body)
    cmd = ["gh", "issue", "create", "--title", title, "--body", body]
    completed = runner(cmd, check=True, capture_output=True, text=True, timeout=15)
    return {
        "status": "ISSUE_CREATED",
        "gh_calls": 1,
        "allowed_paths": list(allowed),
        "url": completed.stdout.strip(),
        "live_github_write": "NOT_VERIFIED",
        "enforcement_mode": "SUPERVISED_ONLY",
    }


class IssueCreationConformanceTests(unittest.TestCase):
    def test_agents_md_invariants_and_three_command_separation(self):
        agents_text = (REPO_ROOT / "AGENTS.md").read_text(encoding="utf-8")
        lines = agents_text.splitlines()
        self.assertLessEqual(len(lines), 120)
        self.assertLessEqual(sum(1 for line in lines if line.startswith("## ")), 10)
        for required_marker in (
            "0004-pure-cad-csma-ca-mac.md",
            "superseding Hybrid TDMA",
            "CPL-001..008",
            "GPL-001..008",
            "standards-migration.md",
            "harness-issue-creation.md",
            "harness-issue-creator.md",
        ):
            self.assertIn(required_marker, agents_text)

        all_routing_docs = (
            "AGENTS.md",
            ".agents/agents/harness-coordinator.md",
            ".agents/agents/harness-issue-creator.md",
            "docs/agent_harness/workflows/harness-issue-creation.md",
            "docs/agent_harness/workflows/harness-fast-lane.md",
            "docs/agent_harness/README.md",
            "docs/agent_harness/HARNESS_LEARNING_GUIDE.md",
        )
        for rel in all_routing_docs:
            content = (REPO_ROOT / rel).read_text(encoding="utf-8")
            with self.subTest(doc=rel):
                self.assertIn("Tạo Issue, yêu cầu: ...", content)

        for rel in (
            "AGENTS.md",
            ".agents/agents/harness-coordinator.md",
            ".agents/agents/harness-issue-creator.md",
            "docs/agent_harness/workflows/harness-issue-creation.md",
            "docs/agent_harness/workflows/harness-fast-lane.md",
            "docs/agent_harness/HARNESS_LEARNING_GUIDE.md",
        ):
            content = (REPO_ROOT / rel).read_text(encoding="utf-8")
            with self.subTest(doc=rel):
                self.assertIn("Chạy Issue #N", content)
                self.assertIn("Nghiệm thu PR #N", content)

    def test_issue_creator_agent_frontmatter_and_policy_boundaries(self):
        agent_path = REPO_ROOT / ".agents/agents/harness-issue-creator.md"
        content = agent_path.read_text(encoding="utf-8")
        data = load_agent_frontmatter(content)
        self.assertEqual(data.get("name"), "harness-issue-creator")
        self.assertIs(data.get("mainAgent"), True)
        self.assertIs(data.get("subagent"), True)
        self.assertEqual(data.get("model"), "inherit")
        self.assertEqual(data.get("tools"), ["run_command", "view_file"])
        self.assertEqual(validate_tool_allowlist(data), {"run_command", "view_file"})
        for forbidden in ("write_to_file", "replace_file_content", "invoke_subagent", "read_file", "codegraph_explore"):
            self.assertNotIn(forbidden, data.get("tools", []))

        for marker in (
            "BLOCKED_CODEGRAPH",
            "DEFER",
            "no bulk source scan fallback",
            "gh issue list",
            "gh pr list",
            "gh issue create",
            "NOT_APPLICABLE",
            "SUPERVISED_ONLY",
            "Target Directories (allowed paths)",
        ):
            self.assertIn(marker, content)

    def test_issue_templates_valid_yaml_and_scope_py_compatibility(self):
        template_dir = REPO_ROOT / ".github/ISSUE_TEMPLATE"
        for filename in EXPECTED_TEMPLATES:
            path = template_dir / filename
            with self.subTest(template=filename):
                self.assertTrue(path.is_file(), f"Missing template {filename}")
                parsed = yaml.safe_load(path.read_text(encoding="utf-8"))
                self.assertIsInstance(parsed, dict)
                self.assertIn("body", parsed)
                ids = [item.get("id") for item in parsed["body"] if isinstance(item, dict)]
                self.assertIn("target_directories", ids)

        valid_body = (
            "### Requirement\n"
            "Add CodeGraph-first Issue creation tests.\n\n"
            "## Target Directories (allowed paths)\n"
            "- `AGENTS.md`\n"
            "- `docs/agent_harness/workflows/harness-issue-creation.md` (NEW)\n"
            "- `firmware/components/sx1276_driver/`\n\n"
            "### Acceptance criteria\n"
            "- [ ] Verified offline.\n"
        )
        self.assertEqual(
            parse_allowed_paths(valid_body),
            (
                "AGENTS.md",
                "docs/agent_harness/workflows/harness-issue-creation.md",
                "firmware/components/sx1276_driver/",
            ),
        )

        invalid_bodies = {
            "missing_heading": "### Scope\n- `AGENTS.md`\n",
            "unbackticked_bullets": "## Target Directories (allowed paths)\n- AGENTS.md\n",
            "empty_before_next_heading": "## Target Directories (allowed paths)\n\n## Next\n- `AGENTS.md`\n",
            "absolute_path": "## Target Directories (allowed paths)\n- `/etc/passwd`\n",
            "parent_escape": "## Target Directories (allowed paths)\n- `../secret.txt`\n",
            "glob_wildcard": "## Target Directories (allowed paths)\n- `scripts/*.py`\n",
            "dot_slash": "## Target Directories (allowed paths)\n- `./AGENTS.md`\n",
            "backslash": "## Target Directories (allowed paths)\n- `scripts\\foo.py`\n",
            "double_slash": "## Target Directories (allowed paths)\n- `scripts//foo.py`\n",
            "repo_root_dot": "## Target Directories (allowed paths)\n- `.`\n",
        }
        for label, body in invalid_bodies.items():
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    parse_allowed_paths(body)

    def test_codegraph_readiness_classification_ready_and_blocked(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            (repo / ".codegraph").mkdir()
            other = Path(tmp) / "other"
            other.mkdir()

            base_payload = {
                "initialized": True,
                "version": "1.6.2",
                "projectPath": str(repo),
                "indexPath": str(repo / ".codegraph"),
                "worktreeMismatch": None,
                "index": {"state": "complete", "reindexRecommended": False},
                "pendingChanges": {"added": 0, "modified": 0, "removed": 0},
                "fileCount": 440,
                "nodeCount": 8783,
                "edgeCount": 23198,
                "languages": ["c", "go", "python"],
            }

            ready = harness_bootstrap.evaluate_codegraph_status(
                json.dumps(base_payload), repo, expected_langs={"c", "go", "python"}
            )
            self.assertEqual(ready["state"], "READY")

            blocked_cases = [
                ("INDEX_MISSING", {**base_payload, "initialized": False}),
                ("INDEX_STALE", {**base_payload, "pendingChanges": {"added": 0, "modified": 2, "removed": 0}}),
                ("WRONG_ROOT", {**base_payload, "projectPath": str(other)}),
                ("WRONG_ROOT", {**base_payload, "worktreeMismatch": "main"}),
                ("INDEX_INCOMPLETE", {**base_payload, "index": {"state": "partial", "reindexRecommended": True}}),
                ("INCOMPATIBLE_VERSION", {**base_payload, "version": "1.6.1"}),
                ("INCOMPATIBLE_VERSION", {**base_payload, "version": "2.0.0"}),
                ("COVERAGE_EMPTY", {**base_payload, "fileCount": 0, "nodeCount": 0}),
            ]
            for expected_state, payload in blocked_cases:
                with self.subTest(expected_state=expected_state, payload=payload.get("version")):
                    res = harness_bootstrap.evaluate_codegraph_status(
                        json.dumps(payload), repo, expected_langs={"c", "go", "python"}
                    )
                    self.assertEqual(res["state"], expected_state)

            missing_lang = harness_bootstrap.evaluate_codegraph_status(
                json.dumps({**base_payload, "languages": ["python"]}),
                repo,
                expected_langs={"go", "python"},
            )
            self.assertEqual(missing_lang["state"], "UNSUPPORTED_COVERAGE")

            invalid_json = harness_bootstrap.evaluate_codegraph_status("{not-json", repo)
            self.assertEqual(invalid_json["state"], "INVALID_TOOL")

    def test_owner_approval_boundary_mocked_gh_issue_create(self):
        valid_body = (
            "## Target Directories (allowed paths)\n"
            "- `docs/agent_harness/workflows/harness-issue-creation.md`\n\n"
            "## Acceptance criteria\n"
            "- [ ] Reviewed by Owner.\n"
        )

        with mock.patch("subprocess.run") as mock_run:
            declined = _create_issue_with_owner_gate(
                owner_scope_approved=True,
                owner_create_approved=False,
                unresolved_scope=False,
                title="[HARNESS] Example",
                body=valid_body,
                runner=mock_run,
            )
            self.assertEqual(declined["status"], "NOT_CREATED")
            self.assertEqual(declined["gh_calls"], 0)
            mock_run.assert_not_called()

            unresolved = _create_issue_with_owner_gate(
                owner_scope_approved=True,
                owner_create_approved=True,
                unresolved_scope=True,
                title="[HARNESS] Example",
                body=valid_body,
                runner=mock_run,
            )
            self.assertEqual(unresolved["status"], "NOT_CREATED")
            self.assertEqual(unresolved["gh_calls"], 0)
            mock_run.assert_not_called()

        with mock.patch("subprocess.run") as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(
                args=["gh", "issue", "create"],
                returncode=0,
                stdout="https://github.com/example/repo/issues/999\n",
                stderr="",
            )
            approved = _create_issue_with_owner_gate(
                owner_scope_approved=True,
                owner_create_approved=True,
                unresolved_scope=False,
                title="[HARNESS] Example",
                body=valid_body,
                runner=mock_run,
            )
            self.assertEqual(approved["status"], "ISSUE_CREATED")
            self.assertEqual(approved["gh_calls"], 1)
            self.assertEqual(approved["live_github_write"], "NOT_VERIFIED")
            self.assertEqual(approved["enforcement_mode"], "SUPERVISED_ONLY")
            self.assertEqual(
                approved["allowed_paths"],
                ["docs/agent_harness/workflows/harness-issue-creation.md"],
            )
            mock_run.assert_called_once()
            called_cmd = mock_run.call_args.args[0]
            self.assertEqual(called_cmd[:3], ["gh", "issue", "create"])
            self.assertNotIn("ghp_", " ".join(called_cmd))
            self.assertNotIn("github_pat_", " ".join(called_cmd))

    def test_codegraph_index_stale_self_recovery_policy_and_fail_closed(self):
        policy_docs = (
            "AGENTS.md",
            ".agents/agents/harness-coordinator.md",
            ".agents/agents/harness-issue-creator.md",
            "docs/agent_harness/workflows/harness-issue-creation.md",
            "docs/agent_harness/workflows/harness-fast-lane.md",
            "docs/agent_harness/HARNESS_USER_GUIDE.md",
        )
        for rel in policy_docs:
            content = (REPO_ROOT / rel).read_text(encoding="utf-8")
            with self.subTest(doc=rel):
                for marker in ("INDEX_STALE", "codegraph sync", "READY", "BLOCKED_CODEGRAPH"):
                    self.assertIn(marker, content)

        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            (repo / ".codegraph").mkdir()
            stale_payload = {
                "initialized": True,
                "version": "1.6.2",
                "projectPath": str(repo),
                "indexPath": str(repo / ".codegraph"),
                "worktreeMismatch": None,
                "index": {"state": "complete", "reindexRecommended": False},
                "pendingChanges": {"added": 1, "modified": 2, "removed": 0},
                "fileCount": 446,
                "nodeCount": 8888,
                "edgeCount": 23474,
                "languages": ["c", "go", "python"],
            }
            ready_payload = {
                **stale_payload,
                "pendingChanges": {"added": 0, "modified": 0, "removed": 0},
            }

            with mock.patch("subprocess.run") as mock_run:
                mock_run.side_effect = [
                    subprocess.CompletedProcess(["codegraph", "status"], 0, json.dumps(stale_payload), ""),
                    subprocess.CompletedProcess(["codegraph", "sync"], 0, "synced\n", ""),
                    subprocess.CompletedProcess(["codegraph", "status"], 0, json.dumps(ready_payload), ""),
                ]
                res = _recover_codegraph_index_stale(
                    repo, expected_langs={"c", "go", "python"}, runner=mock_run
                )
                self.assertEqual(res["status"], "READY")
                self.assertEqual(res["sync_calls"], 1)
                self.assertEqual(
                    [call.args[0][1] for call in mock_run.call_args_list],
                    ["status", "sync", "status"],
                )

            for non_ready_after in (
                stale_payload,
                {**ready_payload, "index": {"state": "partial", "reindexRecommended": True}},
                {**ready_payload, "worktreeMismatch": "main"},
            ):
                with mock.patch("subprocess.run") as mock_run:
                    mock_run.side_effect = [
                        subprocess.CompletedProcess(["codegraph", "status"], 0, json.dumps(stale_payload), ""),
                        subprocess.CompletedProcess(["codegraph", "sync"], 0, "synced\n", ""),
                        subprocess.CompletedProcess(["codegraph", "status"], 0, json.dumps(non_ready_after), ""),
                    ]
                    res = _recover_codegraph_index_stale(
                        repo, expected_langs={"c", "go", "python"}, runner=mock_run
                    )
                    self.assertEqual(res["status"], "BLOCKED_CODEGRAPH")
                    self.assertEqual(res["sync_calls"], 1)

            with self.subTest(case="sync_nonzero_fails_closed"):
                with mock.patch("subprocess.run") as mock_run:
                    mock_run.side_effect = [
                        subprocess.CompletedProcess(["codegraph", "status"], 0, json.dumps(stale_payload), ""),
                        subprocess.CompletedProcess(["codegraph", "sync"], 1, "", "sync failed\n"),
                    ]
                    res = _recover_codegraph_index_stale(
                        repo, expected_langs={"c", "go", "python"}, runner=mock_run
                    )
                    self.assertEqual(res["status"], "BLOCKED_CODEGRAPH")
                    self.assertEqual(res["sync_calls"], 1)
                    self.assertEqual(mock_run.call_count, 2)
                    self.assertEqual(
                        [call.args[0][1] for call in mock_run.call_args_list],
                        ["status", "sync"],
                    )

            for non_recoverable in (
                {**ready_payload, "initialized": False},
                {**ready_payload, "version": "1.6.1"},
                {**ready_payload, "worktreeMismatch": "main"},
                {**ready_payload, "index": {"state": "partial", "reindexRecommended": True}},
            ):
                with mock.patch("subprocess.run") as mock_run:
                    mock_run.return_value = subprocess.CompletedProcess(
                        ["codegraph", "status"], 0, json.dumps(non_recoverable), ""
                    )
                    res = _recover_codegraph_index_stale(
                        repo, expected_langs={"c", "go", "python"}, runner=mock_run
                    )
                    self.assertEqual(res["status"], "BLOCKED_CODEGRAPH")
                    self.assertEqual(res["sync_calls"], 0)

    def test_pre_proposal_placement_verification_gate_markers_and_links(self):
        required_markers = (
            "Pre-Proposal Placement Verification Gate",
            "Placement Verification Table",
            "CPL-001..008",
            "CPL-008",
            "GPL-001..008",
            "GPL-005",
            "AR-003..004",
            "GGS-003",
            "NEW_FILES: NONE",
            "EXCEPTION_REQUIRES_OWNER_APPROVAL",
            "clients/web-dashboard/package.json",
            "tests/*.test.ts",
        )
        link_re = re.compile(r"\[[^\]]+\]\(([^)#\s]+)(?:#[^)\s]+)?\)")
        target_docs = (
            ".agents/agents/harness-issue-creator.md",
            "docs/agent_harness/workflows/harness-issue-creation.md",
        )
        for rel in target_docs:
            doc_path = REPO_ROOT / rel
            content = doc_path.read_text(encoding="utf-8")
            with self.subTest(doc=rel):
                for marker in required_markers:
                    self.assertIn(marker, content)
                for target in link_re.findall(content):
                    if target.startswith(("http://", "https://", "mailto:")):
                        continue
                    resolved = (doc_path.parent / target).resolve()
                    self.assertTrue(
                        resolved.exists(),
                        f"Broken relative link in {rel}: {target} -> {resolved}",
                    )

        # Preserve frontmatter allowlist and 3-command separation in agent spec.
        agent_text = (REPO_ROOT / ".agents/agents/harness-issue-creator.md").read_text(encoding="utf-8")
        frontmatter = load_agent_frontmatter(agent_text)
        self.assertEqual(frontmatter.get("tools"), ["run_command", "view_file"])
        self.assertEqual(validate_tool_allowlist(frontmatter), {"run_command", "view_file"})
        for cmd in ("Tạo Issue, yêu cầu: ...", "Chạy Issue #N", "Nghiệm thu PR #N"):
            self.assertIn(cmd, agent_text)

    def test_issue_creation_sop_placement_table_examples_and_honesty_matrix(self):
        sop_text = (REPO_ROOT / "docs/agent_harness/workflows/harness-issue-creation.md").read_text(
            encoding="utf-8"
        )
        for expected in (
            "Proposed Path",
            "Existing Owner Checked",
            "Companion Test Location",
            "tests/unit/test_<new>.c (NEW)",
            "firmware/<app>/components/<owner>/test/test_<owner>.c (NEW)",
            "firmware/components/<owner>/test/test_<owner>.c (NEW)",
            "backend-go/internal/utils/helpers.go (NEW)",
            "backend-go/internal/<owner>/",
            "Deterministic offline unit check",
            "SUPERVISED_ONLY",
            "not OS-sandboxed or mechanically enforced by `scope.py`",
        ):
            self.assertIn(expected, sop_text)

    def test_scope_py_accepts_cpl008_gpl005_and_legacy_test_paths(self):
        issue_body = (
            "## Target Directories (allowed paths)\n"
            "- `firmware/node/components/sx1276_driver/test/test_sx1276_driver.c` (NEW)\n"
            "- `firmware/components/lora_codec/test/test_lora_codec.c` (NEW)\n"
            "- `backend-go/internal/ingest/parser_test.go` (NEW)\n"
            "- `tests/unit/test_legacy_mac.c`\n\n"
            "## Acceptance Criteria\n"
            "- [ ] Verified offline.\n"
        )
        self.assertEqual(
            parse_allowed_paths(issue_body),
            (
                "firmware/node/components/sx1276_driver/test/test_sx1276_driver.c",
                "firmware/components/lora_codec/test/test_lora_codec.c",
                "backend-go/internal/ingest/parser_test.go",
                "tests/unit/test_legacy_mac.c",
            ),
        )


if __name__ == "__main__":
    unittest.main()
