#include "node_arq.h"
#include "esp_random.h"
#include "esp_log.h"
#include "sx1276_driver.h"

static const char *TAG = "node_arq";

static uint32_t node_arq_compute_window_span_ms(uint32_t min_ms,
                                                uint32_t max_ms,
                                                uint8_t retry_attempt)
{
    if (max_ms <= min_ms || min_ms == 0U) {
        return 0U;
    }

    uint32_t max_span = max_ms - min_ms;
    uint8_t k = (retry_attempt == 0U) ? 1U : retry_attempt;
    uint8_t shift = (uint8_t)(k - 1U);
    if (shift >= 31U) {
        return max_span;
    }

    uint64_t scaled = ((uint64_t)min_ms) << shift;
    if (scaled >= (uint64_t)max_span) {
        return max_span;
    }
    return (uint32_t)scaled;
}

uint32_t node_get_arq_backoff_window_ms(uint8_t retry_attempt)
{
    return node_arq_compute_window_span_ms(NODE_ARQ_BACKOFF_MIN_MS,
                                           NODE_ARQ_BACKOFF_MAX_MS,
                                           retry_attempt);
}

uint32_t node_calculate_arq_backoff_bounds_ms(uint32_t min_ms,
                                              uint32_t max_ms,
                                              uint8_t retry_attempt,
                                              uint32_t random_value)
{
    if (max_ms <= min_ms) {
        return min_ms;
    }

    uint32_t span_k = node_arq_compute_window_span_ms(min_ms, max_ms, retry_attempt);
    if (span_k == 0U) {
        return min_ms;
    }

    uint32_t jitter = (span_k == UINT32_MAX) ? random_value : (random_value % (span_k + 1U));
    return min_ms + jitter;
}

uint32_t node_calculate_arq_backoff_retry_ms(uint8_t retry_attempt)
{
    return node_calculate_arq_backoff_bounds_ms(NODE_ARQ_BACKOFF_MIN_MS,
                                                NODE_ARQ_BACKOFF_MAX_MS,
                                                retry_attempt,
                                                esp_random());
}

uint32_t node_calculate_arq_backoff_ms(void)
{
    return node_calculate_arq_backoff_retry_ms(1U);
}

bool node_arq_should_retry(uint8_t tx_retries, uint8_t tx_max)
{
    return (tx_retries < tx_max);
}

esp_err_t node_reset_sx1276_fifo_tx_ptr(void)
{
    esp_err_t err = sx1276_standby();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Failed to transition to STANDBY for FIFO reset: %s", esp_err_to_name(err));
        return err;
    }
    ESP_LOGI(TAG, "SX1276 FIFO pointer reset ready (FifoTxBaseAddr = 0x%02X)", SX1276_REG_FIFO_TX_BASE_ADDR);
    return ESP_OK;
}
