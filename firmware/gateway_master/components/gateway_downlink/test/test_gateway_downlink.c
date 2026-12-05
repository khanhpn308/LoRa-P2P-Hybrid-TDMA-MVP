/*
 * Host unit tests for firmware/gateway_master/components/gateway_downlink
 * linked with real gateway_liveness.c.
 *
 * Authority: Issue #492, Issue #500, Issue #506, ADR-0004, C Coding Standard v2
 *            (CPL-008, C-010, ERR-001, ERR-002, ERR-004, ERR-005, MEM-001, MEM-005,
 *             MEM-006, RAD-006, RTOS-001, RTOS-002, RTOS-005).
 */

#include <setjmp.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "airtime_policy.h"
#include "esp_err.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "gateway_downlink.h"
#include "gateway_liveness.h"
#include "gateway_session_mgr.h"
#include "gateway_transport.h"
#include "gateway_v2_join.h"
#include "lora_mac.h"
#include "sx1276_driver.h"

/* Non-elidable assertion macro safe under -DNDEBUG (C-010). */
static void test_check(bool cond, const char *expr, const char *file, int line)
{
    if (!cond) {
        fprintf(stderr, "FAIL %s:%d: %s\n", file, line, expr);
        abort();
    }
}

#define TEST_CHECK(cond) test_check((cond), #cond, __FILE__, __LINE__)

/* =========================================================================
 * Deterministic Single-Threaded FreeRTOS Mocks
 * ========================================================================= */

typedef struct {
    bool      active;
    uint8_t  *storage;
    size_t    capacity;
    size_t    item_size;
    size_t    head;
    size_t    tail;
    size_t    count;
} mock_fifo_queue_t;

static mock_fifo_queue_t s_mock_queue;
static int               s_mock_task_token = 1;
static TaskFunction_t    s_worker_task_fn = NULL;
static void             *s_worker_task_arg = NULL;
static bool              s_in_worker_task = false;
static jmp_buf           s_worker_yield_env;

static bool              s_fail_queue_create = false;
static bool              s_fail_task_create = false;
static uint32_t          s_queue_create_calls = 0U;
static uint32_t          s_task_create_calls = 0U;
static uint32_t          s_task_create_last_stack_bytes = 0U;
static uint32_t          s_queue_send_calls = 0U;
static TickType_t        s_queue_send_last_ticks = 0U;

static void drain_worker_task(void)
{
    if (s_worker_task_fn == NULL) {
        return;
    }
    s_in_worker_task = true;
    if (setjmp(s_worker_yield_env) == 0) {
        s_worker_task_fn(s_worker_task_arg);
    }
    s_in_worker_task = false;
}

QueueHandle_t xQueueCreateStatic(UBaseType_t uxQueueLength,
                                 UBaseType_t uxItemSize,
                                 uint8_t *pucQueueStorageBuffer,
                                 StaticQueue_t *pxQueueBuffer)
{
    s_queue_create_calls++;
    if (s_fail_queue_create || uxQueueLength == 0U || uxItemSize == 0U ||
        pucQueueStorageBuffer == NULL || pxQueueBuffer == NULL) {
        return NULL;
    }
    memset(&s_mock_queue, 0, sizeof(s_mock_queue));
    s_mock_queue.active = true;
    s_mock_queue.storage = pucQueueStorageBuffer;
    s_mock_queue.capacity = (size_t)uxQueueLength;
    s_mock_queue.item_size = (size_t)uxItemSize;
    return (QueueHandle_t)&s_mock_queue;
}

BaseType_t xQueueSend(QueueHandle_t xQueue, const void *pvItemToQueue, TickType_t xTicksToWait)
{
    s_queue_send_calls++;
    s_queue_send_last_ticks = xTicksToWait;
    mock_fifo_queue_t *q = (mock_fifo_queue_t *)xQueue;
    if (q == NULL || !q->active || pvItemToQueue == NULL || q->count >= q->capacity) {
        return pdFALSE;
    }
    memcpy(q->storage + (q->tail * q->item_size), pvItemToQueue, q->item_size);
    q->tail = (q->tail + 1U) % q->capacity;
    q->count++;
    return pdTRUE;
}

BaseType_t xQueueReceive(QueueHandle_t xQueue, void *pvBuffer, TickType_t xTicksToWait)
{
    (void)xTicksToWait;
    mock_fifo_queue_t *q = (mock_fifo_queue_t *)xQueue;
    if (q == NULL || !q->active || pvBuffer == NULL) {
        return pdFALSE;
    }
    if (q->count == 0U) {
        if (s_in_worker_task) {
            longjmp(s_worker_yield_env, 1);
        }
        return pdFALSE;
    }
    memcpy(pvBuffer, q->storage + (q->head * q->item_size), q->item_size);
    q->head = (q->head + 1U) % q->capacity;
    q->count--;
    return pdTRUE;
}

