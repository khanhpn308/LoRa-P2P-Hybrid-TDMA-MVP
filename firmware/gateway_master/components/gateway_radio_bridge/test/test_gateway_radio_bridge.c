/*
 * Deterministic host unit tests for gateway_radio_bridge.c process_radio_frame().
 *
 * Compiles against the real production gateway_radio_bridge.c with minimal
 * local host mock headers and stubbed collaborators under strict C11 flags.
 *
 * Authority: Issue #497 (F6), Issue #538 (UP_EVENT ARQ dedup), C Coding Standard v2 (CPL-007/008, C-007/008).
 */

#include <assert.h>
#include <inttypes.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "esp_err.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "gateway_liveness.h"
#include "gateway_radio_bridge.h"
#include "gateway_rf_metrics.h"
#include "gateway_session_mgr.h"
#include "gateway_transport.h"
#include "gateway_v2_join.h"
#include "gateway_wal.h"
#include "lora_mac.h"
#include "lora_mac_crypto.h"
#include "sx1276_driver.h"

extern void gateway_radio_bridge_test_set_downlink_counter(uint32_t value);

/* =========================================================================
 * Mock state for deterministic verification
 * ========================================================================= */

const uint8_t DEFAULT_NONCE_PREFIX[8] = {0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08};

typedef enum {
    BRIDGE_EVT_WAL_PUSH = 1,
    BRIDGE_EVT_DELAY,
    BRIDGE_EVT_TX,
    BRIDGE_EVT_START_RX_CONT,
    BRIDGE_EVT_RF_METRICS,
    BRIDGE_EVT_PUBLISH_EVENT,
} bridge_call_event_t;

#define BRIDGE_CALL_LOG_MAX (32U)

typedef struct {
    esp_err_t confirm_ret;
    uint32_t  confirm_calls;
    uint8_t   confirm_finish_bytes[LORA_MAC_V2_LEN_DOWN_JOIN_FINISH];
    size_t    confirm_finish_len;

    esp_err_t join_ready_ret;
    uint32_t  join_ready_calls;

    esp_err_t key_lookup_ret;
    uint8_t   active_session_sel;
    bool      revoked_node;
    bool      revoked_info_null;
    gateway_revoked_node_info_t revoked_info;
    esp_err_t decrypt_ret;
    esp_err_t deser_ret;

    esp_err_t tx_ret;
    uint32_t  tx_calls;
    uint8_t   last_tx_buf[255];
    uint8_t   last_tx_len;
    TickType_t last_tx_timeout;
    uint8_t   last_ack_node_id;
    uint8_t   last_ack_session_sel;
    uint32_t  last_ack_frame_counter;
    uint32_t  last_ack_event_ref;

    uint32_t  start_rx_cont_calls;

    esp_err_t hb_ret;
    uint32_t  hb_calls;
    uint8_t   last_hb_buf[32];
    size_t    last_hb_len;

    esp_err_t wal_ret;
    uint32_t  wal_push_calls;
    gateway_wal_event_t last_wal_event;
    uint32_t  publish_event_calls;
    char      last_alert_payload[GATEWAY_TRANSPORT_MAX_PAYLOAD_LEN + 1U];
    size_t    last_alert_payload_len;
    uint64_t  rf_seq_counter;
    uint32_t  rf_metrics_calls;
    uint64_t  last_rf_metrics_seq;
    uint64_t  last_alert_block_seq;
    uint32_t  liveness_event_calls;
    uint8_t   last_liveness_node_id;

    uint32_t  delay_calls;
    TickType_t last_delay_ticks;

    bridge_call_event_t call_log[BRIDGE_CALL_LOG_MAX];
    size_t    call_log_count;
} bridge_mock_state_t;

static bridge_mock_state_t s_mock;
static gateway_v2_join_engine_t s_test_join_engine;
static gateway_wal_t s_test_wal;

static void record_call_event(bridge_call_event_t ev)
{
    if (s_mock.call_log_count < BRIDGE_CALL_LOG_MAX) {
        s_mock.call_log[s_mock.call_log_count++] = ev;
    }
}

static void clear_call_log(void)
{
    memset(s_mock.call_log, 0, sizeof(s_mock.call_log));
    s_mock.call_log_count = 0U;
}

static void reset_mock_state(void)
{
    memset(&s_mock, 0, sizeof(s_mock));
    s_mock.confirm_ret = ESP_OK;
    s_mock.join_ready_ret = ESP_OK;
    s_mock.key_lookup_ret = ESP_OK;
    s_mock.decrypt_ret = ESP_OK;
    s_mock.deser_ret = ESP_OK;
    s_mock.tx_ret = ESP_OK;
    s_mock.hb_ret = ESP_OK;
    s_mock.wal_ret = ESP_OK;
    s_mock.confirm_finish_len = LORA_MAC_V2_LEN_DOWN_JOIN_FINISH;
    for (size_t i = 0; i < LORA_MAC_V2_LEN_DOWN_JOIN_FINISH; i++) {
        s_mock.confirm_finish_bytes[i] = (uint8_t)(0xA0U + i);
    }
    s_mock.confirm_finish_bytes[0] = LORA_MAC_V2_TYPE_DOWN_JOIN_FINISH;

    memset(&s_test_join_engine, 0, sizeof(s_test_join_engine));
    memset(&s_test_wal, 0, sizeof(s_test_wal));

    gateway_radio_bridge_config_t cfg = {
        .join_engine = &s_test_join_engine,
        .wal = &s_test_wal,
        .gateway_id = "gw-test-01",
        .gateway_epoch = "01234567-89ab-cdef-0123-456789abcdef",
    };
    esp_err_t err = gateway_radio_bridge_init(&cfg);
    assert(err == ESP_OK);
}

/* =========================================================================
 * External collaborator stubs required by gateway_radio_bridge.c
 * ========================================================================= */

void vTaskDelay(TickType_t xTicksToDelay)
{
    s_mock.delay_calls++;
    s_mock.last_delay_ticks = xTicksToDelay;
    record_call_event(BRIDGE_EVT_DELAY);
}

TaskHandle_t xTaskCreateStatic(TaskFunction_t pxTaskCode,
                               const char *const pcName,
                               uint32_t ulStackDepth,
                               void *const pvParameters,
                               UBaseType_t uxPriority,
                               StackType_t *const puxStackBuffer,
                               StaticTask_t *const pxTaskBuffer)
{
    (void)pxTaskCode;
    (void)pcName;
    (void)ulStackDepth;
    (void)pvParameters;
    (void)uxPriority;
    (void)puxStackBuffer;
    return (TaskHandle_t)pxTaskBuffer;
}

int64_t esp_timer_get_time(void)
{
    return 1000000LL;
}

esp_err_t gateway_v2_join_handle_confirm(gateway_v2_join_engine_t *engine,
                                         const uint8_t *confirm_raw,
                                         size_t confirm_len,
                                         const uint8_t backend_finish_proof[16],
                                         uint8_t out_finish[LORA_MAC_V2_LEN_DOWN_JOIN_FINISH],
                                         size_t *out_finish_len)
{
    (void)engine;
    (void)confirm_raw;
    (void)confirm_len;
    (void)backend_finish_proof;
    s_mock.confirm_calls++;
    if (s_mock.confirm_ret == ESP_OK && out_finish != NULL && out_finish_len != NULL) {
        size_t copy_len = s_mock.confirm_finish_len;
        if (copy_len > LORA_MAC_V2_LEN_DOWN_JOIN_FINISH) {
            copy_len = LORA_MAC_V2_LEN_DOWN_JOIN_FINISH;
        }
        memcpy(out_finish, s_mock.confirm_finish_bytes, copy_len);
        *out_finish_len = copy_len;
    }
    return s_mock.confirm_ret;
}

esp_err_t gateway_v2_join_build_wait(gateway_v2_join_engine_t *engine,
                                     const uint8_t *hello_raw,
                                     size_t hello_len,
                                     const uint8_t auth_tag8[8],
                                     uint8_t out_wait[LORA_MAC_V2_LEN_DOWN_JOIN_WAIT],
                                     size_t *out_wait_len)
{
    (void)engine;
    (void)hello_raw;
    (void)hello_len;
    (void)auth_tag8;
    if (out_wait != NULL && out_wait_len != NULL) {
        memset(out_wait, 0, LORA_MAC_V2_LEN_DOWN_JOIN_WAIT);
        *out_wait_len = LORA_MAC_V2_LEN_DOWN_JOIN_WAIT;
    }
    return ESP_OK;
}

esp_err_t gateway_v2_join_handle_ready(gateway_v2_join_engine_t *engine,
                                       const uint8_t *ready_raw,
                                       size_t ready_len)
{
    (void)engine;
    (void)ready_raw;
    (void)ready_len;
    s_mock.join_ready_calls++;
    return s_mock.join_ready_ret;
}

