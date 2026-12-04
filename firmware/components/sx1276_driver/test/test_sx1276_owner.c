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

#include <assert.h>
#include <setjmp.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* =========================================================================
 * Deterministic Single-Threaded FreeRTOS Mocks
 * ========================================================================= */

typedef struct {
    bool                 is_cmd_queue;
    bool                 occupied;
    size_t               item_size;
    sx1276_owner_cmd_t   cmd_slot;
    sx1276_rx_frame_t   *rx_slot;
} mock_queue_t;

static mock_queue_t   s_mock_cmd_queue;
static mock_queue_t   s_mock_rx_queue;

static int            s_owner_task_token = 1;
static int            s_caller_task_token = 2;

static TaskFunction_t s_owner_task_fn = NULL;
static void          *s_owner_task_arg = NULL;
static bool           s_in_owner_task = false;
static jmp_buf        s_owner_yield_env;

static uint32_t       s_owner_notify_count = 0U;
static uint32_t       s_caller_notify_count = 0U;
static uint32_t       s_owner_blocking_notify_wait_count = 0U;

static void mock_rtos_reset(void)
{
    memset(&s_mock_cmd_queue, 0, sizeof(s_mock_cmd_queue));
    memset(&s_mock_rx_queue, 0, sizeof(s_mock_rx_queue));
    s_owner_task_fn = NULL;
    s_owner_task_arg = NULL;
    s_in_owner_task = false;
    s_owner_notify_count = 0U;
    s_caller_notify_count = 0U;
    s_owner_blocking_notify_wait_count = 0U;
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
    }
}

BaseType_t xQueueSend(QueueHandle_t xQueue, const void *pvItemToQueue, TickType_t xTicksToWait)
{
    (void)xTicksToWait;
    mock_queue_t *q = (mock_queue_t *)xQueue;
    if (q == NULL || pvItemToQueue == NULL || q->occupied) {
        return pdFALSE;
    }
    if (q->is_cmd_queue) {
        memcpy(&q->cmd_slot, pvItemToQueue, sizeof(sx1276_owner_cmd_t));
        q->occupied = true;
        drive_owner_task_once();
        return pdTRUE;
    }
    memcpy(&q->rx_slot, pvItemToQueue, sizeof(sx1276_rx_frame_t *));
    q->occupied = true;
    return pdTRUE;
}

