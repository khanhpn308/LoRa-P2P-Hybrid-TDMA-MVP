/**
 * Semantic Visualization Token Dictionary & Style Resolvers.
 * Harmonizes clients/DESIGN.md v2.0 Zero-Shadow tokens with canvas-scoped contrast halos,
 * non-destructive BaseMapLayer backdrop filters, redundant connection status patterns,
 * packet severity styling, RSSI quality tiers, and 4-tier LOD optical sizing.
 *
 * Pure TypeScript (100% DOM-free & JSX-free; explicit .ts relative imports).
 */

import type {
  AlertSeverity,
  GatewayMode,
  NodeStatus,
} from "../../../types/api.ts";
import type {
  VizLodTier,
  VizMapBackdropMode,
  VizRssiQualityTier,
  VizThemeMode,
} from "./contracts.ts";

// ==========================================
// 1. Light & Dark Theme Token Dictionary
// ==========================================

export interface VizThemeTokens {
  theme: VizThemeMode;
  canvasBg: string;
  surfaceBg: string;
  chromeBg: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  interactive: string;
  selectionTint: string;
  stateActive: string;
  stateConnected: string;
  stateWarning: string;
  stateCritical: string;
  stateOffline: string;
  // Canvas-scoped arbitrary-floorplan contrast kit
  markerHalo: string;
  markerOuterStroke: string;
  linkIdleStroke: string;
  linkIdleOpacity: number;
  linkOfflineOpacity: number;
  linkDimmedOpacity: number;
  linkCasingStroke: string;
  linkCasingOpacity: number;
  pillBg: string;
  pillBorder: string;
}

export const VIZ_THEME_TOKENS: Readonly<Record<VizThemeMode, VizThemeTokens>> = {
  light: {
    theme: "light",
    canvasBg: "#F5F7FA",
    surfaceBg: "#FFFFFF",
    chromeBg: "#FFFFFF",
    border: "#E2E8F0",
    textPrimary: "#0F172A",
    textSecondary: "#475569",
    interactive: "#2563EB",
    selectionTint: "#DBEAFE",
    stateActive: "#15803D",
    stateConnected: "#1D4ED8",
    stateWarning: "#A16207",
    stateCritical: "#B91C1C",
    stateOffline: "#64748B",
    markerHalo: "#FFFFFF",
    markerOuterStroke: "#CBD5E1",
    linkIdleStroke: "#64748B",
    linkIdleOpacity: 0.36,
    linkOfflineOpacity: 0.24,
    linkDimmedOpacity: 0.16,
    linkCasingStroke: "#FFFFFF",
    linkCasingOpacity: 0.78,
    pillBg: "rgba(255, 255, 255, 0.94)",
    pillBorder: "#E2E8F0",
  },
  dark: {
    theme: "dark",
    canvasBg: "#0B1220",
    surfaceBg: "#172335",
    chromeBg: "#111C2E",
    border: "#334155",
    textPrimary: "#F8FAFC",
    textSecondary: "#CBD5E1",
    interactive: "#93C5FD",
    selectionTint: "#1E3A5F",
    stateActive: "#4ADE80",
    stateConnected: "#93C5FD",
    stateWarning: "#FBBF24",
    stateCritical: "#F87171",
    stateOffline: "#94A3B8",
    markerHalo: "#0B1220",
    markerOuterStroke: "#475569",
    linkIdleStroke: "#94A3B8",
    linkIdleOpacity: 0.38,
    linkOfflineOpacity: 0.24,
    linkDimmedOpacity: 0.16,
    linkCasingStroke: "#0B1220",
    linkCasingOpacity: 0.82,
    pillBg: "rgba(23, 35, 53, 0.94)",
    pillBorder: "#334155",
  },
};

export function getVizThemeTokens(theme: VizThemeMode): VizThemeTokens {
  return VIZ_THEME_TOKENS[theme];
}

