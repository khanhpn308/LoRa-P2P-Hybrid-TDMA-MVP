package mqtt

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/presence"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/realtime"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/testmode"
)

// ErrMQTTNotConnected indicates the MQTT client is uninitialized or disconnected from the broker.
var ErrMQTTNotConnected = errors.New("MQTT client is not connected")

const nodeStatusBroadcastTimeout = 2 * time.Second

var (
	statusTopicPattern    = regexp.MustCompile(`^iot/v1/gw/([A-Za-z0-9_-]{1,32})/uplink/status$`)
	alertTopicPattern     = regexp.MustCompile(`^iot/v1/gw/([A-Za-z0-9_-]{1,32})/uplink/alert$`)
	joinTopicPattern      = regexp.MustCompile(`^iot/v1/gw/([A-Za-z0-9_-]{1,32})/uplink/join-(hello|request)$`)
	heartbeatTopicPattern = regexp.MustCompile(`^iot/v1/gw/([A-Za-z0-9_-]{1,32})/uplink/heartbeat$`)
	rfMetricsTopicPattern = regexp.MustCompile(`^iot/v1/gw/([A-Za-z0-9_-]{1,32})/uplink/rf-metrics$`)
)

// RFMetricsPayload parses both single-sample and batched RF metrics envelopes from Gateways.
type RFMetricsPayload struct {
	SchemaVersion     string            `json:"schema_version"`
	GatewayID         string            `json:"gateway_id"`
	GatewayEpoch      string            `json:"gateway_epoch"`
	SampleSeq         string            `json:"sample_seq"`
	SampleMonotonicUS string            `json:"sample_monotonic_us"`
	AgeMs             *uint32           `json:"age_ms"`
	Kind              string            `json:"kind"`
	ChannelIdx        *int              `json:"channel_idx"`
	NodeID            *int              `json:"node_id"`
	RssiDbm           *int              `json:"rssi_dbm"`
	SnrDb             *float64          `json:"snr_db"`
	Source            string            `json:"source"`
	Validation        string            `json:"validation"`
	ChannelRssiDbm    *int              `json:"channel_rssi_dbm"`
	SampleContext     string            `json:"sample_context"`
	Samples           []RFMetricsSample `json:"samples"`
}

// RFMetricsSample represents a single RF observation within a batched payload.
type RFMetricsSample struct {
	SampleSeq         string   `json:"sample_seq"`
	SampleMonotonicUS string   `json:"sample_monotonic_us"`
	AgeMs             *uint32  `json:"age_ms"`
	Kind              string   `json:"kind"`
	ChannelIdx        *int     `json:"channel_idx"`
	NodeID            *int     `json:"node_id"`
	RssiDbm           *int     `json:"rssi_dbm"`
	SnrDb             *float64 `json:"snr_db"`
	Source            string   `json:"source"`
	Validation        string   `json:"validation"`
	ChannelRssiDbm    *int     `json:"channel_rssi_dbm"`
	SampleContext     string   `json:"sample_context"`
}

// LiveStatusPayload parses both lightweight birth/LWT messages and detailed status snapshots.
type LiveStatusPayload struct {
	GatewayID             string `json:"gateway_id"`
	Status                string `json:"status"` // "online" or "offline"
	Mode                  string `json:"mode"`   // "ACTIVE", "BOOTSTRAP", etc.
	ActiveScheduleVersion uint32 `json:"active_schedule_version"`
	ChannelID             string `json:"channel_id"`
	RFDutyPermille        int    `json:"rf_duty_permille"`
	NodeCount             int    `json:"node_count"`
	FreeHeapBytes         uint32 `json:"free_heap_bytes"`
}

// JoinRelayPayload represents incoming node join requests from Gateway over MQTT.
type JoinRelayPayload struct {
	GatewayID   string  `json:"gateway_id"`
	DeviceMAC   string  `json:"device_mac"`
	RSSI        int     `json:"rssi"`
	SNR         float64 `json:"snr"`
	RawFrameHex string  `json:"raw_frame_hex"`
}

// RealtimeBroadcaster broadcasts realtime events to clients.
type RealtimeBroadcaster interface {
	BroadcastEnvelope(ctx context.Context, env *realtime.RealtimeEnvelope) error
	BroadcastGatewayStatus(ctx context.Context, payload realtime.GatewayStatusChangedPayload) error
	BroadcastAlert(ctx context.Context, payload realtime.AlertTriggeredPayload) error
	BroadcastNodeStatus(ctx context.Context, payload realtime.NodeStatusChangedPayload) error
}

// GatewayStatusSubscriber subscribes to MQTT gateway status, node alerts, and join requests.
type GatewayStatusSubscriber struct {
	client          paho.Client
	store           storage.StatusStorage
	eventStore      storage.EventRepository
	joinReqStore    storage.JoinRequestStorage
	presenceTracker *presence.Tracker
	rfTracker       *presence.RFTracker
	testModeTracker *testmode.SessionTracker
	clock           func() time.Time
	rfLogLimiter    RateLimiter
	hub             RealtimeBroadcaster
	brokerURI       string
	auth            ClientAuthOptions
	mu              sync.Mutex
	stopTicker      chan struct{}
}

// NewGatewayStatusSubscriber creates a new subscriber for operational monitoring.
func NewGatewayStatusSubscriber(
	brokerURI string,
	store storage.StatusStorage,
	hub *realtime.Hub,
	eventStore storage.EventRepository,
	joinReqStore storage.JoinRequestStorage,
	presenceTracker *presence.Tracker,
	opts ...SubscriberOption,
) *GatewayStatusSubscriber {
	if presenceTracker == nil {
		presenceTracker = presence.NewTracker()
	}
	rfTracker := presenceTracker.RF()
	if rfTracker == nil {
		rfTracker = presence.NewRFTracker()
	}
	var broadcaster RealtimeBroadcaster
	if hub != nil {
		broadcaster = hub
	}
	sub := &GatewayStatusSubscriber{
		brokerURI:       brokerURI,
		store:           store,
		eventStore:      eventStore,
		joinReqStore:    joinReqStore,
		presenceTracker: presenceTracker,
		rfTracker:       rfTracker,
		rfLogLimiter:    NewTokenBucketLimiter(20, 5),
		hub:             broadcaster,
		stopTicker:      make(chan struct{}),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(sub)
		}
	}
	return sub
}

