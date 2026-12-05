#include "gateway_downlink.h"

#include <limits.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "sx1276_driver.h"
#include "airtime_policy.h"
#include "lora_mac.h"
#include "gateway_transport.h"
#include "gateway_session_mgr.h"
#include "gateway_liveness.h"

/* Conservative VN920 fallback ToA for 1-byte DOWN_TEST_MODE:
 * covers up to SF8/BW125/CR4-5 explicit header + CRC + 8-symbol preamble (~51.712 ms),
 * and is conservative for SF7 (~25.856 ms). */
#define GATEWAY_DOWNLINK_TEST_MODE_FALLBACK_TOA_MS (52U)

static const char *TAG = "gateway_master";

typedef struct {
    uint8_t frame_type;
} gateway_downlink_test_mode_req_t;

/* Worker stack budget (ESP-IDF StackType_t == uint8_t, bytes; matches transport_task):
 *   - ~1032 B gateway_outbound_msg_t on stack during persistent radio-fault escalation
 *     (gateway_liveness_set_radio_fault -> gateway_heartbeat_timer_cb ->
 *      gateway_transport_publish_heartbeat -> enqueue_outbound)
 *   - ~1500-2200 B ESP_LOG* vprintf formatting frames
 *   - gateway_wifi_get_rssi() + sx1276_calculate_toa_us() (FPU save) + FreeRTOS frame
 * Pending HIL uxTaskGetStackHighWaterMark() verification per MEM-007. */
#define GATEWAY_DOWNLINK_WORKER_STACK_SIZE_BYTES   (8192U)
#define GATEWAY_DOWNLINK_WORKER_PRIORITY           (4U)
#define GATEWAY_DOWNLINK_RX_RESTORE_MAX_ATTEMPTS   (3U)
#define GATEWAY_DOWNLINK_RX_RESTORE_RETRY_DELAY_MS (20U)

static gateway_v2_join_engine_t *s_join_engine_ptr = NULL;

/* Static FreeRTOS queue and dedicated worker task storage (MEM-001, MEM-002, RTOS-002, RTOS-005). */
static StaticQueue_t s_test_mode_queue_struct;
static uint8_t s_test_mode_queue_storage[GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN * sizeof(gateway_downlink_test_mode_req_t)];
static QueueHandle_t s_test_mode_queue_handle = NULL;

static StackType_t s_downlink_worker_stack[GATEWAY_DOWNLINK_WORKER_STACK_SIZE_BYTES];
static StaticTask_t s_downlink_worker_tcb;
static TaskHandle_t s_downlink_worker_task = NULL;

static _Atomic bool s_worker_ready = false;
static _Atomic uint32_t s_test_mode_dropped_count = 0U;

static void gateway_downlink_worker_task(void *pvParameters);

static void gateway_downlink_increment_test_mode_dropped(void)
{
    uint32_t current = atomic_load_explicit(&s_test_mode_dropped_count, memory_order_relaxed);
    while (current < UINT32_MAX) {
        if (atomic_compare_exchange_weak_explicit(
                &s_test_mode_dropped_count,
                &current,
                current + 1U,
                memory_order_relaxed,
                memory_order_relaxed)) {
            break;
        }
    }
}

uint32_t gateway_downlink_get_test_mode_dropped_count(void)
{
    return atomic_load_explicit(&s_test_mode_dropped_count, memory_order_acquire);
}

