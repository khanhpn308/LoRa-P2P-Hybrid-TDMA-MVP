/*
 * Host unit tests for firmware/components/sx1276_driver/src/sx1276_owner.c.
 *
 * Authority: Issue #501, ADR-0004 (Pure CAD / CSMA-CA + Gateway Continuous RX),
 *            C Coding Standard v2 (CPL-008, ERR-001, ERR-005, RAD-002, RAD-004,
 *            RTOS-001, QA-004).
 *
 * Links directly against the real sx1276_owner.c translation unit with
 * deterministic single-threaded FreeRTOS/HAL mocks (zero #ifdefs in owner).
 */

#include "sx1276_owner.h"
#include "sx1276_driver.h"
#include "sx1276_hal.h"
#include "sx1276_config.h"
#include "esp_timer.h"

#include <setjmp.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

#define MOCK_NOTIFY_BIT_DIO0 (1UL << 0)
#define MOCK_NOTIFY_BIT_CMD  (1UL << 1)
#define MOCK_SCRIPTED_WAIT_MAX (8U)

typedef struct {
    uint32_t   bits;
    TickType_t tick_advance;
} mock_scripted_wait_t;

typedef struct {
    bool                 is_cmd_queue;
    bool                 occupied;
    size_t               item_size;
    sx1276_owner_cmd_t   cmd_slot;
    sx1276_rx_frame_t   *rx_slots[CONFIG_SX1276_RX_BUFFER_POOL_SIZE];
    size_t               rx_head;
    size_t               rx_tail;
    size_t               rx_count;
} mock_queue_t;

static mock_queue_t   s_mock_cmd_queue;
static mock_queue_t   s_mock_rx_queue;

static int            s_owner_task_token = 1;
static int            s_caller_task_token = 2;

static TaskFunction_t s_owner_task_fn = NULL;
static void          *s_owner_task_arg = NULL;
static bool           s_in_owner_task = false;
static jmp_buf        s_owner_yield_env;

static uint32_t       s_owner_notify_bits = 0U;
static bool           s_owner_notify_pending = false;
static uint32_t       s_caller_notify_count = 0U;
static uint32_t       s_owner_blocking_notify_wait_count = 0U;
static TickType_t     s_last_blocking_notify_wait_ticks = 0U;
static TickType_t     s_cmd_queue_max_wait_ticks = 0U;
static uint32_t       s_cmd_queue_receive_calls = 0U;
static TickType_t     s_mock_tick_count = 0U;
static bool           s_drive_owner_on_dio0_isr = false;
static mock_scripted_wait_t s_scripted_wait_events[MOCK_SCRIPTED_WAIT_MAX];
static size_t         s_scripted_wait_count = 0U;
static size_t         s_scripted_wait_index = 0U;
static uint32_t       s_queue_create_calls = 0U;
static uint32_t       s_task_create_calls = 0U;

static void mock_scripted_waits_clear(void)
{
    memset(s_scripted_wait_events, 0, sizeof(s_scripted_wait_events));
    s_scripted_wait_count = 0U;
    s_scripted_wait_index = 0U;
}

static void mock_scripted_waits_push(uint32_t bits, TickType_t tick_advance)
{
    TEST_CHECK(s_scripted_wait_count < MOCK_SCRIPTED_WAIT_MAX);
    s_scripted_wait_events[s_scripted_wait_count].bits = bits;
    s_scripted_wait_events[s_scripted_wait_count].tick_advance = tick_advance;
    s_scripted_wait_count++;
}

static void mock_rtos_reset(void)
{
    memset(&s_mock_cmd_queue, 0, sizeof(s_mock_cmd_queue));
    memset(&s_mock_rx_queue, 0, sizeof(s_mock_rx_queue));
    s_owner_task_fn = NULL;
    s_owner_task_arg = NULL;
    s_in_owner_task = false;
    s_owner_notify_bits = 0U;
    s_owner_notify_pending = false;
    s_caller_notify_count = 0U;
    s_owner_blocking_notify_wait_count = 0U;
    s_last_blocking_notify_wait_ticks = 0U;
    s_cmd_queue_max_wait_ticks = 0U;
    s_cmd_queue_receive_calls = 0U;
    s_mock_tick_count = 0U;
    s_drive_owner_on_dio0_isr = false;
    mock_scripted_waits_clear();
    s_queue_create_calls = 0U;
    s_task_create_calls = 0U;
}

static void drive_owner_task_once(void)
{
    if (s_owner_task_fn == NULL) {
        return;
    }
    s_in_owner_task = true;
    if (setjmp(s_owner_yield_env) == 0) {
        s_owner_task_fn(s_owner_task_arg);
    }
    s_in_owner_task = false;
}

QueueHandle_t xQueueCreate(UBaseType_t uxQueueLength, UBaseType_t uxItemSize)
{
    (void)uxQueueLength;
    s_queue_create_calls++;
    if (uxItemSize == sizeof(sx1276_owner_cmd_t)) {
        memset(&s_mock_cmd_queue, 0, sizeof(s_mock_cmd_queue));
        s_mock_cmd_queue.is_cmd_queue = true;
        s_mock_cmd_queue.item_size = (size_t)uxItemSize;
        return (QueueHandle_t)&s_mock_cmd_queue;
    }
    if (uxItemSize == sizeof(sx1276_rx_frame_t *)) {
        memset(&s_mock_rx_queue, 0, sizeof(s_mock_rx_queue));
        s_mock_rx_queue.is_cmd_queue = false;
        s_mock_rx_queue.item_size = (size_t)uxItemSize;
        return (QueueHandle_t)&s_mock_rx_queue;
    }
    return NULL;
}

void vQueueDelete(QueueHandle_t xQueue)
{
    mock_queue_t *q = (mock_queue_t *)xQueue;
    if (q != NULL) {
        q->occupied = false;
        q->rx_head = 0U;
        q->rx_tail = 0U;
        q->rx_count = 0U;
    }
}

BaseType_t xQueueSend(QueueHandle_t xQueue, const void *pvItemToQueue, TickType_t xTicksToWait)
{
    (void)xTicksToWait;
    mock_queue_t *q = (mock_queue_t *)xQueue;
    if (q == NULL || pvItemToQueue == NULL) {
        return pdFALSE;
    }
    if (q->is_cmd_queue) {
        if (q->occupied) {
            return pdFALSE;
        }
        memcpy(&q->cmd_slot, pvItemToQueue, sizeof(sx1276_owner_cmd_t));
        q->occupied = true;
        return pdTRUE;
    }
    if (q->rx_count >= CONFIG_SX1276_RX_BUFFER_POOL_SIZE) {
        return pdFALSE;
    }
    memcpy(&q->rx_slots[q->rx_tail], pvItemToQueue, sizeof(sx1276_rx_frame_t *));
    q->rx_tail = (q->rx_tail + 1U) % CONFIG_SX1276_RX_BUFFER_POOL_SIZE;
    q->rx_count++;
    return pdTRUE;
}

BaseType_t xQueueReceive(QueueHandle_t xQueue, void *pvBuffer, TickType_t xTicksToWait)
{
    mock_queue_t *q = (mock_queue_t *)xQueue;
    if (q == NULL || pvBuffer == NULL) {
        return pdFALSE;
    }
    if (q->is_cmd_queue) {
        s_cmd_queue_receive_calls++;
        if (xTicksToWait > s_cmd_queue_max_wait_ticks) {
            s_cmd_queue_max_wait_ticks = xTicksToWait;
        }
        if (!q->occupied) {
            return pdFALSE;
        }
        memcpy(pvBuffer, &q->cmd_slot, sizeof(sx1276_owner_cmd_t));
        q->occupied = false;
        return pdTRUE;
    }
    (void)xTicksToWait;
    if (q->rx_count == 0U) {
        return pdFALSE;
    }
    memcpy(pvBuffer, &q->rx_slots[q->rx_head], sizeof(sx1276_rx_frame_t *));
    q->rx_head = (q->rx_head + 1U) % CONFIG_SX1276_RX_BUFFER_POOL_SIZE;
    q->rx_count--;
    return pdTRUE;
}

BaseType_t xTaskCreatePinnedToCore(TaskFunction_t pvTaskCode,
                                   const char *pcName,
                                   uint32_t usStackDepth,
                                   void *pvParameters,
                                   UBaseType_t uxPriority,
                                   TaskHandle_t *pvCreatedTask,
                                   BaseType_t xCoreID)
{
    (void)pcName;
    (void)usStackDepth;
    (void)uxPriority;
    (void)xCoreID;
    s_task_create_calls++;
    if (pvTaskCode == NULL) {
        return pdFALSE;
    }
    s_owner_task_fn = pvTaskCode;
    s_owner_task_arg = pvParameters;
    if (pvCreatedTask != NULL) {
        *pvCreatedTask = (TaskHandle_t)&s_owner_task_token;
    }
    return pdPASS;
}

void vTaskDelete(TaskHandle_t xTaskToDelete)
{
    (void)xTaskToDelete;
    s_owner_task_fn = NULL;
    s_owner_task_arg = NULL;
}

TaskHandle_t xTaskGetCurrentTaskHandle(void)
{
    return s_in_owner_task ? (TaskHandle_t)&s_owner_task_token
                           : (TaskHandle_t)&s_caller_task_token;
}

TickType_t xTaskGetTickCount(void)
{
    return s_mock_tick_count;
}

