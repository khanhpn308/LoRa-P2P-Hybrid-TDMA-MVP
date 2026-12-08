"use client";

import React from "react";
import { AlertTriangle, X } from "lucide-react";

export interface GatewayRelocateRequest {
  mode: "relocate" | "unassign";
  gatewayId: string;
  targetMapId?: string;
  targetMapName?: string;
  xNorm?: number | null;
  yNorm?: number | null;
  expectedRevision?: number;
  boundNodeCount?: number;
  message: string;
}

export interface GatewayRelocateConfirmModalProps {
  request: GatewayRelocateRequest | null;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * ADMIN-only Co-Map Confirmation Modal resolving HTTP 409 GATEWAY_HAS_BOUND_NODES_CONFIRM_REQUIRED
 * for Gateway cross-map relocation (confirm_relocate_nodes: true) and unassign (?force_unassign_nodes=true).
 */
export const GatewayRelocateConfirmModal: React.FC<GatewayRelocateConfirmModalProps> = ({
  request,
  busy = false,
  onCancel,
  onConfirm,
}) => {
  if (!request) return null;

  const isRelocate = request.mode === "relocate";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="gw-relocate-modal-title"
      data-testid="gateway-relocate-confirm-modal"
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-md card-zero-shadow overflow-hidden">
        <div className="px-5 py-4 border-b border-border bg-canvas flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-state-warning shrink-0" />
            <h3
              id="gw-relocate-modal-title"
              className="text-sm font-semibold text-text-primary"
            >
              {isRelocate
                ? `Chuyển Gateway ${request.gatewayId} sang bản đồ mới?`
                : `Gỡ Gateway ${request.gatewayId} khỏi bản đồ?`}
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Đóng"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs text-text-secondary leading-relaxed">
          <p className="text-text-primary font-medium">{request.message}</p>
          <div className="p-3 rounded-lg border border-state-warning/40 bg-state-warning/10 text-text-primary">
            {isRelocate ? (
              <>
                Theo ràng buộc <strong>Co-Map</strong>, tất cả Node trực thuộc{" "}
                <strong className="font-mono">{request.gatewayId}</strong>
                {typeof request.boundNodeCount === "number"
                  ? ` (${request.boundNodeCount} Node)`
                  : ""}{" "}
                sẽ được đồng bộ chuyển sang bản đồ{" "}
                <strong>{request.targetMapName || request.targetMapId}</strong> ở trạng thái{" "}
                <strong className="font-mono">UNPLACED</strong> (xóa tọa độ & Zone cũ) để đặt lại
                vị trí an toàn.
              </>
            ) : (
              <>
                Gỡ <strong className="font-mono">{request.gatewayId}</strong> khỏi bản đồ sẽ đồng
                thời gỡ toàn bộ Node trực thuộc khỏi bản đồ (không xóa thiết bị khỏi mạng LoRa).
              </>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-border bg-canvas flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="h-9 px-3.5 rounded-lg border border-border bg-surface hover:bg-canvas text-xs font-medium text-text-primary cursor-pointer"
          >
            Hủy bỏ
          </button>
          <button
            type="button"
            data-testid="gw-relocate-confirm-btn"
            onClick={onConfirm}
            disabled={busy}
            className="h-9 px-4 rounded-lg bg-interactive text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {busy ? "Đang xử lý..." : isRelocate ? "Xác nhận chuyển bản đồ" : "Xác nhận gỡ"}
          </button>
        </div>
      </div>
    </div>
  );
};
