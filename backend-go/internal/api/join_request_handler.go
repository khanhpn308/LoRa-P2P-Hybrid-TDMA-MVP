package api

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/auth"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/presence"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/realtime"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
)

const nodeStatusBroadcastTimeout = 2 * time.Second

// NodeStatusBroadcaster broadcasts node status transitions to connected realtime clients.
type NodeStatusBroadcaster interface {
	BroadcastNodeStatus(ctx context.Context, payload realtime.NodeStatusChangedPayload) error
}

// DownlinkPublisher publishes downlinks to Gateways.
type DownlinkPublisher interface {
	PublishJoinGrant(ctx context.Context, gatewayID string, deviceMAC string, nodeID int) error
	PublishNodeRevoke(ctx context.Context, gatewayID string, nodeID int) error
	PublishJoinWait(ctx context.Context, gatewayID string, deviceMAC string) error
	PublishJoinReject(ctx context.Context, gatewayID string, deviceMAC string) error
}

// RequestDetailRejecter is an optional interface for storages that return request details on rejection.
type RequestDetailRejecter interface {
	RejectRequestWithDetails(ctx context.Context, id int64) (*domain.DeviceJoinRequest, error)
}

// SpatialNodeAssigner handles optional post-commit Co-Map spatial assignment when approving a join request.
type SpatialNodeAssigner interface {
	AssignApprovedNodeToMap(ctx context.Context, gatewayID string, nodeID int, deviceMAC string, mapID *int64, isAdmin bool) error
}

// JoinRequestHandler provides endpoints for inspecting and approving/rejecting node join requests.
type JoinRequestHandler struct {
	store           storage.JoinRequestStorage
	publisher       DownlinkPublisher
	authenticator   Authenticator
	presenceTracker *presence.Tracker
	broadcaster     NodeStatusBroadcaster
	spatialAssigner SpatialNodeAssigner
}

// NewJoinRequestHandler constructs a new JoinRequestHandler with optional Authenticator.
func NewJoinRequestHandler(store storage.JoinRequestStorage, publisher DownlinkPublisher, auth ...Authenticator) *JoinRequestHandler {
	h := &JoinRequestHandler{
		store:     store,
		publisher: publisher,
	}
	if len(auth) > 0 {
		h.authenticator = auth[0]
	}
	return h
}

// SetPresenceTracker attaches a presence.Tracker to manage 30s join handshake windows.
func (h *JoinRequestHandler) SetPresenceTracker(tracker *presence.Tracker) {
	h.presenceTracker = tracker
}

// SetNodeStatusBroadcaster attaches a realtime broadcaster for node status transitions.
func (h *JoinRequestHandler) SetNodeStatusBroadcaster(b NodeStatusBroadcaster) {
	h.broadcaster = b
}

// SetSpatialAssigner attaches the post-commit Co-Map spatial assigner used during node approval.
func (h *JoinRequestHandler) SetSpatialAssigner(assigner SpatialNodeAssigner) {
	h.spatialAssigner = assigner
}

// RegisterRoutes registers the join request routes on a ServeMux.
func (h *JoinRequestHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/devices/requests", h.handleListRequests)
	mux.HandleFunc("POST /api/v1/devices/requests/{id}/approve", h.handleApprove)
	mux.HandleFunc("POST /api/v1/devices/requests/{id}/reject", h.handleReject)
}

func (h *JoinRequestHandler) checkRBAC(r *http.Request, allowedRoles ...Role) (string, int, error) {
	if claims, ok := auth.ClaimsFromContext(r.Context()); ok && claims != nil {
		for _, allowed := range allowedRoles {
			if Role(claims.Role) == allowed {
				return string(claims.Role), http.StatusOK, nil
			}
		}
		return "", http.StatusForbidden, errors.New("insufficient permissions")
	}

	if h.authenticator == nil {
		return "", http.StatusInternalServerError, errors.New("authenticator unconfigured")
	}
	authHeader := r.Header.Get("Authorization")
	if authHeader == "" || !strings.HasPrefix(authHeader, "Bearer ") {
		return "", http.StatusUnauthorized, errors.New("bearer token required")
	}
	token := strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	if token == "" {
		return "", http.StatusUnauthorized, errors.New("bearer token empty")
	}
	role, err := h.authenticator.Authenticate(token)
	if err != nil {
		return "", http.StatusUnauthorized, errors.New("invalid or expired bearer token")
	}
	for _, allowed := range allowedRoles {
		if role == allowed {
			return string(role), http.StatusOK, nil
		}
	}
	return "", http.StatusForbidden, errors.New("insufficient permissions")
}