BaseType_t xTaskNotifyGive(TaskHandle_t xTaskToNotify)
{
    if (xTaskToNotify == (TaskHandle_t)&s_owner_task_token) {
        s_owner_notify_pending = true;
    } else if (xTaskToNotify == (TaskHandle_t)&s_caller_task_token) {
        s_caller_notify_count++;
    }
    return pdPASS;
}

void vTaskNotifyGiveFromISR(TaskHandle_t xTaskToNotify, BaseType_t *pxHigherPriorityTaskWoken)
{
    if (xTaskToNotify == (TaskHandle_t)&s_owner_task_token) {
        s_owner_notify_pending = true;
    } else if (xTaskToNotify == (TaskHandle_t)&s_caller_task_token) {
        s_caller_notify_count++;
    }
    if (pxHigherPriorityTaskWoken != NULL) {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
}

uint32_t ulTaskNotifyTake(BaseType_t xClearCountOnExit, TickType_t xTicksToWait)
{
    (void)xTicksToWait;
    uint32_t *counter = &s_caller_notify_count;
    uint32_t previous = *counter;
    if (xClearCountOnExit == pdTRUE) {
        *counter = 0U;
    } else if (*counter > 0U) {
        (*counter)--;
    }
    return previous;
}

BaseType_t xTaskNotify(TaskHandle_t xTaskToNotify, uint32_t ulValue, eNotifyAction eAction)
{
    if (xTaskToNotify == (TaskHandle_t)&s_owner_task_token) {
        if (eAction == eSetBits) {
            s_owner_notify_bits |= ulValue;
        }
        s_owner_notify_pending = true;
        if (!s_in_owner_task && (ulValue & MOCK_NOTIFY_BIT_CMD) != 0U) {
            drive_owner_task_once();
        }
    }
    return pdPASS;
}

BaseType_t xTaskNotifyFromISR(TaskHandle_t xTaskToNotify,
                              uint32_t ulValue,
                              eNotifyAction eAction,
                              BaseType_t *pxHigherPriorityTaskWoken)
{
    if (xTaskToNotify == (TaskHandle_t)&s_owner_task_token) {
        if (eAction == eSetBits) {
            s_owner_notify_bits |= ulValue;
        }
        s_owner_notify_pending = true;
        if (pxHigherPriorityTaskWoken != NULL) {
            *pxHigherPriorityTaskWoken = pdTRUE;
        }
        if (!s_in_owner_task && s_drive_owner_on_dio0_isr) {
            drive_owner_task_once();
        }
    } else if (pxHigherPriorityTaskWoken != NULL) {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
    return pdPASS;
}

BaseType_t xTaskNotifyWait(uint32_t ulBitsToClearOnEntry,
                           uint32_t ulBitsToClearOnExit,
                           uint32_t *pulNotificationValue,
                           TickType_t xTicksToWait)
{
    if (!s_in_owner_task) {
        if (pulNotificationValue != NULL) {
            *pulNotificationValue = 0U;
        }
        return pdFALSE;
    }

    if (xTicksToWait == portMAX_DELAY) {
        if (!s_owner_notify_pending) {
            longjmp(s_owner_yield_env, 1);
        }
        if (pulNotificationValue != NULL) {
            *pulNotificationValue = s_owner_notify_bits;
        }
        s_owner_notify_bits &= ~ulBitsToClearOnExit;
        s_owner_notify_pending = false;
        return pdTRUE;
    }

    if (xTicksToWait > 0U) {
        s_owner_blocking_notify_wait_count++;
        s_last_blocking_notify_wait_ticks = xTicksToWait;
    }

    if (s_owner_notify_pending) {
        if (pulNotificationValue != NULL) {
            *pulNotificationValue = s_owner_notify_bits;
        }
        s_owner_notify_bits &= ~ulBitsToClearOnExit;
        s_owner_notify_pending = false;
        return pdTRUE;
    }

    s_owner_notify_bits &= ~ulBitsToClearOnEntry;

    if (xTicksToWait > 0U && s_scripted_wait_index < s_scripted_wait_count) {
        mock_scripted_wait_t ev = s_scripted_wait_events[s_scripted_wait_index++];
        s_mock_tick_count += ev.tick_advance;
        if (ev.bits != 0U) {
            s_owner_notify_bits |= ev.bits;
            if (pulNotificationValue != NULL) {
                *pulNotificationValue = s_owner_notify_bits;
            }
            s_owner_notify_bits &= ~ulBitsToClearOnExit;
            s_owner_notify_pending = false;
            return pdTRUE;
        }
        if (pulNotificationValue != NULL) {
            *pulNotificationValue = s_owner_notify_bits;
        }
        return pdFALSE;
    }

    if (pulNotificationValue != NULL) {
        *pulNotificationValue = s_owner_notify_bits;
    }
    return pdFALSE;
}

int64_t esp_timer_get_time(void)
{
    return 1000000LL;
}

/* =========================================================================
 * SX1276 Config & HAL Mocks with Ordered SPI Transaction Log + Fault Injection
 * ========================================================================= */

#define SPI_LOG_CAPACITY 64U
#define SPI_LOG_DATA_MAX 16U

typedef enum {
    SPI_OP_READ_REG = 0,
    SPI_OP_WRITE_REG,
    SPI_OP_BURST_READ,
    SPI_OP_BURST_WRITE,
    SPI_OP_RMW,
} spi_op_kind_t;

typedef struct {
    spi_op_kind_t kind;
    uint8_t       addr;
    uint8_t       val;
    uint8_t       mask;
    size_t        len;
    uint8_t       data[SPI_LOG_DATA_MAX];
    esp_err_t     result;
    bool          in_owner_task;
    uint32_t      seq;
} spi_log_entry_t;

typedef struct {
    bool          enabled;
    spi_op_kind_t match_kind;
    uint8_t       match_addr;
    bool          match_val_enabled;
    uint8_t       match_val;
    uint32_t      skip_matches;
    esp_err_t     return_err;
    bool          one_shot;
} spi_fault_t;

static spi_log_entry_t s_spi_log[SPI_LOG_CAPACITY];
static size_t          s_spi_log_count = 0U;
static spi_fault_t     s_spi_fault;
static uint8_t         s_mock_irq_flags = 0U;
static uint8_t         s_mock_hop_channel = 0U;
static uint8_t         s_mock_rx_nb_bytes = 0U;
static uint8_t         s_mock_pkt_snr = 0U;
static uint8_t         s_mock_pkt_rssi = 0U;
static uint8_t         s_mock_fifo_rx_curr_addr = 0U;
static uint8_t         s_mock_rx_fifo_data[CONFIG_SX1276_HOST_RX_BUFFER_SIZE];
static size_t          s_mock_rx_fifo_len = 0U;
static bool            s_simulate_txdone_on_tx_start = false;
static bool            s_latch_txdone_without_isr_on_tx_start = false;
static bool            s_simulate_caddone_on_cad_start = false;
static bool            s_simulate_cad_detected = false;

static uint32_t        s_hal_event_seq = 0U;
static uint32_t        s_hal_init_calls = 0U;
static uint32_t        s_hal_deinit_calls = 0U;
static uint32_t        s_hal_reset_calls = 0U;
static uint32_t        s_hal_reset_order = 0U;
static bool            s_hal_reset_in_owner_task = false;
static esp_err_t       s_hal_reset_return_code = ESP_OK;
static uint32_t        s_hal_verify_calls = 0U;
static uint32_t        s_hal_verify_order = 0U;
static bool            s_hal_verify_in_owner_task = false;
static esp_err_t       s_hal_verify_return_code = ESP_OK;

static void hal_lifecycle_reset(void)
{
    s_hal_event_seq = 0U;
    s_hal_init_calls = 0U;
    s_hal_deinit_calls = 0U;
    s_hal_reset_calls = 0U;
    s_hal_reset_order = 0U;
    s_hal_reset_in_owner_task = false;
    s_hal_reset_return_code = ESP_OK;
    s_hal_verify_calls = 0U;
    s_hal_verify_order = 0U;
    s_hal_verify_in_owner_task = false;
    s_hal_verify_return_code = ESP_OK;
}

static void spi_log_clear(void)
{
    memset(s_spi_log, 0, sizeof(s_spi_log));
    s_spi_log_count = 0U;
}

static void spi_fault_clear(void)
{
    memset(&s_spi_fault, 0, sizeof(s_spi_fault));
}

static void spi_fault_inject(spi_op_kind_t kind,
                             uint8_t addr,
                             bool match_val_enabled,
                             uint8_t val,
                             uint32_t skip_matches,
                             esp_err_t err)
{
    s_spi_fault.enabled = true;
    s_spi_fault.match_kind = kind;
    s_spi_fault.match_addr = addr;
    s_spi_fault.match_val_enabled = match_val_enabled;
    s_spi_fault.match_val = val;
    s_spi_fault.skip_matches = skip_matches;
    s_spi_fault.return_err = err;
    s_spi_fault.one_shot = true;
}

static esp_err_t spi_check_fault(spi_op_kind_t kind, uint8_t addr, uint8_t val)
{
    if (!s_spi_fault.enabled) {
        return ESP_OK;
    }
    if (s_spi_fault.match_kind != kind || s_spi_fault.match_addr != addr) {
        return ESP_OK;
    }
    if (s_spi_fault.match_val_enabled && s_spi_fault.match_val != val) {
        return ESP_OK;
    }
    if (s_spi_fault.skip_matches > 0U) {
        s_spi_fault.skip_matches--;
        return ESP_OK;
    }
    esp_err_t err = s_spi_fault.return_err;
    if (s_spi_fault.one_shot) {
        s_spi_fault.enabled = false;
    }
    return err;
}

static void spi_log_record(spi_op_kind_t kind,
                           uint8_t addr,
                           uint8_t val,
                           uint8_t mask,
                           const uint8_t *buf,
                           size_t len,
                           esp_err_t result)
{
    if (s_spi_log_count >= SPI_LOG_CAPACITY) {
        return;
    }
    spi_log_entry_t *entry = &s_spi_log[s_spi_log_count++];
    entry->kind = kind;
    entry->addr = addr;
    entry->val = val;
    entry->mask = mask;
    entry->len = len;
    entry->result = result;
    entry->in_owner_task = s_in_owner_task;
    entry->seq = ++s_hal_event_seq;
    if (buf != NULL && len > 0U) {
        size_t copy_len = (len < SPI_LOG_DATA_MAX) ? len : SPI_LOG_DATA_MAX;
        memcpy(entry->data, buf, copy_len);
    }
}

esp_err_t sx1276_register_plan_build(const sx1276_phy_config_t *conf,
                                     sx1276_register_plan_t *out_plan)
{
    if (conf == NULL || out_plan == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    memset(out_plan, 0, sizeof(*out_plan));
    out_plan->reg_op_mode = SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY;
    out_plan->reg_sync_word = conf->sync_word;
    return ESP_OK;
}

esp_err_t sx1276_channel_to_frequency(uint8_t channel_idx, uint32_t *out_freq_hz)
{
    if (out_freq_hz == NULL || channel_idx >= SX1276_VN920_CHANNEL_COUNT) {
        return ESP_ERR_INVALID_ARG;
    }
    *out_freq_hz = 920250000U + ((uint32_t)channel_idx * 250000U);
    return ESP_OK;
}

esp_err_t sx1276_get_default_hw_config(sx1276_hw_config_t *out_hw)
{
    if (out_hw == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    memset(out_hw, 0, sizeof(*out_hw));
    return ESP_OK;
}

esp_err_t sx1276_get_default_phy_config(sx1276_phy_config_t *out_phy)
{
    if (out_phy == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    memset(out_phy, 0, sizeof(*out_phy));
    out_phy->frequency_hz = 920250000U;
    out_phy->sf = SX1276_SF_7;
    out_phy->bw = SX1276_BW_125K;
    out_phy->cr = SX1276_CR_4_5;
    out_phy->preamble_len = 8U;
    out_phy->sync_word = 0x12U;
    return ESP_OK;
}

esp_err_t sx1276_hal_init(const sx1276_hw_config_t *hw, sx1276_dio0_isr_cb_t isr_cb, void *isr_arg)
{
    (void)hw;
    (void)isr_cb;
    (void)isr_arg;
    s_hal_init_calls++;
    return ESP_OK;
}

esp_err_t sx1276_hal_deinit(void)
{
    s_hal_deinit_calls++;
    return ESP_OK;
}

esp_err_t sx1276_hal_reset(void)
{
    s_hal_reset_calls++;
    s_hal_reset_order = ++s_hal_event_seq;
    s_hal_reset_in_owner_task = s_in_owner_task;
    return s_hal_reset_return_code;
}

esp_err_t sx1276_hal_verify_version(void)
{
    s_hal_verify_calls++;
    s_hal_verify_order = ++s_hal_event_seq;
    s_hal_verify_in_owner_task = s_in_owner_task;
    return s_hal_verify_return_code;
}

esp_err_t sx1276_hal_read_reg(uint8_t addr, uint8_t *out_val)
{
    if (out_val == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    esp_err_t err = spi_check_fault(SPI_OP_READ_REG, addr, 0U);
    uint8_t value = 0U;
    if (err == ESP_OK) {
        if (addr == SX1276_REG_MODEM_STAT) {
            value = 0x00U;
        } else if (addr == SX1276_REG_RSSI_VALUE) {
            value = 60U; /* -157 + 60 = -97 dBm */
        } else if (addr == SX1276_REG_IRQ_FLAGS) {
            value = s_mock_irq_flags;
        } else if (addr == SX1276_REG_HOP_CHANNEL) {
            value = s_mock_hop_channel;
        } else if (addr == SX1276_REG_RX_NB_BYTES) {
            value = s_mock_rx_nb_bytes;
        } else if (addr == SX1276_REG_PKT_SNR_VALUE) {
            value = s_mock_pkt_snr;
        } else if (addr == SX1276_REG_PKT_RSSI_VALUE) {
            value = s_mock_pkt_rssi;
        } else if (addr == SX1276_REG_FIFO_RX_CURRENT_ADDR) {
            value = s_mock_fifo_rx_curr_addr;
        }
        *out_val = value;
    }
    spi_log_record(SPI_OP_READ_REG, addr, value, 0U, NULL, 1U, err);
    return err;
}

esp_err_t sx1276_hal_write_reg(uint8_t addr, uint8_t val)
{
    esp_err_t err = spi_check_fault(SPI_OP_WRITE_REG, addr, val);
    spi_log_record(SPI_OP_WRITE_REG, addr, val, 0U, NULL, 1U, err);
    if (err == ESP_OK) {
        if (addr == SX1276_REG_IRQ_FLAGS) {
            /* SX1276 RegIrqFlags is write-1-to-clear. */
            s_mock_irq_flags &= (uint8_t)(~val);
        } else if (addr == SX1276_REG_OP_MODE &&
                   val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX)) {
            if (s_simulate_txdone_on_tx_start) {
                if ((s_mock_irq_flags & SX1276_IRQ_TXDONE) == 0U) {
                    /* Clean 0 -> 1 latch drives a DIO0 rising edge into the owner ISR. */
                    s_mock_irq_flags |= SX1276_IRQ_TXDONE;
                    sx1276_owner_dio0_isr(NULL);
                }
                /* If TxDone was already sticky-1, DIO0 stayed HIGH: no rising edge. */
            } else if (s_latch_txdone_without_isr_on_tx_start) {
                /* Models a late/missed TxDone latch in silicon without host ISR delivery. */
                s_mock_irq_flags |= SX1276_IRQ_TXDONE;
            }
        } else if (addr == SX1276_REG_OP_MODE &&
                   val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_CAD) &&
                   s_simulate_caddone_on_cad_start) {
            if ((s_mock_irq_flags & SX1276_IRQ_CADDONE) == 0U) {
                s_mock_irq_flags |= SX1276_IRQ_CADDONE;
                if (s_simulate_cad_detected) {
                    s_mock_irq_flags |= SX1276_IRQ_CADDETECTED;
                }
                sx1276_owner_dio0_isr(NULL);
            }
        }
    }
    return err;
}

esp_err_t sx1276_hal_burst_read(uint8_t addr, uint8_t *buffer, size_t len)
{
    if (buffer == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    esp_err_t err = spi_check_fault(SPI_OP_BURST_READ, addr, 0U);
    if (err == ESP_OK && len > 0U) {
        if (s_mock_rx_fifo_len > 0U && len <= s_mock_rx_fifo_len) {
            memcpy(buffer, s_mock_rx_fifo_data, len);
        } else {
            memset(buffer, 0xA5, len);
        }
    }
    spi_log_record(SPI_OP_BURST_READ, addr, 0U, 0U, buffer, len, err);
    return err;
}

esp_err_t sx1276_hal_burst_write(uint8_t addr, const uint8_t *buffer, size_t len)
{
    if (buffer == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    esp_err_t err = spi_check_fault(SPI_OP_BURST_WRITE, addr, 0U);
    spi_log_record(SPI_OP_BURST_WRITE, addr, 0U, 0U, buffer, len, err);
    return err;
}

esp_err_t sx1276_hal_read_modify_write(uint8_t addr, uint8_t mask, uint8_t val)
{
    esp_err_t err = spi_check_fault(SPI_OP_RMW, addr, val);
    spi_log_record(SPI_OP_RMW, addr, val, mask, NULL, 1U, err);
    return err;
}

/* =========================================================================
 * Test Helpers
 * ========================================================================= */

static sx1276_phy_config_t make_phy_config(bool rf_tx_enabled, sx1276_pa_path_t pa_path)
{
    sx1276_phy_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.frequency_hz = 920250000U;
    cfg.channel_idx = 0U;
    cfg.sf = SX1276_SF_7;
    cfg.bw = SX1276_BW_125K;
    cfg.cr = SX1276_CR_4_5;
    cfg.preamble_len = 8U;
    cfg.sync_word = 0x12U;
    cfg.payload_crc_on = true;
    cfg.explicit_header = true;
    cfg.ldro_mode = SX1276_LDRO_AUTO;
    cfg.pa_path = pa_path;
    cfg.tx_power_dbm = 14;
    cfg.pa_ramp_us = 40U;
    cfg.ocp_enabled = true;
    cfg.ocp_current_limit_ma = 100U;
    cfg.agc_auto_on = true;
    cfg.rf_tx_enabled = rf_tx_enabled;
    return cfg;
}

static void owner_setup(bool rf_tx_enabled, sx1276_pa_path_t pa_path)
{
    (void)sx1276_owner_deinit();
    mock_rtos_reset();
    hal_lifecycle_reset();
    spi_log_clear();
    spi_fault_clear();
    s_mock_irq_flags = 0U;
    s_mock_hop_channel = 0U;
    s_mock_rx_nb_bytes = 0U;
    s_mock_pkt_snr = 0U;
    s_mock_pkt_rssi = 0U;
    s_mock_fifo_rx_curr_addr = 0U;
    memset(s_mock_rx_fifo_data, 0, sizeof(s_mock_rx_fifo_data));
    s_mock_rx_fifo_len = 0U;
    s_simulate_txdone_on_tx_start = false;
    s_latch_txdone_without_isr_on_tx_start = false;
    s_simulate_caddone_on_cad_start = false;
    s_simulate_cad_detected = false;

    sx1276_phy_config_t phy = make_phy_config(rf_tx_enabled, pa_path);
    esp_err_t err = sx1276_owner_init(&phy);
    TEST_CHECK(err == ESP_OK);
    spi_log_clear();
}

static esp_err_t send_start_rx_cont(void)
{
    sx1276_owner_cmd_t cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = SX1276_CMD_START_RX_CONT;
    return sx1276_owner_send_cmd(&cmd, pdMS_TO_TICKS(100));
}

static esp_err_t send_apply_plan(void)
{
    sx1276_owner_cmd_t cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = SX1276_CMD_APPLY_PLAN;
    return sx1276_owner_send_cmd(&cmd, pdMS_TO_TICKS(100));
}

static esp_err_t send_tx(const uint8_t *payload, uint8_t length, TickType_t timeout_ticks)
{
    sx1276_owner_cmd_t cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = SX1276_CMD_TX;
    cmd.params.tx.payload = payload;
    cmd.params.tx.length = length;
    cmd.params.tx.timeout_ticks = timeout_ticks;
    return sx1276_owner_send_cmd(&cmd, pdMS_TO_TICKS(100));
}

static esp_err_t send_cad(bool *out_detected, TickType_t timeout_ticks)
{
    sx1276_owner_cmd_t cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = SX1276_CMD_CAD;
    cmd.params.cad.out_detected = out_detected;
    cmd.params.cad.timeout_ticks = timeout_ticks;
    return sx1276_owner_send_cmd(&cmd, pdMS_TO_TICKS(100));
}

static esp_err_t send_read_channel_rssi(int16_t *out_rssi, sx1276_channel_sample_context_t *out_ctx)
{
    sx1276_owner_cmd_t cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = SX1276_CMD_READ_CHANNEL_RSSI;
    cmd.params.read_rssi.out_rssi_dbm = out_rssi;
    cmd.params.read_rssi.out_context = out_ctx;
    return sx1276_owner_send_cmd(&cmd, pdMS_TO_TICKS(100));
}

static void assert_rx_cont_reprogram_spi_sequence(void)
{
    TEST_CHECK(s_spi_log_count == 3U);

    TEST_CHECK(s_spi_log[0].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[0].val == 0xFFU);
    TEST_CHECK(s_spi_log[0].result == ESP_OK);

    TEST_CHECK(s_spi_log[1].kind == SPI_OP_RMW);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_DIO_MAPPING_1);
    TEST_CHECK(s_spi_log[1].mask == SX1276_DIOMAPPING1_DIO0_MASK);
    TEST_CHECK(s_spi_log[1].val == SX1276_DIOMAPPING1_DIO0_RXDONE);
    TEST_CHECK(s_spi_log[1].result == ESP_OK);

    TEST_CHECK(s_spi_log[2].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[2].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[2].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_RXCONTINUOUS));
    TEST_CHECK(s_spi_log[2].result == ESP_OK);
}

static void enter_rx_cont_and_verify(void)
{
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_ACTIVE;

    spi_log_clear();
    esp_err_t err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(rssi == -97);
    TEST_CHECK(ctx == SX1276_CHANNEL_SAMPLE_IDLE);
    spi_log_clear();
}

/* =========================================================================
 * Test Scenario 1: Bug reproduction & fix — SPI failure at burst_write in RXCONT
 * ========================================================================= */

static void test_tx_burst_write_spi_failure_from_rxcont_recovers_rx(void)
{
    printf("Running %s ... ", __func__);
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    const uint8_t payload[4] = {0x11U, 0x22U, 0x33U, 0x44U};
    spi_fault_inject(SPI_OP_BURST_WRITE, SX1276_REG_FIFO, false, 0U, 0U, ESP_FAIL);

    esp_err_t err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_FAIL);

    /* Verify SPI stopped at burst_write after pre-TX IRQ_FLAGS read + STANDBY + FIFO_ADDR_PTR */
    TEST_CHECK(s_spi_log_count == 4U);
    TEST_CHECK(s_spi_log[0].kind == SPI_OP_READ_REG);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[1].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[1].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));
    TEST_CHECK(s_spi_log[2].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[2].addr == SX1276_REG_FIFO_ADDR_PTR);
    TEST_CHECK(s_spi_log[2].val == 0x80U);
    TEST_CHECK(s_spi_log[3].kind == SPI_OP_BURST_WRITE);
    TEST_CHECK(s_spi_log[3].addr == SX1276_REG_FIFO);
    TEST_CHECK(s_spi_log[3].result == ESP_FAIL);

    sx1276_diagnostics_t diag;
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    TEST_CHECK(diag.tx_packets_sent == 0U);

    /* Mode MUST NOT remain stale RXCONT */
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    /* Subsequent START_RX_CONT MUST re-program IRQ_FLAGS, DIO_MAPPING_1, OP_MODE */
    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    /* RXCONT restored */
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);
    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 2: SPI failures at every other TX step from RXCONT
 * ========================================================================= */

static void assert_tx_step_failure_and_recovery(spi_op_kind_t fault_kind,
                                                uint8_t fault_addr,
                                                bool match_val,
                                                uint8_t fault_val,
                                                uint32_t skip_matches,
                                                size_t expected_spi_ops,
                                                bool simulate_txdone,
                                                uint32_t expected_blocking_waits)
{
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    s_simulate_txdone_on_tx_start = simulate_txdone;
    s_owner_blocking_notify_wait_count = 0U;

    const uint8_t payload[3] = {0xAAU, 0xBBU, 0xCCU};
    spi_fault_inject(fault_kind, fault_addr, match_val, fault_val, skip_matches, ESP_FAIL);

    esp_err_t err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_spi_log_count == expected_spi_ops);
    TEST_CHECK(s_spi_log[expected_spi_ops - 1U].result == ESP_FAIL);
    TEST_CHECK(s_owner_blocking_notify_wait_count == expected_blocking_waits);

    sx1276_diagnostics_t diag;
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    TEST_CHECK(diag.tx_packets_sent == 0U);

    /* s_current_mode MUST NOT be RXCONT (nor TX) */
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    /* Clearing fault and calling START_RX_CONT MUST fully reprogram RXCONT */
    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);
}

