#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include "esp_err.h"
#include "node_event_fifo.h"

#ifdef __cplusplus
extern "C" {
#endif

/** @brief Bounded ACK reception window duration in milliseconds after UP_EVENT TxDone. */
#define NODE_EVENT_ACK_RX_WINDOW_MS       (800U)

/** @brief Maximum foreign/invalid RF frames ignored within a single ACK RX window (ERR-002). */
#define NODE_EVENT_ACK_MAX_IGNORED_FRAMES (16U)

/**
 * @brief Node MAC Configuration structure for Pure CAD CSMA/CA.
 */
typedef struct {
    uint8_t node_id;
    uint8_t gw_id;
    uint8_t session_sel;
    uint8_t session_nonce_prefix[8];
    uint8_t k_session_up[16];
    uint8_t k_session_down[16];
} node_mac_config_t;

/**
 * @brief Terminal outcome classification for an extended CAD + ARQ event TX session.
 */
typedef enum {
    NODE_EVENT_TX_OUTCOME_NONE = 0,       /**< No pending event in FIFO */
    NODE_EVENT_TX_OUTCOME_ACKED,          /**< Verified DOWN_EVENT_ACK received and dequeued */
    NODE_EVENT_TX_OUTCOME_REVOKED,        /**< Verified DOWN_REVOKE received (Normal mode only) */
    NODE_EVENT_TX_OUTCOME_CAD_EXHAUSTED,  /**< Channel persistently busy across CAD retries */
    NODE_EVENT_TX_OUTCOME_TX_EXHAUSTED,   /**< ARQ tx_max attempts exhausted without valid ACK */
    NODE_EVENT_TX_OUTCOME_ERROR,          /**< Encryption, FIFO, counter rollover, or internal error */
} node_event_tx_outcome_t;

/**
 * @brief Optional behavior overrides for node_cad_event_tx_and_ack_ex().
 *
 * Passing NULL uses Normal mode defaults (ack_only_downlink = false,
 * discard_head_on_failure = false).
 */
typedef struct {
    bool ack_only_downlink;        /**< Accept only verified DOWN_EVENT_ACK; drop all other downlinks */
    bool discard_head_on_failure;  /**< Discard FIFO head on CAD/TX/crypto failure instead of retaining */
} node_event_tx_options_t;

/**
 * @brief Detailed telemetry and outcome for node_cad_event_tx_and_ack_ex().
 */
typedef struct {
    bool event_acked;                 /**< True ONLY if DOWN_EVENT_ACK verified and dequeued from FIFO */
    node_event_tx_outcome_t outcome;  /**< Terminal outcome of the TX session */
    uint32_t tx_attempts;             /**< Number of RF TX attempts executed in this session */
    uint32_t cad_attempts;            /**< Number of CAD probes executed in this session */
} node_event_tx_result_t;

/**
 * @brief Extended CAD CSMA/CA + Stop-and-Wait ARQ event transmission with selectable policy and detailed result.
 *
 * Task-context only (calls SX1276 Radio Owner APIs and backoff sleep). Caller retains ownership
 * of cfg, fifo, inout_uplink_counter, options, and out_result for the duration of the call.
 *
 * @param[in]     cfg                  Pointer to node MAC configuration (non-NULL).
 * @param[in,out] fifo                 Pointer to persistent node event FIFO (non-NULL).
 * @param[in,out] inout_uplink_counter Pointer to monotonic uplink frame counter (non-NULL, incremented once per session).
 * @param[in]     options              Optional behavioral overrides (NULL => Normal mode defaults).
 * @param[out]    out_result           Pointer to session result struct, always zero-initialized (non-NULL).
 * @return ESP_OK on valid ACK received and dequeued or when FIFO has no pending event,
 *         ESP_ERR_INVALID_ARG if required pointer arguments are NULL,
 *         ESP_ERR_INVALID_STATE if revoked in Normal mode or uplink counter would roll over,
 *         ESP_ERR_TIMEOUT if CAD or ARQ retries exhausted without valid ACK,
 *         or underlying error code on crypto/FIFO failure.
 */
esp_err_t node_cad_event_tx_and_ack_ex(const node_mac_config_t *cfg,
                                       node_event_fifo_t *fifo,
                                       uint32_t *inout_uplink_counter,
                                       const node_event_tx_options_t *options,
                                       node_event_tx_result_t *out_result);

/**
 * @brief Transmit pending event via CAD CSMA/CA and wait for DOWN_EVENT_ACK with Stop-and-Wait ARQ.
 *
 * Encapsulates UP_EVENT assembly, AES-CCM* encryption, exponential random CAD backoff,
 * transmission, and ACK reception / ARQ retry loop. If DOWN_REVOKE is received and verified,
 * returns ESP_ERR_INVALID_STATE.
 *
 * @param[in] cfg Pointer to node MAC configuration (non-NULL).
 * @param[in,out] fifo Pointer to persistent node event FIFO (non-NULL).
 * @param[in,out] inout_uplink_counter Pointer to uplink frame counter (non-NULL, incremented on TX).
 * @param[out] out_event_acked Pointer to boolean set to true ONLY if a matching DOWN_EVENT_ACK
 *                            was cryptographically verified and successfully dequeued from FIFO (non-NULL).
 * @return ESP_OK on valid ACK received and event dequeued, or when no pending event,
 *         ESP_ERR_INVALID_STATE if node was revoked via DOWN_REVOKE,
 *         ESP_ERR_TIMEOUT if CAD or ARQ retries exhausted without ACK,
 *         or error code on failure.
 */
esp_err_t node_cad_event_tx_and_ack(const node_mac_config_t *cfg,
                                    node_event_fifo_t *fifo,
                                    uint32_t *inout_uplink_counter,
                                    bool *out_event_acked);

/**
 * @brief Transmit UP_HEARTBEAT_ACK packet to Gateway.
 *
 * @param[in] node_id Sensor node ID.
 * @param[in] seq Heartbeat sequence number received or timestamp.
 * @return ESP_OK on success, or error code on radio TX failure.
 */
esp_err_t node_send_heartbeat_ack(uint8_t node_id, uint16_t seq);

/**
 * @brief Listen for Gateway DOWN_HEARTBEAT_PROBE and respond with UP_HEARTBEAT_ACK.
 *
 * If DOWN_HEARTBEAT_PROBE is received, delays for slotted backoff (node_id * 40 ms),
 * transmits UP_HEARTBEAT_ACK, and listens for DOWN_REVOKE (400 ms).
 *
 * @param[in] cfg Pointer to node MAC configuration (non-NULL).
 * @param[in] wait_ms Time to wait for probe in milliseconds.
 * @return ESP_OK on probe received and ACK sent,
 *         ESP_ERR_INVALID_STATE if node was revoked during revoke listen,
 *         ESP_ERR_TIMEOUT if no probe received within wait_ms,
 *         or error code on failure.
 */
esp_err_t node_listen_and_respond_probe(const node_mac_config_t *cfg, uint32_t wait_ms);

/**
 * @brief Open a single RX window to listen for DOWN_REVOKE message from Gateway.
 *
 * @param[in] cfg Pointer to node MAC configuration (non-NULL).
 * @param[in] wait_ms RX window timeout in milliseconds.
 * @param[out] out_revoked Set to true if DOWN_REVOKE was successfully decrypted and verified.
 * @return ESP_OK on check completion, or error code on invalid args / radio failure.
 */
esp_err_t node_listen_downlink_revoke(const node_mac_config_t *cfg, uint32_t wait_ms, bool *out_revoked);

#ifdef __cplusplus
}
#endif
