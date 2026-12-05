-- Migration 000010: Allow WAITING and HANDSHAKE_FAIL statuses in node_health
-- Project: LoRa-P2P-Hybrid-TDMA-MVP (Issue #487)

ALTER TABLE node_health
    DROP CONSTRAINT IF EXISTS chk_node_health_status;

ALTER TABLE node_health
    ADD CONSTRAINT chk_node_health_status
    CHECK (health_status IN ('ONLINE', 'OFFLINE', 'UNKNOWN', 'WAITING', 'HANDSHAKE_FAIL'));
