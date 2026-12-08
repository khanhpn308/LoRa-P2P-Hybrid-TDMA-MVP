#pragma once

#include <stdint.h>
#include <stdbool.h>
#include "esp_err.h"
#include "sdkconfig.h"

#ifdef __cplusplus
extern "C" {
#endif

#ifdef CONFIG_NODE_ARQ_MAX_RETRIES
#define NODE_ARQ_MAX_RETRIES       ((uint8_t)CONFIG_NODE_ARQ_MAX_RETRIES)
#else
#define NODE_ARQ_MAX_RETRIES       3U
#endif

#ifdef CONFIG_NODE_ARQ_BACKOFF_MIN_MS
#define NODE_ARQ_BACKOFF_MIN_MS    ((uint32_t)CONFIG_NODE_ARQ_BACKOFF_MIN_MS)
#else
#define NODE_ARQ_BACKOFF_MIN_MS    200U
#endif

#ifdef CONFIG_NODE_ARQ_BACKOFF_MAX_MS
#define NODE_ARQ_BACKOFF_MAX_MS    ((uint32_t)CONFIG_NODE_ARQ_BACKOFF_MAX_MS)
#else
#define NODE_ARQ_BACKOFF_MAX_MS    1600U
#endif

/**
 * @brief Compute the exponential ARQ contention window span in milliseconds for a retry attempt.
 *
 * Pure, stateless calculation (task-context safe, no I/O, no heap allocation).
 * Returns span_k = min(NODE_ARQ_BACKOFF_MAX_MS - NODE_ARQ_BACKOFF_MIN_MS,
 *                      NODE_ARQ_BACKOFF_MIN_MS * 2^(k - 1))
 * where k = max(1, retry_attempt), or 0U when NODE_ARQ_BACKOFF_MAX_MS <= NODE_ARQ_BACKOFF_MIN_MS.
 *
 * @param[in] retry_attempt 1-based retry index (0 is treated as 1).
 * @return uint32_t Contention window span in milliseconds within [0, MAX - MIN].
 */
uint32_t node_get_arq_backoff_window_ms(uint8_t retry_attempt);

/**
 * @brief Deterministic pure helper computing bounded exponential random ARQ backoff in milliseconds.
 *
 * Pure, stateless calculation (no RNG call, no I/O, no heap allocation).
 * If max_ms <= min_ms, returns min_ms. Otherwise computes exponential span_k =
 * min(max_ms - min_ms, min_ms * 2^(max(1, retry_attempt) - 1)) without shift UB or
 * 32-bit overflow, and returns min_ms + uniform_jitter([0..span_k]) derived from random_value.
 *
 * @param[in] min_ms        Minimum backoff delay in milliseconds.
 * @param[in] max_ms        Maximum backoff ceiling in milliseconds.
 * @param[in] retry_attempt 1-based retry index (0 is treated as 1).
 * @param[in] random_value  Caller-supplied 32-bit uniform random value.
 * @return uint32_t Backoff duration in milliseconds (in [min_ms, max_ms] when max_ms >= min_ms,
 *         or min_ms when max_ms < min_ms).
 */
uint32_t node_calculate_arq_backoff_bounds_ms(uint32_t min_ms,
                                              uint32_t max_ms,
                                              uint8_t retry_attempt,
                                              uint32_t random_value);

/**
 * @brief Calculate exponential random ARQ backoff time in milliseconds for retry_attempt.
 *
 * Task-context helper calling esp_random() with configured [NODE_ARQ_BACKOFF_MIN_MS,
 * NODE_ARQ_BACKOFF_MAX_MS] bounds (default: retry 1 -> [200..400] ms, retry 2 -> [200..600] ms,
 * retry 3 -> [200..1000] ms, retry 4+ -> [200..1600] ms).
 *
 * @param[in] retry_attempt 1-based retry index (0 is treated as 1).
 * @return uint32_t Random backoff duration in milliseconds.
 */
uint32_t node_calculate_arq_backoff_retry_ms(uint8_t retry_attempt);

/**
 * @brief Calculate first-retry random ARQ backoff time in milliseconds (backward-compatible wrapper).
 *
 * Equivalent to node_calculate_arq_backoff_retry_ms(1U).
 *
 * @return uint32_t Random backoff duration in milliseconds for retry attempt 1.
 */
uint32_t node_calculate_arq_backoff_ms(void);

/**
 * @brief Check if another retransmission attempt is permitted under ARQ policy.
 *
 * @param tx_retries Current retry count.
 * @param tx_max Maximum allowed retries (threshold).
 * @return true if tx_retries < tx_max, false otherwise.
 */
bool node_arq_should_retry(uint8_t tx_retries, uint8_t tx_max);

/**
 * @brief Reset SX1276 FIFO pointer to TX base address (FifoTxBaseAddr = 0x80).
 *
 * Transitions the transceiver into STANDBY mode via Radio Owner, guaranteeing
 * that subsequent sx1276_tx sets RegFifoAddrPtr to RegFifoTxBaseAddr (0x80)
 * before writing the payload, avoiding corrupted/stale offsets from previous RX windows.
 *
 * Authority: Semtech SX1276 Datasheet & docs/hardware/sx1276/SX1276_DRIVER_OPERATIONS.md.
 *
 * @return ESP_OK on success, or ESP-IDF error code from driver.
 */
esp_err_t node_reset_sx1276_fifo_tx_ptr(void);

#ifdef __cplusplus
}
#endif