esp_err_t sx1276_tx(const uint8_t *payload, uint8_t length, TickType_t timeout_ticks)
{
    s_mock.tx_calls++;
    s_mock.last_tx_len = length;
    s_mock.last_tx_timeout = timeout_ticks;
    record_call_event(BRIDGE_EVT_TX);
    if (payload != NULL && length > 0U) {
        memcpy(s_mock.last_tx_buf, payload, length);
        if (length == LORA_MAC_V2_LEN_DOWN_EVENT_ACK &&
            payload[0] == LORA_MAC_V2_TYPE_DOWN_EVENT_ACK) {
            s_mock.last_ack_node_id = payload[1];
            s_mock.last_ack_session_sel = payload[2];
            s_mock.last_ack_frame_counter = ((uint32_t)payload[3] << 24) |
                                            ((uint32_t)payload[4] << 16) |
                                            ((uint32_t)payload[5] << 8) |
                                            (uint32_t)payload[6];
            s_mock.last_ack_event_ref = ((uint32_t)payload[7] << 24) |
                                        ((uint32_t)payload[8] << 16) |
                                        ((uint32_t)payload[9] << 8) |
                                        (uint32_t)payload[10];
        }
    }
    return s_mock.tx_ret;
}

esp_err_t sx1276_start_rx_continuous(void)
{
    s_mock.start_rx_cont_calls++;
    record_call_event(BRIDGE_EVT_START_RX_CONT);
    return ESP_OK;
}

esp_err_t sx1276_read_frame(sx1276_rx_frame_t *out_frame, TickType_t wait_ticks)
{
    (void)out_frame;
    (void)wait_ticks;
    return ESP_ERR_TIMEOUT;
}

esp_err_t gateway_transport_publish_heartbeat(const uint8_t *payload, size_t len)
{
    s_mock.hb_calls++;
    s_mock.last_hb_len = len;
    if (payload != NULL && len > 0U) {
        size_t copy_len = len;
        if (copy_len > sizeof(s_mock.last_hb_buf)) {
            copy_len = sizeof(s_mock.last_hb_buf);
        }
        memcpy(s_mock.last_hb_buf, payload, copy_len);
    }
    return s_mock.hb_ret;
}

esp_err_t gateway_transport_publish_join_relay(const uint8_t *payload, size_t len)
{
    (void)payload;
    (void)len;
    return ESP_OK;
}

esp_err_t gateway_transport_publish_event(const uint8_t *payload, size_t len)
{
    s_mock.publish_event_calls++;
    record_call_event(BRIDGE_EVT_PUBLISH_EVENT);
    s_mock.last_alert_payload_len = 0U;
    s_mock.last_alert_payload[0] = '\0';
    if (payload != NULL && len > 0U) {
        size_t copy_len = len;
        if (copy_len > GATEWAY_TRANSPORT_MAX_PAYLOAD_LEN) {
            copy_len = GATEWAY_TRANSPORT_MAX_PAYLOAD_LEN;
        }
        memcpy(s_mock.last_alert_payload, payload, copy_len);
        s_mock.last_alert_payload[copy_len] = '\0';
        s_mock.last_alert_payload_len = copy_len;
    }
    return ESP_OK;
}

esp_err_t gateway_rf_metrics_init(const char *gateway_id, const char *gateway_epoch)
{
    (void)gateway_id;
    (void)gateway_epoch;
    return ESP_OK;
}

const char *gateway_rf_metrics_get_epoch(void)
{
    return "01234567-89ab-cdef-0123-456789abcdef";
}

uint64_t gateway_rf_metrics_next_seq(void)
{
    return ++s_mock.rf_seq_counter;
}

esp_err_t gateway_rf_metrics_record_and_publish_node_with_seq(uint8_t node_id,
                                                              uint8_t channel_idx,
                                                              int16_t rssi_dbm,
                                                              int8_t snr_db_quarter,
                                                              uint64_t rx_monotonic_us,
                                                              const char *source,
                                                              bool is_mic_verified,
                                                              uint64_t sample_seq)
{
    (void)node_id;
    (void)channel_idx;
    (void)rssi_dbm;
    (void)snr_db_quarter;
    (void)rx_monotonic_us;
    (void)source;
    (void)is_mic_verified;
    if (source == NULL || sample_seq == 0U) {
        return ESP_ERR_INVALID_ARG;
    }
    s_mock.rf_metrics_calls++;
    s_mock.last_rf_metrics_seq = sample_seq;
    record_call_event(BRIDGE_EVT_RF_METRICS);
    return ESP_OK;
}

esp_err_t gateway_rf_metrics_record_and_publish_node(uint8_t node_id,
                                                     uint8_t channel_idx,
                                                     int16_t rssi_dbm,
                                                     int8_t snr_db_quarter,
                                                     uint64_t rx_monotonic_us,
                                                     const char *source,
                                                     bool is_mic_verified,
                                                     uint64_t *out_sample_seq)
{
    uint64_t seq = gateway_rf_metrics_next_seq();
    if (out_sample_seq != NULL) {
        *out_sample_seq = seq;
    }
    return gateway_rf_metrics_record_and_publish_node_with_seq(node_id,
                                                               channel_idx,
                                                               rssi_dbm,
                                                               snr_db_quarter,
                                                               rx_monotonic_us,
                                                               source,
                                                               is_mic_verified,
                                                               seq);
}

esp_err_t gateway_rf_metrics_format_alert_block(char *buf,
                                                size_t buf_size,
                                                uint64_t sample_seq,
                                                uint64_t rx_monotonic_us,
                                                uint8_t channel_idx,
                                                int16_t rssi_dbm,
                                                int8_t snr_db_quarter)
{
    (void)rx_monotonic_us;
    (void)channel_idx;
    (void)rssi_dbm;
    (void)snr_db_quarter;
    s_mock.last_alert_block_seq = sample_seq;
    if (buf == NULL || buf_size == 0U) {
        return ESP_ERR_INVALID_ARG;
    }
    int n = snprintf(buf, buf_size, "\"rf\":{\"sample_seq\":\"%" PRIu64 "\"}", sample_seq);
    if (n < 0 || (size_t)n >= buf_size) {
        return ESP_ERR_INVALID_SIZE;
    }
    return ESP_OK;
}

esp_err_t gateway_rf_metrics_sample_and_publish_channel(void)
{
    return ESP_OK;
}

approved_node_entry_t *find_or_create_node_entry(const uint8_t mac[6])
{
    (void)mac;
    return NULL;
}

esp_err_t gateway_save_node_session(uint8_t node_id)
{
    (void)node_id;
    return ESP_OK;
}

void gateway_session_mgr_clear_revocation(uint8_t node_id)
{
    (void)node_id;
}

bool gateway_session_mgr_is_node_revoked(uint8_t node_id)
{
    (void)node_id;
    return s_mock.revoked_node;
}

gateway_revoked_node_info_t *gateway_session_mgr_get_revoked_info(uint8_t node_id)
{
    (void)node_id;
    if (!s_mock.revoked_node || s_mock.revoked_info_null) {
        return NULL;
    }
    return &s_mock.revoked_info;
}

esp_err_t hal_session_key_lookup(uint8_t node_id,
                                 uint8_t *out_session_sel,
                                 uint8_t out_k_session_up[16],
                                 uint8_t out_k_session_dl[16],
                                 uint8_t out_nonce_prefix[8])
{
    if (s_mock.key_lookup_ret != ESP_OK) {
        return s_mock.key_lookup_ret;
    }
    if (out_session_sel != NULL) {
        *out_session_sel = s_mock.active_session_sel;
    }
    if (out_k_session_up != NULL) {
        memset(out_k_session_up, (int)(0x10U + (node_id & 0x0FU)), 16U);
    }
    if (out_k_session_dl != NULL) {
        memset(out_k_session_dl, (int)(0x20U + (node_id & 0x0FU)), 16U);
    }
    if (out_nonce_prefix != NULL) {
        memcpy(out_nonce_prefix, DEFAULT_NONCE_PREFIX, 8U);
    }
    return ESP_OK;
}

void gateway_liveness_record_event(uint8_t node_id)
{
    s_mock.liveness_event_calls++;
    s_mock.last_liveness_node_id = node_id;
}

void gateway_liveness_record_node_alive(uint8_t node_id)
{
    (void)node_id;
}

esp_err_t gateway_wal_push(gateway_wal_t *wal, const gateway_wal_event_t *event)
{
    (void)wal;
    s_mock.wal_push_calls++;
    record_call_event(BRIDGE_EVT_WAL_PUSH);
    if (event != NULL) {
        s_mock.last_wal_event = *event;
    }
    return s_mock.wal_ret;
}

