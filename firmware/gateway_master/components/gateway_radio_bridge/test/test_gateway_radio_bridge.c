/*
 * Deterministic host unit tests for gateway_radio_bridge.c process_radio_frame().
 *
 * Compiles against the real production gateway_radio_bridge.c with minimal
 * local host mock headers and stubbed collaborators under strict C11 flags.
 *
 * Authority: Issue #497 (F6), C Coding Standard v2 (CPL-007/008, C-007/008).
 */

#include <assert.h>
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

/* =========================================================================
 * Mock state for deterministic verification
 * ========================================================================= */

const uint8_t DEFAULT_NONCE_PREFIX[8] = {0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08};

typedef struct {
    esp_err_t confirm_ret;
    uint32_t  confirm_calls;
    uint8_t   confirm_finish_bytes[LORA_MAC_V2_LEN_DOWN_JOIN_FINISH];
    size_t    confirm_finish_len;

    esp_err_t tx_ret;
    uint32_t  tx_calls;
    uint8_t   last_tx_buf[255];
    uint8_t   last_tx_len;
    TickType_t last_tx_timeout;

    esp_err_t hb_ret;
    uint32_t  hb_calls;
    uint8_t   last_hb_buf[32];
    size_t    last_hb_len;

    uint32_t  delay_calls;
} bridge_mock_state_t;

static bridge_mock_state_t s_mock;
static gateway_v2_join_engine_t s_test_join_engine;
static gateway_wal_t s_test_wal;

static void reset_mock_state(void)
{
    memset(&s_mock, 0, sizeof(s_mock));
    s_mock.confirm_ret = ESP_OK;
    s_mock.tx_ret = ESP_OK;
    s_mock.hb_ret = ESP_OK;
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
    (void)xTicksToDelay;
    s_mock.delay_calls++;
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
    return ESP_OK;
}

esp_err_t sx1276_tx(const uint8_t *payload, uint8_t length, TickType_t timeout_ticks)
{
    s_mock.tx_calls++;
    s_mock.last_tx_len = length;
    s_mock.last_tx_timeout = timeout_ticks;
    if (payload != NULL && length > 0U) {
        memcpy(s_mock.last_tx_buf, payload, length);
    }
    return s_mock.tx_ret;
}