// WithTestModeTracker attaches a shared testmode.SessionTracker to record uplink test packets.
func WithTestModeTracker(tracker *testmode.SessionTracker) SubscriberOption {
	return func(s *GatewayStatusSubscriber) {
		s.testModeTracker = tracker
	}
}

// WithClock overrides the wall clock used when timestamping incoming uplink packets (for deterministic tests).
func WithClock(clock func() time.Time) SubscriberOption {
	return func(s *GatewayStatusSubscriber) {
		if clock != nil {
			s.clock = clock
		}
	}
}

func (s *GatewayStatusSubscriber) nowUTC() time.Time {
	if s.clock != nil {
		return s.clock().UTC()
	}
	return time.Now().UTC()
}

// RFTracker returns the active RFTracker instance.
func (s *GatewayStatusSubscriber) RFTracker() *presence.RFTracker {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.rfTracker
}

// SetRFTracker overrides or sets the RFTracker instance.
func (s *GatewayStatusSubscriber) SetRFTracker(tracker *presence.RFTracker) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rfTracker = tracker
}

// Start begins listening to MQTT publications asynchronously with an automatic background retry loop.
// Fails closed before connecting if TLS or broker URI configuration is invalid.
func (s *GatewayStatusSubscriber) Start(ctx context.Context) error {
	opts, err := s.buildClientOptions()
	if err != nil {
		return err
	}

	safeURI := redactBrokerURI(s.brokerURI)
	client := paho.NewClient(opts)
	s.client = client

	token := client.Connect()
	if token.Wait() && token.Error() != nil {
		log.Printf("[MQTT Subscriber] Initial connect error: %v (retrying in background...)", token.Error())
		go func() {
			for {
				select {
				case <-s.stopTicker:
					return
				case <-time.After(3 * time.Second):
					if !s.client.IsConnected() {
						t := s.client.Connect()
						if t.Wait() && t.Error() == nil {
							log.Printf("[MQTT Subscriber] Background connection succeeded to %s", safeURI)
							return
						}
					}
				}
			}
		}()
	}

	// Background Watchdog: check for gateway heartbeat timeouts every 10s (60s threshold)
	go func() {
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-s.stopTicker:
				return
			case <-ticker.C:
				if s.presenceTracker != nil {
					timedOut := s.presenceTracker.CheckGatewayTimeouts(60 * time.Second)
					for _, gwID := range timedOut {
						log.Printf("[Heartbeat Watchdog] Gateway %s heartbeat timed out (>60s), marked OFFLINE", gwID)
						if s.hub != nil {
							_ = s.hub.BroadcastGatewayStatus(context.Background(), realtime.GatewayStatusChangedPayload{
								GatewayID:  gwID,
								Mode:       string(domain.GatewayModeOffline),
								LastSeenAt: nil,
							})
						}
					}
				}
			}
		}
	}()

	return nil
}

