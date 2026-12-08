/**
 * @file test_node_event_tx.c
 * @brief Unit tests for Node Event TX and explicit ACK indicator logic.
 *
 * Authority: Issue #396, Issue #485, Issue #488, C Coding Standard v2.
 */

#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>

#include "esp_err.h"
#include "node_event_fifo.h"
#include "node_event_tx.h"
#include "node_arq.h"
#include "node_cad_backoff.h"
#include "node_radio_hal.h"
#include "lora_mac.h"

/* Assert macros */
#define ASSERT_TRUE(cond) do { \
    if (!(cond)) { \
        fprintf(stderr, "\nAssertion failed: %s at %s:%d\n", #cond, __FILE__, __LINE__); \
        return -1; \
    } \
} while (0)

#define ASSERT_EQUAL_INT(expected, actual) do { \
    if ((int)(expected) != (int)(actual)) { \
        fprintf(stderr, "\nAssertion failed: %s == %s (expected %d, got %d) at %s:%d\n", \
                #expected, #actual, (int)(expected), (int)(actual), __FILE__, __LINE__); \
        return -1; \
    } \
} while (0)

/* Mock state */
typedef enum {
    MOCK_SCENARIO_SUCCESS_ACK,
    MOCK_SCENARIO_FIFO_ACK_FAIL,
    MOCK_SCENARIO_CAD_BUSY,
    MOCK_SCENARIO_TX_FAIL,
    MOCK_SCENARIO_ACK_TIMEOUT,
    MOCK_SCENARIO_DOWN_REVOKE,
    MOCK_SCENARIO_REF_MISMATCH,
    MOCK_SCENARIO_CORRUPT_HEADER,
    MOCK_SCENARIO_HEARTBEAT_PROBE,
    MOCK_SCENARIO_UNKNOWN_TYPE,
    MOCK_SCENARIO_WRONG_NODE_ID,
    MOCK_SCENARIO_BAD_MIC,
    MOCK_SCENARIO_ENC_FAIL,
    MOCK_SCENARIO_TRAILING_BYTE_ACK,
    MOCK_SCENARIO_OVERSIZED_FRAME_68B,
    MOCK_SCENARIO_TRUNCATED_ACK_18B,
    MOCK_SCENARIO_TRUNCATED_REVOKE_18B,
    MOCK_SCENARIO_TRAILING_BYTE_REVOKE_20B,
    MOCK_SCENARIO_OVERSIZED_REVOKE_68B,
    MOCK_SCENARIO_TRUNCATED_PROBE_6B,
    MOCK_SCENARIO_TRAILING_BYTE_PROBE_8B,
    MOCK_SCENARIO_OVERSIZED_PROBE_68B,
    MOCK_SCENARIO_SCRIPTED,
} mock_scenario_t;

typedef enum {
    MOCK_RADIO_OP_CAD = 1,
    MOCK_RADIO_OP_TX,
    MOCK_RADIO_OP_RX_SINGLE,
    MOCK_RADIO_OP_READ_FRAME,
    MOCK_RADIO_OP_STANDBY,
    MOCK_RADIO_OP_SLEEP,
} mock_radio_op_t;

typedef struct {
    esp_err_t rx_err;
    size_t len;
    uint8_t data[128];
    bool bad_mic;
    uint32_t ack_event_ref;
    uint32_t advance_time_ms;
} mock_rx_step_t;

static mock_scenario_t s_scenario = MOCK_SCENARIO_SUCCESS_ACK;
static uint32_t s_mock_target_ack_ref = 1;
static uint32_t s_tx_call_count = 0U;
static node_event_fifo_t *s_test_fifo_hook = NULL;

static uint32_t s_mock_time_ms = 0U;
static uint32_t s_mock_time_step_on_read_ms = 0U;
static mock_radio_op_t s_radio_ops[256];
static size_t s_radio_op_count = 0U;
static uint32_t s_read_frame_wait_args[64];
static size_t s_read_frame_call_count = 0U;
static uint8_t s_arq_retry_args[16];
static size_t s_arq_retry_call_count = 0U;
static uint32_t s_sleep_call_count = 0U;
static uint32_t s_standby_call_count = 0U;

static bool s_scripted_cad_busy[32];
static size_t s_scripted_cad_count = 0U;
static size_t s_scripted_cad_idx = 0U;

static mock_rx_step_t s_scripted_rx[32];
static size_t s_scripted_rx_count = 0U;
static size_t s_scripted_rx_idx = 0U;
static bool s_scripted_rx_repeat_last = false;
static bool s_current_step_bad_mic = false;
static uint32_t s_current_step_ack_ref = 1U;

static void record_radio_op(mock_radio_op_t op)
{
    if (s_radio_op_count < (sizeof(s_radio_ops) / sizeof(s_radio_ops[0]))) {
        s_radio_ops[s_radio_op_count++] = op;
    }
}

static void reset_mock_tracking(void)
{
    s_mock_time_ms = 0U;
    s_mock_time_step_on_read_ms = 0U;
    s_radio_op_count = 0U;
    s_read_frame_call_count = 0U;
    s_arq_retry_call_count = 0U;
    s_tx_call_count = 0U;
    s_sleep_call_count = 0U;
    s_standby_call_count = 0U;
    s_scripted_cad_count = 0U;
    s_scripted_cad_idx = 0U;
    s_scripted_rx_count = 0U;
    s_scripted_rx_idx = 0U;
    s_scripted_rx_repeat_last = false;
    s_current_step_bad_mic = false;
    s_current_step_ack_ref = 1U;
}

/* Mock sx1276_driver functions */
esp_err_t sx1276_cad(bool *activity_detected, uint32_t timeout_ticks)
{
    (void)timeout_ticks;
    record_radio_op(MOCK_RADIO_OP_CAD);
    if (s_scenario == MOCK_SCENARIO_SCRIPTED) {
        if (s_scripted_cad_idx < s_scripted_cad_count) {
            *activity_detected = s_scripted_cad_busy[s_scripted_cad_idx++];
        } else {
            *activity_detected = false;
        }
        return ESP_OK;
    }
    if (s_scenario == MOCK_SCENARIO_CAD_BUSY) {
        *activity_detected = true;
    } else {
        *activity_detected = false;
    }
    return ESP_OK;
}

esp_err_t sx1276_tx(const uint8_t *data, size_t len, uint32_t timeout_ticks)
{
    (void)data;
    (void)len;
    (void)timeout_ticks;
    record_radio_op(MOCK_RADIO_OP_TX);
    s_tx_call_count++;
    if (s_scenario == MOCK_SCENARIO_TX_FAIL) {
        return ESP_ERR_TIMEOUT;
    }
    return ESP_OK;
}

