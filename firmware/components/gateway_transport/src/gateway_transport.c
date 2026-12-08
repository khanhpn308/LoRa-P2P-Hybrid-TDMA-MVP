#include "gateway_transport.h"
#include "gateway_wifi.h"
#include "gateway_mqtt.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "mbedtls/platform_util.h"
#include <inttypes.h>
#include <string.h>

#ifdef ESP_PLATFORM
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "esp_log.h"
#endif

#ifndef ESP_PLATFORM
#include "esp_log.h"
#endif

static const char *TAG __attribute__((unused)) = "gateway_transport";

typedef struct {
    gateway_msg_type_t type;
    uint16_t len;
    uint8_t payload[GATEWAY_TRANSPORT_MAX_PAYLOAD_LEN];
} gateway_outbound_msg_t;

static gateway_transport_config_t s_config;
static bool s_initialized = false;
static gateway_transport_status_t s_status = GATEWAY_TRANSPORT_STATUS_DISCONNECTED;

static gateway_downlink_session_key_cb_t s_session_key_cb = NULL;
static gateway_downlink_schedule_cb_t s_schedule_cb = NULL;
static gateway_downlink_join_grant_cb_t s_join_grant_cb = NULL;
static gateway_downlink_join_wait_cb_t s_join_wait_cb = NULL;
static gateway_downlink_join_reject_cb_t s_join_reject_cb = NULL;
static gateway_downlink_node_revoke_cb_t s_node_revoke_cb = NULL;
static gateway_downlink_test_mode_cb_t s_test_mode_cb = NULL;
static gateway_transport_status_cb_t s_transport_status_cb = NULL;

static uint32_t s_dropped_events = 0;
static uint32_t s_published_events = 0;
static uint32_t s_queued_events = 0;
#ifndef ESP_PLATFORM
static uint32_t s_host_queue_depth = 0U;
#endif

#ifdef ESP_PLATFORM
static QueueHandle_t s_outbound_queue = NULL;
static TaskHandle_t s_transport_task_handle = NULL;
static SemaphoreHandle_t s_state_mutex = NULL;
static volatile bool s_task_running = false;

static void transport_task(void *pvParameters)
{
    (void)pvParameters;
    gateway_outbound_msg_t msg;
    char topic[GATEWAY_MQTT_TOPIC_MAX_LEN];

    ESP_LOGI(TAG, "Gateway transport worker task started");

    while (s_task_running) {
        if (!gateway_mqtt_is_connected()) {
            /* While disconnected, hold messages in queue up to capacity (MEM-002) */
            vTaskDelay(pdMS_TO_TICKS(50));
            continue;
        }

        if (xQueueReceive(s_outbound_queue, &msg, pdMS_TO_TICKS(100)) == pdTRUE) {
            const char *suffix = NULL;
            int retain = 0;

            switch (msg.type) {
            case GATEWAY_MSG_TYPE_EVENT:
                suffix = "uplink/alert";
                retain = 0;
                break;
            case GATEWAY_MSG_TYPE_SESSION_KEY_ACK:
                suffix = "uplink/session-key-ack";
                retain = 0;
                break;
            case GATEWAY_MSG_TYPE_JOIN_RELAY:
                suffix = "uplink/join-hello";
                retain = 0;
                break;
            case GATEWAY_MSG_TYPE_STATUS:
                suffix = "uplink/status";
                retain = 1; /* Status is retained per contract */
                break;
            case GATEWAY_MSG_TYPE_SCHEDULE_ACK:
                suffix = "uplink/schedule-ack";
                retain = 0;
                break;
            case GATEWAY_MSG_TYPE_HEARTBEAT:
                suffix = "uplink/heartbeat";
                retain = 0;
                break;
            case GATEWAY_MSG_TYPE_RF_METRICS:
                suffix = "uplink/rf-metrics";
                retain = 0;
                break;
            default:
                ESP_LOGW(TAG, "Dropping unsupported outbound msg type: %d", (int)msg.type);
                s_dropped_events++;
                memset(&msg, 0, sizeof(msg));
                continue;
            }

            esp_err_t err = gateway_mqtt_build_topic(topic, sizeof(topic),
                                                     s_config.gateway_id, suffix);
            if (err == ESP_OK) {
                err = gateway_mqtt_publish(topic, msg.payload, msg.len, 1, retain);
                if (err == ESP_OK) {
                    s_published_events++;
                } else {
                    s_dropped_events++;
                    ESP_LOGW(TAG, "Failed to publish message: %s", esp_err_to_name(err));
                }
            } else {
                s_dropped_events++;
            }

            /* Zeroize sensitive temporary buffer (SEC-005) */
            memset(&msg, 0, sizeof(msg));
        }
    }

    ESP_LOGI(TAG, "Gateway transport worker task terminating");
    vTaskDelete(NULL);
}
#endif /* ESP_PLATFORM */

