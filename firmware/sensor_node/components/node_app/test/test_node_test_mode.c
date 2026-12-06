/**
 * @file test_node_test_mode.c
 * @brief Host unit tests for Sensor Node automated 100-event Lab Test Mode.
 *
 * Authority: Issue #485, Issue #488, C Coding Standard v2.
 */

#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>

#include "esp_err.h"
#include "node_event_fifo.h"
#include "node_event_tx.h"
#include "node_test_mode.h"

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

#define ASSERT_EQUAL_INT(expected, actual) do { \
    if ((int)(expected) != (int)(actual)) { \
        fprintf(stderr, "\nAssertion failed: %s == %s (expected %d, got %d) at %s:%d\n", \
                #expected, #actual, (int)(expected), (int)(actual), __FILE__, __LINE__); \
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

static int test_timer_range_and_step_500ms(void)
{
    const uint32_t expected_steps[NODE_TEST_MODE_TIMER_STEP_COUNT] = {
        1000U, 1500U, 2000U, 2500U, 3000U, 3500U, 4000U, 4500U, 5000U
    };

    for (uint32_t i = 0U; i < NODE_TEST_MODE_TIMER_STEP_COUNT; i++) {
        ASSERT_EQUAL_U32(expected_steps[i], node_test_mode_calculate_next_timer_ms(i));
    }

    for (uint32_t r = 0U; r <= 1000U; r++) {
        uint32_t ms = node_test_mode_calculate_next_timer_ms(r);
        ASSERT_TRUE(ms >= NODE_TEST_MODE_TIMER_MIN_MS);
        ASSERT_TRUE(ms <= NODE_TEST_MODE_TIMER_MAX_MS);
        ASSERT_EQUAL_U32(0U, (ms - NODE_TEST_MODE_TIMER_MIN_MS) % NODE_TEST_MODE_TIMER_STEP_MS);
    }

    uint32_t max_ms = node_test_mode_calculate_next_timer_ms(UINT32_MAX);
    ASSERT_TRUE(max_ms >= NODE_TEST_MODE_TIMER_MIN_MS && max_ms <= NODE_TEST_MODE_TIMER_MAX_MS);
    ASSERT_EQUAL_U32(0U, (max_ms - NODE_TEST_MODE_TIMER_MIN_MS) % NODE_TEST_MODE_TIMER_STEP_MS);

    return 0;
}

static int test_start_initializes_rtc_state_and_flushes_stale_fifo(void)
{
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 3U, 50U));
    uint32_t stale_ref1 = 0U, stale_ref2 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 10U, 0x01U, 77, &stale_ref1));
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 20U, 0x01U, 88, &stale_ref2));
    ASSERT_EQUAL_INT(2, (int)node_event_fifo_get_pending_count(&fifo));

    node_test_mode_state_t state;
    state.counter = 42U;
    state.acked_count = 30U;
    state.failed_count = 12U;
    state.cad_fail_count = 5U;
    state.tx_timeout_count = 7U;
    state.tx_attempts_total = 99U;
    state.test_active = false;
    state.test_finished = true;

    uint32_t initial_timer_ms = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 4U, &initial_timer_ms));

    ASSERT_EQUAL_U32(0U, state.counter);
    ASSERT_EQUAL_U32(0U, state.acked_count);
    ASSERT_EQUAL_U32(0U, state.failed_count);
    ASSERT_EQUAL_U32(0U, state.cad_fail_count);
    ASSERT_EQUAL_U32(0U, state.tx_timeout_count);
    ASSERT_EQUAL_U32(0U, state.tx_attempts_total);
    ASSERT_TRUE(state.test_active);
    ASSERT_TRUE(!state.test_finished);
    ASSERT_EQUAL_U32(3000U, initial_timer_ms);

    /* Stale FIFO entries cleared while dropped_event_count and next_event_ref remain preserved */
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_U32(3U, node_event_fifo_get_dropped_count(&fifo));
    ASSERT_EQUAL_U32(52U, fifo.next_event_ref);

    uint32_t next_ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_prepare_event(&state, &fifo, 100U, &next_ref));
    ASSERT_EQUAL_U32(52U, next_ref);

    return 0;
}