TaskHandle_t xTaskCreateStatic(TaskFunction_t pxTaskCode,
                               const char *pcName,
                               uint32_t ulStackDepth,
                               void *pvParameters,
                               UBaseType_t uxPriority,
                               StackType_t *puxStackBuffer,
                               StaticTask_t *pxTaskBuffer)
{
    (void)pcName;
    (void)uxPriority;
    s_task_create_calls++;
    s_task_create_last_stack_bytes = ulStackDepth;
    if (s_fail_task_create || pxTaskCode == NULL || puxStackBuffer == NULL || pxTaskBuffer == NULL) {
        return NULL;
    }
    s_worker_task_fn = pxTaskCode;
    s_worker_task_arg = pvParameters;
    return (TaskHandle_t)&s_mock_task_token;
}

/* =========================================================================
 * Host Mocks for gateway_downlink.c and gateway_liveness.c Dependencies
 * ========================================================================= */

static uint32_t s_call_seq = 0U;

static uint32_t s_airtime_check_calls = 0U;
static uint32_t s_airtime_check_order = 0U;
static uint32_t s_airtime_check_last_toa_ms = 0U;
static bool     s_airtime_check_in_worker = false;
static esp_err_t s_airtime_check_return_code = ESP_OK;

static uint32_t s_airtime_record_calls = 0U;
static uint32_t s_airtime_record_order = 0U;
static uint32_t s_airtime_record_last_toa_ms = 0U;
static bool     s_airtime_record_in_worker = false;
static esp_err_t s_airtime_record_return_code = ESP_OK;

static uint32_t s_tx_calls = 0U;
static uint32_t s_tx_order = 0U;
static const uint8_t *s_tx_last_ptr = NULL;
static uint8_t s_tx_last_payload[16];
static uint8_t s_tx_last_len = 0U;
static TickType_t s_tx_last_timeout = 0U;
static bool     s_tx_in_worker = false;
static esp_err_t s_tx_return_code = ESP_OK;

static uint32_t s_rx_cont_calls = 0U;
static uint32_t s_rx_cont_order = 0U;
static bool     s_rx_cont_in_worker = false;
static esp_err_t s_rx_cont_return_code = ESP_OK;
static uint32_t s_rx_cont_fail_count = 0U;
static esp_err_t s_rx_cont_fail_err = ESP_FAIL;

static uint32_t s_reinit_calls = 0U;
static uint32_t s_reinit_order = 0U;
static bool     s_reinit_in_worker = false;
static esp_err_t s_reinit_return_code = ESP_OK;

static uint32_t s_delay_calls = 0U;
static TickType_t s_delay_last_ticks = 0U;
static bool     s_delay_in_worker = false;

static gateway_downlink_test_mode_cb_t s_registered_test_mode_cb = NULL;
static uint32_t s_register_test_mode_calls = 0U;

static bool     s_transport_connected = true;
static uint32_t s_hb_publish_calls = 0U;
static gateway_heartbeat_pkt_t s_hb_last_pkt;
static size_t   s_hb_last_len = 0U;

static void reset_mocks(void)
{
    gateway_downlink_test_reset();
    TEST_CHECK(gateway_liveness_init() == ESP_OK);

    memset(&s_mock_queue, 0, sizeof(s_mock_queue));
    s_worker_task_fn = NULL;
    s_worker_task_arg = NULL;
    s_in_worker_task = false;
    s_fail_queue_create = false;
    s_fail_task_create = false;
    s_queue_create_calls = 0U;
    s_task_create_calls = 0U;
    s_task_create_last_stack_bytes = 0U;
    s_queue_send_calls = 0U;
    s_queue_send_last_ticks = 0U;

    s_call_seq = 0U;

    s_airtime_check_calls = 0U;
    s_airtime_check_order = 0U;
    s_airtime_check_last_toa_ms = 0U;
    s_airtime_check_in_worker = false;
    s_airtime_check_return_code = ESP_OK;

    s_airtime_record_calls = 0U;
    s_airtime_record_order = 0U;
    s_airtime_record_last_toa_ms = 0U;
    s_airtime_record_in_worker = false;
    s_airtime_record_return_code = ESP_OK;

    s_tx_calls = 0U;
    s_tx_order = 0U;
    s_tx_last_ptr = NULL;
    memset(s_tx_last_payload, 0, sizeof(s_tx_last_payload));
    s_tx_last_len = 0U;
    s_tx_last_timeout = 0U;
    s_tx_in_worker = false;
    s_tx_return_code = ESP_OK;

    s_rx_cont_calls = 0U;
    s_rx_cont_order = 0U;
    s_rx_cont_in_worker = false;
    s_rx_cont_return_code = ESP_OK;
    s_rx_cont_fail_count = 0U;
    s_rx_cont_fail_err = ESP_FAIL;

    s_reinit_calls = 0U;
    s_reinit_order = 0U;
    s_reinit_in_worker = false;
    s_reinit_return_code = ESP_OK;

    s_delay_calls = 0U;
    s_delay_last_ticks = 0U;
    s_delay_in_worker = false;

    s_registered_test_mode_cb = NULL;
    s_register_test_mode_calls = 0U;

    s_transport_connected = true;
    s_hb_publish_calls = 0U;
    memset(&s_hb_last_pkt, 0, sizeof(s_hb_last_pkt));
    s_hb_last_len = 0U;
}