BaseType_t xQueueReceive(QueueHandle_t xQueue, void *pvBuffer, TickType_t xTicksToWait)
{
    (void)xTicksToWait;
    mock_queue_t *q = (mock_queue_t *)xQueue;
    if (q == NULL || pvBuffer == NULL) {
        return pdFALSE;
    }
    if (q->is_cmd_queue) {
        if (!q->occupied) {
            if (s_in_owner_task) {
                longjmp(s_owner_yield_env, 1);
            }
            return pdFALSE;
        }
        memcpy(pvBuffer, &q->cmd_slot, sizeof(sx1276_owner_cmd_t));
        q->occupied = false;
        return pdTRUE;
    }
    if (!q->occupied) {
        return pdFALSE;
    }
    memcpy(pvBuffer, &q->rx_slot, sizeof(sx1276_rx_frame_t *));
    q->occupied = false;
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

BaseType_t xTaskNotifyGive(TaskHandle_t xTaskToNotify)
{
    if (xTaskToNotify == (TaskHandle_t)&s_owner_task_token) {
        s_owner_notify_count++;
    } else if (xTaskToNotify == (TaskHandle_t)&s_caller_task_token) {
        s_caller_notify_count++;
    }
    return pdPASS;
}

void vTaskNotifyGiveFromISR(TaskHandle_t xTaskToNotify, BaseType_t *pxHigherPriorityTaskWoken)
{
    if (xTaskToNotify == (TaskHandle_t)&s_owner_task_token) {
        s_owner_notify_count++;
    } else if (xTaskToNotify == (TaskHandle_t)&s_caller_task_token) {
        s_caller_notify_count++;
    }
    if (pxHigherPriorityTaskWoken != NULL) {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
}

uint32_t ulTaskNotifyTake(BaseType_t xClearCountOnExit, TickType_t xTicksToWait)
{
    uint32_t *counter = s_in_owner_task ? &s_owner_notify_count : &s_caller_notify_count;
    if (s_in_owner_task && xTicksToWait > 0U) {
        s_owner_blocking_notify_wait_count++;
    }
    uint32_t previous = *counter;
    if (xClearCountOnExit == pdTRUE) {
        *counter = 0U;
    } else if (*counter > 0U) {
        (*counter)--;
    }
    return previous;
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
static bool            s_simulate_txdone_on_tx_start = false;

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

esp_err_t sx1276_hal_reset(void)
{
    return ESP_OK;
}

esp_err_t sx1276_hal_verify_version(void)
{
    return ESP_OK;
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
    if (err == ESP_OK &&
        s_simulate_txdone_on_tx_start &&
        addr == SX1276_REG_OP_MODE &&
        val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX)) {
        sx1276_owner_dio0_isr(NULL);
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
        memset(buffer, 0xA5, len);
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
    spi_log_clear();
    spi_fault_clear();
    s_simulate_txdone_on_tx_start = false;

    sx1276_phy_config_t phy = make_phy_config(rf_tx_enabled, pa_path);
    assert(sx1276_owner_init(&phy) == ESP_OK);
    spi_log_clear();
}

static esp_err_t send_start_rx_cont(void)
{
    sx1276_owner_cmd_t cmd;
    memset(&cmd, 0, sizeof(cmd));
    cmd.type = SX1276_CMD_START_RX_CONT;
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
    assert(s_spi_log_count == 3U);

    assert(s_spi_log[0].kind == SPI_OP_WRITE_REG);
    assert(s_spi_log[0].addr == SX1276_REG_IRQ_FLAGS);
    assert(s_spi_log[0].val == 0xFFU);
    assert(s_spi_log[0].result == ESP_OK);

    assert(s_spi_log[1].kind == SPI_OP_RMW);
    assert(s_spi_log[1].addr == SX1276_REG_DIO_MAPPING_1);
    assert(s_spi_log[1].mask == SX1276_DIOMAPPING1_DIO0_MASK);
    assert(s_spi_log[1].val == SX1276_DIOMAPPING1_DIO0_RXDONE);
    assert(s_spi_log[1].result == ESP_OK);

    assert(s_spi_log[2].kind == SPI_OP_WRITE_REG);
    assert(s_spi_log[2].addr == SX1276_REG_OP_MODE);
    assert(s_spi_log[2].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_RXCONTINUOUS));
    assert(s_spi_log[2].result == ESP_OK);
}

static void enter_rx_cont_and_verify(void)
{
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_ACTIVE;

    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);
    assert(rssi == -97);
    assert(ctx == SX1276_CHANNEL_SAMPLE_IDLE);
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

    assert(send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50)) == ESP_FAIL);

    /* Verify SPI stopped at burst_write after STANDBY + FIFO_ADDR_PTR */
    assert(s_spi_log_count == 3U);
    assert(s_spi_log[0].kind == SPI_OP_WRITE_REG);
    assert(s_spi_log[0].addr == SX1276_REG_OP_MODE);
    assert(s_spi_log[0].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));
    assert(s_spi_log[1].kind == SPI_OP_WRITE_REG);
    assert(s_spi_log[1].addr == SX1276_REG_FIFO_ADDR_PTR);
    assert(s_spi_log[1].val == 0x80U);
    assert(s_spi_log[2].kind == SPI_OP_BURST_WRITE);
    assert(s_spi_log[2].addr == SX1276_REG_FIFO);
    assert(s_spi_log[2].result == ESP_FAIL);

    sx1276_diagnostics_t diag;
    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.spi_failures == 1U);
    assert(diag.tx_packets_sent == 0U);

    /* Mode MUST NOT remain stale RXCONT */
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_ERR_INVALID_STATE);

    /* Subsequent START_RX_CONT MUST re-program IRQ_FLAGS, DIO_MAPPING_1, OP_MODE */
    spi_fault_clear();
    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();

    /* RXCONT restored */
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);
    printf("PASSED\n");
}

/* =========================================================================
 * Test Scenario 2: SPI failures at every other TX step from RXCONT
 * ========================================================================= */

static void assert_tx_step_failure_and_recovery(spi_op_kind_t fault_kind,
                                                uint8_t fault_addr,
                                                bool match_val,
                                                uint8_t fault_val,
                                                size_t expected_spi_ops,
                                                bool simulate_txdone,
                                                uint32_t expected_blocking_waits)
{
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    s_simulate_txdone_on_tx_start = simulate_txdone;
    s_owner_blocking_notify_wait_count = 0U;

    const uint8_t payload[3] = {0xAAU, 0xBBU, 0xCCU};
    spi_fault_inject(fault_kind, fault_addr, match_val, fault_val, 0U, ESP_FAIL);

    assert(send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50)) == ESP_FAIL);
    assert(s_spi_log_count == expected_spi_ops);
    assert(s_spi_log[expected_spi_ops - 1U].result == ESP_FAIL);
    assert(s_owner_blocking_notify_wait_count == expected_blocking_waits);

    sx1276_diagnostics_t diag;
    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.spi_failures == 1U);
    assert(diag.tx_packets_sent == 0U);

    /* s_current_mode MUST NOT be RXCONT (nor TX) */
    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_ERR_INVALID_STATE);

    /* Clearing fault and calling START_RX_CONT MUST fully reprogram RXCONT */
    spi_fault_clear();
    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);
}

