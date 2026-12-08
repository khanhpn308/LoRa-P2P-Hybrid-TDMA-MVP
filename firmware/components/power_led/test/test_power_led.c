/**
 * @file test_power_led.c
 * @brief Host unit tests for firmware/components/power_led/src/power_led.c.
 *
 * Authority: Issue #558, C Coding Standard v2 (CPL-008, ERR-001, ERR-003, QA-004).
 */

#include "power_led.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* =========================================================================
 * Deterministic Host GPIO Mocks
 * ========================================================================= */

static esp_err_t s_mock_gpio_config_ret = ESP_OK;
static esp_err_t s_mock_gpio_set_level_ret = ESP_OK;
static int s_mock_gpio_set_level_fail_on_call = 0; /* 1-based call index, 0 = disabled */
static int s_mock_gpio_config_calls = 0;
static int s_mock_gpio_set_level_calls = 0;
static gpio_config_t s_mock_last_config;
static int s_mock_gpio_levels[40];
static gpio_num_t s_mock_last_set_pin = GPIO_NUM_NC;
static uint32_t s_mock_last_set_level = 0U;

static void reset_mocks(void)
{
    s_mock_gpio_config_ret = ESP_OK;
    s_mock_gpio_set_level_ret = ESP_OK;
    s_mock_gpio_set_level_fail_on_call = 0;
    s_mock_gpio_config_calls = 0;
    s_mock_gpio_set_level_calls = 0;
    (void)memset(&s_mock_last_config, 0, sizeof(s_mock_last_config));
    for (size_t i = 0U; i < 40U; i++) {
        s_mock_gpio_levels[i] = -1;
    }
    s_mock_last_set_pin = GPIO_NUM_NC;
    s_mock_last_set_level = 0U;
}

esp_err_t gpio_config(const gpio_config_t *pGPIOConfig)
{
    s_mock_gpio_config_calls++;
    if (s_mock_gpio_config_ret != ESP_OK) {
        return s_mock_gpio_config_ret;
    }
    if (pGPIOConfig == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    s_mock_last_config = *pGPIOConfig;
    return ESP_OK;
}

esp_err_t gpio_set_level(gpio_num_t gpio_num, uint32_t level)
{
    s_mock_gpio_set_level_calls++;
    if ((s_mock_gpio_set_level_fail_on_call > 0) &&
        (s_mock_gpio_set_level_calls == s_mock_gpio_set_level_fail_on_call)) {
        return s_mock_gpio_set_level_ret;
    }
    if ((s_mock_gpio_set_level_fail_on_call == 0) &&
        (s_mock_gpio_set_level_ret != ESP_OK)) {
        return s_mock_gpio_set_level_ret;
    }
    if ((gpio_num >= GPIO_NUM_0) && (gpio_num < GPIO_NUM_MAX)) {
        s_mock_gpio_levels[(int)gpio_num] = (int)level;
    }
    s_mock_last_set_pin = gpio_num;
    s_mock_last_set_level = level;
    return ESP_OK;
}

/* =========================================================================
 * Minimal Test Assertions
 * ========================================================================= */

#define ASSERT_TRUE(cond) do { \
    if (!(cond)) { \
        fprintf(stderr, "\nAssertion failed: %s at %s:%d\n", #cond, __FILE__, __LINE__); \
        return -1; \
    } \
} while (0)

#define ASSERT_EQUAL_INT(expected, actual) do { \
    if ((int)(expected) != (int)(actual)) { \
        fprintf(stderr, "\nAssertion failed: %s == %s (expected %d, got %d) at %s:%d\n", \
                #expected, #actual, (int)(expected), (int)(actual), __FILE__, __LINE__); \
        return -1; \
    } \
} while (0)

static power_led_config_t make_valid_cfg(gpio_num_t pin, int active_level, bool allow_strapping)
{
    power_led_config_t cfg;
    (void)power_led_get_default_config(&cfg);
    cfg.enabled = true;
    cfg.gpio_num = pin;
    cfg.active_level = active_level;
    cfg.allow_strapping_gpio = allow_strapping;
    return cfg;
}

/* =========================================================================
 * Test Cases
 * ========================================================================= */

static int test_get_default_config(void)
{
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, power_led_get_default_config(NULL));

    power_led_config_t cfg;
    (void)memset(&cfg, 0xA5, sizeof(cfg));
    ASSERT_EQUAL_INT(ESP_OK, power_led_get_default_config(&cfg));

#if defined(TEST_EXPECT_DISABLED_KCONFIG) && TEST_EXPECT_DISABLED_KCONFIG
    ASSERT_TRUE(!cfg.enabled);
    ASSERT_EQUAL_INT(GPIO_NUM_12, cfg.gpio_num);
    ASSERT_EQUAL_INT(1, cfg.active_level);
    ASSERT_TRUE(!cfg.allow_strapping_gpio);
#else
    ASSERT_TRUE(cfg.enabled);
    ASSERT_EQUAL_INT(GPIO_NUM_12, cfg.gpio_num);
    ASSERT_EQUAL_INT(1, cfg.active_level);
    ASSERT_TRUE(cfg.allow_strapping_gpio);
#endif
    ASSERT_EQUAL_INT(0, (int)cfg.excluded_pin_count);
    for (size_t i = 0U; i < POWER_LED_MAX_EXCLUDED_PINS; i++) {
        ASSERT_EQUAL_INT(GPIO_NUM_NC, cfg.excluded_pins[i]);
    }
    return 0;
}

