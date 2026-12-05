#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define MAX_LORA_TRACKED_NODES (32)

esp_err_t gateway_liveness_init(void);
esp_err_t gateway_liveness_start_timers(void);

void gateway_liveness_record_event(uint8_t node_id);
void gateway_liveness_record_node_alive(uint8_t node_id);
uint32_t gateway_liveness_get_rx_events_total(void);

/**
 * @brief Update Gateway LoRa radio fault status and propagate immediately on heartbeat.
 *
 * Thread-safe across FreeRTOS task contexts (`gateway_downlink_worker`, `esp_timer`,
 * `gateway_radio_rx_task`). Updates atomic fault state (`lora_ok` = bit 0 of
 * `gateway_heartbeat_pkt_t.flags`). When `faulted == true`, logs an error and, if
 * transport is connected, immediately publishes a non-blocking heartbeat with
 * `lora_ok = 0`. When clearing a previously asserted fault (`faulted == false` after
 * `true`), logs recovery and immediately publishes a non-blocking heartbeat with
 * `lora_ok = 1` if transport is connected.
 *
 * @param[in] faulted true to assert persistent radio fault (`lora_ok = 0`),
 *                    false to clear fault (`lora_ok = 1`).
 * @note Task context only (must NOT be called from ISR; not IRAM-safe).
 */
void gateway_liveness_set_radio_fault(bool faulted);

/**
 * @brief Query whether Gateway LoRa radio is currently reported healthy (`lora_ok`).
 *
 * Thread-safe atomic read. Returns `true` initially after `gateway_liveness_init()`
 * and whenever no radio fault is asserted; returns `false` while radio fault is active.
 *
 * @return true if radio is healthy (`lora_ok = 1`), false if radio faulted (`lora_ok = 0`).
 * @note Safe to call from any task context.
 */
bool gateway_liveness_is_radio_ok(void);

void gateway_heartbeat_timer_cb(void *arg);
void nodes_liveness_timer_cb(void *arg);
void gateway_liveness_on_transport_connection_status(bool connected);

#ifdef __cplusplus
}
#endif