static inline void set_status(gateway_transport_status_t new_status)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex) {
        xSemaphoreTake(s_state_mutex, portMAX_DELAY);
        s_status = new_status;
        xSemaphoreGive(s_state_mutex);
        return;
    }
#endif
    s_status = new_status;
}

static void on_wifi_event(bool connected, bool got_ip)
{
    ESP_LOGI(TAG, "WiFi event notification: connected=%d, got_ip=%d", connected, got_ip);
    if (connected && got_ip) {
        set_status(GATEWAY_TRANSPORT_STATUS_WIFI_CONNECTED);
        ESP_LOGI(TAG, "WiFi ready, starting MQTT client...");
        set_status(GATEWAY_TRANSPORT_STATUS_MQTT_CONNECTING);
        gateway_mqtt_start();
    } else {
        set_status(GATEWAY_TRANSPORT_STATUS_WIFI_CONNECTING);
        gateway_mqtt_stop();
    }
}

static void on_mqtt_status(bool connected)
{
    ESP_LOGI(TAG, "MQTT status notification: connected=%d", connected);
    if (connected) {
        set_status(GATEWAY_TRANSPORT_STATUS_MQTT_CONNECTED);
    } else {
        if (gateway_wifi_is_connected()) {
            set_status(GATEWAY_TRANSPORT_STATUS_WIFI_CONNECTED);
        } else {
            set_status(GATEWAY_TRANSPORT_STATUS_WIFI_CONNECTING);
        }
    }
    if (s_transport_status_cb) {
        s_transport_status_cb(connected);
    }
}

static bool is_canonical_downlink_topic(const char *topic, size_t topic_len,
                                        const char *suffix)
{
    if (topic == NULL || suffix == NULL || !s_initialized ||
        s_config.gateway_id[0] == '\0') {
        return false;
    }

    char expected_topic[GATEWAY_MQTT_TOPIC_MAX_LEN];
    if (gateway_mqtt_build_topic(expected_topic, sizeof(expected_topic),
                                 s_config.gateway_id, suffix) != ESP_OK) {
        return false;
    }

    size_t expected_len = strlen(expected_topic);
    return (topic_len == expected_len) &&
           (memcmp(topic, expected_topic, expected_len) == 0);
}

