#include <stdio.h>
#include <string.h>
#include <assert.h>
#include <stdbool.h>
#include "gateway_transport.h"
#include "gateway_wifi.h"
#include "gateway_mqtt.h"
#include "nvs.h"

/* Synthetic non-secret PEM fixtures for unit tests (string-split avoids secret-scanner false positive) */
static const char k_test_ca_pem[] =
    "-----BEGIN CERTIFICATE-----\n"
    "MIIBkTCB+wIJAKTestCA0001MA0GCSqGSIb3DQEBCwUAMBExDzANBgNVBAMMBnRl\n"
    "-----END CERTIFICATE-----\n";

static const char k_test_client_cert_pem[] =
    "-----BEGIN CERTIFICATE-----\n"
    "MIIBkTCB+wIJAKTestGW0001MA0GCSqGSIb3DQEBCwUAMBExDzANBgNVBAMMBmd3\n"
    "-----END CERTIFICATE-----\n";

static const char k_test_client_key_pem[] =
    "-----BEGIN " "PRIVATE " "KEY-----\n"
    "MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEAsyntheticTestKey\n"
    "-----END " "PRIVATE " "KEY-----\n";

static bool s_mock_session_key_cb_called = false;
static uint8_t s_mock_session_key_data[64];
static size_t s_mock_session_key_len = 0;

static bool s_mock_schedule_cb_called = false;
static uint8_t s_mock_schedule_data[64];
static size_t s_mock_schedule_len = 0;

static void mock_session_key_cb(const uint8_t *data, size_t len)
{
    s_mock_session_key_cb_called = true;
    s_mock_session_key_len = len;
    if (len <= sizeof(s_mock_session_key_data)) {
        memcpy(s_mock_session_key_data, data, len);
    }
}

static void mock_schedule_cb(const uint8_t *data, size_t len)
{
    s_mock_schedule_cb_called = true;
    s_mock_schedule_len = len;
    if (len <= sizeof(s_mock_schedule_data)) {
        memcpy(s_mock_schedule_data, data, len);
    }
}

static bool s_mock_node_revoke_cb_called = false;
static uint8_t s_mock_node_revoke_data[64];
static size_t s_mock_node_revoke_len = 0;

static void mock_node_revoke_cb(const uint8_t *data, size_t len)
{
    s_mock_node_revoke_cb_called = true;
    s_mock_node_revoke_len = len;
    if (len <= sizeof(s_mock_node_revoke_data)) {
        memcpy(s_mock_node_revoke_data, data, len);
    }
}

static bool s_mock_join_wait_cb_called = false;
static uint8_t s_mock_join_wait_data[64];
static size_t s_mock_join_wait_len = 0;

static void mock_join_wait_cb(const uint8_t *data, size_t len)
{
    s_mock_join_wait_cb_called = true;
    s_mock_join_wait_len = len;
    if (len <= sizeof(s_mock_join_wait_data)) {
        memcpy(s_mock_join_wait_data, data, len);
    }
}

static bool s_mock_join_reject_cb_called = false;
static uint8_t s_mock_join_reject_data[64];
static size_t s_mock_join_reject_len = 0;

static void mock_join_reject_cb(const uint8_t *data, size_t len)
{
    s_mock_join_reject_cb_called = true;
    s_mock_join_reject_len = len;
    if (len <= sizeof(s_mock_join_reject_data)) {
        memcpy(s_mock_join_reject_data, data, len);
    }
}

static uint32_t s_mock_test_mode_cb_calls = 0;
static uint8_t s_mock_test_mode_data[64];
static size_t s_mock_test_mode_len = 0;

static void mock_test_mode_cb(const uint8_t *data, size_t len)
{
    s_mock_test_mode_cb_calls++;
    s_mock_test_mode_len = len;
    if (len <= sizeof(s_mock_test_mode_data)) {
        memcpy(s_mock_test_mode_data, data, len);
    }
}

static void test_client_id_generation(void)
{
    printf("  Testing MQTT Client ID generation (ADR-0002)...\n");
    char client_id[64];

    /* Valid generation */
    esp_err_t err = gateway_mqtt_build_client_id(client_id, sizeof(client_id), "gw-a");
    assert(err == ESP_OK);
    assert(strcmp(client_id, "iot/v1/gw/gw-a") == 0);

    err = gateway_mqtt_build_client_id(client_id, sizeof(client_id), "gw-b");
    assert(err == ESP_OK);
    assert(strcmp(client_id, "iot/v1/gw/gw-b") == 0);

    /* Invalid arguments */
    assert(gateway_mqtt_build_client_id(NULL, sizeof(client_id), "gw-a") == ESP_ERR_INVALID_ARG);
    assert(gateway_mqtt_build_client_id(client_id, 0, "gw-a") == ESP_ERR_INVALID_ARG);
    assert(gateway_mqtt_build_client_id(client_id, sizeof(client_id), NULL) == ESP_ERR_INVALID_ARG);
    assert(gateway_mqtt_build_client_id(client_id, sizeof(client_id), "") == ESP_ERR_INVALID_ARG);

    /* Buffer truncation */
    char small_buf[10];
    assert(gateway_mqtt_build_client_id(small_buf, sizeof(small_buf), "gw-a") == ESP_ERR_INVALID_SIZE);

    printf("  [PASS] test_client_id_generation\n");
}