static int test_disabled_noop_mode(void)
{
    reset_mocks();
    power_led_config_t cfg = make_valid_cfg(GPIO_NUM_26, 99, false);
    cfg.enabled = false;

    ASSERT_EQUAL_INT(ESP_OK, power_led_init(&cfg));
    ASSERT_EQUAL_INT(ESP_OK, power_led_on());
    ASSERT_EQUAL_INT(ESP_OK, power_led_off());
    ASSERT_EQUAL_INT(0, s_mock_gpio_config_calls);
    ASSERT_EQUAL_INT(0, s_mock_gpio_set_level_calls);
    return 0;
}

static int test_invalid_args_and_uninitialized_state(void)
{
    reset_mocks();

    /* Ensure state starts uninitialized after a failed init */
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, power_led_init(NULL));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_on());
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_off());
    ASSERT_EQUAL_INT(0, s_mock_gpio_config_calls);
    ASSERT_EQUAL_INT(0, s_mock_gpio_set_level_calls);

    /* Invalid active_level */
    power_led_config_t bad_level_neg = make_valid_cfg(GPIO_NUM_13, -1, false);
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, power_led_init(&bad_level_neg));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_on());

    power_led_config_t bad_level_two = make_valid_cfg(GPIO_NUM_13, 2, false);
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, power_led_init(&bad_level_two));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_off());

    /* Invalid excluded_pin_count */
    power_led_config_t bad_count = make_valid_cfg(GPIO_NUM_13, 1, false);
    bad_count.excluded_pin_count = POWER_LED_MAX_EXCLUDED_PINS + 1U;
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, power_led_init(&bad_count));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_on());

    ASSERT_EQUAL_INT(0, s_mock_gpio_config_calls);
    ASSERT_EQUAL_INT(0, s_mock_gpio_set_level_calls);
    return 0;
}

static int test_rejects_prohibited_pins(void)
{
    static const gpio_num_t prohibited_pins[] = {
        /* Invalid / non-output GPIOs */
        GPIO_NUM_NC, GPIO_NUM_20, GPIO_NUM_24, GPIO_NUM_28,
        GPIO_NUM_29, GPIO_NUM_30, GPIO_NUM_31, GPIO_NUM_MAX,
        /* Input-only GPIOs 34..39 */
        GPIO_NUM_34, GPIO_NUM_35, GPIO_NUM_36, GPIO_NUM_37, GPIO_NUM_38, GPIO_NUM_39,
        /* SPI Flash GPIOs 6..11 */
        GPIO_NUM_6, GPIO_NUM_7, GPIO_NUM_8, GPIO_NUM_9, GPIO_NUM_10, GPIO_NUM_11,
        /* UART0 GPIOs 1, 3 */
        GPIO_NUM_1, GPIO_NUM_3,
        /* SX1276 HW-001 radio GPIOs 5, 18, 19, 23, 26, 27 */
        GPIO_NUM_5, GPIO_NUM_18, GPIO_NUM_19, GPIO_NUM_23, GPIO_NUM_26, GPIO_NUM_27,
        /* Strictly prohibited strapping GPIOs 0, 2, 15 (even with allow_strapping_gpio=true) */
        GPIO_NUM_0, GPIO_NUM_2, GPIO_NUM_15
    };

    reset_mocks();
    for (size_t i = 0U; i < (sizeof(prohibited_pins) / sizeof(prohibited_pins[0])); i++) {
        power_led_config_t cfg = make_valid_cfg(prohibited_pins[i], 1, true);
        ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, power_led_init(&cfg));
        ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_on());
    }
    ASSERT_EQUAL_INT(0, s_mock_gpio_config_calls);
    ASSERT_EQUAL_INT(0, s_mock_gpio_set_level_calls);
    return 0;
}