static int test_exact_100_events_stop_condition(void)
{
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    node_test_mode_state_t state;
    uint32_t timer_ms = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 1U, &timer_ms));

    uint32_t expected_acked = 0U;
    uint32_t expected_cad_fail = 0U;
    uint32_t expected_tx_timeout = 0U;
    uint32_t expected_tx_attempts = 0U;

    for (uint32_t i = 1U; i <= NODE_TEST_MODE_TARGET_EVENTS; i++) {
        ASSERT_TRUE(node_test_mode_can_run_cycle(&state));

        uint32_t ref = 0U;
        ASSERT_EQUAL_INT(ESP_OK, node_test_mode_prepare_event(&state, &fifo, 1000U + i, &ref));
        ASSERT_EQUAL_U32(i, state.counter);

        node_event_tx_result_t tx_res;
        memset(&tx_res, 0, sizeof(tx_res));

        if ((i % 10U) == 0U) {
            tx_res.event_acked = false;
            tx_res.outcome = NODE_EVENT_TX_OUTCOME_CAD_EXHAUSTED;
            tx_res.tx_attempts = 0U;
            tx_res.cad_attempts = 5U;
            expected_cad_fail++;
            ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_discard_head(&fifo));
        } else if ((i % 7U) == 0U) {
            tx_res.event_acked = false;
            tx_res.outcome = NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED;
            tx_res.tx_attempts = 3U;
            tx_res.cad_attempts = 3U;
            expected_tx_timeout++;
            ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_discard_head(&fifo));
        } else {
            tx_res.event_acked = true;
            tx_res.outcome = NODE_EVENT_TX_OUTCOME_ACKED;
            tx_res.tx_attempts = 1U;
            tx_res.cad_attempts = 1U;
            expected_acked++;
            ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_ack(&fifo, ref));
        }
        expected_tx_attempts += tx_res.tx_attempts;

        node_test_mode_next_action_t action;
        ASSERT_EQUAL_INT(ESP_OK, node_test_mode_complete_cycle(&state, &tx_res, i, &action));

        if (i < NODE_TEST_MODE_TARGET_EVENTS) {
            ASSERT_TRUE(!action.end_test);
            ASSERT_TRUE(action.enable_timer_wakeup);
            ASSERT_TRUE(action.next_timer_ms >= NODE_TEST_MODE_TIMER_MIN_MS &&
                        action.next_timer_ms <= NODE_TEST_MODE_TIMER_MAX_MS);
            ASSERT_EQUAL_U32(0U, (action.next_timer_ms - NODE_TEST_MODE_TIMER_MIN_MS) % NODE_TEST_MODE_TIMER_STEP_MS);
            ASSERT_TRUE(state.test_active);
            ASSERT_TRUE(!state.test_finished);
        } else {
            ASSERT_TRUE(action.end_test);
            ASSERT_TRUE(!action.enable_timer_wakeup);
            ASSERT_EQUAL_U32(0U, action.next_timer_ms);
            ASSERT_TRUE(!state.test_active);
            ASSERT_TRUE(state.test_finished);
        }
    }

    /* Event #101 must fail closed */
    ASSERT_TRUE(!node_test_mode_can_run_cycle(&state));
    uint32_t extra_ref = 0U;
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, node_test_mode_prepare_event(&state, &fifo, 9999U, &extra_ref));
    ASSERT_EQUAL_U32(NODE_TEST_MODE_TARGET_EVENTS, state.counter);

    /* Exact summary tallies */
    ASSERT_EQUAL_U32(expected_acked, state.acked_count);
    ASSERT_EQUAL_U32(expected_cad_fail, state.cad_fail_count);
    ASSERT_EQUAL_U32(expected_tx_timeout, state.tx_timeout_count);
    ASSERT_EQUAL_U32(expected_cad_fail + expected_tx_timeout, state.failed_count);
    ASSERT_EQUAL_U32(NODE_TEST_MODE_TARGET_EVENTS, state.acked_count + state.failed_count);
    ASSERT_EQUAL_U32(expected_tx_attempts, state.tx_attempts_total);

    /* Summary logging must execute safely */
    node_test_mode_log_summary(&state);
    node_test_mode_log_summary(NULL);

    return 0;
}

static int test_event_payload_code_and_failed_count_value(void)
{
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    node_test_mode_state_t state;
    uint32_t timer_ms = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 0U, &timer_ms));

    node_event_fifo_item_t item;
    node_test_mode_next_action_t action;
    uint32_t ref = 0U;

    /* Event #1: failed_count == 0 -> event_value == 0 */
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_prepare_event(&state, &fifo, 500U, &ref));
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_peek_pending(&fifo, &item));
    ASSERT_EQUAL_INT(NODE_TEST_MODE_EVENT_CODE, item.event_code);
    ASSERT_EQUAL_INT(0, item.event_value);
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_discard_head(&fifo));

    node_event_tx_result_t cad_fail = {
        .event_acked = false,
        .outcome = NODE_EVENT_TX_OUTCOME_CAD_EXHAUSTED,
        .tx_attempts = 0U,
        .cad_attempts = 5U,
    };
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_complete_cycle(&state, &cad_fail, 2U, &action));

    /* Event #2: failed_count == 1 -> event_value == 1 */
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_prepare_event(&state, &fifo, 505U, &ref));
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_peek_pending(&fifo, &item));
    ASSERT_EQUAL_INT(NODE_TEST_MODE_EVENT_CODE, item.event_code);
    ASSERT_EQUAL_INT(1, item.event_value);
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_discard_head(&fifo));

    node_event_tx_result_t tx_fail = {
        .event_acked = false,
        .outcome = NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED,
        .tx_attempts = 3U,
        .cad_attempts = 3U,
    };
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_complete_cycle(&state, &tx_fail, 3U, &action));

    /* Event #3: failed_count == 2 -> event_value == 2 */
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_prepare_event(&state, &fifo, 510U, &ref));
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_peek_pending(&fifo, &item));
    ASSERT_EQUAL_INT(NODE_TEST_MODE_EVENT_CODE, item.event_code);
    ASSERT_EQUAL_INT(2, item.event_value);

    return 0;
}

