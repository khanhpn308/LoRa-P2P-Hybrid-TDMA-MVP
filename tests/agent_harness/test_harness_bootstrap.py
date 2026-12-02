"""Offline CLI contract checks for explicit bootstrap; never install packages."""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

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


class CacheTests(unittest.TestCase):
    def setUp(self):
        sys.path.insert(0, str(SCRIPT.parent))
        self.addCleanup(sys.path.pop, 0)
        import harness_bootstrap as bootstrap
        self.bootstrap = bootstrap
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name).resolve()
        (self.repo / bootstrap.WEB).mkdir(parents=True)
        for path in bootstrap.NPM_INPUTS:
            (self.repo / path).write_bytes(b"{}\n")
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        subprocess.run(["git", "-C", str(self.repo), "add", "."], check=True)
        subprocess.run(["git", "-C", str(self.repo), "-c", "user.name=Test",
                        "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
                        "commit", "-qm", "fixture"], check=True)
        self.destination = self.repo / bootstrap.CACHES["web"]

    def mock_npm(self, stage):
        self.assertEqual((stage / self.bootstrap.NPM_INPUTS[1]).read_bytes(), b"{}\n")
        cache = stage / self.bootstrap.CACHES["web"]
        cache.mkdir()
        (cache / "dependency").touch()

    def test_install_and_rerun_without_touching_existing_cache(self):
        with (patch.object(self.bootstrap, "populate_web", side_effect=self.mock_npm) as npm,
              patch.object(self.bootstrap, "validate_existing_cache") as verify):
            self.bootstrap.hydrate_cache(self.repo, "web")
            self.bootstrap.hydrate_cache(self.repo, "web")
        verify.assert_called_once()
        npm.assert_called_once()
        self.assertTrue((self.destination / "dependency").exists())
        self.assertEqual(subprocess.check_output(["git", "-C", str(self.repo), "diff", "HEAD"]), b"")

    def test_checkout_drift_blocks_install(self):
        (self.repo / self.bootstrap.NPM_INPUTS[1]).write_bytes(b"{}")
        with patch.object(self.bootstrap, "populate_web") as npm:
            with self.assertRaisesRegex(ValueError, "differs from tracked bytes"):
                self.bootstrap.hydrate_cache(self.repo, "web")
        npm.assert_not_called()

    def test_failing_or_rewriting_install_discards_stage_and_can_retry(self):
        def rewrite(stage):
            self.mock_npm(stage)
            (stage / self.bootstrap.NPM_INPUTS[1]).write_bytes(b"unexpected")
        for action in (ValueError("download failed"), rewrite):
            with patch.object(self.bootstrap, "populate_web", side_effect=action):
                with self.assertRaises(ValueError):
                    self.bootstrap.hydrate_cache(self.repo, "web")
            self.assertFalse(self.destination.exists())
            self.assertEqual(list(self.destination.parent.glob(".bootstrap-*")), [])
        with patch.object(self.bootstrap, "populate_web", side_effect=self.mock_npm):
            self.bootstrap.hydrate_cache(self.repo, "web")
        self.assertTrue(self.destination.is_dir())

    def test_cache_appearing_during_install_is_preserved(self):
        def concurrent(stage):
            self.mock_npm(stage)
            self.destination.mkdir()
            (self.destination / "existing").touch()
        with patch.object(self.bootstrap, "populate_web", side_effect=concurrent):
            with self.assertRaisesRegex(ValueError, "appeared during hydration"):
                self.bootstrap.hydrate_cache(self.repo, "web")
        self.assertEqual([p.name for p in self.destination.iterdir()], ["existing"])

    def test_existing_stale_web_cache_blocks_without_removing_packages(self):
        self.destination.mkdir()
        package = self.destination / "dependency"
        package.mkdir()
        (package / "package.json").write_text('{"version":"1.1.0"}')
        inputs = {self.bootstrap.NPM_INPUTS[0]: b"{}",
                  self.bootstrap.NPM_INPUTS[1]: b'{"packages":{"node_modules/dependency":{"version":"1.0.0"}}}'}

        def list_packages(label, argv, *, cwd, env):
            if argv[1] == "ci":
                self.assertIn("--offline", argv)
                self.assertIn("--dry-run", argv)
                return b""
            self.assertIn("--offline", argv)
            return str(cwd / "node_modules/dependency").encode()

        with patch.object(self.bootstrap, "run_step", side_effect=list_packages):
            with self.assertRaisesRegex(ValueError, "failed offline verification"):
                self.bootstrap.validate_existing_cache(self.repo, "web", inputs)
        self.assertTrue((package / "package.json").is_file())

    def test_symlink_destination_is_rejected(self):
        self.destination.symlink_to(self.repo / "elsewhere")
        with self.assertRaisesRegex(ValueError, "symlinked cache path"):
            self.bootstrap.hydrate_cache(self.repo, "web")

    def test_cache_profiles_and_npm_credentials(self):
        self.assertEqual(self.bootstrap.selected_caches("core"), ())
        self.assertEqual(self.bootstrap.selected_caches("firmware"), ("gateway_master", "sensor_node"))
        self.assertEqual(self.bootstrap.selected_caches("backend"), ("web",))
        self.assertEqual(self.bootstrap.selected_caches("all"), ("gateway_master", "sensor_node", "web"))
        with patch.dict(os.environ, {"NPM_TOKEN": "test-token", "NPM_CONFIG_REGISTRY": "https://example.invalid"}):
            with patch.object(self.bootstrap, "run_step") as run:
                self.bootstrap.populate_web(self.repo)
        args, kwargs = run.call_args
        self.assertIn("--ignore-scripts", args[1])
        self.assertIn("--engine-strict", args[1])
        self.assertNotIn("NPM_TOKEN", kwargs["env"])
        self.assertNotIn("NPM_CONFIG_REGISTRY", kwargs["env"])
        self.assertEqual(kwargs["env"]["NPM_CONFIG_USERCONFIG"], str(self.repo / "user.npmrc"))
        self.assertNotEqual(kwargs["env"]["NPM_CONFIG_USERCONFIG"], kwargs["env"]["NPM_CONFIG_GLOBALCONFIG"])


if __name__ == "__main__":
    unittest.main()
