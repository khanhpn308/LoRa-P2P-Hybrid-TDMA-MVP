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
 * Enforces fail-closed validation (data != NULL, len == 1, data[0] == 0x53),
 * transmits the 1-byte broadcast frame via Single SX1276 Radio Owner using a
 * static-lifetime frame buffer (MEM-005), and unconditionally restores
 * Continuous RX 24/7 (ADR-0004) with bounded retries (ERR-002) regardless of
 * TX outcome.
 *
 * @param[in] data Borrowed read-only payload buffer (caller retains ownership).
 * @param[in] len  Payload length in bytes (must be LORA_MAC_V2_LEN_DOWN_TEST_MODE).
 * @note Task context only (must not be called from ISR).
 * @note Written C-012/C-018 naming exception: retains the `on_downlink_test_mode`
 *       symbol name to match existing sibling `on_downlink_*` declarations and
 *       Issue #492 AC; uniform `gateway_downlink_*` renaming and `RAD-006`
 *       `airtime_policy` integration are tracked in Issue #500.
 */
void on_downlink_test_mode(const uint8_t *data, size_t len);

#ifdef __cplusplus
}
#endif
