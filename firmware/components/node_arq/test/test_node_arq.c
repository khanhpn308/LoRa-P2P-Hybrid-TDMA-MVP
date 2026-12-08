/**
 * @file test_node_arq.c
 * @brief Host unit tests for Node Stop-and-Wait ARQ exponential random backoff and FIFO reset.
 *
 * Authority: Issue #316, Issue #554, C Coding Standard v2 (CPL-008, MAC-004, C-007, C-008).
 */

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

#include "esp_err.h"
#include "node_arq.h"

#define TEST_RUN(name) do { \
    printf("Running %s ... ", #name); \
    if (name() == 0) { \
        printf("PASSED\n"); \
    } else { \
        printf("FAILED\n"); \
        failures++; \
    } \
} while (0)

#define ASSERT_TRUE(cond) do { \
    if (!(cond)) { \
        fprintf(stderr, "\nAssertion failed: %s at %s:%d\n", #cond, __FILE__, __LINE__); \
        return -1; \
    } \
} while (0)

#define ASSERT_EQUAL_U32(expected, actual) do { \
    if ((uint32_t)(expected) != (uint32_t)(actual)) { \
        fprintf(stderr, "\nAssertion failed: %s == %s (expected %u, got %u) at %s:%d\n", \
                #expected, #actual, (uint32_t)(expected), (uint32_t)(actual), __FILE__, __LINE__); \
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

static uint32_t s_mock_random_val = 0U;
static esp_err_t s_mock_standby_err = ESP_OK;
static uint32_t s_mock_standby_calls = 0U;

uint32_t esp_random(void);
esp_err_t sx1276_standby(void);

uint32_t esp_random(void)
{
    return s_mock_random_val;
}

esp_err_t sx1276_standby(void)
{
    s_mock_standby_calls++;
    return s_mock_standby_err;
}

static int test_default_kconfig_fallback_constants(void)
{
    ASSERT_EQUAL_U32(3U, (uint32_t)NODE_ARQ_MAX_RETRIES);
    ASSERT_EQUAL_U32(200U, NODE_ARQ_BACKOFF_MIN_MS);
    ASSERT_EQUAL_U32(1600U, NODE_ARQ_BACKOFF_MAX_MS);
    return 0;
}

static int test_exponential_window_growth_and_shift_guards(void)
{
    /* Default MIN=200, MAX=1600 => max_span = 1400 */
    ASSERT_EQUAL_U32(200U, node_get_arq_backoff_window_ms(0U));
    ASSERT_EQUAL_U32(200U, node_get_arq_backoff_window_ms(1U));
    ASSERT_EQUAL_U32(400U, node_get_arq_backoff_window_ms(2U));
    ASSERT_EQUAL_U32(800U, node_get_arq_backoff_window_ms(3U));
    ASSERT_EQUAL_U32(1400U, node_get_arq_backoff_window_ms(4U));
    ASSERT_EQUAL_U32(1400U, node_get_arq_backoff_window_ms(5U));

    /* High retry indices (shift >= 31) must saturate cleanly without shift UB */
    ASSERT_EQUAL_U32(1400U, node_get_arq_backoff_window_ms(31U));
    ASSERT_EQUAL_U32(1400U, node_get_arq_backoff_window_ms(32U));
    ASSERT_EQUAL_U32(1400U, node_get_arq_backoff_window_ms(64U));
    ASSERT_EQUAL_U32(1400U, node_get_arq_backoff_window_ms(255U));

    return 0;
}

static int test_bounds_helper_degenerate_and_overflow_safety(void)
{
    /* max_ms <= min_ms returns min_ms */
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 200U, 1U, 12345U));
    ASSERT_EQUAL_U32(500U, node_calculate_arq_backoff_bounds_ms(500U, 200U, 3U, 99999U));
    ASSERT_EQUAL_U32(0U, node_calculate_arq_backoff_bounds_ms(0U, 0U, 1U, 42U));
    ASSERT_EQUAL_U32(0U, node_calculate_arq_backoff_bounds_ms(0U, 1000U, 5U, 42U));
    ASSERT_EQUAL_U32(0U, node_calculate_arq_backoff_bounds_ms(0U, 1000U, 40U, 42U));

    /* Exact deterministic span boundaries for 200..1600 ms */
    /* Retry 1: span = 200 => [200..400] */
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 1U, 0U));
    ASSERT_EQUAL_U32(400U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 1U, 200U));
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 1U, 201U));

    /* Retry 2: span = 400 => [200..600] */
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 2U, 0U));
    ASSERT_EQUAL_U32(600U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 2U, 400U));
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 2U, 401U));

    /* Retry 3: span = 800 => [200..1000] */
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 3U, 0U));
    ASSERT_EQUAL_U32(1000U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 3U, 800U));
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 3U, 801U));

    /* Retry 4: span clamped to 1400 => [200..1600] */
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 4U, 0U));
    ASSERT_EQUAL_U32(1600U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 4U, 1400U));
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 1600U, 4U, 1401U));

    /* Narrow ceiling where (max_ms - min_ms) < min_ms */
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 250U, 1U, 0U));
    ASSERT_EQUAL_U32(250U, node_calculate_arq_backoff_bounds_ms(200U, 250U, 1U, 50U));
    ASSERT_EQUAL_U32(200U, node_calculate_arq_backoff_bounds_ms(200U, 250U, 1U, 51U));

    /* Near-UINT32_MAX arithmetic overflow guard across shifts 0..254 */
    const uint32_t high_min = UINT32_MAX - 50U;
    const uint32_t high_max = UINT32_MAX;
    const uint8_t attempts[] = { 0U, 1U, 2U, 15U, 31U, 32U, 128U, 255U };
    for (size_t i = 0U; i < sizeof(attempts) / sizeof(attempts[0]); i++) {
        uint32_t low_res = node_calculate_arq_backoff_bounds_ms(high_min, high_max, attempts[i], 0U);
        uint32_t top_res = node_calculate_arq_backoff_bounds_ms(high_min, high_max, attempts[i], 50U);
        uint32_t max_rng_res = node_calculate_arq_backoff_bounds_ms(high_min, high_max, attempts[i], UINT32_MAX);
        ASSERT_EQUAL_U32(high_min, low_res);
        ASSERT_EQUAL_U32(high_max, top_res);
        ASSERT_TRUE(max_rng_res >= high_min && max_rng_res <= high_max);
    }

    /* Full 32-bit span (min_ms = 1, max_ms = UINT32_MAX => max_span = UINT32_MAX - 1) */
    uint32_t wide_res = node_calculate_arq_backoff_bounds_ms(1U, UINT32_MAX, 64U, UINT32_MAX - 1U);
    ASSERT_EQUAL_U32(UINT32_MAX, wide_res);

    return 0;
}

