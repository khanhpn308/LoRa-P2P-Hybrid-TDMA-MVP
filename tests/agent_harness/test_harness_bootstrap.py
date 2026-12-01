"""Offline CLI contract checks for explicit bootstrap; never install packages."""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/setup_harness.sh"


class BootstrapCliTests(unittest.TestCase):
    def run_setup(self, *args):
        return subprocess.run(["bash", str(SCRIPT), *args],
                              stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, timeout=10, check=False)

    def test_shell_syntax(self):
        result = subprocess.run(["bash", "-n", str(SCRIPT)], capture_output=True,
                                text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_help_documents_explicit_bootstrap(self):
        result = self.run_setup("--help")
        self.assertEqual(result.returncode, 0)
        self.assertIn("--bootstrap", result.stdout)

    def test_noninteractive_bootstrap_fails_before_mutation(self):
        result = self.run_setup("--bootstrap")
        self.assertEqual(result.returncode, 1)
        self.assertIn("requires an interactive terminal", result.stderr)

    def test_bootstrap_cannot_be_combined_with_json(self):
        for args in (("--bootstrap", "--json"), ("--json", "--bootstrap")):
            with self.subTest(args=args):
                result = self.run_setup(*args)
                self.assertEqual(result.returncode, 2)


    def test_onboarding_rejects_strict_smoke_and_install_flags(self):
        for flag in ("--smoke", "--install-core", "--install-mcp"):
            with self.subTest(flag=flag):
                result = self.run_setup("--onboarding", flag)
                self.assertEqual(result.returncode, 2)

    def test_confirmation_input_handling(self):
        # Execute the actual helper only; never run any provisioning commands.
        source = SCRIPT.read_text(encoding="utf-8")
        helper = source.split("# Explicit confirmation:", 1)[1].split(
            "# Version-pinned image planning:", 1
        )[0]
        helper = "# Explicit confirmation:" + helper
        cases = [
            ("exact", "INSTALL\n", 0, False, "INSTALL"),
            ("whitespace", " \tINSTALL\r \t\n", 0, False, "INSTALL"),
            ("retry", "wrong\nINSTALL\n", 0, True, "INSTALL"),
            ("cancel", "n\nINSTALL\n", 1, False, "INSTALL"),
            ("upper cancel", " N\r\n", 1, False, "INSTALL"),
            ("EOF", "", 1, False, "INSTALL"),
            ("internal space", "INST ALL\n", 1, True, "INSTALL"),
            ("blank then retry", "\nINSTALL\n", 0, True, "INSTALL"),
            ("login", " \tLOGIN\r\n", 0, False, "LOGIN"),
            ("wrong case", "install\n", 1, True, "INSTALL"),
        ]
        for name, data, code, retry, expected in cases:
            with self.subTest(name=name):
                result = subprocess.run(
                    ["bash", "-c", 'set -euo pipefail\n' + helper
                     + '\nconfirm_action "$1" Confirm', "bash", expected],
                    input=data, text=True, capture_output=True, timeout=5,
                    check=False,
                )
                self.assertEqual(result.returncode, code, result.stderr)
                self.assertEqual("Invalid confirmation" in result.stderr, retry)


    def test_pinned_image_plan(self):
        source = SCRIPT.read_text(encoding="utf-8")
        helper = source.split("# Version-pinned image planning:", 1)[1].split(
            "# Explicit, supervised clean-machine provisioning", 1
        )[0]
        helper = "# Version-pinned image planning:" + helper
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "firmware").mkdir()
            (repo / "backend-go").mkdir()
            (repo / "deploy").mkdir()
            (repo / "deploy/compose.yaml").write_text(
                "services:\n  postgres:\n    image: postgres:16-alpine\n"
                "  mqtt-dev:\n    image: eclipse-mosquitto:2.0\n"
                "  reverse-proxy:\n    image: nginx:1.27-alpine\n")
            (repo / "firmware/esp-idf-version.txt").write_text("v6.1\n")
            (repo / ".go-version").write_text("1.27.3\n")
            (repo / "backend-go/go.mod").write_text("module test\n\ngo 1.27.3\n")
            subprocess.run(["git", "init", "-q", tmp], check=True)
            subprocess.run(["git", "-C", tmp, "add", "."], check=True)
            subprocess.run(["git", "-C", tmp, "-c", "user.name=Test",
                            "-c", "user.email=test@example.invalid",
                            "commit", "-qm", "fixture"], check=True)
            mocks = r'''
go() { printf 'go version go%s linux/amd64\n' "$mock_go"; }
docker() {
  case "$1 $2" in
    "info --format") return 0 ;;
    "image inspect") [[ "$cached" == "*" || "$3" == "$cached" ]] ;;
    *) return 99 ;;
  esac
}
'''
            # Shell mocks guarantee no real Docker commands/network.
            for profile, go, cached, expected in [
                ("core", "1.27.1", "", []),
                ("firmware", "1.27.1", "", ["espressif/idf:v6.1"]),
                ("backend", "1.27.1", "", ["golang:1.27.3-alpine", "postgres:16-alpine", "eclipse-mosquitto:2.0", "nginx:1.27-alpine"]),
                ("web", "1.27.1", "", ["golang:1.27.3-alpine", "postgres:16-alpine", "eclipse-mosquitto:2.0", "nginx:1.27-alpine"]),
                ("infra", "1.27.1", "", ["golang:1.27.3-alpine", "postgres:16-alpine", "eclipse-mosquitto:2.0", "nginx:1.27-alpine"]),
                ("all", "1.27.1", "", ["espressif/idf:v6.1", "golang:1.27.3-alpine", "postgres:16-alpine", "eclipse-mosquitto:2.0", "nginx:1.27-alpine"]),
                ("all", "1.27.3", "espressif/idf:v6.1", ["postgres:16-alpine", "eclipse-mosquitto:2.0", "nginx:1.27-alpine"]),
                ("backend", "1.27.3", "postgres:16-alpine", ["eclipse-mosquitto:2.0", "nginx:1.27-alpine"]),
            ]:
                with self.subTest(profile=profile, go=go, cached=cached):
                    result = subprocess.run(
                        ["bash", "-c", 'set -euo pipefail\n' + helper + mocks
                         + '\nROOT="$5"; mock_go="$3"; cached="$4"; plan_pinned_images "$1" "$2"',
                         "bash", tmp, profile, go, cached, str(SCRIPT.parents[1])],
                        capture_output=True, text=True, timeout=5, check=False)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(result.stdout.splitlines(), expected)
            # A fully provisioned host must have an empty plan on repeated runs.
            for go_version in ("1.27.1", "1.27.3"):
                result = subprocess.run(
                    ["bash", "-c", 'set -euo pipefail\n' + helper + mocks
                     + '\nROOT="$2"; mock_go="$3"; cached="*"; '
                       'plan_pinned_images "$1" all; plan_pinned_images "$1" all',
                     "bash", tmp, str(SCRIPT.parents[1]), go_version],
                    capture_output=True, text=True, timeout=5, check=False)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, "")
            unchanged = subprocess.run(["git", "-C", tmp, "status", "--porcelain"],
                                       capture_output=True, text=True, check=True)
            self.assertEqual(unchanged.stdout, "")
            compose = repo / "deploy/compose.yaml"
            original = compose.read_text()
            compose.write_text(original.replace("postgres:16-alpine", "postgres:latest"))
            result = subprocess.run(
                ["bash", "-c", 'set -euo pipefail\n' + helper + mocks
                 + '\nROOT="$2"; mock_go=1.27.1; cached=""; plan_pinned_images "$1" infra',
                 "bash", tmp, str(SCRIPT.parents[1])],
                capture_output=True, text=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("not identical to HEAD", result.stderr)
            compose.write_text(original)
            (repo / ".go-version").write_text("latest\n")
            result = subprocess.run(
                ["bash", "-c", 'set -euo pipefail\n' + helper + mocks
                 + '\nmock_go=1.27.1; cached=""; plan_pinned_images "$1" backend',
                 "bash", tmp], capture_output=True, text=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("locally modified Go pin", result.stderr)


    def test_literal_service_image_parser(self):
        sys.path.insert(0, str(SCRIPT.parent))
        from harness_bootstrap import parse_service_images, required_services
        original = (
            "services:\n  postgres:\n    image: postgres:16-alpine\n"
            "  mqtt-dev:\n    image: eclipse-mosquitto:2.0\n"
            "  reverse-proxy:\n    image: nginx:1.27-alpine\n"
        )
        names = required_services("all")
        self.assertEqual(list(parse_service_images(original, names).values()),
                         ["postgres:16-alpine", "eclipse-mosquitto:2.0", "nginx:1.27-alpine"])
        self.assertEqual(required_services("web"), required_services("backend"))
        self.assertEqual(required_services("infra"), required_services("backend"))
        self.assertEqual(required_services("backend"), required_services("all"))
        for bad in ("postgres:latest", "postgres:${TAG}", "other:16-alpine",
                    "postgres", "postgres:16-alpine\n    image: postgres:17-alpine"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                parse_service_images(original.replace("postgres:16-alpine", bad), names)


if __name__ == "__main__":
    unittest.main()