esp_err_t sx1276_standby(void)
{
    record_radio_op(MOCK_RADIO_OP_STANDBY);
    s_standby_call_count++;
    return ESP_OK;
}

esp_err_t sx1276_sleep(void)
{
    record_radio_op(MOCK_RADIO_OP_SLEEP);
    s_sleep_call_count++;
    return ESP_OK;
}

/* Mock backoff / hal functions */
uint32_t node_get_cad_contention_window_ms(uint8_t attempt)
{
    (void)attempt;
    return 16;
}

uint32_t node_calculate_cad_backoff_ms(uint8_t attempt)
{
    (void)attempt;
    return 10;
}

esp_err_t node_smart_backoff(uint32_t duration_ms)
{
    (void)duration_ms;
    return ESP_OK;
}

uint32_t node_radio_hal_get_time_ms(void)
{
    return s_mock_time_ms;
}

esp_err_t node_radio_hal_rx_single(uint32_t timeout_ms)
{
    (void)timeout_ms;
    record_radio_op(MOCK_RADIO_OP_RX_SINGLE);
    return ESP_OK;
}

esp_err_t node_radio_hal_read_frame(uint8_t *buffer, size_t *out_length, uint32_t timeout_ms)
{
    record_radio_op(MOCK_RADIO_OP_READ_FRAME);
    if (s_read_frame_call_count < (sizeof(s_read_frame_wait_args) / sizeof(s_read_frame_wait_args[0]))) {
        s_read_frame_wait_args[s_read_frame_call_count] = timeout_ms;
    }
    s_read_frame_call_count++;
    s_mock_time_ms += s_mock_time_step_on_read_ms;

    if (s_scenario == MOCK_SCENARIO_SCRIPTED) {
        if (s_scripted_rx_count == 0U) {
            return ESP_ERR_TIMEOUT;
        }
        size_t idx = s_scripted_rx_idx;
        if (idx >= s_scripted_rx_count) {
            if (!s_scripted_rx_repeat_last) {
                return ESP_ERR_TIMEOUT;
            }
            idx = s_scripted_rx_count - 1U;
        } else {
            s_scripted_rx_idx++;
        }

        const mock_rx_step_t *step = &s_scripted_rx[idx];
        s_mock_time_ms += step->advance_time_ms;
        s_current_step_bad_mic = step->bad_mic;
        s_current_step_ack_ref = step->ack_event_ref;
        if (step->rx_err != ESP_OK) {
            *out_length = 0U;
            return step->rx_err;
        }
        *out_length = step->len;
        if (step->len > 0U) {
            memcpy(buffer, step->data, step->len);
        }
        return ESP_OK;
    }
    if (s_scenario == MOCK_SCENARIO_ACK_TIMEOUT || s_scenario == MOCK_SCENARIO_CAD_BUSY || s_scenario == MOCK_SCENARIO_TX_FAIL) {
        return ESP_ERR_TIMEOUT;
    }

    if (s_scenario == MOCK_SCENARIO_CORRUPT_HEADER) {
        memset(buffer, 0, 19);
        *out_length = 19;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_HEARTBEAT_PROBE) {
        /* 7-byte DOWN_HEARTBEAT_PROBE frame */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_HEARTBEAT_PROBE & 0xFF);
        buffer[1] = 0x01;
        buffer[2] = 0x00;
        memset(&buffer[3], 0x5A, 4);
        *out_length = 7;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_UNKNOWN_TYPE) {
        /* 19-byte valid V2 header with non-ACK type */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_HEARTBEAT_PROBE & 0xFF);
        buffer[1] = 1; /* node_id */
        buffer[2] = 0; /* session_sel */
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0;
        memset(&buffer[7], 0xAA, 4);
        memset(&buffer[11], 0xBB, 8);
        *out_length = 19;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_WRONG_NODE_ID) {
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_EVENT_ACK & 0xFF);
        buffer[1] = 2; /* wrong node_id (expected 1) */
        buffer[2] = 0;
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0;
        memset(&buffer[7], 0xAA, 4);
        memset(&buffer[11], 0xBB, 8);
        *out_length = 19;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_DOWN_REVOKE) {
        /* Construct a valid 19-byte DOWN_REVOKE frame: 7B hdr, 4B ct, 8B tag */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_REVOKE & 0xFF);
        buffer[1] = 1; /* node_id */
        buffer[2] = 0; /* session_sel */
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0; /* frame_counter */
        memset(&buffer[7], 0xAA, 4); /* ciphertext */
        memset(&buffer[11], 0xBB, 8); /* MIC/tag */
        *out_length = 19;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_TRAILING_BYTE_ACK) {
        /* Valid 19-byte DOWN_EVENT_ACK prefix + 1 trailing byte (20B total) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_EVENT_ACK & 0xFF);
        buffer[1] = 1; /* node_id */
        buffer[2] = 0; /* session_sel */
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0; /* frame_counter */
        memset(&buffer[7], 0xAA, 4); /* ciphertext */
        memset(&buffer[11], 0xBB, 8); /* MIC/tag */
        buffer[19] = 0xEE;
        *out_length = 20U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_OVERSIZED_FRAME_68B) {
        /* Valid 19-byte DOWN_EVENT_ACK prefix + 49 extra bytes (68B total, >64B stack boundary) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_EVENT_ACK & 0xFF);
        buffer[1] = 1; /* node_id */
        buffer[2] = 0; /* session_sel */
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0; /* frame_counter */
        memset(&buffer[7], 0xAA, 4); /* ciphertext */
        memset(&buffer[11], 0xBB, 8); /* MIC/tag */
        memset(&buffer[19], 0x5A, 49U);
        *out_length = 68U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_TRUNCATED_ACK_18B) {
        /* Truncated 18-byte DOWN_EVENT_ACK (off-by-one boundary) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_EVENT_ACK & 0xFF);
        buffer[1] = 1; /* node_id */
        buffer[2] = 0; /* session_sel */
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0; /* frame_counter */
        memset(&buffer[7], 0xAA, 4U); /* ciphertext */
        memset(&buffer[11], 0xBB, 7U); /* truncated MIC/tag */
        *out_length = 18U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_TRUNCATED_REVOKE_18B) {
        /* Truncated 18-byte DOWN_REVOKE (off-by-one boundary) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_REVOKE & 0xFF);
        buffer[1] = 1; /* node_id */
        buffer[2] = 0; /* session_sel */
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0; /* frame_counter */
        memset(&buffer[7], 0xAA, 4U); /* ciphertext */
        memset(&buffer[11], 0xBB, 7U); /* truncated MIC/tag */
        *out_length = 18U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_TRAILING_BYTE_REVOKE_20B) {
        /* Valid 19-byte DOWN_REVOKE prefix + 1 trailing byte (20B total) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_REVOKE & 0xFF);
        buffer[1] = 1; /* node_id */
        buffer[2] = 0; /* session_sel */
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0; /* frame_counter */
        memset(&buffer[7], 0xAA, 4U); /* ciphertext */
        memset(&buffer[11], 0xBB, 8U); /* MIC/tag */
        buffer[19] = 0xEE;
        *out_length = 20U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_OVERSIZED_REVOKE_68B) {
        /* Valid 19-byte DOWN_REVOKE prefix + 49 extra bytes (68B total, >64B stack boundary) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_REVOKE & 0xFF);
        buffer[1] = 1; /* node_id */
        buffer[2] = 0; /* session_sel */
        buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0; /* frame_counter */
        memset(&buffer[7], 0xAA, 4U); /* ciphertext */
        memset(&buffer[11], 0xBB, 8U); /* MIC/tag */
        memset(&buffer[19], 0x5A, 49U);
        *out_length = 68U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_TRUNCATED_PROBE_6B) {
        /* Truncated 6-byte DOWN_HEARTBEAT_PROBE (off-by-one boundary) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_HEARTBEAT_PROBE & 0xFF);
        buffer[1] = 0x01;
        buffer[2] = 0x00;
        memset(&buffer[3], 0x5A, 3U);
        *out_length = 6U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_TRAILING_BYTE_PROBE_8B) {
        /* Valid 7-byte DOWN_HEARTBEAT_PROBE prefix + 1 trailing byte (8B total) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_HEARTBEAT_PROBE & 0xFF);
        buffer[1] = 0x01;
        buffer[2] = 0x00;
        memset(&buffer[3], 0x5A, 4U);
        buffer[7] = 0xEE;
        *out_length = 8U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_OVERSIZED_PROBE_68B) {
        /* Valid 7-byte DOWN_HEARTBEAT_PROBE prefix + 61 extra bytes (68B total, >64B stack boundary) */
        buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_HEARTBEAT_PROBE & 0xFF);
        buffer[1] = 0x01;
        buffer[2] = 0x00;
        memset(&buffer[3], 0x5A, 4U);
        memset(&buffer[7], 0x5A, 61U);
        *out_length = 68U;
        return ESP_OK;
    }

    if (s_scenario == MOCK_SCENARIO_FIFO_ACK_FAIL && s_test_fifo_hook != NULL) {
        /* Simulate concurrent purge/corruption right before ACK evaluation */
        s_test_fifo_hook->count = 0;
    }

    /* Nominal DOWN_EVENT_ACK frame: 7B hdr, 4B ct, 8B tag */
    buffer[0] = (uint8_t)(LORA_MAC_V2_TYPE_DOWN_EVENT_ACK & 0xFF);
    buffer[1] = 1; /* node_id */
    buffer[2] = 0; /* session_sel */
    buffer[3] = 1; buffer[4] = 0; buffer[5] = 0; buffer[6] = 0; /* frame_counter */
    memset(&buffer[7], 0xAA, 4); /* ciphertext */
    memset(&buffer[11], 0xBB, 8); /* MIC/tag */
    *out_length = 19;
    return ESP_OK;
}