static void init_downlink_worker_ok(void)
{
    esp_err_t err = gateway_downlink_init(NULL);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_queue_create_calls == 1U);
    TEST_CHECK(s_task_create_calls == 1U);
    TEST_CHECK(s_task_create_last_stack_bytes == 8192U);
    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 0U);
}

esp_err_t airtime_policy_check(uint32_t packet_toa_ms)
{
    s_airtime_check_calls++;
    s_airtime_check_order = ++s_call_seq;
    s_airtime_check_last_toa_ms = packet_toa_ms;
    s_airtime_check_in_worker = s_in_worker_task;
    return s_airtime_check_return_code;
}

esp_err_t airtime_policy_record_tx(uint32_t packet_toa_ms)
{
    s_airtime_record_calls++;
    s_airtime_record_order = ++s_call_seq;
    s_airtime_record_last_toa_ms = packet_toa_ms;
    s_airtime_record_in_worker = s_in_worker_task;
    return s_airtime_record_return_code;
}

int64_t esp_timer_get_time(void)
{
    return 42000000LL;
}

esp_err_t esp_timer_create(const esp_timer_create_args_t *create_args, esp_timer_handle_t *out_handle)
{
    (void)create_args;
    if (out_handle != NULL) {
        *out_handle = NULL;
    }
    return ESP_OK;
}

esp_err_t esp_timer_start_periodic(esp_timer_handle_t timer, uint64_t period)
{
    (void)timer;
    (void)period;
    return ESP_OK;
}

uint32_t esp_get_free_heap_size(void)
{
    return 123456U;
}

void vTaskDelay(TickType_t ticks_to_delay)
{
    s_delay_calls++;
    s_delay_last_ticks = ticks_to_delay;
    s_delay_in_worker = s_in_worker_task;
}

esp_err_t sx1276_tx(const uint8_t *payload, uint8_t length, TickType_t timeout_ticks)
{
    s_tx_calls++;
    s_tx_order = ++s_call_seq;
    s_tx_last_ptr = payload;
    s_tx_last_len = length;
    s_tx_last_timeout = timeout_ticks;
    s_tx_in_worker = s_in_worker_task;
    if (payload != NULL && length <= sizeof(s_tx_last_payload)) {
        memcpy(s_tx_last_payload, payload, length);
    }
    return s_tx_return_code;
}

esp_err_t sx1276_start_rx_continuous(void)
{
    s_rx_cont_calls++;
    s_rx_cont_order = ++s_call_seq;
    s_rx_cont_in_worker = s_in_worker_task;
    if (s_rx_cont_fail_count > 0U) {
        s_rx_cont_fail_count--;
        return s_rx_cont_fail_err;
    }
    return s_rx_cont_return_code;
}

esp_err_t sx1276_reinit_after_wake(void)
{
    s_reinit_calls++;
    s_reinit_order = ++s_call_seq;
    s_reinit_in_worker = s_in_worker_task;
    return s_reinit_return_code;
}

bool gateway_transport_is_connected(void)
{
    return s_transport_connected;
}

int8_t gateway_transport_get_wifi_rssi(void)
{
    return (int8_t)-55;
}

