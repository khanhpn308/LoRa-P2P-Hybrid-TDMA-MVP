import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts" / "agent_harness"))

import overhead  # noqa: E402
from p1.state import Journal  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()
