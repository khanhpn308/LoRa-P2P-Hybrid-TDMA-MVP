"""Synthetic regressions, disposable Git repositories, no keys or Docker required."""
import copy
import json
import os
from pathlib import Path
import re
import subprocess
import shlex
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "agent_harness"))
from verification import quality_gates as gates

FIXTURES = Path(__file__).parent / "fixtures" / "quality_gates"


class RuleTests(unittest.TestCase):
    def setUp(self):
        self.safe = json.loads((FIXTURES / "safe.json").read_text())
        self.unsafe = json.loads((FIXTURES / "unsafe.json").read_text())
        self.missing = json.loads((FIXTURES / "missing.json").read_text())
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.log = (FIXTURES / "runtime.log").read_bytes()
        (self.root / "runtime.log").write_bytes(self.log)
        self.source = {"source_sha": "a" * 40, "candidate_sha256": "b" * 64}

    def receipt(self, rule):
        return {**self.source, "command": ["trusted-local-test", rule], "tool_version": "fixture 1",
                "exit_code": 0, "receipt_path": "runtime.log", "receipt_sha256": gates.digest(self.log),
                "observations": copy.deepcopy(self.safe.get(rule, {"checks_complete": True}))}

    def check(self, rule, entry):
        return gates.receipt_check(rule, entry, self.root, self.source)[0]

    def test_safe_unsafe_and_missing_for_each_security_rule(self):
        for rule in gates.VALIDATORS:
            with self.subTest(rule=rule):
                entry = self.receipt(rule)
                self.assertEqual(self.check(rule, entry), "PASS")
                entry["observations"] = self.unsafe[rule]
                self.assertEqual(self.check(rule, entry), "FAIL")
                entry["observations"] = self.missing[rule]
                self.assertEqual(self.check(rule, entry), "NOT_VERIFIED")
                self.assertEqual(self.check(rule, None), "NOT_RUN")

    def test_public_ca_and_multiple_public_certificates_are_safe(self):
        entry = self.receipt("SEC-KEY-MOUNT")
        entry["observations"]["clients"][1]["mounts"].extend([
            {"source": "/public/backend.pem", "target": "/certs/backend.pem", "read_only": True,
             "kind": "public_certificate"},
            {"source": "/public/server.crt", "target": "/certs/server.crt", "read_only": True,
             "kind": "public_certificate"}])
        self.assertEqual(self.check("SEC-KEY-MOUNT", entry), "PASS")

    def test_wrong_sources_private_key_modes_writable_and_directory_mounts(self):
        for field, value, expected in (("source", "/other/backend.key", "FAIL"),
                                      ("mode", "0644", "FAIL"), ("read_only", False, "FAIL"),
                                      ("source", "/keys/../gw-a.key", "FAIL")):
            with self.subTest(field=field):
                entry = self.receipt("SEC-KEY-MOUNT")
                entry["observations"]["clients"][1]["mounts"][1][field] = value
                self.assertEqual(self.check("SEC-KEY-MOUNT", entry), expected)
        entry = self.receipt("SEC-KEY-MOUNT")
        entry["observations"]["clients"][1]["mounts"] = [
            {"source": "/all-keys", "target": "/certs", "read_only": True, "kind": "directory"}]
        self.assertEqual(self.check("SEC-KEY-MOUNT", entry), "NOT_VERIFIED")

    def test_acl_warning_owner_group_unreadable_and_startup_error(self):
        for change in ({"acl_uid": 0}, {"acl_gid": 0}, {"acl_readable": False}, {"broker_uid": 0}):
            entry = self.receipt("MQTT-ACL-PERM")
            entry["observations"].update(change)
            self.assertEqual(self.check("MQTT-ACL-PERM", entry), "FAIL")
        for raw in ((FIXTURES / "acl-warning.log").read_bytes(),
                    b"Error: Unable to open acl_file /config/acl\n",
                    b"Error: Address already in use\n", b"chown: Read-only file system\n"):
            (self.root / "runtime.log").write_bytes(raw)
            entry = self.receipt("MQTT-ACL-PERM")
            entry["receipt_sha256"] = gates.digest(raw)
            self.assertEqual(self.check("MQTT-ACL-PERM", entry), "FAIL")

    def test_acl_positive_summary_and_expected_tls_denials_are_allowed(self):
        raw = (b"PASS: broker uid1883, ACL owner1883:1883 mode0600; no ownership/startup warnings\n"
               b"OpenSSL Error: certificate verify failed\n")
        (self.root / "runtime.log").write_bytes(raw)
        entry = self.receipt("MQTT-ACL-PERM")
        entry["receipt_sha256"] = gates.digest(raw)
        self.assertEqual(self.check("MQTT-ACL-PERM", entry), "PASS")

    def test_unrelated_suite_warning_does_not_fail_acl(self):
        raw = b"DeprecationWarning: datetime.utcnow() is deprecated\n"
        (self.root / "runtime.log").write_bytes(raw)
        entry = self.receipt("MQTT-ACL-PERM")
        entry["receipt_sha256"] = gates.digest(raw)
        self.assertEqual(self.check("MQTT-ACL-PERM", entry), "PASS")

    def test_network_static_only_failed_control_wsl_and_exposure(self):
        for change, expected in (({"runtime": False}, "NOT_VERIFIED"),
                                 ({"control_reachable": False}, "NOT_VERIFIED"),
                                 ({"representative": False, "network_context": "WSL2 internal only"}, "NOT_VERIFIED")):
            entry = self.receipt("NET-LOOPBACK")
            entry["observations"].update(change)
            self.assertEqual(self.check("NET-LOOPBACK", entry), expected)
        entry = self.receipt("NET-LOOPBACK")
        entry["observations"]["bindings"][0]["non_loopback_reachable"] = True
        self.assertEqual(self.check("NET-LOOPBACK", entry), "FAIL")
        entry = self.receipt("NET-LOOPBACK")
        entry["observations"]["bindings"][0]["host_ip"] = "::1"
        self.assertEqual(self.check("NET-LOOPBACK", entry), "PASS")

    def test_receipt_integrity_and_failed_command(self):
        for change, expected in (({"source_sha": "c" * 40}, "NOT_VERIFIED"),
                                 ({"candidate_sha256": "c" * 64}, "NOT_VERIFIED"),
                                 ({"receipt_sha256": "c" * 64}, "NOT_VERIFIED"),
                                 ({"exit_code": 1}, "FAIL"),
                                 ({"exit_code": False}, "NOT_VERIFIED"),
                                 ({"tool_version": ""}, "NOT_VERIFIED"),
                                 ({"command": "test | true"}, "NOT_VERIFIED")):
            entry = self.receipt("NET-LOOPBACK")
            entry.update(change)
            self.assertEqual(self.check("NET-LOOPBACK", entry), expected)

    def test_malformed_observations_do_not_escape_json_reporting(self):
        for value in ([], "PASS", None, {"runtime_inventory_complete": True, "clients": [None]}):
            entry = self.receipt("SEC-KEY-MOUNT")
            entry["observations"] = value
            self.assertEqual(self.check("SEC-KEY-MOUNT", entry), "NOT_VERIFIED")

    def test_no_receipt_command_is_executed_or_echoed(self):
        entry = self.receipt("MQTT-ACL-PERM")
        entry["command"] = ["sh", "-c", "touch SHOULD_NOT_EXIST password=do-not-print"]
        with patch.object(subprocess, "run", side_effect=AssertionError("executed")):
            status, _, metadata = gates.receipt_check("MQTT-ACL-PERM", entry, self.root, self.source)
        self.assertEqual(status, "PASS")
        self.assertNotIn("do-not-print", json.dumps(metadata))
        self.assertFalse((self.root / "SHOULD_NOT_EXIST").exists())

    def test_receipt_symlinks_escapes_empty_and_secrets_fail_closed(self):
        (self.root / "alias.log").symlink_to(self.root / "runtime.log")
        (self.root / "alias-dir").symlink_to(self.root, target_is_directory=True)
        for name in ("../runtime.log", "/etc/passwd", "alias.log", "alias-dir/runtime.log"):
            entry = self.receipt("NET-LOOPBACK")
            entry["receipt_path"] = name
            self.assertEqual(self.check("NET-LOOPBACK", entry), "NOT_VERIFIED")
        for raw in (b"", b"POSTGRES_PASSWORD=synthetic-do-not-log\n"):
            (self.root / "runtime.log").write_bytes(raw)
            entry = self.receipt("NET-LOOPBACK")
            entry["receipt_sha256"] = gates.digest(raw)
            self.assertEqual(self.check("NET-LOOPBACK", entry), "NOT_VERIFIED")


class GitTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.git("init", "-q")
        self.write("README.md", "baseline\n")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base")
        self.base = self.git("rev-parse", "HEAD").decode().strip()

    def git(self, *args):
        return gates.git(self.root, *args)

    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data)
        return path

    def scan(self):
        return gates.evaluate(self.root, self.base)

    def rule(self, name):
        return next(r for r in self.scan()["results"] if r["rule_id"] == name)

    def test_docs_fixture_routes_without_docker_or_module_receipts(self):
        self.write("README.md", (FIXTURES / "docs-only.md").read_text())
        report = self.scan()
        self.assertEqual(report["risks"], ["all"])
        self.assertEqual(report["auto_check"], "AUTO_CHECK_PASS")
        self.assertEqual(report["human_security_review"], "NOT_REQUIRED")
        self.assertEqual(self.rule("NET-LOOPBACK")["status"], "NOT_RUN")
        self.assertFalse(report["ready_to_merge"])

    def test_module_and_security_routing(self):
        for name, risks in (("firmware/main.c", {"all", "firmware"}),
                            ("backend-go/main.go", {"all", "backend"}),
                            ("deploy/compose.yaml", {"all", "infra", "mqtt"}),
                            ("scripts/credentials.py", {"all", "security", "tooling"})):
            self.assertEqual(gates.route([name]), risks)
        self.write("deploy/compose.yaml", "services: {}\n")
        report = self.scan()
        self.assertEqual(report["auto_check"], "BLOCKED")
        self.assertEqual(report["human_security_review"], "HUMAN_SECURITY_REVIEW_PENDING")
        for name in gates.VALIDATORS:
            self.assertEqual(self.rule(name)["status"], "NOT_RUN")

    def test_standards_policy_documents_require_tooling_and_security(self):
        for name in ("docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md",
                     "docs/agent_harness/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md"):
            self.assertEqual(gates.route([name]), {"all", "tooling", "security"})

    def test_harness_control_paths_require_tooling_and_security(self):
        controls = (
            "AGENTS.md", "firmware/AGENTS.md", ".github/copilot-instructions.md",
            ".github/instructions/backend.instructions.md", ".agents/agents/harness-coordinator.md",
            "docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md",
            "docs/agent_harness/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
            "docs/agent_harness/standards/standards-migration.md",
            ".agents/skills/example/SKILL.md", ".agents/agents/worker.md", ".agents/agents/auditor.md",
            "docs/agent_harness/governance/provider-decision.md", ".codex/config.toml",
            "docs/agent_harness/workflows/harness-fast-lane.md", "docs/agent_harness/workflows/harness-quality-gates.md",
            "docs/agent_harness/workflows/AI_TASK_START_PROTOCOL.md", "docs/agent_harness/archive/agent-harness-firmware.md",
            "docs/agent_harness/archive/agy-supervised-pilot.md", "docs/agent_harness/README.md",
            "docs/agent_harness/governance/adr/0005-verified-bounded-mandatory-rule-partitions.md",
            "docs/agent_harness/knowledge/firmware/ESP32_LORA_ENGINEERING_PLAYBOOK.md",
            "docs/agent_harness/verification/QUALITY_SCORE.md",
            "docs/harness/README.md",
            "docs/standards/firmware/C_CODING_STANDARD_V2.md",
            "docs/references/harness-engineering/README.md",
            "docs/QUALITY_SCORE.md",
            "docs/development/coding-standards.md",
            "docs/development/firmware/C_CODING_STANDARD_V2.md",
            "docs/development/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md",
            "docs/development/harness-fast-lane.md",
            "docs/development/harness-quality-gates.md",
            "docs/development/ai_task_start_protocol.md",
            "docs/development/agent-harness-firmware.md",
            "docs/development/agy-supervised-pilot.md",
            "docs/development/c-clean-code-refactoring-standard.md",
            "docs/development/ccars-graph-first-adoption.md",
            "scripts/agent_harness/core/scope.py",
            "scripts/agent_harness/experiments/pilot.py",
        )
        for name in controls:
            with self.subTest(path=name):
                self.assertEqual(gates.route([name]), {"all", "tooling", "security"})

    def test_contract_and_adr_markdown_require_security_routing(self):
        for name in ("contracts/mqtt/topics.md", "contracts/mqtt/semantic-rules.md",
                     "contracts/mqtt/schemas/schedule.schema.json", "docs/adr/0002-mqtt-5.md"):
            with self.subTest(path=name):
                self.assertEqual(gates.route([name]), {"all", "infra", "mqtt", "security"})
        for name in ("contracts/api/contract-semantics.md", "contracts/radio-mac/specification.md",
                     "contracts/v1/overview.md", "contracts/README.md", "docs/adr/0003-esp-idf-v6-1.md",
                     "docs/adr/README.md"):
            with self.subTest(path=name):
                self.assertEqual(gates.route([name]), {"all", "security"})

    def test_contract_and_adr_only_cli_blocks_without_receipts(self):
        authorities = ("contracts/mqtt/topics.md", "contracts/mqtt/semantic-rules.md",
                       "contracts/api/contract-semantics.md", "docs/adr/0002-mqtt-5.md")
        for name in authorities:
            self.write(name, "Baseline authority\n")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "authority baseline")
        base = self.git("rev-parse", "HEAD").decode().strip()
        for name in authorities:
            for staged in (False, True):
                with self.subTest(path=name, staged=staged):
                    self.write(name, "Changed authority\nStatus: DRAFT\n")
                    if staged:
                        self.git("add", name)
                    try:
                        result = subprocess.run(
                            [sys.executable, gates.__file__, "--repo", str(self.root), "--base", base],
                            capture_output=True, text=True, timeout=30)
                        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                        report = json.loads(result.stdout)
                        self.assertEqual(report["changed_paths"], [name])
                        self.assertEqual(report["auto_check"], "BLOCKED")
                        self.assertIn("security", report["risks"])
                        self.assertEqual(next(r for r in report["results"] if r["rule_id"] == "SECURITY-CHECK")["status"], "NOT_RUN")
                        self.assertEqual(report["human_security_review"], "HUMAN_SECURITY_REVIEW_PENDING")
                        self.assertFalse(report["ready_to_merge"])
                    finally:
                        self.write(name, "Baseline authority\n")
                        if staged:
                            self.git("add", name)

    def test_control_only_cli_blocks_without_required_receipts(self):
        controls = ("AGENTS.md", ".agents/agents/harness-coordinator.md",
                    ".agents/agents/auditor.md", ".github/copilot-instructions.md",
                    "docs/agent_harness/workflows/harness-fast-lane.md",
                    "docs/agent_harness/workflows/harness-quality-gates.md",
                    "docs/agent_harness/standards/standards-migration.md",
                    "docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md",
                    "docs/agent_harness/standards/backend-go/GO_BACKEND_ENGINEERING_STANDARD_V2.md")
        for name in controls:
            self.write(name, "Baseline policy\n")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "policy baseline")
        base = self.git("rev-parse", "HEAD").decode().strip()
        for name in controls:
            for staged in (False, True):
                with self.subTest(path=name, staged=staged):
                    self.write(name, "Changed policy\n")
                    if staged:
                        self.git("add", name)
                    result = subprocess.run(
                        [sys.executable, gates.__file__, "--repo", str(self.root), "--base", base],
                        capture_output=True, text=True, timeout=30)
                    self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                    report = json.loads(result.stdout)
                    self.assertEqual(report["changed_paths"], [name])
                    self.assertEqual(report["risks"], ["all", "security", "tooling"])
                    for rule in ("TOOLING-CHECK", "SECURITY-CHECK"):
                        self.assertEqual(next(r for r in report["results"] if r["rule_id"] == rule)["status"], "NOT_RUN")
                    self.assertEqual(report["human_security_review"], "HUMAN_SECURITY_REVIEW_PENDING")
                    self.assertFalse(report["ready_to_merge"])
                    self.write(name, "Baseline policy\n")
                    if staged:
                        self.git("add", name)

    def test_ordinary_markdown_only_cli_keeps_fast_path(self):
        docs = ("README.md", "docs/development/notes.md", "docs/architecture/security-overview.md",
                "firmware/README.md", "backend-go/README.md", "deploy/README.md",
                ".github/pull_request_template.md")
        for name in docs:
            with self.subTest(path=name):
                self.assertEqual(gates.route([name]), {"all"})
        self.write("docs/development/notes.md", "Ordinary documentation update\n")
        result = subprocess.run(
            [sys.executable, gates.__file__, "--repo", str(self.root), "--base", self.base],
            capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["risks"], ["all"])
        self.assertEqual(report["auto_check"], "AUTO_CHECK_PASS")
        self.assertEqual(report["human_security_review"], "NOT_REQUIRED")
        self.assertTrue(all(r["status"] == "NOT_RUN" for r in report["results"]
                            if r["rule_id"] not in ("SECRET-SCAN", "DIFF-CHECK")))

    def test_harness_security_fixtures_do_not_select_live_infrastructure(self):
        self.assertEqual(gates.route(["tests/agent_harness/fixtures/quality_gates/acl-warning.log"]),
                         {"all", "tooling", "security"})

    def test_standalone_scanner_integration_test_routes_to_tooling_and_security_only(self):
        repo_root = Path(__file__).resolve().parents[2]
        scanner_test = "tests/integration/test_verify_no_secrets.py"
        self.assertTrue(gates.is_standalone_tooling_integration_test(scanner_test, repo=repo_root))
        # Missing repository context must fail closed rather than exempting the path.
        self.assertFalse(gates.is_standalone_tooling_integration_test(scanner_test))
        self.assertEqual(gates.route([scanner_test]), {"all", "infra", "mqtt", "tooling", "security"})
        self.assertEqual(gates.route([scanner_test], repo=repo_root), {"all", "tooling", "security"})
        self.assertEqual(
            gates.route(["scripts/verify_no_secrets.py", scanner_test], repo=repo_root),
            {"all", "tooling", "security"},
        )

        # Unclassified tests/integration paths, similar filenames, and mixed infra/MQTT changes retain infra+mqtt.
        for path, expected in (
            ("tests/integration/test_local_infra.py", {"all", "infra", "mqtt"}),
            ("tests/integration/test_infra_security.py", {"all", "infra", "mqtt", "security"}),
            ("tests/integration/test_unknown_integration.py", {"all", "infra", "mqtt"}),
            ("tests/integration/test_verify_no_secrets_extra.py", {"all", "infra", "mqtt", "security"}),
            ("tests/integration/sub/test_verify_no_secrets.py", {"all", "infra", "mqtt", "security"}),
            ("tests/integration/mqtt_session_key/test_mqtt_session_key_integration.py", {"all", "infra", "mqtt"}),
        ):
            with self.subTest(path=path):
                self.assertEqual(gates.route([path], repo=repo_root), expected)

        for infra_path in (
            "deploy/compose.yaml",
            "compose.yaml",
            ".env.staging",
            "contracts/mqtt/topics.md",
            "config/mosquitto.conf",
            "certs/tls.conf",
            "deploy/mosquitto.acl",
            "tests/integration/test_local_infra.py",
            "tests/integration/test_unknown_integration.py",
        ):
            with self.subTest(mixed=infra_path):
                risks = gates.route([scanner_test, infra_path], repo=repo_root)
                self.assertTrue({"infra", "mqtt"}.issubset(risks))

    def test_standalone_scanner_test_fail_closes_when_hash_mismatches_or_unreadable(self):
        scanner_test = "tests/integration/test_verify_no_secrets.py"
        real_bytes = (Path(__file__).resolve().parents[2] / scanner_test).read_bytes()
        self.write(scanner_test, real_bytes.decode("utf-8"))
        self.git("add", scanner_test)
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "scanner test baseline")
        base = self.git("rev-parse", "HEAD").decode().strip()

        # Reviewed content hash passes evaluate() with TOOLING-CHECK + SECURITY-CHECK only (plus dummy commit diff).
        self.write("scripts/verify_no_secrets.py", "# scanner touch\n")
        clean_report = gates.evaluate(self.root, base)
        self.assertEqual(clean_report["risks"], ["all", "security", "tooling"])
        for gate_id in ("INFRA-CHECK", "SEC-KEY-MOUNT", "MQTT-ACL-PERM", "NET-LOOPBACK", "TLS-AUTH/ACL-NEGATIVE"):
            self.assertEqual(next(r for r in clean_report["results"] if r["rule_id"] == gate_id)["status"], "NOT_RUN")

        # Any unreviewed edit (hash mismatch) or infra dependency introduction fails closed.
        for idx, body in enumerate((
            real_bytes.decode("utf-8") + "\n# unreviewed change\n",
            "import socket\nimport unittest\n",
            "import subprocess, unittest\nsubprocess.run(['docker', 'ps'])\n",
        )):
            with self.subTest(variant=idx):
                self.write(scanner_test, body)
                report = gates.evaluate(self.root, base)
                self.assertTrue({"infra", "mqtt", "tooling", "security"}.issubset(set(report["risks"])))
                self.assertEqual(report["auto_check"], "BLOCKED")

        # Symlink (unreadable via safe_read) and deleted/missing file also fail closed.
        (self.root / scanner_test).unlink()
        missing_report = gates.evaluate(self.root, base)
        self.assertTrue({"infra", "mqtt", "tooling", "security"}.issubset(set(missing_report["risks"])))
        self.assertEqual(missing_report["auto_check"], "BLOCKED")

        (self.root / scanner_test).symlink_to("scripts/verify_no_secrets.py")
        self.assertFalse(gates.is_standalone_tooling_integration_test(scanner_test, repo=self.root))
        self.assertTrue({"infra", "mqtt", "tooling", "security"}.issubset(gates.route([scanner_test], repo=self.root)))

    def test_hostile_git_fsmonitor_is_never_executed(self):
        with tempfile.TemporaryDirectory() as outside:
            hook = Path(outside) / "monitor.sh"
            marker = Path(outside) / "executed"
            hook.write_text("#!/bin/sh\ntouch " + shlex.quote(str(marker)) + "\n")
            hook.chmod(0o700)
            self.git("config", "core.fsmonitor", str(hook))
            self.assertEqual(self.scan()["auto_check"], "AUTO_CHECK_PASS")
            self.assertFalse(marker.exists())

    def test_git_conversion_filters_are_blocked_before_diff(self):
        self.write("data.txt", "baseline\n")
        self.write(".gitattributes", "data.txt filter=probe\n")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture")
        with tempfile.TemporaryDirectory() as outside:
            script = Path(outside) / "filter.sh"
            marker = Path(outside) / "executed"
            script.write_text("#!/bin/sh\ntouch " + shlex.quote(str(marker)) + "\ncat\n")
            script.chmod(0o700)
            for key in ("filter.probe.clean", "filter.probe.process"):
                self.git("config", key, str(script))
                self.write("data.txt", "changed\n")
                with self.assertRaises(ValueError):
                    self.scan()
                self.assertFalse(marker.exists())
                self.git("config", "--unset", key)

    def test_trusted_system_git_lfs_does_not_block_evaluation(self):
        with tempfile.TemporaryDirectory() as outside:
            sys_cfg = Path(outside) / "system.gitconfig"
            sys_cfg.write_text(
                '[filter "lfs"]\n'
                '\tclean = git-lfs clean -- %f\n'
                '\tprocess = git-lfs filter-process\n'
                '\tsmudge = git-lfs smudge -- %f\n'
            )
            with patch.dict(os.environ, {"GIT_CONFIG_SYSTEM": str(sys_cfg)}):
                self.write("docs/development/notes.md", "Documentation update with system LFS present\n")
                report = self.scan()
                self.assertEqual(report["risks"], ["all"])
                self.assertEqual(report["auto_check"], "AUTO_CHECK_PASS")

                cmd = [sys.executable, gates.__file__, "--repo", str(self.root), "--base", self.base]
                done = subprocess.run(cmd, capture_output=True, text=True, timeout=30,
                                      env={**os.environ, "GIT_CONFIG_SYSTEM": str(sys_cfg)})
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)

    def test_system_filter_config_inside_worktree_is_blocked_with_value_error(self):
        inside_cfg = self.root / "system.gitconfig"
        inside_cfg.write_text(
            '[filter "lfs"]\n'
            '\tclean = git-lfs clean -- %f\n'
            '\tprocess = git-lfs filter-process\n'
            '\tsmudge = git-lfs smudge -- %f\n'
        )
        with patch.dict(os.environ, {"GIT_CONFIG_SYSTEM": str(inside_cfg)}):
            with self.assertRaises(ValueError):
                gates.git_command(self.root, "diff", "HEAD")
            self.write("docs/development/notes.md", "Documentation update with inside config\n")
            with self.assertRaises(ValueError):
                self.scan()
            cmd = [sys.executable, gates.__file__, "--repo", str(self.root), "--base", self.base]
            done = subprocess.run(cmd, capture_output=True, text=True, timeout=30,
                                  env={**os.environ, "GIT_CONFIG_SYSTEM": str(inside_cfg)})
            self.assertEqual(done.returncode, 2, done.stdout + done.stderr)
            self.assertEqual(json.loads(done.stdout)["status"], "NOT_VERIFIED")

    def test_hidden_index_flags_block_routing_bypass(self):
        self.write("deploy/compose.yaml", "baseline\n")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture")
        for flag, undo in (("--assume-unchanged", "--no-assume-unchanged"),
                           ("--skip-worktree", "--no-skip-worktree")):
            self.git("update-index", flag, "deploy/compose.yaml")
            self.write("deploy/compose.yaml", "unsafe modified infrastructure\n")
            with self.assertRaises(ValueError):
                self.scan()
            self.git("update-index", undo, "deploy/compose.yaml")

    def test_cli_deep_json_returns_machine_readable_blocked_result(self):
        with tempfile.TemporaryDirectory() as outside:
            manifest = Path(outside) / "manifest.json"
            manifest.write_text('{"checks":{"NET-LOOPBACK":' + '[' * 30000 + '0' + ']' * 30000 + '}}')
            result = subprocess.run(
                [sys.executable, gates.__file__, "--repo", str(self.root), "--base", self.base,
                 "--evidence-dir", outside, "--manifest", "manifest.json"],
                capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 2, f"Expected rc=2, got rc={result.returncode}. stdout: {result.stdout}, stderr: {result.stderr}")
            self.assertEqual(json.loads(result.stdout)["status"], "NOT_VERIFIED")
            self.assertNotIn("Traceback", result.stderr)

    def test_secret_scan_safe_unsafe_and_unavailable(self):
        self.write("public.crt", "-----BEGIN CERTIFICATE-----\npublic fixture\n")
        self.write(".env.example", "POSTGRES_PASSWORD=REPLACE_WITH_LOCAL_PASSWORD\n")
        self.assertEqual(self.rule("SECRET-SCAN")["status"], "PASS")
        self.write("notes.txt", "-----BEGIN " + "PRIVATE KEY-----\n")
        self.assertEqual(self.rule("SECRET-SCAN")["status"], "FAIL")
        self.write("notes.txt", "safe\n")
        with patch.object(gates, "safe_read", side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                self.scan()

    def test_known_key_paths_never_opened(self):
        self.write("server.key", "not a real key")
        original = gates.safe_read
        def checked(root, name):
            self.assertNotEqual(name, "server.key")
            return original(root, name)
        with patch.object(gates, "safe_read", side_effect=checked):
            report = self.scan()
        self.assertEqual(next(r for r in report["results"] if r["rule_id"] == "SECRET-SCAN")["status"], "FAIL")
        self.assertNotIn("not a real key", json.dumps(report))

    def test_staged_secret_hidden_by_worktree_and_committed_unchanged_secret(self):
        self.write("settings.txt", "MQTT_PASSWORD=synthetic-hidden-value\n")
        self.git("add", "settings.txt")
        self.write("settings.txt", "safe worktree\n")
        self.assertEqual(self.rule("SECRET-SCAN")["status"], "FAIL")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "staged fixture")
        self.assertEqual(self.rule("SECRET-SCAN")["status"], "FAIL")
        self.assertNotIn("synthetic-hidden-value", json.dumps(self.scan()))

    def test_ignored_secret_symlink_nonregular_and_budget(self):
        self.write(".gitignore", "private/\n")
        self.write("private/server.key", "local-only material")
        self.assertEqual(self.rule("SECRET-SCAN")["status"], "PASS")
        (self.root / "escape").symlink_to("/etc/passwd")
        with self.assertRaises(ValueError):
            self.scan()
        (self.root / "escape").unlink()
        with patch.object(gates, "MAX_BYTES", 2):
            with self.assertRaises(ValueError):
                self.scan()

    def test_fingerprint_changes_for_stage_worktree_untracked_and_head(self):
        one, _ = gates.inventory(self.root, self.base)
        self.write("README.md", "changed\n")
        two, _ = gates.inventory(self.root, self.base)
        self.git("add", "README.md")
        three, _ = gates.inventory(self.root, self.base)
        self.write("new.txt", "new\n")
        four, _ = gates.inventory(self.root, self.base)
        self.assertEqual(len({r["candidate_sha256"] for r in (one, two, three, four)}), 4)
        with patch.object(gates, "inventory", side_effect=[(one, []), (two, [])]):
            with self.assertRaises(ValueError):
                self.scan()

    def test_required_receipts_pass_fail_and_stale_source_block_readiness(self):
        self.write("deploy/compose.yaml", "services: {}\n")
        with tempfile.TemporaryDirectory() as external:
            evidence = Path(external)
            raw = (FIXTURES / "runtime.log").read_bytes()
            (evidence / "runtime.log").write_bytes(raw)
            source, _ = gates.inventory(self.root, self.base)
            safe = json.loads((FIXTURES / "safe.json").read_text())
            checks = {}
            for rule, (_, risk) in gates.REGISTRY.items():
                if risk in ("infra", "mqtt"):
                    checks[rule] = {**source, "command": ["trusted-host-test"], "tool_version": "test 1",
                                    "exit_code": 0, "receipt_path": "runtime.log",
                                    "receipt_sha256": gates.digest(raw),
                                    "observations": safe.get(rule, {"checks_complete": True})}
            def evaluate():
                (evidence / "manifest.json").write_text(json.dumps({"checks": checks}))
                return gates.evaluate(self.root, self.base, "manifest.json", evidence)
            report = evaluate()
            self.assertEqual(report["auto_check"], "AUTO_CHECK_PASS")
            self.assertEqual(report["human_security_review"], "HUMAN_SECURITY_REVIEW_PENDING")
            self.assertFalse(report["ready_to_merge"])
            checks["MQTT-ACL-PERM"]["exit_code"] = 1
            self.assertEqual(evaluate()["auto_check"], "BLOCKED")
            checks["MQTT-ACL-PERM"]["exit_code"] = 0
            self.write("README.md", "changed after evidence\n")
            report = evaluate()
            self.assertEqual(report["auto_check"], "BLOCKED")
            self.assertEqual(next(r for r in report["results"] if r["rule_id"] == "MQTT-ACL-PERM")["status"], "NOT_VERIFIED")

    def test_schema_password_field_is_not_a_credential(self):
        self.write("schema.yaml", 'password:\n  type: "string"\n')
        self.write("generate.py", '    "POSTGRES_PASSWORD": secrets.token_hex(24)\n')
        self.assertEqual(self.rule("SECRET-SCAN")["status"], "PASS")

    def test_code_expressions_types_scanner_and_placeholders_are_accepted(self):
        self.write(
            "service_test.go",
            'Password: passFixture,\nPassword: wrongPassFixture,\nPassword: "",\nPassword: "$OldPassword123",\n',
        )
        self.write("login.tsx", "  password: password.trim(),\n")
        self.write("users.tsx", "  password: newPassword,\n")
        self.write("api.ts", "  password: string;\n  password: string\n")
        self.write("scanner.py", 'PASSWORD = re.compile(\n    rb"password",\n)\n')
        self.write("compose.yaml", "      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set}\n")
        self.write(
            "tests/integration.test.ts",
            '  access_token: "REPLACE_WITH_TEST_ACCESS_TOKEN",\n'
            '  password: "REPLACE_WITH_TEST_PASSWORD",\n'
            '  api_key: "<REPLACE_WITH_KEY>",\n'
            '  password: "   ",\n',
        )
        self.assertEqual(self.rule("SECRET-SCAN")["status"], "PASS")

    def test_synthetic_credential_literals_in_test_paths_and_receipts_rejected_without_echo(self):
        ghp_token = "ghp_" + ("A" * 24)
        aws_key = "AKIA" + ("0" * 16)
        priv_marker = "-----BEGIN " + "RSA PRIVATE KEY-----\nsynthetic\n"
        cases = (
            ('  password: "synthetic-literal-password",\n', "synthetic-literal-password"),
            ('  access_token: "synthetic-access-token",\n', "synthetic-access-token"),
            ("  api_key: 'synthetic-api-key',\n", "synthetic-api-key"),
            ('  password: "it\'s-a-synthetic-secret",\n', "it's-a-synthetic-secret"),
            ('  password: "a"\'b\n', "a\"'b"),
            ('  password: "string",\n', '"string"'),
            ("password=synthetic-unquoted-password\n", "synthetic-unquoted-password"),
            ("password=synthetic,123\n", "synthetic,123"),
            ("api_key=synthetic-unquoted-key\n", "synthetic-unquoted-key"),
            ("access_token=synthetic-unquoted-token\n", "synthetic-unquoted-token"),
            ("POSTGRES_PASSWORD: synthetic-yaml-pg-pw\n", "synthetic-yaml-pg-pw"),
            ("MQTT_PASSWORD: synthetic-yaml-mqtt-pw\n", "synthetic-yaml-mqtt-pw"),
            ("password: synthetic-yaml-password\n", "synthetic-yaml-password"),
            (f'  token = "{ghp_token}"\n', ghp_token),
            (f'  aws = "{aws_key}"\n', aws_key),
            (priv_marker, "PRIVATE KEY-----"),
        )
        for content, secret_value in cases:
            with self.subTest(secret=secret_value[:12]):
                self.write("tests/integration.test.ts", content)
                report = self.scan()
                rule = next(r for r in report["results"] if r["rule_id"] == "SECRET-SCAN")
                self.assertEqual(rule["status"], "FAIL")
                self.assertEqual(rule["file:line"], "tests/integration.test.ts:1")
                self.assertNotIn(secret_value, json.dumps(report))
        self.write("tests/integration.test.ts", '  password: "REPLACE_WITH_TEST_PASSWORD",\n')

        # Receipt logs and tool_version carrying literal credentials must also fail closed without echo.
        with tempfile.TemporaryDirectory() as external:
            evidence = Path(external)
            source, _ = gates.inventory(self.root, self.base)
            for label, log_bytes, tool_ver, secret_marker in (
                ("apostrophe-secret", b'  password: "it\'s-a-synthetic-receipt-secret"\n', "tool 1", "it's-a-synthetic-receipt-secret"),
                ("ghp-token", f"token={ghp_token}\n".encode(), "tool 1", ghp_token),
                ("tool-ver-secret", b"safe log line\n", f"tool {aws_key}", aws_key),
            ):
                with self.subTest(receipt=label):
                    (evidence / "runtime.log").write_bytes(log_bytes)
                    entry = {
                        **source,
                        "command": ["trusted-host-test"],
                        "tool_version": tool_ver,
                        "exit_code": 0,
                        "receipt_path": "runtime.log",
                        "receipt_sha256": gates.digest(log_bytes),
                        "observations": {"checks_complete": True},
                    }
                    status, message, meta = gates.receipt_check("TOOLING-CHECK", entry, evidence, source)
                    self.assertEqual(status, "NOT_VERIFIED")
                    self.assertNotIn(secret_marker, message)
                    self.assertNotIn(secret_marker, json.dumps(meta))

        # Untrusted receipts and configuration files must NOT inherit code expression/type exemptions.
        with tempfile.TemporaryDirectory() as external:
            evidence = Path(external)
            source, _ = gates.inventory(self.root, self.base)
            for label, log_bytes, tool_ver in (
                ("untrusted-comma", b"password: synthetic-secret,\n", "tool 1"),
                ("untrusted-ts-type", b"password: string;\n", "tool 1"),
                ("untrusted-py-call", b"POSTGRES_PASSWORD: secrets.token_hex(24)\n", "tool 1"),
                ("untrusted-tool-ver", b"safe log line\n", "password: string"),
            ):
                with self.subTest(untrusted_receipt=label):
                    (evidence / "runtime.log").write_bytes(log_bytes)
                    entry = {
                        **source,
                        "command": ["trusted-host-test"],
                        "tool_version": tool_ver,
                        "exit_code": 0,
                        "receipt_path": "runtime.log",
                        "receipt_sha256": gates.digest(log_bytes),
                        "observations": {"checks_complete": True},
                    }
                    status, _, _ = gates.receipt_check("TOOLING-CHECK", entry, evidence, source)
                    self.assertEqual(status, "NOT_VERIFIED")

        for config_path, bad_line in (
            ("deploy/config.yaml", "password: synthetic-secret,\n"),
            ("deploy/config.yaml", "password: string;\n"),
            ("deploy/config.yaml", "password: re.compile(\n"),
            ("deploy/config.yaml", "POSTGRES_PASSWORD: secrets.token_hex(24)\n"),
            ("clients/web-dashboard/src/app/login/page.tsx", "  password: my-secret-pw,\n"),
        ):
            with self.subTest(config=config_path, line=bad_line.strip()):
                self.write(config_path, bad_line)
                self.assertEqual(self.rule("SECRET-SCAN")["status"], "FAIL")
                (self.root / config_path).unlink()

    def test_original_baseline_vs_final_candidate_secret_line(self):
        baseline_pw = re.compile(
            rb'''(?im)^[ \t]*(?:(?:POSTGRES_PASSWORD|MQTT_PASSWORD)[ \t]*=[ \t]*([^\s#]+)|["']?(?:POSTGRES_PASSWORD|MQTT_PASSWORD|password|api_key|access_token)["']?[ \t]*[:=][ \t]*["']([^"'\r\n]+)["'])'''
        )
        baseline_tok = re.compile(rb"(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}")

        def baseline_hit(data):
            if baseline_tok.search(data):
                return True
            for m in baseline_pw.finditer(data):
                val = (m[1] or m[2]).strip(b'''"' ''')
                if val and not val.startswith((b"$", b"REPLACE_", b"<")):
                    return True
            return False

        # Mock fixture placeholder accepted in final candidate, rejected at baseline:
        mock_line = b'          access_token: "REPLACE_WITH_TEST_ACCESS_TOKEN",\n'
        old_mock = b'          access_token: "jwt-token-admin01-session",\n'
        self.assertTrue(baseline_hit(old_mock))
        self.assertIsNone(gates.secret_line(mock_line, path="clients/web-dashboard/tests/integration.test.ts"))

        # Unquoted assignments missed by original baseline quality_gates now caught in config and receipts:
        for path, data, expected_baseline in (
            ("config.env", b"password=synthetic-unquoted\n", False),
            ("deploy/compose.yaml", b"POSTGRES_PASSWORD: synthetic-yaml-pw\n", False),
            ("deploy/compose.yaml", b"password: synthetic-secret,\n", False),
            (None, b"password: string;\n", False),
            ("tests/integration.test.ts", b'  password: "it\'s-a-synthetic-secret",\n', True),
        ):
            with self.subTest(data=data.decode().strip()):
                self.assertEqual(baseline_hit(data), expected_baseline)
                self.assertIsNotNone(gates.secret_line(data, path=path))

    def test_duplicate_manifest_keys_rejected(self):
        self.write("manifest.json", '{"checks": {}, "checks": {}}')
        with self.assertRaises(ValueError):
            gates.evaluate(self.root, self.base, "manifest.json", self.root)

    def test_cli_exit_status_redaction_and_fingerprint(self):
        command = [sys.executable, gates.__file__, "--repo", str(self.root), "--base", self.base]
        for args, code in (([], 0), (["--fingerprint-only"], 0), (["--base", "missing"], 2)):
            result = subprocess.run(command + args, capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, code, result.stdout + result.stderr)
            json.loads(result.stdout)
        self.write("settings.txt", "POSTGRES_PASSWORD=synthetic-cli-private\n")
        result = subprocess.run(command, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 1)