// handleHeartbeatMessage processes Type 1 (Gateway Heartbeat), Type 2 (Node Liveness Bitmap), and Type 3 (Handshake Done).
func (s *GatewayStatusSubscriber) handleHeartbeatMessage(client paho.Client, msg paho.Message) {
	topic := msg.Topic()
	payload := msg.Payload()
	matches := heartbeatTopicPattern.FindStringSubmatch(topic)
	if len(matches) < 2 || len(payload) < 1 {
		return
	}
	gwID := matches[1]

	msgType := payload[0]
	switch msgType {
	case 0x01: // Type 1: Gateway Liveness Heartbeat (16 bytes)
		if len(payload) >= 16 {
			flags := payload[1]
			wifiRSSI := int8(payload[2])
			uptimeS := binary.LittleEndian.Uint32(payload[4:8])
			freeHeap := binary.LittleEndian.Uint32(payload[8:12])
			rxEvents := binary.LittleEndian.Uint32(payload[12:16])

			wasOnline := s.presenceTracker != nil && s.presenceTracker.IsGatewayOnline(gwID)
			if s.presenceTracker != nil {
				s.presenceTracker.UpdateGatewayHeartbeat(gwID, flags, wifiRSSI, uptimeS, freeHeap, rxEvents)
			}

			if !wasOnline && s.hub != nil {
				log.Printf("[MQTT Subscriber] Gateway %s is now ACTIVE via binary heartbeat (rssi=%d uptime=%ds heap=%dB)", gwID, wifiRSSI, uptimeS, freeHeap)
				_ = s.hub.BroadcastGatewayStatus(context.Background(), realtime.GatewayStatusChangedPayload{
					GatewayID:  gwID,
					Mode:       string(domain.GatewayModeActive),
					LastSeenAt: nil,
				})
			}
		}
	case 0x02: // Type 2: Node Liveness Bitmap
		if len(payload) < 2 {
			return
		}
		nodeCount := int(payload[1])
		bitmapLen := (nodeCount + 7) / 8
		if len(payload) >= 2+bitmapLen {
			bitmapBytes := payload[2 : 2+bitmapLen]
			if s.presenceTracker != nil {
				s.presenceTracker.ApplyNodeBitmap(gwID, nodeCount, bitmapBytes)
			}
			log.Printf("[MQTT Subscriber] Gateway %s applied Node Liveness Bitmap: N=%d, bytes=%x", gwID, nodeCount, bitmapBytes)
		}
	case 0x03: // Type 3: Handshake Done (exact 2 bytes: [0x03, node_id])
		if len(payload) != 2 {
			log.Printf("[MQTT Subscriber] Rejecting malformed handshake_done from %s: invalid length=%d (expected 2)", gwID, len(payload))
			return
		}
		nodeID := int(payload[1])
		if nodeID < 1 || nodeID > 254 {
			log.Printf("[MQTT Subscriber] Rejecting handshake_done from %s: invalid node_id=%d", gwID, nodeID)
			return
		}
		if s.presenceTracker == nil {
			log.Printf("[MQTT Subscriber] Ignoring handshake_done from %s for node_id=%d: presence tracker nil", gwID, nodeID)
			return
		}
		res, attemptUpdatedAt := s.presenceTracker.CompleteHandshake(gwID, nodeID)
		switch res {
		case presence.HandshakeCompleted:
			log.Printf("[MQTT Subscriber] Handshake completed: gw=%s node_id=%d -> ONLINE", gwID, nodeID)
			shouldBroadcast := true
			if updater, ok := s.joinReqStore.(storage.NodeHandshakeStatusUpdater); ok {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				updated, err := updater.TransitionNodeHealthStatus(
					ctx,
					gwID,
					nodeID,
					domain.HealthStatusWaiting,
					domain.HealthStatusOnline,
					attemptUpdatedAt,
				)
				cancel()
				if err != nil {
					log.Printf("[MQTT Subscriber] Failed to persist ONLINE after handshake_done for gw=%s node_id=%d: %v", gwID, nodeID, err)
					shouldBroadcast = false
				} else if !updated {
					log.Printf("[MQTT Subscriber] CAS WAITING->ONLINE matched 0 rows for gw=%s node_id=%d", gwID, nodeID)
					shouldBroadcast = false
				}
			}
			if shouldBroadcast && s.hub != nil {
				updatedAt := realtime.FormatUTCZ(s.nowUTC())
				bCtx, bCancel := context.WithTimeout(context.Background(), nodeStatusBroadcastTimeout)
				err := s.hub.BroadcastNodeStatus(bCtx, realtime.NodeStatusChangedPayload{
					GatewayID: gwID,
					NodeID:    uint8(nodeID),
					Status:    string(domain.HealthStatusOnline),
					UpdatedAt: &updatedAt,
				})
				bCancel()
				if err != nil {
					log.Printf("[MQTT Subscriber] Warning: failed to broadcast NODE_STATUS_CHANGED (ONLINE) for gw=%s node_id=%d: %v", gwID, nodeID, err)
				}
			}
		case presence.HandshakeAlreadyOnline:
			log.Printf("[MQTT Subscriber] Duplicate handshake_done ignored (already ONLINE): gw=%s node_id=%d", gwID, nodeID)
		case presence.HandshakeRejectedTimeout:
			log.Printf("[MQTT Subscriber] Late handshake_done rejected (already HANDSHAKE_FAIL): gw=%s node_id=%d", gwID, nodeID)
		default:
			log.Printf("[MQTT Subscriber] Unmatched handshake_done rejected (not WAITING): gw=%s node_id=%d", gwID, nodeID)
		}
	default:
		log.Printf("[MQTT Subscriber] Unknown heartbeat packet type 0x%02X from %s", msgType, gwID)
	}
}

func (s *GatewayStatusSubscriber) handleMessage(client paho.Client, msg paho.Message) {
	topic := msg.Topic()
	payload := msg.Payload()
	log.Printf("[MQTT Subscriber] Received status on %s: %s", topic, string(payload))

	matches := statusTopicPattern.FindStringSubmatch(topic)
	if len(matches) < 2 {
		return
	}
	gwID := matches[1]

	var wire LiveStatusPayload
	if err := json.Unmarshal(payload, &wire); err != nil {
		log.Printf("[MQTT Subscriber] Failed to decode status payload for %s: %v", gwID, err)
		return
	}

	if wire.GatewayID == "" {
		wire.GatewayID = gwID
	}

	mode := domain.GatewayModeActive
	if strings.ToLower(wire.Status) == "offline" || strings.ToUpper(wire.Mode) == "OFFLINE" {
		mode = domain.GatewayModeOffline
	}

	// Update ephemeral presence in RAM (0 disk writes)
	if s.presenceTracker != nil {
		s.presenceTracker.SetGatewayStatus(wire.GatewayID, mode == domain.GatewayModeActive)
	}

	log.Printf("[MQTT Subscriber] Gateway %s in-memory presence is now %s", wire.GatewayID, mode)

	// Broadcast via WebSocket to connected clients
	if s.hub != nil {
		_ = s.hub.BroadcastGatewayStatus(context.Background(), realtime.GatewayStatusChangedPayload{
			GatewayID:  wire.GatewayID,
			Mode:       string(mode),
			LastSeenAt: nil,
		})
	}
}

