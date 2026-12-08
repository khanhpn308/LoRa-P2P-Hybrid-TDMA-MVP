"""
Host unit test execution for firmware/components/sx1276_driver/src/sx1276_owner.c.

Authority: Issue #501, ADR-0004, C Coding Standard v2 (CPL-008, ERR-001, ERR-005,
           RAD-002, RAD-004, RTOS-001, QA-004).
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
int64_t esp_timer_get_time(void);
""",
    "freertos/FreeRTOS.h": """\
#pragma once
#include <stdint.h>

typedef int BaseType_t;
typedef unsigned int UBaseType_t;
typedef uint32_t TickType_t;
typedef void *TaskHandle_t;
typedef void *QueueHandle_t;
typedef void (*TaskFunction_t)(void *);

#define pdFALSE ((BaseType_t)0)
#define pdTRUE  ((BaseType_t)1)
#define pdPASS  ((BaseType_t)1)
#define portMAX_DELAY ((TickType_t)0xFFFFFFFFUL)
#define pdMS_TO_TICKS(ms) ((TickType_t)(ms))
#define portYIELD_FROM_ISR(x) do { (void)(x); } while (0)
#define IRAM_ATTR
""",
    "freertos/task.h": """\
#pragma once
#include "freertos/FreeRTOS.h"

typedef enum {
    eNoAction = 0,
    eSetBits,
} eNotifyAction;

BaseType_t xTaskCreatePinnedToCore(TaskFunction_t pvTaskCode,
                                   const char *pcName,
                                   uint32_t usStackDepth,
                                   void *pvParameters,
                                   UBaseType_t uxPriority,
                                   TaskHandle_t *pvCreatedTask,
                                   BaseType_t xCoreID);
void vTaskDelete(TaskHandle_t xTaskToDelete);
TaskHandle_t xTaskGetCurrentTaskHandle(void);
TickType_t xTaskGetTickCount(void);
BaseType_t xTaskNotifyGive(TaskHandle_t xTaskToNotify);
void vTaskNotifyGiveFromISR(TaskHandle_t xTaskToNotify, BaseType_t *pxHigherPriorityTaskWoken);
uint32_t ulTaskNotifyTake(BaseType_t xClearCountOnExit, TickType_t xTicksToWait);
BaseType_t xTaskNotify(TaskHandle_t xTaskToNotify, uint32_t ulValue, eNotifyAction eAction);
BaseType_t xTaskNotifyFromISR(TaskHandle_t xTaskToNotify,
                              uint32_t ulValue,
                              eNotifyAction eAction,
                              BaseType_t *pxHigherPriorityTaskWoken);
BaseType_t xTaskNotifyWait(uint32_t ulBitsToClearOnEntry,
                           uint32_t ulBitsToClearOnExit,
                           uint32_t *pulNotificationValue,
                           TickType_t xTicksToWait);
""",
    "freertos/queue.h": """\
#pragma once
#include "freertos/FreeRTOS.h"

QueueHandle_t xQueueCreate(UBaseType_t uxQueueLength, UBaseType_t uxItemSize);
void vQueueDelete(QueueHandle_t xQueue);
BaseType_t xQueueSend(QueueHandle_t xQueue, const void *pvItemToQueue, TickType_t xTicksToWait);
BaseType_t xQueueReceive(QueueHandle_t xQueue, void *pvBuffer, TickType_t xTicksToWait);
""",
}