static void test_canonical_topics_generation(void)
{
    printf("  Testing canonical MQTT topics formatting (contracts/mqtt/topics.md)...\n");
    char topic[128];
    esp_err_t err;

    /* Uplink topics */
    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "uplink/alert");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/uplink/alert") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "uplink/status");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/uplink/status") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "uplink/session-key-ack");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/uplink/session-key-ack") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "uplink/join-hello");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/uplink/join-hello") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "uplink/schedule-ack");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/uplink/schedule-ack") == 0);

    /* Downlink topics */
    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "downlink/session-key-install");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/downlink/session-key-install") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "downlink/schedule");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/downlink/schedule") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "downlink/join-wait");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/downlink/join-wait") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "downlink/join-reject");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/downlink/join-reject") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "downlink/node-revoke");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/downlink/node-revoke") == 0);

    err = gateway_mqtt_build_topic(topic, sizeof(topic), "gw-a", "downlink/test-mode");
    assert(err == ESP_OK);
    assert(strcmp(topic, "iot/v1/gw/gw-a/downlink/test-mode") == 0);

    /* Buffer bounds */
    char small_buf[15];
    assert(gateway_mqtt_build_topic(small_buf, sizeof(small_buf), "gw-a", "uplink/alert") == ESP_ERR_INVALID_SIZE);

    printf("  [PASS] test_canonical_topics_generation\n");
}

static void test_wifi_exponential_backoff(void)
{
    printf("  Testing WiFi reconnect exponential backoff calculation...\n");
    uint8_t max_retry = 5;

    /* Fast retries: 0 ms delay for attempts 0..4 */
    for (uint32_t i = 0; i < max_retry; i++) {
        assert(gateway_wifi_compute_backoff_ms(i, max_retry) == 0);
    }

    /* Exponential backoff starting at retry == 5 */
    assert(gateway_wifi_compute_backoff_ms(5, max_retry) == 1000);
    assert(gateway_wifi_compute_backoff_ms(6, max_retry) == 2000);
    assert(gateway_wifi_compute_backoff_ms(7, max_retry) == 4000);
    assert(gateway_wifi_compute_backoff_ms(8, max_retry) == 8000);
    assert(gateway_wifi_compute_backoff_ms(9, max_retry) == 16000);
    assert(gateway_wifi_compute_backoff_ms(10, max_retry) == 32000);
    assert(gateway_wifi_compute_backoff_ms(11, max_retry) == 60000); /* capped at MAX 60s */
    assert(gateway_wifi_compute_backoff_ms(50, max_retry) == 60000); /* capped */

    printf("  [PASS] test_wifi_exponential_backoff\n");
}

static void test_transport_init_and_bounds(void)
{
    printf("  Testing Transport initialization and parameter bounds...\n");

    /* Null config */
    assert(gateway_transport_init(NULL) == ESP_ERR_INVALID_ARG);

    /* Empty gateway id */
    gateway_transport_config_t bad_cfg;
    memset(&bad_cfg, 0, sizeof(bad_cfg));
    assert(gateway_transport_init(&bad_cfg) == ESP_ERR_INVALID_ARG);

    /* Valid config with mTLS PEM credentials */
    gateway_transport_config_t cfg = {
        .gateway_id = "gw-a",
        .wifi_ssid = "test-ssid",
        .wifi_password = "test-password",
        .wifi_max_retry = 5,
        .broker_uri = "mqtts://192.168.1.50:8883",
        .broker_ca_cert = k_test_ca_pem,
        .client_cert = k_test_client_cert_pem,
        .client_key = k_test_client_key_pem,
        .disable_auto_connect = true,
    };
    esp_err_t err = gateway_transport_init(&cfg);
    assert(err == ESP_OK);

    /* Idempotent re-init */
    assert(gateway_transport_init(&cfg) == ESP_OK);

    /* Verify initial status */
    assert(gateway_transport_get_status() == GATEWAY_TRANSPORT_STATUS_DISCONNECTED);
    assert(gateway_transport_is_connected() == false);

    printf("  [PASS] test_transport_init_and_bounds\n");
}

