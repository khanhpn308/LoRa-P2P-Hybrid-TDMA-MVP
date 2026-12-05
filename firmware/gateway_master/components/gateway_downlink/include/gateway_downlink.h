#pragma once

#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"
#include "gateway_v2_join.h"

#ifdef __cplusplus
extern "C" {
#endif

esp_err_t gateway_downlink_init(gateway_v2_join_engine_t *join_engine);
void gateway_downlink_register_callbacks(void);

void on_downlink_session_key(const uint8_t *data, size_t len);
void on_downlink_schedule(const uint8_t *data, size_t len);
void on_downlink_join_grant(const uint8_t *data, size_t len);
void on_downlink_join_wait(const uint8_t *data, size_t len);
void on_downlink_join_reject(const uint8_t *data, size_t len);
void on_downlink_node_revoke(const uint8_t *data, size_t len);

/**
 * @brief Handle lab-only MQTT downlink test-mode broadcast trigger.
 *
 * Implements `gateway_downlink_test_mode_cb_t` (`void (*)(const uint8_t *, size_t)`).
 * Enforces fail-closed payload validation (`data != NULL`, `len == 1`, `data[0] == 0x53`),
 * checks local RF airtime admission (`airtime_policy_check`, RAD-006) before transmitting,
 * transmits the 1-byte `[0x53]` broadcast frame via Single SX1276 Radio Owner (`sx1276_tx`,
 * RTOS-001) using a static-lifetime TX buffer (MEM-005), records completed TX airtime
 * (`airtime_policy_record_tx`) only on `sx1276_tx() == ESP_OK`, and unconditionally
 * restores Continuous RX 24/7 (`sx1276_start_rx_continuous`, ADR-0004) with bounded
 * retries (ERR-002) after every TX attempt regardless of TX outcome.
 *
 * @param[in] data Borrowed read-only payload buffer (caller retains ownership; valid only
 *                 for the duration of this callback invocation).
 * @param[in] len  Payload length in bytes (must equal LORA_MAC_V2_LEN_DOWN_TEST_MODE == 1).
 * @note Dispatched from MQTT client TASK context only (must NOT be called from ISR; not IRAM-safe).
 */
void gateway_downlink_test_mode_callback(const uint8_t *data, size_t len);

#ifdef __cplusplus
}
#endif