esp_err_t gateway_transport_publish_heartbeat(const uint8_t *payload, size_t len)
{
    s_hb_publish_calls++;
    s_hb_last_len = len;
    if (payload != NULL && len == sizeof(gateway_heartbeat_pkt_t)) {
        memcpy(&s_hb_last_pkt, payload, sizeof(gateway_heartbeat_pkt_t));
    }
    return ESP_OK;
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
 * Unit Test Scenarios (14)
 * ========================================================================= */

static void test_register_callbacks_registers_test_mode(void)
{
    printf("  Testing gateway_downlink_register_callbacks() registers gateway_downlink_test_mode_callback...\n");
    reset_mocks();

    gateway_downlink_register_callbacks();
    TEST_CHECK(s_register_test_mode_calls == 1U);
    TEST_CHECK(s_registered_test_mode_cb == &gateway_downlink_test_mode_callback);

    printf("  [PASS] test_register_callbacks_registers_test_mode\n");
}

static void test_init_failures_fail_closed(void)
{
    printf("  Testing gateway_downlink_init() fail-closed on queue/task creation failure...\n");
    const uint8_t payload[1] = {(uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE};

    /* 1. xQueueCreateStatic fails -> ESP_ERR_NO_MEM, task not created, callback drops fail-closed */
    reset_mocks();
    s_fail_queue_create = true;
    TEST_CHECK(gateway_downlink_init(NULL) == ESP_ERR_NO_MEM);
    TEST_CHECK(s_queue_create_calls == 1U);
    TEST_CHECK(s_task_create_calls == 0U);
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 1U);
    TEST_CHECK(s_tx_calls == 0U);

    /* 2. xTaskCreateStatic fails -> ESP_ERR_NO_MEM, worker stays unready, callback drops fail-closed */
    reset_mocks();
    s_fail_task_create = true;
    TEST_CHECK(gateway_downlink_init(NULL) == ESP_ERR_NO_MEM);
    TEST_CHECK(s_queue_create_calls == 1U);
    TEST_CHECK(s_task_create_calls == 1U);
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 1U);
    TEST_CHECK(s_queue_send_calls == 0U);
    TEST_CHECK(s_tx_calls == 0U);

    /* 3. Subsequent retry with working creation succeeds, preserves prior drop count, and idempotent re-init returns ESP_OK */
    s_fail_task_create = false;
    TEST_CHECK(gateway_downlink_init(NULL) == ESP_OK);
    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 1U);
    TEST_CHECK(gateway_downlink_init(NULL) == ESP_OK);
    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 1U);
    TEST_CHECK(s_queue_create_calls == 2U);
    TEST_CHECK(s_task_create_calls == 2U);
    TEST_CHECK(s_task_create_last_stack_bytes == 8192U);

    printf("  [PASS] test_init_failures_fail_closed\n");
}

static void test_uninitialized_callback_drops_fail_closed(void)
{
    printf("  Testing uninitialized callback drops fail-closed without radio calls and preserves count across init...\n");
    reset_mocks();

    const uint8_t payload[1] = {(uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    gateway_downlink_test_mode_callback(payload, sizeof(payload));

    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 2U);
    TEST_CHECK(s_queue_send_calls == 0U);
    TEST_CHECK(s_airtime_check_calls == 0U);
    TEST_CHECK(s_tx_calls == 0U);
    TEST_CHECK(s_rx_cont_calls == 0U);

    /* Successful init MUST preserve cumulative pre-init drops (MEM-006 / ERR-004). */
    TEST_CHECK(gateway_downlink_init(NULL) == ESP_OK);
    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 2U);

    printf("  [PASS] test_uninitialized_callback_drops_fail_closed\n");
}

static void test_invalid_payloads_rejected_fail_closed(void)
{
    printf("  Testing fail-closed rejection of invalid payloads before enqueue (drop counter stays 0)...\n");
    reset_mocks();
    init_downlink_worker_ok();

    const uint8_t valid_byte[1] = {0x53U};
    const uint8_t two_bytes[2] = {0x53U, 0x00U};
    const uint8_t wrong_52[1] = {0x52U};
    const uint8_t wrong_00[1] = {0x00U};
    const uint8_t wrong_ff[1] = {0xFFU};

    gateway_downlink_test_mode_callback(NULL, 1U);
    gateway_downlink_test_mode_callback(NULL, 0U);
    gateway_downlink_test_mode_callback(valid_byte, 0U);
    gateway_downlink_test_mode_callback(two_bytes, sizeof(two_bytes));
    gateway_downlink_test_mode_callback(wrong_52, sizeof(wrong_52));
    gateway_downlink_test_mode_callback(wrong_00, sizeof(wrong_00));
    gateway_downlink_test_mode_callback(wrong_ff, sizeof(wrong_ff));

    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 0U);
    TEST_CHECK(s_queue_send_calls == 0U);
    TEST_CHECK(s_mock_queue.count == 0U);

    drain_worker_task();
    TEST_CHECK(s_airtime_check_calls == 0U);
    TEST_CHECK(s_tx_calls == 0U);
    TEST_CHECK(s_airtime_record_calls == 0U);
    TEST_CHECK(s_rx_cont_calls == 0U);

    printf("  [PASS] test_invalid_payloads_rejected_fail_closed\n");
}