static void test_transport_publish_and_queuing(void)
{
    printf("  Testing Transport outbound publish and payload bounds (MEM-001, MEM-002, RTOS-001)...\n");

    const uint8_t sample_payload[] = "{\"test\":\"event\"}";
    size_t payload_len = strlen((const char *)sample_payload);

    /* Parameter bounds checking (SEC-001) */
    assert(gateway_transport_publish_event(NULL, payload_len) == ESP_ERR_INVALID_ARG);
    assert(gateway_transport_publish_event(sample_payload, 0) == ESP_ERR_INVALID_ARG);
    assert(gateway_transport_publish_event(sample_payload, GATEWAY_TRANSPORT_MAX_PAYLOAD_LEN + 1) == ESP_ERR_INVALID_ARG);

    /* Test all publish functions with valid payload */
    assert(gateway_transport_publish_event(sample_payload, payload_len) == ESP_OK);
    assert(gateway_transport_publish_session_key_ack(sample_payload, payload_len) == ESP_OK);
    assert(gateway_transport_publish_join_relay(sample_payload, payload_len) == ESP_OK);
    assert(gateway_transport_publish_status(sample_payload, payload_len) == ESP_OK);
    assert(gateway_transport_publish_schedule_ack(sample_payload, payload_len) == ESP_OK);
    assert(gateway_transport_publish_rf_metrics(sample_payload, payload_len) == ESP_OK);

    /* Verify queued count */
    assert(gateway_transport_get_queued_count() >= 6);

    printf("  [PASS] test_transport_publish_and_queuing\n");
}

