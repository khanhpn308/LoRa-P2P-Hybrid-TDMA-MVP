#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"
#include "node_event_fifo.h"
#include "node_event_tx.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @file node_test_mode.h
 * @brief Private state machine for Sensor Node automated 100-event Lab Test Mode.
 *
 * Owner: firmware/sensor_node/components/node_app (Issue #485, CPL-005).
 * Context: Task-context only (no ISR access, no dynamic memory allocation).
 */

#define NODE_TEST_MODE_TARGET_EVENTS    (100U)  /**< Total UP_EVENT transmissions per test run */
#define NODE_TEST_MODE_TIMER_MIN_MS     (1000U) /**< Minimum inter-event Deep-Sleep timer (ms) */
#define NODE_TEST_MODE_TIMER_MAX_MS     (5000U) /**< Maximum inter-event Deep-Sleep timer (ms) */
#define NODE_TEST_MODE_TIMER_STEP_MS          (500U)  /**< Discrete timer step size (ms) */
#define NODE_TEST_MODE_TIMER_STEP_COUNT       (9U)    /**< 9 steps: 1000, 1500, ..., 5000 ms */
#define NODE_TEST_MODE_PHASE_STRIDE_MS        (193U)  /**< Per-node phase stride coprime to 500 ms */
#define NODE_TEST_MODE_INITIAL_JITTER_MAX_MS  (47U)   /**< Max random initial phase jitter (ms) */
#define NODE_TEST_MODE_EVENT_CODE             (0x01U) /**< UP_EVENT event_code for test mode */

/**
 * @brief Persistent RTC-resident state for automated 100-event lab test mode.
 */
typedef struct {
    uint32_t counter;           /**< Number of events prepared/transmitted so far (0..100) */
    uint32_t acked_count;       /**< Number of events verified ACKed */
    uint32_t failed_count;      /**< Number of events failed (CAD/TX/error) */
    uint32_t cad_fail_count;    /**< Subset of failed_count caused by CAD exhaustion */
    uint32_t tx_timeout_count;  /**< Subset of failed_count caused by ARQ TX exhaustion */
    uint32_t tx_attempts_total; /**< Cumulative RF TX attempts across the run */
    bool test_active;           /**< True while a 100-event test run is in progress */
    bool test_finished;         /**< True once counter reaches NODE_TEST_MODE_TARGET_EVENTS */
} node_test_mode_state_t;

/**
 * @brief Next sleep-timer scheduling action returned after completing one event cycle.
 */
typedef struct {
    bool end_test;              /**< True when the 100th event completed and test must stop */
    bool enable_timer_wakeup;   /**< True when caller should arm RTC timer for next_timer_ms */
    uint32_t next_timer_ms;     /**< Delay in ms in [1000..5000] step 500, or 0 if end_test */
} node_test_mode_next_action_t;

/**
 * @brief Check whether a received RF payload is a valid lab-only DOWN_TEST_MODE (0x53) trigger.
 *
 * Pure, stateless, fail-closed predicate (task-context, zero dynamic allocation).
 * Accepts ONLY an exact 1-byte frame [0x53] matching LORA_MAC_V2_LEN_DOWN_TEST_MODE
 * and LORA_MAC_V2_TYPE_DOWN_TEST_MODE.
 *
 * Security boundary (OWNER_APPROVED_LAB_ONLY): DOWN_TEST_MODE carries no RF cryptographic
 * authentication or replay protection; compiled and processed solely under CONFIG_NODE_TEST_MODE=y.
 *
 * @param[in] payload Pointer to received RF payload bytes (nullable; NULL returns false).
 * @param[in] len     Received payload length in octets.
 * @return true iff payload != NULL && len == LORA_MAC_V2_LEN_DOWN_TEST_MODE (1U) &&
 *         payload[0] == (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE (0x53); false otherwise.
 */
bool node_test_mode_is_trigger_frame(const uint8_t *payload, size_t len);

/**
 * @brief Compute next random timer wakeup interval in [1000..5000] ms (step 500 ms).
 *
 * Pure deterministic function of random_value (no I/O, no state mutation).
 *
 * @param[in] random_value Caller-supplied 32-bit uniform random value (e.g. esp_random()).
 * @return Wakeup delay in milliseconds, strictly in {1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000}.
 */
uint32_t node_test_mode_calculate_next_timer_ms(uint32_t random_value);

/**
 * @brief Reset test mode to idle (inactive) state on cold boot or non-button reset.
 *
 * @param[in,out] state Pointer to test mode state (non-NULL).
 * @return ESP_OK on success, ESP_ERR_INVALID_ARG if state is NULL.
 */
esp_err_t node_test_mode_reset_idle(node_test_mode_state_t *state);

/**
 * @brief Compute deterministic per-node initial phase offset plus bounded random jitter in ms.
 *
 * Pure, stateless calculation (task-context safe, no I/O, no heap allocation).
 * Computes (((uint32_t)node_id * NODE_TEST_MODE_PHASE_STRIDE_MS) % NODE_TEST_MODE_TIMER_STEP_MS)
 * + (jitter_random % (NODE_TEST_MODE_INITIAL_JITTER_MAX_MS + 1U)).
 * Because gcd(193, 500) == 1, every valid node_id in 1..254 receives a distinct base phase
 * in [0..499] ms, breaking synchronous wake collisions after a broadcast 0x53 trigger.
 *
 * @param[in] node_id       Assigned 1-byte network Node ID (0..255).
 * @param[in] jitter_random Caller-supplied 32-bit uniform random value for [0..47] ms jitter.
 * @return uint32_t Initial phase offset in milliseconds within [0..546] ms.
 */
uint32_t node_test_mode_calculate_initial_phase_offset_ms(uint8_t node_id, uint32_t jitter_random);

/**
 * @brief Start a fresh 100-event lab test run and compute the initial timer wakeup interval.
 *
 * Resets all counters, sets test_active = true and test_finished = false, clears stale
 * pending items in fifo (if non-NULL) while preserving dropped_event_count and monotonic
 * next_event_ref, and writes the first wakeup interval to *out_timer_ms.
 *
 * @param[in,out] state        Pointer to test mode state (non-NULL).
 * @param[in,out] fifo         Optional pointer to persistent event FIFO (may be NULL).
 * @param[in]     random_value 32-bit random seed for initial timer interval.
 * @param[out]    out_timer_ms Initial Deep-Sleep timer wakeup interval in ms (non-NULL).
 * @return ESP_OK on success, ESP_ERR_INVALID_ARG if state or out_timer_ms is NULL.
 */
esp_err_t node_test_mode_start(node_test_mode_state_t *state,
                               node_event_fifo_t *fifo,
                               uint32_t random_value,
                               uint32_t *out_timer_ms);

/**
 * @brief Start a fresh 100-event lab test run with per-node initial phase de-synchronization.
 *
 * Performs the full initialization of node_test_mode_start() and adds
 * node_test_mode_calculate_initial_phase_offset_ms(node_id, jitter_random) to the initial
 * timer interval so multiple nodes triggered simultaneously by broadcast DOWN_TEST_MODE (0x53)
 * wake on staggered sub-500 ms phases while subsequent cycles step by [1000..5000] ms (step 500 ms).
 *
 * @param[in,out] state         Pointer to test mode state (non-NULL).
 * @param[in,out] fifo          Optional pointer to persistent event FIFO (may be NULL).
 * @param[in]     node_id       Assigned 1-byte network Node ID.
 * @param[in]     timer_random  32-bit random seed for base [1000..5000] ms step-500 timer.
 * @param[in]     jitter_random 32-bit random seed for [0..47] ms initial phase jitter.
 * @param[out]    out_timer_ms  Initial Deep-Sleep timer wakeup interval in ms ([1000..5546], non-NULL).
 * @return ESP_OK on success, ESP_ERR_INVALID_ARG if state or out_timer_ms is NULL.
 */
esp_err_t node_test_mode_start_with_phase_offset(node_test_mode_state_t *state,
                                                 node_event_fifo_t *fifo,
                                                 uint8_t node_id,
                                                 uint32_t timer_random,
                                                 uint32_t jitter_random,
                                                 uint32_t *out_timer_ms);

/**
 * @brief Check whether another test-mode event cycle should execute.
 *
 * @param[in] state Pointer to test mode state (nullable; NULL returns false).
 * @return true iff state is non-NULL, test_active is true, test_finished is false,
 *         and counter < NODE_TEST_MODE_TARGET_EVENTS.
 */
bool node_test_mode_can_run_cycle(const node_test_mode_state_t *state);

/**
 * @brief Prepare and enqueue the next test-mode UP_EVENT into the persistent FIFO.
 *
 * Verifies node_test_mode_can_run_cycle(state), pushes an event with code 0x01 and
 * value = saturated int16_t(state->failed_count), and increments state->counter (1..100).
 *
 * @param[in,out] state          Pointer to test mode state (non-NULL).
 * @param[in,out] fifo           Pointer to persistent event FIFO (non-NULL).
 * @param[in]     event_time_sec Event timestamp in seconds.
 * @param[out]    out_event_ref  Optional pointer receiving assigned monotonic event_ref (nullable).
 * @return ESP_OK on success,
 *         ESP_ERR_INVALID_ARG if state or fifo is NULL,
 *         ESP_ERR_INVALID_STATE if test mode is not eligible to run another cycle.
 */
esp_err_t node_test_mode_prepare_event(node_test_mode_state_t *state,
                                       node_event_fifo_t *fifo,
                                       uint32_t event_time_sec,
                                       uint32_t *out_event_ref);

/**
 * @brief Record the TX session outcome and determine the next sleep-timer action.
 *
 * Updates tx_attempts_total, acked_count / failed_count / cad_fail_count / tx_timeout_count.
 * When state->counter >= NODE_TEST_MODE_TARGET_EVENTS, marks test_active = false and
 * test_finished = true and sets out_action->end_test = true, enable_timer_wakeup = false.
 *
 * @param[in,out] state        Pointer to test mode state (non-NULL).
 * @param[in]     tx_result    Outcome from node_cad_event_tx_and_ack_ex() (non-NULL).
 * @param[in]     random_value 32-bit random seed for next timer interval if continuing.
 * @param[out]    out_action   Next scheduling action (non-NULL).
 * @return ESP_OK on success, ESP_ERR_INVALID_ARG if any required pointer is NULL.
 */
esp_err_t node_test_mode_complete_cycle(node_test_mode_state_t *state,
                                        const node_event_tx_result_t *tx_result,
                                        uint32_t random_value,
                                        node_test_mode_next_action_t *out_action);

/**
 * @brief Log formatted End Test summary statistics via ESP_LOGI.
 *
 * @param[in] state Pointer to test mode state (nullable; NULL is ignored safely).
 */
void node_test_mode_log_summary(const node_test_mode_state_t *state);

#ifdef __cplusplus
}
#endif