// handleAlertMessage processes UP_EVENT publications from Gateways.
func (s *GatewayStatusSubscriber) handleAlertMessage(client paho.Client, msg paho.Message) {
	topic := msg.Topic()
	payload := msg.Payload()
	log.Printf("[MQTT Subscriber] Received alert on %s: %s", topic, string(payload))

	matches := alertTopicPattern.FindStringSubmatch(topic)
	if len(matches) < 2 {
		return
	}
	gwID := matches[1]

	var wire map[string]interface{}
	if err := json.Unmarshal(payload, &wire); err != nil {
		log.Printf("[MQTT Subscriber] Malformed alert payload: %v", err)
		return
	}

	nodeID := 0
	if nVal, ok := wire["node_id"]; ok {
		switch v := nVal.(type) {
		case float64:
			nodeID = int(v)
		case string:
			nodeID, _ = strconv.Atoi(v)
		}
	}
	if nodeID <= 0 || nodeID > 254 {
		log.Printf("[MQTT Subscriber] Alert with invalid node_id: %v", wire["node_id"])
		return
	}

	now := s.nowUTC()
	seqStr := fmt.Sprintf("%d", now.UnixNano())
	hasExplicitEventSeq := false
	if es, ok := wire["event_seq"].(string); ok && es != "" {
		seqStr = es
		hasExplicitEventSeq = true
	}
	epochStr := "00000000-0000-0000-0000-000000000001"
	if ep, ok := wire["gateway_epoch"].(string); ok && ep != "" {
		epochStr = ep
	}
	eventID := fmt.Sprintf("%s:%s:%s", gwID, epochStr, seqStr)

	eventCode := uint8(1)
	eventValue := int16(0)
	var parsedEventRef uint32
	if dataMap, ok := wire["data"].(map[string]interface{}); ok {
		if c, ok := dataMap["event_code"].(float64); ok {
			eventCode = uint8(c)
		}
		if val, ok := dataMap["event_value"].(float64); ok {
			eventValue = int16(val)
		}
		if ref, ok := parsePositiveUint32(dataMap["event_ref"]); ok {
			parsedEventRef = ref
		}
	} else {
		if c, ok := wire["event_code"].(float64); ok {
			eventCode = uint8(c)
		}
		if val, ok := wire["event_value"].(float64); ok {
			eventValue = int16(val)
		}
	}
	eventRef := uint32(now.Unix())
	if parsedEventRef > 0 {
		eventRef = parsedEventRef
	}

	severity := domain.SeverityP3Normal
	if sev, ok := wire["severity"].(string); ok && sev != "" {
		switch strings.ToUpper(sev) {
		case "P0_EMERGENCY", "EMERGENCY", "CRITICAL":
			severity = domain.SeverityP0Emergency
		case "P1_HIGH", "HIGH":
			severity = domain.SeverityP1High
		case "P2_MEDIUM", "MEDIUM", "WARNING", "WARN":
			severity = domain.SeverityP2Medium
		default:
			severity = domain.SeverityP3Normal
		}
	}

	observedAt := now
	shaBytes := sha256.Sum256(payload)
	var rawHash [32]byte
	copy(rawHash[:], shaBytes[:])

	evt := &domain.Event{
		EventID:            eventID,
		GatewayID:          gwID,
		GatewayEpoch:       epochStr,
		EventSeq:           seqStr,
		NodeID:             uint8(nodeID),
		SuperframeSeq:      1,
		SeqNum:             1,
		ScheduleVersion:    1,
		Severity:           severity,
		ObservedAt:         &observedAt,
		ObservedTimeSource: domain.TimeSourceGatewayUTC,
		RadioRxMonotonicUS: fmt.Sprintf("%d", time.Now().UnixMicro()),
		Buffered:           false,
		RadioAckSent:       true,
		Data: domain.EventData{
			EventRef:   eventRef,
			EventCode:  eventCode,
			EventValue: eventValue,
		},
		RawPayloadSHA256: rawHash,
		IngestedAt:       now,
		AckStatus:        domain.AckStatusUnacknowledged,
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Update ephemeral node presence in RAM (0 disk writes)
	if s.presenceTracker != nil {
		s.presenceTracker.SetNodeStatus(gwID, nodeID, true)
	}

	// Ingest optional RF metrics from alert envelope (Issue #392 / #393)
	var testRSSI *float64
	var testSNR *float64
	if rfRaw, ok := wire["rf"].(map[string]interface{}); ok && rfRaw != nil {
		s.ingestAlertRF(gwID, nodeID, rfRaw, epochStr, seqStr)
		testRSSI, testSNR = extractAlertRFValues(rfRaw)
	}
	isBuffered, _ := wire["buffered"].(bool)
	if s.testModeTracker != nil && !isBuffered {
		if parsedEventRef > 0 {
			s.testModeTracker.RecordPacketWithEventRef(gwID, nodeID, parsedEventRef, "", testRSSI, testSNR, now)
		} else if hasExplicitEventSeq {
			s.testModeTracker.RecordPacketWithEventRef(gwID, nodeID, 0, eventID, testRSSI, testSNR, now)
		} else if !msg.Duplicate() {
			s.testModeTracker.RecordPacket(gwID, nodeID, testRSSI, testSNR, now)
		}
	}

	if s.eventStore != nil {
		if _, err := s.eventStore.RecordEvent(ctx, evt); err != nil {
			log.Printf("[MQTT Subscriber] Failed to record event in DB: %v", err)
		} else {
			log.Printf("[MQTT Subscriber] Event recorded successfully: node=%d code=%d val=%d", nodeID, eventCode, eventValue)
		}
	}

	// Broadcast via WebSocket Hub
	if s.hub != nil {
		triggeredAtStr := observedAt.Format(time.RFC3339)
		alertIDStr := fmt.Sprintf("%d", now.UnixNano())
		_ = s.hub.BroadcastAlert(context.Background(), realtime.AlertTriggeredPayload{
			GatewayID:   gwID,
			NodeID:      uint8(nodeID),
			AlertID:     alertIDStr,
			EventRef:    eventRef,
			EventCode:   eventCode,
			EventValue:  eventValue,
			Severity:    string(severity),
			TriggeredAt: &triggeredAtStr,
		})
	}
}

// DeduplicatingJoinStore is an optional interface implemented by storages that track whether a join request is new.
type DeduplicatingJoinStore interface {
	CreateOrUpdateJoinRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, bool, error)
}