func (h *JoinRequestHandler) handleListRequests(w http.ResponseWriter, r *http.Request) {
	// RBAC check: VIEWER, OPERATOR, ADMIN allowed to inspect join requests
	_, status, err := h.checkRBAC(r, RoleViewer, RoleOperator, RoleAdmin)
	if err != nil {
		if status == http.StatusForbidden {
			writeError(w, http.StatusForbidden, "FORBIDDEN", err.Error())
		} else if status == http.StatusInternalServerError {
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", err.Error())
		} else {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", err.Error())
		}
		return
	}

	list, err := h.store.ListPendingRequests(r.Context())
	if err != nil {
		log.Printf("[JoinRequestHandler] ListPendingRequests error: %v", err)
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "failed to list join requests")
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(list)
}

type ApproveRequestDTO struct {
	RequestedNodeID *int    `json:"node_id,omitempty"`
	MapID           *string `json:"map_id,omitempty"`
}

type approveResponseDTO struct {
	ID                   int64     `json:"id"`
	DeviceMAC            string    `json:"device_mac"`
	GatewayID            string    `json:"gateway_id"`
	RSSI                 int       `json:"rssi"`
	SNR                  float64   `json:"snr"`
	RawFrameHex          string    `json:"raw_frame_hex,omitempty"`
	Status               string    `json:"status"`
	AssignedNodeID       *int      `json:"assigned_node_id,omitempty"`
	MapID                *string   `json:"map_id,omitempty"`
	MapAssignmentWarning *string   `json:"map_assignment_warning,omitempty"`
	CreatedAt            time.Time `json:"created_at"`
	UpdatedAt            time.Time `json:"updated_at"`
}