static void test_downlink_callbacks(void)
{
    printf("  Testing downlink callback registration and dispatch...\n");

    s_mock_session_key_cb_called = false;
    s_mock_schedule_cb_called = false;
    s_mock_join_wait_cb_called = false;
    s_mock_join_reject_cb_called = false;
    s_mock_node_revoke_cb_called = false;
    s_mock_test_mode_cb_calls = 0;
    s_mock_test_mode_len = 0;
    memset(s_mock_test_mode_data, 0, sizeof(s_mock_test_mode_data));

    assert(gateway_transport_register_session_key_callback(&mock_session_key_cb) == ESP_OK);
    assert(gateway_transport_register_schedule_callback(&mock_schedule_cb) == ESP_OK);
    assert(gateway_transport_register_join_wait_callback(&mock_join_wait_cb) == ESP_OK);
    assert(gateway_transport_register_join_reject_callback(&mock_join_reject_cb) == ESP_OK);
    assert(gateway_transport_register_node_revoke_callback(&mock_node_revoke_cb) == ESP_OK);
    assert(gateway_transport_register_test_mode_callback(&mock_test_mode_cb) == ESP_OK);

    /* Exact topic match invokes test-mode callback with exact 1B [0x53] payload */
    const char *valid_topic = "iot/v1/gw/gw-a/downlink/test-mode";
    const uint8_t valid_payload[1] = {0x53U};
    gateway_transport_test_dispatch_downlink(valid_topic, strlen(valid_topic),
                                             valid_payload, sizeof(valid_payload));
    assert(s_mock_test_mode_cb_calls == 1U);
    assert(s_mock_test_mode_len == 1U);
    assert(s_mock_test_mode_data[0] == 0x53U);
    assert(s_mock_session_key_cb_called == false);
    assert(s_mock_schedule_cb_called == false);
    assert(s_mock_join_wait_cb_called == false);
    assert(s_mock_join_reject_cb_called == false);
    assert(s_mock_node_revoke_cb_called == false);

    /* Non-matching suffixes, wrong gateway_id, non-canonical prefixes, and embedded NUL must be rejected */
    const char *extra_topic = "iot/v1/gw/gw-a/downlink/test-mode-extra";
    const char *unknown_topic = "iot/v1/gw/gw-a/downlink/unknown";
    const char *boundary_topic = "iot/v1/gw/gw-a/xdownlink/test-mode";
    const char *wrong_gw_topic = "iot/v1/gw/gw-b/downlink/test-mode";
    const char *bare_suffix_topic = "downlink/test-mode";
    const char *arbitrary_prefix_topic = "foo/downlink/test-mode";
    const char embedded_nul_tail[] = "iot/v1/gw/gw-a/downlink/test-mode\0extra";
    const char embedded_nul_mid[] = "iot/v1/gw/gw-a/downlink\0/test-mode";
    gateway_transport_test_dispatch_downlink(extra_topic, strlen(extra_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(unknown_topic, strlen(unknown_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(boundary_topic, strlen(boundary_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(wrong_gw_topic, strlen(wrong_gw_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(bare_suffix_topic, strlen(bare_suffix_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(arbitrary_prefix_topic, strlen(arbitrary_prefix_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(embedded_nul_tail, sizeof(embedded_nul_tail) - 1U,
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(embedded_nul_mid, sizeof(embedded_nul_mid) - 1U,
                                             valid_payload, sizeof(valid_payload));
    assert(s_mock_test_mode_cb_calls == 1U);

    /* Cross-gateway topic must be rejected fail-closed (SEC-007) */
    const char *other_gw_topic = "iot/v1/gw/gw-other/downlink/test-mode";
    gateway_transport_test_dispatch_downlink(other_gw_topic, strlen(other_gw_topic),
                                             valid_payload, sizeof(valid_payload));
    assert(s_mock_test_mode_cb_calls == 1U);

    /* Non-canonical prefixes must be rejected fail-closed (SEC-007) */
    const char *wrong_root_topic = "other/v1/gw/gw-a/downlink/test-mode";
    const char *wrong_ver_topic = "iot/v2/gw/gw-a/downlink/test-mode";
    const char *empty_gw_topic = "iot/v1/gw//downlink/test-mode";
    const char *leading_slash_topic = "/iot/v1/gw/gw-a/downlink/test-mode";
    gateway_transport_test_dispatch_downlink(wrong_root_topic, strlen(wrong_root_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(wrong_ver_topic, strlen(wrong_ver_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(empty_gw_topic, strlen(empty_gw_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(leading_slash_topic, strlen(leading_slash_topic),
                                             valid_payload, sizeof(valid_payload));
    assert(s_mock_test_mode_cb_calls == 1U);

    /* Embedded NUL bytes inside topic_len must be rejected globally before any dispatch (SEC-007) */
    const char nul_test_mode_topic[] = "iot/v1/gw/gw-a/downlink/test-mode\0extra";
    const char nul_session_key_topic[] = "iot/v1/gw/gw-a/downlink/session-key-install\0junk";
    gateway_transport_test_dispatch_downlink(nul_test_mode_topic, sizeof(nul_test_mode_topic) - 1U,
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(nul_session_key_topic, sizeof(nul_session_key_topic) - 1U,
                                             valid_payload, sizeof(valid_payload));
    assert(s_mock_test_mode_cb_calls == 1U);
    assert(s_mock_session_key_cb_called == false);

    /* Invalid inputs fail safely without invoking callback */
    char oversized_topic[GATEWAY_MQTT_TOPIC_MAX_LEN + 8];
    memset(oversized_topic, 'a', sizeof(oversized_topic) - 1U);
    oversized_topic[sizeof(oversized_topic) - 1U] = '\0';
    gateway_transport_test_dispatch_downlink(NULL, strlen(valid_topic),
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(valid_topic, 0U,
                                             valid_payload, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(valid_topic, strlen(valid_topic),
                                             NULL, sizeof(valid_payload));
    gateway_transport_test_dispatch_downlink(oversized_topic, GATEWAY_MQTT_TOPIC_MAX_LEN,
                                             valid_payload, sizeof(valid_payload));
    assert(s_mock_test_mode_cb_calls == 1U);

    printf("  [PASS] test_downlink_callbacks\n");
}

static void test_mqtt_downlink_event_filtering(void)
{
    printf("  Testing MQTT 5.0 downlink retain/fragment acceptance predicate...\n");

    /* Valid single non-retained frame */
    assert(gateway_transport_test_mqtt_accepts_downlink(false, 34, 1, 0, 1) == true);

    /* Retained frame rejected fail-closed */
    assert(gateway_transport_test_mqtt_accepts_downlink(true, 34, 1, 0, 1) == false);

    /* Fragmented / partial frames rejected fail-closed */
    assert(gateway_transport_test_mqtt_accepts_downlink(false, 34, 1, 1, 2) == false);
    assert(gateway_transport_test_mqtt_accepts_downlink(false, 34, 1, 0, 2) == false);

    /* Invalid lengths rejected fail-closed */
    assert(gateway_transport_test_mqtt_accepts_downlink(false, 0, 1, 0, 1) == false);
    assert(gateway_transport_test_mqtt_accepts_downlink(false, 34, -1, 0, -1) == false);

    printf("  [PASS] test_mqtt_downlink_event_filtering\n");
}

static void test_transport_deinit(void)
{
    printf("  Testing Transport deinitialization (clean shutdown)...\n");

    assert(gateway_transport_deinit() == ESP_OK);
    /* Idempotent */
    assert(gateway_transport_deinit() == ESP_OK);
    assert(gateway_transport_get_status() == GATEWAY_TRANSPORT_STATUS_DISCONNECTED);

    /* Deinit clears test-mode callback so subsequent dispatch does not invoke it */
    const char *valid_topic = "iot/v1/gw/gw-a/downlink/test-mode";
    const uint8_t valid_payload[1] = {0x53U};
    uint32_t calls_before = s_mock_test_mode_cb_calls;
    gateway_transport_test_dispatch_downlink(valid_topic, strlen(valid_topic),
                                             valid_payload, sizeof(valid_payload));
    assert(s_mock_test_mode_cb_calls == calls_before);

    /* Even if a callback is registered while uninitialized/post-deinit, dispatch fails closed */
    assert(gateway_transport_register_test_mode_callback(&mock_test_mode_cb) == ESP_OK);
    gateway_transport_test_dispatch_downlink(valid_topic, strlen(valid_topic),
                                             valid_payload, sizeof(valid_payload));
    assert(s_mock_test_mode_cb_calls == calls_before);
    assert(gateway_transport_register_test_mode_callback(NULL) == ESP_OK);

    printf("  [PASS] test_transport_deinit\n");
}

static void test_broker_uri_resolution(void)
{
    printf("  Testing MQTT broker URI resolution and downgrade protection...\n");
    char uri[128];

    /* 1. URI override takes precedence when valid */
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri),
                                           "mqtts://broker.internal:8883",
                                           "10.0.0.1", 1883, true) == ESP_OK);
    assert(strcmp(uri, "mqtts://broker.internal:8883") == 0);
    assert(gateway_mqtt_is_tls_uri(uri) == true);

    /* 2. Reject silent downgrade to mqtt:// when tls_enabled == true */
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri),
                                           "mqtt://127.0.0.1:1883",
                                           "127.0.0.1", 1883, true) == ESP_ERR_INVALID_ARG);
    assert(uri[0] == '\0');

    /* 3. Allow explicit mqtt:// override only when tls_enabled == false */
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri),
                                           "mqtt://127.0.0.1:1883",
                                           "10.0.0.1", 8883, false) == ESP_OK);
    assert(strcmp(uri, "mqtt://127.0.0.1:1883") == 0);
    assert(gateway_mqtt_is_tls_uri(uri) == false);

    /* 4. Construct from host + port: port 8883 forces mqtts:// even if tls_enabled == false */
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri), "", "192.168.1.25", 8883, false) == ESP_OK);
    assert(strcmp(uri, "mqtts://192.168.1.25:8883") == 0);

    /* 5. Construct from host + port: tls_enabled == true forces mqtts:// on custom port */
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri), NULL, "mqtt.example.local", 8884, true) == ESP_OK);
    assert(strcmp(uri, "mqtts://mqtt.example.local:8884") == 0);

    /* 6. Opt-in dev plaintext mqtt:// only when tls_enabled == false and port != 8883 */
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri), "", "127.0.0.1", 1883, false) == ESP_OK);
    assert(strcmp(uri, "mqtt://127.0.0.1:1883") == 0);

    /* 7. Missing host, zero port, invalid scheme, or truncation fail closed */
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri), "", "", 8883, true) == ESP_ERR_INVALID_ARG);
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri), "", "192.168.1.25", 0, true) == ESP_ERR_INVALID_ARG);
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri), "http://bad:80", "192.168.1.25", 8883, true) == ESP_ERR_INVALID_ARG);
    assert(gateway_mqtt_resolve_broker_uri(uri, sizeof(uri), "", "bad host", 8883, true) == ESP_ERR_INVALID_ARG);

    char tiny[12];
    assert(gateway_mqtt_resolve_broker_uri(tiny, sizeof(tiny), "", "192.168.1.25", 8883, true) == ESP_ERR_INVALID_SIZE);

    printf("  [PASS] test_broker_uri_resolution\n");
}