esp_err_t sx1276_start_rx_continuous(void)
{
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
    (void)payload;
    (void)len;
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

esp_err_t gateway_rf_metrics_record_and_publish_node(uint8_t node_id,
                                                     uint8_t channel_idx,
                                                     int16_t rssi_dbm,
                                                     int8_t snr_db_quarter,
                                                     uint64_t rx_monotonic_us,
                                                     const char *source,
                                                     bool is_mic_verified,
                                                     uint64_t *out_sample_seq)
{
    (void)node_id;
    (void)channel_idx;
    (void)rssi_dbm;
    (void)snr_db_quarter;
    (void)rx_monotonic_us;
    (void)source;
    (void)is_mic_verified;
    if (out_sample_seq != NULL) {
        *out_sample_seq = 1ULL;
    }
    return ESP_OK;
}

esp_err_t gateway_rf_metrics_format_alert_block(char *buf,
                                                size_t buf_size,
                                                uint64_t sample_seq,
                                                uint64_t rx_monotonic_us,
                                                uint8_t channel_idx,
                                                int16_t rssi_dbm,
                                                int8_t snr_db_quarter)
{
    (void)sample_seq;
    (void)rx_monotonic_us;
    (void)channel_idx;
    (void)rssi_dbm;
    (void)snr_db_quarter;
    if (buf != NULL && buf_size > 0U) {
        buf[0] = '\0';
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
    return false;
}

gateway_revoked_node_info_t *gateway_session_mgr_get_revoked_info(uint8_t node_id)
{
    (void)node_id;
    return NULL;
}

esp_err_t hal_session_key_lookup(uint8_t node_id,
                                 uint8_t *out_session_sel,
                                 uint8_t out_k_session_up[16],
                                 uint8_t out_k_session_dl[16],
                                 uint8_t out_nonce_prefix[8])
{
    (void)node_id;
    (void)out_session_sel;
    (void)out_k_session_up;
    (void)out_k_session_dl;
    (void)out_nonce_prefix;
    return ESP_ERR_NOT_FOUND;
}

void gateway_liveness_record_event(uint8_t node_id)
{
    (void)node_id;
}

void gateway_liveness_record_node_alive(uint8_t node_id)
{
    (void)node_id;
}

esp_err_t gateway_wal_push(gateway_wal_t *wal, const gateway_wal_event_t *event)
{
    (void)wal;
    (void)event;
    return ESP_OK;
}

esp_err_t lora_mac_v2_header_parse(const uint8_t *raw_buf, size_t len, lora_mac_v2_header_t *out_hdr)
{
    (void)raw_buf;
    (void)len;
    (void)out_hdr;
    return ESP_ERR_INVALID_ARG;
}

esp_err_t lora_mac_v2_header_encode(const lora_mac_v2_header_t *hdr,
                                    uint8_t *out_buf,
                                    size_t buf_size,
                                    size_t *out_written)
{
    (void)hdr;
    (void)out_buf;
    (void)buf_size;
    if (out_written != NULL) {
        *out_written = 0U;
    }
    return ESP_OK;
}

esp_err_t lora_mac_v2_build_nonce(const uint8_t prefix[8],
                                  uint8_t direction,
                                  uint32_t frame_counter,
                                  uint8_t out_nonce[LORA_MAC_V2_CCM_NONCE_LEN])
{
    (void)prefix;
    (void)direction;
    (void)frame_counter;
    if (out_nonce != NULL) {
        memset(out_nonce, 0, LORA_MAC_V2_CCM_NONCE_LEN);
    }
    return ESP_OK;
}

esp_err_t lora_mac_v2_down_revoke_serialize(const lora_mac_v2_down_revoke_t *revoke,
                                            uint8_t *out_buf,
                                            size_t buf_size,
                                            size_t *out_written)
{
    (void)revoke;
    (void)out_buf;
    (void)buf_size;
    if (out_written != NULL) {
        *out_written = 0U;
    }
    return ESP_OK;
}

esp_err_t lora_mac_v2_up_event_deserialize(const uint8_t *buf,
                                           size_t len,
                                           lora_mac_v2_up_event_t *out_event)
{
    (void)buf;
    (void)len;
    if (out_event != NULL) {
        memset(out_event, 0, sizeof(*out_event));
    }
    return ESP_OK;
}

esp_err_t lora_mac_v2_down_event_ack_serialize(const lora_mac_v2_down_event_ack_t *ack,
                                               uint8_t *out_buf,
                                               size_t buf_size,
                                               size_t *out_written)
{
    (void)ack;
    (void)out_buf;
    (void)buf_size;
    if (out_written != NULL) {
        *out_written = 0U;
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
    (void)plaintext;
    (void)pt_len;
    (void)out_ciphertext;
    (void)out_tag;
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
    (void)ciphertext;
    (void)ct_len;
    (void)tag;
    (void)out_plaintext;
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
    (void)plaintext;
    (void)pt_len;
    (void)out_ciphertext;
    (void)out_tag;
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

int main(void)
{
    test_up_join_key_conf_valid_publishes_handshake_done();
    test_up_join_key_conf_tx_failure_skips_handshake_done();
    test_up_join_key_conf_confirm_failure_skips_tx_and_heartbeat();
    test_up_join_key_conf_invalid_node_id_bounds_rejected();
    test_up_join_key_conf_heartbeat_queue_full_handled_gracefully();
    test_defensive_null_zero_and_wrong_length_checks();

    printf("All Gateway Radio Bridge unit tests PASSED successfully!\n");
    return 0;
}