// handleJoinMessage processes node join requests from Gateway over MQTT.
func (s *GatewayStatusSubscriber) handleJoinMessage(client paho.Client, msg paho.Message) {
	topic := msg.Topic()
	payload := msg.Payload()
	log.Printf("[MQTT Subscriber] Received join message on %s: %s", topic, string(payload))

	matches := joinTopicPattern.FindStringSubmatch(topic)
	if len(matches) < 2 {
		return
	}
	gwID := matches[1]

	var wire JoinRelayPayload
	if err := json.Unmarshal(payload, &wire); err != nil {
		log.Printf("[MQTT Subscriber] Failed to unmarshal join payload: %v", err)
		return
	}

	mac := strings.ToLower(strings.TrimSpace(wire.DeviceMAC))
	if mac == "" && len(wire.RawFrameHex) >= 14 {
		// Extract MAC from raw_frame_hex byte 1..6
		rawBytes, err := hex.DecodeString(wire.RawFrameHex)
		if err == nil && len(rawBytes) >= 7 {
			mac = hex.EncodeToString(rawBytes[1:7])
		}
	}
	if len(mac) != 12 {
		log.Printf("[MQTT Subscriber] Join message with invalid MAC: %q", mac)
		return
	}

	log.Printf("[MQTT Subscriber] Node join request: gw=%s mac=%s rssi=%d snr=%.1f", gwID, mac, wire.RSSI, wire.SNR)

	if s.joinReqStore != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()

		isRegistered, err := s.joinReqStore.IsDeviceRegistered(ctx, mac)
		if err != nil {
			log.Printf("[MQTT Subscriber] Failed to check device registration for %s: %v", mac, err)
			return
		}
		if !isRegistered {
			log.Printf("[MQTT Subscriber] Dropping join request from unregistered device: mac=%s", mac)
			return
		}

		req := &domain.DeviceJoinRequest{
			DeviceMAC:   mac,
			GatewayID:   gwID,
			RSSI:        wire.RSSI,
			SNR:         wire.SNR,
			RawFrameHex: wire.RawFrameHex,
		}

		var saved *domain.DeviceJoinRequest
		var isNew bool
		if dedupStore, ok := s.joinReqStore.(DeduplicatingJoinStore); ok {
			sReq, isNewReq, err := dedupStore.CreateOrUpdateJoinRequest(ctx, req)
			if err != nil {
				log.Printf("[MQTT Subscriber] Failed to save pending join request: %v", err)
				return
			}
			saved = sReq
			isNew = isNewReq
		} else {
			sReq, err := s.joinReqStore.CreateOrUpdatePendingRequest(ctx, req)
			if err != nil {
				log.Printf("[MQTT Subscriber] Failed to save pending join request: %v", err)
				return
			}
			saved = sReq
			isNew = (saved != nil && saved.CreatedAt.Equal(saved.UpdatedAt))
		}

		// Already approved device: auto re-accept if node handshake previously failed (HANDSHAKE_FAIL -> WAITING),
		// otherwise auto re-dispatch join-grant without sending join-wait or broadcasting UI join request.
		if saved != nil && saved.Status == "APPROVED" {
			if saved.AssignedNodeID != nil && *saved.AssignedNodeID > 0 && *saved.AssignedNodeID <= 254 {
				s.handleApprovedJoin(ctx, gwID, mac, *saved.AssignedNodeID)
			} else {
				log.Printf("[MQTT Subscriber] Warning: approved join request missing valid assigned_node_id: gw=%s mac=%s", gwID, mac)
			}
			return
		}

		// Dispatch join-wait downlink to Gateway for pending device
		if err := s.PublishJoinWait(ctx, gwID, mac); err != nil {
			log.Printf("[MQTT Subscriber] Warning: failed to dispatch join-wait downlink: %v", err)
		} else {
			log.Printf("[MQTT Subscriber] Dispatched join wait downlink: gw=%s mac=%s", gwID, mac)
		}

		// Broadcast realtime notification to WebSocket clients ONLY if this is a newly created pending request
		if saved != nil && isNew && saved.Status == "PENDING" && s.hub != nil {
			payloadBytes, _ := json.Marshal(map[string]interface{}{
				"id":         saved.ID,
				"device_mac": saved.DeviceMAC,
				"gateway_id": saved.GatewayID,
				"rssi":       saved.RSSI,
				"snr":        saved.SNR,
				"status":     saved.Status,
				"created_at": saved.CreatedAt.Format(time.RFC3339),
			})
			envelope := &realtime.RealtimeEnvelope{
				SchemaVersion: "1.0-draft",
				EventID:       fmt.Sprintf("join-req:%s:%d", mac, time.Now().UnixNano()),
				Type:          "NODE_JOIN_REQUEST",
				EmittedAt:     time.Now().UTC().Format(time.RFC3339),
				Payload:       payloadBytes,
			}
			_ = s.hub.BroadcastEnvelope(context.Background(), envelope)
		}
	}
}

func (s *GatewayStatusSubscriber) handleApprovedJoin(ctx context.Context, gwID, mac string, nodeID int) {
	handshakeFailed, err := s.isNodeHandshakeFailed(ctx, gwID, nodeID)
	if err != nil {
		log.Printf("[MQTT Subscriber] Refusing auto re-dispatch join-grant for gw=%s mac=%s node_id=%d: %v", gwID, mac, nodeID, err)
		return
	}
	if handshakeFailed && !s.restartFailedHandshake(ctx, gwID, mac, nodeID) {
		return
	}

	if err := s.PublishJoinGrant(ctx, gwID, mac, nodeID); err != nil {
		log.Printf("[MQTT Subscriber] Warning: failed to auto re-dispatch join-grant downlink: %v", err)
		return
	}
	log.Printf("[MQTT Subscriber] Auto re-dispatched join grant downlink: gw=%s mac=%s node_id=%d", gwID, mac, nodeID)
}

func (s *GatewayStatusSubscriber) isNodeHandshakeFailed(ctx context.Context, gwID string, nodeID int) (bool, error) {
	if s.presenceTracker != nil {
		if hsStatus, ok := s.presenceTracker.GetNodeHandshakeStatus(gwID, nodeID); ok {
			return hsStatus == domain.HealthStatusHandshakeFail, nil
		}
	}
	if reader, ok := s.joinReqStore.(storage.NodeHealthStatusReader); ok {
		dbStatus, found, err := reader.GetNodeHealthStatus(ctx, gwID, nodeID)
		if err != nil {
			return false, fmt.Errorf("failed to check node_health status: %w", err)
		}
		return found && dbStatus == domain.HealthStatusHandshakeFail, nil
	}
	if s.eventStore != nil {
		health, err := s.eventStore.GetNodeHealth(ctx, gwID, uint8(nodeID))
		if err != nil && !errors.Is(err, storage.ErrHealthNotFound) {
			return false, fmt.Errorf("failed to query node_health: %w", err)
		}
		return health != nil && health.HealthStatus == domain.HealthStatusHandshakeFail, nil
	}
	return false, nil
}

