"""Tests for OD-03 Unified Check Runner, Impact Matrix, and OD-07 Bench Guard."""
from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "scripts" / "agent_harness"))
from verification import check as check_mod
from state import feature_state as fs
from state.journal import Journal


def _git(repo: pathlib.Path, *args: str) -> str:
    p = subprocess.run(
        ["git", "-C", str(repo), *args],
        text=True,
        capture_output=True,
        check=True,
        timeout=20,
    )
    return p.stdout.strip()


class CheckMatrixAndExecutionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        _git(self.repo, "init", "-q", "-b", "feature/431-test")
        _git(self.repo, "config", "user.name", "Harness Test")
        _git(self.repo, "config", "user.email", "test@example.invalid")
        self._write(".gitignore", "__pycache__/\n*.pyc\n")
        self._write("AGENTS.md", "# Agents\nTest\n")
        self._write("README.md", "baseline\n")
        self._write("scripts/verify_structure.py", "print('PASS: structure ok')\n")
        self._write("scripts/agent_harness/dependency_checks.py", "import json; print(json.dumps({'status': 'PASS'}))\n")
        _git(self.repo, "add", ".")
        _git(self.repo, "commit", "-qm", "base")
        self.base = _git(self.repo, "rev-parse", "HEAD")

    def _write(self, rel: str, content: str) -> pathlib.Path:
        p = self.repo / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
        return p

    def test_impact_matrix_omits_whole_product_builds_for_docs_only(self):
        docs_checks = [s.check_id for s in check_mod.plan_checks(["README.md"], profile="software")]
        self.assertEqual(docs_checks, ["verify-structure"])

        go_checks = [s.check_id for s in check_mod.plan_checks(["backend-go/internal/app/app.go"], profile="software")]
        self.assertIn("go-test", go_checks)
        self.assertIn("go-vet", go_checks)
        self.assertNotIn("firmware-gateway-build", go_checks)
        self.assertNotIn("web-unit", go_checks)

        fw_checks = [s.check_id for s in check_mod.plan_checks(["firmware/components/lora_mac/src/lora_mac.c"], profile="software")]
        self.assertIn("firmware-unit", fw_checks)
        self.assertIn("firmware-gateway-build", fw_checks)
        self.assertNotIn("go-test", fw_checks)

        adv_checks = [s.check_id for s in check_mod.plan_checks(["docs/agent_harness/verification/QUALITY_SCORE.md"], profile="quick")]
        self.assertEqual(adv_checks, ["verify-structure", "advanced-pack-freshness"])

        mig_checks = [s.check_id for s in check_mod.plan_checks(["backend-go/migrations/000010_demo.up.sql"], profile="quick")]
        self.assertIn("advanced-pack-freshness", mig_checks)
        self.assertNotIn("harness-unit", mig_checks)

    def test_freeze_and_recompute_on_full_diff_plus_real_execution(self):
        frozen_path = self.root / "frozen_plan.json"
        plan = check_mod.freeze_checks(
            self.repo,
            allowed_paths=["README.md"],
            base_sha=self.base,
            profile="quick",
            out_path=frozen_path,
        )
        self.assertEqual([c["check_id"] for c in plan["checks"]], ["verify-structure"])

        # Edit README.md cleanly and execute via check.py
        self._write("README.md", "updated docs\n")
        ev_dir = self.root / "ev_docs"
        res = check_mod.run_checks(
            self.repo,
            base_sha=self.base,
            profile="quick",
            evidence_dir=ev_dir,
            frozen_plan_path=frozen_path,
        )
        self.assertEqual(res["status"], "PASS")
        self.assertEqual(res["exit_code"], 0)
        self.assertEqual(res["quality_gates"]["auto_check"], "AUTO_CHECK_PASS")
        manifest = json.loads((ev_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(len(manifest["command_receipts"]), 1)
        rec = manifest["command_receipts"][0]
        self.assertEqual(rec["diff_sha256"], res["diff_sha256"])
        self.assertEqual(
            hashlib.sha256((ev_dir / rec["receipt_path"]).read_bytes()).hexdigest(),
            rec["receipt_sha256"],
        )

        # Adding a contracts file after freezing docs must recompute and require contracts check
        self._write("contracts/mqtt/schemas/test.schema.json", "{}\n")
        res_expanded = check_mod.run_checks(
            self.repo,
            base_sha=self.base,
            profile="quick",
            evidence_dir=self.root / "ev_expanded",
            frozen_plan_path=frozen_path,
        )
        ids = {r["check_id"] for r in res_expanded["results"]}
        self.assertIn("verify-structure", ids)
        self.assertIn("dependency-boundaries-contracts", ids)

    def test_failing_command_returns_nonzero_never_skipped(self):
        self._write("scripts/verify_structure.py", "import sys; print('FAIL: broken'); sys.exit(1)\n")
        ev_dir = self.root / "ev_fail"
        res = check_mod.run_checks(
            self.repo,
            base_sha=self.base,
            profile="quick",
            evidence_dir=ev_dir,
        )
        self.assertEqual(res["status"], "FAIL")
        self.assertEqual(res["exit_code"], 1)
        self.assertEqual(res["results"][0]["status"], "FAIL")
        self.assertEqual(res["quality_gates"]["auto_check"], "BLOCKED")
        manifest = json.loads((ev_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["checks"]["TOOLING-CHECK"]["status"], "FAIL")
        self.assertEqual(manifest["mandatory_checks"][0]["status"], "FAIL")

    def test_missing_prerequisite_fails_nonzero_not_verified(self):
        self._write("clients/web-dashboard/package.json", json.dumps({"name": "web"}))
        self._write("clients/web-dashboard/src/types/api.ts", "export type T = string;\n")
        ev_dir = self.root / "ev_prereq"
        res = check_mod.run_checks(
            self.repo,
            base_sha=self.base,
            profile="software",
            evidence_dir=ev_dir,
        )
        self.assertEqual(res["status"], "NOT_VERIFIED")
        self.assertEqual(res["exit_code"], 2)
        self.assertEqual(res["quality_gates"]["auto_check"], "BLOCKED")
        web_res = [r for r in res["results"] if r["check_id"] == "web-unit"]
        self.assertEqual(len(web_res), 1)
        self.assertEqual(web_res[0]["status"], "NOT_VERIFIED")
        manifest = json.loads((ev_dir / "manifest.json").read_text(encoding="utf-8"))
        # Missing prerequisite MUST NOT be masked by verify-structure PASS on the same gate rule!
        self.assertEqual(manifest["checks"]["TOOLING-CHECK"]["status"], "NOT_VERIFIED")
        self.assertEqual(manifest["checks"]["TOOLING-CHECK"]["observations"]["prerequisite_missing"], "node_web")
        mc_by_id = {m["check_id"]: m for m in manifest["mandatory_checks"]}
        self.assertEqual(mc_by_id["web-unit"]["status"], "NOT_VERIFIED")
        self.assertTrue(mc_by_id["web-unit"]["prerequisite_missing"])
        tooling_qg = next(r for r in res["quality_gates"]["results"] if r["rule_id"] == "TOOLING-CHECK")
        self.assertEqual(tooling_qg["status"], "NOT_VERIFIED")

    def test_firmware_unit_pass_does_not_mask_missing_esp_idf_prerequisite_in_manifest(self):
        self._write("firmware/components/lora_mac/src/mac.c", "int mac_init(void) { return 0; }\n")
        self._write("tests/unit/test_stub.py", "import unittest\nclass T(unittest.TestCase):\n    def test_ok(self): pass\n")
        ev_dir = self.root / "ev_fw_prereq"
        with patch("verification.check.shutil.which", return_value=None):
            res = check_mod.run_checks(
                self.repo,
                base_sha=self.base,
                profile="software",
                evidence_dir=ev_dir,
            )
        self.assertEqual(res["status"], "NOT_VERIFIED")
        self.assertEqual(res["exit_code"], 2)
        self.assertEqual(res["quality_gates"]["auto_check"], "BLOCKED")
        manifest = json.loads((ev_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["checks"]["FIRMWARE-CHECK"]["status"], "NOT_VERIFIED")
        self.assertEqual(manifest["checks"]["FIRMWARE-CHECK"]["observations"]["prerequisite_missing"], "esp_idf_v6_1")
        mc_by_id = {m["check_id"]: m for m in manifest["mandatory_checks"]}
        self.assertEqual(mc_by_id["firmware-unit"]["status"], "PASS")
        self.assertEqual(mc_by_id["firmware-gateway-build"]["status"], "NOT_VERIFIED")
        fw_qg = next(r for r in res["quality_gates"]["results"] if r["rule_id"] == "FIRMWARE-CHECK")
        self.assertEqual(fw_qg["status"], "NOT_VERIFIED")

    def test_bench_profile_blocked_without_explicit_authorization_and_equipment(self):
        self._write("tests/hil/test_dummy.py", "import unittest\n")
        res_no_flag = check_mod.run_checks(self.repo, base_sha=self.base, profile="bench")
        self.assertEqual(res_no_flag["status"], "NOT_VERIFIED")
        self.assertEqual(res_no_flag["hil_rf"], "NOT_VERIFIED")
        self.assertEqual(res_no_flag["exit_code"], 2)

        auth_file = self.root / "bench_auth.json"
        auth_file.write_text(json.dumps({"authorized": True, "equipment_available": False}), encoding="utf-8")
        res_no_equip = check_mod.run_checks(
            self.repo,
            base_sha=self.base,
            profile="bench",
            evidence_dir=self.root / "ev_bench",
            allow_bench=True,
            bench_auth=auth_file,
        )
        self.assertEqual(res_no_equip["status"], "NOT_VERIFIED")
        self.assertEqual(res_no_equip["exit_code"], 2)

    def test_tampered_or_in_repo_frozen_plan_rejected(self):
        in_repo_plan = self.repo / "frozen.json"
        with self.assertRaises(ValueError):
            check_mod.freeze_checks(self.repo, allowed_paths=["README.md"], base_sha=self.base, out_path=in_repo_plan)

        ext_plan = self.root / "ext_frozen.json"
        check_mod.freeze_checks(self.repo, allowed_paths=["README.md"], base_sha=self.base, out_path=ext_plan)
        tampered = json.loads(ext_plan.read_text(encoding="utf-8"))
        tampered["checks"] = []
        ext_plan.write_text(json.dumps(tampered), encoding="utf-8")
        with self.assertRaises(ValueError):
            check_mod.run_checks(self.repo, base_sha=self.base, profile="quick", frozen_plan_path=ext_plan)

    def test_check_runner_satisfies_multi_command_feature_state_verify_unit(self):
        self._write("README.md", "behavior path ok\n")
        snap = fs.compute_candidate_snapshot(self.repo, base_sha=self.base)
        unit = {
            "id": "U-01",
            "behavior": "Verify structure and dependency boundaries via check.py",
            "verification": {
                "criteria": ["Structure check and dependency check pass"],
                "commands": [
                    "python3 scripts/verify_structure.py",
                    "python3 scripts/agent_harness/dependency_checks.py --repo . --json",
                ],
            },
            "dependencies": [],
            "scope": ["README.md"],
            "state": "PENDING",
        }
        # Simulate harness change so dependency-boundaries and software security gates run
        self._write("scripts/agent_harness/dependency_checks.py", "import json; print(json.dumps({'status': 'PASS'}))\n")
        self._write("scripts/agent_harness/adapters/audit.schema.json", "{}\n")
        self._write("scripts/harness_doctor.py", "print('{\"ready\": true}')\n")
        self._write("tests/agent_harness/__init__.py", "")
        self._write(
            "tests/agent_harness/test_quality_gates.py",
            "import unittest\nclass T(unittest.TestCase):\n    def test_ok(self): pass\n",
        )
        self._write(
            "tests/agent_harness/test_standards_policy.py",
            "import unittest\nclass T(unittest.TestCase):\n    def test_ok(self): pass\n",
        )
        unit["scope"] = ["README.md", "scripts/agent_harness/", "tests/agent_harness/"]
        snap = fs.compute_candidate_snapshot(self.repo, base_sha=self.base)
        doc = fs.create_feature_doc(
            431,
            units=[unit],
            approved_scope=["README.md", "scripts/agent_harness/", "tests/agent_harness/"],
            base_sha=self.base,
            head_sha=snap["source_sha"],
            branch=snap["branch"],
            candidate_sha256=snap["candidate_sha256"],
        )
        doc = fs.activate_unit(doc, "U-01")
        ev_quick = self.root / "ev_quick"
        quick_res = check_mod.run_checks(
            self.repo,
            base_sha=self.base,
            profile="quick",
            evidence_dir=ev_quick,
            verification_sha256=doc["units"][0]["verification"]["definition_sha256"],
            run_quality_gates=False,
        )
        self.assertEqual(quick_res["status"], "PASS", quick_res)
        quick_manifest = json.loads((ev_quick / "manifest.json").read_text(encoding="utf-8"))
        self.assertNotIn("SECURITY-CHECK", quick_manifest["checks"])

        ev_dir = self.root / "ev_multi"
        res = check_mod.run_checks(
            self.repo,
            base_sha=self.base,
            profile="software",
            evidence_dir=ev_dir,
            verification_sha256=doc["units"][0]["verification"]["definition_sha256"],
        )
        self.assertEqual(res["status"], "PASS", res)
        manifest = json.loads((ev_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertIn("SECURITY-CHECK", manifest["checks"])
        self.assertEqual(manifest["checks"]["SECURITY-CHECK"]["observations"]["check_id"], "harness-security-gates")

        tdefs_path = self.root / "trusted_defs.json"
        tdefs_path.write_text(json.dumps({"U-01": doc["units"][0]["verification"]}), encoding="utf-8")
        with self.assertRaises(fs.VerificationTamperError):
            fs.verify_host_gate_evidence(
                doc,
                "U-01",
                repo=self.repo,
                base_sha=self.base,
                evidence_dir=ev_dir,
            )
        proof = fs.verify_host_gate_evidence(
            doc,
            "U-01",
            repo=self.repo,
            base_sha=self.base,
            evidence_dir=ev_dir,
            trusted_definitions=tdefs_path,
        )
        with self.assertRaises(fs.VerificationTamperError):
            fs.verify_unit_passing(doc, "U-01", proof=proof)
        passed = fs.verify_unit_passing(doc, "U-01", proof=proof, trusted_definitions=tdefs_path, repo=self.repo)
        self.assertEqual(passed["units"][0]["state"], "PASSING")
        db = self.root / "host" / "state.sqlite"
        with Journal(db) as journal:
            journal.save_feature_snapshot(
                issue=431,
                expected_revision=None,
                revision=doc["revision"],
                doc_json=json.dumps(doc, sort_keys=True),
                units=doc["units"],
                actor="coordinator",
            )
            journal.save_feature_snapshot(
                issue=431,
                expected_revision=doc["revision"],
                revision=passed["revision"],
                doc_json=json.dumps(passed, sort_keys=True),
                units=passed["units"],
                actor="host_verifier",
                host_proofs={"U-01": proof},
            )
            loaded = journal.get_feature_snapshot(431)
            self.assertEqual(loaded["doc"]["units"][0]["state"], "PASSING")

    def test_max_total_seconds_bounds_cumulative_check_budget(self):
        with tempfile.TemporaryDirectory() as ext:
            ev_dir = pathlib.Path(ext) / "ev"
            summary = check_mod.run_checks(
                self.repo,
                base_sha=self.base,
                profile="quick",
                evidence_dir=ev_dir,
                timeout=30,
                max_total_seconds=0.0,
                run_quality_gates=False,
            )
            self.assertTrue(summary["timed_out"])
            self.assertEqual(summary["status"], "FAIL")
            self.assertEqual(summary["results"][0]["exit_code"], 124)

    def test_standalone_scanner_integration_test_routing_and_execution(self):
        real_repo = pathlib.Path(__file__).resolve().parents[2]
        scanner_test_rel = "tests/integration/test_verify_no_secrets.py"
        scanner_impl_rel = "scripts/verify_no_secrets.py"
        expected_cmd = [
            "python3", "-m", "unittest", "discover", "-s", "tests/integration",
            "-p", "test_verify_no_secrets.py", "-v",
        ]

        # Scanner implementation alone selects scanner regression without Docker even when repo is None.
        for prof in ("software", "integration"):
            specs = check_mod.plan_checks([scanner_impl_rel], profile=prof)
            by_id = {s.check_id: s for s in specs}
            self.assertIn("verify-structure", by_id)
            self.assertIn("scanner-integration-test", by_id)
            self.assertEqual(by_id["scanner-integration-test"].command, expected_cmd)
            self.assertEqual(by_id["scanner-integration-test"].gate_rule_id, "SECURITY-CHECK")
            self.assertEqual(by_id["scanner-integration-test"].prerequisite, "")
            self.assertNotIn("integration-suite", by_id)

        # Verified repo context classifies exact reviewed scanner test without integration-suite/Docker.
        for paths in (
            [scanner_test_rel],
            [scanner_impl_rel],
            [scanner_impl_rel, scanner_test_rel],
        ):
            for prof in ("software", "integration"):
                with self.subTest(paths=paths, profile=prof):
                    specs = check_mod.plan_checks(paths, profile=prof, repo=real_repo)
                    by_id = {s.check_id: s for s in specs}
                    self.assertIn("verify-structure", by_id)
                    self.assertIn("scanner-integration-test", by_id)
                    self.assertEqual(by_id["scanner-integration-test"].command, expected_cmd)
                    self.assertEqual(by_id["scanner-integration-test"].gate_rule_id, "SECURITY-CHECK")
                    self.assertEqual(by_id["scanner-integration-test"].prerequisite, "")
                    self.assertNotIn("integration-suite", by_id)

        # Missing repo context for tests/integration/* fails closed to integration-suite (docker_infra).
        missing_ctx_specs = check_mod.plan_checks([scanner_test_rel], profile="integration", repo=None)
        self.assertIn("integration-suite", {s.check_id for s in missing_ctx_specs})

        # Mixed infra/MQTT/unknown integration paths retain integration-suite (docker_infra) in integration profile.
        for mixed in (
            [scanner_test_rel, "deploy/compose.yaml"],
            [scanner_test_rel, ".env.local"],
            [scanner_test_rel, "contracts/mqtt/topics.md"],
            [scanner_test_rel, "config/mosquitto.conf"],
            [scanner_test_rel, "tests/integration/test_local_infra.py"],
            [scanner_test_rel, "tests/integration/test_infra_security.py"],
            [scanner_test_rel, "tests/integration/test_unknown.py"],
            ["tests/integration/test_verify_no_secrets_extra.py"],
            ["tests/integration/sub/test_verify_no_secrets.py"],
        ):
            with self.subTest(mixed=mixed):
                specs = check_mod.plan_checks(mixed, profile="integration", repo=real_repo)
                by_id = {s.check_id: s for s in specs}
                self.assertIn("integration-suite", by_id)
                self.assertEqual(by_id["integration-suite"].prerequisite, "docker_infra")

        # Real execution with reviewed standalone scanner + test in integration profile passes without Docker.
        self._write(scanner_impl_rel, (real_repo / scanner_impl_rel).read_text(encoding="utf-8"))
        self._write(scanner_test_rel, (real_repo / scanner_test_rel).read_text(encoding="utf-8"))
        ev_dir = self.root / "ev_scanner_only"
        res = check_mod.run_checks(
            self.repo,
            base_sha=self.base,
            profile="integration",
            evidence_dir=ev_dir,
        )
        self.assertEqual(res["status"], "PASS", res)
        self.assertEqual(res["exit_code"], 0)
        self.assertEqual(res["quality_gates"]["auto_check"], "AUTO_CHECK_PASS")
        self.assertEqual(res["quality_gates"]["risks"], ["all", "security", "tooling"])
        executed_ids = {r["check_id"] for r in res["results"]}
        self.assertEqual(executed_ids, {"verify-structure", "scanner-integration-test"})

        # Any unreviewed edit (hash mismatch) to test_verify_no_secrets.py fails closed to integration-suite + docker_infra.
        self._write(
            scanner_test_rel,
            (real_repo / scanner_test_rel).read_text(encoding="utf-8") + "\n# unreviewed edit\n",
        )
        tampered_specs = check_mod.plan_checks([scanner_test_rel], profile="integration", repo=self.repo)
        self.assertIn("integration-suite", {s.check_id for s in tampered_specs})
        ev_tampered = self.root / "ev_scanner_tampered"
        with patch("verification.check.shutil.which", return_value=None):
            res_tampered = check_mod.run_checks(
                self.repo,
                base_sha=self.base,
                profile="integration",
                evidence_dir=ev_tampered,
            )
        self.assertEqual(res_tampered["status"], "NOT_VERIFIED")
        self.assertEqual(res_tampered["exit_code"], 2)
        self.assertEqual(res_tampered["quality_gates"]["auto_check"], "BLOCKED")
        self.assertTrue({"infra", "mqtt"}.issubset(set(res_tampered["quality_gates"]["risks"])))
        self.assertIn("integration-suite", {r["check_id"] for r in res_tampered["results"]})

    @staticmethod
    def _find_go_bin() -> str | None:
        found = shutil.which("go")
        if found:
            return found
        candidate = pathlib.Path("/usr/local/go/bin/go")
        return str(candidate) if candidate.is_file() else None

    def test_go_build_command_isolation_and_pin_enforcement(self):
        specs = check_mod.plan_checks(["backend-go/cmd/server/main.go"], profile="software")
        by_id = {s.check_id: s for s in specs}
        self.assertIn("go-build", by_id)
        go_build = by_id["go-build"]
        self.assertEqual(go_build.command, ["go", "build", "-o", "/dev/null", "./cmd/server"])
        self.assertEqual(go_build.cwd_rel, "backend-go")
        self.assertEqual(go_build.prerequisite, "go_pinned")
        self.assertEqual(go_build.gate_rule_id, "BACKEND-CHECK")

        frozen_path = self.root / "frozen_go_plan.json"
        plan = check_mod.freeze_checks(
            self.repo,
            allowed_paths=["backend-go/cmd/server/main.go"],
            base_sha=self.base,
            profile="software",
            out_path=frozen_path,
        )
        frozen_go_build = next(c for c in plan["checks"] if c["check_id"] == "go-build")
        self.assertEqual(frozen_go_build["command"], go_build.command)
        self.assertEqual(frozen_go_build["command_sha256"], go_build.command_sha256())

        go_bin = self._find_go_bin()
        if go_bin:
            self._write(".go-version", "9.99.0\n")
            self._write("backend-go/go.mod", "module example.invalid/demo\n\ngo 9.99.0\n")
            self._write("backend-go/cmd/server/main.go", "package main\n\nfunc main() {}\n")
            ev_pin = self.root / "ev_go_pin_mismatch"
            env_path = f"{pathlib.Path(go_bin).parent}:{os.environ.get('PATH', '')}"
            with patch.dict(os.environ, {"PATH": env_path}):
                res_pin = check_mod.run_checks(
                    self.repo,
                    base_sha=self.base,
                    profile="software",
                    evidence_dir=ev_pin,
                    frozen_plan_path=frozen_path,
                    run_quality_gates=False,
                )
            self.assertEqual(res_pin["status"], "NOT_VERIFIED")
            self.assertEqual(res_pin["exit_code"], 2)
            manifest = json.loads((ev_pin / "manifest.json").read_text(encoding="utf-8"))
            mc_by_id = {m["check_id"]: m for m in manifest["mandatory_checks"]}
            self.assertEqual(mc_by_id["go-build"]["status"], "NOT_VERIFIED")
            self.assertTrue(mc_by_id["go-build"]["prerequisite_missing"])
            self.assertEqual(mc_by_id["go-build"]["command_sha256"], go_build.command_sha256())

    def test_go_build_execution_leaves_no_in_repo_artifact_and_catches_errors(self):
        go_bin = self._find_go_bin()
        if not go_bin:
            self.skipTest("Go compiler unavailable on host")
        go_ver = subprocess.run(
            [go_bin, "env", "GOVERSION"], capture_output=True, text=True, check=True, timeout=15
        ).stdout.strip().removeprefix("go")
        self._write(".go-version", f"{go_ver}\n")
        self._write("backend-go/go.mod", f"module example.invalid/demo\n\ngo {go_ver}\n")
        self._write("backend-go/cmd/server/main.go", "package main\n\nfunc main() {}\n")
        _git(self.repo, "add", ".")
        _git(self.repo, "commit", "-qm", "go baseline")
        base_go = _git(self.repo, "rev-parse", "HEAD")

        frozen_path = self.root / "frozen_go_exec.json"
        plan = check_mod.freeze_checks(
            self.repo,
            allowed_paths=["backend-go/cmd/server/main.go"],
            base_sha=base_go,
            profile="software",
            out_path=frozen_path,
        )
        frozen_cmd_sha = next(c["command_sha256"] for c in plan["checks"] if c["check_id"] == "go-build")

        self._write("backend-go/cmd/server/main.go", "package main\n\nfunc main() { _ = 1 }\n")
        ev_ok = self.root / "ev_go_ok"
        env_path = f"{pathlib.Path(go_bin).parent}:{os.environ.get('PATH', '')}"
        with patch.dict(os.environ, {"PATH": env_path}):
            res_ok = check_mod.run_checks(
                self.repo,
                base_sha=base_go,
                profile="software",
                evidence_dir=ev_ok,
                frozen_plan_path=frozen_path,
                run_quality_gates=False,
            )
        self.assertEqual(res_ok["status"], "PASS", res_ok)
        self.assertEqual(res_ok["exit_code"], 0)
        self.assertFalse((self.repo / "backend-go" / "server").exists())
        self.assertEqual(res_ok["changed_paths"], ["backend-go/cmd/server/main.go"])
        manifest = json.loads((ev_ok / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["checks"]["BACKEND-CHECK"]["status"], "PASS")
        go_build_rec = next(
            r for r in manifest["command_receipts"] if r["observations"]["check_id"] == "go-build"
        )
        self.assertEqual(go_build_rec["status"], "PASS")
        self.assertEqual(go_build_rec["exit_code"], 0)
        self.assertEqual(go_build_rec["command"], ["go", "build", "-o", "/dev/null", "./cmd/server"])
        self.assertEqual(go_build_rec["command_sha256"], frozen_cmd_sha)
        self.assertEqual(go_build_rec["diff_sha256"], res_ok["diff_sha256"])

        self._write("backend-go/cmd/server/main.go", "package main\n\nfunc main() { undefinedSymbol() }\n")
        ev_bad = self.root / "ev_go_bad"
        with patch.dict(os.environ, {"PATH": env_path}):
            res_bad = check_mod.run_checks(
                self.repo,
                base_sha=base_go,
                profile="software",
                evidence_dir=ev_bad,
                frozen_plan_path=frozen_path,
                run_quality_gates=False,
            )
        self.assertEqual(res_bad["status"], "FAIL")
        self.assertEqual(res_bad["exit_code"], 1)
        self.assertFalse((self.repo / "backend-go" / "server").exists())
        bad_build = next(r for r in res_bad["results"] if r["check_id"] == "go-build")
        self.assertEqual(bad_build["status"], "FAIL")
        self.assertNotEqual(bad_build["exit_code"], 0)


if __name__ == "__main__":
    unittest.main()