static void on_mqtt_downlink(const char *topic, size_t topic_len,
                             const uint8_t *data, size_t data_len)
{
    if (topic == NULL || topic_len == 0 || data == NULL) {
        return;
    }

    if (memchr(topic, '\0', topic_len) != NULL) {
        ESP_LOGW(TAG, "Rejecting downlink topic containing embedded NUL byte (len=%zu)", topic_len);
        return;
    }

    char topic_buf[GATEWAY_MQTT_TOPIC_MAX_LEN];
    if (topic_len >= sizeof(topic_buf)) {
        ESP_LOGE(TAG, "Downlink topic length exceeds buffer: %zu", topic_len);
        return;
    }
    memcpy(topic_buf, topic, topic_len);
    topic_buf[topic_len] = '\0';

    ESP_LOGI(TAG, "Processing downlink on topic: %s (%zu bytes)", topic_buf, data_len);

    if (strstr(topic_buf, "downlink/session-key-install") != NULL) {
        if (s_session_key_cb) {
            s_session_key_cb(data, data_len);
        }
    } else if (strstr(topic_buf, "downlink/schedule") != NULL) {
        if (s_schedule_cb) {
            s_schedule_cb(data, data_len);
        }
    } else if (strstr(topic_buf, "downlink/join-grant") != NULL) {
        if (s_join_grant_cb) {
            s_join_grant_cb(data, data_len);
        }
    } else if (strstr(topic_buf, "downlink/join-wait") != NULL) {
        if (s_join_wait_cb) {
            s_join_wait_cb(data, data_len);
        }
    } else if (strstr(topic_buf, "downlink/join-reject") != NULL) {
        if (s_join_reject_cb) {
            s_join_reject_cb(data, data_len);
        }
    } else if (strstr(topic_buf, "downlink/node-revoke") != NULL) {
        if (s_node_revoke_cb) {
            s_node_revoke_cb(data, data_len);
        }
    } else if (is_canonical_downlink_topic(topic_buf, topic_len, "downlink/test-mode")) {
        gateway_downlink_test_mode_cb_t cb = NULL;
#ifdef ESP_PLATFORM
        if (s_state_mutex != NULL) {
            if (xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
                cb = s_test_mode_cb;
                xSemaphoreGive(s_state_mutex);
            } else {
                ESP_LOGW(TAG, "Timed out acquiring state mutex for test-mode downlink");
                return;
            }
        } else {
            cb = s_test_mode_cb;
        }
#else
        cb = s_test_mode_cb;
#endif
        if (cb != NULL) {
            cb(data, data_len);
        }
    } else {
        ESP_LOGW(TAG, "Unhandled downlink topic: %s", topic_buf);
    }
}

static uint32_t get_effective_high_prio_reserve(void)
{
    const uint32_t cap = (uint32_t)GATEWAY_TRANSPORT_QUEUE_CAPACITY;
    const uint32_t reserve = (uint32_t)GATEWAY_TRANSPORT_HIGH_PRIO_RESERVE;
    if (cap <= 1U) {
        return 0U;
    }
    if (reserve >= cap) {
        return cap - 1U;
    }
    return reserve;
}

static bool is_low_priority_outbound_msg(gateway_msg_type_t type,
                                         const uint8_t *payload,
                                         size_t len)
{
    switch (type) {
    case GATEWAY_MSG_TYPE_RF_METRICS:
    case GATEWAY_MSG_TYPE_SCHEDULE_ACK:
        return true;
    case GATEWAY_MSG_TYPE_HEARTBEAT:
        if (payload != NULL &&
            len == sizeof(gateway_handshake_done_pkt_t) &&
            payload[0] == HEARTBEAT_TYPE_HANDSHAKE_DONE) {
            return false;
        }
        return true;
    case GATEWAY_MSG_TYPE_EVENT:
    case GATEWAY_MSG_TYPE_JOIN_RELAY:
    case GATEWAY_MSG_TYPE_SESSION_KEY_ACK:
    case GATEWAY_MSG_TYPE_STATUS:
    default:
        return false;
    }
}

