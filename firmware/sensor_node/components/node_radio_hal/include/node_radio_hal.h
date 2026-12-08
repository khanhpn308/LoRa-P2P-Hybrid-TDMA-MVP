#pragma once

#include <stdint.h>
#include <stddef.h>
#include "esp_err.h"
#include "node_v2_join.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Populate node_v2_join_radio_hal_t callback structure with production Radio HAL implementations.
 *
 * @param[out] out_hal Pointer to node_v2_join_radio_hal_t structure to fill.
 * @return esp_err_t ESP_OK on success, ESP_ERR_INVALID_ARG if out_hal is NULL.
 */
esp_err_t node_radio_hal_get_join_hal(node_v2_join_radio_hal_t *out_hal);

/**
 * @brief Put radio in continuous RX mode after draining bounded stale frames from the RX queue.
 *
 * Execution context: Task-context only (serializes via SX1276 Radio Owner).
 *
 * @param[in] timeout_ms Listen timeout parameter in milliseconds (unused in continuous RX transition).
 * @return esp_err_t Result from sx1276_start_rx_continuous().
 */
esp_err_t node_radio_hal_rx_single(uint32_t timeout_ms);

/**
 * @brief Read a received frame from the radio RX queue within the specified timeout.
 *
 * Execution context: Task-context only.
 * Ownership & bounds: Caller owns @p out_buf (capacity >= CONFIG_SX1276_HOST_RX_BUFFER_SIZE bytes)
 * and @p out_len for the duration of the call. Validates frame length <= driver payload capacity
 * before copying.
 *
 * @param[out] out_buf Destination buffer for frame payload (non-NULL, >= CONFIG_SX1276_HOST_RX_BUFFER_SIZE bytes).
 * @param[out] out_len Pointer to store length in bytes of received payload (non-NULL; set to 0 on error).
 * @param[in]  wait_ms Maximum time to wait in milliseconds.
 * @return esp_err_t ESP_OK if frame received, ESP_ERR_INVALID_ARG if args NULL,
 *         ESP_ERR_INVALID_SIZE if frame exceeds payload buffer capacity, or timeout/driver error.
 */
esp_err_t node_radio_hal_read_frame(uint8_t *out_buf, size_t *out_len, uint32_t wait_ms);

/**
 * @brief Return monotonic local timestamp in milliseconds.
 *
 * Wraps (uint32_t)(esp_timer_get_time() / 1000ULL) for wrap-safe elapsed-time deadline checks.
 * Execution context: Task-context (nonblocking monotonic clock read, no heap or pointer ownership).
 *
 * @return uint32_t Current monotonic time in milliseconds (modulo 2^32).
 */
uint32_t node_radio_hal_get_time_ms(void);

#ifdef __cplusplus
}
#endif
