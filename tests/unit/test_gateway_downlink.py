"""
Host unit test execution for firmware/gateway_master/components/gateway_downlink.

Authority: Issue #492, Issue #500, ADR-0003, ADR-0004, C Coding Standard v2.
"""

from pathlib import Path
import subprocess
import tempfile
import unittest


class TestGatewayDownlinkUnit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.repo_root = Path(__file__).resolve().parents[2]
        cls.gw_components = cls.repo_root / "firmware" / "gateway_master" / "components"
        cls.shared_components = cls.repo_root / "firmware" / "components"
        cls.component_dir = cls.gw_components / "gateway_downlink"

        cls.include_dirs = [
            cls.component_dir / "include",
            cls.gw_components / "gateway_session_mgr" / "include",
            cls.shared_components / "gateway_v2_join" / "include",
            cls.shared_components / "session_key_store" / "include",
            cls.shared_components / "gateway_transport" / "include",
            cls.shared_components / "lora_mac" / "include",
            cls.shared_components / "airtime_policy" / "include",
            cls.repo_root / "tests" / "unit" / "mock_esp",
        ]

        cls.downlink_c = cls.component_dir / "src" / "gateway_downlink.c"
        cls.test_c = cls.component_dir / "test" / "test_gateway_downlink.c"

        assert cls.downlink_c.is_file(), f"Source not found: {cls.downlink_c}"
        assert cls.test_c.is_file(), f"Test not found: {cls.test_c}"
        for inc in cls.include_dirs:
            assert inc.is_dir(), f"Include directory not found: {inc}"

    def test_compile_and_run_gateway_downlink_unit_tests(self):
        """Compile test_gateway_downlink.c with strict C11 flags and execute all tests."""
        with tempfile.TemporaryDirectory() as tmpdir:
            bin_path = Path(tmpdir) / "test_gateway_downlink"
            cmd_compile = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pedantic",
                "-std=c11",
                *[f"-I{inc}" for inc in self.include_dirs],
                str(self.downlink_c),
                str(self.test_c),
                "-o",
                str(bin_path),
            ]
            comp = subprocess.run(cmd_compile, capture_output=True, text=True)
            self.assertEqual(
                comp.returncode,
                0,
                f"Compilation failed:\nSTDOUT:\n{comp.stdout}\nSTDERR:\n{comp.stderr}",
            )

            res = subprocess.run([str(bin_path)], capture_output=True, text=True)
            self.assertEqual(
                res.returncode,
                0,
                f"Execution failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            self.assertIn("ALL Gateway Downlink Unit Tests PASSED", res.stdout)


if __name__ == "__main__":
    unittest.main()