// ==========================================
// 2. Non-Destructive BaseMapLayer Backdrop Modes
// ==========================================

export interface VizMapBackdropFilterSpec {
  mode: VizMapBackdropMode;
  cssFilter: string;
  scrimColor: string;
  scrimOpacity: number;
  labelVi: string;
  labelEn: string;
}

export function resolveMapBackdropFilter(
  mode: VizMapBackdropMode,
  theme: VizThemeMode
): VizMapBackdropFilterSpec {
  if (mode === "muted") {
    return theme === "light"
      ? {
          mode,
          cssFilter: "grayscale(38%) contrast(94%) opacity(0.86)",
          scrimColor: "#F5F7FA",
          scrimOpacity: 0.08,
          labelVi: "Dịu nền CAD",
          labelEn: "Muted (CAD)",
        }
      : {
          mode,
          cssFilter: "grayscale(42%) brightness(0.78) contrast(95%)",
          scrimColor: "#0B1220",
          scrimOpacity: 0.18,
          labelVi: "Dịu nền CAD",
          labelEn: "Muted (CAD)",
        };
  }

  if (mode === "dimmed") {
    return theme === "light"
      ? {
          mode,
          cssFilter: "grayscale(55%) opacity(0.68)",
          scrimColor: "#F5F7FA",
          scrimOpacity: 0.22,
          labelVi: "Giảm sáng cao",
          labelEn: "Dimmed",
        }
      : {
          mode,
          cssFilter: "grayscale(55%) brightness(0.56) saturate(0.72)",
          scrimColor: "#0B1220",
          scrimOpacity: 0.34,
          labelVi: "Giảm sáng cao",
          labelEn: "Dimmed",
        };
  }

  return {
    mode: "original",
    cssFilter: "none",
    scrimColor: "transparent",
    scrimOpacity: 0,
    labelVi: "Nguyên bản",
    labelEn: "Original",
  };
}

// ==========================================
// 3. Connection Status Tokens (Redundant Shape + Color)
// ==========================================

export type VizNodeRingPattern =
  | "solid"
  | "hollow-dot"
  | "notch-alert"
  | "dashed-hollow";

export interface VizNodeStatusStyle {
  status: NodeStatus;
  primaryColor: string;
  coreFillColor: string;
  rimStrokeColor: string;
  ringPattern: VizNodeRingPattern;
  markerOpacity: number;
  idleLinkDashArray: string | null;
  isOnline: boolean;
  labelVi: string;
  labelEn: string;
}

export function resolveNodeStatusTokens(
  status: NodeStatus,
  theme: VizThemeMode
): VizNodeStatusStyle {
  const t = VIZ_THEME_TOKENS[theme];

  switch (status) {
    case "ONLINE":
      return {
        status,
        primaryColor: t.stateActive,
        coreFillColor: t.stateActive,
        rimStrokeColor: t.stateActive,
        ringPattern: "solid",
        markerOpacity: 1.0,
        idleLinkDashArray: null,
        isOnline: true,
        labelVi: "Trực tuyến",
        labelEn: "Online",
      };
    case "WAITING":
      return {
        status,
        primaryColor: t.stateWarning,
        coreFillColor: t.surfaceBg,
        rimStrokeColor: t.stateWarning,
        ringPattern: "hollow-dot",
        markerOpacity: 1.0,
        idleLinkDashArray: "4 3",
        isOnline: false,
        labelVi: "Chờ xác nhận",
        labelEn: "Waiting",
      };
    case "HANDSHAKE_FAIL":
      return {
        status,
        primaryColor: t.stateCritical,
        coreFillColor: t.surfaceBg,
        rimStrokeColor: t.stateCritical,
        ringPattern: "notch-alert",
        markerOpacity: 1.0,
        idleLinkDashArray: "3 3",
        isOnline: false,
        labelVi: "Lỗi bắt tay",
        labelEn: "Handshake Fail",
      };
    case "UNSYNCED":
      return {
        status,
        primaryColor: t.stateOffline,
        coreFillColor: t.surfaceBg,
        rimStrokeColor: t.stateOffline,
        ringPattern: "dashed-hollow",
        markerOpacity: 0.78,
        idleLinkDashArray: "3 4",
        isOnline: false,
        labelVi: "Chưa đồng bộ",
        labelEn: "Unsynced",
      };
    case "UNKNOWN":
      return {
        status,
        primaryColor: t.stateOffline,
        coreFillColor: t.surfaceBg,
        rimStrokeColor: t.stateOffline,
        ringPattern: "dashed-hollow",
        markerOpacity: 0.75,
        idleLinkDashArray: "2 4",
        isOnline: false,
        labelVi: "Không rõ",
        labelEn: "Unknown",
      };
    case "OFFLINE":
    default:
      return {
        status: "OFFLINE",
        primaryColor: t.stateOffline,
        coreFillColor: t.surfaceBg,
        rimStrokeColor: t.stateOffline,
        ringPattern: "dashed-hollow",
        markerOpacity: 0.78,
        idleLinkDashArray: "3 4",
        isOnline: false,
        labelVi: "Ngoại tuyến",
        labelEn: "Offline",
      };
  }
}