static int test_rejects_caller_excluded_pins(void)
{
    static const gpio_num_t app_excluded[] = {
        GPIO_NUM_4,  /* Sensor Node Button */
        GPIO_NUM_21, /* OLED SDA */
        GPIO_NUM_22, /* OLED SCL */
        GPIO_NUM_25  /* Node Event ACK LED */
    };

    reset_mocks();
    for (size_t i = 0U; i < (sizeof(app_excluded) / sizeof(app_excluded[0])); i++) {
        power_led_config_t cfg = make_valid_cfg(app_excluded[i], 1, true);
        cfg.excluded_pins[0] = GPIO_NUM_4;
        cfg.excluded_pins[1] = GPIO_NUM_21;
        cfg.excluded_pins[2] = GPIO_NUM_22;
        cfg.excluded_pins[3] = GPIO_NUM_25;
        cfg.excluded_pin_count = 4U;

        ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, power_led_init(&cfg));
        ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_on());
    }
    ASSERT_EQUAL_INT(0, s_mock_gpio_config_calls);
    ASSERT_EQUAL_INT(0, s_mock_gpio_set_level_calls);

    /* Ensure GPIO 12 is still accepted when excluded_pins has Button/OLED/ACK + GPIO_NUM_NC */
    power_led_config_t ok_cfg = make_valid_cfg(GPIO_NUM_12, 1, true);
    ok_cfg.excluded_pins[0] = GPIO_NUM_4;
    ok_cfg.excluded_pins[1] = GPIO_NUM_21;
    ok_cfg.excluded_pins[2] = GPIO_NUM_22;
    ok_cfg.excluded_pins[3] = GPIO_NUM_25;
    ok_cfg.excluded_pin_count = 4U;
    ASSERT_EQUAL_INT(ESP_OK, power_led_init(&ok_cfg));
    ASSERT_EQUAL_INT(1, s_mock_gpio_config_calls);
    return 0;
}

static int test_strapping_gpio12_gating(void)
{
    reset_mocks();

    /* Rejected when allow_strapping_gpio == false */
    power_led_config_t disallowed = make_valid_cfg(GPIO_NUM_12, 1, false);
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, power_led_init(&disallowed));
    ASSERT_EQUAL_INT(0, s_mock_gpio_config_calls);

    /* Accepted when allow_strapping_gpio == true */
    power_led_config_t allowed = make_valid_cfg(GPIO_NUM_12, 1, true);
    ASSERT_EQUAL_INT(ESP_OK, power_led_init(&allowed));
    ASSERT_EQUAL_INT(1, s_mock_gpio_config_calls);
    ASSERT_TRUE(s_mock_last_config.pin_bit_mask == (1ULL << GPIO_NUM_12));
    ASSERT_EQUAL_INT(0, s_mock_gpio_levels[GPIO_NUM_12]); /* Starts OFF */
    return 0;
}