esp_err_t lora_mac_v2_header_parse(const uint8_t *raw_buf, size_t len, lora_mac_v2_header_t *out_hdr)
{
    if (raw_buf == NULL || out_hdr == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (len < LORA_MAC_V2_HEADER_LEN) {
        return ESP_ERR_INVALID_SIZE;
    }
    uint8_t ver_type = raw_buf[0];
    uint8_t version = (uint8_t)((ver_type >> 5) & 0x07U);
    if (version != LORA_MAC_V2_PROTOCOL_VERSION || ver_type < 0x40U || ver_type > 0x5FU) {
        return ESP_ERR_INVALID_VERSION;
    }
    out_hdr->ver_type = ver_type;
    out_hdr->node_id = raw_buf[1];
    out_hdr->session_sel = raw_buf[2];
    out_hdr->frame_counter = ((uint32_t)raw_buf[3] << 24) |
                             ((uint32_t)raw_buf[4] << 16) |
                             ((uint32_t)raw_buf[5] << 8) |
                             (uint32_t)raw_buf[6];
    return ESP_OK;
}

esp_err_t lora_mac_v2_header_encode(const lora_mac_v2_header_t *hdr,
                                    uint8_t *out_buf,
                                    size_t buf_size,
                                    size_t *out_written)
{
    if (hdr == NULL || out_buf == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (buf_size < LORA_MAC_V2_HEADER_LEN) {
        return ESP_ERR_NO_MEM;
    }
    uint8_t version = (uint8_t)((hdr->ver_type >> 5) & 0x07U);
    if (version != LORA_MAC_V2_PROTOCOL_VERSION) {
        return ESP_ERR_INVALID_ARG;
    }
    out_buf[0] = hdr->ver_type;
    out_buf[1] = hdr->node_id;
    out_buf[2] = hdr->session_sel;
    out_buf[3] = (uint8_t)((hdr->frame_counter >> 24) & 0xFFU);
    out_buf[4] = (uint8_t)((hdr->frame_counter >> 16) & 0xFFU);
    out_buf[5] = (uint8_t)((hdr->frame_counter >> 8) & 0xFFU);
    out_buf[6] = (uint8_t)(hdr->frame_counter & 0xFFU);
    if (out_written != NULL) {
        *out_written = LORA_MAC_V2_HEADER_LEN;
    }
    return ESP_OK;
}

esp_err_t lora_mac_v2_build_nonce(const uint8_t prefix[8],
                                  uint8_t direction,
                                  uint32_t frame_counter,
                                  uint8_t out_nonce[LORA_MAC_V2_CCM_NONCE_LEN])
{
    if (prefix == NULL || out_nonce == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (direction != LORA_MAC_V2_DIR_UPLINK && direction != LORA_MAC_V2_DIR_DOWNLINK) {
        return ESP_ERR_INVALID_ARG;
    }
    memcpy(out_nonce, prefix, 8U);
    out_nonce[8] = direction;
    out_nonce[9] = (uint8_t)((frame_counter >> 24) & 0xFFU);
    out_nonce[10] = (uint8_t)((frame_counter >> 16) & 0xFFU);
    out_nonce[11] = (uint8_t)((frame_counter >> 8) & 0xFFU);
    out_nonce[12] = (uint8_t)(frame_counter & 0xFFU);
    return ESP_OK;
}

esp_err_t lora_mac_v2_down_revoke_serialize(const lora_mac_v2_down_revoke_t *revoke,
                                            uint8_t *out_buf,
                                            size_t buf_size,
                                            size_t *out_written)
{
    if (revoke == NULL || out_buf == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (buf_size < 4U) {
        return ESP_ERR_NO_MEM;
    }
    out_buf[0] = (uint8_t)((revoke->revoke_reason >> 24) & 0xFFU);
    out_buf[1] = (uint8_t)((revoke->revoke_reason >> 16) & 0xFFU);
    out_buf[2] = (uint8_t)((revoke->revoke_reason >> 8) & 0xFFU);
    out_buf[3] = (uint8_t)(revoke->revoke_reason & 0xFFU);
    if (out_written != NULL) {
        *out_written = 4U;
    }
    return ESP_OK;
}

esp_err_t lora_mac_v2_up_event_deserialize(const uint8_t *buf,
                                           size_t len,
                                           lora_mac_v2_up_event_t *out_event)
{
    if (s_mock.deser_ret != ESP_OK) {
        return s_mock.deser_ret;
    }
    if (buf == NULL || out_event == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (len < 11U) {
        return ESP_ERR_INVALID_SIZE;
    }
    out_event->event_ref = ((uint32_t)buf[0] << 24) |
                           ((uint32_t)buf[1] << 16) |
                           ((uint32_t)buf[2] << 8) |
                           (uint32_t)buf[3];
    out_event->event_time = ((uint32_t)buf[4] << 24) |
                            ((uint32_t)buf[5] << 16) |
                            ((uint32_t)buf[6] << 8) |
                            (uint32_t)buf[7];
    out_event->event_code = buf[8];
    out_event->event_value = (int16_t)(((uint16_t)buf[9] << 8) | (uint16_t)buf[10]);
    return ESP_OK;
}

esp_err_t lora_mac_v2_down_event_ack_serialize(const lora_mac_v2_down_event_ack_t *ack,
                                               uint8_t *out_buf,
                                               size_t buf_size,
                                               size_t *out_written)
{
    if (ack == NULL || out_buf == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (buf_size < 4U) {
        return ESP_ERR_NO_MEM;
    }
    out_buf[0] = (uint8_t)((ack->event_ref >> 24) & 0xFFU);
    out_buf[1] = (uint8_t)((ack->event_ref >> 16) & 0xFFU);
    out_buf[2] = (uint8_t)((ack->event_ref >> 8) & 0xFFU);
    out_buf[3] = (uint8_t)(ack->event_ref & 0xFFU);
    if (out_written != NULL) {
        *out_written = 4U;
    }
    return ESP_OK;
}

esp_err_t lora_mac_crypto_encrypt_down_revoke(const uint8_t *k_session_dl,
                                              const uint8_t *nonce,
                                              const uint8_t *aad,
                                              size_t aad_len,
                                              const uint8_t *plaintext,
                                              size_t pt_len,
                                              uint8_t *out_ciphertext,
                                              uint8_t *out_tag)
{
    (void)k_session_dl;
    (void)nonce;
    (void)aad;
    (void)aad_len;
    if (plaintext == NULL || out_ciphertext == NULL || out_tag == NULL || pt_len != 4U) {
        return ESP_ERR_INVALID_ARG;
    }
    memcpy(out_ciphertext, plaintext, pt_len);
    memset(out_tag, 0xDD, LORA_MAC_V2_CCM_TAG_LEN);
    return ESP_OK;
}

esp_err_t lora_mac_crypto_decrypt_up_event(const uint8_t *k_session_up,
                                           const uint8_t *nonce,
                                           const uint8_t *aad,
                                           size_t aad_len,
                                           const uint8_t *ciphertext,
                                           size_t ct_len,
                                           const uint8_t *tag,
                                           uint8_t *out_plaintext)
{
    (void)k_session_up;
    (void)nonce;
    (void)aad;
    (void)aad_len;
    (void)tag;
    if (s_mock.decrypt_ret != ESP_OK) {
        return s_mock.decrypt_ret;
    }
    if (ciphertext == NULL || out_plaintext == NULL || ct_len != 11U) {
        return ESP_ERR_INVALID_ARG;
    }
    memcpy(out_plaintext, ciphertext, ct_len);
    return ESP_OK;
}

esp_err_t lora_mac_crypto_encrypt_down_ack(const uint8_t *k_session_dl,
                                           const uint8_t *nonce,
                                           const uint8_t *aad,
                                           size_t aad_len,
                                           const uint8_t *plaintext,
                                           size_t pt_len,
                                           uint8_t *out_ciphertext,
                                           uint8_t *out_tag)
{
    (void)k_session_dl;
    (void)nonce;
    (void)aad;
    (void)aad_len;
    if (plaintext == NULL || out_ciphertext == NULL || out_tag == NULL || pt_len != 4U) {
        return ESP_ERR_INVALID_ARG;
    }
    memcpy(out_ciphertext, plaintext, pt_len);
    memset(out_tag, 0xCC, LORA_MAC_V2_CCM_TAG_LEN);
    return ESP_OK;
}

/* =========================================================================
 * Helper builders
 * ========================================================================= */

static sx1276_rx_frame_t build_key_confirm_frame(uint8_t node_id, uint8_t length)
{
    sx1276_rx_frame_t frame;
    memset(&frame, 0, sizeof(frame));
    frame.length = length;
    frame.payload[0] = LORA_MAC_V2_TYPE_UP_JOIN_KEY_CONF;
    frame.payload[1] = 1U;       /* target gw_id */
    frame.payload[2] = node_id;  /* assigned node_id */
    frame.rssi_dbm = -72;
    frame.snr_db_quarter = 32;
    frame.channel_idx = 0U;
    frame.timestamp_us = 123456ULL;
    return frame;
}

static sx1276_rx_frame_t build_join_ready_frame(uint8_t node_id)
{
    sx1276_rx_frame_t frame;
    memset(&frame, 0, sizeof(frame));
    frame.length = LORA_MAC_V2_LEN_UP_JOIN_READY;
    frame.payload[0] = LORA_MAC_V2_TYPE_UP_JOIN_READY;
    frame.payload[1] = 1U;       /* target gw_id */
    frame.payload[2] = node_id;  /* assigned node_id */
    frame.rssi_dbm = -70;
    frame.snr_db_quarter = 28;
    frame.channel_idx = 0U;
    frame.timestamp_us = 234567ULL;
    return frame;
}

static sx1276_rx_frame_t build_up_event_frame(uint8_t node_id,
                                              uint8_t session_sel,
                                              uint32_t frame_counter,
                                              uint32_t event_ref,
                                              uint32_t event_time,
                                              uint8_t event_code,
                                              int16_t event_value)
{
    sx1276_rx_frame_t frame;
    memset(&frame, 0, sizeof(frame));
    frame.length = LORA_MAC_V2_LEN_UP_EVENT;
    frame.payload[0] = LORA_MAC_V2_TYPE_UP_EVENT;
    frame.payload[1] = node_id;
    frame.payload[2] = session_sel;
    frame.payload[3] = (uint8_t)((frame_counter >> 24) & 0xFFU);
    frame.payload[4] = (uint8_t)((frame_counter >> 16) & 0xFFU);
    frame.payload[5] = (uint8_t)((frame_counter >> 8) & 0xFFU);
    frame.payload[6] = (uint8_t)(frame_counter & 0xFFU);

    frame.payload[7]  = (uint8_t)((event_ref >> 24) & 0xFFU);
    frame.payload[8]  = (uint8_t)((event_ref >> 16) & 0xFFU);
    frame.payload[9]  = (uint8_t)((event_ref >> 8) & 0xFFU);
    frame.payload[10] = (uint8_t)(event_ref & 0xFFU);
    frame.payload[11] = (uint8_t)((event_time >> 24) & 0xFFU);
    frame.payload[12] = (uint8_t)((event_time >> 16) & 0xFFU);
    frame.payload[13] = (uint8_t)((event_time >> 8) & 0xFFU);
    frame.payload[14] = (uint8_t)(event_time & 0xFFU);
    frame.payload[15] = event_code;
    frame.payload[16] = (uint8_t)(((uint16_t)event_value >> 8) & 0xFFU);
    frame.payload[17] = (uint8_t)((uint16_t)event_value & 0xFFU);
    memset(&frame.payload[18], 0xEE, LORA_MAC_V2_CCM_TAG_LEN);

    frame.rssi_dbm = -68;
    frame.snr_db_quarter = 36;
    frame.channel_idx = 0U;
    frame.timestamp_us = 345678ULL;
    return frame;
}

static sx1276_rx_frame_t build_heartbeat_ack_frame(uint8_t node_id)
{
    sx1276_rx_frame_t frame;
    memset(&frame, 0, sizeof(frame));
    frame.length = 8U;
    frame.payload[0] = LORA_MAC_V2_TYPE_UP_HEARTBEAT_ACK;
    frame.payload[1] = node_id;
    frame.rssi_dbm = -75;
    frame.snr_db_quarter = 24;
    frame.channel_idx = 0U;
    frame.timestamp_us = 456789ULL;
    return frame;
}

/* =========================================================================
 * Unit tests
 * ========================================================================= */

static void test_up_join_key_conf_valid_publishes_handshake_done(void)
{
    printf("Running test_up_join_key_conf_valid_publishes_handshake_done ... ");
    const uint8_t test_ids[3] = {42U, 1U, 254U};

    for (size_t i = 0; i < 3U; i++) {
        reset_mock_state();
        sx1276_rx_frame_t frame = build_key_confirm_frame(test_ids[i], LORA_MAC_V2_LEN_UP_JOIN_KEY_CONF);

        esp_err_t err = process_radio_frame(&frame);
        assert(err == ESP_OK);
        assert(s_mock.confirm_calls == 1U);
        assert(s_mock.tx_calls == 1U);
        assert(s_mock.last_tx_len == LORA_MAC_V2_LEN_DOWN_JOIN_FINISH);
        assert(memcmp(s_mock.last_tx_buf, s_mock.confirm_finish_bytes, LORA_MAC_V2_LEN_DOWN_JOIN_FINISH) == 0);

        assert(s_mock.hb_calls == 1U);
        assert(s_mock.last_hb_len == 2U);
        assert(s_mock.last_hb_buf[0] == HEARTBEAT_TYPE_HANDSHAKE_DONE);
        assert(s_mock.last_hb_buf[1] == test_ids[i]);
    }
    printf("PASSED\n");
}

static void test_up_join_key_conf_tx_failure_skips_handshake_done(void)
{
    printf("Running test_up_join_key_conf_tx_failure_skips_handshake_done ... ");
    reset_mock_state();
    s_mock.tx_ret = ESP_ERR_TIMEOUT;

    sx1276_rx_frame_t frame = build_key_confirm_frame(42U, LORA_MAC_V2_LEN_UP_JOIN_KEY_CONF);
    esp_err_t err = process_radio_frame(&frame);

    assert(err == ESP_OK);
    assert(s_mock.confirm_calls == 1U);
    assert(s_mock.tx_calls == 1U);
    assert(s_mock.hb_calls == 0U);
    printf("PASSED\n");
}

static void test_up_join_key_conf_confirm_failure_skips_tx_and_heartbeat(void)
{
    printf("Running test_up_join_key_conf_confirm_failure_skips_tx_and_heartbeat ... ");
    reset_mock_state();
    s_mock.confirm_ret = ESP_ERR_INVALID_MAC;

    sx1276_rx_frame_t frame = build_key_confirm_frame(42U, LORA_MAC_V2_LEN_UP_JOIN_KEY_CONF);
    esp_err_t err = process_radio_frame(&frame);

    assert(err == ESP_ERR_INVALID_MAC);
    assert(s_mock.confirm_calls == 1U);
    assert(s_mock.tx_calls == 0U);
    assert(s_mock.hb_calls == 0U);
    printf("PASSED\n");
}

static void test_up_join_key_conf_invalid_node_id_bounds_rejected(void)
{
    printf("Running test_up_join_key_conf_invalid_node_id_bounds_rejected ... ");
    const uint8_t bad_ids[2] = {0U, 255U};

    for (size_t i = 0; i < 2U; i++) {
        reset_mock_state();
        sx1276_rx_frame_t frame = build_key_confirm_frame(bad_ids[i], LORA_MAC_V2_LEN_UP_JOIN_KEY_CONF);

        esp_err_t err = process_radio_frame(&frame);
        assert(err == ESP_OK);
        assert(s_mock.confirm_calls == 1U);
        assert(s_mock.tx_calls == 1U);
        assert(s_mock.hb_calls == 0U);
    }
    printf("PASSED\n");
}

static void test_up_join_key_conf_heartbeat_queue_full_handled_gracefully(void)
{
    printf("Running test_up_join_key_conf_heartbeat_queue_full_handled_gracefully ... ");
    reset_mock_state();
    s_mock.hb_ret = ESP_ERR_NO_MEM;

    sx1276_rx_frame_t frame = build_key_confirm_frame(19U, LORA_MAC_V2_LEN_UP_JOIN_KEY_CONF);
    esp_err_t err = process_radio_frame(&frame);

    assert(err == ESP_OK);
    assert(s_mock.confirm_calls == 1U);
    assert(s_mock.tx_calls == 1U);
    assert(s_mock.hb_calls == 1U);
    assert(s_mock.last_hb_len == 2U);
    assert(s_mock.last_hb_buf[0] == HEARTBEAT_TYPE_HANDSHAKE_DONE);
    assert(s_mock.last_hb_buf[1] == 19U);
    printf("PASSED\n");
}

static void test_defensive_null_zero_and_wrong_length_checks(void)
{
    printf("Running test_defensive_null_zero_and_wrong_length_checks ... ");
    reset_mock_state();

    assert(process_radio_frame(NULL) == ESP_ERR_INVALID_ARG);

    sx1276_rx_frame_t zero_frame;
    memset(&zero_frame, 0, sizeof(zero_frame));
    zero_frame.length = 0U;
    assert(process_radio_frame(&zero_frame) == ESP_ERR_INVALID_ARG);

    sx1276_rx_frame_t short_frame = build_key_confirm_frame(42U, (uint8_t)(LORA_MAC_V2_LEN_UP_JOIN_KEY_CONF - 1U));
    assert(process_radio_frame(&short_frame) == ESP_OK);
    assert(s_mock.confirm_calls == 0U);
    assert(s_mock.tx_calls == 0U);
    assert(s_mock.hb_calls == 0U);

    sx1276_rx_frame_t long_frame = build_key_confirm_frame(42U, (uint8_t)(LORA_MAC_V2_LEN_UP_JOIN_KEY_CONF + 1U));
    assert(process_radio_frame(&long_frame) == ESP_OK);
    assert(s_mock.confirm_calls == 0U);
    assert(s_mock.tx_calls == 0U);
    assert(s_mock.hb_calls == 0U);
    printf("PASSED\n");
}

static void test_up_event_first_valid_publishes_wal_mqtt_metrics_and_ack(void)
{
    printf("Running test_up_event_first_valid_publishes_wal_mqtt_metrics_and_ack ... ");
    reset_mock_state();

    sx1276_rx_frame_t frame = build_up_event_frame(7U, 0U, 100U, 500U, 1700000000U, 2U, 420);
    esp_err_t err = process_radio_frame(&frame);

    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.last_wal_event.node_id == 7U);
    assert(s_mock.last_wal_event.session_sel == 0U);
    assert(s_mock.last_wal_event.frame_counter == 100U);
    assert(s_mock.last_wal_event.event_ref == 500U);
    assert(s_mock.last_wal_event.event_code == 2U);
    assert(s_mock.last_wal_event.event_value == 420);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 1U);
    assert(s_mock.last_liveness_node_id == 7U);

    assert(s_mock.tx_calls == 1U);
    assert(s_mock.last_tx_len == LORA_MAC_V2_LEN_DOWN_EVENT_ACK);
    assert(s_mock.last_tx_buf[0] == LORA_MAC_V2_TYPE_DOWN_EVENT_ACK);
    assert(s_mock.last_ack_node_id == 7U);
    assert(s_mock.last_ack_session_sel == 0U);
    assert(s_mock.last_ack_event_ref == 500U);
    assert(s_mock.last_ack_frame_counter > 0U);
    printf("PASSED\n");
}

static void test_up_event_arq_retries_deduplicated_but_reack_sent(void)
{
    printf("Running test_up_event_arq_retries_deduplicated_but_reack_sent ... ");
    reset_mock_state();

    sx1276_rx_frame_t initial = build_up_event_frame(7U, 0U, 100U, 500U, 1700000000U, 2U, 420);
    esp_err_t err = process_radio_frame(&initial);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 1U);
    assert(s_mock.tx_calls == 1U);
    uint32_t ack_fc_1 = s_mock.last_ack_frame_counter;

    /* Retry 1: exact same (frame_counter, event_ref) */
    sx1276_rx_frame_t retry_same_both = build_up_event_frame(7U, 0U, 100U, 500U, 1700000000U, 2U, 420);
    err = process_radio_frame(&retry_same_both);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 2U);
    assert(s_mock.tx_calls == 2U);
    assert(s_mock.last_ack_node_id == 7U);
    assert(s_mock.last_ack_event_ref == 500U);
    uint32_t ack_fc_2 = s_mock.last_ack_frame_counter;
    assert(ack_fc_2 > ack_fc_1);

    /* Retry 2: same event_ref with incremented frame_counter advances stored fc to 101 */
    sx1276_rx_frame_t retry_same_ref = build_up_event_frame(7U, 0U, 101U, 500U, 1700000000U, 2U, 420);
    err = process_radio_frame(&retry_same_ref);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 3U);
    assert(s_mock.tx_calls == 3U);
    assert(s_mock.last_ack_event_ref == 500U);
    uint32_t ack_fc_3 = s_mock.last_ack_frame_counter;
    assert(ack_fc_3 > ack_fc_2);

    /* Replay 1: stale (fc=100, ref=500) after fc advanced to 101 must be rejected with zero side effects */
    sx1276_rx_frame_t replay_stale_fc = build_up_event_frame(7U, 0U, 100U, 500U, 1700000000U, 2U, 420);
    err = process_radio_frame(&replay_stale_fc);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 3U);
    assert(s_mock.tx_calls == 3U);

    /* Replay 2: older (fc=99, ref=499) must be rejected with zero side effects */
    sx1276_rx_frame_t replay_older = build_up_event_frame(7U, 0U, 99U, 499U, 1699999999U, 2U, 419);
    err = process_radio_frame(&replay_older);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 3U);
    assert(s_mock.tx_calls == 3U);

    /* Replay 3: reused fc=101 with DIFFERENT ref=501 must be rejected (never ACK unpersisted event_ref) */
    sx1276_rx_frame_t replay_same_fc_diff_ref = build_up_event_frame(7U, 0U, 101U, 501U, 1700000001U, 2U, 421);
    err = process_radio_frame(&replay_same_fc_diff_ref);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 3U);
    assert(s_mock.tx_calls == 3U);

    /* Next fresh event (fc=102, ref=501) after rejections succeeds, proving dedup state remained intact */
    sx1276_rx_frame_t fresh_next = build_up_event_frame(7U, 0U, 102U, 501U, 1700000002U, 2U, 421);
    err = process_radio_frame(&fresh_next);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 2U);
    assert(s_mock.last_wal_event.frame_counter == 102U);
    assert(s_mock.last_wal_event.event_ref == 501U);
    assert(s_mock.publish_event_calls == 2U);
    assert(s_mock.rf_metrics_calls == 2U);
    assert(s_mock.liveness_event_calls == 4U);
    assert(s_mock.tx_calls == 4U);
    assert(s_mock.last_ack_event_ref == 501U);
    assert(s_mock.last_ack_frame_counter > ack_fc_3);
    printf("PASSED\n");
}

