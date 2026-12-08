-- Rollback Migration 000011: Drop Spatial Network Monitoring tables in reverse dependency order
-- and remove canonical gateways FK constraints added in 000011.

DROP TABLE IF EXISTS node_spatial_placements;
DROP TABLE IF EXISTS gateway_spatial_placements;
DROP TABLE IF EXISTS spatial_zones;
DROP TABLE IF EXISTS spatial_maps;

ALTER TABLE node_health DROP CONSTRAINT IF EXISTS fk_node_health_gateway;
ALTER TABLE gateways DROP CONSTRAINT IF EXISTS chk_gateways_id_pattern;
