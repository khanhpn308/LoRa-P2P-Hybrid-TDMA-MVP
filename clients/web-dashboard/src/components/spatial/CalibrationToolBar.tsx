"use client";

import React, { useEffect, useState } from "react";
import { Ruler, Crosshair, RotateCcw, Check, Trash2, AlertTriangle } from "lucide-react";
import type { UserRole } from "@/types/api";
import type { NormalizedPoint, SpatialMap, SpatialToolMode } from "@/types/spatial";
import {
  computeCalibration,
  computeRulerMeasurement,
} from "@/lib/spatial/calibration";

export interface CalibrationToolBarProps {
  map: SpatialMap;
  toolMode: SpatialToolMode;
  role: UserRole | null | undefined;
  isDemoMode: boolean;
  calibPointA: NormalizedPoint | null;
  calibPointB: NormalizedPoint | null;
  onChangeCalibPoints: (a: NormalizedPoint | null, b: NormalizedPoint | null) => void;
  onSaveCalibration: (
    pointA: NormalizedPoint,
    pointB: NormalizedPoint,
    realDistanceM: number
  ) => Promise<void>;
  onResetCalibration: () => Promise<void>;
  rulerPointA: NormalizedPoint | null;
  rulerPointB: NormalizedPoint | null;
  onClearRuler: () => void;
  onExitTool: () => void;
}

