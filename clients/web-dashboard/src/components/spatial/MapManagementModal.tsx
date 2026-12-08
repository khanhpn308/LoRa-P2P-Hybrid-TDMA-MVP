"use client";

import React, { useEffect, useState } from "react";
import {
  X,
  Upload,
  Archive,
  RotateCcw,
  Trash2,
  RefreshCw,
  AlertTriangle,
  Pencil,
} from "lucide-react";
import type { UserRole } from "@/types/api";
import type { SpatialMap } from "@/types/spatial";
import {
  createMap,
  deleteMap,
  isSpatialConflictError,
  replaceMapImage,
  updateMap,
} from "@/lib/api/spatial";
import { ApiClientError } from "@/lib/api/client";
import { validateMapImageFile } from "@/lib/spatial/fileValidation";
import { classifyAspectRatioDelta } from "@/lib/spatial/calibration";
import { assertNotDemoWrite } from "@/lib/spatial/demoSimulation";

export interface MapManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  role: UserRole | null | undefined;
  isDemoMode: boolean;
  maps: readonly SpatialMap[];
  activeMap: SpatialMap | null;
  onMapCreated: (created: SpatialMap) => void;
  onMapUpdated: (updated: SpatialMap) => void;
  onMapDeleted: (deletedMapId: string) => void;
  onNotify: (message: string) => void;
}

type ModalTab = "upload" | "manage";