static int test_retry_and_backward_compat_wrappers(void)
{
    for (uint32_t r = 0U; r <= 2000U; r += 37U) {
        s_mock_random_val = r;
        uint32_t compat_ms = node_calculate_arq_backoff_ms();
        uint32_t retry1_ms = node_calculate_arq_backoff_retry_ms(1U);
        uint32_t retry2_ms = node_calculate_arq_backoff_retry_ms(2U);
        uint32_t retry3_ms = node_calculate_arq_backoff_retry_ms(3U);
        uint32_t retry4_ms = node_calculate_arq_backoff_retry_ms(4U);

        ASSERT_EQUAL_U32(retry1_ms, compat_ms);
        ASSERT_TRUE(retry1_ms >= 200U && retry1_ms <= 400U);
        ASSERT_TRUE(retry2_ms >= 200U && retry2_ms <= 600U);
        ASSERT_TRUE(retry3_ms >= 200U && retry3_ms <= 1000U);
        ASSERT_TRUE(retry4_ms >= 200U && retry4_ms <= 1600U);
    }

    return 0;
}

static int test_should_retry_and_fifo_reset(void)
{
    ASSERT_TRUE(node_arq_should_retry(0U, 3U));
    ASSERT_TRUE(node_arq_should_retry(1U, 3U));
    ASSERT_TRUE(node_arq_should_retry(2U, 3U));
    ASSERT_TRUE(!node_arq_should_retry(3U, 3U));
    ASSERT_TRUE(!node_arq_should_retry(4U, 3U));
    ASSERT_TRUE(!node_arq_should_retry(0U, 0U));

    s_mock_standby_calls = 0U;
    s_mock_standby_err = ESP_OK;
    ASSERT_EQUAL_INT(ESP_OK, node_reset_sx1276_fifo_tx_ptr());
    ASSERT_EQUAL_U32(1U, s_mock_standby_calls);

    s_mock_standby_err = ESP_ERR_TIMEOUT;
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, node_reset_sx1276_fifo_tx_ptr());
    ASSERT_EQUAL_U32(2U, s_mock_standby_calls);

    return 0;
}

int main(void)
{
    int failures = 0;
    printf("=== Running Node ARQ Unit Tests ===\n");

    TEST_RUN(test_default_kconfig_fallback_constants);
    TEST_RUN(test_exponential_window_growth_and_shift_guards);
    TEST_RUN(test_bounds_helper_degenerate_and_overflow_safety);
    TEST_RUN(test_retry_and_backward_compat_wrappers);
    TEST_RUN(test_should_retry_and_fifo_reset);

    printf("\nTest summary: %s (%d failures)\n", failures == 0 ? "ALL PASSED" : "FAILED", failures);
    return failures;
}
