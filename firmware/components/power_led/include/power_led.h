/*
 * SPDX-License-Identifier: MIT
 *
 * Shared Power/Awake Indicator LED Driver Header for ESP32 / ESP-IDF v6.1.
 * Authority: Issue #558, C Coding Standard v2 (CPL-002, CPL-005, C-004, C-005).
 */

#ifndef POWER_LED_H
#define POWER_LED_H

#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"
#include "driver/gpio.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Maximum number of caller-supplied excluded GPIO pins checked during init.
 */
#define POWER_LED_MAX_EXCLUDED_PINS 8U

/**
 * @brief Configuration for the Power/Awake indicator LED driver.
 *
 * Ownership & Lifetime: Caller owns this struct for the duration of
 * power_led_get_default_config() / power_led_init(); the driver copies scalar
 * configuration fields into static internal state and does not retain pointers.
 */
typedef struct {
    bool enabled;                                      /*!< true = drive GPIO; false = safe no-op returning ESP_OK */
    gpio_num_t gpio_num;                               /*!< Output GPIO number (valid 0..33; default GPIO 12) */
    int active_level;                                  /*!< 1 = Active-High (HIGH=ON), 0 = Active-Low (LOW=ON) */
    bool allow_strapping_gpio;                         /*!< true permits Owner-approved GPIO 12 (MTDI) only */
    gpio_num_t excluded_pins[POWER_LED_MAX_EXCLUDED_PINS]; /*!< App-specific pins to reject (unused slots GPIO_NUM_NC) */
    size_t excluded_pin_count;                         /*!< Number of valid entries in excluded_pins (0..8) */
} power_led_config_t;

/**
 * @brief Populate configuration with Kconfig menuconfig defaults.
 *
 * Initializes excluded_pins[] to GPIO_NUM_NC and excluded_pin_count to 0.
 * When CONFIG_POWER_LED_ENABLE is disabled, sets enabled = false with safe defaults.
 *
 * Execution Context: FreeRTOS task context (non-blocking, no GPIO access).
 *
 * @param[out] out_cfg Caller-provided configuration structure to populate.
 * @return ESP_OK on success, ESP_ERR_INVALID_ARG if out_cfg is NULL.
 */
esp_err_t power_led_get_default_config(power_led_config_t *out_cfg);

/**
 * @brief Validate pin safety and configure Power/Awake indicator LED GPIO.
 *
 * Resets internal driver state on entry so a failed re-init never leaves a stale
 * active GPIO. When cfg->enabled is false, transitions to disabled no-op mode and
 * returns ESP_OK without touching any GPIO. When enabled, enforces HW-001 / ESP32
 * pin exclusions, configures GPIO output mode, and drives the deterministic OFF level.
 *
 * Execution Context: FreeRTOS task context only; single-owner app lifecycle;
 * MUST NOT be called from ISR.
 *
 * @param[in] cfg Pointer to caller configuration.
 * @return ESP_OK on success, ESP_ERR_INVALID_ARG on invalid config/prohibited pin,
 *         or propagated ESP-IDF GPIO driver error.
 */
esp_err_t power_led_init(const power_led_config_t *cfg);

/**
 * @brief Drive the Power/Awake indicator LED to its configured ON state.
 *
 * Execution Context: FreeRTOS task context only; MUST NOT be called from ISR.
 *
 * @return ESP_OK on success or disabled no-op mode, ESP_ERR_INVALID_STATE if
 *         not initialized (or previous init failed), or propagated GPIO error.
 */
esp_err_t power_led_on(void);

/**
 * @brief Drive the Power/Awake indicator LED to its configured OFF state.
 *
 * Execution Context: FreeRTOS task context only; MUST NOT be called from ISR.
 *
 * @return ESP_OK on success or disabled no-op mode, ESP_ERR_INVALID_STATE if
 *         not initialized (or previous init failed), or propagated GPIO error.
 */
esp_err_t power_led_off(void);

#ifdef __cplusplus
}
#endif

#endif /* POWER_LED_H */