export const MapManagementModal: React.FC<MapManagementModalProps> = ({
  isOpen,
  onClose,
  role,
  isDemoMode,
  maps,
  activeMap,
  onMapCreated,
  onMapUpdated,
  onMapDeleted,
  onNotify,
}) => {
  const canEdit = role === "ADMIN" || role === "OPERATOR";
  const isAdmin = role === "ADMIN";

  const [tab, setTab] = useState<ModalTab>(activeMap ? "manage" : "upload");
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Create form state
  const [newName, setNewName] = useState<string>("");
  const [newDesc, setNewDesc] = useState<string>("");
  const [newFile, setNewFile] = useState<File | null>(null);
  const [newFileMeta, setNewFileMeta] = useState<string | null>(null);

  // Edit / Replace / Delete state for selected map
  const [selectedMapId, setSelectedMapId] = useState<string>(activeMap?.map_id ?? "");
  const selectedMap = maps.find((m) => m.map_id === selectedMapId) ?? activeMap ?? null;

  const [editName, setEditName] = useState<string>("");
  const [editDesc, setEditDesc] = useState<string>("");
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaceArNote, setReplaceArNote] = useState<{
    deltaPct: number;
    requiresConfirmReset: boolean;
    dimsLabel: string;
  } | null>(null);
  const [confirmResetAr, setConfirmResetAr] = useState<boolean>(false);
  const [deleteConfirmConflict, setDeleteConfirmConflict] = useState<{
    message: string;
    details?: Record<string, unknown>;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    setDeleteConfirmConflict(null);
    setReplaceFile(null);
    setReplaceArNote(null);
    setConfirmResetAr(false);
    if (activeMap) {
      setSelectedMapId(activeMap.map_id);
      setEditName(activeMap.name);
      setEditDesc(activeMap.description);
    } else {
      setTab("upload");
    }
  }, [isOpen, activeMap]);

  useEffect(() => {
    if (selectedMap) {
      setEditName(selectedMap.name);
      setEditDesc(selectedMap.description);
      setDeleteConfirmConflict(null);
      setReplaceFile(null);
      setReplaceArNote(null);
      setConfirmResetAr(false);
    }
  }, [selectedMap]);

  if (!isOpen) return null;

  const handleSelectUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setNewFileMeta(null);
    const f = e.target.files?.[0] ?? null;
    if (!f) {
      setNewFile(null);
      return;
    }
    const validation = await validateMapImageFile(f, f.name);
    if (!validation.valid) {
      setNewFile(null);
      setErrorMsg(validation.errorMessage || "Tệp ảnh bản đồ không hợp lệ.");
      return;
    }
    setNewFile(f);
    setNewFileMeta(
      `${validation.detectedMime} · ${validation.widthPx}×${validation.heightPx} px · ${(validation.sizeBytes / 1024).toFixed(1)} KiB`
    );
  };

  const handleCreateMap = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!canEdit) return;
    try {
      assertNotDemoWrite(isDemoMode, "createMap");
      const trimmedName = newName.trim();
      if (!trimmedName) {
        setErrorMsg("Vui lòng nhập tên bản đồ.");
        return;
      }
      if (!newFile) {
        setErrorMsg("Vui lòng chọn tệp ảnh mặt bằng hợp lệ (PNG, JPEG hoặc WebP).");
        return;
      }
      setBusy(true);
      const created = await createMap({
        name: trimmedName,
        description: newDesc.trim(),
        file: newFile,
        filename: newFile.name,
      });
      setNewName("");
      setNewDesc("");
      setNewFile(null);
      setNewFileMeta(null);
      onMapCreated(created);
      onNotify(`Đã tạo bản đồ [${created.name}] thành công.`);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Tải lên bản đồ thất bại.");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMetadata = async () => {
    if (!selectedMap || !canEdit) return;
    setErrorMsg(null);
    try {
      assertNotDemoWrite(isDemoMode, "updateMap");
      setBusy(true);
      const updated = await updateMap(selectedMap.map_id, {
        expected_revision: selectedMap.revision,
        name: editName.trim(),
        description: editDesc.trim(),
      });
      onMapUpdated(updated);
      onNotify(`Đã cập nhật thông tin bản đồ [${updated.name}].`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Cập nhật thông tin thất bại.");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!selectedMap || !canEdit) return;
    setErrorMsg(null);
    try {
      assertNotDemoWrite(isDemoMode, "toggleArchiveMap");
      setBusy(true);
      const nextStatus = selectedMap.status === "ACTIVE" ? "ARCHIVED" : "ACTIVE";
      const updated = await updateMap(selectedMap.map_id, {
        expected_revision: selectedMap.revision,
        status: nextStatus,
      });
      onMapUpdated(updated);
      onNotify(
        nextStatus === "ARCHIVED"
          ? `Đã lưu trữ bản đồ [${updated.name}] (ẩn khỏi danh sách duyệt Node mới).`
          : `Đã khôi phục bản đồ [${updated.name}] về trạng thái ACTIVE.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Thay đổi trạng thái bản đồ thất bại.");
    } finally {
      setBusy(false);
    }
  };

  const handleSelectReplaceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setReplaceArNote(null);
    setConfirmResetAr(false);
    const f = e.target.files?.[0] ?? null;
    if (!f || !selectedMap) {
      setReplaceFile(null);
      return;
    }
    const validation = await validateMapImageFile(f, f.name);
    if (!validation.valid || !validation.widthPx || !validation.heightPx) {
      setReplaceFile(null);
      setErrorMsg(validation.errorMessage || "Ảnh thay thế không hợp lệ.");
      return;
    }
    const ar = classifyAspectRatioDelta(
      selectedMap.image_width_px,
      selectedMap.image_height_px,
      validation.widthPx,
      validation.heightPx
    );
    setReplaceFile(f);
    setReplaceArNote({
      deltaPct: ar.deltaPct,
      requiresConfirmReset: ar.requiresConfirmReset,
      dimsLabel: `${validation.widthPx}×${validation.heightPx} px`,
    });
  };

  const handleReplaceImage = async () => {
    if (!selectedMap || !replaceFile || !isAdmin) return;
    setErrorMsg(null);
    try {
      assertNotDemoWrite(isDemoMode, "replaceMapImage");
      setBusy(true);
      const updated = await replaceMapImage(selectedMap.map_id, {
        file: replaceFile,
        filename: replaceFile.name,
        expected_revision: selectedMap.revision,
        confirm_reset: confirmResetAr,
      });
      setReplaceFile(null);
      setReplaceArNote(null);
      setConfirmResetAr(false);
      onMapUpdated(updated);
      onNotify(
        updated.calibration_status === "STALE"
          ? `Đã thay ảnh nền bản đồ [${updated.name}]. Hiệu chuẩn chuyển sang STALE — vui lòng hiệu chuẩn lại.`
          : `Đã thay ảnh nền bản đồ [${updated.name}] thành công.`
      );
    } catch (err) {
      if (isSpatialConflictError(err, "ASPECT_RATIO_MISMATCH_CONFIRM_REQUIRED")) {
        setErrorMsg(
          "Tỷ lệ khung hình ảnh mới lệch > 0.5% so với ảnh cũ. Vui lòng đánh dấu xác nhận đặt lại hiệu chuẩn & rà soát vị trí để tiếp tục."
        );
        if (replaceArNote) {
          setReplaceArNote({ ...replaceArNote, requiresConfirmReset: true });
        }
      } else {
        setErrorMsg(err instanceof Error ? err.message : "Thay ảnh bản đồ thất bại.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteMap = async (forceUnassign: boolean) => {
    if (!selectedMap || !isAdmin) return;
    setErrorMsg(null);
    try {
      assertNotDemoWrite(isDemoMode, "deleteMap");
      setBusy(true);
      const res = await deleteMap(selectedMap.map_id, {
        forceUnassign,
        expectedRevision: selectedMap.revision,
      });
      setDeleteConfirmConflict(null);
      onMapDeleted(selectedMap.map_id);
      onNotify(
        `Đã xóa bản đồ [${selectedMap.name}] (gỡ ${res.unassigned_gateways} Gateway, ${res.unassigned_nodes} Node, ${res.deleted_zones} Zone).`
      );
      onClose();
    } catch (err) {
      if (isSpatialConflictError(err, "MAP_IN_USE_CONFIRM_REQUIRED")) {
        setDeleteConfirmConflict({
          message: err.message,
          details: err instanceof ApiClientError ? err.details : undefined,
        });
      } else {
        setErrorMsg(err instanceof Error ? err.message : "Xóa bản đồ thất bại.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="map-management-modal-title"
      data-testid="map-management-modal"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-xl card-zero-shadow overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border bg-canvas flex items-center justify-between">
          <div>
            <h2
              id="map-management-modal-title"
              className="text-base font-semibold text-text-primary"
            >
              Quản lý Bản đồ mặt bằng
            </h2>
            <p className="text-xs text-text-secondary">
              Tải lên mặt bằng PNG/JPEG/WebP (≤ 15 MiB), lưu trữ, thay ảnh hoặc xóa an toàn.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 border-b border-border flex items-center gap-4 bg-surface">
          {canEdit && (
            <button
              type="button"
              data-testid="map-modal-tab-upload"
              onClick={() => {
                setTab("upload");
                setErrorMsg(null);
              }}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                tab === "upload"
                  ? "border-interactive text-interactive"
                  : "border-transparent text-text-secondary hover:text-text-primary"
              }`}
            >
              Tải lên bản đồ mới
            </button>
          )}
          <button
            type="button"
            data-testid="map-modal-tab-manage"
            onClick={() => {
              setTab("manage");
              setErrorMsg(null);
            }}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              tab === "manage"
                ? "border-interactive text-interactive"
                : "border-transparent text-text-secondary hover:text-text-primary"
            }`}
          >
            Quản lý bản đồ hiện có ({maps.length})
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {errorMsg && (
            <div
              role="alert"
              data-testid="map-modal-error"
              className="p-3 rounded-lg border border-state-critical/40 bg-state-critical/10 text-xs text-state-critical flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {tab === "upload" && canEdit && (
            <form onSubmit={handleCreateMap} className="space-y-3">
              <div className="space-y-1">
                <label
                  htmlFor="new-map-name"
                  className="block text-xs font-medium text-text-primary"
                >
                  Tên bản đồ <span className="text-state-critical">*</span>
                </label>
                <input
                  id="new-map-name"
                  data-testid="map-upload-name-input"
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="VD: Nhà máy Khu A - Tầng 1"
                  className="w-full h-10 px-3 rounded-lg bg-surface border border-border text-sm text-text-primary focus:outline-none focus:border-interactive"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="new-map-desc"
                  className="block text-xs font-medium text-text-primary"
                >
                  Mô tả (Tùy chọn)
                </label>
                <input
                  id="new-map-desc"
                  data-testid="map-upload-desc-input"
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Ghi chú khu vực, tầng hoặc phân xưởng..."
                  className="w-full h-10 px-3 rounded-lg bg-surface border border-border text-sm text-text-primary focus:outline-none focus:border-interactive"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="new-map-file"
                  className="block text-xs font-medium text-text-primary"
                >
                  Tệp ảnh mặt bằng (PNG / JPEG / WebP, ≤ 15 MiB, ≤ 8192 px){" "}
                  <span className="text-state-critical">*</span>
                </label>
                <input
                  id="new-map-file"
                  data-testid="map-upload-file-input"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleSelectUploadFile}
                  className="w-full text-xs text-text-secondary file:mr-3 file:h-9 file:px-3 file:rounded-lg file:border file:border-border file:bg-canvas file:text-xs file:font-medium file:text-text-primary hover:file:bg-surface cursor-pointer"
                />
                {newFileMeta && (
                  <p className="text-[11px] font-mono text-state-active">{newFileMeta}</p>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-10 px-4 rounded-lg border border-border bg-surface hover:bg-canvas text-xs font-medium text-text-primary cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  data-testid="map-upload-submit-btn"
                  disabled={busy}
                  className="h-10 px-4 rounded-lg bg-interactive hover:opacity-90 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>{busy ? "Đang tải lên..." : "Tải lên bản đồ"}</span>
                </button>
              </div>
            </form>
          )}

          {tab === "manage" && (
            <div className="space-y-4">
              {maps.length === 0 ? (
                <p className="text-xs text-text-secondary py-6 text-center">
                  Chưa có bản đồ nào trong hệ thống.
                </p>
              ) : (
                <>
                  <div className="space-y-1">
                    <label
                      htmlFor="manage-map-select"
                      className="block text-xs font-medium text-text-primary"
                    >
                      Chọn bản đồ cần thao tác
                    </label>
                    <select
                      id="manage-map-select"
                      data-testid="manage-map-select"
                      value={selectedMap?.map_id ?? ""}
                      onChange={(e) => setSelectedMapId(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg bg-surface border border-border text-sm text-text-primary"
                    >
                      {maps.map((m) => (
                        <option key={m.map_id} value={m.map_id}>
                          {m.name} ({m.status} · {m.image_width_px}×{m.image_height_px})
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedMap && (
                    <>
                      {/* Metadata & Archive (ADMIN & OPERATOR) */}
                      <div className="p-3.5 rounded-lg border border-border bg-canvas/50 space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-text-primary flex items-center gap-1.5">
                            <Pencil className="w-3.5 h-3.5 text-interactive" />
                            Thông tin & Lưu trữ
                          </span>
                          <span className="text-[11px] font-mono text-text-secondary">
                            Rev #{selectedMap.revision} · {selectedMap.status}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 gap-2.5">
                          <input
                            type="text"
                            data-testid="map-edit-name-input"
                            value={editName}
                            disabled={!canEdit}
                            onChange={(e) => setEditName(e.target.value)}
                            placeholder="Tên bản đồ"
                            className="w-full h-10 px-3 rounded-lg bg-surface border border-border text-sm text-text-primary disabled:opacity-60"
                          />
                          <input
                            type="text"
                            data-testid="map-edit-desc-input"
                            value={editDesc}
                            disabled={!canEdit}
                            onChange={(e) => setEditDesc(e.target.value)}
                            placeholder="Mô tả bản đồ"
                            className="w-full h-10 px-3 rounded-lg bg-surface border border-border text-sm text-text-primary disabled:opacity-60"
                          />
                        </div>

                        {canEdit && (
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <button
                              type="button"
                              data-testid="map-toggle-archive-btn"
                              disabled={busy}
                              onClick={handleToggleArchive}
                              className="h-9 px-3 rounded-lg border border-border bg-surface hover:bg-canvas text-xs font-medium text-text-primary inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              {selectedMap.status === "ACTIVE" ? (
                                <>
                                  <Archive className="w-3.5 h-3.5 text-state-warning" />
                                  <span>Lưu trữ (Archive)</span>
                                </>
                              ) : (
                                <>
                                  <RotateCcw className="w-3.5 h-3.5 text-state-active" />
                                  <span>Khôi phục (Unarchive)</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              data-testid="map-save-meta-btn"
                              disabled={busy}
                              onClick={handleSaveMetadata}
                              className="h-9 px-3.5 rounded-lg bg-interactive text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                            >
                              Lưu thông tin
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Replace Image (ADMIN ONLY) */}
                      {isAdmin && (
                        <div className="p-3.5 rounded-lg border border-border bg-canvas/50 space-y-2.5">
                          <span className="text-xs font-semibold text-text-primary flex items-center gap-1.5">
                            <RefreshCw className="w-3.5 h-3.5 text-interactive" />
                            Thay ảnh nền bản đồ (Chỉ ADMIN)
                          </span>
                          <input
                            type="file"
                            data-testid="map-replace-image-input"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={handleSelectReplaceFile}
                            className="w-full text-xs text-text-secondary file:mr-3 file:h-8 file:px-3 file:rounded-lg file:border file:border-border file:bg-surface file:text-xs file:font-medium file:text-text-primary cursor-pointer"
                          />
                          {replaceArNote && (
                            <div className="p-2.5 rounded border border-border bg-surface text-xs space-y-1.5">
                              <div className="font-mono text-text-primary">
                                Ảnh mới: {replaceArNote.dimsLabel} · Sai lệch tỷ lệ:{" "}
                                {replaceArNote.deltaPct.toFixed(2)}%
                              </div>
                              {replaceArNote.requiresConfirmReset ? (
                                <label className="flex items-start gap-2 text-state-warning cursor-pointer">
                                  <input
                                    type="checkbox"
                                    data-testid="map-replace-confirm-reset-checkbox"
                                    checked={confirmResetAr}
                                    onChange={(e) => setConfirmResetAr(e.target.checked)}
                                    className="mt-0.5"
                                  />
                                  <span>
                                    Tỷ lệ lệch &gt; 0.5%: xác nhận đặt lại hiệu chuẩn về
                                    UNCONFIGURED và bật cảnh báo rà soát vị trí thiết bị.
                                  </span>
                                </label>
                              ) : (
                                <p className="text-text-secondary">
                                  Sai lệch tỷ lệ ≤ 0.5%: giữ nguyên tọa độ thiết bị/Zone, hiệu
                                  chuẩn sẽ chuyển sang STALE để hiệu chuẩn lại.
                                </p>
                              )}
                            </div>
                          )}
                          <div className="flex justify-end">
                            <button
                              type="button"
                              data-testid="map-replace-image-submit-btn"
                              disabled={
                                busy ||
                                !replaceFile ||
                                (replaceArNote?.requiresConfirmReset && !confirmResetAr)
                              }
                              onClick={handleReplaceImage}
                              className="h-9 px-3.5 rounded-lg border border-border bg-surface hover:bg-canvas disabled:opacity-50 text-xs font-medium text-text-primary cursor-pointer"
                            >
                              Thay ảnh nền
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Delete Map (ADMIN ONLY with 409 force_unassign guard) */}
                      {isAdmin && (
                        <div className="p-3.5 rounded-lg border border-state-critical/30 bg-state-critical/5 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-state-critical flex items-center gap-1.5">
                              <Trash2 className="w-3.5 h-3.5" />
                              Xóa vĩnh viễn bản đồ (Chỉ ADMIN)
                            </span>
                            {!deleteConfirmConflict && (
                              <button
                                type="button"
                                data-testid="map-delete-btn"
                                disabled={busy}
                                onClick={() => handleDeleteMap(false)}
                                className="h-9 px-3 rounded-lg bg-state-critical text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                              >
                                Xóa bản đồ
                              </button>
                            )}
                          </div>

                          {deleteConfirmConflict && (
                            <div
                              data-testid="map-delete-409-confirm"
                              className="p-3 rounded-lg border border-state-critical/40 bg-surface space-y-2 text-xs"
                            >
                              <p className="font-medium text-state-critical">
                                Bản đồ đang có thiết bị hoặc Zone liên kết ({selectedMap.gateway_count}{" "}
                                Gateway, {selectedMap.placed_node_count + selectedMap.unplaced_node_count}{" "}
                                Node, {selectedMap.zone_count} Zone).
                              </p>
                              <p className="text-text-secondary">
                                Xác nhận gỡ toàn bộ thiết bị khỏi bản đồ này (không xóa thiết bị
                                khỏi mạng LoRa), xóa Zone và xóa bản đồ?
                              </p>
                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setDeleteConfirmConflict(null)}
                                  className="h-8 px-3 rounded border border-border bg-canvas text-text-primary cursor-pointer"
                                >
                                  Hủy
                                </button>
                                <button
                                  type="button"
                                  data-testid="map-delete-force-confirm-btn"
                                  disabled={busy}
                                  onClick={() => handleDeleteMap(true)}
                                  className="h-8 px-3 rounded bg-state-critical text-white font-semibold cursor-pointer"
                                >
                                  Xác nhận gỡ & Xóa bản đồ
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