static void test_nonblocking_enqueue_and_bounded_queue_overflow_drops(void)
{
    printf("  Testing non-blocking enqueue (timeout 0) and bounded queue overflow drop accounting...\n");
    reset_mocks();
    init_downlink_worker_ok();

    const uint8_t payload[1] = {(uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE};

    /* Enqueue GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN + 2 triggers before worker drains */
    for (uint32_t i = 0U; i < GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN + 2U; i++) {
        gateway_downlink_test_mode_callback(payload, sizeof(payload));
        TEST_CHECK(s_queue_send_last_ticks == (TickType_t)0U);
    }

    /* Zero radio/airtime/delay/liveness side effects in callback context */
    TEST_CHECK(s_airtime_check_calls == 0U);
    TEST_CHECK(s_tx_calls == 0U);
    TEST_CHECK(s_rx_cont_calls == 0U);
    TEST_CHECK(s_delay_calls == 0U);
    TEST_CHECK(s_hb_publish_calls == 0U);

    /* Bounded queue holds capacity items; 2 overflow triggers dropped */
    TEST_CHECK(s_mock_queue.count == GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN);
    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 2U);

    /* Worker drains all queued items */
    drain_worker_task();
    TEST_CHECK(s_mock_queue.count == 0U);
    TEST_CHECK(s_tx_calls == GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN);
    TEST_CHECK(s_airtime_check_calls == GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN);
    TEST_CHECK(s_airtime_record_calls == GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN);
    TEST_CHECK(s_rx_cont_calls == GATEWAY_DOWNLINK_TEST_MODE_QUEUE_LEN);
    TEST_CHECK(gateway_downlink_get_test_mode_dropped_count() == 2U);

    printf("  [PASS] test_nonblocking_enqueue_and_bounded_queue_overflow_drops\n");
}

static void test_valid_down_test_mode_worker_tx_then_rx(void)
{
    printf("  Testing valid [0x53] worker execution: airtime -> TX (static buf) -> record -> Continuous RX...\n");
    reset_mocks();
    init_downlink_worker_ok();

    const uint8_t payload[1] = {(uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE};
    gateway_downlink_test_mode_callback(payload, LORA_MAC_V2_LEN_DOWN_TEST_MODE);
    TEST_CHECK(s_queue_send_calls == 1U);
    TEST_CHECK(s_queue_send_last_ticks == (TickType_t)0U);
    TEST_CHECK(s_tx_calls == 0U);

    drain_worker_task();

    TEST_CHECK(s_airtime_check_calls == 1U);
    TEST_CHECK(s_airtime_check_in_worker);
    TEST_CHECK(s_airtime_check_last_toa_ms == 52U);
    TEST_CHECK(s_tx_calls == 1U);
    TEST_CHECK(s_tx_in_worker);
    TEST_CHECK(s_tx_last_ptr != NULL && s_tx_last_ptr != payload);
    TEST_CHECK(s_tx_last_len == 1U);
    TEST_CHECK(s_tx_last_payload[0] == 0x53U);
    TEST_CHECK(s_tx_last_timeout == (TickType_t)300U);
    TEST_CHECK(s_airtime_record_calls == 1U);
    TEST_CHECK(s_airtime_record_in_worker);
    TEST_CHECK(s_airtime_record_last_toa_ms == s_airtime_check_last_toa_ms);
    TEST_CHECK(s_rx_cont_calls == 1U);
    TEST_CHECK(s_rx_cont_in_worker);
    TEST_CHECK(s_reinit_calls == 0U);
    TEST_CHECK(s_delay_calls == 0U);
    TEST_CHECK(gateway_liveness_is_radio_ok());
    TEST_CHECK(s_hb_publish_calls == 0U);

    TEST_CHECK(s_airtime_check_order == 1U);
    TEST_CHECK(s_tx_order == 2U);
    TEST_CHECK(s_airtime_record_order == 3U);
    TEST_CHECK(s_rx_cont_order == 4U);

    printf("  [PASS] test_valid_down_test_mode_worker_tx_then_rx\n");
}

static void test_airtime_denied_blocks_tx_fail_closed(void)
{
    printf("  Testing airtime_policy_check denial blocks RF TX fail-closed (RAD-006)...\n");
    reset_mocks();
    init_downlink_worker_ok();
    s_airtime_check_return_code = ESP_ERR_INVALID_STATE;

    const uint8_t payload[1] = {(uint8_t)LORA_MAC_V2_TYPE_DOWN_TEST_MODE};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_airtime_check_calls == 1U);
    TEST_CHECK(s_airtime_check_last_toa_ms == 52U);
    TEST_CHECK(s_tx_calls == 0U);
    TEST_CHECK(s_airtime_record_calls == 0U);
    TEST_CHECK(s_rx_cont_calls == 0U);
    TEST_CHECK(s_reinit_calls == 0U);
    TEST_CHECK(gateway_liveness_is_radio_ok());

    printf("  [PASS] test_airtime_denied_blocks_tx_fail_closed\n");
}

