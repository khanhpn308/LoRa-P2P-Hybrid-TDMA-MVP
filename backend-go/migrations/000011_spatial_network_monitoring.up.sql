-- Migration 000011: Real-time Spatial Network Monitoring, Zones, Calibration & 5-Tier Composite-FK Placements
-- Project: LoRa-P2P-Hybrid-TDMA-MVP
-- Authority: Spatial Network Monitoring Epic (#542, DEC-R0-02..05, DEC-R0-10, Gate R2 5-Tier Composite-FK Schema)

-- 0. Canonical gateways registry backfill & hard FK from node_health
INSERT INTO gateways (gateway_id, name, location)
SELECT DISTINCT src.gateway_id, CONCAT('Trạm điều hành ', src.gateway_id), 'Khu vực chung'
FROM (
    SELECT gateway_id FROM gateway_status
    UNION SELECT gateway_id FROM gateway_channel_allocations
    UNION SELECT gateway_id FROM node_health
    UNION SELECT gateway_id FROM device_join_requests
) AS src
WHERE src.gateway_id ~ '^[A-Za-z0-9_-]{1,32}$'
ON CONFLICT (gateway_id) DO NOTHING;

ALTER TABLE gateways
    DROP CONSTRAINT IF EXISTS chk_gateways_id_pattern,
    ADD CONSTRAINT chk_gateways_id_pattern CHECK (gateway_id ~ '^[A-Za-z0-9_-]{1,32}$');

ALTER TABLE node_health
    DROP CONSTRAINT IF EXISTS fk_node_health_gateway,
    ADD CONSTRAINT fk_node_health_gateway
        FOREIGN KEY (gateway_id) REFERENCES gateways(gateway_id) ON DELETE CASCADE;

-- 1. Floorplan maps catalog & 2-point CAD calibration state
CREATE TABLE IF NOT EXISTS spatial_maps (
    id BIGSERIAL PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    description VARCHAR(512) NOT NULL DEFAULT '',
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
    image_rel_path VARCHAR(255) NOT NULL,
    image_mime_type VARCHAR(32) NOT NULL,
    image_width_px INT NOT NULL,
    image_height_px INT NOT NULL,
    image_size_bytes BIGINT NOT NULL,
    image_sha256 CHAR(64) NOT NULL,
    calibration_status VARCHAR(16) NOT NULL DEFAULT 'UNCONFIGURED',
    cal_point_a_x_norm FLOAT8,
    cal_point_a_y_norm FLOAT8,
    cal_point_b_x_norm FLOAT8,
    cal_point_b_y_norm FLOAT8,
    cal_real_distance_m FLOAT8,
    cal_scale_m_per_px FLOAT8,
    placement_review_required BOOLEAN NOT NULL DEFAULT FALSE,
    revision BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    archived_at TIMESTAMPTZ,
    CONSTRAINT chk_spatial_maps_name_nonempty CHECK (char_length(btrim(name)) >= 1),
    CONSTRAINT chk_spatial_maps_status CHECK (status IN ('ACTIVE', 'ARCHIVED')),
    CONSTRAINT chk_spatial_maps_mime CHECK (image_mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
    CONSTRAINT chk_spatial_maps_dimensions CHECK (
        image_width_px BETWEEN 1 AND 8192
        AND image_height_px BETWEEN 1 AND 8192
        AND (CAST(image_width_px AS BIGINT) * CAST(image_height_px AS BIGINT)) <= 50000000
    ),
    CONSTRAINT chk_spatial_maps_file_size CHECK (image_size_bytes BETWEEN 1 AND 15728640),
    CONSTRAINT chk_spatial_maps_sha256 CHECK (image_sha256 ~ '^[0-9a-f]{64}$'),
    CONSTRAINT chk_spatial_maps_cal_status CHECK (calibration_status IN ('UNCONFIGURED', 'VALID', 'STALE')),
    CONSTRAINT chk_spatial_maps_cal_consistency CHECK (
        (
            calibration_status = 'UNCONFIGURED'
            AND cal_point_a_x_norm IS NULL
            AND cal_point_a_y_norm IS NULL
            AND cal_point_b_x_norm IS NULL
            AND cal_point_b_y_norm IS NULL
            AND cal_real_distance_m IS NULL
            AND cal_scale_m_per_px IS NULL
        )
        OR (
            calibration_status IN ('VALID', 'STALE')
            AND cal_point_a_x_norm BETWEEN 0.0 AND 1.0
            AND cal_point_a_y_norm BETWEEN 0.0 AND 1.0
            AND cal_point_b_x_norm BETWEEN 0.0 AND 1.0
            AND cal_point_b_y_norm BETWEEN 0.0 AND 1.0
            AND cal_real_distance_m > 0.0
            AND cal_scale_m_per_px > 0.0
        )
    ),
    CONSTRAINT chk_spatial_maps_revision CHECK (revision >= 1)
);

CREATE INDEX IF NOT EXISTS idx_spatial_maps_status_updated
    ON spatial_maps (status, updated_at DESC, id ASC);

-- 2. Non-overlapping planar zones per map with UNIQUE(map_id, id) for composite zone FK
CREATE TABLE IF NOT EXISTS spatial_zones (
    id BIGSERIAL PRIMARY KEY,
    map_id BIGINT NOT NULL,
    name VARCHAR(128) NOT NULL,
    description VARCHAR(512) NOT NULL DEFAULT '',
    kind VARCHAR(16) NOT NULL,
    color VARCHAR(16) NOT NULL DEFAULT '#2563EB',
    vertices_json JSONB NOT NULL,
    revision BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_spatial_zones_map FOREIGN KEY (map_id) REFERENCES spatial_maps(id) ON DELETE CASCADE,
    CONSTRAINT uq_spatial_zones_map_zone UNIQUE (map_id, id),
    CONSTRAINT chk_spatial_zones_name_nonempty CHECK (char_length(btrim(name)) >= 1),
    CONSTRAINT chk_spatial_zones_kind CHECK (kind IN ('RECTANGLE', 'POLYGON')),
    CONSTRAINT chk_spatial_zones_color CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
    CONSTRAINT chk_spatial_zones_vertices_array CHECK (
        jsonb_typeof(vertices_json) = 'array'
        AND jsonb_array_length(vertices_json) BETWEEN 3 AND 256
    ),
    CONSTRAINT chk_spatial_zones_revision CHECK (revision >= 1)
);

CREATE INDEX IF NOT EXISTS idx_spatial_zones_map_order
    ON spatial_zones (map_id, id ASC);

-- 3. Gateway physical placement & map binding (0..1 map per gateway; supports UNPLACED & PLACED)
CREATE TABLE IF NOT EXISTS gateway_spatial_placements (
    gateway_id VARCHAR(64) PRIMARY KEY,
    map_id BIGINT NOT NULL,
    x_norm FLOAT8,
    y_norm FLOAT8,
    revision BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_gw_spatial_gateway FOREIGN KEY (gateway_id)
        REFERENCES gateways(gateway_id) ON DELETE CASCADE,
    CONSTRAINT fk_gw_spatial_map FOREIGN KEY (map_id)
        REFERENCES spatial_maps(id) ON DELETE RESTRICT,
    CONSTRAINT uq_gw_spatial_gateway_map UNIQUE (gateway_id, map_id),
    CONSTRAINT chk_gw_spatial_coords_paired CHECK ((x_norm IS NULL) = (y_norm IS NULL)),
    CONSTRAINT chk_gw_spatial_x_norm CHECK (x_norm IS NULL OR (x_norm BETWEEN 0.0 AND 1.0)),
    CONSTRAINT chk_gw_spatial_y_norm CHECK (y_norm IS NULL OR (y_norm BETWEEN 0.0 AND 1.0)),
    CONSTRAINT chk_gw_spatial_revision CHECK (revision >= 1)
);

CREATE INDEX IF NOT EXISTS idx_gw_spatial_placements_map_id
    ON gateway_spatial_placements (map_id);

-- 4. Node physical placement & UNPLACED tray state with 4-way Composite FKs (PostgreSQL 16)
CREATE TABLE IF NOT EXISTS node_spatial_placements (
    gateway_id VARCHAR(64) NOT NULL,
    node_id INT NOT NULL,
    network_id BIGINT NOT NULL DEFAULT 1,
    device_mac_bytes BYTEA NOT NULL,
    device_mac CHAR(12) NOT NULL,
    map_id BIGINT NOT NULL,
    x_norm FLOAT8,
    y_norm FLOAT8,
    zone_id BIGINT,
    revision BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT pk_node_spatial_placements PRIMARY KEY (gateway_id, node_id),
    CONSTRAINT fk_node_spatial_node_health FOREIGN KEY (gateway_id, node_id)
        REFERENCES node_health(gateway_id, node_id) ON DELETE CASCADE,
    CONSTRAINT fk_node_spatial_device FOREIGN KEY (network_id, device_mac_bytes)
        REFERENCES devices(network_id, device_mac) ON DELETE CASCADE,
    CONSTRAINT fk_node_spatial_gateway_map FOREIGN KEY (gateway_id, map_id)
        REFERENCES gateway_spatial_placements(gateway_id, map_id)
        ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT fk_node_spatial_map FOREIGN KEY (map_id)
        REFERENCES spatial_maps(id) ON DELETE RESTRICT,
    CONSTRAINT fk_node_spatial_map_zone FOREIGN KEY (map_id, zone_id)
        REFERENCES spatial_zones(map_id, id) ON DELETE SET NULL (zone_id),
    CONSTRAINT chk_node_spatial_node_id CHECK (node_id BETWEEN 1 AND 254),
    CONSTRAINT chk_node_spatial_mac_len CHECK (octet_length(device_mac_bytes) = 6),
    CONSTRAINT chk_node_spatial_mac_hex_match CHECK (
        device_mac ~ '^[0-9a-f]{12}$' AND encode(device_mac_bytes, 'hex') = device_mac
    ),
    CONSTRAINT chk_node_spatial_coords_paired CHECK ((x_norm IS NULL) = (y_norm IS NULL)),
    CONSTRAINT chk_node_spatial_x_norm CHECK (x_norm IS NULL OR (x_norm BETWEEN 0.0 AND 1.0)),
    CONSTRAINT chk_node_spatial_y_norm CHECK (y_norm IS NULL OR (y_norm BETWEEN 0.0 AND 1.0)),
    CONSTRAINT chk_node_spatial_unplaced_unzoned CHECK (x_norm IS NOT NULL OR zone_id IS NULL),
    CONSTRAINT chk_node_spatial_revision CHECK (revision >= 1)
);

CREATE INDEX IF NOT EXISTS idx_node_spatial_placements_map_id
    ON node_spatial_placements (map_id);
CREATE INDEX IF NOT EXISTS idx_node_spatial_placements_zone_id
    ON node_spatial_placements (map_id, zone_id);
CREATE INDEX IF NOT EXISTS idx_node_spatial_placements_mac
    ON node_spatial_placements (device_mac);
