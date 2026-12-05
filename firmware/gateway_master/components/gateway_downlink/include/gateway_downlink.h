#pragma once

#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"
#include "gateway_v2_join.h"

#ifdef __cplusplus
extern "C" {
#endif

#define GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN (4U)

/**
 * @brief Initialize Gateway Downlink subsystem and static test-mode worker queue/task.
 *
 * Stores `join_engine` (borrowed non-owning pointer retained for gateway lifetime) and
 * statically creates the bounded `DOWN_TEST_MODE` worker queue (`GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN`)
 * and dedicated worker task (`MEM-001`, `MEM-002`, `RTOS-002`, `RTOS-005`). Safe to call
 * idempotently after successful initialization.
 *
 * @param[in] join_engine Borrowed pointer to initialized Gateway V2 Join Engine (may be NULL
 *                        in unit tests that only exercise test-mode worker paths).
 * @return ESP_OK on success, or ESP_ERR_NO_MEM if static queue/task creation fails.
 * @note Task context only; must be called during startup before serving downlink requests.
 */
esp_err_t gateway_downlink_init(gateway_v2_join_engine_t *join_engine);
void gateway_downlink_register_callbacks(void);

/**
 * @brief Return cumulative count of dropped `DOWN_TEST_MODE` requests.
 *
 * Incremented (saturating at `UINT32_MAX`) whenever a valid `DOWN_TEST_MODE` trigger
 * is dropped because the downlink worker is uninitialized or the bounded worker queue
 * (`GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN`) is full (`MEM-006`, `ERR-004`). Invalid payloads
 * are rejected before enqueue and do not increment this counter.
 *
 * @return Cumulative saturating drop count.
 * @note Thread-safe atomic read from any task context.
 */
uint32_t gateway_downlink_get_test_mode_dropped_count(void);

void on_downlink_session_key(const uint8_t *data, size_t len);
void on_downlink_schedule(const uint8_t *data, size_t len);
void on_downlink_join_grant(const uint8_t *data, size_t len);
void on_downlink_join_wait(const uint8_t *data, size_t len);
void on_downlink_join_reject(const uint8_t *data, size_t len);
void on_downlink_node_revoke(const uint8_t *data, size_t len);

/**
 * @brief Handle lab-only MQTT downlink test-mode broadcast trigger without blocking MQTT task.
 *
 * Implements `gateway_downlink_test_mode_cb_t` (`void (*)(const uint8_t *, size_t)`).
 * Enforces fail-closed payload validation (`data != NULL`, `len == 1`, `data[0] == 0x53`),
 * then performs a strictly non-blocking enqueue (`xTicksToWait == 0`) into the bounded
 * static worker queue (`GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN`). Uninitialized or queue-full
 * conditions drop the request fail-closed and increment the saturating drop counter
 * (`gateway_downlink_get_test_mode_dropped_count`, `MEM-006`, `ERR-004`).
 *
 * The dedicated worker task (`gateway_downlink_worker_task`) executes radio operations off the
 * MQTT client task (`RTOS-005`): checks local RF airtime admission (`airtime_policy_check`,
 * `RAD-006`), transmits the static-lifetime 1-byte `[0x53]` frame via Single SX1276 Radio Owner
 * (`sx1276_tx`, `RTOS-001`, `MEM-005`), conservatively records TX airtime (`airtime_policy_record_tx`)
 * on both `ESP_OK` and `ESP_ERR_TIMEOUT` (`RAD-006`, skipping only pre-emission errors),
 * unconditionally restores Continuous RX 24/7 (`sx1276_start_rx_continuous`, `ADR-0004`) with
 * bounded soft retries (`ERR-002`), escalates to serialized Radio Owner reinitialization
 * (`sx1276_reinit_after_wake`, `ERR-005`) if soft retries are exhausted, and propagates
 * persistent recovery failure or recovery clearance via `gateway_liveness_set_radio_fault()`.
 *
 * @param[in] data Borrowed read-only payload buffer (caller retains ownership; valid only
 *                 for the duration of this callback invocation).
 * @param[in] len  Payload length in bytes (must equal LORA_MAC_V2_LEN_DOWN_TEST_MODE == 1).
 * @note Dispatched from MQTT client TASK context only (must NOT be called from ISR; not IRAM-safe).
 */
void gateway_downlink_test_mode_callback(const uint8_t *data, size_t len);

#ifndef ESP_PLATFORM
/**
 * @brief Host-unit-test-only reset hook for clean state isolation between test scenarios.
 *
 * Not compiled into ESP-IDF firmware targets.
 */
void gateway_downlink_test_reset(void);
#endif /* !ESP_PLATFORM */

#ifdef __cplusplus
}
#endif