static void test_tx_timeout_conservatively_records_airtime_and_restores_rx(void)
{
    printf("  Testing TX ESP_ERR_TIMEOUT conservatively records airtime (RAD-006) and restores Continuous RX...\n");
    reset_mocks();
    init_downlink_worker_ok();
    s_tx_return_code = ESP_ERR_TIMEOUT;

    const uint8_t payload[1] = {0x53U};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_airtime_check_calls == 1U);
    TEST_CHECK(s_airtime_check_last_toa_ms == 52U);
    TEST_CHECK(s_tx_calls == 1U);
    TEST_CHECK(s_tx_last_len == 1U);
    TEST_CHECK(s_tx_last_payload[0] == 0x53U);
    TEST_CHECK(s_airtime_record_calls == 1U);
    TEST_CHECK(s_airtime_record_last_toa_ms == 52U);
    TEST_CHECK(s_rx_cont_calls == 1U);
    TEST_CHECK(s_reinit_calls == 0U);
    TEST_CHECK(gateway_liveness_is_radio_ok());
    TEST_CHECK(s_airtime_check_order < s_tx_order);
    TEST_CHECK(s_tx_order < s_airtime_record_order);
    TEST_CHECK(s_airtime_record_order < s_rx_cont_order);

    printf("  [PASS] test_tx_timeout_conservatively_records_airtime_and_restores_rx\n");
}

static void test_tx_uncertain_spi_failure_conservatively_records_airtime_and_restores_rx(void)
{
    printf("  Testing TX ESP_FAIL (uncertain SPI/TxDone-clear fault) conservatively records airtime (RAD-006) and restores Continuous RX...\n");
    reset_mocks();
    init_downlink_worker_ok();
    s_tx_return_code = ESP_FAIL;

    const uint8_t payload[1] = {0x53U};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_airtime_check_calls == 1U);
    TEST_CHECK(s_airtime_check_last_toa_ms == 52U);
    TEST_CHECK(s_tx_calls == 1U);
    TEST_CHECK(s_tx_last_len == 1U);
    TEST_CHECK(s_tx_last_payload[0] == 0x53U);
    TEST_CHECK(s_airtime_record_calls == 1U);
    TEST_CHECK(s_airtime_record_last_toa_ms == 52U);
    TEST_CHECK(s_rx_cont_calls == 1U);
    TEST_CHECK(s_reinit_calls == 0U);
    TEST_CHECK(gateway_liveness_is_radio_ok());
    TEST_CHECK(s_airtime_check_order < s_tx_order);
    TEST_CHECK(s_tx_order < s_airtime_record_order);
    TEST_CHECK(s_airtime_record_order < s_rx_cont_order);

    printf("  [PASS] test_tx_uncertain_spi_failure_conservatively_records_airtime_and_restores_rx\n");
}

static void test_tx_pre_emission_errors_skip_airtime_record_and_restore_rx(void)
{
    printf("  Testing pre-emission TX errors skip airtime_policy_record_tx() and restore Continuous RX...\n");

    const esp_err_t pre_emission_errors[3] = {
        ESP_ERR_INVALID_ARG,
        ESP_ERR_INVALID_STATE,
        ESP_ERR_NOT_SUPPORTED,
    };
    const uint8_t payload[1] = {0x53U};

    for (size_t i = 0U; i < 3U; i++) {
        reset_mocks();
        init_downlink_worker_ok();
        s_tx_return_code = pre_emission_errors[i];

        gateway_downlink_test_mode_callback(payload, sizeof(payload));
        drain_worker_task();

        TEST_CHECK(s_airtime_check_calls == 1U);
        TEST_CHECK(s_tx_calls == 1U);
        TEST_CHECK(s_airtime_record_calls == 0U);
        TEST_CHECK(s_rx_cont_calls == 1U);
        TEST_CHECK(s_reinit_calls == 0U);
        TEST_CHECK(gateway_liveness_is_radio_ok());
        TEST_CHECK(s_airtime_check_order < s_tx_order);
        TEST_CHECK(s_tx_order < s_rx_cont_order);
    }

    printf("  [PASS] test_tx_pre_emission_errors_skip_airtime_record_and_restore_rx\n");
}