export interface VizGatewayStatusStyle {
  mode: GatewayMode;
  online: boolean;
  operating: boolean;
  frameColor: string;
  pipColor: string;
  innerTintColor: string;
  isDashedFrame: boolean;
  labelVi: string;
  labelEn: string;
}

export function resolveGatewayStatusTokens(
  mode: GatewayMode,
  online: boolean,
  theme: VizThemeMode
): VizGatewayStatusStyle {
  const t = VIZ_THEME_TOKENS[theme];
  const isOnline = online && mode !== "OFFLINE";

  if (!isOnline) {
    return {
      mode: "OFFLINE",
      online: false,
      operating: false,
      frameColor: t.stateOffline,
      pipColor: t.stateOffline,
      innerTintColor: t.surfaceBg,
      isDashedFrame: true,
      labelVi: "Ngoại tuyến",
      labelEn: "Offline",
    };
  }

  if (mode === "FAULT") {
    return {
      mode,
      online: true,
      operating: false,
      frameColor: t.stateCritical,
      pipColor: t.stateCritical,
      innerTintColor: t.surfaceBg,
      isDashedFrame: false,
      labelVi: "Lỗi thiết bị",
      labelEn: "Fault",
    };
  }

  if (mode === "BOOTSTRAP" || mode === "RECOVERY") {
    return {
      mode,
      online: true,
      operating: false,
      frameColor: t.stateConnected,
      pipColor: t.stateWarning,
      innerTintColor: t.selectionTint,
      isDashedFrame: false,
      labelVi: mode === "BOOTSTRAP" ? "Khởi động" : "Phục hồi",
      labelEn: mode === "BOOTSTRAP" ? "Bootstrap" : "Recovery",
    };
  }

  return {
    mode,
    online: true,
    operating: true,
    frameColor: t.stateConnected,
    pipColor: t.stateActive,
    innerTintColor: t.selectionTint,
    isDashedFrame: false,
    labelVi: mode === "AUTONOMOUS" ? "Tự hành" : "Đang hoạt động",
    labelEn: mode === "AUTONOMOUS" ? "Autonomous" : "Active",
  };
}

// ==========================================
// 4. Packet Severity Tokens
// ==========================================

export interface VizPacketSeverityStyle {
  severity: AlertSeverity;
  strokeColor: string;
  activeLinkWidthCssPx: number;
  particleRadiusCssPx: number;
  priorityRank: 1 | 2 | 3 | 4;
  doubleRing: boolean;
  labelVi: string;
  labelEn: string;
}