esp_err_t gateway_downlink_init(gateway_v2_join_engine_t *join_engine)
{
    s_join_engine_ptr = join_engine;

    if (atomic_load_explicit(&s_worker_ready, memory_order_acquire)) {
        return ESP_OK;
    }

    QueueHandle_t queue = xQueueCreateStatic(
        GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN,
        sizeof(gateway_downlink_test_mode_req_t),
        s_test_mode_queue_storage,
        &s_test_mode_queue_struct);
    if (queue == NULL) {
        ESP_LOGE(TAG, "Failed to create static downlink test-mode queue");
        return ESP_ERR_NO_MEM;
    }

    TaskHandle_t task = xTaskCreateStatic(
        gateway_downlink_worker_task,
        "gw_dl_worker",
        GATEWAY_DOWNLINK_WORKER_STACK_SIZE_BYTES,
        (void *)queue,
        GATEWAY_DOWNLINK_WORKER_PRIORITY,
        s_downlink_worker_stack,
        &s_downlink_worker_tcb);
    if (task == NULL) {
        s_test_mode_queue_handle = NULL;
        ESP_LOGE(TAG, "Failed to create static downlink worker task");
        return ESP_ERR_NO_MEM;
    }

    s_test_mode_queue_handle = queue;
    s_downlink_worker_task = task;
    atomic_store_explicit(&s_worker_ready, true, memory_order_release);
    return ESP_OK;
}

void on_downlink_session_key(const uint8_t *data, size_t len)
{
    (void)data;
    (void)len;
    ESP_LOGI(TAG, "Downlink session-key-install received (%zu bytes)", len);
}

void on_downlink_schedule(const uint8_t *data, size_t len)
{
    (void)data;
    (void)len;
    ESP_LOGI(TAG, "Downlink schedule received (%zu bytes)", len);
}

void on_downlink_join_grant(const uint8_t *data, size_t len)
{
    if (data == NULL || len == 0 || s_join_engine_ptr == NULL) return;
    char buf[256];
    if (len >= sizeof(buf)) len = sizeof(buf) - 1;
    memcpy(buf, data, len);
    buf[len] = '\0';
    ESP_LOGI(TAG, "[DOWNLINK JOIN_GRANT] Received from Backend: %s", buf);

    /* Parse device_mac */
    const char *mac_ptr = strstr(buf, "\"device_mac\":\"");
    if (!mac_ptr) return;
    mac_ptr += 14;
    uint8_t mac[6];
    for (int i = 0; i < 6; i++) {
        unsigned int byte_val = 0;
        if (sscanf(mac_ptr + (i * 2), "%02x", &byte_val) != 1) {
            return;
        }
        mac[i] = (uint8_t)byte_val;
    }

    /* Parse node_id */
    const char *id_ptr = strstr(buf, "\"node_id\":");
    if (!id_ptr) return;
    id_ptr += 10;
    int assigned_id = atoi(id_ptr);
    if (assigned_id <= 0 || assigned_id > 254) return;

    approved_node_entry_t *entry = find_or_create_node_entry(mac);
    if (entry) {
        entry->node_id = (uint8_t)assigned_id;
        entry->approved = true;
        gateway_session_mgr_clear_revocation(entry->node_id);
        ESP_LOGI(TAG, "[APPROVED] Node %02X:%02X:%02X:%02X:%02X:%02X approved by User! Assigned Node ID #%u",
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], entry->node_id);

        /* If we have a cached hello frame waiting, send grant now! */
        if (entry->has_cached_hello) {
            uint8_t grant_buf[LORA_MAC_V2_LEN_DOWN_JOIN_GRANT];
            size_t grant_len = 0;
            uint64_t now_us = (uint64_t)esp_timer_get_time();
            float snr_f = (float)entry->cached_snr / 4.0f;

            esp_err_t h_err = gateway_v2_join_handle_hello_with_id(
                s_join_engine_ptr,
                entry->cached_hello,
                LORA_MAC_V2_LEN_UP_JOIN_HELLO,
                entry->cached_rssi,
                snr_f,
                now_us,
                NULL,
                entry->node_id,
                grant_buf,
                &grant_len
            );
            if (h_err == ESP_OK) {
                vTaskDelay(pdMS_TO_TICKS(40));
                ESP_LOGI(TAG, "[JOIN TX] Transmitting DOWN_JOIN_GRANT (%zu bytes) to Node #%u...", grant_len, entry->node_id);
                esp_err_t tx_err = sx1276_tx(grant_buf, (uint8_t)grant_len, pdMS_TO_TICKS(300));
                if (tx_err == ESP_OK) {
                    ESP_LOGI(TAG, "[JOIN TX] DOWN_JOIN_GRANT transmitted successfully for Node #%u", entry->node_id);
                } else {
                    ESP_LOGE(TAG, "[JOIN TX] Failed to transmit DOWN_JOIN_GRANT: %s", esp_err_to_name(tx_err));
                }
                (void)gateway_save_node_session(entry->node_id);
            } else {
                ESP_LOGE(TAG, "[JOIN TX] Failed to handle UP_JOIN_HELLO with ID: %s", esp_err_to_name(h_err));
            }
            entry->has_cached_hello = false;
        } else {
            ESP_LOGW(TAG, "[JOIN TX] No cached UP_JOIN_HELLO for MAC %02X:%02X:%02X:%02X:%02X:%02X, cannot send DOWN_JOIN_GRANT",
                     mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
        }

        /* Re-enable 24/7 continuous RX on Gateway to receive retries or subsequent frames */
        (void)sx1276_start_rx_continuous();
    }
}

