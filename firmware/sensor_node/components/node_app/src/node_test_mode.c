#include "node_test_mode.h"

#include <inttypes.h>
#include <string.h>
#include "esp_log.h"
#include "lora_mac.h"

static const char *TAG = "node_test_mode";

bool node_test_mode_is_trigger_frame(const uint8_t *payload, size_t len)
{
    if (payload == NULL || len != LORA_MAC_V2_LEN_DOWN_TEST_MODE) {
        return false;
    }

    return payload[0] == (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE;
}

uint32_t node_test_mode_calculate_next_timer_ms(uint32_t random_value)
{
    uint32_t step = random_value % NODE_TEST_MODE_TIMER_STEP_COUNT;
    return NODE_TEST_MODE_TIMER_MIN_MS + (step * NODE_TEST_MODE_TIMER_STEP_MS);
}

uint32_t node_test_mode_calculate_initial_phase_offset_ms(uint8_t node_id, uint32_t jitter_random)
{
    uint32_t base_offset_ms = ((uint32_t)node_id * NODE_TEST_MODE_PHASE_STRIDE_MS) % NODE_TEST_MODE_TIMER_STEP_MS;
    uint32_t jitter_ms = jitter_random % (NODE_TEST_MODE_INITIAL_JITTER_MAX_MS + 1U);
    return base_offset_ms + jitter_ms;
}

esp_err_t node_test_mode_reset_idle(node_test_mode_state_t *state)
{
    if (state == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    state->test_active = false;
    return ESP_OK;
}

esp_err_t node_test_mode_start(node_test_mode_state_t *state,
                               node_event_fifo_t *fifo,
                               uint32_t random_value,
                               uint32_t *out_timer_ms)
{
    if (state == NULL || out_timer_ms == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    (void)memset(state, 0, sizeof(*state));
    state->test_active = true;
    state->test_finished = false;

    if (fifo != NULL) {
        uint32_t preserved_dropped = fifo->dropped_event_count;
        uint32_t preserved_next_ref = (fifo->next_event_ref == 0U) ? 1U : fifo->next_event_ref;
        esp_err_t fifo_err = node_event_fifo_init(fifo, preserved_dropped, preserved_next_ref);
        if (fifo_err != ESP_OK) {
            state->test_active = false;
            return fifo_err;
        }
    }

    *out_timer_ms = node_test_mode_calculate_next_timer_ms(random_value);
    return ESP_OK;
}

esp_err_t node_test_mode_start_with_phase_offset(node_test_mode_state_t *state,
                                                 node_event_fifo_t *fifo,
                                                 uint8_t node_id,
                                                 uint32_t timer_random,
                                                 uint32_t jitter_random,
                                                 uint32_t *out_timer_ms)
{
    esp_err_t err = node_test_mode_start(state, fifo, timer_random, out_timer_ms);
    if (err != ESP_OK) {
        return err;
    }

    *out_timer_ms += node_test_mode_calculate_initial_phase_offset_ms(node_id, jitter_random);
    return ESP_OK;
}

bool node_test_mode_can_run_cycle(const node_test_mode_state_t *state)
{
    return (state != NULL) &&
           state->test_active &&
           !state->test_finished &&
           (state->counter < NODE_TEST_MODE_TARGET_EVENTS);
}

esp_err_t node_test_mode_prepare_event(node_test_mode_state_t *state,
                                       node_event_fifo_t *fifo,
                                       uint32_t event_time_sec,
                                       uint32_t *out_event_ref)
{
    if (state == NULL || fifo == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    if (!node_test_mode_can_run_cycle(state)) {
        return ESP_ERR_INVALID_STATE;
    }

    int16_t event_val = (state->failed_count > 32767U) ? 32767 : (int16_t)state->failed_count;
    esp_err_t push_err = node_event_fifo_push(fifo,
                                              event_time_sec,
                                              NODE_TEST_MODE_EVENT_CODE,
                                              event_val,
                                              out_event_ref);
    if (push_err != ESP_OK) {
        return push_err;
    }

    state->counter++;
    return ESP_OK;
}

esp_err_t node_test_mode_complete_cycle(node_test_mode_state_t *state,
                                        const node_event_tx_result_t *tx_result,
                                        uint32_t random_value,
                                        node_test_mode_next_action_t *out_action)
{
    if (state == NULL || tx_result == NULL || out_action == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    (void)memset(out_action, 0, sizeof(*out_action));

    if (UINT32_MAX - state->tx_attempts_total < tx_result->tx_attempts) {
        state->tx_attempts_total = UINT32_MAX;
    } else {
        state->tx_attempts_total += tx_result->tx_attempts;
    }

    if (tx_result->event_acked && tx_result->outcome == NODE_EVENT_TX_OUTCOME_ACKED) {
        state->acked_count++;
    } else {
        state->failed_count++;
        if (tx_result->outcome == NODE_EVENT_TX_OUTCOME_CAD_EXHAUSTED) {
            state->cad_fail_count++;
        } else if (tx_result->outcome == NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED) {
            state->tx_timeout_count++;
        }
    }

    if (state->counter >= NODE_TEST_MODE_TARGET_EVENTS) {
        state->test_active = false;
        state->test_finished = true;
        out_action->end_test = true;
        out_action->enable_timer_wakeup = false;
        out_action->next_timer_ms = 0U;
    } else {
        out_action->end_test = false;
        out_action->enable_timer_wakeup = true;
        out_action->next_timer_ms = node_test_mode_calculate_next_timer_ms(random_value);
    }

    return ESP_OK;
}

void node_test_mode_log_summary(const node_test_mode_state_t *state)
{
    if (state == NULL) {
        return;
    }

    ESP_LOGI(TAG, "==================================================");
    ESP_LOGI(TAG, ">>> NODE TEST MODE COMPLETE (END TEST SUMMARY) <<<");
    ESP_LOGI(TAG, "  Total Events : %" PRIu32 " / %u",
             state->counter, (unsigned int)NODE_TEST_MODE_TARGET_EVENTS);
    ESP_LOGI(TAG, "  ACKed        : %" PRIu32, state->acked_count);
    ESP_LOGI(TAG, "  Failed       : %" PRIu32 " (CAD_FAIL=%" PRIu32 ", TX_TIMEOUT=%" PRIu32 ")",
             state->failed_count, state->cad_fail_count, state->tx_timeout_count);
    ESP_LOGI(TAG, "  TX Attempts  : %" PRIu32, state->tx_attempts_total);
    ESP_LOGI(TAG, "==================================================");
}