static void test_tx_spi_failures_all_steps_from_rxcont(void)
{
    printf("Running %s ... ", __func__);

    /* Step 1: OP_MODE = STANDBY fails (after pre-TX IRQ_FLAGS read) */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_OP_MODE,
        true,
        (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY),
        0U,
        2U,
        false,
        0U);

    /* Step 2: FIFO_ADDR_PTR fails */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_FIFO_ADDR_PTR,
        true,
        0x80U,
        0U,
        3U,
        false,
        0U);

    /* Step 4: PAYLOAD_LENGTH fails */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_PAYLOAD_LENGTH,
        false,
        0U,
        0U,
        5U,
        false,
        0U);

    /* Step 5: IRQ_FLAGS = TXDONE pre-clear fails */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_IRQ_FLAGS,
        true,
        SX1276_IRQ_TXDONE,
        0U,
        6U,
        false,
        0U);

    /* Step 6: DIO_MAPPING_1 (TxDone) fails */
    assert_tx_step_failure_and_recovery(
        SPI_OP_RMW,
        SX1276_REG_DIO_MAPPING_1,
        true,
        SX1276_DIOMAPPING1_DIO0_TXDONE,
        0U,
        7U,
        false,
        0U);

    /* Step 8: OP_MODE = TX fails — MUST return immediately without waiting for TxDone */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_OP_MODE,
        true,
        (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX),
        0U,
        8U,
        true,
        0U);

    /* Step 10: IRQ_FLAGS = TXDONE post-TxDone clear fails (skip Step 5 pre-clear) */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_IRQ_FLAGS,
        true,
        SX1276_IRQ_TXDONE,
        1U,
        9U,
        true,
        1U);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 3: START_RX_CONT idempotent when genuinely in RXCONT
 * ========================================================================= */