static esp_err_t enqueue_outbound(gateway_msg_type_t type, const uint8_t *payload, size_t len)
{
    if (payload == NULL || len == 0 || len > GATEWAY_TRANSPORT_MAX_PAYLOAD_LEN) {
        return ESP_ERR_INVALID_ARG;
    }

    if (!s_initialized) {
        return ESP_ERR_INVALID_STATE;
    }

    const uint32_t high_prio_reserve = get_effective_high_prio_reserve();
    const bool low_prio = is_low_priority_outbound_msg(type, payload, len);

#ifdef ESP_PLATFORM
    if (s_outbound_queue == NULL) {
        return ESP_ERR_INVALID_STATE;
    }

    const UBaseType_t free_slots = uxQueueSpacesAvailable(s_outbound_queue);
    if (low_prio && (uint32_t)free_slots < high_prio_reserve) {
        s_dropped_events++;
        ESP_LOGW(TAG,
                 "Outbound queue headroom reserved (free=%" PRIu32 " < reserve=%" PRIu32 ", cap=%" PRIu32 "), shedding low-prio type=%d (total dropped=%" PRIu32 ")",
                 (uint32_t)free_slots, high_prio_reserve, (uint32_t)GATEWAY_TRANSPORT_QUEUE_CAPACITY,
                 (int)type, s_dropped_events);
        return ESP_ERR_NO_MEM;
    }

    gateway_outbound_msg_t msg;
    msg.type = type;
    msg.len = (uint16_t)len;
    memcpy(msg.payload, payload, len);

    /* Non-blocking queue send (timeout=0) to guarantee zero radio slot jitter (RTOS-001) */
    BaseType_t res = xQueueSend(s_outbound_queue, &msg, 0);
    if (res != pdTRUE) {
        s_dropped_events++;
        ESP_LOGW(TAG, "Outbound queue full (cap=%" PRIu32 "), dropping event (total dropped=%" PRIu32 ")",
                 (uint32_t)GATEWAY_TRANSPORT_QUEUE_CAPACITY, s_dropped_events);
        return ESP_ERR_NO_MEM;
    }

    s_queued_events++;
    return ESP_OK;
#else
    const uint32_t cap = (uint32_t)GATEWAY_TRANSPORT_QUEUE_CAPACITY;
    const uint32_t free_slots = (s_host_queue_depth < cap) ? (cap - s_host_queue_depth) : 0U;
    if (low_prio && free_slots < high_prio_reserve) {
        s_dropped_events++;
        ESP_LOGW(TAG,
                 "Outbound queue headroom reserved (free=%" PRIu32 " < reserve=%" PRIu32 ", cap=%" PRIu32 "), shedding low-prio type=%d (total dropped=%" PRIu32 ")",
                 free_slots, high_prio_reserve, cap, (int)type, s_dropped_events);
        return ESP_ERR_NO_MEM;
    }
    if (free_slots == 0U) {
        s_dropped_events++;
        ESP_LOGW(TAG, "Outbound queue full (cap=%" PRIu32 "), dropping event (total dropped=%" PRIu32 ")",
                 cap, s_dropped_events);
        return ESP_ERR_NO_MEM;
    }

    s_host_queue_depth++;
    s_queued_events++;
    return ESP_OK;
#endif
}

static esp_err_t read_nvs_pem_blob(nvs_handle_t handle, const char *key,
                                   char *buf, size_t buf_len,
                                   bool is_private_key)
{
    size_t blob_len = 0;
    esp_err_t err = nvs_get_blob(handle, key, NULL, &blob_len);
    if (err != ESP_OK) {
        return err;
    }

    if (blob_len < 2U || blob_len > buf_len) {
        return ESP_ERR_INVALID_SIZE;
    }

    err = nvs_get_blob(handle, key, buf, &blob_len);
    if (err != ESP_OK) {
        return err;
    }

    if (buf[blob_len - 1U] != '\0') {
        return ESP_ERR_INVALID_RESPONSE;
    }

    return gateway_mqtt_validate_pem(buf, buf_len, is_private_key);
}