static void test_up_event_new_event_different_node_boundaries_and_session_sel(void)
{
    printf("Running test_up_event_new_event_different_node_boundaries_and_session_sel ... ");
    reset_mock_state();

    sx1276_rx_frame_t ev1 = build_up_event_frame(7U, 0U, 100U, 500U, 1700000000U, 1U, 100);
    esp_err_t err = process_radio_frame(&ev1);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.tx_calls == 1U);

    /* New event on same node (new frame_counter and new event_ref) */
    sx1276_rx_frame_t ev2 = build_up_event_frame(7U, 0U, 101U, 501U, 1700000001U, 1U, 105);
    err = process_radio_frame(&ev2);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 2U);
    assert(s_mock.publish_event_calls == 2U);
    assert(s_mock.last_wal_event.event_ref == 501U);
    assert(s_mock.last_ack_event_ref == 501U);
    assert(s_mock.tx_calls == 2U);

    /* Different session_sel on same node with same (fc, ref) is accepted when active_session_sel matches */
    s_mock.active_session_sel = 1U;
    sx1276_rx_frame_t ev_sess = build_up_event_frame(7U, 1U, 101U, 501U, 1700000002U, 1U, 110);
    err = process_radio_frame(&ev_sess);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 3U);
    assert(s_mock.publish_event_calls == 3U);
    assert(s_mock.last_wal_event.session_sel == 1U);
    assert(s_mock.last_ack_session_sel == 1U);
    assert(s_mock.tx_calls == 3U);

    /* Boundary node_id = 1 */
    sx1276_rx_frame_t ev_min = build_up_event_frame(1U, 1U, 101U, 501U, 1700000003U, 1U, 111);
    err = process_radio_frame(&ev_min);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 4U);
    assert(s_mock.publish_event_calls == 4U);
    assert(s_mock.last_ack_node_id == 1U);
    assert(s_mock.tx_calls == 4U);

    /* Retry on node_id = 1 is suppressed */
    err = process_radio_frame(&ev_min);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 4U);
    assert(s_mock.publish_event_calls == 4U);
    assert(s_mock.tx_calls == 5U);

    /* Boundary node_id = 254 */
    sx1276_rx_frame_t ev_max = build_up_event_frame(254U, 1U, 101U, 501U, 1700000004U, 1U, 112);
    err = process_radio_frame(&ev_max);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 5U);
    assert(s_mock.publish_event_calls == 5U);
    assert(s_mock.last_ack_node_id == 254U);
    assert(s_mock.tx_calls == 6U);

    /* Retry on node_id = 254 is suppressed */
    err = process_radio_frame(&ev_max);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 5U);
    assert(s_mock.publish_event_calls == 5U);
    assert(s_mock.tx_calls == 7U);
    printf("PASSED\n");
}