bool node_arq_should_retry(uint8_t current_retry, uint8_t max_retries)
{
    return current_retry < max_retries;
}

uint32_t node_calculate_arq_backoff_retry_ms(uint8_t retry_attempt)
{
    if (s_arq_retry_call_count < (sizeof(s_arq_retry_args) / sizeof(s_arq_retry_args[0]))) {
        s_arq_retry_args[s_arq_retry_call_count] = retry_attempt;
    }
    s_arq_retry_call_count++;
    return 200U;
}

uint32_t node_calculate_arq_backoff_ms(void)
{
    return node_calculate_arq_backoff_retry_ms(1U);
}

esp_err_t node_reset_sx1276_fifo_tx_ptr(void)
{
    return ESP_OK;
}

/* Mock crypto functions */
esp_err_t lora_mac_crypto_encrypt_up_event(const uint8_t *key, const uint8_t *nonce,
                                          const uint8_t *aad, size_t aad_len,
                                          const uint8_t *plaintext, size_t pt_len,
                                          uint8_t *ciphertext, uint8_t *tag)
{
    (void)key; (void)nonce; (void)aad; (void)aad_len;
    if (s_scenario == MOCK_SCENARIO_ENC_FAIL) {
        return ESP_FAIL;
    }
    memcpy(ciphertext, plaintext, pt_len);
    memset(tag, 0xCC, 8);
    return ESP_OK;
}

void lora_mac_crypto_zeroize(void *buf, size_t len)
{
    if (buf && len > 0) {
        memset(buf, 0, len);
    }
}

esp_err_t lora_mac_crypto_decrypt_down_ack(const uint8_t *key, const uint8_t *nonce,
                                          const uint8_t *aad, size_t aad_len,
                                          const uint8_t *ciphertext, size_t ct_len,
                                          const uint8_t *tag, uint8_t *plaintext)
{
    (void)key; (void)nonce; (void)aad; (void)aad_len; (void)ciphertext; (void)ct_len; (void)tag;
    if (s_scenario == MOCK_SCENARIO_SCRIPTED) {
        if (s_current_step_bad_mic) {
            return ESP_ERR_INVALID_CRC;
        }
        uint32_t scripted_ref = s_current_step_ack_ref;
        plaintext[0] = (uint8_t)((scripted_ref >> 24) & 0xFF);
        plaintext[1] = (uint8_t)((scripted_ref >> 16) & 0xFF);
        plaintext[2] = (uint8_t)((scripted_ref >> 8) & 0xFF);
        plaintext[3] = (uint8_t)(scripted_ref & 0xFF);
        return ESP_OK;
    }
    if (s_scenario == MOCK_SCENARIO_BAD_MIC) {
        return ESP_ERR_INVALID_CRC;
    }
    /* Deserialize will read 4 bytes for event_ref */
    uint32_t ref = (s_scenario == MOCK_SCENARIO_REF_MISMATCH) ? 9999 : s_mock_target_ack_ref;
    plaintext[0] = (uint8_t)((ref >> 24) & 0xFF);
    plaintext[1] = (uint8_t)((ref >> 16) & 0xFF);
    plaintext[2] = (uint8_t)((ref >> 8) & 0xFF);
    plaintext[3] = (uint8_t)(ref & 0xFF);
    return ESP_OK;
}