static void test_start_rx_cont_idempotent_when_in_rxcont(void)
{
    printf("Running %s ... ", __func__);
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    spi_log_clear();
    esp_err_t err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_spi_log_count == 0U);

    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);
    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 4: START_RX_CONT SPI failures stay fail-closed
 * ========================================================================= */

static void assert_start_rx_cont_failure_fail_closed(spi_op_kind_t fault_kind,
                                                     uint8_t fault_addr,
                                                     uint8_t fault_val,
                                                     size_t expected_spi_ops)
{
    owner_setup(true, SX1276_PA_PATH_BOOST);

    /* Starting in STANDBY after init */
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    esp_err_t err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_log_clear();
    spi_fault_inject(fault_kind, fault_addr, true, fault_val, 0U, ESP_FAIL);

    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_spi_log_count == expected_spi_ops);
    TEST_CHECK(s_spi_log[expected_spi_ops - 1U].result == ESP_FAIL);

    sx1276_diagnostics_t diag;
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);

    /* Mode MUST NOT have transitioned to RXCONT */
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    /* Retry after clearing fault succeeds and enters RXCONT */
    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);
}

static void test_start_rx_cont_spi_failure_fail_closed(void)
{
    printf("Running %s ... ", __func__);

    /* Failure 1: RegIrqFlags = 0xFFU */
    assert_start_rx_cont_failure_fail_closed(
        SPI_OP_WRITE_REG,
        SX1276_REG_IRQ_FLAGS,
        0xFFU,
        1U);

    /* Failure 2: RegDioMapping1 = RxDone */
    assert_start_rx_cont_failure_fail_closed(
        SPI_OP_RMW,
        SX1276_REG_DIO_MAPPING_1,
        SX1276_DIOMAPPING1_DIO0_RXDONE,
        2U);

    /* Failure 3: RegOpMode = RXCONTINUOUS */
    assert_start_rx_cont_failure_fail_closed(
        SPI_OP_WRITE_REG,
        SX1276_REG_OP_MODE,
        (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_RXCONTINUOUS),
        3U);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 5: Fail-closed input/safety gates in execute_tx preserve RXCONT
 * ========================================================================= */

static void test_tx_fail_closed_gates_preserve_rxcont(void)
{
    printf("Running %s ... ", __func__);
    const uint8_t payload[4] = {0x01U, 0x02U, 0x03U, 0x04U};
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    sx1276_diagnostics_t diag;
    esp_err_t err = ESP_OK;

    /* 5a. !rf_tx_enabled */
    owner_setup(false, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_NOT_SUPPORTED);
    TEST_CHECK(s_spi_log_count == 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.tx_fail_closed_blocked == 1U);
    TEST_CHECK(diag.spi_failures == 0U);
    TEST_CHECK(diag.tx_packets_sent == 0U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_spi_log_count == 0U);

    /* 5b. pa_path == SX1276_PA_PATH_UNKNOWN */
    owner_setup(true, SX1276_PA_PATH_UNKNOWN);
    enter_rx_cont_and_verify();

    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_NOT_SUPPORTED);
    TEST_CHECK(s_spi_log_count == 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.tx_fail_closed_blocked == 1U);
    TEST_CHECK(diag.spi_failures == 0U);
    TEST_CHECK(diag.tx_packets_sent == 0U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_spi_log_count == 0U);

    /* 5c. payload == NULL or length == 0 */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    err = send_tx(NULL, 4U, pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_INVALID_ARG);
    TEST_CHECK(s_spi_log_count == 0U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    spi_log_clear();
    err = send_tx(payload, 0U, pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_INVALID_ARG);
    TEST_CHECK(s_spi_log_count == 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.tx_fail_closed_blocked == 0U);
    TEST_CHECK(diag.spi_failures == 0U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_spi_log_count == 0U);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 6: Happy path TX + TX timeout recovery
 * ========================================================================= */

static void test_tx_happy_path_and_timeout_recovery(void)
{
    printf("Running %s ... ", __func__);
    const uint8_t payload[4] = {0xDEU, 0xADU, 0xBEU, 0xEFU};
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    sx1276_diagnostics_t diag;
    esp_err_t err = ESP_OK;

    /* 6a. Happy path TX from RXCONT */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    s_simulate_txdone_on_tx_start = true;
    s_owner_blocking_notify_wait_count = 0U;
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_OK);

    TEST_CHECK(s_owner_blocking_notify_wait_count == 1U);
    TEST_CHECK(s_spi_log_count == 9U);
    TEST_CHECK(s_spi_log[0].kind == SPI_OP_READ_REG);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[1].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[1].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));
    TEST_CHECK(s_spi_log[2].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[2].addr == SX1276_REG_FIFO_ADDR_PTR);
    TEST_CHECK(s_spi_log[2].val == 0x80U);
    TEST_CHECK(s_spi_log[3].kind == SPI_OP_BURST_WRITE);
    TEST_CHECK(s_spi_log[3].addr == SX1276_REG_FIFO);
    TEST_CHECK(s_spi_log[3].len == sizeof(payload));
    int payload_cmp = memcmp(s_spi_log[3].data, payload, sizeof(payload));
    TEST_CHECK(payload_cmp == 0);
    TEST_CHECK(s_spi_log[4].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[4].addr == SX1276_REG_PAYLOAD_LENGTH);
    TEST_CHECK(s_spi_log[4].val == (uint8_t)sizeof(payload));
    TEST_CHECK(s_spi_log[5].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[5].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[5].val == SX1276_IRQ_TXDONE);
    TEST_CHECK(s_spi_log[6].kind == SPI_OP_RMW);
    TEST_CHECK(s_spi_log[6].addr == SX1276_REG_DIO_MAPPING_1);
    TEST_CHECK(s_spi_log[6].mask == SX1276_DIOMAPPING1_DIO0_MASK);
    TEST_CHECK(s_spi_log[6].val == SX1276_DIOMAPPING1_DIO0_TXDONE);
    TEST_CHECK(s_spi_log[7].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[7].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[7].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX));
    TEST_CHECK(s_spi_log[8].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[8].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[8].val == SX1276_IRQ_TXDONE);

    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 1U);
    TEST_CHECK(diag.spi_failures == 0U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    /* 6b. TX timeout recovery (no DIO0 notification) */
    spi_log_clear();
    s_simulate_txdone_on_tx_start = false;
    s_owner_blocking_notify_wait_count = 0U;
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_TIMEOUT);

    TEST_CHECK(s_owner_blocking_notify_wait_count == 1U);
    TEST_CHECK(s_spi_log_count == 10U);
    TEST_CHECK(s_spi_log[0].kind == SPI_OP_READ_REG);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[5].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[5].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[5].val == SX1276_IRQ_TXDONE);
    TEST_CHECK(s_spi_log[7].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[7].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[7].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX));
    TEST_CHECK(s_spi_log[8].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[8].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[8].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));
    TEST_CHECK(s_spi_log[9].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[9].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[9].val == SX1276_IRQ_TXDONE);

    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 1U);
    TEST_CHECK(diag.spi_failures == 0U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    /* 6c. TX timeout recovery where recovery OP_MODE = STANDBY fails -> increments spi_failures */
    spi_log_clear();
    s_simulate_txdone_on_tx_start = false;
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_OP_MODE,
                     true,
                     (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY),
                     1U, /* skip step 1 STANDBY; fail timeout recovery STANDBY */
                     ESP_FAIL);
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_TIMEOUT);
    TEST_CHECK(s_spi_log_count == 10U);
    TEST_CHECK(s_spi_log[8].result == ESP_FAIL);
    TEST_CHECK(s_spi_log[9].result == ESP_OK);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    /* 6d. TX timeout recovery where recovery IRQ_FLAGS = TXDONE fails -> increments spi_failures */
    spi_log_clear();
    s_simulate_txdone_on_tx_start = false;
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_IRQ_FLAGS,
                     true,
                     SX1276_IRQ_TXDONE,
                     1U, /* skip step 5 pre-clear; fail timeout recovery IRQ_FLAGS clear */
                     ESP_FAIL);
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_TIMEOUT);
    TEST_CHECK(s_spi_log_count == 10U);
    TEST_CHECK(s_spi_log[8].result == ESP_OK);
    TEST_CHECK(s_spi_log[9].result == ESP_FAIL);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 2U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 7: Pre-clear sticky RegIrqFlags.TxDone recovery (RAD-004)
 * ========================================================================= */

