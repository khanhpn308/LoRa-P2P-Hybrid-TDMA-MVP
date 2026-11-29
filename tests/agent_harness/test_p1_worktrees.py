"""P1 integration tests using disposable REAL Git repositories; no network."""
import contextlib
import io
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "scripts" / "agent_harness"))
from state.worktrees import WorktreeError, make_plan, prepare, git
from core import cli
from state.journal import Journal


def git_cmd(path, *args):
    subprocess.run(["git", "-C", str(path), *args], check=True,
                   capture_output=True, text=True, timeout=20)


class WorktreeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True, timeout=20)
        git_cmd(self.repo, "config", "user.email", "tester@example.invalid")
        git_cmd(self.repo, "config", "user.name", "Test")
        (self.repo / "README.md").write_text("initial commit\n")
        git_cmd(self.repo, "add", "README.md")
        git_cmd(self.repo, "commit", "-qm", "initial")
        self.run_id = "a" * 32
        self.issue_data = {
            "title": "Test task",
            "body": "## Target Directories (allowed paths)\n- `scripts/agent_harness/p1/`\n",
            "scope": ("scripts/agent_harness/p1/",),
        }

    def test_git_worktree_verified_and_no_main_changes(self):
        p = make_plan(self.repo, 32, self.run_id)
        self.assertFalse(p.target.exists())
        prepare(p)
        self.assertEqual(git(p.target, "branch", "--show-current"), p.branch)
        self.assertEqual(git(p.target, "rev-parse", "HEAD"), p.base_sha)
        self.assertEqual(git(self.repo, "status", "--porcelain"), "")
        with self.assertRaises(WorktreeError):
            prepare(p)

    def test_dirty_source_blocked(self):
        (self.repo / "untracked.txt").write_text("dirty")
        with self.assertRaises(WorktreeError):
            make_plan(self.repo, 32, self.run_id)

    def test_symlink_parent_blocked(self):
        (self.root / ".lora-p1-worktrees").symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(WorktreeError):
            make_plan(self.repo, 32, self.run_id)

    def test_duplicate_branch_blocked(self):
        git_cmd(self.repo, "branch", "feature/32-agent-aaaaaaaa")
        with self.assertRaises(WorktreeError):
            make_plan(self.repo, 32, self.run_id)

    def test_git_branch_lookup_failure_is_fail_closed(self):
        real_run = subprocess.run

        def fake_run(args, **kwargs):
            if "show-ref" in args:
                return subprocess.CompletedProcess(args, 128, "", "git database error")
            return real_run(args, **kwargs)

        with patch("state.worktrees.subprocess.run", side_effect=fake_run):
            with self.assertRaises(WorktreeError):
                make_plan(self.repo, 32, self.run_id)

    def test_dry_run_has_no_mutations(self):
        db = self.root / "journal" / "state.sqlite"
        argv = ["cli.py", "prepare", "--issue", "32", "--source", str(self.repo),
                "--state", str(db)]
        with patch.object(cli, "issue_info", return_value=self.issue_data), \
             patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(cli.main(), 0)
        data = json.loads(out.getvalue())
        self.assertEqual(data["state"], "PREFLIGHT_ONLY")
        self.assertFalse(db.exists())
        self.assertFalse(pathlib.Path(data["worktree"]).exists())

    def test_expected_source_sha_mismatch_blocks_before_mutation(self):
        db = self.root / "journal" / "state.sqlite"
        argv = ["cli.py", "prepare", "--issue", "32", "--source", str(self.repo),
                "--state", str(db), "--expected-base-sha", "0" * 40, "--apply"]
        with patch.object(cli, "issue_info", return_value=self.issue_data), \
             patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(cli.main(), 2)
        self.assertEqual(json.loads(out.getvalue())["state"], "BLOCKED")
        self.assertFalse(db.exists())

    def test_apply_creates_journal_and_clean_worktree(self):
        db = self.root / "journal" / "state.sqlite"
        argv = ["cli.py", "prepare", "--issue", "32", "--source", str(self.repo),
                "--state", str(db), "--apply"]
        with patch.object(cli, "issue_info", return_value=self.issue_data), \
             patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(cli.main(), 0)
        result = json.loads(out.getvalue())
        self.assertEqual(result["state"], "PREPARED")
        with Journal(db) as journal:
            record = journal.get(result["run_id"])
            self.assertEqual(record["source_sha"], git(self.repo, "rev-parse", "HEAD"))
            self.assertEqual(len(journal.events(result["run_id"])), 3)

    def test_interrupted_git_add_requires_recovery(self):
        db = self.root / "journal" / "state.sqlite"
        argv = ["cli.py", "prepare", "--issue", "32", "--source", str(self.repo),
                "--state", str(db), "--apply"]
        with patch.object(cli, "issue_info", return_value=self.issue_data), \
             patch.object(cli, "prepare", side_effect=WorktreeError("simulated")), \
             patch.object(sys, "argv", argv), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(cli.main(), 2)
        self.assertEqual(json.loads(out.getvalue())["state"], "BLOCKED")
        with Journal(db) as journal:
            self.assertEqual(journal.db.execute("SELECT state FROM jobs").fetchone()["state"],
                             "RECOVERY_REQUIRED")

    def test_cleanup_owned_worktree_only_removes_clean_owned_tree(self):
        from state.worktrees import cleanup_owned_worktree
        p1 = make_plan(self.repo, 32, self.run_id)
        p2 = make_plan(self.repo, 32, "b" * 32)
        prepare(p1)
        prepare(p2)
        # Dirty worktree p1 refuses cleanup
        (p1.target / "uncommitted.txt").write_text("keep")
        with self.assertRaises(WorktreeError):
            cleanup_owned_worktree(p1)
        self.assertTrue((p1.target / "uncommitted.txt").exists())
        # Clean owned worktree p2 is removed without affecting p1
        self.assertTrue(cleanup_owned_worktree(p2))
        self.assertFalse(p2.target.exists())
        self.assertTrue(p1.target.exists())

    def test_inspect_worktree_and_cli_status_checkpoint_resume(self):
        from state.worktrees import inspect_worktree
        db = self.root / "journal" / "state.sqlite"
        (self.repo / "AGENTS.md").write_text("# Agents\n", encoding="utf-8")
        git_cmd(self.repo, "add", "AGENTS.md")
        git_cmd(self.repo, "commit", "-qm", "add agents")

        argv_prep = ["cli.py", "prepare", "--issue", "32", "--source", str(self.repo),
                     "--state", str(db), "--apply"]
        with patch.object(cli, "issue_info", return_value=self.issue_data), \
             patch.object(sys, "argv", argv_prep), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(cli.main(), 0)
        prep_res = json.loads(out.getvalue())
        wt = pathlib.Path(prep_res["worktree"])

        # Dirty worktree is inspected read-only without resetting files
        (wt / "scripts" / "agent_harness" / "p1").mkdir(parents=True, exist_ok=True)
        wip = wt / "scripts" / "agent_harness" / "p1" / "wip.py"
        wip.write_text("x = 1\n", encoding="utf-8")
        info = inspect_worktree(wt, expected_branch=prep_res["branch"], expected_base_sha=prep_res["source_sha"])
        self.assertTrue(info["dirty"])
        self.assertTrue(info["base_matches_head"])
        self.assertTrue(wip.exists())

        with self.assertRaises(WorktreeError):
            inspect_worktree(wt, expected_branch="wrong-branch")

        # Status by --issue works and includes initial checkpoint
        argv_stat = ["cli.py", "status", "--issue", "32", "--state", str(db)]
        with patch.object(sys, "argv", argv_stat), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(cli.main(), 0)
        stat_res = json.loads(out.getvalue())
        self.assertEqual(stat_res["issue"], 32)
        self.assertIsNotNone(stat_res["latest_checkpoint"])

        # Checkpoint + resume via p1.cli
        argv_ckpt = ["cli.py", "checkpoint", "--issue", "32", "--repo", str(wt),
                     "--state", str(db), "--next-action", "Finish wip.py"]
        with patch.object(sys, "argv", argv_ckpt), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(cli.main(), 0)
        self.assertEqual(json.loads(out.getvalue())["status"], "CHECKPOINT_SAVED")

        argv_res = ["cli.py", "resume", "--issue", "32", "--repo", str(wt),
                    "--state", str(db), "--offline"]
        with patch.object(sys, "argv", argv_res), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(cli.main(), 0)
        res_data = json.loads(out.getvalue())
        self.assertEqual(res_data["branch"], prep_res["branch"])
        self.assertTrue(res_data["has_uncommitted_work"])
        self.assertTrue(wip.exists())


if __name__ == "__main__":
    unittest.main()
