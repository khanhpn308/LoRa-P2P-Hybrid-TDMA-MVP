/*
 * SPDX-License-Identifier: MIT
 *
 * Shared Power/Awake Indicator LED Driver Implementation for ESP32 / ESP-IDF v6.1.
 * Authority: Issue #558, C Coding Standard v2 (CPL-002..005, C-001..015, ERR-001, ERR-003).
 */

#include "power_led.h"

#include <stdint.h>
#include "esp_log.h"
#include "sdkconfig.h"

static const char *TAG = "power_led";

typedef struct {
    bool initialized;
    bool disabled_noop;
    gpio_num_t gpio_num;
    int active_level;
} power_led_state_t;

static power_led_state_t s_state = {
    .initialized = false,
    .disabled_noop = false,
    .gpio_num = GPIO_NUM_NC,
    .active_level = 1,
};

static bool power_led_is_pin_prohibited(const power_led_config_t *cfg)
{
    gpio_num_t pin = cfg->gpio_num;

    if ((pin < (gpio_num_t)0) || !GPIO_IS_VALID_OUTPUT_GPIO(pin)) {
        return true;
    }

    /* Input-only pins on ESP32 (GPIO 34..39) */
    if ((pin >= GPIO_NUM_34) && (pin <= GPIO_NUM_39)) {
        return true;
    }

    /* SPI flash pins (GPIO 6..11) */
    if ((pin >= GPIO_NUM_6) && (pin <= GPIO_NUM_11)) {
        return true;
    }

    /* UART0 console pins: TX (GPIO 1), RX (GPIO 3) */
    if ((pin == GPIO_NUM_1) || (pin == GPIO_NUM_3)) {
        return true;
    }

    /* SX1276 HW-001 reserved radio pins: SCK(5), CS(18), MISO(19), RST(23), DIO0(26), MOSI(27) */
    if ((pin == GPIO_NUM_5) || (pin == GPIO_NUM_18) || (pin == GPIO_NUM_19) ||
        (pin == GPIO_NUM_23) || (pin == GPIO_NUM_26) || (pin == GPIO_NUM_27)) {
        return true;
    }

    /* Strapping pins GPIO 0, 2, 15 are unconditionally rejected */
    if ((pin == GPIO_NUM_0) || (pin == GPIO_NUM_2) || (pin == GPIO_NUM_15)) {
        return true;
    }

    /* Strapping pin GPIO 12 (MTDI) requires explicit opt-in flag */
    if ((pin == GPIO_NUM_12) && !cfg->allow_strapping_gpio) {
        return true;
    }

    /* Caller-supplied app exclusions (Button, OLED I2C, ACK LED, etc.) */
    for (size_t i = 0U; i < cfg->excluded_pin_count; i++) {
        gpio_num_t excl = cfg->excluded_pins[i];
        if ((excl >= (gpio_num_t)0) && (pin == excl)) {
            return true;
        }
    }

    return false;
}

static esp_err_t power_led_set_active(bool on)
{
    if (s_state.disabled_noop) {
        return ESP_OK;
    }
    if (!s_state.initialized) {
        return ESP_ERR_INVALID_STATE;
    }

    uint32_t level = on ? (uint32_t)s_state.active_level
                        : (uint32_t)((s_state.active_level == 1) ? 0 : 1);
    return gpio_set_level(s_state.gpio_num, level);
}

esp_err_t power_led_get_default_config(power_led_config_t *out_cfg)
{
    if (out_cfg == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

#ifdef CONFIG_POWER_LED_ENABLE
    out_cfg->enabled = (CONFIG_POWER_LED_ENABLE != 0);
#else
    out_cfg->enabled = false;
#endif

#ifdef CONFIG_POWER_LED_GPIO
    out_cfg->gpio_num = (gpio_num_t)CONFIG_POWER_LED_GPIO;
#else
    out_cfg->gpio_num = GPIO_NUM_12;
#endif

#ifdef CONFIG_POWER_LED_ACTIVE_LEVEL
    out_cfg->active_level = (int)CONFIG_POWER_LED_ACTIVE_LEVEL;
#else
    out_cfg->active_level = 1;
#endif

#ifdef CONFIG_POWER_LED_ALLOW_STRAPPING_GPIO
    out_cfg->allow_strapping_gpio = (CONFIG_POWER_LED_ALLOW_STRAPPING_GPIO != 0);
#else
    out_cfg->allow_strapping_gpio = false;
#endif

    for (size_t i = 0U; i < POWER_LED_MAX_EXCLUDED_PINS; i++) {
        out_cfg->excluded_pins[i] = GPIO_NUM_NC;
    }
    out_cfg->excluded_pin_count = 0U;

    return ESP_OK;
}

esp_err_t power_led_init(const power_led_config_t *cfg)
{
    /* Reset state at entry so failed re-init never leaves a stale active GPIO */
    s_state.initialized = false;
    s_state.disabled_noop = false;
    s_state.gpio_num = GPIO_NUM_NC;
    s_state.active_level = 1;

    if (cfg == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    if (!cfg->enabled) {
        s_state.disabled_noop = true;
        return ESP_OK;
    }

    if ((cfg->active_level != 0) && (cfg->active_level != 1)) {
        ESP_LOGE(TAG, "Invalid power LED active_level=%d (must be 0 or 1)", cfg->active_level);
        return ESP_ERR_INVALID_ARG;
    }

    if (cfg->excluded_pin_count > POWER_LED_MAX_EXCLUDED_PINS) {
        ESP_LOGE(TAG, "Invalid excluded_pin_count=%zu (max=%u)",
                 cfg->excluded_pin_count, (unsigned int)POWER_LED_MAX_EXCLUDED_PINS);
        return ESP_ERR_INVALID_ARG;
    }

    if (power_led_is_pin_prohibited(cfg)) {
        ESP_LOGE(TAG, "Power LED GPIO %d is prohibited, invalid, or excluded", (int)cfg->gpio_num);
        return ESP_ERR_INVALID_ARG;
    }

    if (cfg->gpio_num == GPIO_NUM_12) {
        ESP_LOGW(TAG, "Power LED using strapping GPIO 12 (MTDI): ensure NO external pull-up "
                      "to 3.3V (high at boot selects 1.8V VDD_SDIO and causes flash/boot failure)");
        if (cfg->active_level == 0) {
            ESP_LOGW(TAG, "CAUTION: Active-Low wiring on GPIO 12 (MTDI) risks pulling MTDI HIGH "
                          "during boot via LED anode pull-up to 3.3V!");
        }
    }

    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << (uint32_t)cfg->gpio_num),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = (cfg->active_level == 1) ? GPIO_PULLDOWN_ENABLE : GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };

    esp_err_t err = gpio_config(&io_conf);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Failed to configure power LED GPIO %d: %s",
                 (int)cfg->gpio_num, esp_err_to_name(err));
        return err;
    }

    uint32_t off_level = (cfg->active_level == 1) ? 0U : 1U;
    err = gpio_set_level(cfg->gpio_num, off_level);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Failed to drive initial OFF level on power LED GPIO %d: %s",
                 (int)cfg->gpio_num, esp_err_to_name(err));
        return err;
    }

    s_state.gpio_num = cfg->gpio_num;
    s_state.active_level = cfg->active_level;
    s_state.initialized = true;
    return ESP_OK;
}

esp_err_t power_led_on(void)
{
    return power_led_set_active(true);
}

esp_err_t power_led_off(void)
{
    return power_led_set_active(false);
}