static void test_tx_preclear_recovers_from_sticky_txdone_after_irq_clear_spi_failure(void)
{
    printf("Running %s ... ", __func__);
    const uint8_t payload[4] = {0xCAU, 0xFEU, 0xBAU, 0xBEU};
    sx1276_diagnostics_t diag;
    esp_err_t err = ESP_OK;

    /* 7a. Direct TX retry after Step 10 post-TxDone IRQ_FLAGS clear SPI failure */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    s_simulate_txdone_on_tx_start = true;
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_IRQ_FLAGS,
                     true,
                     SX1276_IRQ_TXDONE,
                     1U, /* skip Step 5 pre-clear; fail Step 10 post-TxDone clear */
                     ESP_FAIL);
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) != 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    TEST_CHECK(diag.tx_packets_sent == 0U);

    spi_fault_clear();
    spi_log_clear();
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_spi_log_count == 8U);
    TEST_CHECK(s_spi_log[4].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[4].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[4].val == SX1276_IRQ_TXDONE);
    TEST_CHECK(s_spi_log[5].kind == SPI_OP_RMW);
    TEST_CHECK(s_spi_log[5].addr == SX1276_REG_DIO_MAPPING_1);
    TEST_CHECK(s_spi_log[6].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[6].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[6].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX));
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) == 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 1U);
    TEST_CHECK(diag.spi_failures == 1U);

    /* 7b. ADR-0004 CAD -> TX retry after Step 10 post-TxDone IRQ_FLAGS clear SPI failure */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    s_simulate_txdone_on_tx_start = true;
    s_simulate_caddone_on_cad_start = true;
    s_simulate_cad_detected = false;
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_IRQ_FLAGS,
                     true,
                     SX1276_IRQ_TXDONE,
                     1U,
                     ESP_FAIL);
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) != 0U);

    spi_fault_clear();
    spi_log_clear();
    bool cad_detected = true;
    err = send_cad(&cad_detected, pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(!cad_detected);
    /* CAD only clears CadDone/CadDetected; sticky TxDone remains latched in silicon. */
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) != 0U);

    spi_log_clear();
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_spi_log_count == 8U);
    TEST_CHECK(s_spi_log[4].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[4].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[4].val == SX1276_IRQ_TXDONE);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) == 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 1U);
    TEST_CHECK(diag.cad_clear_count == 1U);
    TEST_CHECK(diag.spi_failures == 1U);

    /* 7c. ADR-0004 CAD -> TX retry after timeout-recovery IRQ_FLAGS clear SPI failure */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    s_simulate_txdone_on_tx_start = false;
    s_latch_txdone_without_isr_on_tx_start = true;
    s_simulate_caddone_on_cad_start = true;
    s_simulate_cad_detected = false;
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_IRQ_FLAGS,
                     true,
                     SX1276_IRQ_TXDONE,
                     1U, /* skip Step 5 pre-clear; fail timeout-recovery IRQ_FLAGS clear */
                     ESP_FAIL);
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_TIMEOUT);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) != 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    TEST_CHECK(diag.tx_packets_sent == 0U);

    spi_fault_clear();
    spi_log_clear();
    s_latch_txdone_without_isr_on_tx_start = false;
    s_simulate_txdone_on_tx_start = true;

    cad_detected = true;
    err = send_cad(&cad_detected, pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(!cad_detected);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) != 0U);

    spi_log_clear();
    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_spi_log_count == 8U);
    TEST_CHECK(s_spi_log[4].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[4].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[4].val == SX1276_IRQ_TXDONE);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) == 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 1U);
    TEST_CHECK(diag.cad_clear_count == 1U);
    TEST_CHECK(diag.spi_failures == 1U);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 8: Serialized Radio Owner Reinit (RTOS-001, ERR-005, RAD-002)
 * ========================================================================= */

