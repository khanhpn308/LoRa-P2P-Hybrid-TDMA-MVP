/**
 * @file test_node_test_mode.c
 * @brief Host unit tests for Sensor Node automated 100-event Lab Test Mode.
 *
 * Authority: Issue #485, Issue #488, Issue #529, C Coding Standard v2.
 */

#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>

#include "esp_err.h"
#include "lora_mac.h"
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

static int test_trigger_frame_valid_exact_1b_0x53(void)
{
    const uint8_t valid_frame[LORA_MAC_V2_LEN_DOWN_TEST_MODE] = {
        (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE
    };
    ASSERT_EQUAL_U32(1U, (uint32_t)LORA_MAC_V2_LEN_DOWN_TEST_MODE);
    ASSERT_EQUAL_U32(0x53U, (uint32_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE);
    ASSERT_TRUE(node_test_mode_is_trigger_frame(valid_frame, sizeof(valid_frame)));

    return 0;
}

static int test_trigger_frame_rejects_null_and_zero_length(void)
{
    const uint8_t valid_byte[1] = { (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE };

    ASSERT_TRUE(!node_test_mode_is_trigger_frame(NULL, 0U));
    ASSERT_TRUE(!node_test_mode_is_trigger_frame(NULL, 1U));
    ASSERT_TRUE(!node_test_mode_is_trigger_frame(NULL, 2U));
    ASSERT_TRUE(!node_test_mode_is_trigger_frame(valid_byte, 0U));

    return 0;
}

static int test_trigger_frame_rejects_wrong_lengths(void)
{
    uint8_t buf[128];
    const size_t invalid_lengths[] = { 2U, 19U, 26U, 68U, 128U };

    /* Frames starting with 0x53 but length != 1 must be rejected */
    memset(buf, 0, sizeof(buf));
    buf[0] = (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE;
    for (size_t i = 0U; i < (sizeof(invalid_lengths) / sizeof(invalid_lengths[0])); i++) {
        ASSERT_TRUE(!node_test_mode_is_trigger_frame(buf, invalid_lengths[i]));
    }

    /* Non-0x53 opcodes at invalid lengths must also be rejected */
    const uint8_t other_opcodes[] = {
        (uint8_t)LORA_MAC_V2_TYPE_UP_EVENT,
        (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK,
        (uint8_t)LORA_MAC_V2_TYPE_UP_JOIN_HELLO,
        (uint8_t)LORA_MAC_V2_TYPE_DOWN_REVOKE,
        0x00U,
        0xFFU
    };
    for (size_t o = 0U; o < (sizeof(other_opcodes) / sizeof(other_opcodes[0])); o++) {
        buf[0] = other_opcodes[o];
        for (size_t i = 0U; i < (sizeof(invalid_lengths) / sizeof(invalid_lengths[0])); i++) {
            ASSERT_TRUE(!node_test_mode_is_trigger_frame(buf, invalid_lengths[i]));
        }
    }

    return 0;
}

static int test_trigger_frame_exhaustive_single_byte_sweep(void)
{
    uint32_t accepted_count = 0U;
    for (uint32_t b = 0U; b <= 0xFFU; b++) {
        uint8_t frame[1] = { (uint8_t)b };
        bool matched = node_test_mode_is_trigger_frame(frame, 1U);
        if (b == (uint32_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE) {
            ASSERT_TRUE(matched);
            accepted_count++;
        } else {
            ASSERT_TRUE(!matched);
        }
    }
    ASSERT_EQUAL_U32(1U, accepted_count);

    return 0;
}

static int test_trigger_lifecycle_100_events_idle_and_retrigger(void)
{
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    node_test_mode_state_t state;
    memset(&state, 0, sizeof(state));
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_reset_idle(&state));

    /* Reject malformed/unrelated frames while IDLE */
    const uint8_t bad_two_byte[2] = { 0x53U, 0x00U };
    const uint8_t bad_opcode[1] = { (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK };
    ASSERT_TRUE(!node_test_mode_is_trigger_frame(bad_two_byte, sizeof(bad_two_byte)));
    ASSERT_TRUE(!node_test_mode_is_trigger_frame(bad_opcode, sizeof(bad_opcode)));
    ASSERT_TRUE(!node_test_mode_can_run_cycle(&state));

    /* Valid 1B [0x53] triggers fresh 100-event run */
    const uint8_t trigger[1] = { (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE };
    ASSERT_TRUE(node_test_mode_is_trigger_frame(trigger, sizeof(trigger)));
    uint32_t timer_ms = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 1U, &timer_ms));
    ASSERT_TRUE(node_test_mode_can_run_cycle(&state));
    ASSERT_TRUE(timer_ms >= NODE_TEST_MODE_TIMER_MIN_MS && timer_ms <= NODE_TEST_MODE_TIMER_MAX_MS);

    node_test_mode_next_action_t action;
    for (uint32_t i = 1U; i <= NODE_TEST_MODE_TARGET_EVENTS; i++) {
        uint32_t ref = 0U;
        ASSERT_EQUAL_INT(ESP_OK, node_test_mode_prepare_event(&state, &fifo, 3000U + i, &ref));
        ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_ack(&fifo, ref));
        node_event_tx_result_t ack = {
            .event_acked = true,
            .outcome = NODE_EVENT_TX_OUTCOME_ACKED,
            .tx_attempts = 1U,
            .cad_attempts = 1U,
        };
        ASSERT_EQUAL_INT(ESP_OK, node_test_mode_complete_cycle(&state, &ack, i, &action));
    }

    /* End test reached -> IDLE, no further events allowed */
    ASSERT_TRUE(action.end_test);
    ASSERT_TRUE(!action.enable_timer_wakeup);
    ASSERT_TRUE(!state.test_active);
    ASSERT_TRUE(state.test_finished);
    ASSERT_TRUE(!node_test_mode_can_run_cycle(&state));

    /* Invalid frames while back in IDLE are rejected */
    ASSERT_TRUE(!node_test_mode_is_trigger_frame(NULL, 1U));
    ASSERT_TRUE(!node_test_mode_is_trigger_frame(bad_two_byte, sizeof(bad_two_byte)));
    ASSERT_TRUE(!node_test_mode_is_trigger_frame(bad_opcode, sizeof(bad_opcode)));

    /* Second valid [0x53] restarts a fresh 100-event cycle */
    ASSERT_TRUE(node_test_mode_is_trigger_frame(trigger, sizeof(trigger)));
    ASSERT_EQUAL_INT(ESP_OK, node_test_mode_start(&state, &fifo, 7U, &timer_ms));
    ASSERT_TRUE(state.test_active);
    ASSERT_TRUE(!state.test_finished);
    ASSERT_EQUAL_U32(0U, state.counter);
    ASSERT_EQUAL_U32(0U, state.acked_count);
    ASSERT_EQUAL_U32(0U, state.failed_count);
    ASSERT_TRUE(node_test_mode_can_run_cycle(&state));

    return 0;
}

static int test_initial_phase_offset_node_separation_and_bounds(void)
{
    ASSERT_EQUAL_U32(193U, NODE_TEST_MODE_PHASE_STRIDE_MS);
    ASSERT_EQUAL_U32(47U, NODE_TEST_MODE_INITIAL_JITTER_MAX_MS);

    /* Exact deterministic base offsets for nodes 1..5 when jitter_random == 0 */
    const uint32_t expected_base_1_to_5[5] = { 193U, 386U, 79U, 272U, 465U };
    for (uint8_t id = 1U; id <= 5U; id++) {
        ASSERT_EQUAL_U32(expected_base_1_to_5[id - 1U],
                         node_test_mode_calculate_initial_phase_offset_ms(id, 0U));
    }

    /* Even with arbitrary jitter in [0..47] ms, nodes 1..5 never collide on the same phase */
    for (uint8_t a = 1U; a <= 5U; a++) {
        for (uint8_t b = (uint8_t)(a + 1U); b <= 5U; b++) {
            uint32_t min_a = node_test_mode_calculate_initial_phase_offset_ms(a, 0U);
            uint32_t max_a = node_test_mode_calculate_initial_phase_offset_ms(a, 47U);
            uint32_t min_b = node_test_mode_calculate_initial_phase_offset_ms(b, 0U);
            uint32_t max_b = node_test_mode_calculate_initial_phase_offset_ms(b, 47U);
            ASSERT_TRUE(max_a < min_b || max_b < min_a);
        }
    }

    /* Because gcd(193, 500) == 1, all valid node_ids 1..254 get 254 unique base phases in [0..499] ms */
    bool seen_phase[NODE_TEST_MODE_TIMER_STEP_MS];
    memset(seen_phase, 0, sizeof(seen_phase));
    for (uint32_t id = 1U; id <= 254U; id++) {
        uint32_t base_phase = node_test_mode_calculate_initial_phase_offset_ms((uint8_t)id, 0U);
        ASSERT_TRUE(base_phase < NODE_TEST_MODE_TIMER_STEP_MS);
        ASSERT_TRUE(!seen_phase[base_phase]);
        seen_phase[base_phase] = true;
    }

    /* Jitter boundary sweep and UINT32_MAX overflow safety */
    for (uint32_t r = 0U; r <= 200U; r++) {
        uint32_t off0 = node_test_mode_calculate_initial_phase_offset_ms(0U, r);
        ASSERT_TRUE(off0 <= NODE_TEST_MODE_INITIAL_JITTER_MAX_MS);
        ASSERT_EQUAL_U32(r % (NODE_TEST_MODE_INITIAL_JITTER_MAX_MS + 1U), off0);

        uint32_t off254 = node_test_mode_calculate_initial_phase_offset_ms(254U, r);
        ASSERT_TRUE(off254 <= (NODE_TEST_MODE_TIMER_STEP_MS - 1U + NODE_TEST_MODE_INITIAL_JITTER_MAX_MS));
    }

    uint32_t max_off = node_test_mode_calculate_initial_phase_offset_ms(255U, UINT32_MAX);
    ASSERT_TRUE(max_off <= 546U);

    return 0;
}

static int test_start_with_phase_offset_and_subsequent_500ms_grid(void)
{
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 2U, 10U));
    uint32_t stale_ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 50U, 0x01U, 12, &stale_ref));

    node_test_mode_state_t state;
    uint32_t first_timer_ms = 0U;

    /* NULL argument guards */
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG,
                     node_test_mode_start_with_phase_offset(NULL, &fifo, 1U, 0U, 0U, &first_timer_ms));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG,
                     node_test_mode_start_with_phase_offset(&state, &fifo, 1U, 0U, 0U, NULL));

    /* Start node_id=2 (base phase 386 ms), timer_random=2 (base 2000 ms), jitter_random=15 (+15 ms) => 2401 ms */
    ASSERT_EQUAL_INT(ESP_OK,
                     node_test_mode_start_with_phase_offset(&state, &fifo, 2U, 2U, 15U, &first_timer_ms));
    ASSERT_EQUAL_U32(2000U + 386U + 15U, first_timer_ms);
    ASSERT_TRUE(state.test_active);
    ASSERT_TRUE(!state.test_finished);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_U32(2U, node_event_fifo_get_dropped_count(&fifo));
    ASSERT_EQUAL_U32(11U, fifo.next_event_ref);

    /* Verify all 100 events preserve the [1000..5000] ms step 500 ms interval after the staggered start */
    node_test_mode_next_action_t action;
    for (uint32_t i = 1U; i <= NODE_TEST_MODE_TARGET_EVENTS; i++) {
        uint32_t ref = 0U;
        ASSERT_EQUAL_INT(ESP_OK, node_test_mode_prepare_event(&state, &fifo, 4000U + i, &ref));
        ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_ack(&fifo, ref));
        node_event_tx_result_t ack = {
            .event_acked = true,
            .outcome = NODE_EVENT_TX_OUTCOME_ACKED,
            .tx_attempts = 1U,
            .cad_attempts = 1U,
        };
        ASSERT_EQUAL_INT(ESP_OK, node_test_mode_complete_cycle(&state, &ack, i * 13U, &action));
        if (i < NODE_TEST_MODE_TARGET_EVENTS) {
            ASSERT_TRUE(!action.end_test);
            ASSERT_TRUE(action.enable_timer_wakeup);
            ASSERT_TRUE(action.next_timer_ms >= NODE_TEST_MODE_TIMER_MIN_MS &&
                        action.next_timer_ms <= NODE_TEST_MODE_TIMER_MAX_MS);
            ASSERT_EQUAL_U32(0U,
                             (action.next_timer_ms - NODE_TEST_MODE_TIMER_MIN_MS) % NODE_TEST_MODE_TIMER_STEP_MS);
        } else {
            ASSERT_TRUE(action.end_test);
            ASSERT_TRUE(!action.enable_timer_wakeup);
            ASSERT_EQUAL_U32(0U, action.next_timer_ms);
        }
    }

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
    TEST_RUN(test_trigger_frame_valid_exact_1b_0x53);
    TEST_RUN(test_trigger_frame_rejects_null_and_zero_length);
    TEST_RUN(test_trigger_frame_rejects_wrong_lengths);
    TEST_RUN(test_trigger_frame_exhaustive_single_byte_sweep);
    TEST_RUN(test_trigger_lifecycle_100_events_idle_and_retrigger);
    TEST_RUN(test_initial_phase_offset_node_separation_and_bounds);
    TEST_RUN(test_start_with_phase_offset_and_subsequent_500ms_grid);

    printf("\nTest summary: %s (%d failures)\n", failures == 0 ? "ALL PASSED" : "FAILED", failures);
    return failures;
}