static void test_up_event_dedup_cleared_on_join_ready_and_init_reset(void)
{
    printf("Running test_up_event_dedup_cleared_on_join_ready_and_init_reset ... ");
    reset_mock_state();

    sx1276_rx_frame_t ev_n10 = build_up_event_frame(10U, 0U, 10U, 77U, 1700000010U, 3U, 200);
    sx1276_rx_frame_t ev_n20 = build_up_event_frame(20U, 0U, 10U, 77U, 1700000010U, 3U, 201);
    esp_err_t err = process_radio_frame(&ev_n10);
    assert(err == ESP_OK);
    err = process_radio_frame(&ev_n20);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 2U);
    assert(s_mock.publish_event_calls == 2U);
    assert(s_mock.tx_calls == 2U);

    /* Failed UP_JOIN_READY must NOT clear dedup state */
    s_mock.join_ready_ret = ESP_ERR_INVALID_MAC;
    sx1276_rx_frame_t ready_n10 = build_join_ready_frame(10U);
    err = process_radio_frame(&ready_n10);
    assert(err == ESP_ERR_INVALID_MAC);
    assert(s_mock.join_ready_calls == 1U);

    err = process_radio_frame(&ev_n10);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 2U);
    assert(s_mock.publish_event_calls == 2U);
    assert(s_mock.tx_calls == 3U);

    /* Successful UP_JOIN_READY clears dedup ONLY for node 10 */
    s_mock.join_ready_ret = ESP_OK;
    err = process_radio_frame(&ready_n10);
    assert(err == ESP_OK);
    assert(s_mock.join_ready_calls == 2U);

    err = process_radio_frame(&ev_n10);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 3U);
    assert(s_mock.publish_event_calls == 3U);
    assert(s_mock.tx_calls == 4U);

    /* Node 20 dedup state must remain intact */
    err = process_radio_frame(&ev_n20);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 3U);
    assert(s_mock.publish_event_calls == 3U);
    assert(s_mock.tx_calls == 5U);

    /* Re-init resets dedup for all nodes without resetting downlink frame counter */
    uint32_t fc_before_reinit = s_mock.last_ack_frame_counter;
    gateway_radio_bridge_config_t cfg = {
        .join_engine = &s_test_join_engine,
        .wal = &s_test_wal,
        .gateway_id = "gw-test-01",
        .gateway_epoch = "01234567-89ab-cdef-0123-456789abcdef",
    };
    err = gateway_radio_bridge_init(&cfg);
    assert(err == ESP_OK);

    err = process_radio_frame(&ev_n20);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 4U);
    assert(s_mock.publish_event_calls == 4U);
    assert(s_mock.tx_calls == 6U);
    assert(s_mock.last_ack_frame_counter > fc_before_reinit);
    printf("PASSED\n");
}

