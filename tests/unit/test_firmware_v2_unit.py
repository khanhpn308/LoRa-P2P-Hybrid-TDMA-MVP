"""
Host unit test execution for V2 MAC framing, codecs, Node Event FIFO,
and OTA V2 Join Handshake.

Authority: Issue #131, Issue #241, Issue #275 (TDMA cleanup), C Coding Standard v2,
           contracts/radio-mac/specification.md.
"""

from pathlib import Path
import subprocess
import tempfile
import unittest


class TestFirmwareV2Unit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.repo_root = Path(__file__).resolve().parents[2]
        cls.component_dir = cls.repo_root / "firmware" / "components" / "lora_mac"
        cls.c_inc = cls.component_dir / "include"
        cls.mock_inc = cls.repo_root / "tests" / "unit" / "mock_esp"

        cls.lora_mac_c = cls.component_dir / "src" / "lora_mac.c"
        cls.lora_mac_join_crypto_c = cls.component_dir / "src" / "lora_mac_join_crypto.c"
        cls.node_event_fifo_c = cls.component_dir / "src" / "node_event_fifo.c"

        cls.test_lora_mac_v2_c = cls.repo_root / "tests" / "unit" / "test_lora_mac_v2.c"
        cls.test_node_event_fifo_c = cls.repo_root / "tests" / "unit" / "test_node_event_fifo.c"
        cls.test_firmware_v2_join_c = cls.repo_root / "tests" / "unit" / "test_firmware_v2_join.c"

        cls.airtime_policy_inc = cls.repo_root / "firmware" / "components" / "airtime_policy" / "include"
        cls.session_key_store_inc = cls.repo_root / "firmware" / "components" / "session_key_store" / "include"
        cls.gateway_transport_inc = cls.repo_root / "firmware" / "components" / "gateway_transport" / "include"

        cls.node_v2_join_dir = cls.repo_root / "firmware" / "components" / "node_v2_join"
        cls.node_v2_join_inc = cls.node_v2_join_dir / "include"
        cls.node_v2_join_c = cls.node_v2_join_dir / "src" / "node_v2_join.c"

        cls.gw_v2_join_dir = cls.repo_root / "firmware" / "components" / "gateway_v2_join"
        cls.gw_v2_join_inc = cls.gw_v2_join_dir / "include"
        cls.gateway_v2_join_c = cls.gw_v2_join_dir / "src" / "gateway_v2_join.c"

        cls.airtime_policy_c = cls.repo_root / "firmware" / "components" / "airtime_policy" / "src" / "airtime_policy.c"
        cls.mock_nvs_c = cls.repo_root / "tests" / "unit" / "mock_nvs.c"

        cls.sx1276_driver_inc = cls.repo_root / "firmware" / "components" / "sx1276_driver" / "include"
        cls.gw_radio_bridge_dir = (
            cls.repo_root / "firmware" / "gateway_master" / "components" / "gateway_radio_bridge"
        )
        cls.gw_radio_bridge_inc = cls.gw_radio_bridge_dir / "include"
        cls.gw_radio_bridge_c = cls.gw_radio_bridge_dir / "src" / "gateway_radio_bridge.c"
        cls.gw_radio_bridge_test_c = cls.gw_radio_bridge_dir / "test" / "test_gateway_radio_bridge.c"
        cls.gw_radio_bridge_mock_inc = cls.gw_radio_bridge_dir / "test" / "mock"
        cls.gw_radio_bridge_host_defs_h = (
            cls.gw_radio_bridge_mock_inc / "gateway_radio_bridge_host_defs.h"
        )
        cls.gw_radio_bridge_esp_timer_h = cls.gw_radio_bridge_mock_inc / "esp_timer.h"
        cls.gw_wal_inc = (
            cls.repo_root / "firmware" / "gateway_master" / "components" / "gateway_wal" / "include"
        )
        cls.gw_session_mgr_inc = (
            cls.repo_root / "firmware" / "gateway_master" / "components" / "gateway_session_mgr" / "include"
        )
        cls.gw_liveness_inc = (
            cls.repo_root / "firmware" / "gateway_master" / "components" / "gateway_liveness" / "include"
        )

        assert cls.lora_mac_c.is_file(), f"Source not found: {cls.lora_mac_c}"
        assert cls.lora_mac_join_crypto_c.is_file(), f"Source not found: {cls.lora_mac_join_crypto_c}"
        assert cls.node_event_fifo_c.is_file(), f"Source not found: {cls.node_event_fifo_c}"
        assert cls.test_lora_mac_v2_c.is_file(), f"Test not found: {cls.test_lora_mac_v2_c}"
        assert cls.test_node_event_fifo_c.is_file(), f"Test not found: {cls.test_node_event_fifo_c}"
        assert cls.test_firmware_v2_join_c.is_file(), f"Test not found: {cls.test_firmware_v2_join_c}"
        assert cls.airtime_policy_c.is_file(), f"Source not found: {cls.airtime_policy_c}"
        assert cls.node_v2_join_c.is_file(), f"Source not found: {cls.node_v2_join_c}"
        assert cls.gateway_v2_join_c.is_file(), f"Source not found: {cls.gateway_v2_join_c}"
        assert cls.mock_nvs_c.is_file(), f"Source not found: {cls.mock_nvs_c}"
        assert cls.gw_radio_bridge_c.is_file(), f"Source not found: {cls.gw_radio_bridge_c}"
        assert cls.gw_radio_bridge_test_c.is_file(), f"Test not found: {cls.gw_radio_bridge_test_c}"
        assert cls.gw_radio_bridge_host_defs_h.is_file(), (
            f"Mock header not found: {cls.gw_radio_bridge_host_defs_h}"
        )
        assert cls.gw_radio_bridge_esp_timer_h.is_file(), (
            f"Mock header not found: {cls.gw_radio_bridge_esp_timer_h}"
        )

    def test_compile_and_run_lora_mac_v2_unit_tests(self):
        """Compile test_lora_mac_v2.c with strict flags and execute all V2 framing/codec tests."""
        with tempfile.TemporaryDirectory() as tmpdir:
            bin_path = Path(tmpdir) / "test_lora_mac_v2"
            cmd_compile = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pedantic",
                "-std=c11",
                f"-I{self.c_inc}",
                f"-I{self.mock_inc}",
                str(self.lora_mac_c),
                str(self.test_lora_mac_v2_c),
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
                f"Test execution failed with code {res.returncode}:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            self.assertIn("All LoRa MAC V2 unit tests PASSED successfully!", res.stdout)
            self.assertIn("Running test_lora_mac_v2_header_roundtrip ... PASSED", res.stdout)
            self.assertIn("Running test_lora_mac_v2_build_nonce ... PASSED", res.stdout)
            self.assertIn("Running test_lora_mac_v2_up_event_roundtrip ... PASSED", res.stdout)
            self.assertIn("Running test_lora_mac_v2_down_event_ack_roundtrip ... PASSED", res.stdout)
            self.assertIn("Running test_lora_mac_v2_up_health_reply_roundtrip ... PASSED", res.stdout)
            self.assertIn("Running test_lora_mac_v2_up_diag_metrics_roundtrip ... PASSED", res.stdout)
            self.assertIn("Running test_lora_mac_v2_beacon_roundtrip ... PASSED", res.stdout)

    def test_compile_and_run_node_event_fifo_unit_tests(self):
        """Compile test_node_event_fifo.c with strict flags and execute FIFO tests."""
        with tempfile.TemporaryDirectory() as tmpdir:
            bin_path = Path(tmpdir) / "test_node_event_fifo"
            cmd_compile = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pedantic",
                "-std=c11",
                f"-I{self.c_inc}",
                f"-I{self.mock_inc}",
                str(self.node_event_fifo_c),
                str(self.test_node_event_fifo_c),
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
                f"Test execution failed with code {res.returncode}:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            self.assertIn("All Node Event FIFO unit tests PASSED successfully!", res.stdout)
            self.assertIn("Running test_fifo_init ... PASSED", res.stdout)
            self.assertIn("Running test_fifo_push_and_peek ... PASSED", res.stdout)
            self.assertIn("Running test_fifo_ack_in_order ... PASSED", res.stdout)
            self.assertIn("Running test_fifo_ack_out_of_order ... PASSED", res.stdout)
            self.assertIn("Running test_fifo_overflow_drop_oldest ... PASSED", res.stdout)
            self.assertIn("Running test_fifo_retry_count ... PASSED", res.stdout)
            self.assertIn("Running test_fifo_negative_and_bounds ... PASSED", res.stdout)

    def test_compile_and_run_v2_join_handshake_unit_tests(self):
        """Compile test_firmware_v2_join.c with strict flags and execute V2 Join handshake tests."""
        with tempfile.TemporaryDirectory() as tmpdir:
            bin_path = Path(tmpdir) / "test_firmware_v2_join"
            cmd_compile = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pedantic",
                "-std=c11",
                f"-I{self.c_inc}",
                f"-I{self.mock_inc}",
                f"-I{self.node_v2_join_inc}",
                f"-I{self.gw_v2_join_inc}",
                f"-I{self.session_key_store_inc}",
                f"-I{self.gateway_transport_inc}",
                str(self.lora_mac_c),
                str(self.lora_mac_join_crypto_c),
                str(self.node_v2_join_c),
                str(self.gateway_v2_join_c),
                str(self.mock_nvs_c),
                str(self.test_firmware_v2_join_c),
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
                f"Test execution failed with code {res.returncode}:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            self.assertIn("ALL TESTS PASSED", res.stdout)
            self.assertIn("Running test_join_frame_codecs_roundtrip ... PASSED", res.stdout)
            self.assertIn("Running test_join_crypto_derivations_and_proofs ... PASSED", res.stdout)
            self.assertIn("Running test_rfc7748_all_zeros_shared_secret_abort ... PASSED", res.stdout)
            self.assertIn("Running test_monotonic_nvs_counter_commit_and_rollback_lockout ... PASSED", res.stdout)
            self.assertIn("Running test_cad_retry_exhaustion ... PASSED", res.stdout)
            self.assertIn("Running test_node_complete_handshake_end_to_end ... PASSED", res.stdout)
            self.assertIn("Running test_gateway_relay_engine_and_mqtt_schema ... PASSED", res.stdout)

    def test_compile_and_run_gateway_radio_bridge_unit_tests(self):
        """Compile real gateway_radio_bridge.c with host mocks under strict C11 flags and run process_radio_frame tests."""
        with tempfile.TemporaryDirectory() as tmpdir:
            shim_dir = Path(tmpdir) / "shims"
            for rel_header in (
                "sdkconfig.h",
                "driver/gpio.h",
                "driver/spi_master.h",
                "freertos/FreeRTOS.h",
                "freertos/task.h",
            ):
                header_path = shim_dir / rel_header
                header_path.parent.mkdir(parents=True, exist_ok=True)
                header_path.write_text('#include "gateway_radio_bridge_host_defs.h"\n', encoding="utf-8")

            bin_path = Path(tmpdir) / "test_gateway_radio_bridge"
            cmd_compile = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pedantic",
                "-std=c11",
                f"-I{self.gw_radio_bridge_inc}",
                f"-I{shim_dir}",
                f"-I{self.gw_radio_bridge_mock_inc}",
                f"-I{self.mock_inc}",
                f"-I{self.c_inc}",
                f"-I{self.sx1276_driver_inc}",
                f"-I{self.gateway_transport_inc}",
                f"-I{self.gw_v2_join_inc}",
                f"-I{self.session_key_store_inc}",
                f"-I{self.gw_wal_inc}",
                f"-I{self.gw_session_mgr_inc}",
                f"-I{self.gw_liveness_inc}",
                str(self.gw_radio_bridge_c),
                str(self.gw_radio_bridge_test_c),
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
                f"Test execution failed with code {res.returncode}:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            self.assertIn("All Gateway Radio Bridge unit tests PASSED successfully!", res.stdout)
            self.assertIn("Running test_up_join_key_conf_valid_publishes_handshake_done ... PASSED", res.stdout)
            self.assertIn("Running test_up_join_key_conf_tx_failure_skips_handshake_done ... PASSED", res.stdout)
            self.assertIn("Running test_up_join_key_conf_confirm_failure_skips_tx_and_heartbeat ... PASSED", res.stdout)
            self.assertIn("Running test_up_join_key_conf_invalid_node_id_bounds_rejected ... PASSED", res.stdout)
            self.assertIn("Running test_up_join_key_conf_heartbeat_queue_full_handled_gracefully ... PASSED", res.stdout)
            self.assertIn("Running test_defensive_null_zero_and_wrong_length_checks ... PASSED", res.stdout)


if __name__ == "__main__":
    unittest.main()