func (s *GatewayStatusSubscriber) restartFailedHandshake(ctx context.Context, gwID, mac string, nodeID int) bool {
	restarter, ok := s.joinReqStore.(storage.NodeHandshakeRestarter)
	if !ok {
		log.Printf("[MQTT Subscriber] Refusing auto re-acceptance for gw=%s mac=%s node_id=%d: store does not implement NodeHandshakeRestarter", gwID, mac, nodeID)
		return false
	}

	attemptUpdatedAt, restarted, err := restarter.RestartNodeHandshake(ctx, gwID, nodeID)
	if err != nil {
		log.Printf("[MQTT Subscriber] Refusing auto re-acceptance for gw=%s mac=%s node_id=%d: failed to restart handshake: %v", gwID, mac, nodeID, err)
		return false
	}
	if !restarted {
		log.Printf("[MQTT Subscriber] Refusing auto re-acceptance for gw=%s mac=%s node_id=%d: handshake restart CAS matched 0 rows", gwID, mac, nodeID)
		return false
	}

	store := s.joinReqStore
	hub := s.hub

	// Arm new 30s handshake window before publishing join-grant downlink.
	if s.presenceTracker != nil {
		s.presenceTracker.StartHandshake(gwID, nodeID, presence.DefaultHandshakeTimeout, attemptUpdatedAt, func(timedOutGw string, timedOutNode int, fencedAt time.Time) {
			if updater, ok := store.(storage.NodeHandshakeStatusUpdater); ok {
				tCtx, tCancel := context.WithTimeout(context.Background(), 5*time.Second)
				updated, tErr := updater.TransitionNodeHealthStatus(
					tCtx,
					timedOutGw,
					timedOutNode,
					domain.HealthStatusWaiting,
					domain.HealthStatusHandshakeFail,
					fencedAt,
				)
				tCancel()
				if tErr != nil {
					log.Printf("[MQTT Subscriber] Failed to persist HANDSHAKE_FAIL for gw=%s node_id=%d: %v", timedOutGw, timedOutNode, tErr)
					return
				}
				if updated {
					log.Printf("[MQTT Subscriber] Node handshake timed out (30s): gw=%s node_id=%d -> HANDSHAKE_FAIL", timedOutGw, timedOutNode)
					s.broadcastNodeStatus(hub, timedOutGw, timedOutNode, domain.HealthStatusHandshakeFail, s.nowUTC())
				}
			}
		})
	}

	s.broadcastNodeStatus(hub, gwID, nodeID, domain.HealthStatusWaiting, attemptUpdatedAt)
	return true
}

func (s *GatewayStatusSubscriber) broadcastNodeStatus(hub RealtimeBroadcaster, gwID string, nodeID int, status domain.HealthStatus, at time.Time) {
	if hub == nil || nodeID < 1 || nodeID > 254 {
		return
	}
	if at.IsZero() {
		at = s.nowUTC()
	}
	ts := realtime.FormatUTCZ(at)
	bCtx, bCancel := context.WithTimeout(context.Background(), nodeStatusBroadcastTimeout)
	err := hub.BroadcastNodeStatus(bCtx, realtime.NodeStatusChangedPayload{
		GatewayID: gwID,
		NodeID:    uint8(nodeID),
		Status:    string(status),
		UpdatedAt: &ts,
	})
	bCancel()
	if err != nil {
		log.Printf("[MQTT Subscriber] Warning: failed to broadcast NODE_STATUS_CHANGED (%s) for gw=%s node_id=%d: %v", status, gwID, nodeID, err)
	}
}

// PublishJoinWait sends a downlink wait message to the Gateway over MQTT.
func (s *GatewayStatusSubscriber) PublishJoinWait(ctx context.Context, gatewayID string, deviceMAC string) error {
	if s.client == nil || !s.client.IsConnected() {
		return fmt.Errorf("MQTT client is not connected")
	}

	topic := fmt.Sprintf("iot/v1/gw/%s/downlink/join-wait", gatewayID)
	payloadMap := map[string]interface{}{
		"gateway_id": gatewayID,
		"device_mac": deviceMAC,
		"status":     "WAIT",
		"timestamp":  time.Now().UTC().Format(time.RFC3339),
	}

	payloadBytes, err := json.Marshal(payloadMap)
	if err != nil {
		return fmt.Errorf("marshal join wait: %w", err)
	}

	token := s.client.Publish(topic, 1, false, payloadBytes)
	if token.Wait() && token.Error() != nil {
		return fmt.Errorf("publish join wait error: %w", token.Error())
	}

	log.Printf("[MQTT Downlink] Successfully published join wait to %s: %s", topic, string(payloadBytes))
	return nil
}

// PublishJoinReject sends a downlink reject message to the Gateway over MQTT.
func (s *GatewayStatusSubscriber) PublishJoinReject(ctx context.Context, gatewayID string, deviceMAC string) error {
	if s.client == nil || !s.client.IsConnected() {
		return fmt.Errorf("MQTT client is not connected")
	}

	topic := fmt.Sprintf("iot/v1/gw/%s/downlink/join-reject", gatewayID)
	payloadMap := map[string]interface{}{
		"gateway_id": gatewayID,
		"device_mac": deviceMAC,
		"status":     "REJECTED",
		"timestamp":  time.Now().UTC().Format(time.RFC3339),
	}

	payloadBytes, err := json.Marshal(payloadMap)
	if err != nil {
		return fmt.Errorf("marshal join reject: %w", err)
	}

	token := s.client.Publish(topic, 1, false, payloadBytes)
	if token.Wait() && token.Error() != nil {
		return fmt.Errorf("publish join reject error: %w", token.Error())
	}

	log.Printf("[MQTT Downlink] Successfully published join reject to %s: %s", topic, string(payloadBytes))
	return nil
}