esp_err_t lora_mac_crypto_decrypt_down_revoke(const uint8_t *key, const uint8_t *nonce,
                                             const uint8_t *aad, size_t aad_len,
                                             const uint8_t *ciphertext, size_t ct_len,
                                             const uint8_t *tag, uint8_t *plaintext)
{
    (void)key; (void)nonce; (void)aad; (void)aad_len; (void)ciphertext; (void)ct_len; (void)tag;
    memset(plaintext, 0, 4);
    return ESP_OK;
}

/* Unit Tests */
static int test_arg_validation(void)
{
    node_mac_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    node_event_fifo_t fifo;
    memset(&fifo, 0, sizeof(fifo));
    uint32_t counter = 0;
    bool acked = false;

    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_cad_event_tx_and_ack(NULL, &fifo, &counter, &acked));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_cad_event_tx_and_ack(&cfg, NULL, &counter, &acked));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_cad_event_tx_and_ack(&cfg, &fifo, NULL, &acked));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_cad_event_tx_and_ack(&cfg, &fifo, &counter, NULL));

    return 0;
}

static int test_empty_fifo(void)
{
    node_mac_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));
    uint32_t counter = 0;
    bool acked = true;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    ASSERT_EQUAL_INT(ESP_OK, err);
    ASSERT_TRUE(!acked);
    ASSERT_EQUAL_INT(0, (int)counter);

    return 0;
}

static int test_cad_busy_timeout(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));
    uint32_t ref = 0;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100, 0x01, 88, &ref));

    uint32_t counter = 0;
    bool acked = true;
    s_scenario = MOCK_SCENARIO_CAD_BUSY;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!acked);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));

    return 0;
}

static int test_tx_fail_timeout(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));
    uint32_t ref = 0;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100, 0x01, 88, &ref));

    uint32_t counter = 0;
    bool acked = true;
    s_scenario = MOCK_SCENARIO_TX_FAIL;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!acked);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));

    return 0;
}

static int test_down_revoke(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));
    uint32_t ref = 0;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100, 0x01, 88, &ref));

    uint32_t counter = 0;
    bool acked = true;
    s_scenario = MOCK_SCENARIO_DOWN_REVOKE;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, err);
    ASSERT_TRUE(!acked);

    return 0;
}

static int test_successful_ack(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));
    uint32_t ref = 0;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100, 0x01, 88, &ref));

    uint32_t counter = 0;
    bool acked = false;
    s_scenario = MOCK_SCENARIO_SUCCESS_ACK;
    s_mock_target_ack_ref = 1;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    ASSERT_EQUAL_INT(ESP_OK, err);
    ASSERT_TRUE(acked);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));

    return 0;
}

static int test_multi_event_fifo_partial_ack(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));

    uint32_t ref1 = 0;
    uint32_t ref2 = 0;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100, 0x01, 88, &ref1));
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 101, 0x01, 95, &ref2));
    ASSERT_EQUAL_INT(2, (int)node_event_fifo_get_pending_count(&fifo));

    uint32_t counter = 0;
    bool acked = false;
    s_scenario = MOCK_SCENARIO_SUCCESS_ACK;
    s_mock_target_ack_ref = 1;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    ASSERT_EQUAL_INT(ESP_OK, err);
    ASSERT_TRUE(acked);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));

    /* Verify remaining item in FIFO is Ref 2 */
    node_event_fifo_item_t item;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_peek_pending(&fifo, &item));
    ASSERT_EQUAL_INT(2, (int)item.event_ref);

    return 0;
}

static int test_fifo_ack_failure_non_fatal(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));
    uint32_t ref = 0;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100, 0x01, 88, &ref));

    uint32_t counter = 0;
    bool acked = true;
    s_scenario = MOCK_SCENARIO_FIFO_ACK_FAIL;
    s_mock_target_ack_ref = 1;
    s_test_fifo_hook = &fifo;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    s_test_fifo_hook = NULL;

    /* Must return the error code from FIFO ACK, not ESP_OK and not ESP_ERR_INVALID_STATE */
    ASSERT_EQUAL_INT(ESP_ERR_NOT_FOUND, err);
    ASSERT_TRUE(!acked);

    return 0;
}

static int test_negative_ref_mismatch_no_ack(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));
    uint32_t ref = 0;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100, 0x01, 88, &ref));

    uint32_t counter = 0;
    bool acked = false;
    s_scenario = MOCK_SCENARIO_REF_MISMATCH;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!acked);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));

    return 0;
}

static int test_negative_corrupt_header_no_ack(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0, 1));
    uint32_t ref = 0;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100, 0x01, 88, &ref));

    uint32_t counter = 0;
    bool acked = false;
    s_scenario = MOCK_SCENARIO_CORRUPT_HEADER;

    esp_err_t err = node_cad_event_tx_and_ack(&cfg, &fifo, &counter, &acked);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!acked);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));

    return 0;
}

static int test_ex_arg_validation(void)
{
    node_mac_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    node_event_fifo_t fifo;
    memset(&fifo, 0, sizeof(fifo));
    uint32_t counter = 0U;
    node_event_tx_result_t res;

    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_cad_event_tx_and_ack_ex(NULL, &fifo, &counter, NULL, &res));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_cad_event_tx_and_ack_ex(&cfg, NULL, &counter, NULL, &res));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_cad_event_tx_and_ack_ex(&cfg, &fifo, NULL, NULL, &res));
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_ARG, node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, NULL, NULL));

    return 0;
}

static int test_ex_ack_only_drops_down_revoke(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 0, &ref));

    uint32_t counter = 0U;
    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    node_event_tx_result_t res;
    s_scenario = MOCK_SCENARIO_DOWN_REVOKE;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res.outcome);
    ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res.tx_attempts);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_dropped_count(&fifo));

    return 0;
}

static int test_ex_ack_only_drops_probe_and_unknown(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };

    const mock_scenario_t drop_scenarios[] = {
        MOCK_SCENARIO_HEARTBEAT_PROBE,
        MOCK_SCENARIO_UNKNOWN_TYPE,
        MOCK_SCENARIO_WRONG_NODE_ID,
        MOCK_SCENARIO_BAD_MIC,
    };

    uint32_t counter = 0U;
    for (size_t i = 0U; i < sizeof(drop_scenarios) / sizeof(drop_scenarios[0]); i++) {
        uint32_t ref = 0U;
        ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U + (uint32_t)i, 0x01U, 0, &ref));
        node_event_tx_result_t res;
        s_scenario = drop_scenarios[i];

        esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res);
        ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
        ASSERT_TRUE(!res.event_acked);
        ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res.outcome);
        ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res.tx_attempts);
        ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    }
    ASSERT_EQUAL_INT(4, (int)node_event_fifo_get_dropped_count(&fifo));

    return 0;
}

