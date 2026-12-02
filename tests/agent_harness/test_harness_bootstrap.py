"""Offline CLI contract checks for explicit bootstrap; never install packages."""
import hashlib
import io
import json
import os
import subprocess
import sys
import tarfile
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


class ManifestAndProvisioningTests(unittest.TestCase):
    def setUp(self):
        sys.path.insert(0, str(SCRIPT.parent))
        self.addCleanup(sys.path.pop, 0)
        import harness_bootstrap as bootstrap
        self.bootstrap = bootstrap

    def _extract_helpers(self) -> str:
        source = SCRIPT.read_text(encoding="utf-8")
        confirm = "# Explicit confirmation:" + source.split("# Explicit confirmation:", 1)[1].split(
            "# Version-pinned image planning:", 1
        )[0]
        helpers = "# Bootstrap provisioning helpers:" + source.split("# Bootstrap provisioning helpers:", 1)[1].split(
            "# End bootstrap provisioning helpers.", 1
        )[0]
        prelude = (
            'set -euo pipefail\n'
            '_BOOTSTRAP_TMP=()\n'
            'block() { printf "BLOCKED: %s\\n" "$*" >&2; exit 1; }\n'
            'fail() { printf "NOT_READY: %s\\n" "$*" >&2; exit 1; }\n'
        )
        return prelude + confirm + "\n" + helpers

    def test_tracked_manifest_resolves_codex_agy_node_and_docker(self):
        repo = SCRIPT.parents[1]
        manifest = json.loads((repo / "scripts/harness_bootstrap_manifest.json").read_text(encoding="utf-8"))
        for tool in ("codex", "agy", "node", "codegraph"):
            for arch in ("x86_64", "aarch64"):
                with self.subTest(tool=tool, arch=arch):
                    spec = self.bootstrap.resolve_artifact_spec(manifest, tool, arch)
                    self.assertTrue(spec["url"].startswith("https://"))
                    self.assertEqual(len(spec["sha256"]), 64)
                    if tool == "agy":
                        self.assertEqual(len(spec["sha512"]), 128)
                    if tool == "codegraph":
                        self.assertEqual(spec["version"], "1.6.2")
                        self.assertTrue(spec["target"].startswith("codegraph-linux-"))
        for deb_arch in ("amd64", "arm64"):
            with self.subTest(deb_arch=deb_arch):
                dspec = self.bootstrap.resolve_docker_spec(manifest, deb_arch)
                self.assertEqual(dspec["suite"], "noble")
                self.assertEqual(len(dspec["packages"]), 5)
                self.assertTrue(any(p.startswith("docker-compose-plugin=") for p in dspec["packages"]))

    def test_manifest_rejects_tampering_symlinks_and_unsafe_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            (repo / "scripts").mkdir()
            tracked = (SCRIPT.parents[1] / "scripts/harness_bootstrap_manifest.json").read_text(encoding="utf-8")
            mpath = repo / "scripts/harness_bootstrap_manifest.json"
            mpath.write_text(tracked, encoding="utf-8")
            subprocess.run(["git", "init", "-q", tmp], check=True)
            subprocess.run(["git", "-C", tmp, "add", "."], check=True)
            subprocess.run(["git", "-C", tmp, "-c", "user.name=Test",
                            "-c", "user.email=test@example.invalid",
                            "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"], check=True)
            self.assertEqual(self.bootstrap.load_install_manifest(repo)["schema_version"], 1)

            # Local edit drift is rejected.
            mpath.write_text(tracked.replace("1.5.21", "9.9.9"), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "not identical to HEAD"):
                self.bootstrap.load_install_manifest(repo)

            # Symlinked manifest is rejected.
            mpath.unlink()
            (repo / "other.json").write_text(tracked, encoding="utf-8")
            mpath.symlink_to(repo / "other.json")
            with self.assertRaisesRegex(ValueError, "symlinked"):
                self.bootstrap.load_install_manifest(repo)

        base = json.loads(tracked)
        bad_http = json.loads(tracked)
        bad_http["agy"]["artifacts"]["x86_64"]["url"] = "http://example.invalid/agy.tar.gz"
        with self.assertRaisesRegex(ValueError, "Non-HTTPS"):
            self.bootstrap.resolve_artifact_spec(bad_http, "agy", "x86_64")

        bad_member = json.loads(tracked)
        bad_member["agy"]["artifacts"]["x86_64"]["archive_member"] = "../evil"
        with self.assertRaisesRegex(ValueError, "Unsafe archive target"):
            self.bootstrap.resolve_artifact_spec(bad_member, "agy", "x86_64")

        bad_docker = json.loads(tracked)
        bad_docker["docker_ubuntu_24_04"]["packages"]["docker-ce"] = "latest"
        with self.assertRaisesRegex(ValueError, "latest"):
            self.bootstrap.resolve_docker_spec(bad_docker, "amd64")

        with self.assertRaisesRegex(ValueError, "Unsupported Docker"):
            self.bootstrap.resolve_docker_spec(base, "riscv64")

        bad_cg_ver = json.loads(tracked)
        bad_cg_ver["codegraph"]["version"] = "1.5.0"
        with self.assertRaisesRegex(ValueError, "Invalid CodeGraph version pin"):
            self.bootstrap.resolve_artifact_spec(bad_cg_ver, "codegraph", "x86_64")

        bad_cg_dir = json.loads(tracked)
        bad_cg_dir["codegraph"]["artifacts"]["x86_64"]["top_dir"] = "../evil"
        with self.assertRaisesRegex(ValueError, "Unsafe archive target"):
            self.bootstrap.resolve_artifact_spec(bad_cg_dir, "codegraph", "x86_64")

        with self.assertRaisesRegex(ValueError, "Unsupported architecture"):
            self.bootstrap.resolve_artifact_spec(base, "codegraph", "riscv64")

    def test_detect_node_requirement_preserves_compatible_and_flags_bad(self):
        helpers = self._extract_helpers()
        cases = [
            ("missing", 'command() { return 1; }\n', 1),
            ("node22", 'command() { return 0; }\nnode() { echo "v22.23.5"; }\nnpm() { echo "10.9.9"; }\n', 0),
            ("node24", 'command() { return 0; }\nnode() { echo "v24.22.3"; }\nnpm() { echo "11.19.1"; }\n', 0),
            ("node18", 'command() { return 0; }\nnode() { echo "v18.19.1"; }\nnpm() { echo "9.2.0"; }\n', 2),
            ("partial_node_only", 'command() { [ "$2" = node ]; }\n', 2),
        ]
        for name, mocks, expected_rc in cases:
            with self.subTest(name=name):
                res = subprocess.run(
                    ["bash", "-c", helpers + "\n" + mocks + "\nset +e\ndetect_node_requirement\nexit $?\n"],
                    capture_output=True, text=True, timeout=5, check=False,
                )
                self.assertEqual(res.returncode, expected_rc, res.stderr)

    def test_install_tarball_binary_verifies_checksums_and_never_overwrites(self):
        helpers = self._extract_helpers()
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            home = tdir / "home"
            home.mkdir()
            tgz = tdir / "agy.tar.gz"
            payload = b"#!/bin/sh\necho 1.5.21\n"
            with tarfile.open(tgz, "w:gz") as tf:
                info = tarfile.TarInfo("antigravity")
                info.size = len(payload)
                info.mode = 0o755
                tf.addfile(info, io.BytesIO(payload))
            raw = tgz.read_bytes()
            sha256 = hashlib.sha256(raw).hexdigest()
            sha512 = hashlib.sha512(raw).hexdigest()
            mock_curl = f'curl() {{ out=""; while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then out="$2"; shift 2; else shift; fi; done; cp "{tgz}" "$out"; }}\n'

            # Bad SHA-512 fails closed without creating ~/.local/bin/agy.
            bad_res = subprocess.run(
                ["bash", "-c", helpers + mock_curl + f'\nHOME="{home}"\ninstall_tarball_binary AGY agy https://example.invalid/agy.tar.gz "{sha256}" "{"0" * 128}" antigravity'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertNotEqual(bad_res.returncode, 0)
            self.assertIn("SHA-512 checksum mismatch", bad_res.stderr)
            self.assertFalse((home / ".local/bin/agy").exists())

            # Valid checksums publish binary atomically.
            ok_res = subprocess.run(
                ["bash", "-c", helpers + mock_curl + f'\nHOME="{home}"\ninstall_tarball_binary AGY agy https://example.invalid/agy.tar.gz "{sha256}" "{sha512}" antigravity'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertEqual(ok_res.returncode, 0, ok_res.stderr)
            installed = home / ".local/bin/agy"
            self.assertEqual(installed.read_bytes(), payload)

            # Second direct call refuses to overwrite existing binary.
            dup_res = subprocess.run(
                ["bash", "-c", helpers + mock_curl + f'\nHOME="{home}"\ninstall_tarball_binary AGY agy https://example.invalid/agy.tar.gz "{sha256}" "{sha512}" antigravity'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertNotEqual(dup_res.returncode, 0)
            self.assertIn("exists", dup_res.stderr)

    def test_install_node_runtime_verifies_checksum_and_links_bins(self):
        helpers = self._extract_helpers()
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            home = tdir / "home"
            home.mkdir()
            tgz = tdir / "node.tar.gz"
            top_dir = "node-v22.23.5-linux-x64"
            with tarfile.open(tgz, "w:gz") as tf:
                for exe in ("node", "npm", "npx"):
                    data = f"#!/bin/sh\necho mock-{exe}\n".encode("utf-8")
                    info = tarfile.TarInfo(f"{top_dir}/bin/{exe}")
                    info.size = len(data)
                    info.mode = 0o755
                    tf.addfile(info, io.BytesIO(data))
            sha256 = hashlib.sha256(tgz.read_bytes()).hexdigest()
            mock_curl = f'curl() {{ out=""; while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then out="$2"; shift 2; else shift; fi; done; cp "{tgz}" "$out"; }}\n'

            bad_res = subprocess.run(
                ["bash", "-c", helpers + mock_curl + f'\nHOME="{home}"\ninstall_node_runtime https://example.invalid/node.tar.gz "{"f" * 64}" "{top_dir}"'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertNotEqual(bad_res.returncode, 0)
            self.assertIn("SHA-256 checksum mismatch", bad_res.stderr)
            self.assertFalse((home / ".local/bin/node").exists())

            ok_res = subprocess.run(
                ["bash", "-c", helpers + mock_curl + f'\nHOME="{home}"\ninstall_node_runtime https://example.invalid/node.tar.gz "{sha256}" "{top_dir}"'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertEqual(ok_res.returncode, 0, ok_res.stderr)
            for exe in ("node", "npm", "npx"):
                link = home / ".local/bin" / exe
                self.assertTrue(link.is_symlink())
                self.assertEqual(link.resolve(), (home / ".local/share/lora-harness" / top_dir / "bin" / exe).resolve())

    def test_docker_conflict_and_daemon_group_guards(self):
        helpers = self._extract_helpers()
        conflict_mock = (
            'dpkg-query() { if [ "${3:-}" = "docker.io" ]; then echo "install ok installed"; fi; }\n'
            'check_docker_apt_safety https://download.docker.com/linux/ubuntu noble stable 0000 "docker.io podman-docker"\n'
        )
        res_conflict = subprocess.run(
            ["bash", "-c", helpers + conflict_mock],
            capture_output=True, text=True, timeout=5, check=False,
        )
        self.assertNotEqual(res_conflict.returncode, 0)
        self.assertIn("Conflicting package 'docker.io'", res_conflict.stderr)

        # Existing Docker installation preserves separate DAEMON prompt.
        daemon_decline_mock = (
            'docker() { return 1; }\n'
            'ps() { echo "systemd"; }\n'
            'systemctl() { return 1; }\n'
            'ensure_docker_daemon_and_group 0\n'
        )
        res_daemon = subprocess.run(
            ["bash", "-c", helpers + daemon_decline_mock],
            input="n\n", capture_output=True, text=True, timeout=5, check=False,
        )
        self.assertNotEqual(res_daemon.returncode, 0)
        self.assertIn("DAEMON", res_daemon.stdout)
        self.assertIn("BLOCKED", res_daemon.stderr)

        # Fresh Docker Engine install auto-starts systemd daemon without DAEMON prompt once INSTALL plan approved.
        auto_start_mock = (
            'started=0\n'
            'docker() { [ "$started" -eq 1 ]; }\n'
            'ps() { echo "systemd"; }\n'
            'systemctl() { return 1; }\n'
            'sudo() { if [ "$*" = "systemctl enable --now containerd.service docker.service" ]; then started=1; echo "SUDO:$*"; return 0; fi; return 99; }\n'
            'ensure_docker_daemon_and_group 1\n'
        )
        res_auto = subprocess.run(
            ["bash", "-c", helpers + auto_start_mock],
            capture_output=True, text=True, timeout=5, check=False,
        )
        self.assertEqual(res_auto.returncode, 0, res_auto.stderr)
        self.assertNotIn("DAEMON", res_auto.stdout)
        self.assertIn("SUDO:systemctl enable --now containerd.service docker.service", res_auto.stdout)

        # Plan explicitly announces daemon auto-start and separate DOCKER_GROUP before INSTALL prompt.
        script_text = SCRIPT.read_text(encoding="utf-8")
        plan_section = script_text.split('printf \'\\nBootstrap plan', 1)[1].split('confirm_action INSTALL "Approve this plan"', 1)[0]
        self.assertIn("systemctl enable --now containerd.service docker.service", plan_section)
        self.assertIn("DOCKER_GROUP", plan_section)

        working_mock = 'docker() { return 0; }\nensure_docker_daemon_and_group\n'
        res_ok = subprocess.run(
            ["bash", "-c", helpers + working_mock],
            capture_output=True, text=True, timeout=5, check=False,
        )
        self.assertEqual(res_ok.returncode, 0, res_ok.stderr)

    def test_detect_codegraph_requirement_preserves_compatible_and_rejects_bad(self):
        helpers = self._extract_helpers()
        valid_status = json.dumps({
            "initialized": True,
            "version": "1.6.2",
            "projectPath": "/repo",
            "indexPath": "/repo/.codegraph",
        })
        cases = [
            ("missing", 'command() { return 1; }\n', 1),
            ("compatible_1_6_2", f'command() {{ return 0; }}\ncodegraph() {{ if [ "$1" = "--version" ]; then echo "1.6.2"; else printf \'%s\\n\' \'{valid_status}\'; fi; }}\n', 0),
            ("old_version", f'command() {{ return 0; }}\ncodegraph() {{ if [ "$1" = "--version" ]; then echo "1.5.0"; else printf \'%s\\n\' \'{valid_status}\'; fi; }}\n', 2),
            ("unrelated_tool", 'command() { return 0; }\ncodegraph() { if [ "$1" = "--version" ]; then echo "1.6.2"; else echo "unrelated output"; fi; }\n', 2),
        ]
        for name, mocks, expected_rc in cases:
            with self.subTest(name=name):
                res = subprocess.run(
                    ["bash", "-c", helpers + "\n" + mocks + "\nset +e\ndetect_codegraph_requirement /repo\nexit $?\n"],
                    capture_output=True, text=True, timeout=5, check=False,
                )
                self.assertEqual(res.returncode, expected_rc, res.stderr)

    def test_install_codegraph_runtime_verifies_checksum_and_links_bin(self):
        helpers = self._extract_helpers()
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            home = tdir / "home"
            home.mkdir()
            tgz = tdir / "codegraph.tar.gz"
            top_dir = "codegraph-linux-x64"
            payload = b"#!/bin/sh\necho 1.6.2\n"
            with tarfile.open(tgz, "w:gz") as tf:
                info = tarfile.TarInfo(f"{top_dir}/bin/codegraph")
                info.size = len(payload)
                info.mode = 0o755
                tf.addfile(info, io.BytesIO(payload))
            sha256 = hashlib.sha256(tgz.read_bytes()).hexdigest()
            mock_curl = f'curl() {{ out=""; while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then out="$2"; shift 2; else shift; fi; done; cp "{tgz}" "$out"; }}\n'

            bad_res = subprocess.run(
                ["bash", "-c", helpers + mock_curl + f'\nHOME="{home}"\ninstall_codegraph_runtime 1.6.2 https://example.invalid/cg.tar.gz "{"f" * 64}" "{top_dir}"'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertNotEqual(bad_res.returncode, 0)
            self.assertIn("SHA-256 checksum mismatch", bad_res.stderr)
            self.assertFalse((home / ".local/bin/codegraph").exists())

            ok_res = subprocess.run(
                ["bash", "-c", helpers + mock_curl + f'\nHOME="{home}"\ninstall_codegraph_runtime 1.6.2 https://example.invalid/cg.tar.gz "{sha256}" "{top_dir}"'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertEqual(ok_res.returncode, 0, ok_res.stderr)
            link = home / ".local/bin/codegraph"
            self.assertTrue(link.is_symlink())
            self.assertEqual(link.resolve(), (home / ".local/share/lora-harness" / f"codegraph-v1.6.2-{top_dir}" / "bin" / "codegraph").resolve())

            dup_res = subprocess.run(
                ["bash", "-c", helpers + mock_curl + f'\nHOME="{home}"\ninstall_codegraph_runtime 1.6.2 https://example.invalid/cg.tar.gz "{sha256}" "{top_dir}"'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertNotEqual(dup_res.returncode, 0)
            self.assertIn("appeared", dup_res.stderr)

    def test_evaluate_codegraph_status_and_index_consent_idempotency(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp).resolve()
            (repo / ".gitignore").write_text(".codegraph/\n", encoding="utf-8")
            (repo / "app.c").write_text("int main(void) { return 0; }\n", encoding="utf-8")
            subprocess.run(["git", "init", "-q", str(repo)], check=True)
            subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
            subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=t@example.invalid",
                            "-c", "commit.gpgsign=false", "commit", "-qm", "init"], check=True)

            expected = self.bootstrap.detect_expected_codegraph_languages(repo)
            self.assertEqual(expected, {"c"})

            ready_payload = {
                "initialized": True,
                "version": "1.6.2",
                "projectPath": str(repo),
                "indexPath": str(repo / ".codegraph"),
                "fileCount": 1,
                "nodeCount": 1,
                "edgeCount": 0,
                "languages": ["c"],
                "pendingChanges": {"added": 0, "modified": 0, "removed": 0},
                "worktreeMismatch": None,
                "index": {"state": "complete", "reindexRecommended": False},
            }
            self.assertEqual(self.bootstrap.evaluate_codegraph_status(json.dumps(ready_payload), repo, expected)["state"], "READY")

            missing_payload = {"initialized": False, "version": "1.6.2", "projectPath": str(repo), "indexPath": str(repo / ".codegraph")}
            self.assertEqual(self.bootstrap.evaluate_codegraph_status(json.dumps(missing_payload), repo, expected)["state"], "INDEX_MISSING")

            stale_payload = {**ready_payload, "pendingChanges": {"added": 0, "modified": 1, "removed": 0}}
            self.assertEqual(self.bootstrap.evaluate_codegraph_status(json.dumps(stale_payload), repo, expected)["state"], "INDEX_STALE")

            wrong_root_payload = {**ready_payload, "projectPath": "/other/checkout"}
            self.assertEqual(self.bootstrap.evaluate_codegraph_status(json.dumps(wrong_root_payload), repo, expected)["state"], "WRONG_ROOT")

            cov_payload = {**ready_payload, "languages": ["python"]}
            self.assertEqual(self.bootstrap.evaluate_codegraph_status(json.dumps(cov_payload), repo, expected)["state"], "UNSUPPORTED_COVERAGE")

            # Test ensure_codegraph_index shell flow: reuse, decline INDEX -> BLOCKED_CODEGRAPH, approve stale sync preserves dirty files.
            helpers = self._extract_helpers()
            harness_py = SCRIPT.parent / "harness_bootstrap.py"

            reuse_mock = f'codegraph() {{ printf \'%s\\n\' \'{json.dumps(ready_payload)}\'; }}\n'
            res_reuse = subprocess.run(
                ["bash", "-c", helpers + reuse_mock + f'\nensure_codegraph_index "{repo}" "{harness_py}"'],
                capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertEqual(res_reuse.returncode, 0, res_reuse.stderr)
            self.assertIn("reused without mutation", res_reuse.stdout)

            decline_mock = f'codegraph() {{ if [ "$1" = status ]; then printf \'%s\\n\' \'{json.dumps(missing_payload)}\'; else echo "UNEXPECTED_INIT"; return 99; fi; }}\n'
            res_decline = subprocess.run(
                ["bash", "-c", helpers + decline_mock + f'\nensure_codegraph_index "{repo}" "{harness_py}"'],
                input="n\n", capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertNotEqual(res_decline.returncode, 0)
            self.assertIn("BLOCKED_CODEGRAPH", res_decline.stderr)
            self.assertNotIn("UNEXPECTED_INIT", res_decline.stdout)

            # Stale index with uncommitted Owner change -> sync preserves dirty change.
            (repo / "app.c").write_text("int main(void) { return 42; }\n", encoding="utf-8")
            state_flag = repo / ".codegraph"
            state_flag.mkdir()
            sync_mock = (
                f'synced="{state_flag}/synced"\n'
                f'codegraph() {{\n'
                f'  if [ "$1" = sync ]; then touch "$synced"; return 0; fi\n'
                f'  if [ "$1" = status ] && [ -f "$synced" ]; then printf \'%s\\n\' \'{json.dumps(ready_payload)}\'; return 0; fi\n'
                f'  printf \'%s\\n\' \'{json.dumps(stale_payload)}\'\n'
                f'}}\n'
            )
            res_sync = subprocess.run(
                ["bash", "-c", helpers + sync_mock + f'\nensure_codegraph_index "{repo}" "{harness_py}"'],
                input="INDEX\n", capture_output=True, text=True, timeout=5, check=False,
            )
            self.assertEqual(res_sync.returncode, 0, res_sync.stderr)
            self.assertTrue((state_flag / "synced").exists())
            self.assertEqual((repo / "app.c").read_text(encoding="utf-8"), "int main(void) { return 42; }\n")

    def test_bootstrap_plan_requires_codegraph_for_all_profiles(self):
        script_text = SCRIPT.read_text(encoding="utf-8")
        plan_section = script_text.split('printf \'\\nBootstrap plan', 1)[1].split('confirm_action INSTALL "Approve this plan"', 1)[0]
        self.assertIn("CodeGraph", plan_section)
        self.assertIn("SHA-256", plan_section)
        self.assertIn("Storage/Network", plan_section)
        self.assertIn("INDEX", plan_section)


if __name__ == "__main__":
    unittest.main()