static int test_restart_after_end_test(void)
{
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    node_test_mode_state_t state;
    uint32_t timer_ms = 0U;

    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 0U, &timer_ms));
    state.counter = NODE_TEST_MODE_TARGET_EVENTS;
    node_event_tx_result_t ack = {
        .event_acked = true,
        .outcome = NODE_EVENT_TX_OUTCOME_ACKED,
        .tx_attempts = 1U,
        .cad_attempts = 1U,
    };
    node_test_mode_next_action_t action;
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_complete_cycle(&state, &ack, 5U, &action));
    ASSERT_TRUE(state.test_finished);
    ASSERT_TRUE(!state.test_active);

    /* Restart for a second fresh 100-event run */
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 8U, &timer_ms));
    ASSERT_TRUE(state.test_active);
    ASSERT_TRUE(!state.test_finished);
    ASSERT_EQUAL_U32(0U, state.counter);
    ASSERT_EQUAL_U32(0U, state.acked_count);
    ASSERT_EQUAL_U32(0U, state.failed_count);
    ASSERT_EQUAL_U32(0U, state.tx_attempts_total);
    ASSERT_EQUAL_U32(5000U, timer_ms);
    ASSERT_TRUE(node_test_mode_can_run_cycle(&state));

    return 0;
}

static int test_cold_boot_reset_idle_and_null_args(void)
{
    node_test_mode_state_t state;
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t timer_ms = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 2U, &timer_ms));
    ASSERT_TRUE(state.test_active);

    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_reset_idle(&state));
    ASSERT_TRUE(!state.test_active);
    ASSERT_TRUE(!node_test_mode_can_run_cycle(&state));

    /* NULL argument checks */
    node_event_tx_result_t tx_res;
    memset(&tx_res, 0, sizeof(tx_res));
    node_test_mode_next_action_t action;

    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_test_mode_reset_idle(NULL));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_test_mode_start(NULL, &fifo, 0U, &timer_ms));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_test_mode_start(&state, &fifo, 0U, NULL));
    ASSERT_TRUE(!node_test_mode_can_run_cycle(NULL));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_test_mode_prepare_event(NULL, &fifo, 0U, NULL));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_test_mode_prepare_event(&state, NULL, 0U, NULL));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_test_mode_complete_cycle(NULL, &tx_res, 0U, &action));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_test_mode_complete_cycle(&state, NULL, 0U, &action));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_test_mode_complete_cycle(&state, &tx_res, 0U, NULL));

    return 0;
}

static int test_end_to_end_100_events_with_fifo_and_failures(void)
{
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    node_test_mode_state_t state;
    uint32_t timer_ms = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 3U, &timer_ms));

    for (uint32_t i = 0U; i < NODE_TEST_MODE_TARGET_EVENTS; i++) {
        uint32_t ref = 0U;
        ASSERT_EQUAL_INT(ESP_OK, node_test_mode_prepare_event(&state, &fifo, 2000U + i, &ref));
        ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));

        node_event_tx_result_t tx_res;
        memset(&tx_res, 0, sizeof(tx_res));
        if ((i % 3U) == 0U) {
            /* Simulated failure with discard_head_on_failure */
            ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_discard_head(&fifo));
            tx_res.event_acked = false;
            tx_res.outcome = ((i % 2U) == 0U) ? NODE_EVENT_TX_OUTCOME_CAD_EXHAUSTED
                                              : NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED;
            tx_res.tx_attempts = (tx_res.outcome == NODE_EVENT_TX_OUTCOME_CAD_EXHAUSTED) ? 0U : 3U;
        } else {
            ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_ack(&fifo, ref));
            tx_res.event_acked = true;
            tx_res.outcome = NODE_EVENT_TX_OUTCOME_ACKED;
            tx_res.tx_attempts = 1U;
        }

        /* FIFO must never stall: pending count is always 0 after every cycle */
        ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));

        node_test_mode_next_action_t action;
        ASSERT_EQUAL_INT(ESP_OK, node_test_mode_complete_cycle(&state, &tx_res, i * 17U, &action));
    }

    ASSERT_TRUE(state.test_finished);
    ASSERT_TRUE(!state.test_active);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_U32(state.failed_count, node_event_fifo_get_dropped_count(&fifo));

    return 0;
}

int main(void)
{
    int failures = 0;
    printf("=== Running Node Test Mode Unit Tests ===\n");

    TEST_RUN(test_timer_range_and_step_500ms);
    TEST_RUN(test_start_initializes_rtc_state_and_flushes_stale_fifo);
    TEST_RUN(test_exact_100_events_stop_condition);
    TEST_RUN(test_event_payload_code_and_failed_count_value);
    TEST_RUN(test_restart_after_end_test);
    TEST_RUN(test_cold_boot_reset_idle_and_null_args);
    TEST_RUN(test_end_to_end_100_events_with_fifo_and_failures);

    printf("\nTest summary: %s (%d failures)\n", failures == 0 ? "ALL PASSED" : "FAILED", failures);
    return failures;
}