static int test_ex_discard_head_on_cad_busy(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref1 = 0U, ref2 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 0, &ref1));
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 101U, 0x01U, 1, &ref2));

    uint32_t counter = 0U;
    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    node_event_tx_result_t res;
    reset_mock_tracking();
    s_scenario = MOCK_SCENARIO_CAD_BUSY;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_CAD_EXHAUSTED, res.outcome);
    ASSERT_EQUAL_INT((int)(NODE_CAD_MAX_RETRIES * NODE_ARQ_MAX_RETRIES), (int)res.cad_attempts);
    ASSERT_EQUAL_INT(0, (int)res.tx_attempts);
    ASSERT_EQUAL_INT((int)(NODE_ARQ_MAX_RETRIES - 1U), (int)s_arq_retry_call_count);
    ASSERT_EQUAL_INT(1, (int)s_arq_retry_args[0]);
    ASSERT_EQUAL_INT(2, (int)s_arq_retry_args[1]);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));

    /* Next item must advance to ref2 */
    node_event_fifo_item_t next_item;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_peek_pending(&fifo, &next_item));
    ASSERT_EQUAL_INT((int)ref2, (int)next_item.event_ref);

    return 0;
}

static int test_ex_discard_head_on_tx_fail_and_ack_timeout(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };

    uint32_t counter = 0U;
    uint32_t ref1 = 0U, ref2 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 0, &ref1));
    node_event_tx_result_t res1;
    s_scenario = MOCK_SCENARIO_TX_FAIL;
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res1));
    ASSERT_TRUE(!res1.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res1.outcome);
    ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res1.tx_attempts);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));

    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 101U, 0x01U, 1, &ref2));
    node_event_tx_result_t res2;
    s_scenario = MOCK_SCENARIO_ACK_TIMEOUT;
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res2));
    ASSERT_TRUE(!res2.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res2.outcome);
    ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res2.tx_attempts);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(2, (int)node_event_fifo_get_dropped_count(&fifo));

    return 0;
}

static int test_ex_valid_ack_and_encrypt_error_discard(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };

    uint32_t ref1 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 0, &ref1));
    uint32_t counter = 0U;
    node_event_tx_result_t res;
    s_scenario = MOCK_SCENARIO_SUCCESS_ACK;
    s_mock_target_ack_ref = ref1;

    ASSERT_EQUAL_INT(ESP_OK, node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res));
    ASSERT_TRUE(res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_ACKED, res.outcome);
    ASSERT_EQUAL_INT(1, (int)res.tx_attempts);
    ASSERT_EQUAL_INT(1, (int)res.cad_attempts);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_dropped_count(&fifo));

    /* Encryption failure discards head when discard_head_on_failure=true */
    uint32_t ref2 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 101U, 0x01U, 0, &ref2));
    s_scenario = MOCK_SCENARIO_ENC_FAIL;
    ASSERT_EQUAL_INT(ESP_FAIL, node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res));
    ASSERT_TRUE(!res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_ERROR, res.outcome);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_dropped_count(&fifo));

    return 0;
}

static int test_ex_uplink_counter_rollover_guard(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 0, &ref));

    /* Case 1: discard_head_on_failure == false preserves FIFO head and blocks TX */
    uint32_t counter = UINT32_MAX;
    const node_event_tx_options_t opts_preserve = {
        .ack_only_downlink = true,
        .discard_head_on_failure = false,
    };
    node_event_tx_result_t res;
    s_tx_call_count = 0U;
    s_scenario = MOCK_SCENARIO_SUCCESS_ACK;
    s_mock_target_ack_ref = ref;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts_preserve, &res);
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, err);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_ERROR, res.outcome);
    ASSERT_TRUE(!res.event_acked);
    ASSERT_TRUE(counter == UINT32_MAX);
    ASSERT_TRUE(s_tx_call_count == 0U);
    ASSERT_TRUE(res.tx_attempts == 0U);
    ASSERT_TRUE(res.cad_attempts == 0U);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_dropped_count(&fifo));

    /* Case 2: discard_head_on_failure == true discards FIFO head and blocks TX */
    const node_event_tx_options_t opts_discard = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    s_tx_call_count = 0U;

    err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts_discard, &res);
    ASSERT_EQUAL_INT(ESP_ERR_INVALID_STATE, err);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_ERROR, res.outcome);
    ASSERT_TRUE(!res.event_acked);
    ASSERT_TRUE(counter == UINT32_MAX);
    ASSERT_TRUE(s_tx_call_count == 0U);
    ASSERT_TRUE(res.tx_attempts == 0U);
    ASSERT_TRUE(res.cad_attempts == 0U);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_dropped_count(&fifo));

    return 0;
}

static int test_ex_rejects_trailing_byte_and_oversized_downlink(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };

    uint32_t counter = 0U;

    /* Case 1: 20-byte frame (19B valid ACK + 1 trailing byte) must be rejected fail-closed */
    uint32_t ref1 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 0, &ref1));
    node_event_tx_result_t res1;
    s_mock_target_ack_ref = ref1;
    s_scenario = MOCK_SCENARIO_TRAILING_BYTE_ACK;

    esp_err_t err1 = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res1);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err1);
    ASSERT_TRUE(!res1.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res1.outcome);
    ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res1.tx_attempts);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_dropped_count(&fifo));

    /* Case 2: 68-byte oversized frame must be rejected fail-closed without stack overflow */
    uint32_t ref2 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 101U, 0x01U, 1, &ref2));
    node_event_tx_result_t res2;
    s_mock_target_ack_ref = ref2;
    s_scenario = MOCK_SCENARIO_OVERSIZED_FRAME_68B;

    esp_err_t err2 = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res2);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err2);
    ASSERT_TRUE(!res2.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res2.outcome);
    ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res2.tx_attempts);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(2, (int)node_event_fifo_get_dropped_count(&fifo));

    return 0;
}

static int test_ex_rejects_truncated_and_normal_mode_trailing_revoke(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));

    uint32_t counter = 0U;

    /* Case 1: 18-byte truncated DOWN_EVENT_ACK (off-by-one) must be rejected fail-closed */
    const node_event_tx_options_t ack_only_opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    uint32_t ref1 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 0, &ref1));
    node_event_tx_result_t res1;
    s_mock_target_ack_ref = ref1;
    s_scenario = MOCK_SCENARIO_TRUNCATED_ACK_18B;

    esp_err_t err1 = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &ack_only_opts, &res1);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err1);
    ASSERT_TRUE(!res1.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res1.outcome);
    ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res1.tx_attempts);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_dropped_count(&fifo));

    /* Case 2: 20-byte trailing-byte DOWN_REVOKE in Normal mode must be rejected fail-closed */
    const node_event_tx_options_t normal_opts = {
        .ack_only_downlink = false,
        .discard_head_on_failure = false,
    };
    uint32_t ref2 = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 101U, 0x01U, 1, &ref2));
    node_event_tx_result_t res2;
    s_scenario = MOCK_SCENARIO_TRAILING_BYTE_REVOKE_20B;

    esp_err_t err2 = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &normal_opts, &res2);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err2);
    ASSERT_TRUE(!res2.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res2.outcome);
    ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res2.tx_attempts);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_dropped_count(&fifo));

    node_event_fifo_item_t head_item;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_peek_pending(&fifo, &head_item));
    ASSERT_EQUAL_INT((int)ref2, (int)head_item.event_ref);

    return 0;
}