static void test_reinit_after_wake_serialized_in_owner_task(void)
{
    printf("Running %s ... ", __func__);
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    uint32_t queues_before = s_queue_create_calls;
    uint32_t tasks_before = s_task_create_calls;
    hal_lifecycle_reset();
    spi_log_clear();

    /* Inject stale DIO0 notification to verify SX1276_CMD_REINIT clears it before reset. */
    sx1276_owner_dio0_isr(NULL);
    TEST_CHECK((s_owner_notify_bits & MOCK_NOTIFY_BIT_DIO0) != 0U);

    /* Public sx1276_reinit_after_wake() MUST delegate to serialized Radio Owner, not sx1276_init(). */
    esp_err_t err = sx1276_reinit_after_wake();
    TEST_CHECK(err == ESP_OK);

    TEST_CHECK(s_hal_init_calls == 0U);
    TEST_CHECK(s_hal_deinit_calls == 0U);
    TEST_CHECK(s_queue_create_calls == queues_before);
    TEST_CHECK(s_task_create_calls == tasks_before);
    TEST_CHECK((s_owner_notify_bits & MOCK_NOTIFY_BIT_DIO0) == 0U);

    TEST_CHECK(s_hal_reset_calls == 1U);
    TEST_CHECK(s_hal_reset_in_owner_task);
    TEST_CHECK(s_hal_verify_calls == 1U);
    TEST_CHECK(s_hal_verify_in_owner_task);
    TEST_CHECK(s_hal_reset_order < s_hal_verify_order);

    /* apply_register_plan() performs 21 SPI ops (PA_DAC skipped when 0) strictly in owner task:
     * 3-step RegOpMode transition 0x00 (SLEEP) -> 0x80 (LoRa SLEEP) -> 0x81 (LoRa STDBY) per RAD-001. */
    TEST_CHECK(s_spi_log_count == 21U);
    TEST_CHECK(s_hal_verify_order < s_spi_log[0].seq);
    for (size_t i = 0U; i < s_spi_log_count; i++) {
        TEST_CHECK(s_spi_log[i].in_owner_task);
        TEST_CHECK(s_spi_log[i].result == ESP_OK);
    }
    TEST_CHECK(s_spi_log[0].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[0].val == SX1276_OPMODE_SLEEP);
    TEST_CHECK(s_spi_log[1].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[1].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP));
    TEST_CHECK(s_spi_log[2].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[2].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[2].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].addr == SX1276_REG_FIFO_RX_BASE_ADDR);
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].val == 0x00U);

    /* Mode MUST be STANDBY (not stale RXCONT) after reinit. */
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    /* Subsequent START_RX_CONT MUST perform the full 3-op reprogram sequence. */
    spi_log_clear();
    err = sx1276_start_rx_continuous();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    /* Direct sx1276_owner_reinit_after_wake() from RXCONT also serializes through owner task. */
    hal_lifecycle_reset();
    spi_log_clear();
    err = sx1276_owner_reinit_after_wake();
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_hal_reset_calls == 1U);
    TEST_CHECK(s_hal_reset_in_owner_task);
    TEST_CHECK(s_hal_verify_calls == 1U);
    TEST_CHECK(s_hal_verify_in_owner_task);
    TEST_CHECK(s_hal_reset_order < s_hal_verify_order);
    TEST_CHECK(s_spi_log_count == 21U);
    TEST_CHECK(s_hal_verify_order < s_spi_log[0].seq);
    TEST_CHECK(s_spi_log[0].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[0].val == SX1276_OPMODE_SLEEP);
    TEST_CHECK(s_spi_log[1].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[1].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP));
    TEST_CHECK(s_spi_log[2].kind == SPI_OP_WRITE_REG);
    TEST_CHECK(s_spi_log[2].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[2].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));

    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 9: Serialized Reinit Failure Paths Fail Closed (ERR-001, ERR-005)
 * ========================================================================= */

static void test_reinit_after_wake_failure_paths_fail_closed(void)
{
    printf("Running %s ... ", __func__);
    sx1276_diagnostics_t diag;
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    esp_err_t err = ESP_OK;

    /* 9a. sx1276_hal_reset() fails from RXCONT -> skips verify/apply, mode stays STANDBY */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    hal_lifecycle_reset();
    spi_log_clear();
    s_hal_reset_return_code = ESP_FAIL;

    err = sx1276_reinit_after_wake();
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_hal_reset_calls == 1U);
    TEST_CHECK(s_hal_reset_in_owner_task);
    TEST_CHECK(s_hal_verify_calls == 0U);
    TEST_CHECK(s_spi_log_count == 0U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    /* Subsequent START_RX_CONT MUST NOT short-circuit. */
    s_hal_reset_return_code = ESP_OK;
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    /* 9b. sx1276_hal_verify_version() fails -> increments spi_failures, skips apply, mode STANDBY */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    hal_lifecycle_reset();
    spi_log_clear();
    s_hal_verify_return_code = ESP_ERR_INVALID_VERSION;

    err = sx1276_reinit_after_wake();
    TEST_CHECK(err == ESP_ERR_INVALID_VERSION);
    TEST_CHECK(s_hal_reset_calls == 1U);
    TEST_CHECK(s_hal_reset_in_owner_task);
    TEST_CHECK(s_hal_verify_calls == 1U);
    TEST_CHECK(s_hal_verify_in_owner_task);
    TEST_CHECK(s_spi_log_count == 0U);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    s_hal_verify_return_code = ESP_OK;
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    /* 9c1. apply_register_plan() first RegOpMode=SLEEP (0x00) write fails -> aborts immediately, increments spi_failures */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    hal_lifecycle_reset();
    spi_log_clear();
    spi_fault_inject(SPI_OP_WRITE_REG, SX1276_REG_OP_MODE, true, SX1276_OPMODE_SLEEP, 0U, ESP_FAIL);

    err = sx1276_reinit_after_wake();
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_hal_reset_calls == 1U);
    TEST_CHECK(s_hal_verify_calls == 1U);
    TEST_CHECK(s_spi_log_count == 1U);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[0].val == SX1276_OPMODE_SLEEP);
    TEST_CHECK(s_spi_log[0].result == ESP_FAIL);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    /* 9c2. apply_register_plan() second RegOpMode=LoRa|SLEEP (0x80) write fails -> aborts immediately, increments spi_failures */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    hal_lifecycle_reset();
    spi_log_clear();
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_OP_MODE,
                     true,
                     (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP),
                     0U,
                     ESP_FAIL);

    err = sx1276_reinit_after_wake();
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_hal_reset_calls == 1U);
    TEST_CHECK(s_hal_verify_calls == 1U);
    TEST_CHECK(s_spi_log_count == 2U);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[0].val == SX1276_OPMODE_SLEEP);
    TEST_CHECK(s_spi_log[0].result == ESP_OK);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[1].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP));
    TEST_CHECK(s_spi_log[1].result == ESP_FAIL);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    /* 9c3. apply_register_plan() SPI write fails mid-plan -> aborts immediately, increments spi_failures, mode STANDBY */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    hal_lifecycle_reset();
    spi_log_clear();
    spi_fault_inject(SPI_OP_WRITE_REG, SX1276_REG_SYNC_WORD, false, 0U, 0U, ESP_FAIL);

    err = sx1276_reinit_after_wake();
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_hal_reset_calls == 1U);
    TEST_CHECK(s_hal_verify_calls == 1U);
    /* Stopped at SX1276_REG_SYNC_WORD (17th SPI op when reg_pa_dac == 0) before DETECT_OPTIMIZE/FIFO base writes. */
    TEST_CHECK(s_spi_log_count == 17U);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[0].val == SX1276_OPMODE_SLEEP);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[1].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP));
    TEST_CHECK(s_spi_log[2].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[2].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].addr == SX1276_REG_SYNC_WORD);
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].result == ESP_FAIL);
    err = sx1276_owner_get_diagnostics(&diag);
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    /* 9d. Uninitialized owner -> returns ESP_ERR_INVALID_STATE without touching HAL */
    TEST_CHECK(sx1276_owner_deinit() == ESP_OK);
    hal_lifecycle_reset();
    spi_log_clear();

    err = sx1276_reinit_after_wake();
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);
    TEST_CHECK(s_hal_init_calls == 0U);
    TEST_CHECK(s_hal_reset_calls == 0U);
    TEST_CHECK(s_hal_verify_calls == 0U);
    TEST_CHECK(s_spi_log_count == 0U);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 10: Fail-Closed Mode Sync in apply_register_plan() (ERR-005, RAD-002)
 * ========================================================================= */

