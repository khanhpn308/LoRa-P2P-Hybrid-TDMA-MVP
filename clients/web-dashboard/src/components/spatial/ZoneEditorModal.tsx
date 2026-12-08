"use client";

import React, { useEffect, useState } from "react";
import { Shapes, Check, Trash2, AlertTriangle, Plus, X } from "lucide-react";
import type {
  NormalizedPoint,
  SpatialZone,
  SpatialZoneKind,
} from "@/types/spatial";
import {
  polygonsOverlapPositiveArea,
  validateZonePolygon,
} from "@/lib/spatial/geometry";

const ZONE_COLOR_PRESETS = [
  "#2563EB",
  "#15803D",
  "#A16207",
  "#B91C1C",
  "#0F766E",
  "#4F46E5",
] as const;

export interface ZoneEditorModalProps {
  isOpen: boolean;
  editingZone: SpatialZone | null;
  existingZones: readonly SpatialZone[];
  draftKind: SpatialZoneKind;
  draftVertices: readonly NormalizedPoint[];
  draftColor: string;
  onChangeDraftKind: (kind: SpatialZoneKind) => void;
  onChangeDraftVertices: (vertices: NormalizedPoint[]) => void;
  onChangeDraftColor: (color: string) => void;
  onSaveZone: (payload: {
    zoneId?: string;
    expectedRevision?: number;
    name: string;
    description: string;
    kind: SpatialZoneKind;
    color: string;
    vertices: NormalizedPoint[];
  }) => Promise<void>;
  onDeleteZone: (zone: SpatialZone) => Promise<void>;
  onClose: () => void;
}

/**
 * Interactive Zone Properties & Planar Vertex Editor Strip/Panel (REQ-ZON-01..03).
 * Supports both canvas-drawn shapes and precise numeric coordinate editing with instant
 * client-side self-intersection & positive-area overlap pre-validation + backend 422/409 display.
 */