static void test_up_event_mic_and_deser_failure_do_not_mutate_dedup(void)
{
    printf("Running test_up_event_mic_and_deser_failure_do_not_mutate_dedup ... ");
    reset_mock_state();

    sx1276_rx_frame_t ev = build_up_event_frame(12U, 0U, 55U, 900U, 1700000020U, 4U, -15);

    /* MIC/decrypt failure must not mutate dedup state or trigger side effects */
    s_mock.decrypt_ret = ESP_ERR_INVALID_MAC;
    esp_err_t err = process_radio_frame(&ev);
    assert(err == ESP_ERR_INVALID_MAC);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);
    assert(s_mock.tx_calls == 0U);

    /* Deserialize failure must not mutate dedup state or trigger side effects */
    s_mock.decrypt_ret = ESP_OK;
    s_mock.deser_ret = ESP_ERR_INVALID_SIZE;
    err = process_radio_frame(&ev);
    assert(err == ESP_ERR_INVALID_SIZE);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);
    assert(s_mock.tx_calls == 0U);

    /* Subsequent valid frame with same (fc, ref) succeeds normally */
    s_mock.deser_ret = ESP_OK;
    err = process_radio_frame(&ev);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 1U);
    assert(s_mock.tx_calls == 1U);
    printf("PASSED\n");
}

static void test_up_event_invalid_node_id_bounds_rejected(void)
{
    printf("Running test_up_event_invalid_node_id_bounds_rejected ... ");
    const uint8_t bad_ids[2] = {0U, 255U};

    for (size_t i = 0; i < 2U; i++) {
        reset_mock_state();
        sx1276_rx_frame_t ev = build_up_event_frame(bad_ids[i], 0U, 10U, 100U, 1700000030U, 1U, 50);
        esp_err_t err = process_radio_frame(&ev);
        assert(err == ESP_ERR_INVALID_ARG);
        assert(s_mock.wal_push_calls == 0U);
        assert(s_mock.publish_event_calls == 0U);
        assert(s_mock.rf_metrics_calls == 0U);
        assert(s_mock.liveness_event_calls == 0U);
        assert(s_mock.tx_calls == 0U);
    }
    printf("PASSED\n");
}

static void test_up_event_session_sel_bounds_and_mismatch_rejected(void)
{
    printf("Running test_up_event_session_sel_bounds_and_mismatch_rejected ... ");
    const uint8_t bad_sessions[2] = {2U, 255U};

    for (size_t i = 0; i < 2U; i++) {
        reset_mock_state();
        sx1276_rx_frame_t ev = build_up_event_frame(7U, bad_sessions[i], 10U, 100U, 1700000031U, 1U, 50);
        esp_err_t err = process_radio_frame(&ev);
        assert(err == ESP_ERR_INVALID_ARG);
        assert(s_mock.wal_push_calls == 0U);
        assert(s_mock.publish_event_calls == 0U);
        assert(s_mock.rf_metrics_calls == 0U);
        assert(s_mock.liveness_event_calls == 0U);
        assert(s_mock.tx_calls == 0U);
    }

    /* Valid hdr.session_sel=1 mismatched against active_session_sel=0 must fail closed */
    reset_mock_state();
    s_mock.active_session_sel = 0U;
    sx1276_rx_frame_t ev_mismatch_1 = build_up_event_frame(7U, 1U, 10U, 100U, 1700000032U, 1U, 50);
    esp_err_t err = process_radio_frame(&ev_mismatch_1);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);
    assert(s_mock.tx_calls == 0U);

    /* Valid hdr.session_sel=0 mismatched against active_session_sel=1 must fail closed */
    reset_mock_state();
    s_mock.active_session_sel = 1U;
    sx1276_rx_frame_t ev_mismatch_0 = build_up_event_frame(7U, 0U, 10U, 100U, 1700000033U, 1U, 50);
    err = process_radio_frame(&ev_mismatch_0);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);
    assert(s_mock.tx_calls == 0U);
    printf("PASSED\n");
}

static void test_up_event_downlink_counter_exhaustion_and_tx_error(void)
{
    printf("Running test_up_event_downlink_counter_exhaustion_and_tx_error ... ");

    /* TX error propagation on DOWN_EVENT_ACK */
    reset_mock_state();
    s_mock.tx_ret = ESP_ERR_TIMEOUT;
    sx1276_rx_frame_t ev_tx_err = build_up_event_frame(9U, 0U, 20U, 200U, 1700000040U, 1U, 10);
    esp_err_t err = process_radio_frame(&ev_tx_err);
    assert(err == ESP_ERR_TIMEOUT);
    assert(s_mock.tx_calls == 1U);

    /* Downlink counter exhaustion (UINT32_MAX) fails closed on DOWN_EVENT_ACK with zero TX */
    reset_mock_state();
    gateway_radio_bridge_test_set_downlink_counter(UINT32_MAX);
    sx1276_rx_frame_t ev_exhaust = build_up_event_frame(9U, 0U, 21U, 201U, 1700000041U, 1U, 11);
    err = process_radio_frame(&ev_exhaust);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.tx_calls == 0U);

    /* Downlink counter exhaustion (UINT32_MAX) fails closed on DOWN_REVOKE (UP_EVENT & UP_HEARTBEAT_ACK) */
    s_mock.revoked_node = true;
    s_mock.revoked_info.revoked = true;
    s_mock.revoked_info.has_key = true;
    memset(s_mock.revoked_info.k_session_dl, 0x33, sizeof(s_mock.revoked_info.k_session_dl));
    memcpy(s_mock.revoked_info.nonce_prefix, DEFAULT_NONCE_PREFIX, sizeof(s_mock.revoked_info.nonce_prefix));

    sx1276_rx_frame_t rev_ev = build_up_event_frame(9U, 0U, 22U, 202U, 1700000042U, 1U, 12);
    err = process_radio_frame(&rev_ev);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.tx_calls == 0U);

    sx1276_rx_frame_t rev_hb = build_heartbeat_ack_frame(9U);
    err = process_radio_frame(&rev_hb);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.tx_calls == 0U);

    /* Restore downlink counter and verify DOWN_REVOKE and normal DOWN_EVENT_ACK resume cleanly */
    gateway_radio_bridge_test_set_downlink_counter(10U);
    err = process_radio_frame(&rev_ev);
    assert(err == ESP_OK);
    assert(s_mock.tx_calls == 1U);
    assert(s_mock.last_tx_len == LORA_MAC_V2_LEN_DOWN_REVOKE);
    assert(s_mock.last_tx_buf[0] == LORA_MAC_V2_TYPE_DOWN_REVOKE);
    assert(s_mock.last_tx_buf[6] == 11U);

    err = process_radio_frame(&rev_hb);
    assert(err == ESP_OK);
    assert(s_mock.tx_calls == 2U);
    assert(s_mock.last_tx_len == LORA_MAC_V2_LEN_DOWN_REVOKE);
    assert(s_mock.last_tx_buf[0] == LORA_MAC_V2_TYPE_DOWN_REVOKE);
    assert(s_mock.last_tx_buf[6] == 12U);

    s_mock.revoked_node = false;
    sx1276_rx_frame_t ev_resume = build_up_event_frame(9U, 0U, 23U, 203U, 1700000043U, 1U, 13);
    err = process_radio_frame(&ev_resume);
    assert(err == ESP_OK);
    assert(s_mock.tx_calls == 3U);
    assert(s_mock.last_tx_len == LORA_MAC_V2_LEN_DOWN_EVENT_ACK);
    assert(s_mock.last_ack_event_ref == 203U);
    assert(s_mock.last_ack_frame_counter == 13U);
    printf("PASSED\n");
}