// PublishJoinGrant sends a downlink grant message to the Gateway over MQTT.
func (s *GatewayStatusSubscriber) PublishJoinGrant(ctx context.Context, gatewayID string, deviceMAC string, nodeID int) error {
	if s.client == nil || !s.client.IsConnected() {
		return fmt.Errorf("MQTT client is not connected")
	}

	topic := fmt.Sprintf("iot/v1/gw/%s/downlink/join-grant", gatewayID)
	payloadMap := map[string]interface{}{
		"gateway_id": gatewayID,
		"device_mac": deviceMAC,
		"node_id":    nodeID,
		"status":     "APPROVED",
		"timestamp":  time.Now().UTC().Format(time.RFC3339),
	}

	payloadBytes, err := json.Marshal(payloadMap)
	if err != nil {
		return fmt.Errorf("marshal join grant: %w", err)
	}

	token := s.client.Publish(topic, 1, false, payloadBytes)
	if token.Wait() && token.Error() != nil {
		return fmt.Errorf("publish join grant error: %w", token.Error())
	}

	log.Printf("[MQTT Downlink] Successfully published join grant to %s: %s", topic, string(payloadBytes))
	return nil
}

// PublishNodeRevoke sends a downlink revoke message to the Gateway over MQTT.
func (s *GatewayStatusSubscriber) PublishNodeRevoke(ctx context.Context, gatewayID string, nodeID int) error {
	if s.client == nil || !s.client.IsConnected() {
		return fmt.Errorf("MQTT client is not connected")
	}

	topic := fmt.Sprintf("iot/v1/gw/%s/downlink/node-revoke", gatewayID)
	payloadMap := map[string]interface{}{
		"node_id": nodeID,
	}

	payloadBytes, err := json.Marshal(payloadMap)
	if err != nil {
		return fmt.Errorf("marshal node revoke: %w", err)
	}

	token := s.client.Publish(topic, 1, false, payloadBytes)
	if token.Wait() && token.Error() != nil {
		return fmt.Errorf("publish node revoke error: %w", token.Error())
	}

	log.Printf("[MQTT Downlink] Successfully published node revoke to %s: %s", topic, string(payloadBytes))
	return nil
}

// PublishTestMode publishes the exact 1-byte raw binary [0x53] test-mode downlink command
// to iot/v1/gw/{gateway_id}/downlink/test-mode with QoS 1 and Retain=false.
func (s *GatewayStatusSubscriber) PublishTestMode(ctx context.Context, gatewayID string) error {
	if err := ctx.Err(); err != nil {
		return err
	}

	topic, err := BuildDownlinkTestModeTopic(gatewayID)
	if err != nil {
		return err
	}

	if s.client == nil || !s.client.IsConnected() {
		return ErrMQTTNotConnected
	}

	payload := []byte{TestModePayloadByte}
	token := s.client.Publish(topic, 1, false, payload)
	select {
	case <-token.Done():
		if err := token.Error(); err != nil {
			return fmt.Errorf("publish test mode to %s: %w", gatewayID, err)
		}
		log.Printf("[MQTT Downlink] Successfully published test-mode [0x%02X] to %s", TestModePayloadByte, topic)
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// parsePositiveUint32 strictly parses a JSON-decoded number (float64) as a positive
// integer within [1, math.MaxUint32]. Non-numbers, NaN/Inf, zero, negatives,
// fractional values, and values exceeding uint32 range are rejected.
func parsePositiveUint32(raw interface{}) (uint32, bool) {
	f, ok := raw.(float64)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	if f < 1 || f > float64(math.MaxUint32) || math.Trunc(f) != f {
		return 0, false
	}
	return uint32(f), true
}

func extractAlertRFValues(rfMap map[string]interface{}) (*float64, *float64) {
	var rssiPtr *float64
	if raw, ok := rfMap["rssi_dbm"]; ok {
		if v, ok := raw.(float64); ok && !math.IsNaN(v) && !math.IsInf(v, 0) {
			val := v
			rssiPtr = &val
		}
	}

	var snrPtr *float64
	if raw, ok := rfMap["snr_db"]; ok {
		if v, ok := raw.(float64); ok && !math.IsNaN(v) && !math.IsInf(v, 0) {
			val := v
			snrPtr = &val
		}
	}

	return rssiPtr, snrPtr
}

// Stop closes the subscriber connection.
func (s *GatewayStatusSubscriber) Stop() {
	select {
	case <-s.stopTicker:
	default:
		close(s.stopTicker)
	}
	if s.client != nil && s.client.IsConnected() {
		s.client.Disconnect(250)
	}
}

// ingestAlertRF safely ingests physical-layer LoRa RF metrics embedded within an alert envelope.
// Any malformed or invalid field is safely ignored without impacting the alert business event.
func (s *GatewayStatusSubscriber) ingestAlertRF(gwID string, nodeID int, rfMap map[string]interface{}, defaultEpoch string, defaultSeq string) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[MQTT Subscriber] Recovered from panic ingesting alert RF: %v", r)
		}
	}()

	s.mu.Lock()
	tracker := s.rfTracker
	s.mu.Unlock()
	if tracker == nil {
		return
	}

	rssiVal, ok := rfMap["rssi_dbm"]
	if !ok {
		return
	}
	rssiFloat, ok := rssiVal.(float64)
	if !ok {
		return
	}
	rssiDbm := int(rssiFloat)

	snrVal, ok := rfMap["snr_db"]
	if !ok {
		return
	}
	snrDb, ok := snrVal.(float64)
	if !ok {
		return
	}

	var chIdx *int
	if chVal, ok := rfMap["channel_idx"]; ok && chVal != nil {
		if chFloat, ok := chVal.(float64); ok {
			c := int(chFloat)
			chIdx = &c
		}
	}

	epoch := defaultEpoch
	if ep, ok := rfMap["gateway_epoch"].(string); ok && ep != "" {
		epoch = ep
	}

	seqStr := defaultSeq
	if sq, ok := rfMap["sample_seq"].(string); ok && sq != "" {
		seqStr = sq
	}
	sampleSeq, err := strconv.ParseUint(seqStr, 10, 64)
	if err != nil {
		return
	}

	monoUS := uint64(0)
	if mu, ok := rfMap["rx_monotonic_us"].(string); ok && mu != "" {
		monoUS, _ = strconv.ParseUint(mu, 10, 64)
	} else if mu, ok := rfMap["sample_monotonic_us"].(string); ok && mu != "" {
		monoUS, _ = strconv.ParseUint(mu, 10, 64)
	}

	source := "UP_EVENT"
	if src, ok := rfMap["source"].(string); ok && src != "" {
		source = src
	}

	validation := "VERIFIED"
	if val, ok := rfMap["validation"].(string); ok && val != "" {
		validation = val
	}

	ok, reason := tracker.UpdateNodeRFWithReason(gwID, nodeID, rssiDbm, snrDb, chIdx, source, validation, epoch, sampleSeq, monoUS, 0)
	if s.rfLogLimiter != nil && s.rfLogLimiter.Allow(context.Background(), gwID) {
		if ok {
			log.Printf("[MQTT Subscriber] Accepted alert RF sample: gw=%s node=%d epoch=%s seq=%d reason=%s",
				gwID, nodeID, epoch, sampleSeq, reason)
		} else {
			log.Printf("[MQTT Subscriber] Rejected alert RF sample: gw=%s node=%d epoch=%s seq=%d reason=%s",
				gwID, nodeID, epoch, sampleSeq, reason)
		}
	}
}