esp_err_t gateway_transport_load_tls_certs_from_nvs(
    const char *expected_gateway_id,
    char *ca_buf, size_t ca_buf_len,
    char *client_cert_buf, size_t client_cert_buf_len,
    char *client_key_buf, size_t client_key_buf_len)
{
    if (expected_gateway_id == NULL || expected_gateway_id[0] == '\0' ||
        ca_buf == NULL || ca_buf_len == 0 ||
        client_cert_buf == NULL || client_cert_buf_len == 0 ||
        client_key_buf == NULL || client_key_buf_len == 0) {
        return ESP_ERR_INVALID_ARG;
    }

    memset(ca_buf, 0, ca_buf_len);
    memset(client_cert_buf, 0, client_cert_buf_len);
    memset(client_key_buf, 0, client_key_buf_len);

    nvs_handle_t handle = 0;
    esp_err_t err = nvs_open(GATEWAY_TLS_NVS_NAMESPACE, NVS_READONLY, &handle);
    if (err != ESP_OK) {
        return err;
    }

    /* Check optional provisioned gateway_id binding if present in NVS */
    char nvs_gw_id[GATEWAY_ID_MAX_LEN] = {0};
    size_t gw_id_len = sizeof(nvs_gw_id);
    esp_err_t gw_err = nvs_get_blob(handle, "gateway_id", nvs_gw_id, &gw_id_len);
    if (gw_err == ESP_OK) {
        if (gw_id_len < 2U || gw_id_len > sizeof(nvs_gw_id) ||
            nvs_gw_id[gw_id_len - 1U] != '\0' ||
            strcmp(nvs_gw_id, expected_gateway_id) != 0) {
            ESP_LOGE(TAG, "Provisioned NVS gateway_id mismatch against '%s'", expected_gateway_id);
            err = ESP_ERR_INVALID_STATE;
            goto fail;
        }
    } else if (gw_err != ESP_ERR_NVS_NOT_FOUND) {
        err = gw_err;
        goto fail;
    }

    err = read_nvs_pem_blob(handle, "ca_cert", ca_buf, ca_buf_len, false);
    if (err != ESP_OK) {
        goto fail;
    }

    err = read_nvs_pem_blob(handle, "client_cert", client_cert_buf, client_cert_buf_len, false);
    if (err != ESP_OK) {
        if (err == ESP_ERR_NVS_NOT_FOUND) {
            err = ESP_ERR_INVALID_STATE; /* Partial provisioning: CA exists but client_cert missing */
        }
        goto fail;
    }

    err = read_nvs_pem_blob(handle, "client_key", client_key_buf, client_key_buf_len, true);
    if (err != ESP_OK) {
        if (err == ESP_ERR_NVS_NOT_FOUND) {
            err = ESP_ERR_INVALID_STATE; /* Partial provisioning: client_key missing */
        }
        goto fail;
    }

    nvs_close(handle);
    return ESP_OK;

fail:
    nvs_close(handle);
    mbedtls_platform_zeroize(ca_buf, ca_buf_len);
    mbedtls_platform_zeroize(client_cert_buf, client_cert_buf_len);
    mbedtls_platform_zeroize(client_key_buf, client_key_buf_len);
    return err;
}

esp_err_t gateway_transport_init(const gateway_transport_config_t *cfg)
{
    if (cfg == NULL || cfg->gateway_id[0] == '\0') {
        return ESP_ERR_INVALID_ARG;
    }

    if (s_initialized) {
        return ESP_OK;
    }

    gateway_mqtt_config_t mqtt_cfg = {
        .broker_ca_cert = cfg->broker_ca_cert,
        .client_cert = cfg->client_cert,
        .client_key = cfg->client_key,
        .status_cb = &on_mqtt_status,
        .downlink_cb = &on_mqtt_downlink,
    };
    strncpy(mqtt_cfg.gateway_id, cfg->gateway_id, sizeof(mqtt_cfg.gateway_id) - 1);
    strncpy(mqtt_cfg.broker_uri, cfg->broker_uri, sizeof(mqtt_cfg.broker_uri) - 1);

    /* Validate URI + mTLS credentials fail-closed before creating tasks or queues */
    esp_err_t err = gateway_mqtt_init(&mqtt_cfg);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "gateway_mqtt_init failed: %s", esp_err_to_name(err));
        return err;
    }

    memset(&s_config, 0, sizeof(s_config));
    memcpy(&s_config, cfg, sizeof(gateway_transport_config_t));

    s_status = GATEWAY_TRANSPORT_STATUS_DISCONNECTED;
    s_dropped_events = 0;
    s_published_events = 0;
    s_queued_events = 0;
#ifndef ESP_PLATFORM
    s_host_queue_depth = 0U;
#endif

#ifdef ESP_PLATFORM
    s_state_mutex = xSemaphoreCreateMutex();
    if (s_state_mutex == NULL) {
        gateway_mqtt_deinit();
        return ESP_ERR_NO_MEM;
    }

    s_outbound_queue = xQueueCreate(GATEWAY_TRANSPORT_QUEUE_CAPACITY,
                                    sizeof(gateway_outbound_msg_t));
    if (s_outbound_queue == NULL) {
        vSemaphoreDelete(s_state_mutex);
        s_state_mutex = NULL;
        gateway_mqtt_deinit();
        return ESP_ERR_NO_MEM;
    }

    s_task_running = true;
    BaseType_t task_ret = xTaskCreate(transport_task,
                                      "gw_transport",
                                      8192, /* Stack size 8KB per MEM-004 */
                                      NULL,
                                      4,    /* Priority 4, below high-res TDMA/ISR (RTOS-001) */
                                      &s_transport_task_handle);
    if (task_ret != pdPASS) {
        s_task_running = false;
        vQueueDelete(s_outbound_queue);
        s_outbound_queue = NULL;
        vSemaphoreDelete(s_state_mutex);
        s_state_mutex = NULL;
        gateway_mqtt_deinit();
        return ESP_ERR_NO_MEM;
    }
