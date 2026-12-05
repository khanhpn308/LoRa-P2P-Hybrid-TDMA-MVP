"""
Host unit test execution for firmware/gateway_master/components/gateway_downlink
and radio fault propagation in gateway_liveness.

Authority: Issue #492, Issue #500, Issue #506, ADR-0003, ADR-0004, C Coding Standard v2.
"""

from pathlib import Path
import subprocess
import tempfile
import unittest


MOCK_HEADERS = {
    "sdkconfig.h": """\
#pragma once
#define CONFIG_SX1276_HOST_RX_BUFFER_SIZE 128U
#define CONFIG_SX1276_RX_BUFFER_POOL_SIZE 4U
#define CONFIG_SX1276_RX_DEMOD_MARGIN_MS  50U
""",
    "driver/gpio.h": """\
#pragma once
typedef int gpio_num_t;
""",
    "driver/spi_master.h": """\
#pragma once
typedef int spi_host_device_t;
""",
    "esp_timer.h": """\
#pragma once
#include <stdint.h>
#include "esp_err.h"

typedef struct esp_timer *esp_timer_handle_t;
typedef void (*esp_timer_cb_t)(void *arg);

typedef struct {
    esp_timer_cb_t callback;
    void *arg;
    const char *name;
} esp_timer_create_args_t;

int64_t esp_timer_get_time(void);
esp_err_t esp_timer_create(const esp_timer_create_args_t *create_args, esp_timer_handle_t *out_handle);
esp_err_t esp_timer_start_periodic(esp_timer_handle_t timer, uint64_t period);
""",
    "esp_system.h": """\
#pragma once
#include <stdint.h>

uint32_t esp_get_free_heap_size(void);
""",
    "freertos/FreeRTOS.h": """\
#pragma once
#include <stddef.h>
#include <stdint.h>

typedef int BaseType_t;
typedef unsigned int UBaseType_t;
typedef uint32_t TickType_t;
typedef uint8_t StackType_t;
typedef void *TaskHandle_t;
typedef void *QueueHandle_t;
typedef void (*TaskFunction_t)(void *);

typedef struct {
    uint32_t dummy;
} StaticQueue_t;

typedef struct {
    uint32_t dummy;
} StaticTask_t;

#define pdFALSE ((BaseType_t)0)
#define pdTRUE  ((BaseType_t)1)
#define pdPASS  ((BaseType_t)1)
#define portMAX_DELAY ((TickType_t)0xFFFFFFFFUL)
#define pdMS_TO_TICKS(ms) ((TickType_t)(ms))
""",
    "freertos/task.h": """\
#pragma once
#include "freertos/FreeRTOS.h"

TaskHandle_t xTaskCreateStatic(TaskFunction_t pxTaskCode,
                               const char *pcName,
                               uint32_t ulStackDepth,
                               void *pvParameters,
                               UBaseType_t uxPriority,
                               StackType_t *puxStackBuffer,
                               StaticTask_t *pxTaskBuffer);
void vTaskDelay(TickType_t ticks_to_delay);
""",
    "freertos/queue.h": """\
#pragma once
#include "freertos/FreeRTOS.h"

QueueHandle_t xQueueCreateStatic(UBaseType_t uxQueueLength,
                                 UBaseType_t uxItemSize,
                                 uint8_t *pucQueueStorageBuffer,
                                 StaticQueue_t *pxQueueBuffer);
BaseType_t xQueueSend(QueueHandle_t xQueue, const void *pvItemToQueue, TickType_t xTicksToWait);
BaseType_t xQueueReceive(QueueHandle_t xQueue, void *pvBuffer, TickType_t xTicksToWait);
""",
}