void on_downlink_join_wait(const uint8_t *data, size_t len)
{
    if (data == NULL || len == 0 || s_join_engine_ptr == NULL) return;
    char buf[256];
    if (len >= sizeof(buf)) len = sizeof(buf) - 1;
    memcpy(buf, data, len);
    buf[len] = '\0';
    ESP_LOGI(TAG, "[DOWNLINK JOIN_WAIT] Received from Backend: %s", buf);

    /* Parse device_mac */
    const char *mac_ptr = strstr(buf, "\"device_mac\":\"");
    if (!mac_ptr) return;
    mac_ptr += 14;
    uint8_t mac[6];
    for (int i = 0; i < 6; i++) {
        unsigned int byte_val = 0;
        if (sscanf(mac_ptr + (i * 2), "%02x", &byte_val) != 1) {
            return;
        }
        mac[i] = (uint8_t)byte_val;
    }

    /* Optional auth_tag parsing */
    uint8_t auth_tag[8];
    bool has_auth_tag = false;
    const char *tag_ptr = strstr(buf, "\"auth_tag\":\"");
    if (tag_ptr) {
        tag_ptr += 12;
        int parsed = 0;
        for (int i = 0; i < 8; i++) {
            unsigned int byte_val = 0;
            if (sscanf(tag_ptr + (i * 2), "%02x", &byte_val) == 1) {
                auth_tag[i] = (uint8_t)byte_val;
                parsed++;
            }
        }
        if (parsed == 8) {
            has_auth_tag = true;
        }
    }

    approved_node_entry_t *entry = find_or_create_node_entry(mac);
    if (entry && entry->has_cached_hello) {
        uint8_t wait_buf[LORA_MAC_V2_LEN_DOWN_JOIN_WAIT];
        size_t wait_len = 0;

        esp_err_t b_err = gateway_v2_join_build_wait(
            s_join_engine_ptr,
            entry->cached_hello,
            LORA_MAC_V2_LEN_UP_JOIN_HELLO,
            has_auth_tag ? auth_tag : NULL,
            wait_buf,
            &wait_len
        );
        if (b_err == ESP_OK) {
            /* Allow Node time to switch from TX to RX (RF turnaround margin) */
            vTaskDelay(pdMS_TO_TICKS(40));
            ESP_LOGI(TAG, "[JOIN TX] Transmitting DOWN_JOIN_WAIT (%zu bytes) to MAC %02X:%02X:%02X:%02X:%02X:%02X...",
                     wait_len, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
            esp_err_t tx_err = sx1276_tx(wait_buf, (uint8_t)wait_len, pdMS_TO_TICKS(300));
            if (tx_err == ESP_OK) {
                ESP_LOGI(TAG, "[JOIN TX] DOWN_JOIN_WAIT transmitted successfully for MAC %02X:%02X:%02X:%02X:%02X:%02X",
                         mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
            } else {
                ESP_LOGE(TAG, "[JOIN TX] Failed to transmit DOWN_JOIN_WAIT: %s", esp_err_to_name(tx_err));
            }
        } else {
            ESP_LOGE(TAG, "[JOIN TX] Failed to build DOWN_JOIN_WAIT: %s", esp_err_to_name(b_err));
        }
    } else {
        ESP_LOGW(TAG, "[JOIN TX] No cached UP_JOIN_HELLO for MAC %02X:%02X:%02X:%02X:%02X:%02X, cannot send DOWN_JOIN_WAIT",
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    }

    /* Re-enable 24/7 continuous RX on Gateway immediately (stateless radio bridge) */
    (void)sx1276_start_rx_continuous();
}

void on_downlink_join_reject(const uint8_t *data, size_t len)
{
    if (data == NULL || len == 0 || s_join_engine_ptr == NULL) return;
    char buf[256];
    if (len >= sizeof(buf)) len = sizeof(buf) - 1;
    memcpy(buf, data, len);
    buf[len] = '\0';
    ESP_LOGI(TAG, "[DOWNLINK JOIN_REJECT] Received from Backend: %s", buf);

    /* Parse device_mac */
    const char *mac_ptr = strstr(buf, "\"device_mac\":\"");
    if (!mac_ptr) return;
    mac_ptr += 14;
    uint8_t mac[6];
    for (int i = 0; i < 6; i++) {
        unsigned int byte_val = 0;
        if (sscanf(mac_ptr + (i * 2), "%02x", &byte_val) != 1) {
            return;
        }
        mac[i] = (uint8_t)byte_val;
    }

    /* Optional auth_tag parsing */
    uint8_t auth_tag[8];
    bool has_auth_tag = false;
    const char *tag_ptr = strstr(buf, "\"auth_tag\":\"");
    if (tag_ptr) {
        tag_ptr += 12;
        int parsed = 0;
        for (int i = 0; i < 8; i++) {
            unsigned int byte_val = 0;
            if (sscanf(tag_ptr + (i * 2), "%02x", &byte_val) == 1) {
                auth_tag[i] = (uint8_t)byte_val;
                parsed++;
            }
        }
        if (parsed == 8) {
            has_auth_tag = true;
        }
    }

    approved_node_entry_t *entry = find_or_create_node_entry(mac);
    if (entry) {
        if (entry->has_cached_hello) {
            uint8_t reject_buf[LORA_MAC_V2_LEN_DOWN_JOIN_REJECT];
            size_t reject_len = 0;

            esp_err_t b_err = gateway_v2_join_build_reject(
                s_join_engine_ptr,
                entry->cached_hello,
                LORA_MAC_V2_LEN_UP_JOIN_HELLO,
                has_auth_tag ? auth_tag : NULL,
                reject_buf,
                &reject_len
            );
            if (b_err == ESP_OK) {
                /* Allow Node time to switch from TX to RX (RF turnaround margin) */
                vTaskDelay(pdMS_TO_TICKS(40));
                ESP_LOGI(TAG, "[JOIN TX] Transmitting DOWN_JOIN_REJECT (%zu bytes) to MAC %02X:%02X:%02X:%02X:%02X:%02X...",
                         reject_len, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
                esp_err_t tx_err = sx1276_tx(reject_buf, (uint8_t)reject_len, pdMS_TO_TICKS(300));
                if (tx_err == ESP_OK) {
                    ESP_LOGI(TAG, "[JOIN TX] DOWN_JOIN_REJECT transmitted successfully for MAC %02X:%02X:%02X:%02X:%02X:%02X",
                             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
                } else {
                    ESP_LOGE(TAG, "[JOIN TX] Failed to transmit DOWN_JOIN_REJECT: %s", esp_err_to_name(tx_err));
                }
            } else {
                ESP_LOGE(TAG, "[JOIN TX] Failed to build DOWN_JOIN_REJECT: %s", esp_err_to_name(b_err));
            }
            entry->has_cached_hello = false;
        } else {
            ESP_LOGW(TAG, "[JOIN TX] No cached UP_JOIN_HELLO for MAC %02X:%02X:%02X:%02X:%02X:%02X, cannot send DOWN_JOIN_REJECT",
                     mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
        }
        /* Clear cached hello and approval on reject */
        entry->approved = false;
    }

    /* Re-enable 24/7 continuous RX on Gateway immediately (stateless radio bridge) */
    (void)sx1276_start_rx_continuous();
}

void on_downlink_node_revoke(const uint8_t *data, size_t len)
{
    if (data == NULL || len == 0) return;
    char buf[256];
    if (len >= sizeof(buf)) len = sizeof(buf) - 1;
    memcpy(buf, data, len);
    buf[len] = '\0';
    ESP_LOGI(TAG, "[DOWNLINK NODE_REVOKE] Received from Backend: %s", buf);

    /* Parse node_id from {"node_id": X} */
    const char *id_ptr = strstr(buf, "\"node_id\":");
    if (!id_ptr) return;
    id_ptr += 10;
    while (*id_ptr == ' ' || *id_ptr == '\t') id_ptr++;
    int node_id_val = atoi(id_ptr);
    if (node_id_val <= 0 || node_id_val >= MAX_REVOKED_NODES) {
        ESP_LOGW(TAG, "[DOWNLINK NODE_REVOKE] Invalid node_id: %d", node_id_val);
        return;
    }
    uint8_t node_id = (uint8_t)node_id_val;

    gateway_session_mgr_revoke_node(node_id);
}

static uint32_t gateway_downlink_test_mode_toa_ms(void)
{
#ifdef ESP_PLATFORM
    sx1276_phy_config_t phy_cfg;
    uint32_t toa_us = 0U;
    if (sx1276_get_default_phy_config(&phy_cfg) == ESP_OK &&
        sx1276_calculate_toa_us(&phy_cfg, (uint8_t)LORA_MAC_V2_LEN_DOWN_TEST_MODE, &toa_us) == ESP_OK &&
        toa_us > 0U) {
        uint32_t toa_ms = (toa_us / 1000U) + (((toa_us % 1000U) != 0U) ? 1U : 0U);
        return (toa_ms >= 1U) ? toa_ms : 1U;
    }
#endif
    return GATEWAY_DOWNLINK_TEST_MODE_FALLBACK_TOA_MS;
}

static void gateway_downlink_execute_test_mode_tx(void)
{
    uint32_t toa_ms = gateway_downlink_test_mode_toa_ms();
    esp_err_t airtime_err = airtime_policy_check(toa_ms);
    if (airtime_err != ESP_OK) {
        ESP_LOGW(TAG,
                 "[TEST_MODE TX] Denied by local airtime policy (toa_ms=%lu, err=%s); skipping RF TX",
                 (unsigned long)toa_ms, esp_err_to_name(airtime_err));
        return;
    }

    /* Static-lifetime canonical frame avoids passing transient buffer to SPI TX (MEM-005). */
    static const uint8_t k_down_test_mode_frame[LORA_MAC_V2_LEN_DOWN_TEST_MODE] = {
        (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE,
    };

    ESP_LOGI(TAG, "[TEST_MODE TX] Broadcasting lab-only DOWN_TEST_MODE (0x%02X, %u byte, toa=%lu ms)...",
             (unsigned int)k_down_test_mode_frame[0],
             (unsigned int)LORA_MAC_V2_LEN_DOWN_TEST_MODE,
             (unsigned long)toa_ms);
    esp_err_t tx_err = sx1276_tx(k_down_test_mode_frame,
                                 (uint8_t)LORA_MAC_V2_LEN_DOWN_TEST_MODE,
                                 pdMS_TO_TICKS(300));
    /* Conservative RAD-006 accounting: only skip airtime accounting on guaranteed
     * pre-emission rejections (invalid arg/state or fail-closed TX gate). Any other
     * outcome (ESP_OK, ESP_ERR_TIMEOUT, ESP_FAIL/SPI fault during TX or TxDone clear)
     * cannot rule out RF emission and MUST conservatively charge airtime. */
    const bool pre_emission_rejected = (tx_err == ESP_ERR_INVALID_ARG ||
                                        tx_err == ESP_ERR_INVALID_STATE ||
                                        tx_err == ESP_ERR_NOT_SUPPORTED);
    if (!pre_emission_rejected) {
        esp_err_t record_err = airtime_policy_record_tx(toa_ms);
        if (record_err != ESP_OK) {
            ESP_LOGW(TAG, "[TEST_MODE TX] Failed to record TX airtime (%lu ms): %s",
                     (unsigned long)toa_ms, esp_err_to_name(record_err));
        }
        if (tx_err == ESP_OK) {
            ESP_LOGI(TAG, "[TEST_MODE TX] DOWN_TEST_MODE broadcast transmitted successfully");
        } else if (tx_err == ESP_ERR_TIMEOUT) {
            ESP_LOGW(TAG,
                     "[TEST_MODE TX] DOWN_TEST_MODE TX timed out; conservatively recorded airtime (%lu ms)",
                     (unsigned long)toa_ms);
        } else {
            ESP_LOGW(TAG,
                     "[TEST_MODE TX] DOWN_TEST_MODE TX returned uncertain error (%s); conservatively recorded airtime (%lu ms)",
                     esp_err_to_name(tx_err), (unsigned long)toa_ms);
        }
    } else {
        ESP_LOGE(TAG, "[TEST_MODE TX] Failed to transmit DOWN_TEST_MODE before emission: %s",
                 esp_err_to_name(tx_err));
    }

    /* Unconditionally restore 24/7 Continuous RX per ADR-0004 with bounded soft retries (ERR-002). */
    esp_err_t rx_err = ESP_FAIL;
    for (uint32_t attempt = 0U; attempt < GATEWAY_DOWNLINK_RX_RESTORE_MAX_ATTEMPTS; attempt++) {
        rx_err = sx1276_start_rx_continuous();
        if (rx_err == ESP_OK) {
            gateway_liveness_set_radio_fault(false);
            return;
        }
        ESP_LOGE(TAG,
                 "[TEST_MODE TX] Failed to restore Continuous RX (attempt %u/%u): %s",
                 (unsigned int)(attempt + 1U),
                 (unsigned int)GATEWAY_DOWNLINK_RX_RESTORE_MAX_ATTEMPTS,
                 esp_err_to_name(rx_err));
        if (attempt + 1U < GATEWAY_DOWNLINK_RX_RESTORE_MAX_ATTEMPTS) {
            vTaskDelay(pdMS_TO_TICKS(GATEWAY_DOWNLINK_RX_RESTORE_RETRY_DELAY_MS));
        }
    }

    /* Escalate to serialized Single Radio Owner reset/reinit after soft budget exhaustion (ERR-005, RTOS-001). */
    ESP_LOGE(TAG,
             "[TEST_MODE TX] Exhausted soft Continuous RX restore budget after %u attempts (last_err=%s); escalating to Radio Owner reinit",
             (unsigned int)GATEWAY_DOWNLINK_RX_RESTORE_MAX_ATTEMPTS,
             esp_err_to_name(rx_err));
    esp_err_t reinit_err = sx1276_reinit_after_wake();
    if (reinit_err == ESP_OK) {
        rx_err = sx1276_start_rx_continuous();
        if (rx_err == ESP_OK) {
            ESP_LOGI(TAG, "[TEST_MODE TX] Recovered Continuous RX after Radio Owner reinit");
            gateway_liveness_set_radio_fault(false);
            return;
        }
        ESP_LOGE(TAG,
                 "[TEST_MODE TX] Post-reinit Continuous RX restore failed: %s",
                 esp_err_to_name(rx_err));
    } else {
        ESP_LOGE(TAG,
                 "[TEST_MODE TX] Radio Owner reinit escalation failed: %s",
                 esp_err_to_name(reinit_err));
    }

    gateway_liveness_set_radio_fault(true);
}

static void gateway_downlink_worker_task(void *pvParameters)
{
    QueueHandle_t queue = (QueueHandle_t)pvParameters;
    gateway_downlink_test_mode_req_t req;

    for (;;) {
        if (queue != NULL && xQueueReceive(queue, &req, portMAX_DELAY) == pdTRUE) {
            if (req.frame_type == (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE) {
                gateway_downlink_execute_test_mode_tx();
            } else {
                ESP_LOGW(TAG, "[TEST_MODE WORKER] Dropping unexpected request type 0x%02X",
                         (unsigned int)req.frame_type);
            }
        }
    }
}

void gateway_downlink_test_mode_callback(const uint8_t *data, size_t len)
{
    if (data == NULL || len != LORA_MAC_V2_LEN_DOWN_TEST_MODE ||
        data[0] != (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE) {
        ESP_LOGW(TAG, "[DOWNLINK TEST_MODE] Rejecting invalid payload (data=%p, len=%zu)",
                 (const void *)data, len);
        return;
    }

    if (!atomic_load_explicit(&s_worker_ready, memory_order_acquire) ||
        s_test_mode_queue_handle == NULL) {
        gateway_downlink_increment_test_mode_dropped();
        ESP_LOGW(TAG,
                 "[DOWNLINK TEST_MODE] Worker not initialized; dropping request (dropped=%lu)",
                 (unsigned long)gateway_downlink_get_test_mode_dropped_count());
        return;
    }

    const gateway_downlink_test_mode_req_t req = {
        .frame_type = (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE,
    };
    /* Strictly non-blocking enqueue (timeout 0) to protect MQTT client task responsiveness (RTOS-005). */
    if (xQueueSend(s_test_mode_queue_handle, &req, 0) != pdTRUE) {
        gateway_downlink_increment_test_mode_dropped();
        ESP_LOGW(TAG,
                 "[DOWNLINK TEST_MODE] Queue full (cap=%u); dropping request (dropped=%lu)",
                 (unsigned int)GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN,
                 (unsigned long)gateway_downlink_get_test_mode_dropped_count());
        return;
    }
}

#ifndef ESP_PLATFORM
void gateway_downlink_test_reset(void)
{
    atomic_store_explicit(&s_worker_ready, false, memory_order_release);
    s_test_mode_queue_handle = NULL;
    s_downlink_worker_task = NULL;
    s_join_engine_ptr = NULL;
    atomic_store_explicit(&s_test_mode_dropped_count, 0U, memory_order_release);
    memset(&s_test_mode_queue_struct, 0, sizeof(s_test_mode_queue_struct));
    memset(s_test_mode_queue_storage, 0, sizeof(s_test_mode_queue_storage));
    memset(&s_downlink_worker_tcb, 0, sizeof(s_downlink_worker_tcb));
}
#endif

void gateway_downlink_register_callbacks(void)
{
    gateway_transport_register_session_key_callback(&on_downlink_session_key);
    gateway_transport_register_schedule_callback(&on_downlink_schedule);
    gateway_transport_register_join_grant_callback(&on_downlink_join_grant);
    gateway_transport_register_join_wait_callback(&on_downlink_join_wait);
    gateway_transport_register_join_reject_callback(&on_downlink_join_reject);
    gateway_transport_register_node_revoke_callback(&on_downlink_node_revoke);

    esp_err_t test_mode_reg_err = gateway_transport_register_test_mode_callback(&gateway_downlink_test_mode_callback);
    if (test_mode_reg_err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to register test-mode downlink callback: %s",
                 esp_err_to_name(test_mode_reg_err));
    }
}
