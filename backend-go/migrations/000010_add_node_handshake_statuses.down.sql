-- Rollback Migration 000010: Restore original node_health health_status CHECK constraint

UPDATE node_health
SET health_status = 'UNKNOWN',
    updated_at = CURRENT_TIMESTAMP
WHERE health_status IN ('WAITING', 'HANDSHAKE_FAIL');

ALTER TABLE node_health
    DROP CONSTRAINT IF EXISTS chk_node_health_status;

ALTER TABLE node_health
    ADD CONSTRAINT chk_node_health_status
    CHECK (health_status IN ('ONLINE', 'OFFLINE', 'UNKNOWN'));