#endif

    gateway_wifi_config_t wifi_cfg = {
        .max_retry = cfg->wifi_max_retry,
        .event_cb = &on_wifi_event,
    };
    strncpy(wifi_cfg.ssid, cfg->wifi_ssid, sizeof(wifi_cfg.ssid) - 1);
    strncpy(wifi_cfg.password, cfg->wifi_password, sizeof(wifi_cfg.password) - 1);

    err = gateway_wifi_init(&wifi_cfg);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "gateway_wifi_init failed: %s", esp_err_to_name(err));
#ifdef ESP_PLATFORM
        s_task_running = false;
        if (s_transport_task_handle) {
            vTaskDelay(pdMS_TO_TICKS(150));
            s_transport_task_handle = NULL;
        }
        if (s_outbound_queue) {
            vQueueDelete(s_outbound_queue);
            s_outbound_queue = NULL;
        }
        if (s_state_mutex) {
            vSemaphoreDelete(s_state_mutex);
            s_state_mutex = NULL;
        }
#endif
        gateway_mqtt_deinit();
        return err;
    }

    s_initialized = true;

    if (!cfg->disable_auto_connect) {
        s_status = GATEWAY_TRANSPORT_STATUS_WIFI_CONNECTING;
        err = gateway_wifi_start();
        if (err != ESP_OK) {
            ESP_LOGW(TAG, "gateway_wifi_start returned %s", esp_err_to_name(err));
        }
    }

    return ESP_OK;
}

esp_err_t gateway_transport_register_session_key_callback(gateway_downlink_session_key_cb_t cb)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex && xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        s_session_key_cb = cb;
        xSemaphoreGive(s_state_mutex);
        return ESP_OK;
    }
#endif
    s_session_key_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_schedule_callback(gateway_downlink_schedule_cb_t cb)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex && xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        s_schedule_cb = cb;
        xSemaphoreGive(s_state_mutex);
        return ESP_OK;
    }
#endif
    s_schedule_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_join_grant_callback(gateway_downlink_join_grant_cb_t cb)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex && xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        s_join_grant_cb = cb;
        xSemaphoreGive(s_state_mutex);
        return ESP_OK;
    }
#endif
    s_join_grant_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_join_wait_callback(gateway_downlink_join_wait_cb_t cb)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex && xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        s_join_wait_cb = cb;
        xSemaphoreGive(s_state_mutex);
        return ESP_OK;
    }
#endif
    s_join_wait_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_join_reject_callback(gateway_downlink_join_reject_cb_t cb)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex && xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        s_join_reject_cb = cb;
        xSemaphoreGive(s_state_mutex);
        return ESP_OK;
    }
#endif
    s_join_reject_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_node_revoke_callback(gateway_downlink_node_revoke_cb_t cb)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex && xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        s_node_revoke_cb = cb;
        xSemaphoreGive(s_state_mutex);
        return ESP_OK;
    }
#endif
    s_node_revoke_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_test_mode_callback(gateway_downlink_test_mode_cb_t cb)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex != NULL) {
        if (xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) != pdTRUE) {
            return ESP_ERR_TIMEOUT;
        }
        s_test_mode_cb = cb;
        xSemaphoreGive(s_state_mutex);
        return ESP_OK;
    }
#endif
    s_test_mode_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_transport_register_status_callback(gateway_transport_status_cb_t cb)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex && xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        s_transport_status_cb = cb;
        xSemaphoreGive(s_state_mutex);
        return ESP_OK;
    }
#endif
    s_transport_status_cb = cb;
    return ESP_OK;
}

esp_err_t gateway_transport_publish_event(const uint8_t *payload, size_t len)
{
    return enqueue_outbound(GATEWAY_MSG_TYPE_EVENT, payload, len);
}