static void test_apply_register_plan_spi_failure_from_rxcont_clears_mode_and_recovers_rx(void)
{
    printf("Running %s ... ", __func__);
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    esp_err_t err = ESP_OK;

    /* 10a. SX1276_CMD_APPLY_PLAN from RXCONT fails at Step 2 (RegOpMode=LoRa|SLEEP) */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_OP_MODE,
                     true,
                     (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP),
                     0U,
                     ESP_FAIL);

    err = send_apply_plan();
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_spi_log_count == 2U);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[0].val == SX1276_OPMODE_SLEEP);
    TEST_CHECK(s_spi_log[0].result == ESP_OK);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[1].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP));
    TEST_CHECK(s_spi_log[1].result == ESP_FAIL);

    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    /* 10b. SX1276_CMD_APPLY_PLAN from RXCONT fails mid-plan at SX1276_REG_SYNC_WORD */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    spi_fault_inject(SPI_OP_WRITE_REG, SX1276_REG_SYNC_WORD, false, 0U, 0U, ESP_FAIL);

    err = send_apply_plan();
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_spi_log_count == 17U);
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].addr == SX1276_REG_SYNC_WORD);
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].result == ESP_FAIL);

    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    /* 10c. sx1276_set_channel() (SX1276_CMD_SET_CHANNEL) from RXCONT fails at Step 2 (LoRa|SLEEP) */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_OP_MODE,
                     true,
                     (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP),
                     0U,
                     ESP_FAIL);

    err = sx1276_set_channel(1U);
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_spi_log_count == 2U);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_OP_MODE);
    TEST_CHECK(s_spi_log[1].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_SLEEP));
    TEST_CHECK(s_spi_log[1].result == ESP_FAIL);

    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    /* 10d. sx1276_set_channel() from RXCONT fails mid-plan at SX1276_REG_SYNC_WORD */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    spi_fault_inject(SPI_OP_WRITE_REG, SX1276_REG_SYNC_WORD, false, 0U, 0U, ESP_FAIL);

    err = sx1276_set_channel(1U);
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_spi_log_count == 17U);
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].addr == SX1276_REG_SYNC_WORD);
    TEST_CHECK(s_spi_log[s_spi_log_count - 1U].result == ESP_FAIL);

    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    err = send_start_rx_cont();
    TEST_CHECK(err == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    /* 10e. Out-of-range channel rejects before apply_register_plan() and preserves RXCONT */
    spi_log_clear();
    err = sx1276_set_channel((uint8_t)SX1276_VN920_CHANNEL_COUNT);
    TEST_CHECK(err == ESP_ERR_INVALID_ARG);
    TEST_CHECK(s_spi_log_count == 0U);
    err = send_read_channel_rssi(&rssi, &ctx);
    TEST_CHECK(err == ESP_OK);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 11: Pre-TX RX Drain captures RxDone packet & completes TX
 * ========================================================================= */

static void stage_mock_rx_packet(const uint8_t *data,
                                 uint8_t len,
                                 uint8_t irq_flags,
                                 uint8_t hop_channel,
                                 uint8_t snr_raw,
                                 uint8_t rssi_raw)
{
    s_mock_irq_flags = irq_flags;
    s_mock_hop_channel = hop_channel;
    s_mock_rx_nb_bytes = len;
    s_mock_pkt_snr = snr_raw;
    s_mock_pkt_rssi = rssi_raw;
    s_mock_fifo_rx_curr_addr = 0x10U;
    memset(s_mock_rx_fifo_data, 0, sizeof(s_mock_rx_fifo_data));
    s_mock_rx_fifo_len = 0U;
    if (data != NULL && len > 0U && len <= sizeof(s_mock_rx_fifo_data)) {
        memcpy(s_mock_rx_fifo_data, data, len);
        s_mock_rx_fifo_len = len;
    }
}

static void test_tx_pre_rx_drain_captures_rxdone_packet_and_completes_tx(void)
{
    printf("Running %s ... ", __func__);
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    const uint8_t rx_pkt[5] = {0x42U, 0x07U, 0x00U, 0x11U, 0x22U};
    const uint8_t tx_pkt[4] = {0x50U, 0x07U, 0x00U, 0x99U};
    stage_mock_rx_packet(rx_pkt,
                         (uint8_t)sizeof(rx_pkt),
                         SX1276_IRQ_RXDONE,
                         SX1276_HOPCHANNEL_CRCONPAYLOAD,
                         24U,   /* +6.0 dB */
                         80U);  /* -157 + 80 = -77 dBm */
    s_simulate_txdone_on_tx_start = true;
    spi_log_clear();

    esp_err_t err = send_tx(tx_pkt, (uint8_t)sizeof(tx_pkt), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_OK);

    /* Confirm RX IRQ (0x70) was cleared BEFORE STANDBY + TX FIFO write */
    bool saw_rx_irq_clear = false;
    bool saw_tx_standby = false;
    for (size_t i = 0U; i < s_spi_log_count; i++) {
        if (s_spi_log[i].kind == SPI_OP_WRITE_REG &&
            s_spi_log[i].addr == SX1276_REG_IRQ_FLAGS &&
            s_spi_log[i].val == SX1276_IRQ_RX_TARGETED_CLEAR_MASK) {
            TEST_CHECK(!saw_tx_standby);
            saw_rx_irq_clear = true;
        }
        if (s_spi_log[i].kind == SPI_OP_WRITE_REG &&
            s_spi_log[i].addr == SX1276_REG_OP_MODE &&
            s_spi_log[i].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY)) {
            saw_tx_standby = true;
        }
    }
    TEST_CHECK(saw_rx_irq_clear);
    TEST_CHECK(saw_tx_standby);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_RXDONE) == 0U);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_TXDONE) == 0U);

    sx1276_diagnostics_t diag;
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 1U);
    TEST_CHECK(diag.rx_packets_received == 1U);
    TEST_CHECK(diag.spi_failures == 0U);

    /* Drained uplink packet is poppable via sx1276_owner_pop_rx_frame() */
    sx1276_rx_frame_t popped;
    memset(&popped, 0, sizeof(popped));
    TEST_CHECK(sx1276_owner_pop_rx_frame(&popped, 0U) == ESP_OK);
    TEST_CHECK(popped.length == sizeof(rx_pkt));
    TEST_CHECK(memcmp(popped.payload, rx_pkt, sizeof(rx_pkt)) == 0);
    TEST_CHECK(popped.rssi_dbm == -77);
    TEST_CHECK(popped.snr_db_quarter == 24);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 12: Pre-TX IRQ_FLAGS SPI Read Failure fails closed
 * ========================================================================= */

