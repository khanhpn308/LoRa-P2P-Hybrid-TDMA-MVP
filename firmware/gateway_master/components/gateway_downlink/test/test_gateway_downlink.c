#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "airtime_policy.h"
#include "esp_err.h"
#include "gateway_downlink.h"
#include "gateway_session_mgr.h"
#include "gateway_transport.h"
#include "gateway_v2_join.h"
#include "lora_mac.h"

/* =========================================================================
 * Host Mocks for gateway_downlink.c Dependencies
 * ========================================================================= */

typedef uint32_t TickType_t;

static uint32_t s_call_seq = 0;

static uint32_t s_airtime_check_calls = 0;
static uint32_t s_airtime_check_order = 0;
static uint32_t s_airtime_check_last_toa_ms = 0;
static esp_err_t s_airtime_check_return_code = ESP_OK;

static uint32_t s_airtime_record_calls = 0;
static uint32_t s_airtime_record_order = 0;
static uint32_t s_airtime_record_last_toa_ms = 0;
static esp_err_t s_airtime_record_return_code = ESP_OK;

static uint32_t s_tx_calls = 0;
static uint32_t s_tx_order = 0;
static const uint8_t *s_tx_last_ptr = NULL;
static uint8_t s_tx_last_payload[16];
static uint8_t s_tx_last_len = 0;
static TickType_t s_tx_last_timeout = 0;
static esp_err_t s_tx_return_code = ESP_OK;

static uint32_t s_rx_cont_calls = 0;
static uint32_t s_rx_cont_order = 0;
static esp_err_t s_rx_cont_return_code = ESP_OK;
static uint32_t s_rx_cont_fail_count = 0;

static uint32_t s_delay_calls = 0;
static TickType_t s_delay_last_ticks = 0;

static gateway_downlink_test_mode_cb_t s_registered_test_mode_cb = NULL;
static uint32_t s_register_test_mode_calls = 0;

static void reset_mocks(void)
{
    s_call_seq = 0;

    s_airtime_check_calls = 0;
    s_airtime_check_order = 0;
    s_airtime_check_last_toa_ms = 0;
    s_airtime_check_return_code = ESP_OK;

    s_airtime_record_calls = 0;
    s_airtime_record_order = 0;
    s_airtime_record_last_toa_ms = 0;
    s_airtime_record_return_code = ESP_OK;

    s_tx_calls = 0;
    s_tx_order = 0;
    s_tx_last_ptr = NULL;
    memset(s_tx_last_payload, 0, sizeof(s_tx_last_payload));
    s_tx_last_len = 0;
    s_tx_last_timeout = 0;
    s_tx_return_code = ESP_OK;

    s_rx_cont_calls = 0;
    s_rx_cont_order = 0;
    s_rx_cont_return_code = ESP_OK;
    s_rx_cont_fail_count = 0;

    s_delay_calls = 0;
    s_delay_last_ticks = 0;

    s_registered_test_mode_cb = NULL;
    s_register_test_mode_calls = 0;
}

esp_err_t airtime_policy_check(uint32_t packet_toa_ms)
{
    s_airtime_check_calls++;
    s_airtime_check_order = ++s_call_seq;
    s_airtime_check_last_toa_ms = packet_toa_ms;
    return s_airtime_check_return_code;
}

esp_err_t airtime_policy_record_tx(uint32_t packet_toa_ms)
{
    s_airtime_record_calls++;
    s_airtime_record_order = ++s_call_seq;
    s_airtime_record_last_toa_ms = packet_toa_ms;
    return s_airtime_record_return_code;
}

int64_t esp_timer_get_time(void)
{
    return 0;
}

void vTaskDelay(TickType_t ticks_to_delay)
{
    s_delay_calls++;
    s_delay_last_ticks = ticks_to_delay;
}

esp_err_t sx1276_tx(const uint8_t *payload, uint8_t length, TickType_t timeout_ticks)
{
    s_tx_calls++;
    s_tx_order = ++s_call_seq;
    s_tx_last_ptr = payload;
    s_tx_last_len = length;
    s_tx_last_timeout = timeout_ticks;
    if (payload != NULL && length <= sizeof(s_tx_last_payload)) {
        memcpy(s_tx_last_payload, payload, length);
    }
    return s_tx_return_code;
}

