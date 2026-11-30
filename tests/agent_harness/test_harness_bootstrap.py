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


if __name__ == "__main__":
    unittest.main()
