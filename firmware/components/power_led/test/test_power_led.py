"""Host C11 unit test runner for firmware/components/power_led/."""
from __future__ import annotations

from pathlib import Path
import subprocess
import tempfile
import unittest

MOCK_GPIO_H = """\
#ifndef MOCK_DRIVER_GPIO_H
#define MOCK_DRIVER_GPIO_H

#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    GPIO_NUM_NC = -1,
    GPIO_NUM_0 = 0,
    GPIO_NUM_1 = 1,
    GPIO_NUM_2 = 2,
    GPIO_NUM_3 = 3,
    GPIO_NUM_4 = 4,
    GPIO_NUM_5 = 5,
    GPIO_NUM_6 = 6,
    GPIO_NUM_7 = 7,
    GPIO_NUM_8 = 8,
    GPIO_NUM_9 = 9,
    GPIO_NUM_10 = 10,
    GPIO_NUM_11 = 11,
    GPIO_NUM_12 = 12,
    GPIO_NUM_13 = 13,
    GPIO_NUM_14 = 14,
    GPIO_NUM_15 = 15,
    GPIO_NUM_16 = 16,
    GPIO_NUM_17 = 17,
    GPIO_NUM_18 = 18,
    GPIO_NUM_19 = 19,
    GPIO_NUM_20 = 20,
    GPIO_NUM_21 = 21,
    GPIO_NUM_22 = 22,
    GPIO_NUM_23 = 23,
    GPIO_NUM_24 = 24,
    GPIO_NUM_25 = 25,
    GPIO_NUM_26 = 26,
    GPIO_NUM_27 = 27,
    GPIO_NUM_28 = 28,
    GPIO_NUM_29 = 29,
    GPIO_NUM_30 = 30,
    GPIO_NUM_31 = 31,
    GPIO_NUM_32 = 32,
    GPIO_NUM_33 = 33,
    GPIO_NUM_34 = 34,
    GPIO_NUM_35 = 35,
    GPIO_NUM_36 = 36,
    GPIO_NUM_37 = 37,
    GPIO_NUM_38 = 38,
    GPIO_NUM_39 = 39,
    GPIO_NUM_MAX = 40
} gpio_num_t;

#define GPIO_IS_VALID_OUTPUT_GPIO(gpio_num) \\
    ((((int)(gpio_num) >= 0) && ((int)(gpio_num) <= 33)) && \\
     ((int)(gpio_num) != 20) && ((int)(gpio_num) != 24) && \\
     ((int)(gpio_num) != 28) && ((int)(gpio_num) != 29) && \\
     ((int)(gpio_num) != 30) && ((int)(gpio_num) != 31))

typedef enum {
    GPIO_MODE_DISABLE = 0,
    GPIO_MODE_INPUT = 1,
    GPIO_MODE_OUTPUT = 2,
    GPIO_MODE_OUTPUT_OD = 3,
    GPIO_MODE_INPUT_OUTPUT_OD = 4,
    GPIO_MODE_INPUT_OUTPUT = 5
} gpio_mode_t;

typedef enum {
    GPIO_PULLUP_DISABLE = 0x0,
    GPIO_PULLUP_ENABLE = 0x1
} gpio_pullup_t;

typedef enum {
    GPIO_PULLDOWN_DISABLE = 0x0,
    GPIO_PULLDOWN_ENABLE = 0x1
} gpio_pulldown_t;

typedef enum {
    GPIO_INTR_DISABLE = 0
} gpio_int_type_t;

typedef struct {
    uint64_t pin_bit_mask;
    gpio_mode_t mode;
    gpio_pullup_t pull_up_en;
    gpio_pulldown_t pull_down_en;
    gpio_int_type_t intr_type;
} gpio_config_t;

esp_err_t gpio_config(const gpio_config_t *pGPIOConfig);
esp_err_t gpio_set_level(gpio_num_t gpio_num, uint32_t level);

#ifdef __cplusplus
}
#endif

#endif
"""

SDKCONFIG_ENABLED_H = """\
#ifndef MOCK_SDKCONFIG_H
#define MOCK_SDKCONFIG_H
#define CONFIG_POWER_LED_ENABLE 1
#define CONFIG_POWER_LED_GPIO 12
#define CONFIG_POWER_LED_ACTIVE_LEVEL 1
#define CONFIG_POWER_LED_ALLOW_STRAPPING_GPIO 1
#endif
"""

SDKCONFIG_DISABLED_H = """\
#ifndef MOCK_SDKCONFIG_H
#define MOCK_SDKCONFIG_H
#endif
"""


class TestPowerLedHost(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.component_dir = Path(__file__).resolve().parents[1]
        cls.repo_root = cls.component_dir.parents[2]
        cls.inc_dir = cls.component_dir / "include"
        cls.src_c = cls.component_dir / "src" / "power_led.c"
        cls.test_c = cls.component_dir / "test" / "test_power_led.c"
        cls.mock_esp_dir = cls.repo_root / "tests" / "unit" / "mock_esp"

    def _run_c_suite(self, sdkconfig_text: str, extra_cflags: tuple[str, ...] = ()) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            mock_dir = tmp / "mock"
            (mock_dir / "driver").mkdir(parents=True, exist_ok=True)
            (mock_dir / "driver" / "gpio.h").write_text(MOCK_GPIO_H, encoding="utf-8")
            (mock_dir / "sdkconfig.h").write_text(sdkconfig_text, encoding="utf-8")

            bin_path = tmp / "test_power_led"
            cmd = [
                "gcc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-Wundef",
                "-pedantic",
                "-std=c11",
                *extra_cflags,
                f"-I{self.mock_esp_dir}",
                f"-I{mock_dir}",
                f"-I{self.inc_dir}",
                str(self.src_c),
                str(self.test_c),
                "-o",
                str(bin_path),
            ]
            comp = subprocess.run(cmd, capture_output=True, text=True, check=False)
            self.assertEqual(
                comp.returncode,
                0,
                f"Compilation failed:\nSTDOUT:\n{comp.stdout}\nSTDERR:\n{comp.stderr}",
            )
            run = subprocess.run([str(bin_path)], capture_output=True, text=True, check=False)
            self.assertEqual(
                run.returncode,
                0,
                f"Test execution failed:\nSTDOUT:\n{run.stdout}\nSTDERR:\n{run.stderr}",
            )
            self.assertIn("ALL PASSED (0 failures)", run.stdout)

    def test_power_led_default_enabled_kconfig(self) -> None:
        self._run_c_suite(SDKCONFIG_ENABLED_H)

    def test_power_led_disabled_kconfig(self) -> None:
        self._run_c_suite(SDKCONFIG_DISABLED_H, ("-DTEST_EXPECT_DISABLED_KCONFIG=1",))


if __name__ == "__main__":
    unittest.main()