static void test_tx_spi_failures_all_steps_from_rxcont(void)
{
    printf("Running %s ... ", __func__);

    /* Step 1: OP_MODE = STANDBY fails */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_OP_MODE,
        true,
        (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY),
        1U,
        false,
        0U);

    /* Step 2: FIFO_ADDR_PTR fails */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_FIFO_ADDR_PTR,
        true,
        0x80U,
        2U,
        false,
        0U);

    /* Step 4: PAYLOAD_LENGTH fails */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_PAYLOAD_LENGTH,
        false,
        0U,
        4U,
        false,
        0U);

    /* Step 5: DIO_MAPPING_1 (TxDone) fails */
    assert_tx_step_failure_and_recovery(
        SPI_OP_RMW,
        SX1276_REG_DIO_MAPPING_1,
        true,
        SX1276_DIOMAPPING1_DIO0_TXDONE,
        5U,
        false,
        0U);

    /* Step 7: OP_MODE = TX fails — MUST return immediately without waiting for TxDone */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_OP_MODE,
        true,
        (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX),
        6U,
        true,
        0U);

    /* Step 9: IRQ_FLAGS = TXDONE clear fails after TxDone notification */
    assert_tx_step_failure_and_recovery(
        SPI_OP_WRITE_REG,
        SX1276_REG_IRQ_FLAGS,
        true,
        SX1276_IRQ_TXDONE,
        7U,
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
    assert(send_start_rx_cont() == ESP_OK);
    assert(s_spi_log_count == 0U);

    int16_t rssi = 0;
    sx1276_channel_sample_context_t ctx = SX1276_CHANNEL_SAMPLE_IDLE;
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);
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
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_ERR_INVALID_STATE);

    spi_log_clear();
    spi_fault_inject(fault_kind, fault_addr, true, fault_val, 0U, ESP_FAIL);

    assert(send_start_rx_cont() == ESP_FAIL);
    assert(s_spi_log_count == expected_spi_ops);
    assert(s_spi_log[expected_spi_ops - 1U].result == ESP_FAIL);

    sx1276_diagnostics_t diag;
    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.spi_failures == 1U);

    /* Mode MUST NOT have transitioned to RXCONT */
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_ERR_INVALID_STATE);

    /* Retry after clearing fault succeeds and enters RXCONT */
    spi_fault_clear();
    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);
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

    /* 5a. !rf_tx_enabled */
    owner_setup(false, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    assert(send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50)) == ESP_ERR_NOT_SUPPORTED);
    assert(s_spi_log_count == 0U);
    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.tx_fail_closed_blocked == 1U);
    assert(diag.spi_failures == 0U);
    assert(diag.tx_packets_sent == 0U);
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);

    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert(s_spi_log_count == 0U);

    /* 5b. pa_path == SX1276_PA_PATH_UNKNOWN */
    owner_setup(true, SX1276_PA_PATH_UNKNOWN);
    enter_rx_cont_and_verify();

    assert(send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50)) == ESP_ERR_NOT_SUPPORTED);
    assert(s_spi_log_count == 0U);
    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.tx_fail_closed_blocked == 1U);
    assert(diag.spi_failures == 0U);
    assert(diag.tx_packets_sent == 0U);
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);

    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert(s_spi_log_count == 0U);

    /* 5c. payload == NULL or length == 0 */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    assert(send_tx(NULL, 4U, pdMS_TO_TICKS(50)) == ESP_ERR_INVALID_ARG);
    assert(s_spi_log_count == 0U);
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);

    spi_log_clear();
    assert(send_tx(payload, 0U, pdMS_TO_TICKS(50)) == ESP_ERR_INVALID_ARG);
    assert(s_spi_log_count == 0U);
    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.tx_fail_closed_blocked == 0U);
    assert(diag.spi_failures == 0U);
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);

    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert(s_spi_log_count == 0U);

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

    /* 6a. Happy path TX from RXCONT */
    owner_setup(true, SX1276_PA_PATH_BOOST);
    enter_rx_cont_and_verify();

    s_simulate_txdone_on_tx_start = true;
    s_owner_blocking_notify_wait_count = 0U;
    assert(send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50)) == ESP_OK);

    assert(s_owner_blocking_notify_wait_count == 1U);
    assert(s_spi_log_count == 7U);
    assert(s_spi_log[0].kind == SPI_OP_WRITE_REG && s_spi_log[0].addr == SX1276_REG_OP_MODE &&
           s_spi_log[0].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));
    assert(s_spi_log[1].kind == SPI_OP_WRITE_REG && s_spi_log[1].addr == SX1276_REG_FIFO_ADDR_PTR &&
           s_spi_log[1].val == 0x80U);
    assert(s_spi_log[2].kind == SPI_OP_BURST_WRITE && s_spi_log[2].addr == SX1276_REG_FIFO &&
           s_spi_log[2].len == sizeof(payload) &&
           memcmp(s_spi_log[2].data, payload, sizeof(payload)) == 0);
    assert(s_spi_log[3].kind == SPI_OP_WRITE_REG && s_spi_log[3].addr == SX1276_REG_PAYLOAD_LENGTH &&
           s_spi_log[3].val == (uint8_t)sizeof(payload));
    assert(s_spi_log[4].kind == SPI_OP_RMW && s_spi_log[4].addr == SX1276_REG_DIO_MAPPING_1 &&
           s_spi_log[4].mask == SX1276_DIOMAPPING1_DIO0_MASK &&
           s_spi_log[4].val == SX1276_DIOMAPPING1_DIO0_TXDONE);
    assert(s_spi_log[5].kind == SPI_OP_WRITE_REG && s_spi_log[5].addr == SX1276_REG_OP_MODE &&
           s_spi_log[5].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX));
    assert(s_spi_log[6].kind == SPI_OP_WRITE_REG && s_spi_log[6].addr == SX1276_REG_IRQ_FLAGS &&
           s_spi_log[6].val == SX1276_IRQ_TXDONE);

    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.tx_packets_sent == 1U);
    assert(diag.spi_failures == 0U);
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_ERR_INVALID_STATE);

    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);

    /* 6b. TX timeout recovery (no DIO0 notification) */
    spi_log_clear();
    s_simulate_txdone_on_tx_start = false;
    s_owner_blocking_notify_wait_count = 0U;
    assert(send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50)) == ESP_ERR_TIMEOUT);

    assert(s_owner_blocking_notify_wait_count == 1U);
    assert(s_spi_log_count == 8U);
    assert(s_spi_log[5].kind == SPI_OP_WRITE_REG && s_spi_log[5].addr == SX1276_REG_OP_MODE &&
           s_spi_log[5].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_TX));
    assert(s_spi_log[6].kind == SPI_OP_WRITE_REG && s_spi_log[6].addr == SX1276_REG_OP_MODE &&
           s_spi_log[6].val == (SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY));
    assert(s_spi_log[7].kind == SPI_OP_WRITE_REG && s_spi_log[7].addr == SX1276_REG_IRQ_FLAGS &&
           s_spi_log[7].val == SX1276_IRQ_TXDONE);

    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.tx_packets_sent == 1U);
    assert(diag.spi_failures == 0U);
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_ERR_INVALID_STATE);

    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);

    /* 6c. TX timeout recovery where recovery SPI write fails -> increments spi_failures */
    spi_log_clear();
    s_simulate_txdone_on_tx_start = false;
    spi_fault_inject(SPI_OP_WRITE_REG,
                     SX1276_REG_OP_MODE,
                     true,
                     (uint8_t)(SX1276_OPMODE_LONGRANGEMODE_LORA | SX1276_OPMODE_STANDBY),
                     1U, /* skip step 1 STANDBY; fail timeout recovery STANDBY */
                     ESP_FAIL);
    assert(send_tx(payload, (uint8_t)sizeof(payload), pdMS_TO_TICKS(50)) == ESP_ERR_TIMEOUT);
    assert(sx1276_owner_get_diagnostics(&diag) == ESP_OK);
    assert(diag.spi_failures == 1U);
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_ERR_INVALID_STATE);

    spi_fault_clear();
    spi_log_clear();
    assert(send_start_rx_cont() == ESP_OK);
    assert_rx_cont_reprogram_spi_sequence();
    assert(send_read_channel_rssi(&rssi, &ctx) == ESP_OK);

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
    (void)sx1276_owner_deinit();
    printf("=== ALL SX1276 Radio Owner Unit Tests PASSED ===\n");
    return 0;
}