static int test_listen_downlink_revoke_bounds(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    bool revoked = false;

    /* Valid 19B DOWN_REVOKE -> ESP_OK and revoked == true */
    s_scenario = MOCK_SCENARIO_DOWN_REVOKE;
    ASSERT_EQUAL_INT(ESP_OK, node_listen_downlink_revoke(&cfg, 400U, &revoked));
    ASSERT_TRUE(revoked);

    /* 18B truncated DOWN_REVOKE -> rejected fail-closed */
    revoked = true;
    s_scenario = MOCK_SCENARIO_TRUNCATED_REVOKE_18B;
    ASSERT_EQUAL_INT(ESP_OK, node_listen_downlink_revoke(&cfg, 400U, &revoked));
    ASSERT_TRUE(!revoked);

    /* 20B trailing-byte DOWN_REVOKE -> rejected fail-closed */
    revoked = true;
    s_scenario = MOCK_SCENARIO_TRAILING_BYTE_REVOKE_20B;
    ASSERT_EQUAL_INT(ESP_OK, node_listen_downlink_revoke(&cfg, 400U, &revoked));
    ASSERT_TRUE(!revoked);

    /* 68B oversized DOWN_REVOKE-prefixed frame (>64B stack boundary) -> rejected safely */
    revoked = true;
    s_scenario = MOCK_SCENARIO_OVERSIZED_REVOKE_68B;
    ASSERT_EQUAL_INT(ESP_OK, node_listen_downlink_revoke(&cfg, 400U, &revoked));
    ASSERT_TRUE(!revoked);

    return 0;
}

static int test_listen_and_respond_probe_bounds(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };

    /* Valid 7B DOWN_HEARTBEAT_PROBE -> ESP_OK and 1 heartbeat ACK TX */
    s_tx_call_count = 0U;
    s_scenario = MOCK_SCENARIO_HEARTBEAT_PROBE;
    ASSERT_EQUAL_INT(ESP_OK, node_listen_and_respond_probe(&cfg, 400U));
    ASSERT_TRUE(s_tx_call_count == 1U);

    /* 6B truncated DOWN_HEARTBEAT_PROBE -> rejected fail-closed, 0 TX */
    s_tx_call_count = 0U;
    s_scenario = MOCK_SCENARIO_TRUNCATED_PROBE_6B;
    ASSERT_EQUAL_INT(ESP_OK, node_listen_and_respond_probe(&cfg, 400U));
    ASSERT_TRUE(s_tx_call_count == 0U);

    /* 8B trailing-byte DOWN_HEARTBEAT_PROBE -> rejected fail-closed, 0 TX */
    s_tx_call_count = 0U;
    s_scenario = MOCK_SCENARIO_TRAILING_BYTE_PROBE_8B;
    ASSERT_EQUAL_INT(ESP_OK, node_listen_and_respond_probe(&cfg, 400U));
    ASSERT_TRUE(s_tx_call_count == 0U);

    /* 68B oversized DOWN_HEARTBEAT_PROBE-prefixed frame (>64B stack boundary) -> rejected safely */
    s_tx_call_count = 0U;
    s_scenario = MOCK_SCENARIO_OVERSIZED_PROBE_68B;
    ASSERT_EQUAL_INT(ESP_OK, node_listen_and_respond_probe(&cfg, 400U));
    ASSERT_TRUE(s_tx_call_count == 0U);

    return 0;
}

static void build_mock_ack_frame(mock_rx_step_t *step,
                                 uint8_t ver_type,
                                 uint8_t node_id,
                                 uint32_t ack_ref,
                                 bool bad_mic,
                                 uint32_t advance_ms)
{
    memset(step, 0, sizeof(*step));
    step->rx_err = ESP_OK;
    step->len = LORA_MAC_V2_LEN_DOWN_EVENT_ACK;
    step->data[0] = ver_type;
    step->data[1] = node_id;
    step->data[2] = 0U;
    step->data[3] = 0U;
    step->data[4] = 0U;
    step->data[5] = 0U;
    step->data[6] = 1U;
    memset(&step->data[7], 0xAA, 4U);
    memset(&step->data[11], 0xBB, 8U);
    step->bad_mic = bad_mic;
    step->ack_event_ref = ack_ref;
    step->advance_time_ms = advance_ms;
}