export function resolvePacketSeverityTokens(
  severity: AlertSeverity,
  theme: VizThemeMode
): VizPacketSeverityStyle {
  const t = VIZ_THEME_TOKENS[theme];

  switch (severity) {
    case "P0_EMERGENCY":
      return {
        severity,
        strokeColor: t.stateCritical,
        activeLinkWidthCssPx: 2.5,
        particleRadiusCssPx: 5.5,
        priorityRank: 4,
        doubleRing: true,
        labelVi: "Khẩn cấp (P0)",
        labelEn: "Emergency (P0)",
      };
    case "P1_HIGH":
      return {
        severity,
        strokeColor: t.stateWarning,
        activeLinkWidthCssPx: 2.3,
        particleRadiusCssPx: 5.0,
        priorityRank: 3,
        doubleRing: false,
        labelVi: "Cao (P1)",
        labelEn: "High (P1)",
      };
    case "P2_MEDIUM":
      return {
        severity,
        strokeColor: t.interactive,
        activeLinkWidthCssPx: 2.1,
        particleRadiusCssPx: 4.5,
        priorityRank: 2,
        doubleRing: false,
        labelVi: "Trung bình (P2)",
        labelEn: "Medium (P2)",
      };
    case "P3_NORMAL":
    default:
      return {
        severity: "P3_NORMAL",
        strokeColor: t.stateConnected,
        activeLinkWidthCssPx: 2.0,
        particleRadiusCssPx: 4.0,
        priorityRank: 1,
        doubleRing: false,
        labelVi: "Thông thường (P3)",
        labelEn: "Normal (P3)",
      };
  }
}

export function compareSeverityPriority(a: AlertSeverity, b: AlertSeverity): number {
  const rankMap: Readonly<Record<AlertSeverity, number>> = {
    P0_EMERGENCY: 4,
    P1_HIGH: 3,
    P2_MEDIUM: 2,
    P3_NORMAL: 1,
  };
  return (rankMap[a] ?? 1) - (rankMap[b] ?? 1);
}

// ==========================================
// 5. RSSI Quality Tiers & 0.0-Safe RF Formatting
// ==========================================

export const RSSI_STRONG_MIN_DBM = -85;
export const RSSI_MODERATE_MIN_DBM = -105;

export function classifyRssiQualityTier(
  rssiDbm: number | null | undefined,
  rfStale?: boolean | null
): VizRssiQualityTier {
  if (typeof rssiDbm !== "number" || !Number.isFinite(rssiDbm)) {
    return "missing";
  }
  if (rfStale === true) {
    return "stale";
  }
  if (rssiDbm >= RSSI_STRONG_MIN_DBM) {
    return "strong";
  }
  if (rssiDbm >= RSSI_MODERATE_MIN_DBM) {
    return "moderate";
  }
  return "weak";
}

export interface VizRssiQualityStyle {
  tier: VizRssiQualityTier;
  color: string;
  activeSegments: 0 | 1 | 2 | 3;
  isDashed: boolean;
  labelVi: string;
  labelEn: string;
}

export function resolveRssiQualityTokens(
  rssiDbm: number | null | undefined,
  rfStale: boolean | null | undefined,
  theme: VizThemeMode
): VizRssiQualityStyle {
  const t = VIZ_THEME_TOKENS[theme];
  const tier = classifyRssiQualityTier(rssiDbm, rfStale);

  switch (tier) {
    case "strong":
      return {
        tier,
        color: t.stateActive,
        activeSegments: 3,
        isDashed: false,
        labelVi: "Mạnh",
        labelEn: "Strong",
      };
    case "moderate":
      return {
        tier,
        color: t.stateWarning,
        activeSegments: 2,
        isDashed: false,
        labelVi: "Trung bình",
        labelEn: "Moderate",
      };
    case "weak":
      return {
        tier,
        color: t.stateCritical,
        activeSegments: 1,
        isDashed: false,
        labelVi: "Yếu",
        labelEn: "Weak",
      };
    case "stale":
      return {
        tier,
        color: t.stateOffline,
        activeSegments: 1,
        isDashed: true,
        labelVi: "Dữ liệu cũ",
        labelEn: "Stale",
      };
    case "missing":
    default:
      return {
        tier: "missing",
        color: t.stateOffline,
        activeSegments: 0,
        isDashed: true,
        labelVi: "Chưa có RF",
        labelEn: "No RF",
      };
  }
}