static int test_active_high_and_active_low_levels(void)
{
    /* Active-High (active_level = 1) */
    reset_mocks();
    power_led_config_t ah_cfg = make_valid_cfg(GPIO_NUM_12, 1, true);
    ASSERT_EQUAL_INT(ESP_OK, power_led_init(&ah_cfg));
    ASSERT_EQUAL_INT(GPIO_MODE_OUTPUT, s_mock_last_config.mode);
    ASSERT_EQUAL_INT(GPIO_PULLUP_DISABLE, s_mock_last_config.pull_up_en);
    ASSERT_EQUAL_INT(GPIO_PULLDOWN_ENABLE, s_mock_last_config.pull_down_en);
    ASSERT_EQUAL_INT(GPIO_INTR_DISABLE, s_mock_last_config.intr_type);
    ASSERT_EQUAL_INT(0, s_mock_gpio_levels[GPIO_NUM_12]); /* Initial OFF = 0 */

    ASSERT_EQUAL_INT(ESP_OK, power_led_on());
    ASSERT_EQUAL_INT(1, s_mock_gpio_levels[GPIO_NUM_12]); /* ON = 1 */

    ASSERT_EQUAL_INT(ESP_OK, power_led_off());
    ASSERT_EQUAL_INT(0, s_mock_gpio_levels[GPIO_NUM_12]); /* OFF = 0 */

    /* Active-Low (active_level = 0) */
    reset_mocks();
    power_led_config_t al_cfg = make_valid_cfg(GPIO_NUM_13, 0, false);
    ASSERT_EQUAL_INT(ESP_OK, power_led_init(&al_cfg));
    ASSERT_EQUAL_INT(GPIO_MODE_OUTPUT, s_mock_last_config.mode);
    ASSERT_EQUAL_INT(GPIO_PULLUP_DISABLE, s_mock_last_config.pull_up_en);
    ASSERT_EQUAL_INT(GPIO_PULLDOWN_DISABLE, s_mock_last_config.pull_down_en);
    ASSERT_EQUAL_INT(1, s_mock_gpio_levels[GPIO_NUM_13]); /* Initial OFF = 1 */

    ASSERT_EQUAL_INT(ESP_OK, power_led_on());
    ASSERT_EQUAL_INT(0, s_mock_gpio_levels[GPIO_NUM_13]); /* ON = 0 */

    ASSERT_EQUAL_INT(ESP_OK, power_led_off());
    ASSERT_EQUAL_INT(1, s_mock_gpio_levels[GPIO_NUM_13]); /* OFF = 1 */
    return 0;
}

static int test_error_propagation_and_stale_state_reset(void)
{
    /* First perform a valid init so s_state has an active GPIO */
    reset_mocks();
    power_led_config_t valid = make_valid_cfg(GPIO_NUM_12, 1, true);
    ASSERT_EQUAL_INT(ESP_OK, power_led_init(&valid));
    ASSERT_EQUAL_INT(ESP_OK, power_led_on());

    /* Failed re-init due to gpio_config() failure must clear stale state */
    reset_mocks();
    s_mock_gpio_config_ret = ESP_ERR_INVALID_STATE;
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_init(&valid));
    ASSERT_EQUAL_INT(0, s_mock_gpio_set_level_calls);
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_on());
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_off());

    /* Failed init due to initial gpio_set_level() failure must NOT mark initialized */
    reset_mocks();
    s_mock_gpio_set_level_ret = ESP_FAIL;
    s_mock_gpio_set_level_fail_on_call = 1;
    ASSERT_EQUAL_INT(ESP_FAIL, power_led_init(&valid));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, power_led_on());

    /* Runtime gpio_set_level() error during on/off must propagate */
    reset_mocks();
    ASSERT_EQUAL_INT(ESP_OK, power_led_init(&valid));
    s_mock_gpio_set_level_ret = ESP_FAIL;
    s_mock_gpio_set_level_fail_on_call = 0;
    ASSERT_EQUAL_INT(ESP_FAIL, power_led_on());
    ASSERT_EQUAL_INT(ESP_FAIL, power_led_off());
    return 0;
}

#define TEST_RUN(name) do { \
    printf("Running %s ... ", #name); \
    if (name() == 0) { \
        printf("PASSED\n"); \
    } else { \
        printf("FAILED\n"); \
        failures++; \
    } \
} while (0)

int main(void)
{
    int failures = 0;
    printf("=== Running Power Indicator LED Unit Tests ===\n");

    TEST_RUN(test_get_default_config);
    TEST_RUN(test_disabled_noop_mode);
    TEST_RUN(test_invalid_args_and_uninitialized_state);
    TEST_RUN(test_rejects_prohibited_pins);
    TEST_RUN(test_rejects_caller_excluded_pins);
    TEST_RUN(test_strapping_gpio12_gating);
    TEST_RUN(test_active_high_and_active_low_levels);
    TEST_RUN(test_error_propagation_and_stale_state_reset);

    printf("\nTest summary: %s (%d failures)\n", failures == 0 ? "ALL PASSED" : "FAILED", failures);
    return failures;
}
