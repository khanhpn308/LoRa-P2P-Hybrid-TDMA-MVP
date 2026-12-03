"""Offline, hermetic checks for the Native Harness onboarding doctor."""
from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import harness_doctor as doctor


class HarnessDoctorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        service_refs = {"postgres": "postgres:16-alpine", "mqtt-dev": "eclipse-mosquitto:2.0", "reverse-proxy": "nginx:1.27-alpine"}
        pin_mock = patch.object(doctor, "service_image_pins", side_effect=lambda repo, profile: {
            name: service_refs[name] for name in doctor.required_services(profile)
        })
        pin_mock.start()
        self.addCleanup(pin_mock.stop)
        for path in (
            "AGENTS.md",
            "docs/agent_harness/workflows/harness-fast-lane.md",
            "docs/agent_harness/workflows/harness-quality-gates.md",
            ".agents/agents/harness-coordinator.md",
        ):
            f = self.repo / path
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text("fixture\n", encoding="utf-8")
        version = self.repo / "firmware/esp-idf-version.txt"
        version.parent.mkdir(parents=True, exist_ok=True)
        version.write_text("v6.1\n", encoding="utf-8")

        self.os_release_file = self.repo / ".test_etc/os-release"
        self.os_release_file.parent.mkdir(parents=True, exist_ok=True)
        self.os_release_file.write_text(
            'ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\n',
            encoding="utf-8",
        )
        self.apt_sources_dir = self.repo / ".test_etc/sources.list.d"
        self.apt_sources_dir.mkdir(parents=True, exist_ok=True)
        os_patch = patch.object(doctor, "OS_RELEASE_PATH", self.os_release_file)
        src_patch = patch.object(doctor, "DOCKER_APT_SOURCES_DIR", self.apt_sources_dir)
        os_patch.start()
        src_patch.start()
        self.addCleanup(os_patch.stop)
        self.addCleanup(src_patch.stop)

    @staticmethod
    def which(name):
        return None if name == "agy" else "/usr/bin/" + name

    def _healthy_codegraph_stdout(self, argv, timeout=10, *, max_output=8192):
        exe = Path(argv[0]).name
        if exe == "codegraph":
            if argv[1:] == ["--version"]:
                return (0, "1.6.2\n")
            if len(argv) >= 4 and argv[1] == "status" and argv[3] == "--json":
                repo_path = str(self.repo.resolve())
                return (0, json.dumps({
                    "initialized": True,
                    "version": "1.6.2",
                    "projectPath": repo_path,
                    "indexPath": str(self.repo.resolve() / ".codegraph"),
                    "fileCount": 10,
                    "nodeCount": 50,
                    "edgeCount": 80,
                    "languages": ["c", "go", "python", "tsx", "typescript", "kotlin"],
                    "pendingChanges": {"added": 0, "modified": 0, "removed": 0},
                    "worktreeMismatch": None,
                    "index": {"state": "complete", "reindexRecommended": False},
                }))
            if len(argv) >= 2 and argv[1] == "query":
                return (0, json.dumps([{"node": {"name": "main", "filePath": "scripts/harness_doctor.py"}}]))
            if len(argv) >= 2 and argv[1] == "callers":
                return (0, json.dumps({"symbol": "main", "callers": []}))
            if len(argv) >= 2 and argv[1] == "files":
                return (0, json.dumps([{"path": "scripts/harness_doctor.py"}]))
        return (1, "")

    def report(self, profile="core", probe=None, auth=True, which=None,
               check_auth=False, probe_stdout=None):
        with patch.object(doctor.shutil, "which", side_effect=which or self.which), \
             patch.object(doctor, "probe", side_effect=probe or (lambda *a, **k: True)) as called, \
             patch.object(doctor, "probe_stdout", side_effect=probe_stdout or self._healthy_codegraph_stdout), \
             patch.object(doctor, "auth_configured", return_value=auth), \
             patch.object(doctor, "detect_expected_codegraph_languages", return_value=set()), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b""
            value = doctor.collect(repo=self.repo, profile=profile,
                                   check_auth=check_auth)
            return value, called.call_args_list

    def test_core_ready_without_docker_or_agy(self):
        result, calls = self.report()
        self.assertTrue(result["ready"])
        self.assertIn("docker_daemon",
                      [x["check"] for x in result["checks"] if x["status"] == "SKIP"])
        self.assertFalse(any("docker" in str(call) for call in calls))

    def test_does_not_validate_github_auth_online_by_default(self):
        result, calls = self.report()
        self.assertEqual(next(x for x in result["checks"]
                              if x["check"] == "gh_auth_online")["status"], "SKIP")
        self.assertFalse(any("auth" in str(call) for call in calls))

    def test_optional_online_auth_is_explicit(self):
        _, calls = self.report(check_auth=True)
        self.assertTrue(any("auth" in str(call) for call in calls))

    def test_missing_python_status_uses_version_check(self):
        with patch.object(doctor.sys, "version_info", (3, 9, 0)):
            result, _ = self.report()
        self.assertIn("python", result["failed_required_checks"])

    def test_missing_agent_config_blocks_core(self):
        (self.repo / "AGENTS.md").unlink()
        result, _ = self.report()
        self.assertIn("config:AGENTS.md", result["failed_required_checks"])

    def test_no_ai_cli_blocks_core(self):
        result, _ = self.report(which=lambda n: None if n in ("agy", "codex")
                                else "/usr/bin/" + n)
        self.assertIn("ai_provider", result["failed_required_checks"])

    def test_missing_gh_auth_config_blocks_core(self):
        result, _ = self.report(auth=False)
        self.assertIn("gh_auth_config", result["failed_required_checks"])

    def test_firmware_requires_engine_and_pinned_image(self):
        def mock_probe(args, *rest):
            return "docker" not in args[0] or args[1] != "info"
        result, _ = self.report(profile="firmware", probe=mock_probe)
        self.assertIn("docker_daemon", result["failed_required_checks"])
        self.assertIn("esp_idf_image", result["failed_required_checks"])
        self.assertNotIn("esp_idf_pin", result["failed_required_checks"])

    def test_infra_requires_compose(self):
        def mock_probe(args, *rest):
            return args[:3] != ["docker", "compose", "version"]
        result, _ = self.report(profile="infra", probe=mock_probe)
        self.assertIn("docker_compose", result["failed_required_checks"])
        self.assertNotIn("esp_idf_image", result["failed_required_checks"])

    def test_service_image_checks_by_profile(self):
        def missing_postgres(args, *rest):
            return "postgres:16-alpine" not in args
        for profile in ("backend", "infra", "all"):
            with self.subTest(profile=profile):
                report, _ = self.report(profile=profile, probe=missing_postgres)
                self.assertIn("postgres_image", report["failed_required_checks"])
                checks = {entry["check"]: entry["status"] for entry in report["checks"]}
                self.assertEqual(checks["mqtt_image"], "PASS")
                self.assertEqual(checks["nginx_image"], "PASS")
        for profile in ("core", "firmware"):
            report, _ = self.report(profile=profile)
            checks = {entry["check"]: entry["status"] for entry in report["checks"]}
            self.assertEqual(checks["postgres_image"], "SKIP")
            self.assertEqual(checks["compose_image_pins"], "SKIP")
        with patch.object(doctor, "service_image_pins", side_effect=ValueError("invalid")):
            report, _ = self.report(profile="infra")
        self.assertIn("compose_image_pins", report["failed_required_checks"])
        self.assertIn("postgres_image", report["failed_required_checks"])

    def test_missing_pin_blocks_firmware(self):
        (self.repo / "firmware/esp-idf-version.txt").write_text("v5.4\n")
        result, _ = self.report(profile="firmware")
        self.assertIn("esp_idf_pin", result["failed_required_checks"])

    def test_dirty_worktree_warns_without_discarding_files(self):
        sentinel = self.repo / "uncommitted.txt"
        sentinel.write_text("preserve", encoding="utf-8")
        with patch.object(doctor.shutil, "which", side_effect=self.which), \
             patch.object(doctor, "probe", return_value=True), \
             patch.object(doctor, "probe_stdout", side_effect=self._healthy_codegraph_stdout), \
             patch.object(doctor, "detect_expected_codegraph_languages", return_value=set()), \
             patch.object(doctor, "auth_configured", return_value=True), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b"?? uncommitted.txt\n"
            result = doctor.collect(repo=self.repo)
        self.assertTrue(result["ready"])
        self.assertEqual(next(x for x in result["checks"]
                              if x["check"] == "working_tree")["status"], "WARN")
        self.assertEqual(sentinel.read_text(), "preserve")

    def test_token_never_printed_or_serialized(self):
        secret = "SENTINEL_DO_NOT_DISCLOSE_123"
        with patch.dict(doctor.os.environ, {"GH_TOKEN": secret}):
            result, _ = self.report()
        self.assertNotIn(secret, json.dumps(result))
        self.assertNotIn(secret, str(result))

    def test_json_schema_machine_readable(self):
        report, _ = self.report()
        payload = json.loads(json.dumps(report, ensure_ascii=False))
        self.assertEqual(payload["schema_version"], 1)
        self.assertIsInstance(payload["checks"], list)
        self.assertIsInstance(payload["failed_required_checks"], list)
        self.assertIn("ready", payload)

    def test_invalid_profile_rejected(self):
        with self.assertRaises(ValueError):
            doctor.collect(repo=self.repo, profile="production")

    def test_main_json_exit_code_and_output(self):
        result, _ = self.report()
        stream = io.StringIO()
        with patch.object(doctor, "collect", return_value=result), \
             contextlib.redirect_stdout(stream):
            code = doctor.main(["--json"])
        self.assertEqual(code, 0)
        self.assertTrue(json.loads(stream.getvalue())["ready"])

    def test_backend_profile_detects_go_version_drift_and_uses_pinned_docker(self):
        (self.repo / ".go-version").write_text("1.27.3\n", encoding="utf-8")
        (self.repo / "backend-go").mkdir()
        (self.repo / "backend-go/go.mod").write_text("module example\n\ngo 1.27.3\n", encoding="utf-8")

        web = self.repo / "clients/web-dashboard"
        (web / "node_modules").mkdir(parents=True)
        for name in ("package.json", "package-lock.json", "node_modules/.package-lock.json"):
            (web / name).write_text("{}\n", encoding="utf-8")

        def mock_stdout(argv, timeout=10, *, max_output=8192):
            if Path(argv[0]).name == "go" and argv[1:] == ["version"]:
                return (0, "go version go1.27.1 linux/amd64")
            return self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)

        with patch.object(doctor.shutil, "which", side_effect=self.which), \
             patch.object(doctor, "probe", return_value=True), \
             patch.object(doctor, "probe_stdout", side_effect=mock_stdout), \
             patch.object(doctor, "detect_expected_codegraph_languages", return_value=set()), \
             patch.object(doctor, "auth_configured", return_value=True), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b""
            report = doctor.collect(repo=self.repo, profile="backend")
        self.assertTrue(report["ready"])
        host_chk = next(x for x in report["checks"] if x["check"] == "go_host_version")
        self.assertEqual(host_chk["status"], "WARN")
        self.assertIn("drift", host_chk["detail"].lower())

        # If neither host Go matches nor Docker image is cached, go_toolchain fails.
        def mock_probe(args, *rest):
            return "golang:1.27.3-alpine" not in args

        with patch.object(doctor.shutil, "which", side_effect=self.which), \
             patch.object(doctor, "probe", side_effect=mock_probe), \
             patch.object(doctor, "probe_stdout", side_effect=mock_stdout), \
             patch.object(doctor, "detect_expected_codegraph_languages", return_value=set()), \
             patch.object(doctor, "auth_configured", return_value=True), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b""
            blocked = doctor.collect(repo=self.repo, profile="backend")
        self.assertIn("go_toolchain", blocked["failed_required_checks"])

    def test_backend_includes_web_infra_and_legacy_aliases(self):
        backend, _ = self.report(profile="backend")
        for alias in ("web", "infra"):
            legacy, _ = self.report(profile=alias)
            self.assertEqual(backend, legacy)
        self.assertEqual(backend["profile"], "backend")
        for check in ("go_pin", "web_lockfile", "web_deps_cache"):
            self.assertIn(check, backend["failed_required_checks"])
        by_name = {entry["check"]: entry["status"] for entry in backend["checks"]}
        self.assertEqual(by_name["esp_idf_image"], "SKIP")
        self.assertEqual(by_name["docker_compose"], "PASS")
        self.assertEqual(by_name["postgres_image"], "PASS")
        self.assertEqual(by_name["mqtt_image"], "PASS")
        self.assertEqual(by_name["nginx_image"], "PASS")

    def test_web_and_firmware_dependency_caches_fail_closed_when_missing(self):
        (self.repo / "clients/web-dashboard").mkdir(parents=True)
        (self.repo / "clients/web-dashboard/package.json").write_text("{}\n", encoding="utf-8")
        (self.repo / "clients/web-dashboard/package-lock.json").write_text("{}\n", encoding="utf-8")
        web_missing, _ = self.report(profile="backend")
        self.assertIn("web_deps_cache", web_missing["failed_required_checks"])

        (self.repo / "clients/web-dashboard/node_modules").mkdir()
        (self.repo / "clients/web-dashboard/node_modules/.package-lock.json").write_text("{}\n", encoding="utf-8")
        web_ok, _ = self.report(profile="backend")
        self.assertNotIn("web_deps_cache", web_ok["failed_required_checks"])

        (self.repo / "firmware/gateway_master").mkdir(parents=True)
        (self.repo / "firmware/gateway_master/dependencies.lock").write_text(
            "dependencies:\n  espressif/mqtt:\n    version: 1.1.0\n", encoding="utf-8"
        )
        fw_missing, _ = self.report(profile="firmware")
        self.assertIn("firmware_deps_cache", fw_missing["failed_required_checks"])

        (self.repo / "firmware/gateway_master/managed_components/espressif__mqtt").mkdir(parents=True)
        fw_ok, _ = self.report(profile="firmware")
        self.assertNotIn("firmware_deps_cache", fw_ok["failed_required_checks"])

    def test_symlinked_agents_md_unsafe_git_filter_and_prod_env_blocked(self):
        agents = self.repo / "AGENTS.md"
        agents.unlink()
        other = self.repo / "OTHER.md"
        other.write_text("x\n", encoding="utf-8")
        agents.symlink_to(other)
        res_sym, _ = self.report()
        self.assertIn("agents_context_integrity", res_sym["failed_required_checks"])

        agents.unlink()
        agents.write_text("fixture\n", encoding="utf-8")
        with patch.object(doctor.shutil, "which", side_effect=self.which), \
             patch.object(doctor, "probe", return_value=True), \
             patch.object(doctor, "probe_stdout", return_value=(0, "filter.evil.clean cat")), \
             patch.object(doctor, "auth_configured", return_value=True), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b""
            res_flt = doctor.collect(repo=self.repo)
        self.assertIn("git_clean_filters", res_flt["failed_required_checks"])

        with patch.dict(doctor.os.environ, {"LORA_ALLOW_PROD_DB": "1"}):
            res_env, _ = self.report()
        self.assertIn("env_isolation", res_env["failed_required_checks"])

    def test_capabilities_matrix_never_claims_full_access_is_os_sandbox(self):
        report, _ = self.report()
        roles = {c["role"]: c for c in report["capabilities"]}
        self.assertIn("coordinator", roles)
        self.assertIn("auditor", roles)
        self.assertIn("no_os_sandbox", roles["coordinator"]["isolation_mode"])
        self.assertIn("read_only", roles["auditor"]["isolation_mode"])

    def test_smoke_mode_fails_closed_on_smoke_failure(self):
        result, _ = self.report()
        fake_smoke = {"executed": True, "passed": False,
                      "checks": [{"smoke": "quality_gates_head", "status": "FAIL", "exit_code": 1}]}
        stream = io.StringIO()
        with patch.object(doctor, "collect", return_value=result), \
             patch.object(doctor, "run_smoke_checks", return_value=fake_smoke), \
             contextlib.redirect_stdout(stream):
            code = doctor.main(["--json", "--smoke"])
        self.assertEqual(code, 1)
        payload = json.loads(stream.getvalue())
        self.assertFalse(payload["ready"])
        self.assertIn("smoke:quality_gates_head", payload["failed_required_checks"])

    def test_onboarding_separates_task_quality_from_environment(self):
        for gate_rc, env_rc, expected_status, expected_code in (
            (0, 0, "TASK_QUALITY_PASS", 0),
            (1, 0, "TASK_QUALITY_BLOCKED", 0),
            (1, 1, "TASK_QUALITY_BLOCKED", 1),
            (0, 1, "TASK_QUALITY_PASS", 1),
            (2, 0, "TASK_QUALITY_NOT_VERIFIED", 1),
            (None, 0, "TASK_QUALITY_NOT_VERIFIED", 1),
        ):
            with self.subTest(gate=gate_rc, env=env_rc):
                report, _ = self.report()
                smoke = {"executed": True, "passed": gate_rc == env_rc == 0,
                         "checks": [
                             {"smoke": "g0_agent_context", "status": "PASS" if env_rc == 0 else "FAIL", "exit_code": env_rc},
                             {"smoke": "verify_structure", "status": "PASS", "exit_code": 0},
                             {"smoke": "quality_gates_head", "status": "PASS" if gate_rc == 0 else "FAIL", "exit_code": gate_rc, "quality_status": expected_status},
                         ]}
                stream = io.StringIO()
                with patch.object(doctor, "collect", return_value=report), \
                     patch.object(doctor, "run_smoke_checks", return_value=smoke), \
                     contextlib.redirect_stdout(stream):
                    code = doctor.main(["--json", "--onboarding"])
                payload = json.loads(stream.getvalue())
                self.assertEqual(code, expected_code)
                self.assertEqual(payload["environment_ready"], env_rc == 0)
                self.assertEqual(payload["task_quality_status"], expected_status)
                self.assertEqual(payload["onboarding_ready"], expected_code == 0)
                self.assertEqual(payload["ready"], gate_rc == env_rc == 0)

    def test_onboarding_requires_complete_environment_smoke(self):
        report, _ = self.report()
        smoke = {"executed": True, "passed": True, "checks": [
            {"smoke": "quality_gates_head", "status": "PASS", "exit_code": 0,
             "quality_status": "TASK_QUALITY_PASS"}]}
        result = doctor.classify_readiness(report, smoke)
        self.assertFalse(result["onboarding_ready"])
        self.assertIn("smoke:g0_agent_context:missing_or_duplicate", result["environment_failed_checks"])

    def test_quality_gate_status_requires_real_report(self):
        source = "a" * 40
        report = {"source_sha": source, "base_sha": source,
                  "results": [], "ready_to_merge": False, "auto_check": "BLOCKED"}
        self.assertEqual(doctor.quality_gate_status(1, json.dumps(report)), "TASK_QUALITY_BLOCKED")
        report["auto_check"] = "AUTO_CHECK_PASS"
        self.assertEqual(doctor.quality_gate_status(0, json.dumps(report)), "TASK_QUALITY_PASS")
        for rc, output in ((1, ""), (1, "traceback"), (1, json.dumps(report)),
                           (0, "{}"), (2, json.dumps(report)), (None, json.dumps(report))):
            with self.subTest(rc=rc, output=output):
                self.assertEqual(doctor.quality_gate_status(rc, output), "TASK_QUALITY_NOT_VERIFIED")

    def test_onboarding_never_overrides_failed_required_dependency(self):
        report, _ = self.report(auth=False)
        smoke = {"executed": True, "passed": False, "checks": [
            {"smoke": "quality_gates_head", "status": "FAIL", "exit_code": 1,
             "quality_status": "TASK_QUALITY_BLOCKED"}]}
        result = doctor.classify_readiness(report, smoke)
        self.assertFalse(result["environment_ready"])
        self.assertFalse(result["onboarding_ready"])
        self.assertIn("gh_auth_config", result["environment_failed_checks"])

    def test_setup_harness_script_valid_and_read_only_by_default(self):
        setup_sh = Path(__file__).resolve().parents[2] / "scripts" / "setup_harness.sh"
        text = setup_sh.read_text(encoding="utf-8")
        self.assertNotIn("--needs-setup", text)
        res = doctor.subprocess.run(["bash", "-n", str(setup_sh)],
                                    capture_output=True, text=True, check=False)
        self.assertEqual(res.returncode, 0, res.stderr)

    def test_off_path_agy_and_node_version_checks(self):
        (self.repo / ".go-version").write_text("1.27.3\n", encoding="utf-8")
        (self.repo / "backend-go").mkdir()
        (self.repo / "backend-go/go.mod").write_text("module example\n\ngo 1.27.3\n", encoding="utf-8")
        web = self.repo / "clients/web-dashboard"
        (web / "node_modules").mkdir(parents=True)
        for name in ("package.json", "package-lock.json", "node_modules/.package-lock.json"):
            (web / name).write_text("{}\n", encoding="utf-8")

        fake_home = Path(self.tmp.name) / "home"
        lbin = fake_home / ".local" / "bin"
        lbin.mkdir(parents=True)
        for exe in ("agy", "node"):
            p = lbin / exe
            p.write_text("#!/bin/sh\n", encoding="utf-8")
            p.chmod(0o755)

        def which_missing(name):
            if name in ("agy", "node", "npm"):
                return None
            return "/usr/bin/" + name

        with patch.object(doctor.Path, "home", return_value=fake_home), \
             patch.object(doctor.shutil, "which", side_effect=which_missing), \
             patch.object(doctor, "probe", return_value=True), \
             patch.object(doctor, "auth_configured", return_value=True), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b""
            report = doctor.collect(repo=self.repo, profile="backend")
        by_name = {x["check"]: x for x in report["checks"]}
        self.assertEqual(by_name["agy_cli"]["status"], "WARN")
        self.assertIn("off-PATH", by_name["agy_cli"]["detail"])
        self.assertEqual(by_name["node_cli"]["status"], "FAIL")
        self.assertIn("off-PATH", by_name["node_cli"]["detail"])

        def old_node_stdout(argv, timeout=10, *, max_output=8192):
            if Path(argv[0]).name == "node" and argv[1:] == ["--version"]:
                return (0, "v18.19.1\n")
            if Path(argv[0]).name == "go" and argv[1:] == ["version"]:
                return (0, "go version go1.27.3 linux/amd64\n")
            return self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)

        with patch.object(doctor.shutil, "which", side_effect=self.which), \
             patch.object(doctor, "probe", return_value=True), \
             patch.object(doctor, "probe_stdout", side_effect=old_node_stdout), \
             patch.object(doctor, "detect_expected_codegraph_languages", return_value=set()), \
             patch.object(doctor, "auth_configured", return_value=True), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b""
            old_report = doctor.collect(repo=self.repo, profile="backend")
        self.assertIn("node_cli", old_report["failed_required_checks"])

        def modern_node_stdout(argv, timeout=10, *, max_output=8192):
            if Path(argv[0]).name == "node" and argv[1:] == ["--version"]:
                return (0, "v24.22.3\n")
            if Path(argv[0]).name == "go" and argv[1:] == ["version"]:
                return (0, "go version go1.27.3 linux/amd64\n")
            return self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)

        with patch.object(doctor.shutil, "which", side_effect=self.which), \
             patch.object(doctor, "probe", return_value=True), \
             patch.object(doctor, "probe_stdout", side_effect=modern_node_stdout), \
             patch.object(doctor, "detect_expected_codegraph_languages", return_value=set()), \
             patch.object(doctor, "auth_configured", return_value=True), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b""
            ok_report = doctor.collect(repo=self.repo, profile="backend")
        self.assertNotIn("node_cli", ok_report["failed_required_checks"])

    def test_codegraph_required_in_every_profile_never_skipped(self):
        for profile in ("core", "firmware", "backend", "all"):
            with self.subTest(profile=profile):
                report, _ = self.report(profile=profile)
                by_name = {c["check"]: c for c in report["checks"]}
                for name in ("codegraph_cli", "codegraph_index", "codegraph_coverage", "codegraph_query"):
                    self.assertTrue(by_name[name]["required"])
                    self.assertEqual(by_name[name]["status"], "PASS")
                cap = next(c for c in report["capabilities"] if c["role"] == "codegraph")
                self.assertEqual(cap["status"], "AVAILABLE")

    def test_codegraph_missing_or_off_path_blocks_ready_and_onboarding(self):
        missing_report, _ = self.report(
            which=lambda name: None if name == "codegraph" else self.which(name)
        )
        self.assertFalse(missing_report["ready"])
        for name in ("codegraph_cli", "codegraph_index", "codegraph_coverage", "codegraph_query"):
            self.assertIn(name, missing_report["failed_required_checks"])
        smoke = {
            "executed": True,
            "passed": True,
            "checks": [
                {"smoke": "g0_agent_context", "status": "PASS", "exit_code": 0},
                {"smoke": "verify_structure", "status": "PASS", "exit_code": 0},
                {"smoke": "quality_gates_head", "status": "PASS", "exit_code": 0, "quality_status": "TASK_QUALITY_PASS"},
            ],
        }
        classified = doctor.classify_readiness(dict(missing_report), smoke)
        self.assertFalse(classified["environment_ready"])
        self.assertFalse(classified["onboarding_ready"])

        fake_home = Path(self.tmp.name) / "cg_home"
        lbin = fake_home / ".local" / "bin"
        lbin.mkdir(parents=True)
        cg_file = lbin / "codegraph"
        cg_file.write_text("#!/bin/sh\n", encoding="utf-8")
        cg_file.chmod(0o755)
        with patch.object(doctor.Path, "home", return_value=fake_home):
            off_path, _ = self.report(
                which=lambda name: None if name == "codegraph" else self.which(name)
            )
        by_name = {c["check"]: c for c in off_path["checks"]}
        self.assertEqual(by_name["codegraph_cli"]["status"], "FAIL")
        self.assertIn("off-PATH", by_name["codegraph_cli"]["detail"])

    def test_codegraph_unrelated_or_old_version_blocks(self):
        def old_ver(argv, timeout=10, *, max_output=8192):
            if Path(argv[0]).name == "codegraph" and argv[1:] == ["--version"]:
                return (0, "1.5.0\n")
            return self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)

        old_report, _ = self.report(probe_stdout=old_ver)
        self.assertIn("codegraph_cli", old_report["failed_required_checks"])

        def unrelated_tool(argv, timeout=10, *, max_output=8192):
            if Path(argv[0]).name == "codegraph" and argv[1:] == ["--version"]:
                return (0, "1.6.2\n")
            if Path(argv[0]).name == "codegraph" and argv[1] == "status":
                return (0, "unrelated codegraph output\n")
            return (1, "")

        bad_tool, _ = self.report(probe_stdout=unrelated_tool)
        self.assertIn("codegraph_cli", bad_tool["failed_required_checks"])
        self.assertIn("codegraph_index", bad_tool["failed_required_checks"])

    def test_codegraph_missing_stale_wrong_root_coverage_and_query_failures(self):
        repo_path = str(self.repo.resolve())
        cases = [
            ("missing", {"initialized": False, "version": "1.6.2", "projectPath": repo_path, "indexPath": repo_path + "/.codegraph"}, "codegraph_index", "missing"),
            ("stale", {
                "initialized": True, "version": "1.6.2", "projectPath": repo_path, "indexPath": repo_path + "/.codegraph",
                "fileCount": 10, "nodeCount": 50, "languages": ["c", "go", "python"],
                "pendingChanges": {"added": 0, "modified": 2, "removed": 0}, "worktreeMismatch": None,
                "index": {"state": "complete", "reindexRecommended": False},
            }, "codegraph_index", "stale"),
            ("wrong_root", {
                "initialized": True, "version": "1.6.2", "projectPath": "/other/repo", "indexPath": "/other/repo/.codegraph",
                "fileCount": 10, "nodeCount": 50, "languages": ["c", "go", "python"],
                "pendingChanges": {"added": 0, "modified": 0, "removed": 0}, "worktreeMismatch": None,
                "index": {"state": "complete", "reindexRecommended": False},
            }, "codegraph_index", "mismatch"),
        ]
        for label, status_payload, expected_check, expected_text in cases:
            with self.subTest(case=label):
                def custom_stdout(argv, timeout=10, *, max_output=8192, payload=status_payload):
                    if Path(argv[0]).name == "codegraph" and argv[1] == "status":
                        return (0, json.dumps(payload))
                    return self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)

                rep, _ = self.report(probe_stdout=custom_stdout)
                self.assertFalse(rep["ready"])
                self.assertIn(expected_check, rep["failed_required_checks"])
                chk = next(c for c in rep["checks"] if c["check"] == expected_check)
                self.assertIn(expected_text, chk["detail"].lower())

        # Unsupported/missing language coverage: index passes, coverage and query fail.
        with patch.object(doctor.shutil, "which", side_effect=self.which), \
             patch.object(doctor, "probe", return_value=True), \
             patch.object(doctor, "probe_stdout", side_effect=lambda argv, timeout=10, *, max_output=8192: (
                 (0, json.dumps({
                     "initialized": True, "version": "1.6.2", "projectPath": repo_path,
                     "indexPath": repo_path + "/.codegraph", "fileCount": 10, "nodeCount": 50,
                     "languages": ["python"], "pendingChanges": {"added": 0, "modified": 0, "removed": 0},
                     "worktreeMismatch": None, "index": {"state": "complete", "reindexRecommended": False},
                 })) if Path(argv[0]).name == "codegraph" and argv[1] == "status"
                 else self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)
             )), \
             patch.object(doctor, "detect_expected_codegraph_languages", return_value={"c", "go", "python"}), \
             patch.object(doctor, "auth_configured", return_value=True), \
             patch.object(doctor.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = b""
            cov_fail = doctor.collect(repo=self.repo, profile="core")
        cov_checks = {c["check"]: c for c in cov_fail["checks"]}
        self.assertEqual(cov_checks["codegraph_index"]["status"], "PASS")
        self.assertEqual(cov_checks["codegraph_coverage"]["status"], "FAIL")
        self.assertIn("c, go", cov_checks["codegraph_coverage"]["detail"])
        self.assertEqual(cov_checks["codegraph_query"]["status"], "FAIL")

        # Query failure blocks ready & onboarding.
        def broken_query(argv, timeout=10, *, max_output=8192):
            if Path(argv[0]).name == "codegraph" and argv[1] == "query":
                return (1, "")
            return self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)

        q_fail, _ = self.report(probe_stdout=broken_query)
        self.assertFalse(q_fail["ready"])
        self.assertIn("codegraph_query", q_fail["failed_required_checks"])
        self.assertEqual(next(c for c in q_fail["checks"] if c["check"] == "codegraph_coverage")["status"], "PASS")

    def test_codegraph_doctor_never_creates_index_when_missing(self):
        self.assertFalse((self.repo / ".codegraph").exists())
        rep, _ = self.report(
            probe_stdout=lambda argv, timeout=10, *, max_output=8192: (
                (0, json.dumps({
                    "initialized": False, "version": "1.6.2",
                    "projectPath": str(self.repo.resolve()),
                    "indexPath": str(self.repo.resolve() / ".codegraph"),
                })) if Path(argv[0]).name == "codegraph" and argv[1] == "status"
                else self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)
            )
        )
        self.assertFalse(rep["ready"])
        self.assertFalse((self.repo / ".codegraph").exists())

    def test_os_platform_and_docker_apt_sources_ubuntu_24_and_26(self):
        # Golden Journey compatibility: manifest file is absent from repo fixture.
        self.assertFalse((self.repo / "scripts/harness_bootstrap_manifest.json").exists())

        for version_id, codename, expected_status in (
            ("24.04", "noble", "FULLY_SUPPORTED"),
            ("26.04", "resolute", "NOT_VERIFIED"),
        ):
            with self.subTest(version_id=version_id, codename=codename):
                self.os_release_file.write_text(
                    f'ID=ubuntu\nVERSION_ID="{version_id}"\nVERSION_CODENAME={codename}\n',
                    encoding="utf-8",
                )
                # Core profile skips docker_apt_sources even if absent.
                with patch("harness_bootstrap.platform.machine", return_value="x86_64"):
                    core_rep, _ = self.report(profile="core")
                self.assertTrue(core_rep["ready"])
                self.assertEqual(core_rep["platform"]["codename"], codename)
                self.assertEqual(core_rep["platform_support_status"], expected_status)
                core_checks = {c["check"]: c["status"] for c in core_rep["checks"]}
                self.assertEqual(core_checks["os_platform"], "PASS")
                self.assertEqual(core_checks["docker_apt_sources"], "SKIP")

                # Firmware profile with absent docker.sources preserves working Docker (SKIP).
                src_file = self.apt_sources_dir / "docker.sources"
                if src_file.exists():
                    src_file.unlink()
                with patch("harness_bootstrap.platform.machine", return_value="x86_64"):
                    fw_absent, _ = self.report(profile="firmware")
                self.assertTrue(fw_absent["ready"])
                self.assertEqual(fw_absent["platform_support_status"], expected_status)
                self.assertEqual(
                    {c["check"]: c["status"] for c in fw_absent["checks"]}["docker_apt_sources"],
                    "SKIP",
                )

                # Matching docker.sources passes.
                src_file.write_text(
                    "Types: deb\n"
                    "URIs: https://download.docker.com/linux/ubuntu\n"
                    f"Suites: {codename}\n"
                    "Components: stable\n"
                    "Signed-By: /etc/apt/keyrings/docker.asc\n",
                    encoding="utf-8",
                )
                with patch("harness_bootstrap.platform.machine", return_value="x86_64"):
                    fw_ok, _ = self.report(profile="firmware")
                self.assertTrue(fw_ok["ready"])
                self.assertEqual(
                    {c["check"]: c["status"] for c in fw_ok["checks"]}["docker_apt_sources"],
                    "PASS",
                )

                # Mixed or wrong suite fails required check and demotes platform classification to UNSUPPORTED.
                wrong_suite = "resolute" if codename == "noble" else "noble"
                for bad in (
                    f"Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: {wrong_suite}\nComponents: stable\n",
                    "Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: noble resolute\nComponents: stable\n",
                ):
                    src_file.write_text(bad, encoding="utf-8")
                    fw_bad, _ = self.report(profile="firmware")
                    self.assertFalse(fw_bad["ready"])
                    self.assertIn("docker_apt_sources", fw_bad["failed_required_checks"])
                    self.assertEqual(fw_bad["platform_support_status"], "UNSUPPORTED")

                # Legacy docker.list fails required check.
                src_file.unlink()
                (self.apt_sources_dir / "docker.list").write_text("deb https://example.invalid x y\n", encoding="utf-8")
                fw_legacy, _ = self.report(profile="firmware")
                self.assertIn("docker_apt_sources", fw_legacy["failed_required_checks"])
                (self.apt_sources_dir / "docker.list").unlink()

    def test_compatibility_mode_and_unsupported_platforms(self):
        # Ubuntu 24.04 x86_64 with unhydrated repo caches remains FULLY_SUPPORTED at platform level while ready=False.
        (self.repo / ".go-version").write_text("1.27.3\n", encoding="utf-8")
        (self.repo / "backend-go").mkdir(exist_ok=True)
        (self.repo / "backend-go/go.mod").write_text("module example\n\ngo 1.27.3\n", encoding="utf-8")
        (self.repo / "clients/web-dashboard").mkdir(parents=True, exist_ok=True)
        (self.repo / "clients/web-dashboard/package.json").write_text("{}\n", encoding="utf-8")
        (self.repo / "clients/web-dashboard/package-lock.json").write_text("{}\n", encoding="utf-8")

        def ok_all_stdout(argv, timeout=10, *, max_output=8192):
            if Path(argv[0]).name == "node" and argv[1:] == ["--version"]:
                return (0, "v22.23.5\n")
            if Path(argv[0]).name == "go" and argv[1:] == ["version"]:
                return (0, "go version go1.27.3 linux/amd64\n")
            return self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)

        self.os_release_file.write_text('ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\n', encoding="utf-8")
        with patch("harness_bootstrap.platform.machine", return_value="x86_64"):
            unhydrated_24, _ = self.report(profile="all", probe_stdout=ok_all_stdout)
        self.assertFalse(unhydrated_24["ready"])
        self.assertEqual(unhydrated_24["failed_required_checks"], ["web_deps_cache"])
        self.assertEqual(unhydrated_24["platform_support_status"], "FULLY_SUPPORTED")

        # Unmanifested Linux distros pass when required capabilities pass -> COMPATIBILITY_MODE.
        for label, content in (
            ("debian_12", 'ID=debian\nVERSION_ID="12"\nVERSION_CODENAME=bookworm\n'),
            ("ubuntu_22", 'ID=ubuntu\nVERSION_ID="22.04"\nVERSION_CODENAME=jammy\n'),
            ("ubuntu_25", 'ID=ubuntu\nVERSION_ID="25.04"\nVERSION_CODENAME=plucky\n'),
            ("fedora_41", 'ID=fedora\nVERSION_ID="41"\n'),
        ):
            with self.subTest(compat_case=label):
                self.os_release_file.write_text(content, encoding="utf-8")
                with patch("harness_bootstrap.platform.machine", return_value="x86_64"):
                    rep, _ = self.report(profile="firmware")
                self.assertTrue(rep["ready"])
                self.assertEqual(rep["platform_support_status"], "COMPATIBILITY_MODE")
                by_name = {c["check"]: c["status"] for c in rep["checks"]}
                self.assertEqual(by_name["os_platform"], "PASS")
                self.assertEqual(by_name["docker_apt_sources"], "SKIP")

                # Unhydrated firmware cache keeps ready=False without falsely demoting COMPATIBILITY_MODE.
                (self.repo / "firmware/gateway_master").mkdir(parents=True, exist_ok=True)
                (self.repo / "firmware/gateway_master/dependencies.lock").write_text(
                    "dependencies:\n  espressif/mqtt:\n    version: 1.1.0\n", encoding="utf-8"
                )
                with patch("harness_bootstrap.platform.machine", return_value="x86_64"):
                    cache_miss_rep, _ = self.report(profile="firmware")
                self.assertFalse(cache_miss_rep["ready"])
                self.assertEqual(cache_miss_rep["failed_required_checks"], ["firmware_deps_cache"])
                self.assertEqual(cache_miss_rep["platform_support_status"], "COMPATIBILITY_MODE")
                (self.repo / "firmware/gateway_master/dependencies.lock").unlink()

                # Missing required capability in compatibility mode fails closed as UNSUPPORTED.
                bad_rep, _ = self.report(
                    profile="firmware",
                    which=lambda name: None if name == "codegraph" else self.which(name),
                )
                self.assertFalse(bad_rep["ready"])
                self.assertEqual(bad_rep["platform_support_status"], "UNSUPPORTED")

        # Mismatched codename, missing os-release, unsupported arch, and non-Linux fail closed as UNSUPPORTED.
        self.os_release_file.write_text('ID=ubuntu\nVERSION_ID="26.04"\nVERSION_CODENAME=noble\n', encoding="utf-8")
        mismatch_rep, _ = self.report(profile="firmware")
        self.assertFalse(mismatch_rep["ready"])
        self.assertIn("os_platform", mismatch_rep["failed_required_checks"])
        self.assertEqual(mismatch_rep["platform_support_status"], "UNSUPPORTED")

        with patch("harness_bootstrap.sys.platform", "win32"):
            win_rep, _ = self.report(profile="core")
        self.assertFalse(win_rep["ready"])
        self.assertIn("os_platform", win_rep["failed_required_checks"])
        self.assertEqual(win_rep["platform_support_status"], "UNSUPPORTED")

        # Ubuntu 24.04 aarch64 has manifest but is not yet live-verified -> NOT_VERIFIED.
        self.os_release_file.write_text('ID=ubuntu\nVERSION_ID="24.04"\nVERSION_CODENAME=noble\n', encoding="utf-8")
        with patch("harness_bootstrap.platform.machine", return_value="aarch64"):
            arm_rep, _ = self.report(profile="core")
        self.assertTrue(arm_rep["ready"])
        self.assertEqual(arm_rep["platform_support_status"], "NOT_VERIFIED")

    def test_executable_probes_and_filesystem_boundaries_fail_closed(self):
        # Codex present on PATH but failing `--version` probe must not pass ai_provider.
        def fail_codex_probe(argv, timeout=10):
            return Path(argv[0]).name != "codex"

        rep_ai, _ = self.report(profile="core", probe=fail_codex_probe)
        self.assertFalse(rep_ai["ready"])
        self.assertIn("ai_provider", rep_ai["failed_required_checks"])
        self.assertEqual(rep_ai["platform_support_status"], "UNSUPPORTED")
        by_name = {c["check"]: c for c in rep_ai["checks"]}
        self.assertEqual(by_name["codex_cli"]["status"], "WARN")
        self.assertIn("probe", by_name["codex_cli"]["detail"])
        worker_cap = next(c for c in rep_ai["capabilities"] if c["role"] == "worker")
        self.assertEqual(worker_cap["status"], "UNAVAILABLE_BLOCKED")

        # Broken gh executable probe fails core.
        rep_gh, _ = self.report(profile="core", probe=lambda argv, timeout=10: Path(argv[0]).name != "gh")
        self.assertIn("gh", rep_gh["failed_required_checks"])

        # Broken npm executable probe fails backend node_cli even when node >= 22.
        (self.repo / ".go-version").write_text("1.27.3\n", encoding="utf-8")
        (self.repo / "backend-go").mkdir(exist_ok=True)
        (self.repo / "backend-go/go.mod").write_text("module example\n\ngo 1.27.3\n", encoding="utf-8")
        web = self.repo / "clients/web-dashboard"
        (web / "node_modules").mkdir(parents=True, exist_ok=True)
        for name in ("package.json", "package-lock.json", "node_modules/.package-lock.json"):
            (web / name).write_text("{}\n", encoding="utf-8")

        def ok_node_stdout(argv, timeout=10, *, max_output=8192):
            if Path(argv[0]).name == "node" and argv[1:] == ["--version"]:
                return (0, "v22.23.5\n")
            if Path(argv[0]).name == "go" and argv[1:] == ["version"]:
                return (0, "go version go1.27.3 linux/amd64\n")
            return self._healthy_codegraph_stdout(argv, timeout=timeout, max_output=max_output)

        rep_npm, _ = self.report(
            profile="backend",
            probe=lambda argv, timeout=10: Path(argv[0]).name != "npm",
            probe_stdout=ok_node_stdout,
        )
        self.assertIn("node_cli", rep_npm["failed_required_checks"])

        # Symlinked .codegraph or symlinked ~/.local boundary fails filesystem_boundaries.
        (self.repo / ".codegraph").symlink_to(self.repo / "somewhere")
        rep_cg_sym, _ = self.report(profile="core")
        self.assertIn("filesystem_boundaries", rep_cg_sym["failed_required_checks"])
        self.assertEqual(rep_cg_sym["platform_support_status"], "UNSUPPORTED")
        (self.repo / ".codegraph").unlink()

        bad_home = Path(self.tmp.name) / "bad_home"
        bad_home.mkdir()
        (bad_home / ".local").symlink_to(Path(self.tmp.name) / "target_local")
        with patch.object(doctor.Path, "home", return_value=bad_home):
            rep_home_sym, _ = self.report(profile="core")
        self.assertIn("filesystem_boundaries", rep_home_sym["failed_required_checks"])
        self.assertEqual(rep_home_sym["platform_support_status"], "UNSUPPORTED")


if __name__ == "__main__":
    unittest.main()