class TestSx1276OwnerUnit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.repo_root = Path(__file__).resolve().parents[2]
        cls.component_dir = cls.repo_root / "firmware" / "components" / "sx1276_driver"
        cls.inc_dir = cls.component_dir / "include"
        cls.src_dir = cls.component_dir / "src"
        cls.mock_esp_dir = cls.repo_root / "tests" / "unit" / "mock_esp"

        cls.owner_c = cls.src_dir / "sx1276_owner.c"
        cls.driver_c = cls.src_dir / "sx1276_driver.c"
        cls.test_c = cls.component_dir / "test" / "test_sx1276_owner.c"

        assert cls.owner_c.is_file(), f"Source not found: {cls.owner_c}"
        assert cls.driver_c.is_file(), f"Source not found: {cls.driver_c}"
        assert cls.test_c.is_file(), f"Test not found: {cls.test_c}"
        assert (cls.inc_dir / "sx1276_driver.h").is_file(), "sx1276_driver.h missing"
        assert (cls.src_dir / "sx1276_owner.h").is_file(), "sx1276_owner.h missing"

    def _write_temp_mock_headers(self, root: Path) -> None:
        for rel_path, content in MOCK_HEADERS.items():
            target = root / rel_path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

    def _compile_and_run_owner_tests(self, extra_cflags: tuple[str, ...] = ()) -> str:
        """Compile sx1276_owner.c and test_sx1276_owner.c with strict C11 flags and run all tests."""
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            mock_hdr_dir = tmp / "mock_headers"
            self._write_temp_mock_headers(mock_hdr_dir)

            owner_obj = tmp / "sx1276_owner.o"
            driver_obj = tmp / "sx1276_driver.o"
            test_obj = tmp / "test_sx1276_owner.o"
            bin_path = tmp / "test_sx1276_owner"

            include_flags = [
                f"-I{self.inc_dir}",
                f"-I{self.src_dir}",
                f"-I{self.mock_esp_dir}",
                f"-I{mock_hdr_dir}",
            ]

            cmd_compile_owner = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-Wno-unused-parameter",
                "-pedantic",
                "-std=c11",
                *extra_cflags,
                *include_flags,
                "-c",
                str(self.owner_c),
                "-o",
                str(owner_obj),
            ]
            comp_owner = subprocess.run(cmd_compile_owner, capture_output=True, text=True)
            self.assertEqual(
                comp_owner.returncode,
                0,
                f"sx1276_owner.c compilation failed:\nSTDOUT:\n{comp_owner.stdout}\nSTDERR:\n{comp_owner.stderr}",
            )

            cmd_compile_driver = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pedantic",
                "-std=c11",
                *extra_cflags,
                *include_flags,
                "-c",
                str(self.driver_c),
                "-o",
                str(driver_obj),
            ]
            comp_driver = subprocess.run(cmd_compile_driver, capture_output=True, text=True)
            self.assertEqual(
                comp_driver.returncode,
                0,
                f"sx1276_driver.c compilation failed:\nSTDOUT:\n{comp_driver.stdout}\nSTDERR:\n{comp_driver.stderr}",
            )

            cmd_compile_test = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-pedantic",
                "-std=c11",
                *extra_cflags,
                *include_flags,
                "-c",
                str(self.test_c),
                "-o",
                str(test_obj),
            ]
            comp_test = subprocess.run(cmd_compile_test, capture_output=True, text=True)
            self.assertEqual(
                comp_test.returncode,
                0,
                f"test_sx1276_owner.c compilation failed:\nSTDOUT:\n{comp_test.stdout}\nSTDERR:\n{comp_test.stderr}",
            )

            cmd_link = [
                "gcc",
                str(owner_obj),
                str(driver_obj),
                str(test_obj),
                "-o",
                str(bin_path),
            ]
            link_res = subprocess.run(cmd_link, capture_output=True, text=True)
            self.assertEqual(
                link_res.returncode,
                0,
                f"Linking failed:\nSTDOUT:\n{link_res.stdout}\nSTDERR:\n{link_res.stderr}",
            )

            res = subprocess.run([str(bin_path)], capture_output=True, text=True)
            self.assertEqual(
                res.returncode,
                0,
                f"Test execution failed with code {res.returncode}:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
            )
            expected_lines = (
                "=== ALL SX1276 Radio Owner Unit Tests PASSED ===",
                "Running test_tx_burst_write_spi_failure_from_rxcont_recovers_rx ... PASSED",
                "Running test_tx_spi_failures_all_steps_from_rxcont ... PASSED",
                "Running test_start_rx_cont_idempotent_when_in_rxcont ... PASSED",
                "Running test_start_rx_cont_spi_failure_fail_closed ... PASSED",
                "Running test_tx_fail_closed_gates_preserve_rxcont ... PASSED",
                "Running test_tx_happy_path_and_timeout_recovery ... PASSED",
                "Running test_tx_preclear_recovers_from_sticky_txdone_after_irq_clear_spi_failure ... PASSED",
                "Running test_reinit_after_wake_serialized_in_owner_task ... PASSED",
                "Running test_reinit_after_wake_failure_paths_fail_closed ... PASSED",
                "Running test_apply_register_plan_spi_failure_from_rxcont_clears_mode_and_recovers_rx ... PASSED",
                "Running test_tx_pre_rx_drain_captures_rxdone_packet_and_completes_tx ... PASSED",
                "Running test_tx_pre_rx_drain_spi_read_failure_fails_closed_and_recovers_rx ... PASSED",
                "Running test_tx_pre_rx_drain_rx_errors_and_full_queue_do_not_cancel_tx ... PASSED",
                "Running test_event_driven_dio0_and_cmd_wakeups_zero_poll_latency ... PASSED",
                "Running test_tx_concurrent_cmd_notify_does_not_abort_or_falsely_complete_tx ... PASSED",
            )
            for line in expected_lines:
                self.assertIn(line, res.stdout)
            return res.stdout

    def test_compile_and_run_sx1276_owner_unit_tests(self):
        """Compile and run all 15 sx1276_owner + sx1276_driver C unit test scenarios under strict C11."""
        self._compile_and_run_owner_tests()

    def test_compile_and_run_sx1276_owner_unit_tests_ndebug(self):
        """Verify all 15 C unit test scenarios compile and pass with -DNDEBUG (C-010)."""
        self._compile_and_run_owner_tests(extra_cflags=("-DNDEBUG",))


if __name__ == "__main__":
    unittest.main()