export const ZoneEditorModal: React.FC<ZoneEditorModalProps> = ({
  isOpen,
  editingZone,
  existingZones,
  draftKind,
  draftVertices,
  draftColor,
  onChangeDraftKind,
  onChangeDraftVertices,
  onChangeDraftColor,
  onSaveZone,
  onDeleteZone,
  onClose,
}) => {
  const [name, setName] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    setServerError(null);
    if (editingZone) {
      setName(editingZone.name);
      setDescription(editingZone.description);
    } else {
      setName("");
      setDescription("");
    }
  }, [editingZone, isOpen]);

  if (!isOpen) return null;

  const geometryValidation =
    draftVertices.length > 0 ? validateZonePolygon(draftKind, draftVertices) : null;

  const overlapZone =
    geometryValidation?.valid
      ? existingZones.find(
          (z) =>
            z.zone_id !== editingZone?.zone_id &&
            polygonsOverlapPositiveArea(draftVertices, z.vertices)
        ) ?? null
      : null;

  const handleSave = async () => {
    setServerError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setServerError("Vui lòng nhập tên Zone.");
      return;
    }
    const validation = validateZonePolygon(draftKind, draftVertices);
    if (!validation.valid) {
      setServerError(validation.message || "Hình học Zone không hợp lệ (422).");
      return;
    }
    if (overlapZone) {
      setServerError(
        `Zone chồng lấn diện tích với Zone hiện có [${overlapZone.name}] (409 ZONE_OVERLAP). Chỉ cho phép tiếp giáp cạnh/đỉnh.`
      );
      return;
    }
    try {
      setBusy(true);
      await onSaveZone({
        zoneId: editingZone?.zone_id,
        expectedRevision: editingZone?.revision,
        name: trimmedName,
        description: description.trim(),
        kind: draftKind,
        color: draftColor,
        vertices: [...draftVertices],
      });
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "Lưu Zone thất bại.");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!editingZone) return;
    setServerError(null);
    try {
      setBusy(true);
      await onDeleteZone(editingZone);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "Xóa Zone thất bại.");
    } finally {
      setBusy(false);
    }
  };

  const updateVertex = (index: number, axis: "x_norm" | "y_norm", raw: string) => {
    const val = Number.parseFloat(raw);
    if (!Number.isFinite(val)) return;
    const next = draftVertices.map((v, i) => (i === index ? { ...v, [axis]: val } : v));
    onChangeDraftVertices(next);
  };

  const addVertexRow = () => {
    const last = draftVertices[draftVertices.length - 1] ?? { x_norm: 0.2, y_norm: 0.2 };
    onChangeDraftVertices([
      ...draftVertices,
      {
        x_norm: Math.min(0.95, Number((last.x_norm + 0.05).toFixed(3))),
        y_norm: Math.min(0.95, Number((last.y_norm + 0.05).toFixed(3))),
      },
    ]);
  };

  const removeVertexRow = (index: number) => {
    onChangeDraftVertices(draftVertices.filter((_, i) => i !== index));
  };

  return (
    <section
      aria-label="Trình biên tập Zone"
      data-testid="zone-editor-modal"
      className="card-zero-shadow p-3.5 space-y-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border">
        <div className="flex items-center gap-2">
          <Shapes className="w-4 h-4 text-interactive shrink-0" />
          <span className="font-semibold text-text-primary">
            {editingZone ? `Chỉnh sửa Zone: ${editingZone.name}` : "Vẽ & Tạo Zone mới"}
          </span>
          <span className="text-text-secondary">
            {draftKind === "RECTANGLE"
              ? "Nhấp 2 góc trên bản đồ (hoặc nhập 4 đỉnh)"
              : "Nhấp liên tiếp trên bản đồ để tạo 3..256 đỉnh (nhấp lại đỉnh đầu để khép kín)"}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng trình biên tập Zone"
          className="h-7 px-2 rounded border border-border bg-canvas hover:bg-surface text-text-secondary inline-flex items-center gap-1 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          <span>Đóng</span>
        </button>
      </div>

      {(serverError || (geometryValidation && !geometryValidation.valid) || overlapZone) && (
        <div
          role="alert"
          data-testid="zone-editor-error"
          className="p-2.5 rounded-lg border border-state-critical/40 bg-state-critical/10 text-state-critical flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            {serverError ||
              (overlapZone
                ? `Chồng lấn diện tích với Zone [${overlapZone.name}] (ZONE_OVERLAP).`
                : geometryValidation?.message)}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-3 space-y-1">
          <label htmlFor="zone-name-input" className="block font-medium text-text-primary">
            Tên Zone <span className="text-state-critical">*</span>
          </label>
          <input
            id="zone-name-input"
            data-testid="zone-name-input"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="VD: Khu Lò Nhiệt"
            className="w-full h-9 px-2.5 rounded-lg border border-border bg-surface text-text-primary"
          />
        </div>

        <div className="md:col-span-3 space-y-1">
          <label htmlFor="zone-desc-input" className="block font-medium text-text-primary">
            Mô tả
          </label>
          <input
            id="zone-desc-input"
            data-testid="zone-desc-input"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Ghi chú khu vực..."
            className="w-full h-9 px-2.5 rounded-lg border border-border bg-surface text-text-primary"
          />
        </div>

        <div className="md:col-span-2 space-y-1">
          <label htmlFor="zone-kind-select" className="block font-medium text-text-primary">
            Hình dạng
          </label>
          <select
            id="zone-kind-select"
            data-testid="zone-kind-select"
            value={draftKind}
            onChange={(e) => {
              onChangeDraftKind(e.target.value as SpatialZoneKind);
              onChangeDraftVertices([]);
            }}
            className="w-full h-9 px-2.5 rounded-lg border border-border bg-surface text-text-primary cursor-pointer"
          >
            <option value="RECTANGLE">Hình chữ nhật (RECTANGLE)</option>
            <option value="POLYGON">Đa giác (POLYGON)</option>
          </select>
        </div>

        <div className="md:col-span-2 space-y-1">
          <span className="block font-medium text-text-primary">Màu hiển thị</span>
          <div className="flex items-center gap-1.5 h-9">
            {ZONE_COLOR_PRESETS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Chọn màu ${c}`}
                onClick={() => onChangeDraftColor(c)}
                style={{ backgroundColor: c }}
                className={`w-5 h-5 rounded-full cursor-pointer border-2 ${
                  draftColor === c ? "border-text-primary scale-110" : "border-transparent"
                }`}
              />
            ))}
          </div>
        </div>

        <div className="md:col-span-2 flex items-center justify-end gap-1.5">
          {editingZone && (
            <button
              type="button"
              data-testid="zone-delete-btn"
              disabled={busy}
              onClick={handleDelete}
              title="Xóa Zone (Node giữ nguyên tọa độ, trở thành Unzoned)"
              className="h-9 px-2.5 rounded-lg border border-state-critical/40 bg-surface hover:bg-state-critical/10 text-state-critical inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Xóa</span>
            </button>
          )}
          <button
            type="button"
            data-testid="zone-save-btn"
            disabled={busy}
            onClick={handleSave}
            className="h-9 px-3.5 rounded-lg bg-interactive text-white font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{busy ? "Đang lưu..." : "Lưu Zone"}</span>
          </button>
        </div>
      </div>

      {/* Compact Vertex Coordinate Editor */}
      <div className="pt-2 border-t border-border space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="font-medium text-text-secondary">
            Danh sách đỉnh ({draftVertices.length} đỉnh · [0, 1])
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="zone-add-vertex-btn"
              onClick={addVertexRow}
              className="px-2 py-0.5 rounded border border-border bg-canvas hover:bg-surface text-text-primary inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>Thêm đỉnh</span>
            </button>
            {draftVertices.length > 0 && (
              <button
                type="button"
                onClick={() => onChangeDraftVertices([])}
                className="px-2 py-0.5 rounded border border-border bg-canvas hover:bg-surface text-text-secondary cursor-pointer"
              >
                Xóa tất cả đỉnh
              </button>
            )}
          </div>
        </div>

        {draftVertices.length > 0 && (
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
            {draftVertices.map((pt, idx) => (
              <div
                key={`v-edit-${idx}`}
                className="flex items-center gap-1 px-2 py-1 rounded border border-border bg-canvas font-mono text-[11px]"
              >
                <span className="text-text-secondary">V{idx + 1}:</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="1"
                  data-testid={`zone-v-${idx}-x`}
                  value={Number(pt.x_norm.toFixed(4))}
                  onChange={(e) => updateVertex(idx, "x_norm", e.target.value)}
                  className="w-14 px-1 py-0.5 rounded border border-border bg-surface text-text-primary tabular-nums"
                />
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="1"
                  data-testid={`zone-v-${idx}-y`}
                  value={Number(pt.y_norm.toFixed(4))}
                  onChange={(e) => updateVertex(idx, "y_norm", e.target.value)}
                  className="w-14 px-1 py-0.5 rounded border border-border bg-surface text-text-primary tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => removeVertexRow(idx)}
                  aria-label={`Xóa đỉnh ${idx + 1}`}
                  className="text-text-secondary hover:text-state-critical cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