static void test_tx_pre_rx_drain_spi_read_failure_fails_closed_and_recovers_rx(void)
{
    printf("Running %s ... ", __func__);
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    const uint8_t payload[4] = {0x01U, 0x02U, 0x03U, 0x04U};
    spi_fault_inject(SPI_OP_READ_REG, SX1276_REG_IRQ_FLAGS, false, 0U, 0U, ESP_FAIL);
    spi_log_clear();

    esp_err_t err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_FAIL);
    TEST_CHECK(s_spi_log_count == 1U);
    TEST_CHECK(s_spi_log[0].kind == SPI_OP_READ_REG);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_IRQ_FLAGS);
    TEST_CHECK(s_spi_log[0].result == ESP_FAIL);

    sx1276_diagnostics_t diag;
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.spi_failures == 1U);
    TEST_CHECK(diag.tx_packets_sent == 0U);

    /* Fail-closed mode transition to STANDBY */
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    TEST_CHECK(send_read_channel_rssi(&rssi, &ctx) == ESP_ERR_INVALID_STATE);

    /* Subsequent START_RX_CONT reprograms cleanly */
    spi_fault_clear();
    spi_log_clear();
    TEST_CHECK(send_start_rx_cont() == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    TEST_CHECK(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 13: Pre-TX RX Drain errors / full RX queue do NOT cancel TX
 * ========================================================================= */

static void test_tx_pre_rx_drain_rx_errors_and_full_queue_do_not_cancel_tx(void)
{
    printf("Running %s ... ", __func__);
    const uint8_t tx_pkt[4] = {0xAAU, 0x55U, 0x11U, 0x22U};
    const uint8_t rx_pkt[4] = {0x42U, 0x01U, 0x02U, 0x03U};
    sx1276_diagnostics_t diag;

    /* 13a. PayloadCrcError during pre-TX drain -> increments rx_crc_errors, clears 0x70, TX succeeds */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    stage_mock_rx_packet(rx_pkt,
                         (uint8_t)sizeof(rx_pkt),
                         (uint8_t)(SX1276_IRQ_RXDONE | SX1276_IRQ_PAYLOADCRCERROR),
                         SX1276_HOPCHANNEL_CRCONPAYLOAD,
                         16U,
                         70U);
    s_simulate_txdone_on_tx_start = true;
    TEST_CHECK(send_tx(tx_pkt, (uint8_t)sizeof(tx_pkt), pdMS_TO_TICKS(50)) == ESP_OK);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_RX_TARGETED_CLEAR_MASK) == 0U);
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.rx_crc_errors == 1U);
    TEST_CHECK(diag.rx_packets_received == 0U);
    TEST_CHECK(diag.tx_packets_sent == 1U);

    /* 13b. Missing CRC (CrcOnPayload == 0) -> increments rx_missing_crc_dropped, clears 0x70, TX succeeds */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    stage_mock_rx_packet(rx_pkt,
                         (uint8_t)sizeof(rx_pkt),
                         SX1276_IRQ_RXDONE,
                         0x00U, /* CrcOnPayload == 0 */
                         16U,
                         70U);
    s_simulate_txdone_on_tx_start = true;
    TEST_CHECK(send_tx(tx_pkt, (uint8_t)sizeof(tx_pkt), pdMS_TO_TICKS(50)) == ESP_OK);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_RX_TARGETED_CLEAR_MASK) == 0U);
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.rx_missing_crc_dropped == 1U);
    TEST_CHECK(diag.rx_packets_received == 0U);
    TEST_CHECK(diag.tx_packets_sent == 1U);

    /* 13c. Full RX queue -> increments rx_host_buffer_overflow_dropped, clears 0x70, TX still succeeds */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    s_drive_owner_on_dio0_isr = true;
    for (uint32_t i = 0U; i < CONFIG_SX1276_RX_BUFFER_POOL_SIZE; i++) {
        stage_mock_rx_packet(rx_pkt,
                             (uint8_t)sizeof(rx_pkt),
                             SX1276_IRQ_RXDONE,
                             SX1276_HOPCHANNEL_CRCONPAYLOAD,
                             16U,
                             70U);
        sx1276_owner_dio0_isr(NULL);
    }
    s_drive_owner_on_dio0_isr = false;
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.rx_packets_received == CONFIG_SX1276_RX_BUFFER_POOL_SIZE);

    /* Now stage one more completed RX packet while s_rx_frame_queue is full and execute TX */
    stage_mock_rx_packet(rx_pkt,
                         (uint8_t)sizeof(rx_pkt),
                         SX1276_IRQ_RXDONE,
                         SX1276_HOPCHANNEL_CRCONPAYLOAD,
                         16U,
                         70U);
    s_simulate_txdone_on_tx_start = true;
    TEST_CHECK(send_tx(tx_pkt, (uint8_t)sizeof(tx_pkt), pdMS_TO_TICKS(50)) == ESP_OK);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_RX_TARGETED_CLEAR_MASK) == 0U);
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.rx_host_buffer_overflow_dropped == 1U);
    TEST_CHECK(diag.rx_packets_received == CONFIG_SX1276_RX_BUFFER_POOL_SIZE);
    TEST_CHECK(diag.tx_packets_sent == 1U);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 14: Zero-tick event-driven DIO0 & CMD wakeups (no 10ms poll)
 * ========================================================================= */

static void test_event_driven_dio0_and_cmd_wakeups_zero_poll_latency(void)
{
    printf("Running %s ... ", __func__);
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    /* Verify xQueueReceive(s_cmd_queue, ...) ALWAYS used 0-tick non-blocking timeout */
    TEST_CHECK(s_cmd_queue_receive_calls > 0U);
    TEST_CHECK(s_cmd_queue_max_wait_ticks == 0U);

    /* CMD-only wakeup in RXCONT (idempotent START_RX_CONT) MUST NOT invoke process_rx_packet() or touch SPI */
    spi_log_clear();
    TEST_CHECK(send_start_rx_cont() == ESP_OK);
    TEST_CHECK(s_spi_log_count == 0U);

    /* CMD-only wakeup in RXCONT (READ_CHANNEL_RSSI) performs ONLY 2 SPI reads (MODEM_STAT, RSSI_VALUE), never IRQ_FLAGS */
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_ACTIVE;
    spi_log_clear();
    TEST_CHECK(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);
    TEST_CHECK(s_spi_log_count == 2U);
    TEST_CHECK(s_spi_log[0].kind == SPI_OP_READ_REG);
    TEST_CHECK(s_spi_log[0].addr == SX1276_REG_MODEM_STAT);
    TEST_CHECK(s_spi_log[1].kind == SPI_OP_READ_REG);
    TEST_CHECK(s_spi_log[1].addr == SX1276_REG_RSSI_VALUE);

    /* Instant DIO0 ISR wakeup in RXCONT drains packet immediately with 0-tick command queue wait */
    const uint8_t rx_pkt[6] = {0x42U, 0x09U, 0x01U, 0xAAU, 0xBBU, 0xCCU};
    stage_mock_rx_packet(rx_pkt,
                         (uint8_t)sizeof(rx_pkt),
                         SX1276_IRQ_RXDONE,
                         SX1276_HOPCHANNEL_CRCONPAYLOAD,
                         20U,
                         90U);
    spi_log_clear();
    s_drive_owner_on_dio0_isr = true;
    sx1276_owner_dio0_isr(NULL);
    s_drive_owner_on_dio0_isr = false;

    TEST_CHECK(s_cmd_queue_max_wait_ticks == 0U);
    TEST_CHECK((s_mock_irq_flags & SX1276_IRQ_RXDONE) == 0U);

    sx1276_diagnostics_t diag;
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.rx_packets_received == 1U);

    sx1276_rx_frame_t popped;
    memset(&popped, 0, sizeof(popped));
    TEST_CHECK(sx1276_owner_pop_rx_frame(&popped, 0U) == ESP_OK);
    TEST_CHECK(popped.length == sizeof(rx_pkt));
    TEST_CHECK(memcmp(popped.payload, rx_pkt, sizeof(rx_pkt)) == 0);

    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 15: Concurrent BIT_CMD during TX wait never aborts/falsifies TX
 * ========================================================================= */

static void test_tx_concurrent_cmd_notify_does_not_abort_or_falsely_complete_tx(void)
{
    printf("Running %s ... ", __func__);
    const uint8_t payload[4] = {0x12U, 0x34U, 0x56U, 0x78U};
    sx1276_diagnostics_t diag;

    /* 15a. Concurrent BIT_CMD at +10 ticks, then BIT_DIO0 at +15 ticks (within 50-tick budget) -> TX succeeds */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    s_simulate_txdone_on_tx_start = false;
    s_owner_blocking_notify_wait_count = 0U;
    mock_scripted_waits_clear();
    mock_scripted_waits_push(MOCK_NOTIFY_BIT_CMD, pdMS_TO_TICKS(10));
    mock_scripted_waits_push(MOCK_NOTIFY_BIT_DIO0, pdMS_TO_TICKS(15));

    esp_err_t err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_OK);
    TEST_CHECK(s_owner_blocking_notify_wait_count == 2U);
    TEST_CHECK(s_last_blocking_notify_wait_ticks == pdMS_TO_TICKS(40));
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 1U);

    /* 15b. Concurrent BIT_CMD at +10 ticks followed by timeout (no DIO0) -> returns ESP_ERR_TIMEOUT (no false TX completion) */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    s_simulate_txdone_on_tx_start = false;
    s_owner_blocking_notify_wait_count = 0U;
    mock_scripted_waits_clear();
    mock_scripted_waits_push(MOCK_NOTIFY_BIT_CMD, pdMS_TO_TICKS(10));
    mock_scripted_waits_push(0U, pdMS_TO_TICKS(40));

    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_TIMEOUT);
    TEST_CHECK(s_owner_blocking_notify_wait_count == 2U);
    TEST_CHECK(s_last_blocking_notify_wait_ticks == pdMS_TO_TICKS(40));
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 0U);

    /* 15c. Concurrent BIT_CMD arriving at exact budget exhaustion (+50 ticks) -> exits loop with ESP_ERR_TIMEOUT */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();
    s_simulate_txdone_on_tx_start = false;
    s_owner_blocking_notify_wait_count = 0U;
    mock_scripted_waits_clear();
    mock_scripted_waits_push(MOCK_NOTIFY_BIT_CMD, pdMS_TO_TICKS(50));

    err = send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50));
    TEST_CHECK(err == ESP_ERR_TIMEOUT);
    TEST_CHECK(s_owner_blocking_notify_wait_count == 1U);
    TEST_CHECK(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    TEST_CHECK(diag.tx_packets_sent == 0U);

    printf("PASSED\n");
}

int main(void)
{
    printf("=== Starting SX1276 Radio Owner Unit Tests ===\n");
    test_tx_burst_write_spi_failure_from_rxcont_recovers_rx();
    test_tx_spi_failures_all_steps_from_rxcont();
    test_start_rx_cont_idempotent_when_in_rxcont();
    test_start_rx_cont_spi_failure_fail_closed();
    test_tx_fail_closed_gates_preserve_rxcont();
    test_tx_happy_path_and_timeout_recovery();
    test_tx_preclear_recovers_from_sticky_txdone_after_irq_clear_spi_failure();
    test_reinit_after_wake_serialized_in_owner_task();
    test_reinit_after_wake_failure_paths_fail_closed();
    test_apply_register_plan_spi_failure_from_rxcont_clears_mode_and_recovers_rx();
    test_tx_pre_rx_drain_captures_rxdone_packet_and_completes_tx();
    test_tx_pre_rx_drain_spi_read_failure_fails_closed_and_recovers_rx();
    test_tx_pre_rx_drain_rx_errors_and_full_queue_do_not_cancel_tx();
    test_event_driven_dio0_and_cmd_wakeups_zero_poll_latency();
    test_tx_concurrent_cmd_notify_does_not_abort_or_falsely_complete_tx();
    (void)sx1276_owner_deinit();
    printf("=== ALL SX1276 Radio Owner Unit Tests PASSED ===\n");
    return 0;
}