class TestGatewayDownlinkUnit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.repo_root = Path(__file__).resolve().parents[2]
        cls.gw_components = cls.repo_root / "firmware" / "gateway_master" / "components"
        cls.shared_components = cls.repo_root / "firmware" / "components"
        cls.component_dir = cls.gw_components / "gateway_downlink"
        cls.liveness_dir = cls.gw_components / "gateway_liveness"

        cls.include_dirs = [
            cls.component_dir / "include",
            cls.liveness_dir / "include",
            cls.gw_components / "gateway_session_mgr" / "include",
            cls.shared_components / "gateway_v2_join" / "include",
            cls.shared_components / "session_key_store" / "include",
            cls.shared_components / "gateway_transport" / "include",
            cls.shared_components / "sx1276_driver" / "include",
            cls.shared_components / "lora_mac" / "include",
            cls.shared_components / "airtime_policy" / "include",
            cls.repo_root / "tests" / "unit" / "mock_esp",
        ]

        cls.downlink_c = cls.component_dir / "src" / "gateway_downlink.c"
        cls.liveness_c = cls.liveness_dir / "src" / "gateway_liveness.c"
        cls.test_c = cls.component_dir / "test" / "test_gateway_downlink.c"

        assert cls.downlink_c.is_file(), f"Source not found: {cls.downlink_c}"
        assert cls.liveness_c.is_file(), f"Source not found: {cls.liveness_c}"
        assert cls.test_c.is_file(), f"Test not found: {cls.test_c}"
        for inc in cls.include_dirs:
            assert inc.is_dir(), f"Include directory not found: {inc}"

    def _write_temp_mock_headers(self, root: Path) -> None:
        for rel_path, content in MOCK_HEADERS.items():
            target = root / rel_path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

    def _compile_and_run_downlink_tests(self, extra_cflags: tuple[str, ...] = ()) -> str:
        """Compile gateway_downlink.c, gateway_liveness.c, and test_gateway_downlink.c under strict C11."""
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            mock_hdr_dir = tmp / "mock_headers"
            self._write_temp_mock_headers(mock_hdr_dir)

            downlink_obj = tmp / "gateway_downlink.o"
            liveness_obj = tmp / "gateway_liveness.o"
            test_obj = tmp / "test_gateway_downlink.o"
            bin_path = tmp / "test_gateway_downlink"

            include_flags = [
                *[f"-I{inc}" for inc in self.include_dirs],
                f"-I{mock_hdr_dir}",
            ]

            common_cflags = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pedantic",
                "-std=c11",
                *extra_cflags,
                *include_flags,
            ]

            for label, src_path, obj_path in (
                ("gateway_downlink.c", self.downlink_c, downlink_obj),
                ("gateway_liveness.c", self.liveness_c, liveness_obj),
                ("test_gateway_downlink.c", self.test_c, test_obj),
            ):
                comp = subprocess.run(
                    [*common_cflags, "-c", str(src_path), "-o", str(obj_path)],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(
                    comp.returncode,
                    0,
                    f"{label} compilation failed:\nSTDOUT:\n{comp.stdout}\nSTDERR:\n{comp.stderr}",
                )

            link_res = subprocess.run(
                ["gcc", str(downlink_obj), str(liveness_obj), str(test_obj), "-o", str(bin_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(
                link_res.returncode,
                0,
                f"Linking failed:\nSTDOUT:\n{link_res.stdout}\nSTDERR:\n{link_res.stderr}",
            )

            res = subprocess.run([str(bin_path)], capture_output=True, text=True)
            self.assertEqual(
                res.returncode,
                0,
                f"Execution failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            expected_lines = (
                "[PASS] test_register_callbacks_registers_test_mode",
                "[PASS] test_init_failures_fail_closed",
                "[PASS] test_uninitialized_callback_drops_fail_closed",
                "[PASS] test_invalid_payloads_rejected_fail_closed",
                "[PASS] test_nonblocking_enqueue_and_bounded_queue_overflow_drops",
                "[PASS] test_valid_down_test_mode_worker_tx_then_rx",
                "[PASS] test_airtime_denied_blocks_tx_fail_closed",
                "[PASS] test_tx_timeout_conservatively_records_airtime_and_restores_rx",
                "[PASS] test_tx_uncertain_spi_failure_conservatively_records_airtime_and_restores_rx",
                "[PASS] test_tx_pre_emission_errors_skip_airtime_record_and_restore_rx",
                "[PASS] test_record_tx_failure_still_restores_rx",
                "[PASS] test_rx_restore_transient_failure_recovers_without_reinit",
                "[PASS] test_rx_restore_exhaustion_escalates_reinit_and_clears_prior_fault",
                "[PASS] test_rx_restore_persistent_failure_propagates_radio_fault_and_heartbeat",
                "ALL Gateway Downlink Unit Tests PASSED",
            )
            for line in expected_lines:
                self.assertIn(line, res.stdout)
            return res.stdout

    def test_compile_and_run_gateway_downlink_unit_tests(self):
        """Compile and run all 14 gateway_downlink + gateway_liveness C unit tests under strict C11."""
        self._compile_and_run_downlink_tests()

    def test_compile_and_run_gateway_downlink_unit_tests_ndebug(self):
        """Verify all 14 C unit tests compile and pass with -DNDEBUG (C-010)."""
        self._compile_and_run_downlink_tests(extra_cflags=("-DNDEBUG",))


if __name__ == "__main__":
    unittest.main()