static int test_ex_immediate_tx_to_rx_and_foreign_burst_filtering(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 42, &ref));

    reset_mock_tracking();
    s_scenario = MOCK_SCENARIO_SCRIPTED;

    /* 1. Foreign 26-byte UP_EVENT from peer node #2 (+60 ms) */
    memset(&s_scripted_rx[0], 0, sizeof(s_scripted_rx[0]));
    s_scripted_rx[0].rx_err = ESP_OK;
    s_scripted_rx[0].len = LORA_MAC_V2_LEN_UP_EVENT;
    s_scripted_rx[0].data[0] = (uint8_t)LORA_MAC_V2_TYPE_UP_EVENT;
    s_scripted_rx[0].data[1] = 2U;
    s_scripted_rx[0].advance_time_ms = 60U;

    /* 2. 1-byte DOWN_TEST_MODE 0x53 (+30 ms) */
    memset(&s_scripted_rx[1], 0, sizeof(s_scripted_rx[1]));
    s_scripted_rx[1].rx_err = ESP_OK;
    s_scripted_rx[1].len = LORA_MAC_V2_LEN_DOWN_TEST_MODE;
    s_scripted_rx[1].data[0] = (uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE;
    s_scripted_rx[1].advance_time_ms = 30U;

    /* 3. 7-byte DOWN_HEARTBEAT_PROBE (+40 ms) */
    memset(&s_scripted_rx[2], 0, sizeof(s_scripted_rx[2]));
    s_scripted_rx[2].rx_err = ESP_OK;
    s_scripted_rx[2].len = 7U;
    s_scripted_rx[2].data[0] = (uint8_t)LORA_MAC_V2_TYPE_DOWN_HEARTBEAT_PROBE;
    s_scripted_rx[2].advance_time_ms = 40U;

    /* 4. 19-byte DOWN_EVENT_ACK addressed to wrong node_id=2 (+55 ms) */
    build_mock_ack_frame(&s_scripted_rx[3], (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK, 2U, ref, false, 55U);

    /* 5. 19-byte DOWN_EVENT_ACK for node_id=1 with bad AES-CCM MIC (+55 ms) */
    build_mock_ack_frame(&s_scripted_rx[4], (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK, 1U, ref, true, 55U);

    /* 6. 19-byte DOWN_EVENT_ACK for node_id=1 with wrong event_ref=9999 (+55 ms) */
    build_mock_ack_frame(&s_scripted_rx[5], (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK, 1U, 9999U, false, 55U);

    /* 7. 19-byte DOWN_REVOKE ignored in ack_only_downlink=true mode (+55 ms) */
    build_mock_ack_frame(&s_scripted_rx[6], (uint8_t)LORA_MAC_V2_TYPE_DOWN_REVOKE, 1U, 0U, false, 55U);

    /* 8. Oversized frame returning ESP_ERR_INVALID_SIZE from HAL (+50 ms) */
    memset(&s_scripted_rx[7], 0, sizeof(s_scripted_rx[7]));
    s_scripted_rx[7].rx_err = ESP_ERR_INVALID_SIZE;
    s_scripted_rx[7].advance_time_ms = 50U;

    /* 9. Valid 19-byte DOWN_EVENT_ACK for node_id=1 and matching ref (+55 ms; total 455 ms < 800 ms) */
    build_mock_ack_frame(&s_scripted_rx[8], (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK, 1U, ref, false, 55U);

    s_scripted_rx_count = 9U;

    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    uint32_t counter = 0U;
    node_event_tx_result_t res;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res);
    ASSERT_EQUAL_INT(ESP_OK, err);
    ASSERT_TRUE(res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_ACKED, res.outcome);
    ASSERT_EQUAL_INT(1, (int)res.tx_attempts);
    ASSERT_EQUAL_INT(1, (int)res.cad_attempts);
    ASSERT_EQUAL_INT(9, (int)s_read_frame_call_count);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));

    /* Verify remaining_ms deadlines decrease monotonically across the 9 reads */
    ASSERT_EQUAL_INT(800, (int)s_read_frame_wait_args[0]);
    ASSERT_EQUAL_INT(740, (int)s_read_frame_wait_args[1]);
    ASSERT_EQUAL_INT(710, (int)s_read_frame_wait_args[2]);
    ASSERT_EQUAL_INT(670, (int)s_read_frame_wait_args[3]);
    ASSERT_EQUAL_INT(615, (int)s_read_frame_wait_args[4]);
    ASSERT_EQUAL_INT(560, (int)s_read_frame_wait_args[5]);
    ASSERT_EQUAL_INT(505, (int)s_read_frame_wait_args[6]);
    ASSERT_EQUAL_INT(450, (int)s_read_frame_wait_args[7]);
    ASSERT_EQUAL_INT(400, (int)s_read_frame_wait_args[8]);

    /* Verify exact radio op ordering: STANDBY -> CAD -> TX -> RX_SINGLE -> 9x READ_FRAME -> STANDBY
     * (zero READ_FRAME or STANDBY between TX and RX_SINGLE, zero STANDBY mid-window). */
    ASSERT_EQUAL_INT(14, (int)s_radio_op_count);
    ASSERT_EQUAL_INT(MOCK_RADIO_OP_STANDBY, s_radio_ops[0]);
    ASSERT_EQUAL_INT(MOCK_RADIO_OP_CAD, s_radio_ops[1]);
    ASSERT_EQUAL_INT(MOCK_RADIO_OP_TX, s_radio_ops[2]);
    ASSERT_EQUAL_INT(MOCK_RADIO_OP_RX_SINGLE, s_radio_ops[3]);
    for (size_t i = 0U; i < 9U; i++) {
        ASSERT_EQUAL_INT(MOCK_RADIO_OP_READ_FRAME, s_radio_ops[4U + i]);
    }
    ASSERT_EQUAL_INT(MOCK_RADIO_OP_STANDBY, s_radio_ops[13]);

    reset_mock_tracking();
    return 0;
}

static int test_ex_ack_window_deadline_expiry(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 7, &ref));

    reset_mock_tracking();
    s_scenario = MOCK_SCENARIO_SCRIPTED;
    /* Foreign frame advancing clock by +300 ms per read: 0 -> 300 -> 600 -> 900 (>= 800 ms) */
    build_mock_ack_frame(&s_scripted_rx[0], (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK, 2U, ref, false, 300U);
    s_scripted_rx_count = 1U;
    s_scripted_rx_repeat_last = true;

    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    uint32_t counter = 0U;
    node_event_tx_result_t res;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res.outcome);
    ASSERT_EQUAL_INT((int)NODE_ARQ_MAX_RETRIES, (int)res.tx_attempts);
    /* 3 reads per 800 ms window (at elapsed 0, 300, 600 ms) x 3 ARQ attempts = 9 reads */
    ASSERT_EQUAL_INT(3 * (int)NODE_ARQ_MAX_RETRIES, (int)s_read_frame_call_count);
    ASSERT_EQUAL_INT(800, (int)s_read_frame_wait_args[0]);
    ASSERT_EQUAL_INT(500, (int)s_read_frame_wait_args[1]);
    ASSERT_EQUAL_INT(200, (int)s_read_frame_wait_args[2]);

    reset_mock_tracking();
    return 0;
}

static int test_ex_ack_window_stationary_clock_max_ignored_cap(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 9, &ref));

    reset_mock_tracking();
    s_scenario = MOCK_SCENARIO_SCRIPTED;
    /* Stationary mock clock (advance_ms = 0): must still terminate at NODE_EVENT_ACK_MAX_IGNORED_FRAMES */
    build_mock_ack_frame(&s_scripted_rx[0], (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK, 2U, ref, false, 0U);
    s_scripted_rx_count = 1U;
    s_scripted_rx_repeat_last = true;

    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    uint32_t counter = 0U;
    node_event_tx_result_t res;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res.outcome);
    ASSERT_EQUAL_INT((int)(NODE_EVENT_ACK_MAX_IGNORED_FRAMES * NODE_ARQ_MAX_RETRIES),
                     (int)s_read_frame_call_count);

    reset_mock_tracking();
    return 0;
}