esp_err_t sx1276_start_rx_continuous(void)
{
    s_rx_cont_calls++;
    s_rx_cont_order = ++s_call_seq;
    if (s_rx_cont_fail_count > 0U) {
        s_rx_cont_fail_count--;
        return (s_rx_cont_return_code != ESP_OK) ? s_rx_cont_return_code : ESP_FAIL;
    }
    return s_rx_cont_return_code;
}

esp_err_t gateway_transport_register_session_key_callback(gateway_downlink_session_key_cb_t cb)
{
    (void)cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_schedule_callback(gateway_downlink_schedule_cb_t cb)
{
    (void)cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_join_grant_callback(gateway_downlink_join_grant_cb_t cb)
{
    (void)cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_join_wait_callback(gateway_downlink_join_wait_cb_t cb)
{
    (void)cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_join_reject_callback(gateway_downlink_join_reject_cb_t cb)
{
    (void)cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_node_revoke_callback(gateway_downlink_node_revoke_cb_t cb)
{
    (void)cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_test_mode_callback(gateway_downlink_test_mode_cb_t cb)
{
    s_register_test_mode_calls++;
    s_registered_test_mode_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_v2_join_handle_hello_with_id(gateway_v2_join_engine_t *engine,
                                               const uint8_t *hello_raw,
                                               size_t hello_len,
                                               int16_t rssi,
                                               float snr,
                                               uint64_t rx_mono_us,
                                               const uint8_t backend_grant_proof[16],
                                               uint8_t override_node_id,
                                               uint8_t out_grant[LORA_MAC_V2_LEN_DOWN_JOIN_GRANT],
                                               size_t *out_grant_len)
{
    (void)engine;
    (void)hello_raw;
    (void)hello_len;
    (void)rssi;
    (void)snr;
    (void)rx_mono_us;
    (void)backend_grant_proof;
    (void)override_node_id;
    (void)out_grant;
    (void)out_grant_len;
    return ESP_ERR_NOT_SUPPORTED;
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
    (void)out_wait;
    (void)out_wait_len;
    return ESP_ERR_NOT_SUPPORTED;
}

esp_err_t gateway_v2_join_build_reject(gateway_v2_join_engine_t *engine,
                                       const uint8_t *hello_raw,
                                       size_t hello_len,
                                       const uint8_t auth_tag8[8],
                                       uint8_t out_reject[LORA_MAC_V2_LEN_DOWN_JOIN_REJECT],
                                       size_t *out_reject_len)
{
    (void)engine;
    (void)hello_raw;
    (void)hello_len;
    (void)auth_tag8;
    (void)out_reject;
    (void)out_reject_len;
    return ESP_ERR_NOT_SUPPORTED;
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

void gateway_session_mgr_revoke_node(uint8_t node_id)
{
    (void)node_id;
}

/* =========================================================================
 * Unit Tests
 * ========================================================================= */

static void test_register_callbacks_registers_test_mode(void)
{
    printf("  Testing gateway_downlink_register_callbacks() registers gateway_downlink_test_mode_callback...\n");
    reset_mocks();

    gateway_downlink_register_callbacks();
    assert(s_register_test_mode_calls == 1U);
    assert(s_registered_test_mode_cb == &gateway_downlink_test_mode_callback);

    printf("  [PASS] test_register_callbacks_registers_test_mode\n");
}

static void test_valid_down_test_mode_tx_then_rx(void)
{
    printf("  Testing valid [0x53] checks airtime, transmits 1B, records TX, and restores Continuous RX...\n");
    reset_mocks();

    const uint8_t payload[1] = {(uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE};
    gateway_downlink_test_mode_callback(payload, LORA_MAC_V2_LEN_DOWN_TEST_MODE);

    assert(s_airtime_check_calls == 1U);
    assert(s_airtime_check_last_toa_ms == 52U);
    assert(s_tx_calls == 1U);
    assert(s_tx_last_ptr != NULL && s_tx_last_ptr != payload);
    assert(s_tx_last_len == 1U);
    assert(s_tx_last_payload[0] == 0x53U);
    assert(s_tx_last_timeout == (TickType_t)300U);
    assert(s_airtime_record_calls == 1U);
    assert(s_airtime_record_last_toa_ms == s_airtime_check_last_toa_ms);
    assert(s_rx_cont_calls == 1U);
    assert(s_delay_calls == 0U);

    assert(s_airtime_check_order == 1U);
    assert(s_tx_order == 2U);
    assert(s_airtime_record_order == 3U);
    assert(s_rx_cont_order == 4U);
    assert(s_airtime_check_order < s_tx_order);
    assert(s_tx_order < s_airtime_record_order);
    assert(s_tx_order < s_rx_cont_order);

    printf("  [PASS] test_valid_down_test_mode_tx_then_rx\n");
}

static void test_airtime_denied_blocks_tx_fail_closed(void)
{
    printf("  Testing airtime_policy_check denial blocks RF TX fail-closed (RAD-006)...\n");
    reset_mocks();
    s_airtime_check_return_code = ESP_ERR_INVALID_STATE;

    const uint8_t payload[1] = {(uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));

    assert(s_airtime_check_calls == 1U);
    assert(s_airtime_check_last_toa_ms > 0U);
    assert(s_tx_calls == 0U);
    assert(s_airtime_record_calls == 0U);
    assert(s_rx_cont_calls == 0U);

    printf("  [PASS] test_airtime_denied_blocks_tx_fail_closed\n");
}

static void test_tx_error_still_restores_rx(void)
{
    printf("  Testing TX failure (ESP_ERR_TIMEOUT, ESP_FAIL, ESP_ERR_NOT_SUPPORTED) skips airtime record and restores Continuous RX...\n");

    const esp_err_t tx_errors[3] = {ESP_ERR_TIMEOUT, ESP_FAIL, ESP_ERR_NOT_SUPPORTED};
    const uint8_t payload[1] = {0x53U};

    for (size_t i = 0; i < 3U; i++) {
        reset_mocks();
        s_tx_return_code = tx_errors[i];

        gateway_downlink_test_mode_callback(payload, sizeof(payload));

        assert(s_airtime_check_calls == 1U);
        assert(s_airtime_check_last_toa_ms > 0U);
        assert(s_tx_calls == 1U);
        assert(s_tx_last_len == 1U);
        assert(s_tx_last_payload[0] == 0x53U);
        assert(s_airtime_record_calls == 0U);
        assert(s_rx_cont_calls == 1U);
        assert(s_airtime_check_order < s_tx_order);
        assert(s_tx_order < s_rx_cont_order);
    }

    printf("  [PASS] test_tx_error_still_restores_rx\n");
}

static void test_record_and_rx_restore_failures_handled_safely(void)
{
    printf("  Testing airtime_policy_record_tx and Continuous RX restore failures are handled safely...\n");

    const uint8_t payload[1] = {0x53U};

    /* 1. airtime_policy_record_tx returns ESP_ERR_INVALID_ARG -> Continuous RX still restored */
    reset_mocks();
    s_airtime_record_return_code = ESP_ERR_INVALID_ARG;
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    assert(s_airtime_check_calls == 1U);
    assert(s_tx_calls == 1U);
    assert(s_airtime_record_calls == 1U);
    assert(s_rx_cont_calls == 1U);
    assert(s_delay_calls == 0U);
    assert(s_airtime_check_order < s_tx_order);
    assert(s_tx_order < s_airtime_record_order);
    assert(s_tx_order < s_rx_cont_order);

    /* 2. sx1276_start_rx_continuous returns ESP_FAIL -> handled safely with bounded retries */
    reset_mocks();
    s_rx_cont_return_code = ESP_FAIL;
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    assert(s_airtime_check_calls == 1U);
    assert(s_tx_calls == 1U);
    assert(s_airtime_record_calls == 1U);
    assert(s_rx_cont_calls == 3U);
    assert(s_delay_calls == 2U);
    assert(s_delay_last_ticks == (TickType_t)20U);
    assert(s_airtime_check_order < s_tx_order);
    assert(s_tx_order < s_airtime_record_order);
    assert(s_tx_order < s_rx_cont_order);

    /* 3. Both record_tx and rx_continuous fail -> both invoked without skipping RX restore */
    reset_mocks();
    s_airtime_record_return_code = ESP_ERR_INVALID_ARG;
    s_rx_cont_return_code = ESP_FAIL;
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    assert(s_airtime_check_calls == 1U);
    assert(s_tx_calls == 1U);
    assert(s_airtime_record_calls == 1U);
    assert(s_rx_cont_calls == 3U);
    assert(s_delay_calls == 2U);
    assert(s_delay_last_ticks == (TickType_t)20U);
    assert(s_tx_order < s_rx_cont_order);

    printf("  [PASS] test_record_and_rx_restore_failures_handled_safely\n");
}

static void test_rx_restore_transient_failure_recovers(void)
{
    printf("  Testing transient Continuous RX restore failure recovers on 3rd attempt...\n");
    reset_mocks();
    s_rx_cont_fail_count = 2U;
    s_rx_cont_return_code = ESP_OK;

    const uint8_t payload[1] = {0x53U};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));

    assert(s_tx_calls == 1U);
    assert(s_rx_cont_calls == 3U);
    assert(s_delay_calls == 2U);
    assert(s_delay_last_ticks == (TickType_t)20U);
    assert(s_rx_cont_fail_count == 0U);
    assert(s_tx_order < s_rx_cont_order);

    printf("  [PASS] test_rx_restore_transient_failure_recovers\n");
}

static void test_rx_restore_persistent_failure_exhausts_budget(void)
{
    printf("  Testing persistent Continuous RX restore failure exhausts bounded budget...\n");
    reset_mocks();
    s_rx_cont_fail_count = 3U;
    s_rx_cont_return_code = ESP_ERR_TIMEOUT;

    const uint8_t payload[1] = {0x53U};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));

    assert(s_tx_calls == 1U);
    assert(s_rx_cont_calls == 3U);
    assert(s_delay_calls == 2U);
    assert(s_delay_last_ticks == (TickType_t)20U);
    assert(s_tx_order < s_rx_cont_order);

    printf("  [PASS] test_rx_restore_persistent_failure_exhausts_budget\n");
}

static void test_invalid_payloads_rejected_fail_closed(void)
{
    printf("  Testing fail-closed rejection of invalid payloads before airtime or radio calls...\n");

    const uint8_t valid_byte[1] = {0x53U};
    const uint8_t two_bytes[2] = {0x53U, 0x00U};
    const uint8_t wrong_52[1] = {0x52U};
    const uint8_t wrong_00[1] = {0x00U};
    const uint8_t wrong_ff[1] = {0xFFU};

    reset_mocks();
    gateway_downlink_test_mode_callback(NULL, 1U);
    gateway_downlink_test_mode_callback(NULL, 0U);
    gateway_downlink_test_mode_callback(valid_byte, 0U);
    gateway_downlink_test_mode_callback(two_bytes, sizeof(two_bytes));
    gateway_downlink_test_mode_callback(wrong_52, sizeof(wrong_52));
    gateway_downlink_test_mode_callback(wrong_00, sizeof(wrong_00));
    gateway_downlink_test_mode_callback(wrong_ff, sizeof(wrong_ff));

    assert(s_airtime_check_calls == 0U);
    assert(s_tx_calls == 0U);
    assert(s_airtime_record_calls == 0U);
    assert(s_rx_cont_calls == 0U);

    printf("  [PASS] test_invalid_payloads_rejected_fail_closed\n");
}

int main(void)
{
    printf("Running Gateway Downlink Unit Tests (DOWN_TEST_MODE 0x53)...\n");

    test_register_callbacks_registers_test_mode();
    test_valid_down_test_mode_tx_then_rx();
    test_airtime_denied_blocks_tx_fail_closed();
    test_tx_error_still_restores_rx();
    test_record_and_rx_restore_failures_handled_safely();
    test_rx_restore_transient_failure_recovers();
    test_rx_restore_persistent_failure_exhausts_budget();
    test_invalid_payloads_rejected_fail_closed();

    printf("ALL Gateway Downlink Unit Tests PASSED successfully.\n");
    return 0;
}
