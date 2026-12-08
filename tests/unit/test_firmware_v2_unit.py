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
        cls.gw_rf_metrics_c = cls.gw_radio_bridge_dir / "src" / "gateway_rf_metrics.c"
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
        assert cls.gw_rf_metrics_c.is_file(), f"Source not found: {cls.gw_rf_metrics_c}"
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
            self.assertIn("Running test_up_event_fast_sifs_order_and_seq_consistency ... PASSED", res.stdout)
            self.assertIn("Running test_up_event_wal_push_failure_fails_closed ... PASSED", res.stdout)
            self.assertIn("Running test_up_event_immediate_rxcont_restore_on_tx_error_and_arq_retry ... PASSED", res.stdout)

    def test_compile_and_run_gateway_rf_metrics_unit_tests(self):
        """Compile real gateway_rf_metrics.c with strict C11 flags and verify explicit-seq & legacy node publish APIs."""
        harness_c = r'''
#include <assert.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "esp_err.h"
#include "esp_timer.h"
#include "gateway_rf_metrics.h"
#include "gateway_transport.h"
#include "sx1276_driver.h"

static uint32_t s_pub_calls = 0U;
static char s_last_pub[GATEWAY_RF_JSON_MAX_LEN + 1U];
static size_t s_last_pub_len = 0U;
static esp_err_t s_pub_ret = ESP_OK;

int64_t esp_timer_get_time(void)
{
    return 2500000LL;
}

esp_err_t gateway_transport_publish_rf_metrics(const uint8_t *payload, size_t len)
{
    s_pub_calls++;
    s_last_pub_len = 0U;
    s_last_pub[0] = '\0';
    if (payload != NULL && len > 0U) {
        size_t copy_len = (len < sizeof(s_last_pub) - 1U) ? len : (sizeof(s_last_pub) - 1U);
        memcpy(s_last_pub, payload, copy_len);
        s_last_pub[copy_len] = '\0';
        s_last_pub_len = copy_len;
    }
    return s_pub_ret;
}

esp_err_t sx1276_read_channel_rssi(int16_t *out_rssi_dbm, sx1276_channel_sample_context_t *out_context)
{
    if (out_rssi_dbm != NULL) {
        *out_rssi_dbm = -102;
    }
    if (out_context != NULL) {
        *out_context = SX1276_CHANNEL_SAMPLE_IDLE;
    }
    return ESP_OK;
}

int main(void)
{
    /* 1. Uninitialized state rejected fail-closed */
    assert(gateway_rf_metrics_record_and_publish_node_with_seq(
               1U, 0U, -70, 24, 1000000ULL, "UP_EVENT", true, 1U) == ESP_ERR_INVALID_STATE);
    assert(gateway_rf_metrics_record_and_publish_node(
               1U, 0U, -70, 24, 1000000ULL, "UP_EVENT", true, NULL) == ESP_ERR_INVALID_STATE);

    /* 2. Init with valid gateway_id and UUID epoch */
    const char *epoch = "01234567-89ab-cdef-0123-456789abcdef";
    assert(gateway_rf_metrics_init("gw-test-01", epoch) == ESP_OK);

    /* 3. Explicit-seq API validates NULL source, channel bounds, and zero sample_seq */
    assert(gateway_rf_metrics_record_and_publish_node_with_seq(
               1U, 0U, -70, 24, 1000000ULL, NULL, true, 1U) == ESP_ERR_INVALID_ARG);
    assert(gateway_rf_metrics_record_and_publish_node_with_seq(
               1U, GATEWAY_RF_METRICS_MAX_CHANNELS, -70, 24, 1000000ULL, "UP_EVENT", true, 1U) == ESP_ERR_INVALID_ARG);
    assert(gateway_rf_metrics_record_and_publish_node_with_seq(
               1U, 0U, -70, 24, 1000000ULL, "UP_EVENT", true, 0U) == ESP_ERR_INVALID_ARG);
    assert(s_pub_calls == 0U);

    /* 4. Explicit-seq API updates node cache and publishes exact NODE_UPLINK JSON */
    uint64_t pre_seq = gateway_rf_metrics_next_seq();
    assert(pre_seq == 1U);
    assert(gateway_rf_metrics_record_and_publish_node_with_seq(
               5U, 0U, -74, 28, 2000000ULL, "UP_EVENT", true, pre_seq) == ESP_OK);
    assert(s_pub_calls == 1U);
    assert(s_last_pub_len > 0U);
    assert(strstr(s_last_pub, "\"sample_seq\":\"1\"") != NULL);
    assert(strstr(s_last_pub, "\"kind\":\"NODE_UPLINK\"") != NULL);
    assert(strstr(s_last_pub, "\"node_id\":5") != NULL);
    assert(strstr(s_last_pub, "\"source\":\"UP_EVENT\"") != NULL);
    assert(strstr(s_last_pub, "\"validation\":\"VERIFIED\"") != NULL);
    assert(strstr(s_last_pub, "\"auth_provenance\":\"MIC_VERIFIED\"") != NULL);

    gateway_rf_node_cache_entry_t cached;
    memset(&cached, 0, sizeof(cached));
    assert(gateway_rf_metrics_get_node_cache(5U, 0U, &cached) == ESP_OK);
    assert(cached.valid);
    assert(cached.sample_seq == 1U);
    assert(cached.rssi_dbm == -74);
    assert(cached.snr_db_quarter == 28);

    /* 5. Backward-compatible API rejects invalid args without incrementing sequence */
    assert(gateway_rf_metrics_record_and_publish_node(
               5U, 0U, -74, 28, 2000000ULL, NULL, false, NULL) == ESP_ERR_INVALID_ARG);
    assert(gateway_rf_metrics_record_and_publish_node(
               5U, GATEWAY_RF_METRICS_MAX_CHANNELS, -74, 28, 2000000ULL, "UP_HEARTBEAT_ACK", false, NULL) == ESP_ERR_INVALID_ARG);

    /* 6. Backward-compatible API allocates next monotonic seq (2), writes out_sample_seq, caches & publishes */
    uint64_t legacy_seq = 0U;
    assert(gateway_rf_metrics_record_and_publish_node(
               6U, 1U, -81, -4, 2100000ULL, "UP_HEARTBEAT_ACK", false, &legacy_seq) == ESP_OK);
    assert(legacy_seq == 2U);
    assert(s_pub_calls == 2U);
    assert(strstr(s_last_pub, "\"sample_seq\":\"2\"") != NULL);
    assert(strstr(s_last_pub, "\"node_id\":6") != NULL);
    assert(strstr(s_last_pub, "\"validation\":\"UNVERIFIED\"") != NULL);
    assert(strstr(s_last_pub, "\"auth_provenance\":\"UNVERIFIED_CRC_ONLY\"") != NULL);

    memset(&cached, 0, sizeof(cached));
    assert(gateway_rf_metrics_get_node_cache(6U, 1U, &cached) == ESP_OK);
    assert(cached.valid);
    assert(cached.sample_seq == 2U);
    assert(cached.rssi_dbm == -81);

    /* 7. Backward-compatible API with NULL out_sample_seq allocates seq (3) cleanly */
    assert(gateway_rf_metrics_record_and_publish_node(
               6U, 1U, -80, 0, 2200000ULL, "UP_HEARTBEAT_ACK", false, NULL) == ESP_OK);
    assert(s_pub_calls == 3U);
    assert(strstr(s_last_pub, "\"sample_seq\":\"3\"") != NULL);

    /* 8. Transport publish error is propagated */
    s_pub_ret = ESP_ERR_NO_MEM;
    assert(gateway_rf_metrics_record_and_publish_node_with_seq(
               5U, 0U, -75, 20, 2300000ULL, "UP_EVENT", true, 4U) == ESP_ERR_NO_MEM);
    s_pub_ret = ESP_OK;

    printf("All Gateway RF Metrics C unit tests PASSED successfully!\n");
    return 0;
}
'''
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            shim_dir = tmp / "shims"
            for rel_header in (
                "sdkconfig.h",
                "driver/gpio.h",
                "driver/spi_master.h",
                "freertos/FreeRTOS.h",
                "freertos/task.h",
                "freertos/semphr.h",
            ):
                header_path = shim_dir / rel_header
                header_path.parent.mkdir(parents=True, exist_ok=True)
                header_path.write_text('#include "gateway_radio_bridge_host_defs.h"\n', encoding="utf-8")

            harness_path = tmp / "test_gateway_rf_metrics_c.c"
            harness_path.write_text(harness_c, encoding="utf-8")
            bin_path = tmp / "test_gateway_rf_metrics_c"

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
                f"-I{self.sx1276_driver_inc}",
                f"-I{self.gateway_transport_inc}",
                str(self.gw_rf_metrics_c),
                str(harness_path),
                "-o",
                str(bin_path),
            ]
            comp = subprocess.run(cmd_compile, capture_output=True, text=True)
            self.assertEqual(
                comp.returncode,
                0,
                f"gateway_rf_metrics.c compilation failed:\nSTDOUT:\n{comp.stdout}\nSTDERR:\n{comp.stderr}",
            )

            res = subprocess.run([str(bin_path)], capture_output=True, text=True)
            self.assertEqual(
                res.returncode,
                0,
                f"gateway_rf_metrics test failed with code {res.returncode}:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            self.assertIn("All Gateway RF Metrics C unit tests PASSED successfully!", res.stdout)


if __name__ == "__main__":
    unittest.main()
