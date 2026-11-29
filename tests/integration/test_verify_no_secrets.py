"""Exercise the scanner in disposable Git repositories, with synthetic markers."""

import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import verify_no_secrets as scanner_mod


SCANNER = Path(__file__).resolve().parents[2] / "scripts/verify_no_secrets.py"


class SecretScanTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                 "commit", "--allow-empty", "-qm", "baseline")

    def git(self, *args):
        subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True)

    def scan(self, expected):
        result = subprocess.run([sys.executable, str(SCANNER)], cwd=self.root,
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        return result.stdout

    def stage(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        self.git("add", name)

    def test_public_cert_and_env_template_allowed(self):
        self.stage("ca.pem", "-----BEGIN CERTIFICATE-----\nsynthetic\n")
        self.stage(".env.example", "POSTGRES_PASSWORD=REPLACE_WITH_LOCAL_PASSWORD\n")
        self.scan(0)

    def test_schema_and_scanner_source_are_not_credentials(self):
        self.stage("schema.yaml", "password:\n  type: string\n")
        self.stage("scanner.py", 'marker = "-----BEGIN ' + 'PRIVATE KEY-----"\n')
        self.scan(0)

    def test_forbidden_paths(self):
        for name in (".env", ".env.local", "server.key", "identity.p12", "mosquitto.passwd"):
            with self.subTest(name=name):
                self.stage(name, "synthetic")
                self.assertIn(name, self.scan(1))
                self.git("rm", "-f", name)

    def test_private_key_under_innocent_name_in_index(self):
        marker = "-----BEGIN " + "RSA PRIVATE KEY-----\nsynthetic\n"
        self.stage("notes.txt", marker)
        (self.root / "notes.txt").write_text("removed from worktree only\n")
        output = self.scan(1)
        self.assertIn("index", output)
        self.assertNotIn(marker.strip(), output)

    def test_unstaged_password_and_staged_diff(self):
        self.stage("config.txt", "safe\n")
        (self.root / "config.txt").write_text("POSTGRES_PASSWORD=synthetic-password\n")
        output = self.scan(1)
        self.assertIn("Git diff", output)
        self.assertNotIn("synthetic-password", output)
        self.git("add", "config.txt")
        self.scan(1)

    def test_ignored_untracked_secrets_not_read(self):
        self.stage(".gitignore", "secrets/\n")
        (self.root / "secrets").mkdir()
        (self.root / "secrets/server.key").write_text("private local test material")
        self.scan(0)

    def test_symlink_rejected(self):
        (self.root / "link").symlink_to("/etc/passwd")
        self.git("add", "link")
        self.scan(1)

    def test_code_expressions_type_declarations_empty_literals_and_scanner_accepted(self):
        self.stage(
            "service_test.go",
            'Password: passFixture,\nPassword: wrongPassFixture,\nPassword: "",\nPassword: "$OldPassword123",\n',
        )
        self.stage("login.tsx", "  password: password.trim(),\n")
        self.stage("users.tsx", "  password: newPassword,\n")
        self.stage("api.ts", "  password: string;\n  password: string\n")
        self.stage("scanner.py", 'PASSWORD = re.compile(\n    rb"password",\n)\n')
        self.stage("generate.py", '    "POSTGRES_PASSWORD": secrets.token_hex(24)\n')
        self.stage("compose.yaml", "      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set}\n")
        self.stage(
            "tests/integration.test.ts",
            '  access_token: "REPLACE_WITH_TEST_ACCESS_TOKEN",\n'
            '  password: "REPLACE_WITH_TEST_PASSWORD",\n'
            '  api_key: "<REPLACE_WITH_KEY>",\n'
            '  password: "   ",\n',
        )
        self.scan(0)

    def test_credential_literals_in_test_paths_and_tokens_rejected_without_echo(self):
        ghp_token = "ghp_" + ("A" * 24)
        aws_key = "AKIA" + ("0" * 16)
        cases = (
            ('  password: "synthetic-literal-password",\n', "synthetic-literal-password"),
            ('  access_token: "synthetic-access-token",\n', "synthetic-access-token"),
            ("  api_key: 'synthetic-api-key',\n", "synthetic-api-key"),
            ('  password: "it\'s-a-synthetic-secret",\n', "it's-a-synthetic-secret"),
            ('  password: "string",\n', '"string"'),
            ("password=synthetic-unquoted-password\n", "synthetic-unquoted-password"),
            ("password=synthetic,123\n", "synthetic,123"),
            ("api_key=synthetic-unquoted-key\n", "synthetic-unquoted-key"),
            ("access_token=synthetic-unquoted-token\n", "synthetic-unquoted-token"),
            ("POSTGRES_PASSWORD: synthetic-yaml-pg-pw\n", "synthetic-yaml-pg-pw"),
            ("MQTT_PASSWORD: synthetic-yaml-mqtt-pw\n", "synthetic-yaml-mqtt-pw"),
            ("password: synthetic-yaml-password\n", "synthetic-yaml-password"),
            ("MQTT_PASSWORD=synthetic-mqtt-pw\n", "synthetic-mqtt-pw"),
            (f'  token = "{ghp_token}"\n', ghp_token),
            (f'  aws = "{aws_key}"\n', aws_key),
        )
        for content, secret_value in cases:
            with self.subTest(secret=secret_value[:12]):
                self.stage("tests/integration.test.ts", content)
                output = self.scan(1)
                self.assertIn("tests/integration.test.ts", output)
                self.assertNotIn(secret_value, output)
                self.git("rm", "-f", "tests/integration.test.ts")

    def test_staged_token_hidden_by_worktree_and_unchanged_committed_secret(self):
        ghp_token = "ghp_" + ("B" * 24)
        self.stage("app.ts", f'const t = "{ghp_token}";\n')
        (self.root / "app.ts").write_text('const t = "REPLACE_WITH_TOKEN";\n')
        output = self.scan(1)
        self.assertIn("index", output)
        self.assertNotIn(ghp_token, output)

        self.git("add", "app.ts")
        self.stage("committed.env", "MQTT_PASSWORD=committed-synthetic-secret\n")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "commit secret")
        output = self.scan(1)
        self.assertIn("committed.env", output)
        self.assertNotIn("committed-synthetic-secret", output)

    def test_forbidden_path_not_opened_and_fail_closed_on_unmerged_unreadable_and_budget(self):
        self.stage("server.key", "synthetic-unopened-key-material")
        original_read_bytes = Path.read_bytes

        def guarded_read(path_self):
            self.assertNotEqual(path_self.name, "server.key")
            return original_read_bytes(path_self)

        old_cwd = os.getcwd()
        os.chdir(self.root)
        try:
            with mock.patch.object(Path, "read_bytes", autospec=True, side_effect=guarded_read):
                self.assertTrue(scanner_mod.main())
        finally:
            os.chdir(old_cwd)
        self.git("rm", "-f", "server.key")

        # Unmerged index entry (merge conflict) must fail closed.
        self.stage("conflict.txt", "base\n")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base-c")
        self.git("checkout", "-qb", "branch-a")
        self.stage("conflict.txt", "branch-a\n")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "a")
        self.git("checkout", "-q", "-")
        self.stage("conflict.txt", "branch-b\n")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "b")
        merge = subprocess.run(
            ["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "merge", "branch-a"],
            cwd=self.root,
            capture_output=True,
            text=True,
        )
        # Genuine merge conflict exits 1; setup/identity errors (e.g. 128) must fail the fixture.
        self.assertEqual(merge.returncode, 1, merge.stdout + merge.stderr)
        stage_lines = subprocess.run(
            ["git", "ls-files", "--stage", "conflict.txt"],
            cwd=self.root,
            check=True,
            capture_output=True,
            text=True,
        ).stdout.splitlines()
        stages = {line.split()[2] for line in stage_lines}
        self.assertEqual(stages, {"1", "2", "3"}, stage_lines)
        self.assertTrue(all(line.endswith("\tconflict.txt") for line in stage_lines), stage_lines)
        output = self.scan(1)
        self.assertIn("unmerged", output)
        self.assertIn("conflict.txt", output)

        # Unreadable file raises OSError in main() and exits non-zero in CLI.
        self.git("merge", "--abort")
        os.chdir(self.root)
        try:
            with mock.patch.object(Path, "read_bytes", side_effect=PermissionError("denied")):
                with self.assertRaises(PermissionError):
                    scanner_mod.main()
            with mock.patch.object(scanner_mod, "MAX_BYTES", 2):
                with self.assertRaises(ValueError):
                    scanner_mod.main()
        finally:
            os.chdir(old_cwd)

    def test_config_and_untrusted_contexts_reject_code_shaped_secrets_and_diff_routing(self):
        # Code-like expressions/types MUST still be rejected in config files and untrusted content (path=None).
        for config_name in ("config.yaml", "settings.conf", "notes.txt"):
            for content, secret_value in (
                ("password: synthetic-secret,\n", "synthetic-secret"),
                ("password: synthetic-secret;\n", "synthetic-secret"),
                ("password: string\n", "string"),
                ("password: string;\n", "string"),
                ("password: re.compile(\n", "re.compile"),
                ("POSTGRES_PASSWORD: secrets.token_hex(24)\n", "secrets.token_hex"),
            ):
                with self.subTest(config=config_name, content=content.strip()):
                    self.stage(config_name, content)
                    output = self.scan(1)
                    self.assertIn(config_name, output)
                    self.assertNotIn(secret_value, output)
                    self.assertTrue(scanner_mod.contains_secret(content.encode(), path=None))
                    self.git("rm", "-f", config_name)

        # Even inside verified code files, hyphenated/symbol literals and `=` assignments are rejected.
        for code_name, bad_line, secret_value in (
            ("app.ts", "  password: my-secret-pw,\n", "my-secret-pw"),
            ("app.ts", "  password: p@ss123,\n", "p@ss123"),
            ("app.ts", "  password=synthetic_secret\n", "synthetic_secret"),
            ("app.py", "password=synthetic_secret\n", "synthetic_secret"),
            ("app.py", "  password: string;\n", "string"),
        ):
            with self.subTest(code=code_name, line=bad_line.strip()):
                self.stage(code_name, bad_line)
                output = self.scan(1)
                self.assertIn(code_name, output)
                self.assertNotIn(secret_value, output)
                self.git("rm", "-f", code_name)

        # Unstaged Git diff checks apply verified code context per destination path only.
        self.stage("api.ts", "export interface Req {\n  username: string;\n}\n")
        self.stage("config.yaml", "host: localhost\n")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "diff-base")
        (self.root / "api.ts").write_text("export interface Req {\n  username: string;\n  password: string;\n}\n")
        self.scan(0)
        (self.root / "config.yaml").write_text("host: localhost\npassword: string;\n")
        self.assertIn("Git diff", self.scan(1))

    def test_original_baseline_vs_final_candidate_comparison(self):
        baseline_cred = re.compile(
            rb"(?im)^[ \t]*(?:POSTGRES_PASSWORD|MQTT_PASSWORD|password)[ \t]*[:=][ \t]*([^\s#]+)"
        )
        baseline_pk = re.compile(rb"(?m)^[ \t]*-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----")

        def baseline_contains_secret(data):
            if baseline_pk.search(data):
                return True
            for m in baseline_cred.finditer(data):
                val = m[1].strip(b"\"'")
                if val and not val.startswith((b"$", b"REPLACE_", b"<")):
                    return True
            return False

        # Baseline false positives resolved in final candidate:
        for path, data in (
            ("backend-go/internal/auth/service_test.go", b"Password: passFixture,\n"),
            ("backend-go/internal/auth/service_test.go", b'Password: "",\n'),
            ("clients/web-dashboard/src/app/login/page.tsx", b"  password: password.trim(),\n"),
            ("clients/web-dashboard/src/app/users/page.tsx", b"  password: newPassword,\n"),
            ("clients/web-dashboard/src/types/api.ts", b"  password: string;\n"),
            ("scripts/agent_harness/verification/quality_gates.py", b"PASSWORD = re.compile(\n"),
        ):
            with self.subTest(resolved=path):
                self.assertTrue(baseline_contains_secret(data))
                self.assertFalse(scanner_mod.contains_secret(data, path=path))

        # Baseline unquoted/private-key coverage preserved and token/API-key/config gaps closed:
        ghp_token = ("ghp_" + ("A" * 24)).encode()
        for path, data, expected_baseline in (
            ("config.env", b"POSTGRES_PASSWORD=synthetic-secret\n", True),
            ("config.env", b"password=synthetic-secret\n", True),
            ("config.yaml", b"POSTGRES_PASSWORD: synthetic-secret\n", True),
            ("config.yaml", b"password: synthetic-secret,\n", True),
            (None, b"password: string;\n", True),
            ("config.env", b"api_key=synthetic-api-key\n", False),
            ("tests/integration.test.ts", b'  access_token: "synthetic-token",\n', False),
            ("tests/integration.test.ts", b'token = "' + ghp_token + b'"\n', False),
        ):
            with self.subTest(preserved=data.decode().strip()):
                self.assertEqual(baseline_contains_secret(data), expected_baseline)
                self.assertTrue(scanner_mod.contains_secret(data, path=path))


if __name__ == "__main__":
    unittest.main()