func (h *JoinRequestHandler) handleApprove(w http.ResponseWriter, r *http.Request) {
	// RBAC check: OPERATOR or ADMIN required (VIEWER forbidden)
	callerRole, status, err := h.checkRBAC(r, RoleOperator, RoleAdmin)
	if err != nil {
		if status == http.StatusForbidden {
			writeError(w, http.StatusForbidden, "FORBIDDEN", err.Error())
		} else if status == http.StatusInternalServerError {
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", err.Error())
		} else {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", err.Error())
		}
		return
	}

	idStr := r.PathValue("id")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "INVALID_ID", "id must be a positive integer")
		return
	}

	var dto ApproveRequestDTO
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&dto)
	}

	req, err := h.store.ApproveRequest(r.Context(), id, dto.RequestedNodeID)
	if err != nil {
		if errors.Is(err, storage.ErrRequestNotFound) {
			writeError(w, http.StatusNotFound, "NOT_FOUND", "join request not found")
			return
		}
		if errors.Is(err, storage.ErrNoAvailableNodeID) {
			writeError(w, http.StatusConflict, "CAPACITY_EXCEEDED", "no available node ID remaining (1-254)")
			return
		}
		if errors.Is(err, storage.ErrNodeIDConflict) {
			writeError(w, http.StatusConflict, "NODE_ID_CONFLICT", "requested node_id conflicts with an existing assignment")
			return
		}
		if errors.Is(err, domain.ErrInvalidHealthNodeID) {
			writeError(w, http.StatusBadRequest, "INVALID_NODE_ID", "node_id must be between 1 and 254")
			return
		}
		log.Printf("[JoinRequestHandler] ApproveRequest error: %v", err)
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "failed to approve request")
		return
	}

	broadcaster := h.broadcaster

	// Start 30s handshake window before publishing join-grant downlink
	if h.presenceTracker != nil && req.AssignedNodeID != nil && *req.AssignedNodeID >= 1 && *req.AssignedNodeID <= 254 {
		h.presenceTracker.StartHandshake(req.GatewayID, *req.AssignedNodeID, presence.DefaultHandshakeTimeout, req.UpdatedAt, func(timedOutGw string, timedOutNode int, attemptUpdatedAt time.Time) {
			if updater, ok := h.store.(storage.NodeHandshakeStatusUpdater); ok {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				updated, err := updater.TransitionNodeHealthStatus(
					ctx,
					timedOutGw,
					timedOutNode,
					domain.HealthStatusWaiting,
					domain.HealthStatusHandshakeFail,
					attemptUpdatedAt,
				)
				cancel()
				if err != nil {
					log.Printf("[JoinRequestHandler] Failed to persist HANDSHAKE_FAIL for gw=%s node_id=%d: %v", timedOutGw, timedOutNode, err)
					return
				}
				if updated {
					log.Printf("[JoinRequestHandler] Node handshake timed out (30s): gw=%s node_id=%d -> HANDSHAKE_FAIL", timedOutGw, timedOutNode)
					if broadcaster != nil && timedOutNode >= 1 && timedOutNode <= 254 {
						ts := realtime.FormatUTCZ(time.Now())
						bCtx, bCancel := context.WithTimeout(context.Background(), nodeStatusBroadcastTimeout)
						bErr := broadcaster.BroadcastNodeStatus(bCtx, realtime.NodeStatusChangedPayload{
							GatewayID: timedOutGw,
							NodeID:    uint8(timedOutNode),
							Status:    string(domain.HealthStatusHandshakeFail),
							UpdatedAt: &ts,
						})
						bCancel()
						if bErr != nil {
							log.Printf("[JoinRequestHandler] Warning: failed to broadcast NODE_STATUS_CHANGED (HANDSHAKE_FAIL) for gw=%s node_id=%d: %v", timedOutGw, timedOutNode, bErr)
						}
					}
				}
			}
		})
	}

	// Broadcast WAITING status so other open dashboard tabs stay synchronized.
	// context.WithoutCancel(r.Context()) preserves request-scoped context values while ensuring
	// other open dashboard tabs stay synchronized even if the approving HTTP connection closes
	// immediately after DB commit.
	if broadcaster != nil && req.AssignedNodeID != nil && *req.AssignedNodeID >= 1 && *req.AssignedNodeID <= 254 {
		waitingAt := req.UpdatedAt
		if waitingAt.IsZero() {
			waitingAt = time.Now()
		}
		ts := realtime.FormatUTCZ(waitingAt)
		bCtx, bCancel := context.WithTimeout(context.WithoutCancel(r.Context()), nodeStatusBroadcastTimeout)
		bErr := broadcaster.BroadcastNodeStatus(bCtx, realtime.NodeStatusChangedPayload{
			GatewayID: req.GatewayID,
			NodeID:    uint8(*req.AssignedNodeID),
			Status:    string(domain.HealthStatusWaiting),
			UpdatedAt: &ts,
		})
		bCancel()
		if bErr != nil {
			log.Printf("[JoinRequestHandler] Warning: failed to broadcast NODE_STATUS_CHANGED (WAITING) for gw=%s node_id=%d: %v", req.GatewayID, *req.AssignedNodeID, bErr)
		}
	}

	// Dispatch downlink to Gateway if publisher configured
	if h.publisher != nil && req.AssignedNodeID != nil {
		if err := h.publisher.PublishJoinGrant(r.Context(), req.GatewayID, req.DeviceMAC, *req.AssignedNodeID); err != nil {
			log.Printf("[JoinRequestHandler] Warning: failed to dispatch join-grant downlink: %v", err)
		} else {
			log.Printf("[JoinRequestHandler] Dispatched join grant downlink: gw=%s mac=%s node_id=%d", req.GatewayID, req.DeviceMAC, *req.AssignedNodeID)
		}
	}

	// Post-commit non-rollback Co-Map spatial assignment hook (GAP-INT-05 / DEC-R0-03).
	var assignedMapID *string
	var mapWarning *string
	if h.spatialAssigner != nil && req.AssignedNodeID != nil {
		isAdmin := callerRole == string(RoleAdmin)
		var parsedMapID *int64
		var parseErr error
		if dto.MapID != nil && strings.TrimSpace(*dto.MapID) != "" {
			rawMapID := strings.TrimSpace(*dto.MapID)
			idVal, pErr := domain.ParseSpatialID(rawMapID, domain.ErrInvalidMapID, domain.ErrCodeInvalidMapID)
			if pErr != nil {
				parseErr = pErr
			} else {
				parsedMapID = &idVal
			}
		}

		if parseErr != nil {
			warn := domain.ErrCodeInvalidMapID + ": invalid map_id format; node approved without spatial assignment"
			mapWarning = &warn
			log.Printf("[JoinRequestHandler] Warning: %s (gw=%s node_id=%d)", warn, req.GatewayID, *req.AssignedNodeID)
		} else if assignErr := h.spatialAssigner.AssignApprovedNodeToMap(r.Context(), req.GatewayID, *req.AssignedNodeID, req.DeviceMAC, parsedMapID, isAdmin); assignErr != nil {
			var spErr *domain.SpatialError
			warn := "spatial map assignment failed; node approved without spatial assignment"
			if errors.As(assignErr, &spErr) {
				warn = spErr.Code + ": " + spErr.Message
			}
			mapWarning = &warn
			log.Printf("[JoinRequestHandler] Warning: post-commit spatial assignment failed for gw=%s node_id=%d: %v", req.GatewayID, *req.AssignedNodeID, assignErr)
		} else if parsedMapID != nil {
			formatted := domain.FormatSpatialID(*parsedMapID)
			assignedMapID = &formatted
		}
	}

	resp := approveResponseDTO{
		ID:                   req.ID,
		DeviceMAC:            req.DeviceMAC,
		GatewayID:            req.GatewayID,
		RSSI:                 req.RSSI,
		SNR:                  req.SNR,
		RawFrameHex:          req.RawFrameHex,
		Status:               req.Status,
		AssignedNodeID:       req.AssignedNodeID,
		MapID:                assignedMapID,
		MapAssignmentWarning: mapWarning,
		CreatedAt:            req.CreatedAt,
		UpdatedAt:            req.UpdatedAt,
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(resp)
}

