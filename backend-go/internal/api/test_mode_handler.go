package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/auth"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/mqtt"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/testmode"
)

const (
	maxTestModeBodyBytes          = 64 << 10
	maxTestModeRequestIDLen       = 64
	defaultTestModePublishTimeout = 5 * time.Second
)

type testModeErrorResponse struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"request_id"`
}

// TestModePublisher is the consumer-owned MQTT downlink boundary for starting Gateway test mode.
type TestModePublisher interface {
	PublishTestMode(ctx context.Context, gatewayID string) error
}

// TestModeNodeResolver verifies requested nodes against authoritative DB state
// and returns the confirmed (gateway_id, node_id) pairs.
type TestModeNodeResolver interface {
	ResolveNodeGateways(ctx context.Context, targets []storage.NodeGatewayPair) ([]storage.NodeGatewayPair, error)
}

// TestModeStartRequestDTO matches TestModeStartRequest in contracts/api/openapi.yaml.
type TestModeStartRequestDTO struct {
	Nodes []testmode.NodeTarget `json:"nodes"`
}

// TestModeHandler exposes ADMIN-only REST endpoints for initiating and polling lab test-mode sessions.
type TestModeHandler struct {
	tracker        *testmode.SessionTracker
	publisher      TestModePublisher
	nodeResolver   TestModeNodeResolver
	authenticator  Authenticator
	publishTimeout time.Duration
}

// NewTestModeHandler creates a TestModeHandler wired to a shared testmode.SessionTracker and MQTT publisher.
func NewTestModeHandler(tracker *testmode.SessionTracker, publisher TestModePublisher, auth ...Authenticator) *TestModeHandler {
	if tracker == nil {
		tracker = testmode.NewSessionTracker()
	}
	h := &TestModeHandler{
		tracker:        tracker,
		publisher:      publisher,
		publishTimeout: defaultTestModePublishTimeout,
	}
	if len(auth) > 0 {
		h.authenticator = auth[0]
	}
	return h
}

// SetPublishTimeout configures the bounded operation timeout used by handleStart
// for authoritative DB node resolution and MQTT downlink publishing.
// Non-positive durations are ignored so a positive timeout is always enforced.
func (h *TestModeHandler) SetPublishTimeout(d time.Duration) {
	if d > 0 {
		h.publishTimeout = d
	}
}

// SetNodeResolver configures the authoritative DB resolver used by handleStart to verify
// selected (gateway_id, node_id) pairs before publishing MQTT test-mode downlinks.
func (h *TestModeHandler) SetNodeResolver(resolver TestModeNodeResolver) {
	h.nodeResolver = resolver
}

// RegisterRoutes registers ADMIN test-mode endpoints on the provided ServeMux.
func (h *TestModeHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/admin/test-mode/start", h.handleStart)
	mux.HandleFunc("POST /api/v1/admin/test-mode/stop", h.handleStop)
	mux.HandleFunc("GET /api/v1/admin/test-mode/status", h.handleStatus)
}

func (h *TestModeHandler) checkAdminRBAC(r *http.Request) (string, int, string) {
	if claims, ok := auth.ClaimsFromContext(r.Context()); ok && claims != nil {
		if Role(claims.Role) != RoleAdmin {
			return "", http.StatusForbidden, "role ADMIN required for test mode"
		}
		actor := claims.Username
		if actor == "" {
			actor = claims.Sub
		}
		if actor == "" {
			actor = string(RoleAdmin)
		}
		return actor, http.StatusOK, ""
	}

	if h.authenticator == nil {
		return "", http.StatusUnauthorized, "bearer token required"
	}

	authHeader := r.Header.Get("Authorization")
	if authHeader == "" || !strings.HasPrefix(authHeader, "Bearer ") {
		return "", http.StatusUnauthorized, "bearer token required"
	}
	token := strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	if token == "" {
		return "", http.StatusUnauthorized, "bearer token empty"
	}

	role, err := h.authenticator.Authenticate(token)
	if err != nil {
		return "", http.StatusUnauthorized, "invalid or expired bearer token"
	}
	if role != RoleAdmin {
		return "", http.StatusForbidden, "role ADMIN required for test mode"
	}
	return string(role), http.StatusOK, ""
}

func resolveTestModeRequestID(r *http.Request) string {
	if r != nil {
		candidate := strings.TrimSpace(r.Header.Get("X-Request-Id"))
		if isValidTestModeRequestID(candidate) {
			return candidate
		}
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "req-unavailable"
	}
	return hex.EncodeToString(raw[:])
}

func isValidTestModeRequestID(s string) bool {
	if s == "" || len(s) > maxTestModeRequestIDLen {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] > 0x7e {
			return false
		}
	}
	return true
}

func writeTestModeErrorWithRequestID(w http.ResponseWriter, status int, code string, message string, requestID string) {
	writeJSON(w, status, testModeErrorResponse{
		Code:      code,
		Message:   message,
		RequestID: requestID,
	})
}

func writeTestModeError(w http.ResponseWriter, r *http.Request, status int, code string, message string) {
	writeTestModeErrorWithRequestID(w, status, code, message, resolveTestModeRequestID(r))
}

func writeTestModeAuthError(w http.ResponseWriter, r *http.Request, status int, msg string) {
	if status == http.StatusUnauthorized {
		w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
		writeTestModeError(w, r, http.StatusUnauthorized, "UNAUTHORIZED", msg)
		return
	}
	writeTestModeError(w, r, http.StatusForbidden, "FORBIDDEN", msg)
}

func (h *TestModeHandler) handleStart(w http.ResponseWriter, r *http.Request) {
	actor, status, msg := h.checkAdminRBAC(r)
	if status != http.StatusOK {
		writeTestModeAuthError(w, r, status, msg)
		return
	}

	requestID := resolveTestModeRequestID(r)

	if r.Body == nil {
		writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "INVALID_BODY", "request body is required", requestID)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxTestModeBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()

	var dto TestModeStartRequestDTO
	if err := dec.Decode(&dto); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "PAYLOAD_TOO_LARGE", "request body exceeds maximum allowed size", requestID)
			return
		}
		writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "MALFORMED_JSON", "request body must be valid JSON matching TestModeStartRequest", requestID)
		return
	}

	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "MALFORMED_JSON", "request body must contain a single JSON object", requestID)
		return
	}

	dedupedTargets, _, err := testmode.ValidateAndDeduplicateTargets(dto.Nodes)
	if err != nil {
		switch {
		case errors.Is(err, testmode.ErrEmptyNodeSelection):
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "EMPTY_NODE_SELECTION", "at least one node must be selected", requestID)
		case errors.Is(err, testmode.ErrInvalidNodeTarget):
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "INVALID_NODE_TARGET", "invalid gateway_id or node_id in nodes list", requestID)
		case errors.Is(err, testmode.ErrTooManyNodes):
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "TOO_MANY_NODES", "selected node count exceeds maximum limit of 254", requestID)
		default:
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "INVALID_NODE_TARGET", "invalid gateway_id or node_id in nodes list", requestID)
		}
		return
	}

	if h.nodeResolver == nil {
		log.Printf("[TestModeHandler] Start rejected (node resolver nil/unconfigured): request_id=%s actor=%s", requestID, actor)
		writeTestModeErrorWithRequestID(w, http.StatusServiceUnavailable, "NODE_REGISTRY_UNAVAILABLE", "node registry is unavailable", requestID)
		return
	}

	timeout := h.publishTimeout
	if timeout <= 0 {
		timeout = defaultTestModePublishTimeout
	}
	opCtx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()

	lookupPairs := make([]storage.NodeGatewayPair, len(dedupedTargets))
	for i, target := range dedupedTargets {
		lookupPairs[i] = storage.NodeGatewayPair{
			GatewayID: target.GatewayID,
			NodeID:    target.NodeID,
		}
	}

	resolvedPairs, err := h.nodeResolver.ResolveNodeGateways(opCtx, lookupPairs)
	if err != nil {
		log.Printf("[TestModeHandler] Start rejected (node registry DB lookup failed): request_id=%s actor=%s err=%v", requestID, actor, err)
		writeTestModeErrorWithRequestID(w, http.StatusServiceUnavailable, "NODE_REGISTRY_UNAVAILABLE", "failed to verify selected nodes against node registry", requestID)
		return
	}

	resolvedSet := make(map[storage.NodeGatewayPair]storage.NodeGatewayPair, len(resolvedPairs))
	for _, pair := range resolvedPairs {
		resolvedSet[pair] = pair
	}

	verifiedTargets := make([]testmode.NodeTarget, 0, len(dedupedTargets))
	for _, target := range dedupedTargets {
		key := storage.NodeGatewayPair{
			GatewayID: target.GatewayID,
			NodeID:    target.NodeID,
		}
		authoritative, exists := resolvedSet[key]
		if !exists {
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "UNKNOWN_NODE_TARGET", "one or more selected nodes are not registered under the specified gateway", requestID)
			return
		}
		verifiedTargets = append(verifiedTargets, testmode.NodeTarget{
			GatewayID: authoritative.GatewayID,
			NodeID:    authoritative.NodeID,
		})
	}

	var publishedGateways []string
	snapshot, err := h.tracker.StartWithPublish(opCtx, verifiedTargets, func(ctx context.Context, gatewayIDs []string) error {
		if h.publisher == nil {
			return mqtt.ErrMQTTNotConnected
		}
		for _, gwID := range gatewayIDs {
			if err := h.publisher.PublishTestMode(ctx, gwID); err != nil {
				return fmt.Errorf("gateway %s: %w", gwID, err)
			}
			publishedGateways = append(publishedGateways, gwID)
		}
		return nil
	})
	if err != nil {
		switch {
		case errors.Is(err, testmode.ErrEmptyNodeSelection):
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "EMPTY_NODE_SELECTION", "at least one node must be selected", requestID)
		case errors.Is(err, testmode.ErrInvalidNodeTarget):
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "INVALID_NODE_TARGET", "invalid gateway_id or node_id in nodes list", requestID)
		case errors.Is(err, testmode.ErrTooManyNodes):
			writeTestModeErrorWithRequestID(w, http.StatusBadRequest, "TOO_MANY_NODES", "selected node count exceeds maximum limit of 254", requestID)
		case errors.Is(err, testmode.ErrSessionAlreadyRunning):
			writeTestModeErrorWithRequestID(w, http.StatusConflict, "SESSION_ALREADY_RUNNING", "a test-mode session is already running", requestID)
		case errors.Is(err, mqtt.ErrMQTTNotConnected):
			log.Printf("[TestModeHandler] Start rejected (MQTT unavailable): request_id=%s actor=%s already_published_gateways=%v err=%v", requestID, actor, publishedGateways, err)
			writeTestModeErrorWithRequestID(w, http.StatusServiceUnavailable, "MQTT_UNAVAILABLE", "MQTT broker is not connected", requestID)
		default:
			log.Printf("[TestModeHandler] Start failed publishing downlink: request_id=%s actor=%s already_published_gateways=%v err=%v", requestID, actor, publishedGateways, err)
			writeTestModeErrorWithRequestID(w, http.StatusBadGateway, "MQTT_PUBLISH_FAILED", "failed to publish test-mode downlink to gateway", requestID)
		}
		return
	}

	sessionID := ""
	if snapshot.SessionID != nil {
		sessionID = *snapshot.SessionID
	}
	log.Printf("[TestModeHandler] Started test-mode session: request_id=%s actor=%s session_id=%s nodes=%d gateways=%d duration_s=%d",
		requestID, actor, sessionID, len(snapshot.Nodes), len(publishedGateways), snapshot.DurationSeconds)

	writeJSON(w, http.StatusOK, snapshot)
}

func (h *TestModeHandler) handleStop(w http.ResponseWriter, r *http.Request) {
	actor, status, msg := h.checkAdminRBAC(r)
	if status != http.StatusOK {
		writeTestModeAuthError(w, r, status, msg)
		return
	}

	requestID := resolveTestModeRequestID(r)

	snapshot, err := h.tracker.Stop()
	if err != nil {
		if errors.Is(err, testmode.ErrNoActiveSession) {
			writeTestModeErrorWithRequestID(w, http.StatusConflict, "NO_ACTIVE_SESSION", "no active test-mode session is running", requestID)
			return
		}
		log.Printf("[TestModeHandler] Stop failed unexpectedly: request_id=%s actor=%s err=%v", requestID, actor, err)
		writeTestModeErrorWithRequestID(w, http.StatusInternalServerError, "INTERNAL_ERROR", "failed to stop test-mode session", requestID)
		return
	}

	sessionID := ""
	if snapshot.SessionID != nil {
		sessionID = *snapshot.SessionID
	}
	log.Printf("[TestModeHandler] Stopped test-mode session early: request_id=%s actor=%s session_id=%s nodes=%d",
		requestID, actor, sessionID, len(snapshot.Nodes))

	writeJSON(w, http.StatusOK, snapshot)
}

func (h *TestModeHandler) handleStatus(w http.ResponseWriter, r *http.Request) {
	_, status, msg := h.checkAdminRBAC(r)
	if status != http.StatusOK {
		writeTestModeAuthError(w, r, status, msg)
		return
	}

	writeJSON(w, http.StatusOK, h.tracker.Snapshot())
}