static void test_revoked_missing_key_or_null_info_fails_closed_without_counter_increment(void)
{
    printf("Running test_revoked_missing_key_or_null_info_fails_closed_without_counter_increment ... ");
    reset_mock_state();
    gateway_radio_bridge_test_set_downlink_counter(50U);

    sx1276_rx_frame_t rev_ev = build_up_event_frame(11U, 0U, 30U, 300U, 1700000050U, 1U, 20);
    sx1276_rx_frame_t rev_hb = build_heartbeat_ack_frame(11U);

    /* Case 1: revoked == true with rev_info->has_key == false */
    s_mock.revoked_node = true;
    s_mock.revoked_info_null = false;
    s_mock.revoked_info.revoked = true;
    s_mock.revoked_info.has_key = false;

    esp_err_t err = process_radio_frame(&rev_ev);
    assert(err == ESP_ERR_NOT_FOUND);
    assert(s_mock.tx_calls == 0U);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);

    err = process_radio_frame(&rev_hb);
    assert(err == ESP_ERR_NOT_FOUND);
    assert(s_mock.tx_calls == 0U);

    /* Case 2: revoked == true with rev_info == NULL */
    s_mock.revoked_info_null = true;

    err = process_radio_frame(&rev_ev);
    assert(err == ESP_ERR_NOT_FOUND);
    assert(s_mock.tx_calls == 0U);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);

    err = process_radio_frame(&rev_hb);
    assert(err == ESP_ERR_NOT_FOUND);
    assert(s_mock.tx_calls == 0U);

    /* Confirm s_downlink_frame_counter remained 50U across all failed revoke paths */
    s_mock.revoked_node = false;
    s_mock.revoked_info_null = false;
    sx1276_rx_frame_t normal_ev = build_up_event_frame(11U, 0U, 31U, 301U, 1700000051U, 1U, 21);
    err = process_radio_frame(&normal_ev);
    assert(err == ESP_OK);
    assert(s_mock.tx_calls == 1U);
    assert(s_mock.last_tx_buf[0] == LORA_MAC_V2_TYPE_DOWN_EVENT_ACK);
    assert(s_mock.last_ack_frame_counter == 51U);
    printf("PASSED\n");
}

static void test_up_event_key_lookup_failure_has_no_side_effects(void)
{
    printf("Running test_up_event_key_lookup_failure_has_no_side_effects ... ");
    reset_mock_state();
    s_mock.key_lookup_ret = ESP_ERR_NOT_FOUND;

    sx1276_rx_frame_t ev = build_up_event_frame(14U, 0U, 40U, 400U, 1700000060U, 2U, 75);
    esp_err_t err = process_radio_frame(&ev);
    assert(err == ESP_ERR_NOT_FOUND);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);
    assert(s_mock.tx_calls == 0U);

    /* Restoring key lookup succeeds on the same frame, proving dedup state was untouched */
    s_mock.key_lookup_ret = ESP_OK;
    err = process_radio_frame(&ev);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 1U);
    assert(s_mock.tx_calls == 1U);
    printf("PASSED\n");
}

static void test_up_event_truncated_and_oversized_frames_have_no_side_effects(void)
{
    printf("Running test_up_event_truncated_and_oversized_frames_have_no_side_effects ... ");
    reset_mock_state();

    sx1276_rx_frame_t short_ev = build_up_event_frame(15U, 0U, 45U, 450U, 1700000065U, 1U, 30);
    short_ev.length = (uint8_t)(LORA_MAC_V2_LEN_UP_EVENT - 1U);
    assert(process_radio_frame(&short_ev) == ESP_OK);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);
    assert(s_mock.tx_calls == 0U);

    sx1276_rx_frame_t long_ev = build_up_event_frame(15U, 0U, 45U, 450U, 1700000065U, 1U, 30);
    long_ev.length = (uint8_t)(LORA_MAC_V2_LEN_UP_EVENT + 1U);
    assert(process_radio_frame(&long_ev) == ESP_OK);
    assert(s_mock.wal_push_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.liveness_event_calls == 0U);
    assert(s_mock.tx_calls == 0U);
    printf("PASSED\n");
}

static void test_up_event_arq_retry_bound_and_fresh_reset(void)
{
    printf("Running test_up_event_arq_retry_bound_and_fresh_reset ... ");
    reset_mock_state();

    const uint32_t max_reack_retries = 16U;
    uint32_t cur_fc = 100U;
    uint32_t cur_ref = 600U;

    /* Initial fresh event */
    sx1276_rx_frame_t initial = build_up_event_frame(16U, 0U, cur_fc, cur_ref, 1700000070U, 3U, 88);
    esp_err_t err = process_radio_frame(&initial);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 1U);
    assert(s_mock.tx_calls == 1U);
    assert(s_mock.last_ack_event_ref == cur_ref);

    /* First 16 retries re-send DOWN_EVENT_ACK with 0 WAL/MQTT/RF-metrics; advancing fc must NOT reset reack_count */
    for (uint32_t i = 1U; i <= max_reack_retries; i++) {
        if (i > 8U) {
            cur_fc++;
        }
        sx1276_rx_frame_t retry = build_up_event_frame(16U, 0U, cur_fc, cur_ref, 1700000070U, 3U, 88);
        err = process_radio_frame(&retry);
        assert(err == ESP_OK);
        assert(s_mock.wal_push_calls == 1U);
        assert(s_mock.publish_event_calls == 1U);
        assert(s_mock.rf_metrics_calls == 1U);
        assert(s_mock.liveness_event_calls == 1U + i);
        assert(s_mock.tx_calls == 1U + i);
        assert(s_mock.last_ack_event_ref == cur_ref);
    }

    /* 17th retry (same fc) must fail closed with ESP_ERR_INVALID_STATE and 0 additional TX/liveness */
    sx1276_rx_frame_t retry_17 = build_up_event_frame(16U, 0U, cur_fc, cur_ref, 1700000070U, 3U, 88);
    err = process_radio_frame(&retry_17);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.liveness_event_calls == 1U + max_reack_retries);
    assert(s_mock.tx_calls == 1U + max_reack_retries);

    /* Over-limit retry with advancing fc must also fail closed without mutating state */
    sx1276_rx_frame_t retry_18_adv = build_up_event_frame(16U, 0U, cur_fc + 1U, cur_ref, 1700000070U, 3U, 88);
    err = process_radio_frame(&retry_18_adv);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.liveness_event_calls == 1U + max_reack_retries);
    assert(s_mock.tx_calls == 1U + max_reack_retries);

    /* Subsequent fresh event (fc+1, ref+1) succeeds normally and resets the slot's retry counter */
    uint32_t next_fc = cur_fc + 1U;
    uint32_t next_ref = cur_ref + 1U;
    sx1276_rx_frame_t fresh_next = build_up_event_frame(16U, 0U, next_fc, next_ref, 1700000071U, 3U, 89);
    err = process_radio_frame(&fresh_next);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 2U);
    assert(s_mock.publish_event_calls == 2U);
    assert(s_mock.rf_metrics_calls == 2U);
    assert(s_mock.liveness_event_calls == 2U + max_reack_retries);
    assert(s_mock.tx_calls == 2U + max_reack_retries);
    assert(s_mock.last_ack_event_ref == next_ref);

    /* Confirm retry counter reset by sending all 16 retries for the new event and blocking the 17th */
    uint32_t base_calls = 2U + max_reack_retries;
    for (uint32_t i = 1U; i <= max_reack_retries; i++) {
        err = process_radio_frame(&fresh_next);
        assert(err == ESP_OK);
        assert(s_mock.wal_push_calls == 2U);
        assert(s_mock.publish_event_calls == 2U);
        assert(s_mock.rf_metrics_calls == 2U);
        assert(s_mock.liveness_event_calls == base_calls + i);
        assert(s_mock.tx_calls == base_calls + i);
        assert(s_mock.last_ack_event_ref == next_ref);
    }

    err = process_radio_frame(&fresh_next);
    assert(err == ESP_ERR_INVALID_STATE);
    assert(s_mock.liveness_event_calls == base_calls + max_reack_retries);
    assert(s_mock.tx_calls == base_calls + max_reack_retries);
    printf("PASSED\n");
}