func (h *JoinRequestHandler) handleReject(w http.ResponseWriter, r *http.Request) {
	// RBAC check: OPERATOR or ADMIN required (VIEWER forbidden)
	_, status, err := h.checkRBAC(r, RoleOperator, RoleAdmin)
	if err != nil {
		if status == http.StatusForbidden {
			writeError(w, http.StatusForbidden, "FORBIDDEN", err.Error())
		} else if status == http.StatusInternalServerError {
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", err.Error())
		} else {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", err.Error())
		}
		return
	}

	idStr := r.PathValue("id")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "INVALID_ID", "id must be a positive integer")
		return
	}

	var req *domain.DeviceJoinRequest
	if detailRejecter, ok := h.store.(RequestDetailRejecter); ok {
		rReq, err := detailRejecter.RejectRequestWithDetails(r.Context(), id)
		if err != nil {
			if errors.Is(err, storage.ErrRequestNotFound) {
				writeError(w, http.StatusNotFound, "NOT_FOUND", "join request not found")
				return
			}
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "failed to reject request")
			return
		}
		req = rReq
	} else {
		if err := h.store.RejectRequest(r.Context(), id); err != nil {
			if errors.Is(err, storage.ErrRequestNotFound) {
				writeError(w, http.StatusNotFound, "NOT_FOUND", "join request not found")
				return
			}
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "failed to reject request")
			return
		}
	}

	// Dispatch downlink to Gateway if publisher configured
	if h.publisher != nil && req != nil {
		if err := h.publisher.PublishJoinReject(r.Context(), req.GatewayID, req.DeviceMAC); err != nil {
			log.Printf("[JoinRequestHandler] Warning: failed to dispatch join-reject downlink: %v", err)
		} else {
			log.Printf("[JoinRequestHandler] Dispatched join reject downlink: gw=%s mac=%s", req.GatewayID, req.DeviceMAC)
		}
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"status": "REJECTED",
		"id":     id,
	})
}