static int test_ex_cad_busy_attempt1_recovers_on_attempt2(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 11, &ref));

    reset_mock_tracking();
    s_scenario = MOCK_SCENARIO_SCRIPTED;

    /* Attempt 1: all NODE_CAD_MAX_RETRIES probes busy; Attempt 2: probe #1 clear */
    for (size_t i = 0U; i < (size_t)NODE_CAD_MAX_RETRIES; i++) {
        s_scripted_cad_busy[i] = true;
    }
    s_scripted_cad_busy[NODE_CAD_MAX_RETRIES] = false;
    s_scripted_cad_count = (size_t)NODE_CAD_MAX_RETRIES + 1U;

    build_mock_ack_frame(&s_scripted_rx[0], (uint8_t)LORA_MAC_V2_TYPE_DOWN_EVENT_ACK, 1U, ref, false, 40U);
    s_scripted_rx_count = 1U;

    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    uint32_t counter = 0U;
    node_event_tx_result_t res;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res);
    ASSERT_EQUAL_INT(ESP_OK, err);
    ASSERT_TRUE(res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_ACKED, res.outcome);
    ASSERT_EQUAL_INT((int)NODE_CAD_MAX_RETRIES + 1, (int)res.cad_attempts);
    ASSERT_EQUAL_INT(1, (int)res.tx_attempts);
    ASSERT_EQUAL_INT(1, (int)s_arq_retry_call_count);
    ASSERT_EQUAL_INT(1, (int)s_arq_retry_args[0]);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));

    reset_mock_tracking();
    return 0;
}

static int test_ex_cad_exhausted_all_arq_attempts_preserves_head(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 13, &ref));

    reset_mock_tracking();
    s_scenario = MOCK_SCENARIO_CAD_BUSY;

    const node_event_tx_options_t normal_opts = {
        .ack_only_downlink = false,
        .discard_head_on_failure = false,
    };
    uint32_t counter = 0U;
    node_event_tx_result_t res;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &normal_opts, &res);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_CAD_EXHAUSTED, res.outcome);
    ASSERT_EQUAL_INT((int)(NODE_CAD_MAX_RETRIES * NODE_ARQ_MAX_RETRIES), (int)res.cad_attempts);
    ASSERT_EQUAL_INT(0, (int)res.tx_attempts);
    ASSERT_EQUAL_INT(1, (int)s_sleep_call_count);
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_pending_count(&fifo));

    node_event_fifo_item_t head;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_peek_pending(&fifo, &head));
    ASSERT_EQUAL_INT(1, (int)head.retry_count);

    reset_mock_tracking();
    return 0;
}

static int test_ex_tx_attempt1_then_cad_busy_yields_tx_exhausted(void)
{
    node_mac_config_t cfg = { .node_id = 1, .gw_id = 1, .session_sel = 0 };
    node_event_fifo_t fifo;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_init(&fifo, 0U, 1U));
    uint32_t ref = 0U;
    ASSERT_EQUAL_INT(ESP_OK, node_event_fifo_push(&fifo, 100U, 0x01U, 15, &ref));

    reset_mock_tracking();
    s_scenario = MOCK_SCENARIO_SCRIPTED;

    /* Attempt 1: CAD clear -> TX -> ACK timeout; Attempts 2..3: all CAD probes busy */
    s_scripted_cad_busy[0] = false;
    size_t total_cad = 1U + (size_t)((NODE_ARQ_MAX_RETRIES - 1U) * NODE_CAD_MAX_RETRIES);
    for (size_t i = 1U; i < total_cad; i++) {
        s_scripted_cad_busy[i] = true;
    }
    s_scripted_cad_count = total_cad;
    s_scripted_rx_count = 0U; /* read_frame returns ESP_ERR_TIMEOUT */

    const node_event_tx_options_t opts = {
        .ack_only_downlink = true,
        .discard_head_on_failure = true,
    };
    uint32_t counter = 0U;
    node_event_tx_result_t res;

    esp_err_t err = node_cad_event_tx_and_ack_ex(&cfg, &fifo, &counter, &opts, &res);
    ASSERT_EQUAL_INT(ESP_ERR_TIMEOUT, err);
    ASSERT_TRUE(!res.event_acked);
    ASSERT_EQUAL_INT(NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED, res.outcome);
    ASSERT_EQUAL_INT(1, (int)res.tx_attempts);
    ASSERT_EQUAL_INT((int)total_cad, (int)res.cad_attempts);
    ASSERT_EQUAL_INT(0, (int)node_event_fifo_get_pending_count(&fifo));
    ASSERT_EQUAL_INT(1, (int)node_event_fifo_get_dropped_count(&fifo));

    reset_mock_tracking();
    return 0;
}

#define TEST_RUN(name) do { \
    printf("Running %s ... ", #name); \
    if (name() == 0) { \
        printf("PASSED\n"); \
    } else { \
        printf("FAILED\n"); \
        failures++; \
    } \
} while (0)

int main(void)
{
    int failures = 0;
    printf("=== Running Node Event TX Unit Tests ===\n");

    TEST_RUN(test_arg_validation);
    TEST_RUN(test_empty_fifo);
    TEST_RUN(test_cad_busy_timeout);
    TEST_RUN(test_tx_fail_timeout);
    TEST_RUN(test_down_revoke);
    TEST_RUN(test_successful_ack);
    TEST_RUN(test_multi_event_fifo_partial_ack);
    TEST_RUN(test_fifo_ack_failure_non_fatal);
    TEST_RUN(test_negative_ref_mismatch_no_ack);
    TEST_RUN(test_negative_corrupt_header_no_ack);
    TEST_RUN(test_ex_arg_validation);
    TEST_RUN(test_ex_ack_only_drops_down_revoke);
    TEST_RUN(test_ex_ack_only_drops_probe_and_unknown);
    TEST_RUN(test_ex_discard_head_on_cad_busy);
    TEST_RUN(test_ex_discard_head_on_tx_fail_and_ack_timeout);
    TEST_RUN(test_ex_valid_ack_and_encrypt_error_discard);
    TEST_RUN(test_ex_uplink_counter_rollover_guard);
    TEST_RUN(test_ex_rejects_trailing_byte_and_oversized_downlink);
    TEST_RUN(test_ex_rejects_truncated_and_normal_mode_trailing_revoke);
    TEST_RUN(test_listen_downlink_revoke_bounds);
    TEST_RUN(test_listen_and_respond_probe_bounds);
    TEST_RUN(test_ex_immediate_tx_to_rx_and_foreign_burst_filtering);
    TEST_RUN(test_ex_ack_window_deadline_expiry);
    TEST_RUN(test_ex_ack_window_stationary_clock_max_ignored_cap);
    TEST_RUN(test_ex_cad_busy_attempt1_recovers_on_attempt2);
    TEST_RUN(test_ex_cad_exhausted_all_arq_attempts_preserves_head);
    TEST_RUN(test_ex_tx_attempt1_then_cad_busy_yields_tx_exhausted);

    printf("\nTest summary: %s (%d failures)\n", failures == 0 ? "ALL PASSED" : "FAILED", failures);
    return failures;
}