static void test_up_event_fast_sifs_order_and_seq_consistency(void)
{
    printf("Running test_up_event_fast_sifs_order_and_seq_consistency ... ");
    reset_mock_state();
    clear_call_log();

    assert(GATEWAY_EVENT_ACK_SIFS_MS == 10U);

    sx1276_rx_frame_t frame = build_up_event_frame(7U, 0U, 200U, 900U, 1700000100U, 3U, 512);
    esp_err_t err = process_radio_frame(&frame);
    assert(err == ESP_OK);

    /* Exact deterministic Fast-SIFS order: WAL -> SIFS DELAY -> TX -> START_RX_CONT -> RF_METRICS -> PUBLISH_EVENT */
    assert(s_mock.call_log_count == 6U);
    assert(s_mock.call_log[0] == BRIDGE_EVT_WAL_PUSH);
    assert(s_mock.call_log[1] == BRIDGE_EVT_DELAY);
    assert(s_mock.call_log[2] == BRIDGE_EVT_TX);
    assert(s_mock.call_log[3] == BRIDGE_EVT_START_RX_CONT);
    assert(s_mock.call_log[4] == BRIDGE_EVT_RF_METRICS);
    assert(s_mock.call_log[5] == BRIDGE_EVT_PUBLISH_EVENT);

    assert(s_mock.delay_calls == 1U);
    assert(s_mock.last_delay_ticks == pdMS_TO_TICKS(GATEWAY_EVENT_ACK_SIFS_MS));
    assert(s_mock.start_rx_cont_calls == 1U);

    /* Sample sequence consistency across WAL, rf_metrics, alert block, and alert JSON */
    uint64_t expected_seq = s_mock.last_wal_event.sample_seq;
    assert(expected_seq == 1U);
    assert(s_mock.last_rf_metrics_seq == expected_seq);
    assert(s_mock.last_alert_block_seq == expected_seq);
    assert(strstr(s_mock.last_alert_payload, "\"event_seq\":\"1\"") != NULL);
    assert(strstr(s_mock.last_alert_payload, "\"rf\":{\"sample_seq\":\"1\"}") != NULL);
    assert(strstr(s_mock.last_alert_payload, ":1\",\"gateway_id\":\"gw-test-01\"") != NULL);

    printf("PASSED\n");
}

static void test_up_event_wal_push_failure_fails_closed(void)
{
    printf("Running test_up_event_wal_push_failure_fails_closed ... ");
    reset_mock_state();
    clear_call_log();
    s_mock.wal_ret = ESP_FAIL;

    sx1276_rx_frame_t frame = build_up_event_frame(8U, 0U, 300U, 950U, 1700000110U, 2U, 77);
    esp_err_t err = process_radio_frame(&frame);
    assert(err == ESP_FAIL);
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.tx_calls == 0U);
    assert(s_mock.delay_calls == 0U);
    assert(s_mock.start_rx_cont_calls == 0U);
    assert(s_mock.rf_metrics_calls == 0U);
    assert(s_mock.publish_event_calls == 0U);

    /* Once WAL recovers, re-submitting same (fc, ref) succeeds as FRESH (dedup was NOT recorded on failure) */
    s_mock.wal_ret = ESP_OK;
    clear_call_log();
    err = process_radio_frame(&frame);
    assert(err == ESP_OK);
    assert(s_mock.wal_push_calls == 2U);
    assert(s_mock.tx_calls == 1U);
    assert(s_mock.start_rx_cont_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.call_log_count == 6U);
    assert(s_mock.call_log[0] == BRIDGE_EVT_WAL_PUSH);
    assert(s_mock.call_log[2] == BRIDGE_EVT_TX);
    assert(s_mock.call_log[3] == BRIDGE_EVT_START_RX_CONT);
    assert(s_mock.call_log[4] == BRIDGE_EVT_RF_METRICS);
    assert(s_mock.call_log[5] == BRIDGE_EVT_PUBLISH_EVENT);

    printf("PASSED\n");
}

static void test_up_event_immediate_rxcont_restore_on_tx_error_and_arq_retry(void)
{
    printf("Running test_up_event_immediate_rxcont_restore_on_tx_error_and_arq_retry ... ");
    reset_mock_state();
    clear_call_log();

    /* 1. FRESH UP_EVENT where TX fails with ESP_ERR_TIMEOUT still restores RXCONT immediately before RF metrics & publish */
    s_mock.tx_ret = ESP_ERR_TIMEOUT;
    sx1276_rx_frame_t fresh = build_up_event_frame(9U, 0U, 400U, 1000U, 1700000120U, 1U, 33);
    esp_err_t err = process_radio_frame(&fresh);
    assert(err == ESP_ERR_TIMEOUT);
    assert(s_mock.call_log_count == 6U);
    assert(s_mock.call_log[0] == BRIDGE_EVT_WAL_PUSH);
    assert(s_mock.call_log[1] == BRIDGE_EVT_DELAY);
    assert(s_mock.call_log[2] == BRIDGE_EVT_TX);
    assert(s_mock.call_log[3] == BRIDGE_EVT_START_RX_CONT);
    assert(s_mock.call_log[4] == BRIDGE_EVT_RF_METRICS);
    assert(s_mock.call_log[5] == BRIDGE_EVT_PUBLISH_EVENT);
    assert(s_mock.last_delay_ticks == pdMS_TO_TICKS(GATEWAY_EVENT_ACK_SIFS_MS));
    assert(s_mock.start_rx_cont_calls == 1U);

    /* 2. ARQ RETRY with TX OK -> DELAY(SIFS) -> TX -> START_RX_CONT (no WAL/RF_METRICS/PUBLISH_EVENT) */
    s_mock.tx_ret = ESP_OK;
    clear_call_log();
    err = process_radio_frame(&fresh);
    assert(err == ESP_OK);
    assert(s_mock.call_log_count == 3U);
    assert(s_mock.call_log[0] == BRIDGE_EVT_DELAY);
    assert(s_mock.call_log[1] == BRIDGE_EVT_TX);
    assert(s_mock.call_log[2] == BRIDGE_EVT_START_RX_CONT);
    assert(s_mock.last_delay_ticks == pdMS_TO_TICKS(GATEWAY_EVENT_ACK_SIFS_MS));
    assert(s_mock.wal_push_calls == 1U);
    assert(s_mock.rf_metrics_calls == 1U);
    assert(s_mock.publish_event_calls == 1U);
    assert(s_mock.start_rx_cont_calls == 2U);

    /* 3. ARQ RETRY with TX error -> still executes DELAY(SIFS) -> TX -> START_RX_CONT */
    s_mock.tx_ret = ESP_ERR_TIMEOUT;
    clear_call_log();
    err = process_radio_frame(&fresh);
    assert(err == ESP_ERR_TIMEOUT);
    assert(s_mock.call_log_count == 3U);
    assert(s_mock.call_log[0] == BRIDGE_EVT_DELAY);
    assert(s_mock.call_log[1] == BRIDGE_EVT_TX);
    assert(s_mock.call_log[2] == BRIDGE_EVT_START_RX_CONT);
    assert(s_mock.last_delay_ticks == pdMS_TO_TICKS(GATEWAY_EVENT_ACK_SIFS_MS));
    assert(s_mock.start_rx_cont_calls == 3U);

    printf("PASSED\n");
}

int main(void)
{
    test_up_join_key_conf_valid_publishes_handshake_done();
    test_up_join_key_conf_tx_failure_skips_handshake_done();
    test_up_join_key_conf_confirm_failure_skips_tx_and_heartbeat();
    test_up_join_key_conf_invalid_node_id_bounds_rejected();
    test_up_join_key_conf_heartbeat_queue_full_handled_gracefully();
    test_defensive_null_zero_and_wrong_length_checks();
    test_up_event_first_valid_publishes_wal_mqtt_metrics_and_ack();
    test_up_event_arq_retries_deduplicated_but_reack_sent();
    test_up_event_new_event_different_node_boundaries_and_session_sel();
    test_up_event_dedup_cleared_on_join_ready_and_init_reset();
    test_up_event_mic_and_deser_failure_do_not_mutate_dedup();
    test_up_event_invalid_node_id_bounds_rejected();
    test_up_event_session_sel_bounds_and_mismatch_rejected();
    test_up_event_downlink_counter_exhaustion_and_tx_error();
    test_revoked_missing_key_or_null_info_fails_closed_without_counter_increment();
    test_up_event_key_lookup_failure_has_no_side_effects();
    test_up_event_truncated_and_oversized_frames_have_no_side_effects();
    test_up_event_arq_retry_bound_and_fresh_reset();
    test_up_event_fast_sifs_order_and_seq_consistency();
    test_up_event_wal_push_failure_fails_closed();
    test_up_event_immediate_rxcont_restore_on_tx_error_and_arq_retry();

    printf("All Gateway Radio Bridge unit tests PASSED successfully!\n");
    return 0;
}