class StandardsCheckV2Tests(unittest.TestCase):
    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data)
        return path

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        gates.git(self.root, "init", "-q")
        std_rel = "docs/agent_harness/standards/firmware/C_CODING_STANDARD_V2.md"
        actual_std = Path(__file__).resolve().parents[2] / std_rel
        self.write(std_rel, actual_std.read_text(encoding="utf-8"))
        self.write("firmware/test.c", "int val = 42;\n")
        gates.git(self.root, "add", ".")
        gates.git(self.root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline")
        self.base = gates.git(self.root, "rev-parse", "HEAD").decode().strip()
        self.write("firmware/test.c", "int val = 99;\n")
        self.source, _ = gates.inventory(self.root, self.base)
        self.external = tempfile.TemporaryDirectory()
        self.addCleanup(self.external.cleanup)
        self.evidence = Path(self.external.name)
        self.log = b"Synthetic quality gates log\n"
        (self.evidence / "checks.log").write_bytes(self.log)

        from verification.standards_policy import select_rules, digest
        self.selection = select_rules(self.root, ["firmware/test.c"], base=self.base, version=2,
                                      candidate_sha256=self.source["candidate_sha256"])
        self.hashes = {r["rule_id"]: r["rule_sha256"] for r in self.selection["rules"]}
        self.receipt = {**self.source, "command": ["test"], "tool_version": "test", "exit_code": 0,
                        "receipt_path": "checks.log", "receipt_sha256": digest(self.log),
                        "observations": {"checks_complete": True}}
        self.edit = {
            "source_sha": self.source["source_sha"],
            "base_sha": self.base,
            "candidate_sha256": self.source["candidate_sha256"],
            "selection_sha256": self.selection["selection_sha256"],
            "prompt_sha256": digest(b"dummy prompt"),
            "schema_version": 2,
            "selected_ids": self.selection["selected_ids"],
            "rule_hashes": self.hashes,
            "partition_count": len(self.selection["partitions"]),
            "injected_partitions": [
                {"partition_index": p["partition_index"], "partition_hash": p["partition_hash"],
                 "rule_ids": p["selected_ids"], "prompt_bytes": p["prompt_bytes"]}
                for p in self.selection["partitions"]
            ],
            "assigned_report_scope": self.selection["partitions"][0]["selected_ids"],
        }
        (self.evidence / "edit.json").write_text(json.dumps(self.edit), encoding="utf-8")

        self.payload = {"selection": self.selection, "rules": {}}
        for r in self.selection["rules"]:
            self.payload["rules"][r["rule_id"]] = {
                **self.receipt,
                "observations": {"checks_complete": True,
                                 "selection_sha256": self.selection["selection_sha256"],
                                 "rule_sha256": r["rule_sha256"]}
            }

        for role in ("worker", "auditor"):
            part_reports = []
            for p in self.selection["partitions"]:
                rep = {
                    "status": "PASS", "findings": [], "limitations": [],
                    "reviewed_scope": self.source["changed_paths"],
                    "selection_sha256": p["partition_hash"],
                    "rule_results": [
                        {"rule_id": r["rule_id"], "rule_sha256": r["rule_sha256"],
                         "status": "PASS", "evidence": [{"receipt_path": "checks.log", "receipt_sha256": digest(self.log)}],
                         "reason": "PASS evidence verified"}
                        for r in p["rules"]
                    ]
                }
                part_reports.append({
                    "partition_index": p["partition_index"],
                    "partition_hash": p["partition_hash"],
                    "selected_ids": p["selected_ids"],
                    "report": rep,
                })
            record = {
                "role": role, "agent_id": f"{role}-agent-1",
                "schema_version": 2,
                "selection_sha256": self.selection["selection_sha256"],
                "selected_ids": self.selection["selected_ids"],
                "rule_hashes": self.hashes,
                "edit_receipt_path": "edit.json",
                "evidence_inventory": {"checks.log": digest(self.log)},
                "partition_reports": part_reports,
            }
            rec_bytes = json.dumps(record).encode("utf-8")
            (self.evidence / f"{role}.json").write_bytes(rec_bytes)
            self.payload[role] = {**self.receipt, "receipt_path": f"{role}.json", "receipt_sha256": digest(rec_bytes)}

    def test_standards_check_v2_partitioned_reports_pass(self):
        selected, rows, status, reason = gates.standards_check(self.root, self.base, self.source, self.payload, self.evidence)
        self.assertEqual(status, "PASS")
        self.assertEqual(len(rows), len(self.selection["selected_ids"]))
        self.assertTrue(all(r["status"] == "PASS" for r in rows))

    def test_standards_check_v2_missing_partition_report_blocks(self):
        # Create an incomplete worker record missing partition reports
        worker_rec = json.loads((self.evidence / "worker.json").read_text(encoding="utf-8"))
        worker_rec["partition_reports"] = []
        raw = json.dumps(worker_rec).encode("utf-8")
        (self.evidence / "worker.json").write_bytes(raw)
        self.payload["worker"]["receipt_sha256"] = gates.digest(raw)
        _, _, status, _ = gates.standards_check(self.root, self.base, self.source, self.payload, self.evidence)
        self.assertEqual(status, "NOT_VERIFIED")

    def test_standards_check_v2_partial_pre_edit_injection_blocks(self):
        edit = dict(self.edit)
        edit["injected_partitions"] = []
        (self.evidence / "edit.json").write_text(json.dumps(edit), encoding="utf-8")
        _, _, status, _ = gates.standards_check(self.root, self.base, self.source, self.payload, self.evidence)
        self.assertEqual(status, "NOT_VERIFIED")

    def test_receipt_check_rejects_stale_diff_sha_and_waived_or_skipped_flags(self):
        source = {**self.source, "diff_sha256": "d" * 64}
        entry = {**self.receipt, "diff_sha256": "e" * 64}
        status, reason, _ = gates.receipt_check("TOOLING-CHECK", entry, self.evidence, source)
        self.assertEqual(status, "NOT_VERIFIED")
        self.assertIn("diff_sha256", reason)
        for flag in ("waived", "owner_waived", "commit_only", "skipped"):
            flagged = {**self.receipt, flag: True}
            status_f, _, _ = gates.receipt_check("TOOLING-CHECK", flagged, self.evidence, source)
            self.assertEqual(status_f, "NOT_VERIFIED")

    def test_mandatory_fail_missing_prereq_and_not_run_in_manifest_block_acceptance(self):
        # Change scripts/agent_harness/ so TOOLING-CHECK and SECURITY-CHECK are selected.
        (self.root / "scripts/agent_harness").mkdir(parents=True, exist_ok=True)
        (self.root / "scripts/agent_harness/mod.py").write_text("X = 1\n", encoding="utf-8")
        snap = gates.inventory(self.root, self.base)[0]
        good_log = b"ok log\n"
        (self.evidence / "ok.log").write_bytes(good_log)
        base_rec = {
            "source_sha": snap["source_sha"],
            "candidate_sha256": snap["candidate_sha256"],
            "diff_sha256": snap["diff_sha256"],
            "command": ["python3", "-m", "unittest"],
            "command_sha256": gates.digest(json.dumps(["python3", "-m", "unittest"]).encode("utf-8")),
            "exit_code": 0,
            "status": "PASS",
            "tool_version": "Python 3.12",
            "receipt_path": "ok.log",
            "receipt_sha256": gates.digest(good_log),
            "gate_rule_id": "TOOLING-CHECK",
            "observations": {"checks_complete": True, "check_id": "check-a", "diff_sha256": snap["diff_sha256"]},
        }
        sec_rec = {**base_rec, "gate_rule_id": "SECURITY-CHECK"}

        # 1. Missing prerequisite in command_receipts/mandatory_checks overrides PASS in checks["TOOLING-CHECK"]
        prereq_rec = {
            **base_rec,
            "exit_code": 2,
            "status": "NOT_VERIFIED",
            "observations": {
                "checks_complete": False,
                "check_id": "check-b",
                "diff_sha256": snap["diff_sha256"],
                "prerequisite_missing": "node_web",
                "reason": "node missing",
            },
        }
        m1 = {
            "checks": {"TOOLING-CHECK": base_rec, "SECURITY-CHECK": sec_rec},
            "command_receipts": [base_rec, prereq_rec, sec_rec],
            "mandatory_checks": [
                {"check_id": "check-a", "gate_rule_id": "TOOLING-CHECK", "status": "PASS", "exit_code": 0, "prerequisite_missing": False},
                {"check_id": "check-b", "gate_rule_id": "TOOLING-CHECK", "status": "NOT_VERIFIED", "exit_code": 2, "prerequisite_missing": True, "reason": "node missing"},
            ],
            "planned_checks": ["check-a", "check-b"],
        }
        (self.evidence / "m1.json").write_text(json.dumps(m1), encoding="utf-8")
        rep1 = gates.evaluate(self.root, self.base, "m1.json", self.evidence)
        self.assertEqual(rep1["auto_check"], "BLOCKED")
        tooling1 = next(r for r in rep1["results"] if r["rule_id"] == "TOOLING-CHECK")
        self.assertEqual(tooling1["status"], "NOT_VERIFIED")

        # 2. Failing mandatory check in command_receipts blocks even when checks["TOOLING-CHECK"] is PASS
        fail_log = b"FAILED (failures=1)\n"
        (self.evidence / "fail.log").write_bytes(fail_log)
        fail_rec = {
            **base_rec,
            "exit_code": 1,
            "status": "FAIL",
            "receipt_path": "fail.log",
            "receipt_sha256": gates.digest(fail_log),
            "observations": {"checks_complete": False, "check_id": "check-c", "diff_sha256": snap["diff_sha256"]},
        }
        m2 = {
            "checks": {"TOOLING-CHECK": base_rec, "SECURITY-CHECK": sec_rec},
            "command_receipts": [base_rec, fail_rec, sec_rec],
            "planned_checks": ["check-a", "check-c"],
        }
        (self.evidence / "m2.json").write_text(json.dumps(m2), encoding="utf-8")
        rep2 = gates.evaluate(self.root, self.base, "m2.json", self.evidence)
        self.assertEqual(rep2["auto_check"], "BLOCKED")
        self.assertEqual(next(r for r in rep2["results"] if r["rule_id"] == "TOOLING-CHECK")["status"], "FAIL")

        # 3. NOT_RUN mandatory check or missing planned check blocks acceptance
        m3 = {
            "checks": {"TOOLING-CHECK": base_rec, "SECURITY-CHECK": sec_rec},
            "command_receipts": [base_rec, sec_rec],
            "mandatory_checks": [
                {"check_id": "check-a", "gate_rule_id": "TOOLING-CHECK", "status": "PASS", "exit_code": 0},
                {"check_id": "check-missing", "gate_rule_id": "TOOLING-CHECK", "status": "NOT_RUN", "exit_code": None},
            ],
            "planned_checks": ["check-a", "check-missing", "check-unreported"],
        }
        (self.evidence / "m3.json").write_text(json.dumps(m3), encoding="utf-8")
        rep3 = gates.evaluate(self.root, self.base, "m3.json", self.evidence)
        self.assertEqual(rep3["auto_check"], "BLOCKED")
        self.assertEqual(next(r for r in rep3["results"] if r["rule_id"] == "TOOLING-CHECK")["status"], "NOT_RUN")


if __name__ == "__main__":
    unittest.main()