static void test_mqtt_mtls_fail_closed(void)
{
    printf("  Testing fail-closed mTLS validation (missing/empty/invalid certs & URI)...\n");

    /* Ensure clean uninitialized state */
    assert(gateway_transport_deinit() == ESP_OK);

    /* 1. Empty broker_uri must fail closed (no hardcoded 192.168.1.10 fallback) */
    gateway_transport_config_t no_uri_cfg = {
        .gateway_id = "gw-a",
        .wifi_ssid = "test-ssid",
        .wifi_password = "test-password",
        .wifi_max_retry = 5,
        .broker_uri = "",
        .broker_ca_cert = k_test_ca_pem,
        .client_cert = k_test_client_cert_pem,
        .client_key = k_test_client_key_pem,
        .disable_auto_connect = true,
    };
    assert(gateway_transport_init(&no_uri_cfg) == ESP_ERR_INVALID_ARG);
    assert(gateway_transport_is_connected() == false);

    /* 2. mqtts:// with missing CA cert fails closed */
    gateway_transport_config_t missing_ca = no_uri_cfg;
    snprintf(missing_ca.broker_uri, sizeof(missing_ca.broker_uri), "mqtts://192.168.1.50:8883");
    missing_ca.broker_ca_cert = NULL;
    assert(gateway_transport_init(&missing_ca) == ESP_ERR_INVALID_ARG);
    assert(gateway_transport_is_connected() == false);

    /* 3. mqtts:// with empty client cert fails closed */
    gateway_transport_config_t empty_cert = missing_ca;
    empty_cert.broker_ca_cert = k_test_ca_pem;
    empty_cert.client_cert = "";
    assert(gateway_transport_init(&empty_cert) == ESP_ERR_INVALID_ARG);

    /* 4. mqtts:// with missing or malformed client key fails closed */
    gateway_transport_config_t bad_key = empty_cert;
    bad_key.client_cert = k_test_client_cert_pem;
    bad_key.client_key = NULL;
    assert(gateway_transport_init(&bad_key) == ESP_ERR_INVALID_ARG);

    bad_key.client_key = "not-a-pem-key";
    assert(gateway_transport_init(&bad_key) == ESP_ERR_INVALID_ARG);

    /* Certificate passed where private key is required must fail closed */
    bad_key.client_key = k_test_client_cert_pem;
    assert(gateway_transport_init(&bad_key) == ESP_ERR_INVALID_ARG);

    /* 5. Opt-in plaintext mqtt:// works without TLS certs */
    gateway_transport_config_t dev_cfg = {
        .gateway_id = "gw-a",
        .wifi_ssid = "test-ssid",
        .wifi_password = "test-password",
        .wifi_max_retry = 5,
        .broker_uri = "mqtt://127.0.0.1:1883",
        .disable_auto_connect = true,
    };
    assert(gateway_transport_init(&dev_cfg) == ESP_OK);
    assert(gateway_transport_deinit() == ESP_OK);

    printf("  [PASS] test_mqtt_mtls_fail_closed\n");
}