// handleRFMetricsMessage processes dedicated LoRa RF metrics publications.
// Topic: iot/v1/gw/{gateway_id}/uplink/rf-metrics
func (s *GatewayStatusSubscriber) handleRFMetricsMessage(client paho.Client, msg paho.Message) {
	topic := msg.Topic()
	payload := msg.Payload()

	match := rfMetricsTopicPattern.FindStringSubmatch(topic)
	if len(match) < 2 {
		log.Printf("[MQTT Subscriber] Invalid rf-metrics topic: %s", topic)
		return
	}
	topicGwID := match[1]

	var p RFMetricsPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		log.Printf("[MQTT Subscriber] Failed to unmarshal rf-metrics payload on %s: %v", topic, err)
		return
	}

	if p.GatewayID != "" && p.GatewayID != topicGwID {
		log.Printf("[MQTT Subscriber] rf-metrics gateway_id mismatch: topic=%s payload=%s", topicGwID, p.GatewayID)
		return
	}

	gwID := topicGwID
	if p.GatewayID != "" {
		gwID = p.GatewayID
	}

	if p.GatewayEpoch == "" {
		log.Printf("[MQTT Subscriber] rf-metrics missing gateway_epoch on %s", topic)
		return
	}

	s.mu.Lock()
	tracker := s.rfTracker
	s.mu.Unlock()
	if tracker == nil {
		return
	}

	if len(p.Samples) > 0 {
		for _, smp := range p.Samples {
			s.processRFMetricSample(tracker, gwID, p.GatewayEpoch, smp)
		}
	} else {
		// Single sample envelope
		smp := RFMetricsSample{
			SampleSeq:         p.SampleSeq,
			SampleMonotonicUS: p.SampleMonotonicUS,
			AgeMs:             p.AgeMs,
			Kind:              p.Kind,
			ChannelIdx:        p.ChannelIdx,
			NodeID:            p.NodeID,
			RssiDbm:           p.RssiDbm,
			SnrDb:             p.SnrDb,
			Source:            p.Source,
			Validation:        p.Validation,
			ChannelRssiDbm:    p.ChannelRssiDbm,
			SampleContext:     p.SampleContext,
		}
		s.processRFMetricSample(tracker, gwID, p.GatewayEpoch, smp)
	}
}

func (s *GatewayStatusSubscriber) processRFMetricSample(tracker *presence.RFTracker, gwID, epoch string, smp RFMetricsSample) {
	seq, err := strconv.ParseUint(smp.SampleSeq, 10, 64)
	if err != nil {
		return
	}
	monoUS, _ := strconv.ParseUint(smp.SampleMonotonicUS, 10, 64)
	ageMs := uint32(0)
	if smp.AgeMs != nil {
		ageMs = *smp.AgeMs
	}

	switch smp.Kind {
	case "NODE_UPLINK":
		if smp.NodeID == nil || smp.RssiDbm == nil || smp.SnrDb == nil {
			return
		}
		ok, reason := tracker.UpdateNodeRFWithReason(
			gwID,
			*smp.NodeID,
			*smp.RssiDbm,
			*smp.SnrDb,
			smp.ChannelIdx,
			smp.Source,
			smp.Validation,
			epoch,
			seq,
			monoUS,
			ageMs,
		)
		if s.rfLogLimiter != nil && s.rfLogLimiter.Allow(context.Background(), gwID) {
			if ok {
				log.Printf("[MQTT Subscriber] Accepted rf-metrics node sample: gw=%s node=%d epoch=%s seq=%d reason=%s",
					gwID, *smp.NodeID, epoch, seq, reason)
			} else {
				log.Printf("[MQTT Subscriber] Rejected rf-metrics node sample: gw=%s node=%d epoch=%s seq=%d reason=%s",
					gwID, *smp.NodeID, epoch, seq, reason)
			}
		}
	case "CHANNEL":
		if smp.ChannelIdx == nil || smp.ChannelRssiDbm == nil {
			return
		}
		ok, reason := tracker.UpdateChannelRFWithReason(
			gwID,
			*smp.ChannelIdx,
			*smp.ChannelRssiDbm,
			smp.SampleContext,
			epoch,
			seq,
			monoUS,
			ageMs,
		)
		if s.rfLogLimiter != nil && s.rfLogLimiter.Allow(context.Background(), gwID) {
			if ok {
				log.Printf("[MQTT Subscriber] Accepted rf-metrics channel sample: gw=%s ch=%d epoch=%s seq=%d reason=%s",
					gwID, *smp.ChannelIdx, epoch, seq, reason)
			} else {
				log.Printf("[MQTT Subscriber] Rejected rf-metrics channel sample: gw=%s ch=%d epoch=%s seq=%d reason=%s",
					gwID, *smp.ChannelIdx, epoch, seq, reason)
			}
		}
	}
}