export const CalibrationToolBar: React.FC<CalibrationToolBarProps> = ({
  map,
  toolMode,
  role,
  isDemoMode,
  calibPointA,
  calibPointB,
  onChangeCalibPoints,
  onSaveCalibration,
  onResetCalibration,
  rulerPointA,
  rulerPointB,
  onClearRuler,
  onExitTool,
}) => {
  const canCalibrate = (role === "ADMIN" || role === "OPERATOR") && !isDemoMode;

  const [realDistanceStr, setRealDistanceStr] = useState<string>(
    map.calibration ? String(map.calibration.real_distance_m) : "100"
  );
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setErrorMsg(null);
    if (map.calibration) {
      setRealDistanceStr(String(map.calibration.real_distance_m));
    }
  }, [map.map_id, map.calibration]);

  if (toolMode !== "CALIBRATE" && toolMode !== "MEASURE") {
    return null;
  }

  // Ephemeral Measurement Tool Strip (All 3 roles: ADMIN, OPERATOR, VIEWER; zero API writes)
  if (toolMode === "MEASURE") {
    const measurement =
      rulerPointA && rulerPointB
        ? computeRulerMeasurement(map, rulerPointA, rulerPointB)
        : null;

    return (
      <section
        aria-label="Thanh công cụ thước đo"
        data-testid="measurement-toolbar"
        className="card-zero-shadow p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
      >
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-semibold text-state-active">
            <Ruler className="w-4 h-4" />
            Thước đo tạm thời (Client-only)
          </span>
          <span className="text-text-secondary">
            {!rulerPointA
              ? "Nhấp chọn điểm P1 trên bản đồ..."
              : !rulerPointB
              ? "Nhấp chọn điểm P2 để đo khoảng cách..."
              : "Đã đo xong đoạn P1 — P2."}
          </span>
          {measurement && (
            <div
              data-testid="ruler-distance-readout"
              className="px-2.5 py-1 rounded bg-canvas border border-border font-mono tabular-nums font-semibold text-text-primary"
            >
              {measurement.metersDistance !== null
                ? `${measurement.metersDistance.toFixed(2)} m`
                : "— (Chưa hiệu chuẩn hợp lệ)"}{" "}
              <span className="text-text-secondary font-normal">
                ({measurement.pixelDistance.toFixed(1)} px)
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {(rulerPointA || rulerPointB) && (
            <button
              type="button"
              data-testid="ruler-clear-btn"
              onClick={onClearRuler}
              className="h-8 px-3 rounded border border-border bg-surface hover:bg-canvas text-text-primary cursor-pointer"
            >
              Xóa thước đo
            </button>
          )}
          <button
            type="button"
            onClick={onExitTool}
            className="h-8 px-3 rounded border border-border bg-canvas hover:bg-surface text-text-secondary cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </section>
    );
  }

  // 2-Point CAD Calibration Strip (ADMIN / OPERATOR)
  const parsedDist = Number.parseFloat(realDistanceStr);
  const preview =
    calibPointA && calibPointB
      ? computeCalibration(
          map.image_width_px,
          map.image_height_px,
          calibPointA,
          calibPointB,
          parsedDist
        )
      : null;

  const handleSave = async () => {
    setErrorMsg(null);
    if (!canCalibrate) return;
    if (!calibPointA || !calibPointB) {
      setErrorMsg("Vui lòng chọn đủ 2 điểm A và B trên bản đồ.");
      return;
    }
    const check = computeCalibration(
      map.image_width_px,
      map.image_height_px,
      calibPointA,
      calibPointB,
      parsedDist
    );
    if (!check.ok) {
      setErrorMsg(check.message);
      return;
    }
    try {
      setBusy(true);
      await onSaveCalibration(calibPointA, calibPointB, parsedDist);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Lưu hiệu chuẩn thất bại.");
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setErrorMsg(null);
    if (!canCalibrate) return;
    try {
      setBusy(true);
      await onResetCalibration();
      onChangeCalibPoints(null, null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Đặt lại hiệu chuẩn thất bại.");
    } finally {
      setBusy(false);
    }
  };

  const updateCoord = (which: "A" | "B", axis: "x_norm" | "y_norm", raw: string) => {
    const val = Number.parseFloat(raw);
    if (!Number.isFinite(val)) return;
    if (which === "A") {
      const base = calibPointA ?? { x_norm: 0.1, y_norm: 0.2 };
      onChangeCalibPoints({ ...base, [axis]: val }, calibPointB);
    } else {
      const base = calibPointB ?? { x_norm: 0.2, y_norm: 0.2 };
      onChangeCalibPoints(calibPointA, { ...base, [axis]: val });
    }
  };

  return (
    <section
      aria-label="Thanh hiệu chuẩn CAD 2 điểm A-B"
      data-testid="calibration-toolbar"
      className="card-zero-shadow p-3 space-y-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Crosshair className="w-4 h-4 text-interactive shrink-0" />
          <span className="font-semibold text-text-primary">
            Hiệu chuẩn CAD 2 điểm (A — B)
          </span>
          <span className="font-mono text-[11px] text-text-secondary">
            Ảnh gốc: {map.image_width_px}×{map.image_height_px} px · Trạng thái:{" "}
            <strong>{map.calibration_status}</strong>
          </span>
        </div>

        <button
          type="button"
          onClick={onExitTool}
          className="h-8 px-2.5 rounded border border-border bg-canvas hover:bg-surface text-text-secondary cursor-pointer"
        >
          Đóng
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          data-testid="calibration-error"
          className="p-2 rounded border border-state-critical/40 bg-state-critical/10 text-state-critical flex items-center gap-1.5"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        {/* Point A */}
        <div className="flex items-center gap-1.5">
          <span className="font-mono font-semibold text-interactive">A:</span>
          <input
            type="number"
            step="0.01"
            min="0"
            max="1"
            aria-label="Điểm A X"
            data-testid="calib-ax-input"
            value={calibPointA ? Number(calibPointA.x_norm.toFixed(4)) : ""}
            placeholder="x (0..1)"
            onChange={(e) => updateCoord("A", "x_norm", e.target.value)}
            className="w-20 h-9 px-2 rounded border border-border bg-surface text-text-primary font-mono tabular-nums"
          />
          <input
            type="number"
            step="0.01"
            min="0"
            max="1"
            aria-label="Điểm A Y"
            data-testid="calib-ay-input"
            value={calibPointA ? Number(calibPointA.y_norm.toFixed(4)) : ""}
            placeholder="y (0..1)"
            onChange={(e) => updateCoord("A", "y_norm", e.target.value)}
            className="w-20 h-9 px-2 rounded border border-border bg-surface text-text-primary font-mono tabular-nums"
          />
        </div>

        {/* Point B */}
        <div className="flex items-center gap-1.5">
          <span className="font-mono font-semibold text-interactive">B:</span>
          <input
            type="number"
            step="0.01"
            min="0"
            max="1"
            aria-label="Điểm B X"
            data-testid="calib-bx-input"
            value={calibPointB ? Number(calibPointB.x_norm.toFixed(4)) : ""}
            placeholder="x (0..1)"
            onChange={(e) => updateCoord("B", "x_norm", e.target.value)}
            className="w-20 h-9 px-2 rounded border border-border bg-surface text-text-primary font-mono tabular-nums"
          />
          <input
            type="number"
            step="0.01"
            min="0"
            max="1"
            aria-label="Điểm B Y"
            data-testid="calib-by-input"
            value={calibPointB ? Number(calibPointB.y_norm.toFixed(4)) : ""}
            placeholder="y (0..1)"
            onChange={(e) => updateCoord("B", "y_norm", e.target.value)}
            className="w-20 h-9 px-2 rounded border border-border bg-surface text-text-primary font-mono tabular-nums"
          />
        </div>

        {/* Real Distance in meters */}
        <div className="flex items-center gap-1.5">
          <label htmlFor="calib-real-dist" className="text-text-secondary whitespace-nowrap">
            Chiều dài thực (m):
          </label>
          <input
            id="calib-real-dist"
            data-testid="calib-real-distance-input"
            type="number"
            step="0.1"
            min="0.01"
            max="100000"
            value={realDistanceStr}
            onChange={(e) => setRealDistanceStr(e.target.value)}
            className="w-24 h-9 px-2.5 rounded border border-border bg-surface text-text-primary font-mono tabular-nums"
          />
        </div>

        {/* Preview */}
        {preview && preview.ok && (
          <span
            data-testid="calib-scale-preview"
            className="px-2.5 py-1.5 rounded bg-canvas border border-border font-mono tabular-nums text-text-primary"
          >
            {preview.calibration.pixel_distance_px.toFixed(1)} px →{" "}
            <strong>{preview.calibration.scale_m_per_px.toFixed(4)} m/px</strong>
          </span>
        )}
        {preview && !preview.ok && (
          <span className="text-state-critical font-medium">{preview.message}</span>
        )}

        {/* Actions */}
        <div className="flex items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => onChangeCalibPoints(null, null)}
            className="h-9 px-2.5 rounded-lg border border-border bg-surface hover:bg-canvas text-text-secondary inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Chọn lại A/B</span>
          </button>

          {map.calibration && canCalibrate && (
            <button
              type="button"
              data-testid="calib-reset-btn"
              disabled={busy}
              onClick={handleReset}
              className="h-9 px-2.5 rounded-lg border border-state-critical/40 bg-surface hover:bg-state-critical/10 text-state-critical inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Xóa hiệu chuẩn</span>
            </button>
          )}

          {canCalibrate && (
            <button
              type="button"
              data-testid="calib-save-btn"
              disabled={busy}
              onClick={handleSave}
              className="h-9 px-3.5 rounded-lg bg-interactive text-white font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{busy ? "Đang lưu..." : "Lưu hiệu chuẩn"}</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
};
