import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts" / "agent_harness"))

from core import orchestrator  # noqa: E402
from experiments import overhead  # noqa: E402
from state.journal import Journal, StateConflict  # noqa: E402


class TestOverheadEvaluation(unittest.TestCase):
    def setUp(self) -> None:
        self.fixture = overhead.load_cohort_fixture(REPO_ROOT / overhead.DEFAULT_FIXTURE_REL)
        self.base_sha = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()

    def test_plan_freezes_p01_cohort_and_protects_p10_holdout(self) -> None:
        plan = overhead.build_overhead_benchmark_plan(
            benchmark_id="P08E-UNIT-PLAN-001",
            baseline_revision=self.base_sha,
            cohort_spec=self.fixture,
            repetitions=3,
        )
        self.assertEqual(plan["repetitions"], 3)
        self.assertEqual(plan["mode"], "CONTROLLED_FIXTURE")
        self.assertFalse(plan["real_productivity_gain_claimed"])
        self.assertEqual(plan["live_provider_evaluation"], "NOT_VERIFIED")
        self.assertEqual([t["task_id"] for t in plan["executable_tasks"]], ["T-DOC-01", "T-CON-01", "T-REC-01"])
        self.assertEqual(
            [t["task_id"] for t in plan["unavailable_tasks"]],
            ["T-FW-01", "T-FW-02", "T-GO-01", "T-WEB-01"],
        )
        self.assertEqual(
            {h["task_id"] for h in plan["preserved_p10_blind_holdouts"]},
            {"P10-HOLDOUT-01", "P10-HOLDOUT-02"},
        )

        # Holdout cannot enter executable cohort
        bad_fixture = json.loads(json.dumps(self.fixture))
        bad_fixture["p01_cohort_tasks"].append({
            "task_id": "P10-HOLDOUT-01",
            "available": True,
            "scope": ["docs/x.md"],
            "workload_spec": {"target_file": "docs/x.md"},
            "oracle_spec": {"required_file": "docs/x.md"},
        })
        with self.assertRaises(overhead.BenchmarkProtocolError):
            overhead.build_overhead_benchmark_plan(
                benchmark_id="P08E-UNIT-BAD-HOLDOUT",
                baseline_revision=self.base_sha,
                cohort_spec=bad_fixture,
            )

        # Sequential baseline must retain safety controls
        weak_seq = json.loads(json.dumps(self.fixture))
        weak_seq["matched_constants"]["sequential_safety_retained"] = False
        with self.assertRaises(overhead.BenchmarkProtocolError):
            overhead.build_overhead_benchmark_plan(
                benchmark_id="P08E-UNIT-WEAK-SEQ",
                baseline_revision=self.base_sha,
                cohort_spec=weak_seq,
            )

    def test_zero_denominator_and_missing_telemetry_semantics(self) -> None:
        empty_summary = overhead._summarize_variant_trials([])
        self.assertEqual(empty_summary["verified_completion_rate"], "N/A")
        self.assertEqual(empty_summary["verified_throughput_per_min"], "N/A")
        self.assertEqual(empty_summary["reason"], "zero_denominator")

        delta_zero = overhead._safe_delta_vector(0.0, 1.0)
        self.assertEqual(delta_zero["absolute"], 1.0)
        self.assertEqual(delta_zero["relative"], "N/A")
        self.assertEqual(delta_zero["reason"], "zero_denominator")

        metrics = overhead.compute_trial_metrics(
            run_summary={
                "round_num": 2,
                "rounds": [{"round_num": 1}, {"round_num": 2}],
                "phase_timings": {
                    "elapsed_wall_s": 0.0,
                    "dispatch_wait_coordination_s": 0.0,
                    "verification_repair_s": 0.0,
                    "context_bytes": 1200,
                },
            },
            oracle_eval={"verified_slices": 0, "escaped_defects": 0, "mandatory_safety_regressions": 0},
        )
        self.assertEqual(metrics["verified_throughput_per_min"], "N/A")
        self.assertEqual(metrics["tokens_used"], "NOT_VERIFIED")
        self.assertEqual(metrics["cost_usd"], "NOT_VERIFIED")
        self.assertEqual(metrics["human_review_person_min"], "NOT_VERIFIED")
        self.assertEqual(metrics["reconciliation_integration_conflict_person_min"], "NOT_VERIFIED")
        self.assertIn("zero_denominator", metrics["unavailable_telemetry_reasons"]["verified_throughput_per_min"])

    def test_controlled_benchmark_end_to_end_and_fail_closed_validation(self) -> None:
        with tempfile.TemporaryDirectory(prefix="p08e-test-") as tmp:
            tmp_p = pathlib.Path(tmp)
            journal_path = tmp_p / "journal.sqlite"
            ev_dir = tmp_p / "evidence"

            res = overhead.run_controlled_overhead_demo(
                repo=REPO_ROOT,
                journal_path=journal_path,
                evidence_dir=ev_dir,
                repetitions=2,
                benchmark_id="P08E-UNIT-DEMO-001",
            )
            self.assertEqual(res["verification"]["status"], "VERIFIED")
            self.assertEqual(res["verification"]["trial_count"], 12)  # 3 tasks * 2 variants * 2 reps
            report = res["report"]
            self.assertFalse(report["real_productivity_gain_claimed"])
            self.assertEqual(report["live_provider_evaluation"], "NOT_VERIFIED")
            self.assertEqual(report["concurrency_ceiling"]["recommended_wip_limit"], 1)
            self.assertTrue(report["concurrency_ceiling"]["sequential_only"])
            self.assertFalse(report["concurrency_ceiling"]["expansion_justified"])
            self.assertTrue(report["bounded_queue_verification"]["parallel_admission_rejected"])
            self.assertTrue(report["bounded_queue_verification"]["wip2_policy_rejected"])

            seq = report["comparison"]["variants"]["sequential_baseline"]
            orch = report["comparison"]["variants"]["p08_orchestrated"]
            self.assertEqual(seq["mandatory_safety_regressions"], 0)
            self.assertEqual(orch["mandatory_safety_regressions"], 0)
            self.assertEqual(seq["escaped_defects"], 0)
            self.assertEqual(orch["escaped_defects"], 0)
            # T-DOC-01 passes in both (2/6), T-CON-01 passes only in P08 orchestrated (4/6)
            self.assertEqual(seq["verified_slices"], 2)
            self.assertEqual(orch["verified_slices"], 4)
            self.assertEqual(seq["tokens_used"], "NOT_VERIFIED")
            self.assertEqual(orch["human_review_person_min"], "NOT_VERIFIED")

            with Journal(journal_path) as journal:
                ev_row = journal.get_overhead_evaluation("P08E-UNIT-DEMO-001")
                self.assertEqual(ev_row["state"], "COMPLETED")
                self.assertEqual(ev_row["recommended_wip_limit"], 1)
                trials = journal.list_overhead_trials("P08E-UNIT-DEMO-001")
                self.assertEqual(len(trials), 12)

            # Negative control 1: Tampering with a trial file fails closed
            trial_file = ev_dir / "trials" / "T-DOC-01__sequential_baseline__rep1.json"
            os.chmod(trial_file, 0o644)
            tampered = json.loads(trial_file.read_text(encoding="utf-8"))
            tampered["terminal_state"] = "TAMPERED"
            trial_file.write_text(json.dumps(tampered), encoding="utf-8")
            with self.assertRaises(overhead.EvidenceBindingError):
                overhead.verify_overhead_evidence(
                    journal_path=journal_path,
                    benchmark_id="P08E-UNIT-DEMO-001",
                    evidence_dir=ev_dir,
                )

            # Negative control 2: Symlinked journal rejected
            sym_j = tmp_p / "sym_journal.sqlite"
            sym_j.symlink_to(journal_path)
            with self.assertRaises(overhead.EvidenceBindingError):
                overhead.verify_overhead_evidence(
                    journal_path=sym_j,
                    benchmark_id="P08E-UNIT-DEMO-001",
                    evidence_dir=ev_dir,
                )

    def test_unmatched_pair_and_incomplete_rep_rejected(self) -> None:
        plan = overhead.build_overhead_benchmark_plan(
            benchmark_id="P08E-UNIT-UNMATCHED",
            baseline_revision=self.base_sha,
            cohort_spec=self.fixture,
            repetitions=2,
        )
        t0 = plan["executable_tasks"][0]
        fake_trial = {
            "trial_id": "t1",
            "task_id": t0["task_id"],
            "variant": "sequential_baseline",
            "repetition": 1,
            "workload_sha256": t0["workload_sha256"],
            "oracle_sha256": t0["oracle_sha256"],
            "base_sha": self.base_sha,
            "terminal_state": "READY_FOR_HUMAN_REVIEW",
            "metrics": overhead.compute_trial_metrics(
                run_summary={
                    "round_num": 1,
                    "rounds": [{"round_num": 1}],
                    "phase_timings": {"elapsed_wall_s": 0.5, "dispatch_wait_coordination_s": 0.1, "verification_repair_s": 0.4, "context_bytes": 100},
                },
                oracle_eval={"verified_slices": 1, "escaped_defects": 0, "mandatory_safety_regressions": 0},
            ),
        }
        with self.assertRaises(overhead.EvidenceBindingError):
            overhead.aggregate_and_compare(plan=plan, trials=[fake_trial])

    def test_concurrency_ceiling_retains_wip1_without_live_capacity(self) -> None:
        plan = overhead.build_overhead_benchmark_plan(
            benchmark_id="P08E-UNIT-WIP-001",
            baseline_revision=self.base_sha,
            cohort_spec=self.fixture,
            repetitions=1,
        )
        comp = {
            "variants": {
                "sequential_baseline": {"verified_completion_rate": 0.5, "verified_throughput_per_min": 5.0},
                "p08_orchestrated": {
                    "verified_completion_rate": 1.0,
                    "verified_throughput_per_min": 8.0,
                    "human_review_person_min": "NOT_VERIFIED",
                    "mandatory_safety_regressions": 0,
                    "escaped_defects": 0,
                },
            },
            "overall_deltas": {
                "elapsed_wall_s": {"absolute": 1.0},
                "dispatch_wait_coordination_s": {"absolute": 0.5},
                "context_bytes": {"absolute": 500},
            },
        }
        ceiling = overhead.compute_concurrency_ceiling(plan=plan, comparison=comp, baseline_p0_open=True)
        self.assertEqual(ceiling["recommended_wip_limit"], 1)
        self.assertTrue(ceiling["sequential_only"])
        self.assertFalse(ceiling["expansion_justified"])
        self.assertEqual(ceiling["disposition"], "RETAIN_WIP_1_NO_JUSTIFIED_EXPANSION")

    def test_cli_queue_demo_and_list(self) -> None:
        with tempfile.TemporaryDirectory(prefix="p08e-cli-") as tmp:
            tmp_p = pathlib.Path(tmp)
            j_path = tmp_p / "journal.sqlite"
            ev_dir = tmp_p / "q_ev"
            rc = overhead.main(["queue-demo", "--journal", str(j_path), "--evidence-dir", str(ev_dir)])
            self.assertEqual(rc, 0)

    def test_verify_overhead_evidence_rejects_round_artifact_and_report_recompute_tampering(self) -> None:
        with tempfile.TemporaryDirectory(prefix="p08e-round-tamper-") as tmp:
            tmp_p = pathlib.Path(tmp)
            journal_path = tmp_p / "journal.sqlite"
            ev_dir = tmp_p / "evidence"
            overhead.run_controlled_overhead_demo(
                repo=REPO_ROOT,
                journal_path=journal_path,
                evidence_dir=ev_dir,
                repetitions=1,
                benchmark_id="P08E-ROUND-TAMPER-001",
            )

            # 1. Tamper actual round-01 checks_summary.json -> trusted verify_round_evidence fails closed
            cs_path = ev_dir / "runs" / "T-DOC-01__sequential_baseline__rep1" / "round-01" / "checks_summary.json"
            orig_cs_bytes = cs_path.read_bytes()
            os.chmod(cs_path, 0o644)
            cs_doc = json.loads(orig_cs_bytes.decode("utf-8"))
            cs_doc["status"] = "FAIL"
            cs_path.write_bytes(json.dumps(cs_doc).encode("utf-8"))
            with self.assertRaises(overhead.EvidenceBindingError):
                overhead.verify_overhead_evidence(
                    journal_path=journal_path,
                    benchmark_id="P08E-ROUND-TAMPER-001",
                    evidence_dir=ev_dir,
                )
            # Restore checks_summary.json so we can isolate the next negative control
            cs_path.write_bytes(orig_cs_bytes)
            os.chmod(cs_path, 0o444)
            self.assertEqual(
                overhead.verify_overhead_evidence(
                    journal_path=journal_path,
                    benchmark_id="P08E-ROUND-TAMPER-001",
                    evidence_dir=ev_dir,
                )["status"],
                "VERIFIED",
            )

            # 2. Forge comparison inside overhead_report.json (even with matching report_sha256 in Journal)
            rep_path = ev_dir / "overhead_report.json"
            os.chmod(rep_path, 0o644)
            rep_doc = json.loads(rep_path.read_text(encoding="utf-8"))
            rep_doc["comparison"]["variants"]["p08_orchestrated"]["verified_slices"] = 99
            forged_bytes = json.dumps(rep_doc, indent=2, sort_keys=True).encode("utf-8")
            rep_path.write_bytes(forged_bytes)
            forged_sha = hashlib.sha256(forged_bytes).hexdigest()
            with Journal(journal_path) as journal:
                journal.db.execute(
                    "UPDATE overhead_evaluations SET report_sha256=? WHERE benchmark_id=?",
                    (forged_sha, "P08E-ROUND-TAMPER-001"),
                )
            with self.assertRaisesRegex(overhead.EvidenceBindingError, "recomputed trial metrics"):
                overhead.verify_overhead_evidence(
                    journal_path=journal_path,
                    benchmark_id="P08E-ROUND-TAMPER-001",
                    evidence_dir=ev_dir,
                )

    def test_concurrent_admissions_enforce_default_global_wip1_atomically(self) -> None:
        with tempfile.TemporaryDirectory(prefix="p08e-concurrent-wip1-") as tmp:
            tmp_p = pathlib.Path(tmp)
            j_path = tmp_p / "journal.sqlite"
            ev_dir = tmp_p / "ev"
            stub_task = {
                "task_id": "CONCURRENT-WIP1",
                "workload_spec": {
                    "target_file": "docs/routing_note.md",
                    "initial_content": "# WIP=1 Concurrency Test\n",
                    "check_script": "import sys\nsys.exit(0)\n",
                },
            }
            repo1, base1 = overhead._init_disposable_task_repo(tmp_p, "c1", stub_task, 44595)
            repo2, base2 = overhead._init_disposable_task_repo(tmp_p, "c2", stub_task, 44596)

            # 1. Explicit max_active_global=2 is rejected fail-closed
            with self.assertRaises(orchestrator.AdmissionError):
                orchestrator.admit_run(
                    repo=repo1,
                    issue=44595,
                    journal_path=j_path,
                    base_sha=base1,
                    issue_data={"state": "OPEN", "title": "C1", "body": "## Target Directories (allowed paths)\n- `docs/routing_note.md`\n"},
                    approval={"status": "FIXTURE_APPROVED", "approved_by": "p08e-wip-test"},
                    policy=orchestrator.build_run_policy(approved_by="p08e-wip-test"),
                    check_profile="quick",
                    maker_provider="fixture",
                    checker_provider="fixture",
                    capability_overrides={"fixture_maker": True, "fixture_checker": True},
                    require_isolated_worktree=False,
                    require_protected_approval=False,
                    allow_fixture_mode=True,
                    max_active_global=2,
                    evidence_dir=ev_dir / "bad_wip2",
                )

            # 2. Two concurrent threads calling default admit_run (no max_active_global arg) on different Issues
            barrier = threading.Barrier(2)
            outcomes: list[tuple[str, str]] = []
            lock = threading.Lock()

            def _worker(repo: pathlib.Path, base_sha: str, issue: int, ev_sub: str) -> None:
                barrier.wait(timeout=10)
                try:
                    res = orchestrator.admit_run(
                        repo=repo,
                        issue=issue,
                        journal_path=j_path,
                        base_sha=base_sha,
                        issue_data={
                            "state": "OPEN",
                            "title": f"Concurrent {issue}",
                            "body": "## Target Directories (allowed paths)\n- `docs/routing_note.md`\n",
                        },
                        approval={"status": "FIXTURE_APPROVED", "approved_by": "p08e-wip-test"},
                        policy=orchestrator.build_run_policy(approved_by="p08e-wip-test"),
                        check_profile="quick",
                        maker_provider="fixture",
                        checker_provider="fixture",
                        capability_overrides={"fixture_maker": True, "fixture_checker": True},
                        require_isolated_worktree=False,
                        require_protected_approval=False,
                        allow_fixture_mode=True,
                        evidence_dir=ev_dir / ev_sub,
                    )
                    with lock:
                        outcomes.append(("ADMITTED", res["run"]["run_id"]))
                except (StateConflict, orchestrator.AdmissionError) as exc:
                    with lock:
                        outcomes.append(("REJECTED", str(exc)))

            t1 = threading.Thread(target=_worker, args=(repo1, base1, 44595, "run1"))
            t2 = threading.Thread(target=_worker, args=(repo2, base2, 44596, "run2"))
            t1.start()
            t2.start()
            t1.join(timeout=30)
            t2.join(timeout=30)

            self.assertEqual(len(outcomes), 2)
            admitted_list = [o for o in outcomes if o[0] == "ADMITTED"]
            rejected_list = [o for o in outcomes if o[0] == "REJECTED"]
            self.assertEqual(len(admitted_list), 1, outcomes)
            self.assertEqual(len(rejected_list), 1, outcomes)
            with Journal(j_path) as journal:
                active = journal.active_control_runs()
                self.assertEqual(len(active), 1)
                self.assertEqual(active[0]["run_id"], admitted_list[0][1])


if __name__ == "__main__":
    unittest.main()
