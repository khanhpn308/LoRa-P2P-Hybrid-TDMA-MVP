#pragma once

#include <stddef.h>
#include <stdint.h>

/* Host unit-test sdkconfig, ESP-IDF driver, and FreeRTOS definitions for gateway_radio_bridge. */

#define CONFIG_SX1276_HOST_RX_BUFFER_SIZE 128U

typedef int gpio_num_t;

typedef void *spi_device_handle_t;
typedef int spi_host_device_t;

typedef uint32_t TickType_t;
typedef int32_t BaseType_t;
typedef uint32_t UBaseType_t;
typedef uint8_t StackType_t;

typedef struct {
    uint32_t dummy;
} StaticTask_t;

typedef void *TaskHandle_t;
typedef void (*TaskFunction_t)(void *);

#define pdMS_TO_TICKS(ms) ((TickType_t)(ms))

void vTaskDelay(TickType_t xTicksToDelay);

TaskHandle_t xTaskCreateStatic(TaskFunction_t pxTaskCode,
                               const char *const pcName,
                               uint32_t ulStackDepth,
                               void *const pvParameters,
                               UBaseType_t uxPriority,
                               StackType_t *const puxStackBuffer,
                               StaticTask_t *const pxTaskBuffer);
