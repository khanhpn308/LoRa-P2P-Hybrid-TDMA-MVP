"""Offline CLI contract checks for explicit bootstrap; never install packages."""
import subprocess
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


    def test_confirmation_input_handling(self):
        # Execute the actual helper only; never run any provisioning commands.
        source = SCRIPT.read_text(encoding="utf-8")
        helper = source.split("# Explicit confirmation:", 1)[1].split(
            "# Explicit, supervised clean-machine provisioning", 1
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


if __name__ == "__main__":
    unittest.main()