static void test_nvs_tls_cert_loading(void)
{
    printf("  Testing NVS mTLS certificate loading and fail-closed zeroization...\n");

    char ca_buf[256];
    char cert_buf[256];
    char key_buf[256];
    nvs_handle_t handle = 0;

    /* 1. Empty NVS -> ESP_ERR_NVS_NOT_FOUND */
    mock_nvs_reset();
    assert(gateway_transport_load_tls_certs_from_nvs(
               "gw-a", ca_buf, sizeof(ca_buf), cert_buf, sizeof(cert_buf), key_buf, sizeof(key_buf)) ==
           ESP_ERR_NVS_NOT_FOUND);

    /* 2. Partial NVS (CA + client_cert present, client_key missing) -> fail-closed & zeroize */
    assert(nvs_open(GATEWAY_TLS_NVS_NAMESPACE, NVS_READWRITE, &handle) == ESP_OK);
    assert(nvs_set_blob(handle, "ca_cert", k_test_ca_pem, strlen(k_test_ca_pem) + 1) == ESP_OK);
    assert(nvs_set_blob(handle, "client_cert", k_test_client_cert_pem, strlen(k_test_client_cert_pem) + 1) == ESP_OK);
    assert(gateway_transport_load_tls_certs_from_nvs(
               "gw-a", ca_buf, sizeof(ca_buf), cert_buf, sizeof(cert_buf), key_buf, sizeof(key_buf)) ==
           ESP_ERR_INVALID_STATE);
    assert(ca_buf[0] == '\0' && cert_buf[0] == '\0' && key_buf[0] == '\0');

    /* 3. Non-NUL-terminated client_key blob -> fail-closed & zeroize */
    assert(nvs_set_blob(handle, "client_key", k_test_client_key_pem, strlen(k_test_client_key_pem)) == ESP_OK);
    assert(gateway_transport_load_tls_certs_from_nvs(
               "gw-a", ca_buf, sizeof(ca_buf), cert_buf, sizeof(cert_buf), key_buf, sizeof(key_buf)) ==
           ESP_ERR_INVALID_RESPONSE);
    assert(ca_buf[0] == '\0' && cert_buf[0] == '\0' && key_buf[0] == '\0');

    /* 4. Mismatched gateway_id in NVS -> ESP_ERR_INVALID_STATE & zeroize */
    assert(nvs_set_blob(handle, "client_key", k_test_client_key_pem, strlen(k_test_client_key_pem) + 1) == ESP_OK);
    assert(nvs_set_blob(handle, "gateway_id", "gw-b", sizeof("gw-b")) == ESP_OK);
    assert(gateway_transport_load_tls_certs_from_nvs(
               "gw-a", ca_buf, sizeof(ca_buf), cert_buf, sizeof(cert_buf), key_buf, sizeof(key_buf)) ==
           ESP_ERR_INVALID_STATE);
    assert(ca_buf[0] == '\0' && cert_buf[0] == '\0' && key_buf[0] == '\0');

    /* 5. Matching gateway_id & valid NUL-terminated PEMs -> ESP_OK & init succeeds */
    assert(nvs_set_blob(handle, "gateway_id", "gw-a", sizeof("gw-a")) == ESP_OK);
    assert(gateway_transport_load_tls_certs_from_nvs(
               "gw-a", ca_buf, sizeof(ca_buf), cert_buf, sizeof(cert_buf), key_buf, sizeof(key_buf)) == ESP_OK);
    assert(strcmp(ca_buf, k_test_ca_pem) == 0);
    assert(strcmp(cert_buf, k_test_client_cert_pem) == 0);
    assert(strcmp(key_buf, k_test_client_key_pem) == 0);

    gateway_transport_config_t cfg = {
        .gateway_id = "gw-a",
        .wifi_ssid = "test-ssid",
        .wifi_password = "test-password",
        .wifi_max_retry = 5,
        .broker_uri = "mqtts://192.168.1.50:8883",
        .broker_ca_cert = ca_buf,
        .client_cert = cert_buf,
        .client_key = key_buf,
        .disable_auto_connect = true,
    };
    assert(gateway_transport_init(&cfg) == ESP_OK);
    assert(gateway_transport_deinit() == ESP_OK);

    printf("  [PASS] test_nvs_tls_cert_loading\n");
}