static void test_record_tx_failure_still_restores_rx(void)
{
    printf("  Testing airtime_policy_record_tx failure still restores Continuous RX...\n");
    reset_mocks();
    init_downlink_worker_ok();
    s_airtime_record_return_code = ESP_ERR_INVALID_ARG;

    const uint8_t payload[1] = {0x53U};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_airtime_check_calls == 1U);
    TEST_CHECK(s_tx_calls == 1U);
    TEST_CHECK(s_airtime_record_calls == 1U);
    TEST_CHECK(s_rx_cont_calls == 1U);
    TEST_CHECK(s_reinit_calls == 0U);
    TEST_CHECK(s_delay_calls == 0U);
    TEST_CHECK(gateway_liveness_is_radio_ok());
    TEST_CHECK(s_airtime_check_order < s_tx_order);
    TEST_CHECK(s_tx_order < s_airtime_record_order);
    TEST_CHECK(s_tx_order < s_rx_cont_order);

    printf("  [PASS] test_record_tx_failure_still_restores_rx\n");
}

static void test_rx_restore_transient_failure_recovers_without_reinit(void)
{
    printf("  Testing transient Continuous RX restore failures (fail 2, succeed 3rd) recover without reinit...\n");
    reset_mocks();
    init_downlink_worker_ok();
    s_rx_cont_fail_count = 2U;
    s_rx_cont_fail_err = ESP_ERR_TIMEOUT;
    s_rx_cont_return_code = ESP_OK;

    const uint8_t payload[1] = {0x53U};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_tx_calls == 1U);
    TEST_CHECK(s_rx_cont_calls == 3U);
    TEST_CHECK(s_delay_calls == 2U);
    TEST_CHECK(s_delay_in_worker);
    TEST_CHECK(s_delay_last_ticks == (TickType_t)20U);
    TEST_CHECK(s_reinit_calls == 0U);
    TEST_CHECK(gateway_liveness_is_radio_ok());
    TEST_CHECK(s_tx_order < s_rx_cont_order);

    printf("  [PASS] test_rx_restore_transient_failure_recovers_without_reinit\n");
}

static void test_rx_restore_exhaustion_escalates_reinit_and_clears_prior_fault(void)
{
    printf("  Testing soft RX exhaustion escalates to sx1276_reinit_after_wake(), recovers, and clears prior fault...\n");
    reset_mocks();
    init_downlink_worker_ok();

    /* Pre-assert a prior fault to verify recovery publishes lora_ok=1 heartbeat (flags == 0x03). */
    gateway_liveness_set_radio_fault(true);
    TEST_CHECK(!gateway_liveness_is_radio_ok());
    TEST_CHECK(s_hb_publish_calls == 1U);
    TEST_CHECK(s_hb_last_pkt.flags == 0x02U);
    s_hb_publish_calls = 0U;
    memset(&s_hb_last_pkt, 0, sizeof(s_hb_last_pkt));

    /* Fail all 3 soft retries, then succeed on post-reinit sx1276_start_rx_continuous(). */
    s_rx_cont_fail_count = 3U;
    s_rx_cont_fail_err = ESP_FAIL;
    s_rx_cont_return_code = ESP_OK;
    s_reinit_return_code = ESP_OK;

    const uint8_t payload[1] = {0x53U};
    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_tx_calls == 1U);
    TEST_CHECK(s_delay_calls == 2U);
    TEST_CHECK(s_reinit_calls == 1U);
    TEST_CHECK(s_reinit_in_worker);
    TEST_CHECK(s_rx_cont_calls == 4U); /* 3 soft retries + 1 post-reinit */
    TEST_CHECK(s_tx_order < s_reinit_order);
    TEST_CHECK(s_reinit_order < s_rx_cont_order);

    TEST_CHECK(gateway_liveness_is_radio_ok());
    TEST_CHECK(s_hb_publish_calls == 1U);
    TEST_CHECK(s_hb_last_len == sizeof(gateway_heartbeat_pkt_t));
    TEST_CHECK(s_hb_last_pkt.type == HEARTBEAT_TYPE_GATEWAY);
    TEST_CHECK(s_hb_last_pkt.flags == 0x03U);

    printf("  [PASS] test_rx_restore_exhaustion_escalates_reinit_and_clears_prior_fault\n");
}

