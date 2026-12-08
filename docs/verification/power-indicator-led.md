# Shared Power / Awake Indicator LED Verification

- **Document ID:** `VERIFY-ISSUE-558-POWER-INDICATOR-LED`
- **Issue Reference:** [#558: Power/Awake Indicator LED on Sensor Node & Gateway Master](https://github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/issues/558)
- **Verification Status:**
  - `CODE_WRITTEN`: `YES` (Branch `feature/558-power-indicator-led`, base SHA `b7aa5f9c17569a915ba0057bf455b32a3aa9313d`)
  - `UNIT_TEST_VERIFIED (Host C11)`: `PASS` (`test_power_led.c` 8/8 cases passed; `test_node_ui.c` regression 8/8 cases passed)
  - `BUILD_VERIFIED (ESP-IDF v6.1)`: `PASS` (Disposable-copy Docker `espressif/idf:v6.1` `sha256:81893c71bb5e570088901f21def8684c25cd2a9020281bd01b843a7655edb18c` — `gateway_master` and `sensor_node` built cleanly with 0 warnings/errors across default Active-High GPIO 12, disabled `POWER_LED_ENABLE=n` + `NODE_TEST_MODE=y`, and Active-Low GPIO 13)
  - `AUDIT_PASS`: `NOT_VERIFIED` (pending Fresh Independent Audit)
  - `SIMULATION_VERIFIED`: `NOT_VERIFIED`
  - `HIL_VERIFIED`: `NOT_VERIFIED` (pending physical PCB / oscilloscope verification)
  - `RF_VERIFIED`: `NOT_VERIFIED`
  - `HUMAN_SECURITY_REVIEW`: `PENDING` (`GOV-004`, `RAD-007` — GPIO/strapping pin map review)
- **Component Targets:**
  - `firmware/components/power_led/` (shared driver)
  - `firmware/sensor_node/components/node_app/`
  - `firmware/gateway_master/components/gateway_app/`
- **ESP-IDF Target:** `ESP-IDF v6.1`
- **Target Silicon:** `ESP32-WROOM-32E + Semtech SX1276` (HW-001 Pure CAD CSMA/CA MAC)

---

## 1. Objective and Architectural Scope

This change introduces a shared, Kconfig-configurable **Power / Awake Indicator LED** component (`firmware/components/power_led/`) consumed by both `sensor_node` (`node_app`) and `gateway_master` (`gateway_app`):

- **Gateway Master (`gateway_master`):** Initializes and turns **ON** the indicator LED at the start of `gateway_app_init()`, immediately after the startup log banner and before NVS, Wi-Fi, MQTT, or SX1276 initialization. Because the Gateway Master operates 24/7 in Continuous RX mode, the LED remains continuously **ON** whenever firmware is running.
- **Sensor Node (`sensor_node`):** Initializes and turns **ON** the indicator LED at the start of `node_app_run()`, immediately after `s_boot_count++` and the startup log banner, before NVS, FIFO, join, button, or SX1276 initialization. Every `esp_deep_sleep_start()` transition in `node_app.c` routes through `node_enter_deep_sleep()`, which turns the indicator LED **OFF** before entering Deep-Sleep.

### Crucial Boundaries & Invariants
1. **Non-Fatal Lifecycle:** Any `power_led` configuration, pin-validation, or GPIO error logs a warning (`ESP_LOGW` / `ESP_LOGE`) and never blocks Gateway boot, Sensor Node RF/join execution, or Sensor Node Deep-Sleep entry.
2. **No Radio / SPI / ISR Coupling:** `power_led` depends only on `esp_driver_gpio` and `log`, uses no `CONFIG_NODE_*` or `CONFIG_GATEWAY_*` macros, allocates zero heap memory, and runs only in task context during app startup/sleep transitions.
3. **Deterministic Initial OFF State:** `power_led_init()` resets internal state at entry (preventing stale active pins after a failed re-init), configures `GPIO_MODE_OUTPUT`, and explicitly drives the OFF logic level before marking itself initialized.
4. **Disabled No-Op Mode:** When `CONFIG_POWER_LED_ENABLE=n` (or `cfg->enabled == false`), `power_led_init()`, `power_led_on()`, and `power_led_off()` return `ESP_OK` without configuring or driving any GPIO.

---

## 2. Hardware Constraints & Pin Safety (`HW-001` / `RAD-007`)

### 2.1 Default Candidate: GPIO 12 (`MTDI` — Owner Option A)
- **Status:** `PROPOSED / HIL_NOT_VERIFIED` (Owner Option A default in Kconfig; physical PCB continuity and boot-strapping behavior require hardware owner review and HIL verification).
- **CRITICAL HARDWARE WARNING (`GPIO 12 / MTDI` & `VDD_SDIO`):**
  - On `ESP32-WROOM-32E`, `GPIO 12` (`MTDI`) is sampled at reset/boot to select the internal flash LDO voltage (`VDD_SDIO`):
    - **LOW (0 V) at boot** -> `3.3 V` `VDD_SDIO` (required for standard 3.3 V SPI flash).
    - **HIGH (3.3 V) at boot** -> `1.8 V` `VDD_SDIO` (**causes boot failure / SPI flash failure on 3.3 V modules**).
  - Therefore, **Active-High (`CONFIG_POWER_LED_ACTIVE_LEVEL=1`)** wiring to `GND` with internal pull-down enabled (`GPIO_PULLDOWN_ENABLE`) and **zero external pull-up to 3.3 V** is strongly recommended when using `GPIO 12`.
  - **Active-Low (`CONFIG_POWER_LED_ACTIVE_LEVEL=0`) Warning:** Wiring an LED anode to `3.3 V` and cathode to `GPIO 12` pulls `GPIO 12` toward `3.3 V` at boot and **can latch `VDD_SDIO = 1.8 V` and prevent booting**. Do not use Active-Low external pull-up wiring on `GPIO 12` unless external hardware explicitly isolates/holds `MTDI` LOW during strapping.

### 2.2 Electrical Wiring Diagrams

**Recommended Active-High Wiring (`CONFIG_POWER_LED_ACTIVE_LEVEL=1`, safe with GPIO 12):**
```
  ESP32 GPIO 12 ────[ 330 Ω - 1 kΩ ]────( Anode >| Cathode )──── GND (Common)
```
- Logic `1` (HIGH) = LED ON; Logic `0` (LOW) = LED OFF.
- Internal pull-down (`GPIO_PULLDOWN_ENABLE`) is enabled in `power_led_init()` when `active_level == 1`, keeping `GPIO 12` pulled toward GND when not actively driven HIGH.
- Current is limited to ~2–5 mA (within ESP32 GPIO drive limits). A series current-limiting resistor is mandatory.

**Alternative Active-Low Wiring (`CONFIG_POWER_LED_ACTIVE_LEVEL=0`, NOT recommended on GPIO 12):**
```
  3.3 V ────[ 330 Ω - 1 kΩ ]────( Anode >| Cathode )──── ESP32 GPIO (e.g. non-strapping GPIO 13/14)
```
- Logic `0` (LOW) = LED ON; Logic `1` (HIGH) = LED OFF.
- Internal pull-down is disabled (`GPIO_PULLDOWN_DISABLE`) when `active_level == 0`.

### 2.3 Prohibited & Excluded Pin Validation
`power_led_init()` rejects (`ESP_ERR_INVALID_ARG`, without touching GPIO):
- **Invalid / Non-Output ESP32 GPIOs:** `< 0`, `> 33`, and non-existent/unbonded pins (`20, 24, 28, 29, 30, 31`).
- **Input-Only Pins (GPI):** `GPIO 34..39`.
- **SPI Flash Pins:** `GPIO 6..11`.
- **UART0 Console Pins:** `GPIO 1` (TX), `GPIO 3` (RX).
- **SX1276 HW-001 Radio Pins:** `GPIO 5` (SCK), `GPIO 18` (CS), `GPIO 19` (MISO), `GPIO 23` (RST), `GPIO 26` (DIO0), `GPIO 27` (MOSI).
- **Strictly Prohibited Strapping Pins:** `GPIO 0`, `GPIO 2`, `GPIO 15` (always rejected, even when `allow_strapping_gpio == true`).
- **Strapping Pin `GPIO 12` (`MTDI`):** Rejected when `allow_strapping_gpio == false`; allowed with `ESP_LOGW` hardware warning when `allow_strapping_gpio == true`.
- **Caller-Supplied App Exclusions (`excluded_pins[]`):**
  - `node_app` supplies `CONFIG_NODE_BUTTON_GPIO` (default `4`), `CONFIG_OLED_SSD1306_I2C_SDA_GPIO` (default `21`) and `CONFIG_OLED_SSD1306_I2C_SCL_GPIO` (default `22`) when `CONFIG_OLED_SSD1306_ENABLE` is enabled, and `CONFIG_NODE_ACK_LED_GPIO` (default `25`) when `CONFIG_NODE_ACK_LED_ENABLE` is enabled.

---

## 3. Configuration & Kconfig Interface

Defined in `firmware/components/power_led/Kconfig` under `menu "Power Indicator LED Configuration"`:

| Kconfig Symbol | Type | Default | Range | Description |
|---|---|---|---|---|
| `CONFIG_POWER_LED_ENABLE` | `bool` | `y` | `y/n` | Enables Power/Awake indicator LED driver. When `n`, APIs are safe no-ops returning `ESP_OK`. |
| `CONFIG_POWER_LED_GPIO` | `int` | `12` | `0..33` | Output GPIO pin (`depends on POWER_LED_ENABLE`). Default GPIO 12 (Owner Option A). |
| `CONFIG_POWER_LED_ACTIVE_LEVEL` | `int` | `1` | `0..1` | `1` = Active-High (HIGH=ON, LOW=OFF), `0` = Active-Low (LOW=ON, HIGH=OFF). |
| `CONFIG_POWER_LED_ALLOW_STRAPPING_GPIO` | `bool` | `y` | `y/n` | Permits Owner-approved `GPIO 12` (`MTDI`) only; `0, 2, 15` stay rejected. |

---

## 4. Verification & Test Evidence

### 4.1 Host Unit Tests (`test_power_led.c` via `test_power_led.py`)
- **Commit / Base SHA:** `b7aa5f9c17569a915ba0057bf455b32a3aa9313d` (candidate for Issue #558)
- **Compiler:** `gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0` (`-Wall -Wextra -Werror -Wundef -pedantic -std=c11`)
- **Command:**
  ```bash
  python3 -m unittest discover -s firmware/components/power_led/test -v
  ```
- **Observed Output:**
  - `test_power_led_default_enabled_kconfig`: `OK` (`ALL PASSED (0 failures)`, 8/8 C test cases)
  - `test_power_led_disabled_kconfig`: `OK` (`ALL PASSED (0 failures)`, 8/8 C test cases with `CONFIG_POWER_LED_ENABLE` disabled)
  - Covered C test cases: `test_get_default_config`, `test_disabled_noop_mode`, `test_invalid_args_and_uninitialized_state`, `test_rejects_prohibited_pins`, `test_rejects_caller_excluded_pins`, `test_strapping_gpio12_gating`, `test_active_high_and_active_low_levels`, `test_error_propagation_and_stale_state_reset`.

### 4.2 Regression & Repository Host Checks
- **`test_node_ui.c` (Host C11 regression):**
  `gcc -Wall -Wextra -Werror -pedantic -std=c11 -I tests/unit/mock_esp firmware/sensor_node/components/node_ui/test/test_node_ui.c -o /tmp/test_node_ui && /tmp/test_node_ui` -> `ALL PASSED (0 failures)` (8/8 cases).
- **`verify_structure.py` & `dependency_checks.py --domain firmware` & `tests/unit`:** `PASS` via Host `check.py`.

### 4.3 ESP-IDF v6.1 Firmware Builds (`sensor_node` & `gateway_master`)
Executed in disposable isolated copy (`/tmp/idf-build-558`) using `docker run --rm --network=none --cap-drop=ALL ... espressif/idf:v6.1` (`sha256:81893c71bb5e570088901f21def8684c25cd2a9020281bd01b843a7655edb18c`, `ESP-IDF v6.1`, `esptool v5.3.1`):
1. **Default Configuration (`CONFIG_POWER_LED_ENABLE=y`, `CONFIG_POWER_LED_GPIO=12`, `CONFIG_POWER_LED_ACTIVE_LEVEL=1`, `CONFIG_POWER_LED_ALLOW_STRAPPING_GPIO=y`):**
   - `gateway_master`: `idf.py build` exit `0` (0 warnings/errors in `power_led.c` / `gateway_app.c`; `sdkconfig.h` verified).
   - `sensor_node`: `idf.py build` exit `0` (`sensor_node.bin` `0x565d0` bytes, 66% free; 0 warnings/errors in `power_led.c` / `node_app.c`; `sdkconfig.h` verified).
2. **Disabled + Lab Test Mode (`# CONFIG_POWER_LED_ENABLE is not set`, `CONFIG_NODE_TEST_MODE=y`):**
   - `gateway_master`: `idf.py build` exit `0` (`CONFIG_POWER_LED_ENABLE` absent in `sdkconfig.h`).
   - `sensor_node`: `idf.py build` exit `0` (`sensor_node.bin` `0x56b60` bytes; `CONFIG_POWER_LED_ENABLE` absent and `CONFIG_NODE_TEST_MODE 1` verified in `sdkconfig.h`).
3. **Alternate Active-Low Configuration (`CONFIG_POWER_LED_ENABLE=y`, `CONFIG_POWER_LED_GPIO=13`, `CONFIG_POWER_LED_ACTIVE_LEVEL=0`, `# CONFIG_POWER_LED_ALLOW_STRAPPING_GPIO is not set`):**
   - `gateway_master`: `idf.py build` exit `0` (`sdkconfig.h` verified).
   - `sensor_node`: `idf.py build` exit `0` (`sensor_node.bin` `0x565d0` bytes; `sdkconfig.h` verified).

---

## 5. Hardware Bench / HIL Verification Notice

- **Physical GPIO 12 (`MTDI`) Boot & Illumination Check:** `NOT_VERIFIED` — requires physical ESP32-WROOM-32E + SX1276 PCB test verifying:
  1. Cold boot and reset succeed reliably with the LED circuit attached to GPIO 12 (`VDD_SDIO` remains 3.3 V).
  2. Sensor Node LED stays ON while awake and turns OFF cleanly during Deep-Sleep without excessive leakage current.
  3. Gateway Master LED turns ON at boot and remains ON continuously in 24/7 RX mode.
- **Human Owner Sign-Off (`GOV-004`, `RAD-007`):** `PENDING` before merge.