static void test_handshake_done_packet_and_heartbeat_publish(void)
{
    printf("  Testing handshake_done (0x03) binary packet layout and heartbeat publish...\n");

    assert(HEARTBEAT_TYPE_HANDSHAKE_DONE == 0x03);
    assert(sizeof(gateway_handshake_done_pkt_t) == 2U);

    const gateway_handshake_done_pkt_t pkt = {
        .type = HEARTBEAT_TYPE_HANDSHAKE_DONE,
        .node_id = 42U,
    };
    const uint8_t *raw = (const uint8_t *)&pkt;
    assert(raw[0] == 0x03U);
    assert(raw[1] == 42U);

    /* Calling while deinitialized must fail with ESP_ERR_INVALID_STATE */
    assert(gateway_transport_deinit() == ESP_OK);
    assert(gateway_transport_publish_heartbeat(raw, sizeof(pkt)) == ESP_ERR_INVALID_STATE);

    gateway_transport_config_t cfg = {
        .gateway_id = "gw-a",
        .wifi_ssid = "test-ssid",
        .wifi_password = "test-password",
        .wifi_max_retry = 5,
        .broker_uri = "mqtts://192.168.1.50:8883",
        .broker_ca_cert = k_test_ca_pem,
        .client_cert = k_test_client_cert_pem,
        .client_key = k_test_client_key_pem,
        .disable_auto_connect = true,
    };
    assert(gateway_transport_init(&cfg) == ESP_OK);

    uint32_t before = gateway_transport_get_queued_count();
    assert(gateway_transport_publish_heartbeat(NULL, sizeof(pkt)) == ESP_ERR_INVALID_ARG);
    assert(gateway_transport_publish_heartbeat(raw, 0U) == ESP_ERR_INVALID_ARG);
    assert(gateway_transport_publish_heartbeat(raw, GATEWAY_TRANSPORT_MAX_PAYLOAD_LEN + 1U) == ESP_ERR_INVALID_ARG);
    assert(gateway_transport_publish_heartbeat(raw, sizeof(pkt)) == ESP_OK);
    assert(gateway_transport_get_queued_count() == before + 1U);

    assert(gateway_transport_deinit() == ESP_OK);
    printf("  [PASS] test_handshake_done_packet_and_heartbeat_publish\n");
}