esp_err_t gateway_transport_publish_session_key_ack(const uint8_t *payload, size_t len)
{
    return enqueue_outbound(GATEWAY_MSG_TYPE_SESSION_KEY_ACK, payload, len);
}

esp_err_t gateway_transport_publish_join_relay(const uint8_t *payload, size_t len)
{
    return enqueue_outbound(GATEWAY_MSG_TYPE_JOIN_RELAY, payload, len);
}

esp_err_t gateway_transport_publish_status(const uint8_t *payload, size_t len)
{
    return enqueue_outbound(GATEWAY_MSG_TYPE_STATUS, payload, len);
}

esp_err_t gateway_transport_publish_heartbeat(const uint8_t *payload, size_t len)
{
    return enqueue_outbound(GATEWAY_MSG_TYPE_HEARTBEAT, payload, len);
}

esp_err_t gateway_transport_publish_schedule_ack(const uint8_t *payload, size_t len)
{
    return enqueue_outbound(GATEWAY_MSG_TYPE_SCHEDULE_ACK, payload, len);
}

esp_err_t gateway_transport_publish_rf_metrics(const uint8_t *payload, size_t len)
{
    return enqueue_outbound(GATEWAY_MSG_TYPE_RF_METRICS, payload, len);
}

gateway_transport_status_t gateway_transport_get_status(void)
{
#ifdef ESP_PLATFORM
    if (s_state_mutex && xSemaphoreTake(s_state_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        gateway_transport_status_t st = s_status;
        xSemaphoreGive(s_state_mutex);
        return st;
    }
#endif
    return s_status;
}

bool gateway_transport_is_connected(void)
{
    return (s_status == GATEWAY_TRANSPORT_STATUS_MQTT_CONNECTED);
}

uint32_t gateway_transport_get_dropped_events(void)
{
    return s_dropped_events;
}

uint32_t gateway_transport_get_published_count(void)
{
    return s_published_events;
}

uint32_t gateway_transport_get_queued_count(void)
{
    return s_queued_events;
}

int8_t gateway_transport_get_wifi_rssi(void)
{
    return gateway_wifi_get_rssi();
}

esp_err_t gateway_transport_deinit(void)
{
    if (!s_initialized) {
        return ESP_OK;
    }

    gateway_wifi_stop();
    gateway_wifi_deinit();

    gateway_mqtt_stop();
    gateway_mqtt_deinit();

#ifdef ESP_PLATFORM
    s_task_running = false;
    if (s_transport_task_handle) {
        vTaskDelay(pdMS_TO_TICKS(150));
        s_transport_task_handle = NULL;
    }

    if (s_outbound_queue) {
        vQueueDelete(s_outbound_queue);
        s_outbound_queue = NULL;
    }

    if (s_state_mutex) {
        vSemaphoreDelete(s_state_mutex);
        s_state_mutex = NULL;
    }
#endif

    s_status = GATEWAY_TRANSPORT_STATUS_DISCONNECTED;
    s_session_key_cb = NULL;
    s_schedule_cb = NULL;
    s_join_grant_cb = NULL;
    s_join_wait_cb = NULL;
    s_join_reject_cb = NULL;
    s_node_revoke_cb = NULL;
    s_test_mode_cb = NULL;
    s_transport_status_cb = NULL;
    memset(&s_config, 0, sizeof(s_config));
#ifndef ESP_PLATFORM
    s_host_queue_depth = 0U;
#endif
    s_initialized = false;
    return ESP_OK;
}

#ifndef ESP_PLATFORM
void gateway_transport_test_dispatch_downlink(const char *topic, size_t topic_len,
                                              const uint8_t *data, size_t data_len)
{
    on_mqtt_downlink(topic, topic_len, data, data_len);
}

uint32_t gateway_transport_test_get_host_queue_depth(void)
{
    return s_host_queue_depth;
}

uint32_t gateway_transport_test_drain_host_queue(uint32_t count)
{
    uint32_t drained = (count <= s_host_queue_depth) ? count : s_host_queue_depth;
    s_host_queue_depth -= drained;
    return drained;
}
#endif /* !ESP_PLATFORM */