static void test_rx_restore_persistent_failure_propagates_radio_fault_and_heartbeat(void)
{
    printf("  Testing persistent failure after escalation asserts radio fault (lora_ok=0) and publishes heartbeat...\n");
    const uint8_t payload[1] = {0x53U};

    /* 1. Reinit itself fails while transport is connected -> fault asserted, immediate heartbeat flags == 0x02 */
    reset_mocks();
    init_downlink_worker_ok();
    s_transport_connected = true;
    s_rx_cont_return_code = ESP_ERR_TIMEOUT;
    s_reinit_return_code = ESP_FAIL;

    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_tx_calls == 1U);
    TEST_CHECK(s_rx_cont_calls == 3U); /* post-reinit RX skipped because reinit failed */
    TEST_CHECK(s_delay_calls == 2U);
    TEST_CHECK(s_reinit_calls == 1U);
    TEST_CHECK(!gateway_liveness_is_radio_ok());
    TEST_CHECK(s_hb_publish_calls == 1U);
    TEST_CHECK(s_hb_last_len == sizeof(gateway_heartbeat_pkt_t));
    TEST_CHECK(s_hb_last_pkt.type == HEARTBEAT_TYPE_GATEWAY);
    TEST_CHECK(s_hb_last_pkt.flags == 0x02U); /* bit 0 (lora_ok) = 0, bit 1 (is_active) = 1 */

    /* 2. Reinit succeeds, post-reinit RX fails while transport is connected -> fault asserted, flags == 0x02 */
    reset_mocks();
    init_downlink_worker_ok();
    s_transport_connected = true;
    s_rx_cont_return_code = ESP_FAIL;
    s_reinit_return_code = ESP_OK;

    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_tx_calls == 1U);
    TEST_CHECK(s_rx_cont_calls == 4U); /* 3 soft retries + 1 post-reinit failure */
    TEST_CHECK(s_delay_calls == 2U);
    TEST_CHECK(s_reinit_calls == 1U);
    TEST_CHECK(!gateway_liveness_is_radio_ok());
    TEST_CHECK(s_hb_publish_calls == 1U);
    TEST_CHECK(s_hb_last_len == sizeof(gateway_heartbeat_pkt_t));
    TEST_CHECK(s_hb_last_pkt.flags == 0x02U);

    /* 3. Persistent failure while transport is disconnected -> fault latched, no publish until reconnect */
    reset_mocks();
    init_downlink_worker_ok();
    s_transport_connected = false;
    s_rx_cont_return_code = ESP_FAIL;
    s_reinit_return_code = ESP_FAIL;

    gateway_downlink_test_mode_callback(payload, sizeof(payload));
    drain_worker_task();

    TEST_CHECK(s_reinit_calls == 1U);
    TEST_CHECK(!gateway_liveness_is_radio_ok());
    TEST_CHECK(s_hb_publish_calls == 0U);

    /* When transport reconnects, immediate heartbeat reports latched lora_ok=0 (flags == 0x02) */
    s_transport_connected = true;
    gateway_liveness_on_transport_connection_status(true);
    TEST_CHECK(s_hb_publish_calls == 1U);
    TEST_CHECK(s_hb_last_pkt.flags == 0x02U);

    printf("  [PASS] test_rx_restore_persistent_failure_propagates_radio_fault_and_heartbeat\n");
}

int main(void)
{
    printf("Running Gateway Downlink Unit Tests (DOWN_TEST_MODE 0x53 + Hardening)...\n");

    test_register_callbacks_registers_test_mode();
    test_init_failures_fail_closed();
    test_uninitialized_callback_drops_fail_closed();
    test_invalid_payloads_rejected_fail_closed();
    test_nonblocking_enqueue_and_bounded_queue_overflow_drops();
    test_valid_down_test_mode_worker_tx_then_rx();
    test_airtime_denied_blocks_tx_fail_closed();
    test_tx_timeout_conservatively_records_airtime_and_restores_rx();
    test_tx_uncertain_spi_failure_conservatively_records_airtime_and_restores_rx();
    test_tx_pre_emission_errors_skip_airtime_record_and_restore_rx();
    test_record_tx_failure_still_restores_rx();
    test_rx_restore_transient_failure_recovers_without_reinit();
    test_rx_restore_exhaustion_escalates_reinit_and_clears_prior_fault();
    test_rx_restore_persistent_failure_propagates_radio_fault_and_heartbeat();

    printf("ALL Gateway Downlink Unit Tests PASSED successfully.\n");
    return 0;
}