static void test_outbound_queue_capacity_and_priority_headroom_reservation(void)
{
    printf("  Testing outbound queue capacity (32) and high-priority headroom reservation (8)...\n");

    assert(GATEWAY_TRANSPORT_QUEUE_CAPACITY == 32U);
    assert(GATEWAY_TRANSPORT_HIGH_PRIO_RESERVE == 8U);

    assert(gateway_transport_deinit() == ESP_OK);

    gateway_transport_config_t cfg = {
        .gateway_id = "gw-a",
        .wifi_ssid = "test-ssid",
        .wifi_password = "test-password",
        .wifi_max_retry = 5,
        .broker_uri = "mqtts://192.168.1.50:8883",
        .broker_ca_cert = k_test_ca_pem,
        .client_cert = k_test_client_cert_pem,
        .client_key = k_test_client_key_pem,
        .disable_auto_connect = true,
    };
    assert(gateway_transport_init(&cfg) == ESP_OK);
    assert(gateway_transport_test_get_host_queue_depth() == 0U);
    assert(gateway_transport_get_dropped_events() == 0U);

    const uint8_t json_payload[] = "{\"k\":\"v\"}";
    const size_t json_len = strlen((const char *)json_payload);

    const gateway_heartbeat_pkt_t gw_hb = {
        .type = HEARTBEAT_TYPE_GATEWAY,
        .flags = 0x03U,
        .wifi_rssi = -60,
        .reserved = 0U,
        .uptime_s = 123U,
        .free_heap_bytes = 65536U,
        .rx_events_count = 10U,
    };
    const gateway_nodes_bitmap_pkt_t nodes_hb = {
        .type = HEARTBEAT_TYPE_NODES_BITMAP,
        .node_count = 32U,
        .bitmap = {0x01U, 0x00U, 0x00U, 0x00U},
        .timestamp = 456U,
    };
    const gateway_handshake_done_pkt_t hs_done = {
        .type = HEARTBEAT_TYPE_HANDSHAKE_DONE,
        .node_id = 7U,
    };
    const uint8_t wrong_len_hs_done[3] = {HEARTBEAT_TYPE_HANDSHAKE_DONE, 7U, 0U};

    /* Fill 25 slots with low-priority messages:
     * At depth 0..24, free_slots is 32..8 (>= 8 reserve) -> all 25 accepted.
     * After 25th enqueue, depth == 25 and free_slots == 7 (< 8 reserve). */
    for (uint32_t i = 0U; i < 25U; i++) {
        assert(gateway_transport_publish_rf_metrics(json_payload, json_len) == ESP_OK);
    }
    assert(gateway_transport_test_get_host_queue_depth() == 25U);
    assert(gateway_transport_get_dropped_events() == 0U);

    /* With free_slots == 7 (< 8), ALL low-priority types are shed early with ESP_ERR_NO_MEM */
    uint32_t drops = gateway_transport_get_dropped_events();
    assert(gateway_transport_publish_rf_metrics(json_payload, json_len) == ESP_ERR_NO_MEM);
    assert(gateway_transport_get_dropped_events() == ++drops);

    assert(gateway_transport_publish_heartbeat((const uint8_t *)&gw_hb, sizeof(gw_hb)) == ESP_ERR_NO_MEM);
    assert(gateway_transport_get_dropped_events() == ++drops);

    assert(gateway_transport_publish_heartbeat((const uint8_t *)&nodes_hb, sizeof(nodes_hb)) == ESP_ERR_NO_MEM);
    assert(gateway_transport_get_dropped_events() == ++drops);

    assert(gateway_transport_publish_schedule_ack(json_payload, json_len) == ESP_ERR_NO_MEM);
    assert(gateway_transport_get_dropped_events() == ++drops);

    /* Non-2-byte payload starting with 0x03 is NOT treated as high-priority handshake_done */
    assert(gateway_transport_publish_heartbeat(wrong_len_hs_done, sizeof(wrong_len_hs_done)) == ESP_ERR_NO_MEM);
    assert(gateway_transport_get_dropped_events() == ++drops);
    assert(gateway_transport_test_get_host_queue_depth() == 25U);

    /* High-priority types are accepted throughout the remaining 7 slots (depth 25 -> 32) */
    assert(gateway_transport_publish_event(json_payload, json_len) == ESP_OK);            /* depth 26 */
    assert(gateway_transport_publish_join_relay(json_payload, json_len) == ESP_OK);       /* depth 27 */
    assert(gateway_transport_publish_session_key_ack(json_payload, json_len) == ESP_OK);  /* depth 28 */
    assert(gateway_transport_publish_status(json_payload, json_len) == ESP_OK);           /* depth 29 */
    assert(gateway_transport_publish_heartbeat((const uint8_t *)&hs_done, sizeof(hs_done)) == ESP_OK); /* depth 30 */
    assert(gateway_transport_publish_event(json_payload, json_len) == ESP_OK);            /* depth 31 */
    assert(gateway_transport_publish_event(json_payload, json_len) == ESP_OK);            /* depth 32 (full) */
    assert(gateway_transport_test_get_host_queue_depth() == 32U);
    assert(gateway_transport_get_dropped_events() == drops);

    /* At capacity 32 (free_slots == 0), high-priority messages also fail with ESP_ERR_NO_MEM */
    assert(gateway_transport_publish_event(json_payload, json_len) == ESP_ERR_NO_MEM);
    assert(gateway_transport_get_dropped_events() == ++drops);
    assert(gateway_transport_publish_heartbeat((const uint8_t *)&hs_done, sizeof(hs_done)) == ESP_ERR_NO_MEM);
    assert(gateway_transport_get_dropped_events() == ++drops);
    assert(gateway_transport_test_get_host_queue_depth() == 32U);

    /* Drain 7 items -> depth == 25 (free_slots == 7 < 8): low-prio STILL shed, high-prio accepted */
    assert(gateway_transport_test_drain_host_queue(7U) == 7U);
    assert(gateway_transport_test_get_host_queue_depth() == 25U);
    assert(gateway_transport_publish_rf_metrics(json_payload, json_len) == ESP_ERR_NO_MEM);
    assert(gateway_transport_get_dropped_events() == ++drops);

    /* Drain 1 more item -> depth == 24 (free_slots == 8 >= 8): low-prio acceptance resumes */
    assert(gateway_transport_test_drain_host_queue(1U) == 1U);
    assert(gateway_transport_test_get_host_queue_depth() == 24U);
    assert(gateway_transport_publish_rf_metrics(json_payload, json_len) == ESP_OK);
    assert(gateway_transport_test_get_host_queue_depth() == 25U);
    assert(gateway_transport_get_dropped_events() == drops);

    /* Drain 2 items -> depth == 23 (free_slots == 9): periodic heartbeat and schedule_ack succeed */
    assert(gateway_transport_test_drain_host_queue(2U) == 2U);
    assert(gateway_transport_publish_heartbeat((const uint8_t *)&gw_hb, sizeof(gw_hb)) == ESP_OK);
    assert(gateway_transport_publish_schedule_ack(json_payload, json_len) == ESP_OK);
    assert(gateway_transport_test_get_host_queue_depth() == 25U);

    assert(gateway_transport_deinit() == ESP_OK);
    assert(gateway_transport_test_get_host_queue_depth() == 0U);
    printf("  [PASS] test_outbound_queue_capacity_and_priority_headroom_reservation\n");
}

int main(void)
{
    printf("Running Gateway Transport Unit Tests (ESP-IDF v6.1 / WiFi Station & MQTT 5.0 mTLS)...\n");

    test_client_id_generation();
    test_canonical_topics_generation();
    test_wifi_exponential_backoff();
    test_transport_init_and_bounds();
    test_transport_publish_and_queuing();
    test_downlink_callbacks();
    test_mqtt_downlink_event_filtering();
    test_transport_deinit();
    test_broker_uri_resolution();
    test_mqtt_mtls_fail_closed();
    test_nvs_tls_cert_loading();
    test_handshake_done_packet_and_heartbeat_publish();
    test_outbound_queue_capacity_and_priority_headroom_reservation();

    printf("ALL Gateway Transport Unit Tests PASSED successfully.\n");
    return 0;
}