/**
 * Formats RSSI (dBm) and SNR (dB) into a tabular telemetry string,
 * strictly preserving numeric `0.0 dB` SNR (never falsy-checking `snrDb`).
 */
export function formatRfTelemetryBadge(
  rssiDbm: number | null | undefined,
  snrDb: number | null | undefined,
  rfStale?: boolean | null
): string {
  const hasRssi = typeof rssiDbm === "number" && Number.isFinite(rssiDbm);
  const hasSnr = typeof snrDb === "number" && Number.isFinite(snrDb);
  if (!hasRssi && !hasSnr) {
    return "—";
  }
  const rssiPart = hasRssi ? `${Math.round(rssiDbm)} dBm` : "— dBm";
  const snrPart = hasSnr ? `${snrDb.toFixed(1)} dB` : "— dB";
  const staleSuffix = rfStale === true ? " · STALE" : "";
  return `${rssiPart} · ${snrPart}${staleSuffix}`;
}

// ==========================================
// 6. Optical Sizing & 4-Tier Density LOD Profiles
// ==========================================

export const VIZ_OPTICAL_SIZING = {
  nodeHitBoxCssPx: 36,
  gatewayHitBoxCssPx: 40,
  gatewayHexHitBoxCssPx: 42,
  selectionRingGapCssPx: 4,
  selectionRingWidthCssPx: 2,
  markerHaloWidthCssPx: 1.75,
  linkCasingExtraWidthCssPx: 2.0,
  minSourceRippleRadiusCssPx: 10,
  maxSourceRippleRadiusCssPx: 25,
  minGatewayPulseRadiusCssPx: 16,
  maxGatewayPulseRadiusCssPx: 26,
} as const;

export interface VizLodProfile {
  tier: VizLodTier;
  nodeCoreScale: number;
  idleLinkWidthCssPx: number;
  idleLinkOpacityMultiplier: number;
  showAmbientNodeLabels: boolean;
  showAmbientRfBadges: boolean;
  maxSmartDistanceLabels: number;
}

export function resolveLodProfile(tier: VizLodTier): VizLodProfile {
  switch (tier) {
    case 1:
      return {
        tier: 1,
        nodeCoreScale: 1.0,
        idleLinkWidthCssPx: 1.2,
        idleLinkOpacityMultiplier: 1.0,
        showAmbientNodeLabels: true,
        showAmbientRfBadges: true,
        maxSmartDistanceLabels: 12,
      };
    case 2:
      return {
        tier: 2,
        nodeCoreScale: 0.95,
        idleLinkWidthCssPx: 1.1,
        idleLinkOpacityMultiplier: 0.88,
        showAmbientNodeLabels: true,
        showAmbientRfBadges: false,
        maxSmartDistanceLabels: 6,
      };
    case 3:
      return {
        tier: 3,
        nodeCoreScale: 0.88,
        idleLinkWidthCssPx: 1.0,
        idleLinkOpacityMultiplier: 0.72,
        showAmbientNodeLabels: false,
        showAmbientRfBadges: false,
        maxSmartDistanceLabels: 0,
      };
    case 4:
    default:
      return {
        tier: 4,
        nodeCoreScale: 0.8,
        idleLinkWidthCssPx: 0.9,
        idleLinkOpacityMultiplier: 0.56,
        showAmbientNodeLabels: false,
        showAmbientRfBadges: false,
        maxSmartDistanceLabels: 0,
      };
  }
}
