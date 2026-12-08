package mqtt

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	paho "github.com/eclipse/paho.mqtt.golang"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/presence"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/realtime"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/testmode"
)

type mockMessage struct {
	topic     string
	payload   []byte
	duplicate bool
}

func (m *mockMessage) Duplicate() bool   { return m.duplicate }
func (m *mockMessage) Qos() byte         { return 1 }
func (m *mockMessage) Retained() bool    { return false }
func (m *mockMessage) Topic() string     { return m.topic }
func (m *mockMessage) MessageID() uint16 { return 1 }
func (m *mockMessage) Payload() []byte   { return m.payload }
func (m *mockMessage) Ack()              {}

type mockJoinReqStorage struct {
	isRegisteredCalled bool
	lastCheckedMAC     string
	isRegistered       bool
	checkErr           error

	createdReq *domain.DeviceJoinRequest
	createErr  error

	customReq *domain.DeviceJoinRequest
	isNew     bool

	mu                sync.Mutex
	transitions       []string
	transitionFences  []time.Time
	casUpdated        bool
	casErr            error
	nodeHealth        map[string]domain.HealthStatus
	nodeHealthTS      map[string]time.Time
	healthReadErr     error
	restartCalls      int
	restartErr        error
	restartResult     *bool
	restartUpdatedAt  time.Time
	onTransitionEnter func(gatewayID string, nodeID int, expectedUpdatedAt time.Time)
}

func (m *mockJoinReqStorage) IsDeviceRegistered(ctx context.Context, mac string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.isRegisteredCalled = true
	m.lastCheckedMAC = mac
	return m.isRegistered, m.checkErr
}

func (m *mockJoinReqStorage) CreateOrUpdateJoinRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.createErr != nil {
		return nil, false, m.createErr
	}
	m.createdReq = req
	if m.customReq != nil {
		return m.customReq, m.isNew, nil
	}
	now := time.Now().UTC()
	return &domain.DeviceJoinRequest{
		ID:          101,
		DeviceMAC:   req.DeviceMAC,
		GatewayID:   req.GatewayID,
		RSSI:        req.RSSI,
		SNR:         req.SNR,
		RawFrameHex: req.RawFrameHex,
		Status:      "PENDING",
		CreatedAt:   now,
		UpdatedAt:   now,
	}, true, nil
}

func (m *mockJoinReqStorage) CreateOrUpdatePendingRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, error) {
	saved, _, err := m.CreateOrUpdateJoinRequest(ctx, req)
	return saved, err
}

func (m *mockJoinReqStorage) ListPendingRequests(ctx context.Context) ([]*domain.DeviceJoinRequest, error) {
	return nil, nil
}

func (m *mockJoinReqStorage) ApproveRequest(ctx context.Context, id int64, requestedNodeID *int) (*domain.DeviceJoinRequest, error) {
	return nil, nil
}

func (m *mockJoinReqStorage) RejectRequest(ctx context.Context, id int64) error {
	return nil
}

func (m *mockJoinReqStorage) TransitionNodeHealthStatus(ctx context.Context, gatewayID string, nodeID int, fromStatus, toStatus domain.HealthStatus, expectedUpdatedAt time.Time) (bool, error) {
	m.mu.Lock()
	hook := m.onTransitionEnter
	m.mu.Unlock()
	if hook != nil {
		hook(gatewayID, nodeID, expectedUpdatedAt)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	m.transitions = append(m.transitions, fmt.Sprintf("%s:%d:%s->%s", gatewayID, nodeID, fromStatus, toStatus))
	m.transitionFences = append(m.transitionFences, expectedUpdatedAt)
	if m.casErr != nil {
		return false, m.casErr
	}
	if m.nodeHealth != nil && m.nodeHealthTS != nil {
		key := fmt.Sprintf("%s:%d", gatewayID, nodeID)
		curSt, okSt := m.nodeHealth[key]
		curTS, okTS := m.nodeHealthTS[key]
		if !okSt || !okTS || curSt != fromStatus || expectedUpdatedAt.IsZero() || !curTS.Equal(expectedUpdatedAt.UTC()) {
			return false, nil
		}
		m.nodeHealth[key] = toStatus
		m.nodeHealthTS[key] = curTS.Add(time.Microsecond)
		return true, nil
	}
	return m.casUpdated, nil
}

func (m *mockJoinReqStorage) GetNodeHealthStatus(ctx context.Context, gatewayID string, nodeID int) (domain.HealthStatus, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.healthReadErr != nil {
		return "", false, m.healthReadErr
	}
	if m.nodeHealth == nil {
		return "", false, nil
	}
	key := fmt.Sprintf("%s:%d", gatewayID, nodeID)
	st, ok := m.nodeHealth[key]
	if !ok {
		return "", false, nil
	}
	return st, true, nil
}

func (m *mockJoinReqStorage) RestartNodeHandshake(ctx context.Context, gatewayID string, nodeID int) (time.Time, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.restartCalls++
	if m.restartErr != nil {
		return time.Time{}, false, m.restartErr
	}
	if m.restartResult != nil && !*m.restartResult {
		return time.Time{}, false, nil
	}
	key := fmt.Sprintf("%s:%d", gatewayID, nodeID)
	if m.nodeHealth != nil {
		if m.nodeHealth[key] != domain.HealthStatusHandshakeFail {
			return time.Time{}, false, nil
		}
		m.nodeHealth[key] = domain.HealthStatusWaiting
	}
	if m.nodeHealthTS != nil {
		curTS := m.nodeHealthTS[key]
		nextTS := curTS.Add(time.Microsecond)
		if !m.restartUpdatedAt.IsZero() && m.restartUpdatedAt.UTC().After(nextTS) {
			nextTS = m.restartUpdatedAt.UTC()
		}
		m.nodeHealthTS[key] = nextTS
		return nextTS, true, nil
	}
	ts := m.restartUpdatedAt.UTC()
	if ts.IsZero() {
		ts = time.Now().UTC()
	}
	return ts, true, nil
}

func TestHandleJoinMessage_UnregisteredDevice_Dropped(t *testing.T) {
	// Capture log to verify silent drop log output
	var buf bytes.Buffer
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)

	mockStore := &mockJoinReqStorage{
		isRegistered: false,
	}
	hub := realtime.NewHub()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, hub, nil, mockStore, nil)

	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -80,
		SNR:       9.5,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	if !mockStore.isRegisteredCalled {
		t.Fatal("expected IsDeviceRegistered to be called")
	}
	if mockStore.lastCheckedMAC != "aabbccddeeff" {
		t.Fatalf("expected checked MAC to be aabbccddeeff, got %s", mockStore.lastCheckedMAC)
	}
	if mockStore.createdReq != nil {
		t.Fatal("expected CreateOrUpdatePendingRequest NOT to be called for unregistered device")
	}

	// Verify exact log output
	logOutput := buf.String()
	expectedLog := "[MQTT Subscriber] Dropping join request from unregistered device: mac=aabbccddeeff"
	if !strings.Contains(logOutput, expectedLog) {
		t.Fatalf("expected log to contain %q, got: %s", expectedLog, logOutput)
	}
}

func TestHandleJoinMessage_RegisteredDevice_PendingAndBroadcast(t *testing.T) {
	mockStore := &mockJoinReqStorage{
		isRegistered: true,
	}
	hub := realtime.NewHub()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, hub, nil, mockStore, nil)

	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -75,
		SNR:       10.2,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-request",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	if !mockStore.isRegisteredCalled {
		t.Fatal("expected IsDeviceRegistered to be called")
	}
	if mockStore.createdReq == nil {
		t.Fatal("expected CreateOrUpdatePendingRequest to be called for registered device")
	}
	if mockStore.createdReq.DeviceMAC != "aabbccddeeff" {
		t.Fatalf("expected MAC aabbccddeeff, got %s", mockStore.createdReq.DeviceMAC)
	}
	if mockStore.createdReq.GatewayID != "gw-test-01" {
		t.Fatalf("expected GatewayID gw-test-01, got %s", mockStore.createdReq.GatewayID)
	}
	if mockStore.createdReq.RSSI != -75 || mockStore.createdReq.SNR != 10.2 {
		t.Fatalf("unexpected RF metrics: RSSI=%d, SNR=%.1f", mockStore.createdReq.RSSI, mockStore.createdReq.SNR)
	}
}

func TestHandleJoinMessage_InvalidMAC_Dropped(t *testing.T) {
	mockStore := &mockJoinReqStorage{
		isRegistered: true,
	}
	hub := realtime.NewHub()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, hub, nil, mockStore, nil)

	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "short",
		RSSI:      -75,
		SNR:       10.2,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-request",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	if mockStore.isRegisteredCalled {
		t.Fatal("expected IsDeviceRegistered NOT to be called for invalid MAC")
	}
	if mockStore.createdReq != nil {
		t.Fatal("expected CreateOrUpdatePendingRequest NOT to be called for invalid MAC")
	}
}

func TestHandleJoinMessage_StorageError_SafeReturn(t *testing.T) {
	mockStore := &mockJoinReqStorage{
		checkErr: errors.New("database connection refused"),
	}
	hub := realtime.NewHub()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, hub, nil, mockStore, nil)

	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -75,
		SNR:       10.2,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-request",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	if !mockStore.isRegisteredCalled {
		t.Fatal("expected IsDeviceRegistered to be called")
	}
	if mockStore.createdReq != nil {
		t.Fatal("expected CreateOrUpdatePendingRequest NOT to be called on storage error")
	}
}

func TestHandleJoinMessage_ExtractMACFromRawFrame(t *testing.T) {
	mockStore := &mockJoinReqStorage{
		isRegistered: true,
	}
	hub := realtime.NewHub()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, hub, nil, mockStore, nil)

	// Raw frame hex: VER_TYPE(0x45) + MAC(6 bytes: 010203040506) + extra payload
	rawHex := "450102030405060708090a0b0c0d0e"
	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID:   "gw-test-01",
		DeviceMAC:   "",
		RawFrameHex: rawHex,
		RSSI:        -82,
		SNR:         8.0,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	if !mockStore.isRegisteredCalled {
		t.Fatal("expected IsDeviceRegistered to be called")
	}
	if mockStore.lastCheckedMAC != "010203040506" {
		t.Fatalf("expected extracted MAC 010203040506, got %s", mockStore.lastCheckedMAC)
	}
	if mockStore.createdReq == nil {
		t.Fatal("expected CreateOrUpdatePendingRequest to be called")
	}
	if mockStore.createdReq.DeviceMAC != "010203040506" {
		t.Fatalf("expected MAC 010203040506, got %s", mockStore.createdReq.DeviceMAC)
	}
}

func TestPublishNodeRevoke_DisconnectedClient_ReturnsError(t *testing.T) {
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	err := subscriber.PublishNodeRevoke(context.Background(), "gw-test-01", 42)
	if err == nil {
		t.Fatal("expected error when MQTT client is not connected")
	}
}

type mockMqttToken struct {
	paho.Token
	err error
}

func (t *mockMqttToken) Wait() bool                       { return true }
func (t *mockMqttToken) WaitTimeout(d time.Duration) bool { return true }
func (t *mockMqttToken) Error() error                     { return t.err }

type mockMqttClient struct {
	paho.Client
	mu           sync.Mutex
	connected    bool
	published    map[string][]byte
	publishCount map[string]int
}

func (c *mockMqttClient) IsConnected() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.connected
}

func (c *mockMqttClient) Publish(topic string, qos byte, retained bool, payload interface{}) paho.Token {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.published == nil {
		c.published = make(map[string][]byte)
	}
	if c.publishCount == nil {
		c.publishCount = make(map[string]int)
	}
	switch p := payload.(type) {
	case []byte:
		c.published[topic] = p
	case string:
		c.published[topic] = []byte(p)
	default:
		b, _ := json.Marshal(p)
		c.published[topic] = b
	}
	c.publishCount[topic]++
	return &mockMqttToken{}
}

func (c *mockMqttClient) getPublishCount(topic string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.publishCount[topic]
}

type mockHub struct {
	mu                 sync.Mutex
	envelopes          []*realtime.RealtimeEnvelope
	alertPayloads      []realtime.AlertTriggeredPayload
	nodeStatusPayloads []realtime.NodeStatusChangedPayload
	nodeStatusErr      error
}

func (m *mockHub) BroadcastEnvelope(ctx context.Context, env *realtime.RealtimeEnvelope) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.envelopes = append(m.envelopes, env)
	return nil
}

func (m *mockHub) BroadcastGatewayStatus(ctx context.Context, payload realtime.GatewayStatusChangedPayload) error {
	return nil
}

func (m *mockHub) BroadcastAlert(ctx context.Context, payload realtime.AlertTriggeredPayload) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.alertPayloads = append(m.alertPayloads, payload)
	return nil
}

func (m *mockHub) getAlertPayloads() []realtime.AlertTriggeredPayload {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]realtime.AlertTriggeredPayload, len(m.alertPayloads))
	copy(out, m.alertPayloads)
	return out
}

func (m *mockHub) BroadcastNodeStatus(ctx context.Context, payload realtime.NodeStatusChangedPayload) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.nodeStatusErr != nil {
		return m.nodeStatusErr
	}
	m.nodeStatusPayloads = append(m.nodeStatusPayloads, payload)
	return nil
}

func (m *mockHub) getNodeStatusPayloads() []realtime.NodeStatusChangedPayload {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]realtime.NodeStatusChangedPayload, len(m.nodeStatusPayloads))
	copy(out, m.nodeStatusPayloads)
	return out
}

func TestPublishJoinWait_DisconnectedClient_ReturnsError(t *testing.T) {
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	err := subscriber.PublishJoinWait(context.Background(), "gw-test-01", "aabbccddeeff")
	if err == nil {
		t.Fatal("expected error when MQTT client is not connected")
	}
}

func TestPublishJoinReject_DisconnectedClient_ReturnsError(t *testing.T) {
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	err := subscriber.PublishJoinReject(context.Background(), "gw-test-01", "aabbccddeeff")
	if err == nil {
		t.Fatal("expected error when MQTT client is not connected")
	}
}

func TestPublishJoinWait_Success(t *testing.T) {
	mockClient := &mockMqttClient{connected: true}
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	subscriber.client = mockClient

	err := subscriber.PublishJoinWait(context.Background(), "gw-test-01", "aabbccddeeff")
	if err != nil {
		t.Fatalf("unexpected error publishing join wait: %v", err)
	}

	expectedTopic := "iot/v1/gw/gw-test-01/downlink/join-wait"
	payload, ok := mockClient.published[expectedTopic]
	if !ok {
		t.Fatalf("expected message on topic %s, published topics: %+v", expectedTopic, mockClient.published)
	}

	var data map[string]interface{}
	if err := json.Unmarshal(payload, &data); err != nil {
		t.Fatalf("failed to unmarshal payload: %v", err)
	}

	if data["gateway_id"] != "gw-test-01" {
		t.Errorf("expected gateway_id gw-test-01, got %v", data["gateway_id"])
	}
	if data["device_mac"] != "aabbccddeeff" {
		t.Errorf("expected device_mac aabbccddeeff, got %v", data["device_mac"])
	}
	if data["status"] != "WAIT" {
		t.Errorf("expected status WAIT, got %v", data["status"])
	}
}

func TestPublishJoinReject_Success(t *testing.T) {
	mockClient := &mockMqttClient{connected: true}
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	subscriber.client = mockClient

	err := subscriber.PublishJoinReject(context.Background(), "gw-test-01", "aabbccddeeff")
	if err != nil {
		t.Fatalf("unexpected error publishing join reject: %v", err)
	}

	expectedTopic := "iot/v1/gw/gw-test-01/downlink/join-reject"
	payload, ok := mockClient.published[expectedTopic]
	if !ok {
		t.Fatalf("expected message on topic %s, published topics: %+v", expectedTopic, mockClient.published)
	}

	var data map[string]interface{}
	if err := json.Unmarshal(payload, &data); err != nil {
		t.Fatalf("failed to unmarshal payload: %v", err)
	}

	if data["gateway_id"] != "gw-test-01" {
		t.Errorf("expected gateway_id gw-test-01, got %v", data["gateway_id"])
	}
	if data["device_mac"] != "aabbccddeeff" {
		t.Errorf("expected device_mac aabbccddeeff, got %v", data["device_mac"])
	}
	if data["status"] != "REJECTED" {
		t.Errorf("expected status REJECTED, got %v", data["status"])
	}
}

func TestHandleJoinMessage_ValidDevice_PublishesJoinWaitAndBroadcastsWS(t *testing.T) {
	mockClient := &mockMqttClient{connected: true}
	mockStore := &mockJoinReqStorage{
		isRegistered: true,
	}
	mHub := &mockHub{}

	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, nil)
	subscriber.client = mockClient
	subscriber.hub = mHub

	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -75,
		SNR:       10.2,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	// Verify downlink join-wait was published
	waitTopic := "iot/v1/gw/gw-test-01/downlink/join-wait"
	if _, ok := mockClient.published[waitTopic]; !ok {
		t.Fatalf("expected downlink join-wait on topic %s", waitTopic)
	}

	// Verify WebSocket broadcast occurred for new request
	if len(mHub.envelopes) != 1 {
		t.Fatalf("expected 1 WebSocket envelope broadcast, got %d", len(mHub.envelopes))
	}
	if mHub.envelopes[0].Type != "NODE_JOIN_REQUEST" {
		t.Errorf("expected envelope type NODE_JOIN_REQUEST, got %s", mHub.envelopes[0].Type)
	}
}

func TestHandleJoinMessage_Deduplication_PendingDoesNotBroadcastWS(t *testing.T) {
	mockClient := &mockMqttClient{connected: true}
	now := time.Now().UTC()
	mockStore := &mockJoinReqStorage{
		isRegistered: true,
		customReq: &domain.DeviceJoinRequest{
			ID:        10,
			DeviceMAC: "aabbccddeeff",
			GatewayID: "gw-test-01",
			Status:    "PENDING",
			CreatedAt: now.Add(-time.Minute),
			UpdatedAt: now,
		},
		isNew: false, // duplicate pending request
	}
	mHub := &mockHub{}

	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, nil)
	subscriber.client = mockClient
	subscriber.hub = mHub

	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -75,
		SNR:       10.2,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	// Verify downlink join-wait was still published to keep node in rxsingle
	waitTopic := "iot/v1/gw/gw-test-01/downlink/join-wait"
	if _, ok := mockClient.published[waitTopic]; !ok {
		t.Fatalf("expected downlink join-wait on topic %s", waitTopic)
	}

	// Verify WebSocket broadcast was suppressed for duplicate pending request
	if len(mHub.envelopes) != 0 {
		t.Fatalf("expected 0 WebSocket envelope broadcasts for duplicate pending request, got %d", len(mHub.envelopes))
	}
}

func TestHandleJoinMessage_Deduplication_ApprovedDoesNotBroadcastWS(t *testing.T) {
	mockClient := &mockMqttClient{connected: true}
	now := time.Now().UTC()
	nodeID := 4
	mockStore := &mockJoinReqStorage{
		isRegistered: true,
		customReq: &domain.DeviceJoinRequest{
			ID:             10,
			DeviceMAC:      "aabbccddeeff",
			GatewayID:      "gw-test-01",
			Status:         "APPROVED",
			AssignedNodeID: &nodeID,
			CreatedAt:      now.Add(-time.Hour),
			UpdatedAt:      now,
		},
		isNew: false, // already approved
	}
	mHub := &mockHub{}

	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, nil)
	subscriber.client = mockClient
	subscriber.hub = mHub

	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -75,
		SNR:       10.2,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	// Verify join-wait was NOT published for an already-approved device
	waitTopic := "iot/v1/gw/gw-test-01/downlink/join-wait"
	if _, ok := mockClient.published[waitTopic]; ok {
		t.Fatalf("expected NO downlink join-wait for already approved device")
	}

	// Verify downlink join-grant WAS automatically re-dispatched
	grantTopic := "iot/v1/gw/gw-test-01/downlink/join-grant"
	grantPayload, ok := mockClient.published[grantTopic]
	if !ok {
		t.Fatalf("expected auto re-dispatched join-grant on topic %s", grantTopic)
	}
	var grantData map[string]interface{}
	if err := json.Unmarshal(grantPayload, &grantData); err != nil {
		t.Fatalf("failed to unmarshal grant payload: %v", err)
	}
	if grantData["gateway_id"] != "gw-test-01" {
		t.Errorf("expected gateway_id gw-test-01, got %v", grantData["gateway_id"])
	}
	if grantData["device_mac"] != "aabbccddeeff" {
		t.Errorf("expected device_mac aabbccddeeff, got %v", grantData["device_mac"])
	}
	if grantData["node_id"] != float64(4) {
		t.Errorf("expected node_id 4, got %v", grantData["node_id"])
	}
	if grantData["status"] != "APPROVED" {
		t.Errorf("expected status APPROVED, got %v", grantData["status"])
	}

	// Verify WebSocket broadcast was suppressed for already approved device
	if len(mHub.envelopes) != 0 {
		t.Fatalf("expected 0 WebSocket envelope broadcasts for already approved device, got %d", len(mHub.envelopes))
	}
}

func TestHandleJoinMessage_ApprovedWithRawFrameHexOnly_ReDispatchesGrantWithoutWS(t *testing.T) {
	mockClient := &mockMqttClient{connected: true}
	now := time.Now().UTC()
	nodeID := 1
	mockStore := &mockJoinReqStorage{
		isRegistered: true,
		customReq: &domain.DeviceJoinRequest{
			ID:             22,
			DeviceMAC:      "a0b765cdb33c",
			GatewayID:      "gw-a",
			Status:         "APPROVED",
			AssignedNodeID: &nodeID,
			CreatedAt:      now.Add(-time.Minute),
			UpdatedAt:      now,
		},
		isNew: false,
	}
	mHub := &mockHub{}

	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, nil)
	subscriber.client = mockClient
	subscriber.hub = mHub

	// Matches gateway_v2_join_build_relay_json where device_mac is omitted and extracted from raw_frame_hex[1:7]
	rawHex := "45a0b765cdb33c0100000002" + strings.Repeat("aa", 56)
	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID:   "gw-a",
		RawFrameHex: rawHex,
		RSSI:        -61,
		SNR:         6.2,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-a/uplink/join-hello",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	if _, ok := mockClient.published["iot/v1/gw/gw-a/downlink/join-wait"]; ok {
		t.Fatalf("expected NO downlink join-wait when device is already APPROVED")
	}
	grantPayload, ok := mockClient.published["iot/v1/gw/gw-a/downlink/join-grant"]
	if !ok {
		t.Fatalf("expected downlink join-grant on iot/v1/gw/gw-a/downlink/join-grant")
	}
	var grantData map[string]interface{}
	if err := json.Unmarshal(grantPayload, &grantData); err != nil {
		t.Fatalf("failed to unmarshal grant payload: %v", err)
	}
	if grantData["device_mac"] != "a0b765cdb33c" || grantData["node_id"] != float64(1) {
		t.Fatalf("unexpected grant payload: %+v", grantData)
	}
	if len(mHub.envelopes) != 0 {
		t.Fatalf("expected 0 WebSocket broadcasts for already approved device, got %d", len(mHub.envelopes))
	}
}

func TestHandleJoinMessage_ApprovedInvalidNodeID_DoesNotPublishWaitOrGrant(t *testing.T) {
	mockClient := &mockMqttClient{connected: true}
	now := time.Now().UTC()
	mockStore := &mockJoinReqStorage{
		isRegistered: true,
		customReq: &domain.DeviceJoinRequest{
			ID:             33,
			DeviceMAC:      "aabbccddeeff",
			GatewayID:      "gw-test-01",
			Status:         "APPROVED",
			AssignedNodeID: nil,
			CreatedAt:      now.Add(-time.Minute),
			UpdatedAt:      now,
		},
		isNew: false,
	}
	mHub := &mockHub{}

	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, nil)
	subscriber.client = mockClient
	subscriber.hub = mHub

	payloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -75,
		SNR:       10.2,
	})
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
		payload: payloadBytes,
	}

	subscriber.handleJoinMessage(nil, msg)

	if len(mockClient.published) != 0 {
		t.Fatalf("expected no MQTT downlink publications when assigned_node_id is nil, got: %+v", mockClient.published)
	}
	if len(mHub.envelopes) != 0 {
		t.Fatalf("expected 0 WebSocket broadcasts, got %d", len(mHub.envelopes))
	}
}

func TestHandleRFMetricsMessage_NodeUplink_NegativeAndZeroSNR(t *testing.T) {
	tracker := presence.NewRFTracker()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	subscriber.SetRFTracker(tracker)

	// 1. Ingest sample with negative SNR (-7.75 dB)
	payload1 := `{
		"schema_version": "1.0-draft",
		"gateway_id": "gw01",
		"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
		"sample_seq": "1001",
		"sample_monotonic_us": "1234567890",
		"age_ms": 15,
		"kind": "NODE_UPLINK",
		"channel_idx": 4,
		"node_id": 12,
		"rssi_dbm": -88,
		"snr_db": -7.75,
		"source": "UP_EVENT",
		"validation": "VERIFIED"
	}`
	msg1 := &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/rf-metrics",
		payload: []byte(payload1),
	}
	subscriber.handleRFMetricsMessage(nil, msg1)

	view1 := tracker.GetNodeRFView("gw01", 12)
	if view1 == nil {
		t.Fatalf("expected node RF view for node 12, got nil")
	}
	if view1.RssiDbm != -88 {
		t.Errorf("expected rssi -88, got %d", view1.RssiDbm)
	}
	if view1.SnrDb != -7.75 {
		t.Errorf("expected snr -7.75, got %v", view1.SnrDb)
	}
	if view1.ChannelIdx == nil || *view1.ChannelIdx != 4 {
		t.Errorf("expected channel_idx 4, got %v", view1.ChannelIdx)
	}
	if view1.Source != "UP_EVENT" || view1.Validation != "VERIFIED" {
		t.Errorf("unexpected source/validation: %s/%s", view1.Source, view1.Validation)
	}

	// 2. Ingest next sample with exact 0.0 SNR
	payload2 := `{
		"schema_version": "1.0-draft",
		"gateway_id": "gw01",
		"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
		"sample_seq": "1002",
		"sample_monotonic_us": "1234570000",
		"age_ms": 10,
		"kind": "NODE_UPLINK",
		"channel_idx": 4,
		"node_id": 12,
		"rssi_dbm": -79,
		"snr_db": 0.0,
		"source": "UP_HEARTBEAT_ACK",
		"validation": "VERIFIED"
	}`
	msg2 := &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/rf-metrics",
		payload: []byte(payload2),
	}
	subscriber.handleRFMetricsMessage(nil, msg2)

	view2 := tracker.GetNodeRFView("gw01", 12)
	if view2 == nil {
		t.Fatalf("expected node RF view for node 12, got nil")
	}
	if view2.RssiDbm != -79 {
		t.Errorf("expected rssi -79, got %d", view2.RssiDbm)
	}
	if view2.SnrDb != 0.0 {
		t.Errorf("expected snr 0.0, got %v", view2.SnrDb)
	}
}

func TestHandleRFMetricsMessage_TopicPayloadGatewayMismatch(t *testing.T) {
	tracker := presence.NewRFTracker()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	subscriber.SetRFTracker(tracker)

	payload := `{
		"schema_version": "1.0-draft",
		"gateway_id": "gw-mismatch",
		"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
		"sample_seq": "1001",
		"sample_monotonic_us": "1234567890",
		"kind": "NODE_UPLINK",
		"node_id": 12,
		"rssi_dbm": -88,
		"snr_db": 5.0
	}`
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/rf-metrics",
		payload: []byte(payload),
	}
	subscriber.handleRFMetricsMessage(nil, msg)

	if view := tracker.GetNodeRFView("gw01", 12); view != nil {
		t.Fatalf("expected nil view due to gateway mismatch, got %+v", view)
	}
}

func TestHandleRFMetricsMessage_ChannelEnergy(t *testing.T) {
	tracker := presence.NewRFTracker()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	subscriber.SetRFTracker(tracker)

	payload := `{
		"schema_version": "1.0-draft",
		"gateway_id": "gw01",
		"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
		"sample_seq": "1002",
		"sample_monotonic_us": "1234570000",
		"age_ms": 20,
		"kind": "CHANNEL",
		"channel_idx": 0,
		"channel_rssi_dbm": -108,
		"sample_context": "RX_IDLE"
	}`
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/rf-metrics",
		payload: []byte(payload),
	}
	subscriber.handleRFMetricsMessage(nil, msg)

	chView := tracker.GetChannelRFView("gw01", 0)
	if chView == nil {
		t.Fatalf("expected channel RF view for gw01 ch0, got nil")
	}
	if chView.ChannelRssiDbm != -108 {
		t.Errorf("expected channel rssi -108, got %d", chView.ChannelRssiDbm)
	}
	if chView.SampleContext != "RX_IDLE" {
		t.Errorf("expected RX_IDLE, got %s", chView.SampleContext)
	}
}

func TestHandleRFMetricsMessage_BatchedSamples(t *testing.T) {
	tracker := presence.NewRFTracker()
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
	subscriber.SetRFTracker(tracker)

	payload := `{
		"schema_version": "1.0-draft",
		"gateway_id": "gw01",
		"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
		"samples": [
			{
				"sample_seq": "2001",
				"sample_monotonic_us": "1234571000",
				"age_ms": 10,
				"kind": "NODE_UPLINK",
				"channel_idx": 1,
				"node_id": 5,
				"rssi_dbm": -72,
				"snr_db": 0.0,
				"source": "UP_HEARTBEAT_ACK",
				"validation": "VERIFIED"
			},
			{
				"sample_seq": "2002",
				"sample_monotonic_us": "1234572000",
				"age_ms": 5,
				"kind": "CHANNEL",
				"channel_idx": 1,
				"channel_rssi_dbm": -102,
				"sample_context": "RX_ACTIVE"
			}
		]
	}`
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/rf-metrics",
		payload: []byte(payload),
	}
	subscriber.handleRFMetricsMessage(nil, msg)

	nodeView := tracker.GetNodeRFView("gw01", 5)
	if nodeView == nil {
		t.Fatalf("expected node RF view for node 5, got nil")
	}
	if nodeView.RssiDbm != -72 || nodeView.SnrDb != 0.0 {
		t.Errorf("unexpected node RF view: %+v", nodeView)
	}

	chView := tracker.GetChannelRFView("gw01", 1)
	if chView == nil {
		t.Fatalf("expected channel RF view for gw01 ch1, got nil")
	}
	if chView.ChannelRssiDbm != -102 || chView.SampleContext != "RX_ACTIVE" {
		t.Errorf("unexpected channel RF view: %+v", chView)
	}
}

type mockEventStore struct {
	mu            sync.Mutex
	recorded      *domain.Event
	nodeHealth    *domain.NodeHealth
	nodeHealthErr error
}

func (m *mockEventStore) RecordEvent(ctx context.Context, event *domain.Event) (*storage.EventRecordResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.recorded = event
	return &storage.EventRecordResult{EventID: 1, IsDuplicate: false, Status: "INSERTED"}, nil
}

func (m *mockEventStore) GetEvent(ctx context.Context, gatewayID, eventID string) (*domain.Event, error) {
	return nil, nil
}

func (m *mockEventStore) QuarantineEvent(ctx context.Context, q *storage.QuarantineRecord) error {
	return nil
}

func (m *mockEventStore) RecordHealthUpdate(ctx context.Context, h *domain.NodeHealth) error {
	return nil
}

func (m *mockEventStore) GetNodeHealth(ctx context.Context, gatewayID string, nodeID uint8) (*domain.NodeHealth, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.nodeHealthErr != nil {
		return nil, m.nodeHealthErr
	}
	if m.nodeHealth != nil {
		return m.nodeHealth, nil
	}
	return nil, storage.ErrHealthNotFound
}

func TestHandleAlertMessage_WithValidRF(t *testing.T) {
	tracker := presence.NewRFTracker()
	mockEvtStore := &mockEventStore{}
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, mockEvtStore, nil, nil)
	subscriber.SetRFTracker(tracker)

	payload := `{
		"schema_version": "1.0-draft",
		"event_id": "gw01:550e8400-e29b-41d4-a716-446655440000:43",
		"gateway_id": "gw01",
		"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
		"event_seq": "43",
		"observed_at": "2026-11-14T08:00:00Z",
		"observed_time_source": "gateway_utc",
		"radio_rx_monotonic_us": "123456789",
		"buffered": false,
		"node_id": 7,
		"superframe_seq": 101,
		"seq_num": 52,
		"schedule_version": 5,
		"severity": "P1_HIGH",
		"data": {
			"event_ref": 1001,
			"event_code": 1,
			"event_value": 1,
			"observed_at": "2026-11-14T08:00:00Z"
		},
		"radio_ack_sent": true,
		"rf": {
			"rssi_dbm": -82,
			"snr_db": -7.75,
			"channel_idx": 3,
			"rx_monotonic_us": "123456789",
			"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
			"sample_seq": "1007"
		}
	}`
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(payload),
	}
	subscriber.handleAlertMessage(nil, msg)

	mockEvtStore.mu.Lock()
	recorded := mockEvtStore.recorded
	mockEvtStore.mu.Unlock()

	if recorded == nil {
		t.Fatalf("expected alert event to be recorded in DB")
	}
	if recorded.NodeID != 7 {
		t.Errorf("expected recorded node_id 7, got %d", recorded.NodeID)
	}
	if recorded.Data.EventRef != 1001 {
		t.Errorf("expected recorded data.event_ref 1001, got %d", recorded.Data.EventRef)
	}

	view := tracker.GetNodeRFView("gw01", 7)
	if view == nil {
		t.Fatalf("expected node RF view for node 7, got nil")
	}
	if view.RssiDbm != -82 || view.SnrDb != -7.75 {
		t.Errorf("unexpected RF values: rssi=%d, snr=%v", view.RssiDbm, view.SnrDb)
	}
}

func TestHandleAlertMessage_WithMalformedRF_PreservesBusinessEvent(t *testing.T) {
	tracker := presence.NewRFTracker()
	mockEvtStore := &mockEventStore{}
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, mockEvtStore, nil, nil)
	subscriber.SetRFTracker(tracker)

	// Malformed snr_db (string instead of number)
	payload := `{
		"schema_version": "1.0-draft",
		"event_id": "gw01:550e8400-e29b-41d4-a716-446655440000:44",
		"gateway_id": "gw01",
		"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
		"event_seq": "44",
		"observed_at": "2026-11-14T08:00:00Z",
		"observed_time_source": "gateway_utc",
		"radio_rx_monotonic_us": "123456789",
		"buffered": false,
		"node_id": 8,
		"superframe_seq": 101,
		"seq_num": 52,
		"schedule_version": 5,
		"severity": "P1_HIGH",
		"data": {
			"event_ref": 1001,
			"event_code": 1,
			"event_value": 1,
			"observed_at": "2026-11-14T08:00:00Z"
		},
		"radio_ack_sent": true,
		"rf": {
			"rssi_dbm": -82,
			"snr_db": "not-a-number",
			"channel_idx": 3,
			"rx_monotonic_us": "123456789",
			"gateway_epoch": "550e8400-e29b-41d4-a716-446655440000",
			"sample_seq": "1008"
		}
	}`
	msg := &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(payload),
	}
	subscriber.handleAlertMessage(nil, msg)

	mockEvtStore.mu.Lock()
	recorded := mockEvtStore.recorded
	mockEvtStore.mu.Unlock()

	// Business event MUST still be recorded!
	if recorded == nil {
		t.Fatalf("expected alert event to still be recorded even when RF block is malformed")
	}
	if recorded.NodeID != 8 {
		t.Errorf("expected node_id 8, got %d", recorded.NodeID)
	}

	// RF record should NOT have been created due to malformed snr_db
	if view := tracker.GetNodeRFView("gw01", 8); view != nil {
		t.Errorf("expected nil RF view for node 8 with malformed SNR, got %+v", view)
	}
}

type orderCheckingEventStore struct {
	mockEventStore
	rfViewAtRecord *presence.NodeRFView
	tracker        *presence.RFTracker
}

func (m *orderCheckingEventStore) RecordEvent(ctx context.Context, event *domain.Event) (*storage.EventRecordResult, error) {
	res, err := m.mockEventStore.RecordEvent(ctx, event)
	m.mu.Lock()
	if m.tracker != nil {
		m.rfViewAtRecord = m.tracker.GetNodeRFView(event.GatewayID, int(event.NodeID))
	}
	m.mu.Unlock()
	return res, err
}

type orderCheckingHub struct {
	mockHub
	mu                sync.Mutex
	rfViewAtBroadcast *presence.NodeRFView
	broadcastCount    int
	tracker           *presence.RFTracker
}

func (m *orderCheckingHub) BroadcastAlert(ctx context.Context, payload realtime.AlertTriggeredPayload) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.broadcastCount++
	if m.tracker != nil {
		m.rfViewAtBroadcast = m.tracker.GetNodeRFView(payload.GatewayID, int(payload.NodeID))
	}
	return nil
}

func TestHandleAlertMessage_Ordering_RFMetricsIngestedBeforeBroadcastAndRecordEvent(t *testing.T) {
	tracker := presence.NewRFTracker()
	evtStore := &orderCheckingEventStore{tracker: tracker}
	hub := &orderCheckingHub{tracker: tracker}

	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, evtStore, nil, nil)
	subscriber.SetRFTracker(tracker)
	subscriber.hub = hub

	epoch := "550e8400-e29b-41d4-a716-446655440050"
	payload := fmt.Sprintf(`{
		"schema_version": "1.0-draft",
		"event_id": "gw-a:%s:10",
		"gateway_id": "gw-a",
		"gateway_epoch": "%s",
		"event_seq": "10",
		"observed_at": "2026-11-15T00:00:00Z",
		"observed_time_source": "gateway_utc",
		"radio_rx_monotonic_us": "123456789",
		"buffered": false,
		"node_id": 3,
		"superframe_seq": 1,
		"seq_num": 1,
		"schedule_version": 1,
		"severity": "P3_NORMAL",
		"data": {"event_ref": 10, "event_code": 1, "event_value": 42},
		"radio_ack_sent": true,
		"rf": {
			"rssi_dbm": -68,
			"snr_db": 9.5,
			"channel_idx": 2,
			"rx_monotonic_us": "123456789",
			"gateway_epoch": "%s",
			"sample_seq": "10"
		}
	}`, epoch, epoch, epoch)

	msg := &mockMessage{
		topic:   "iot/v1/gw/gw-a/uplink/alert",
		payload: []byte(payload),
	}
	subscriber.handleAlertMessage(nil, msg)

	// Verify RecordEvent executed AFTER RFTracker was updated
	evtStore.mu.Lock()
	rfAtRecord := evtStore.rfViewAtRecord
	evtStore.mu.Unlock()

	if rfAtRecord == nil {
		t.Fatalf("expected RFTracker to already contain RF data when RecordEvent was invoked")
	}
	if rfAtRecord.RssiDbm != -68 || rfAtRecord.SnrDb != 9.5 {
		t.Errorf("unexpected RF snapshot at RecordEvent: %+v", rfAtRecord)
	}

	// Verify BroadcastAlert executed AFTER RFTracker was updated
	hub.mu.Lock()
	rfAtBroadcast := hub.rfViewAtBroadcast
	count := hub.broadcastCount
	hub.mu.Unlock()

	if count != 1 {
		t.Errorf("expected 1 BroadcastAlert, got %d", count)
	}
	if rfAtBroadcast == nil {
		t.Fatalf("expected RFTracker to already contain RF data when BroadcastAlert was invoked")
	}
	if rfAtBroadcast.RssiDbm != -68 || rfAtBroadcast.SnrDb != 9.5 {
		t.Errorf("unexpected RF snapshot at BroadcastAlert: %+v", rfAtBroadcast)
	}
}

func TestHandleAlertMessage_RebootEpochTransitionAndConvergenceWithDedicatedTopic(t *testing.T) {
	tracker := presence.NewRFTracker()
	mockEvtStore := &mockEventStore{}
	subscriber := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, mockEvtStore, nil, nil)
	subscriber.SetRFTracker(tracker)

	gw := "gw-a"
	nodeID := 3
	epoch1 := "550e8400-e29b-41d4-a716-446655440001"
	epoch2 := "550e8400-e29b-41d4-a716-446655440002"

	// 1. Alert in boot epoch 1 with high sequence 62 (pre-reboot state)
	alert1 := fmt.Sprintf(`{
		"schema_version": "1.0-draft",
		"event_id": "%s:%s:62",
		"gateway_id": "%s",
		"gateway_epoch": "%s",
		"event_seq": "62",
		"observed_at": "2026-11-14T16:38:51Z",
		"observed_time_source": "gateway_utc",
		"radio_rx_monotonic_us": "1000000",
		"buffered": false,
		"node_id": %d,
		"superframe_seq": 1,
		"seq_num": 1,
		"schedule_version": 1,
		"severity": "P3_NORMAL",
		"data": {"event_ref": 62, "event_code": 1, "event_value": 20},
		"radio_ack_sent": true,
		"rf": {
			"rssi_dbm": -20,
			"snr_db": 6.5,
			"channel_idx": 2,
			"rx_monotonic_us": "1000000",
			"gateway_epoch": "%s",
			"sample_seq": "62"
		}
	}`, gw, epoch1, gw, epoch1, nodeID, epoch1)

	subscriber.handleAlertMessage(nil, &mockMessage{topic: "iot/v1/gw/gw-a/uplink/alert", payload: []byte(alert1)})

	view1 := tracker.GetNodeRFView(gw, nodeID)
	if view1 == nil || view1.RssiDbm != -20 || view1.SnrDb != 6.5 {
		t.Fatalf("unexpected view1: %+v", view1)
	}

	// 2. Gateway reboots! New epoch2 arrives with reset sequence = 1, fresh RSSI/SNR
	alert2 := fmt.Sprintf(`{
		"schema_version": "1.0-draft",
		"event_id": "%s:%s:1",
		"gateway_id": "%s",
		"gateway_epoch": "%s",
		"event_seq": "1",
		"observed_at": "2026-11-15T00:00:00Z",
		"observed_time_source": "gateway_utc",
		"radio_rx_monotonic_us": "2000000",
		"buffered": false,
		"node_id": %d,
		"superframe_seq": 1,
		"seq_num": 1,
		"schedule_version": 1,
		"severity": "P3_NORMAL",
		"data": {"event_ref": 63, "event_code": 1, "event_value": 21},
		"radio_ack_sent": true,
		"rf": {
			"rssi_dbm": -75,
			"snr_db": 8.25,
			"channel_idx": 2,
			"rx_monotonic_us": "2000000",
			"gateway_epoch": "%s",
			"sample_seq": "1"
		}
	}`, gw, epoch2, gw, epoch2, nodeID, epoch2)

	subscriber.handleAlertMessage(nil, &mockMessage{topic: "iot/v1/gw/gw-a/uplink/alert", payload: []byte(alert2)})

	view2 := tracker.GetNodeRFView(gw, nodeID)
	if view2 == nil || view2.RssiDbm != -75 || view2.SnrDb != 8.25 {
		t.Fatalf("snapshot failed to update after reboot: %+v", view2)
	}

	// 3. Dedicated rf-metrics topic delivers same sample (epoch2, seq 1):
	// Must deduplicate cleanly and NOT corrupt or overwrite snapshot
	rfMetricsDup := fmt.Sprintf(`{
		"schema_version": "1.0-draft",
		"gateway_id": "%s",
		"gateway_epoch": "%s",
		"sample_seq": "1",
		"sample_monotonic_us": "2000000",
		"kind": "NODE_UPLINK",
		"node_id": %d,
		"rssi_dbm": -75,
		"snr_db": 8.25,
		"channel_idx": 2,
		"source": "UP_EVENT",
		"validation": "VERIFIED"
	}`, gw, epoch2, nodeID)

	subscriber.handleRFMetricsMessage(nil, &mockMessage{topic: "iot/v1/gw/gw-a/uplink/rf-metrics", payload: []byte(rfMetricsDup)})

	viewAfterDup := tracker.GetNodeRFView(gw, nodeID)
	if viewAfterDup.RssiDbm != -75 || viewAfterDup.SnrDb != 8.25 {
		t.Fatalf("duplicate sample corrupted snapshot: %+v", viewAfterDup)
	}

	// 4. Late alert from retired epoch1 (seq 63): MUST BE REJECTED!
	alertLate := fmt.Sprintf(`{
		"schema_version": "1.0-draft",
		"event_id": "%s:%s:63",
		"gateway_id": "%s",
		"gateway_epoch": "%s",
		"event_seq": "63",
		"observed_at": "2026-11-14T16:39:00Z",
		"observed_time_source": "gateway_utc",
		"radio_rx_monotonic_us": "1050000",
		"buffered": false,
		"node_id": %d,
		"superframe_seq": 1,
		"seq_num": 1,
		"schedule_version": 1,
		"severity": "P3_NORMAL",
		"data": {"event_ref": 63, "event_code": 1, "event_value": 20},
		"radio_ack_sent": true,
		"rf": {
			"rssi_dbm": -20,
			"snr_db": 6.5,
			"channel_idx": 2,
			"rx_monotonic_us": "1050000",
			"gateway_epoch": "%s",
			"sample_seq": "63"
		}
	}`, gw, epoch1, gw, epoch1, nodeID, epoch1)

	subscriber.handleAlertMessage(nil, &mockMessage{topic: "iot/v1/gw/gw-a/uplink/alert", payload: []byte(alertLate)})

	viewFinal := tracker.GetNodeRFView(gw, nodeID)
	if viewFinal.RssiDbm != -75 || viewFinal.SnrDb != 8.25 {
		t.Fatalf("snapshot was corrupted by late sample from retired epoch1: %+v", viewFinal)
	}
}

type mockSubTimer struct {
	mu      sync.Mutex
	stopped bool
	fn      func()
}

func (m *mockSubTimer) Stop() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	was := !m.stopped
	m.stopped = true
	return was
}

func (m *mockSubTimer) isStopped() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.stopped
}

func (m *mockSubTimer) fire() {
	m.mu.Lock()
	stopped := m.stopped
	fn := m.fn
	m.mu.Unlock()
	if !stopped && fn != nil {
		fn()
	}
}

func TestHandleHeartbeatMessage_HandshakeDone_0x03(t *testing.T) {
	baseTS := time.Date(2026, 12, 4, 12, 0, 0, 1000, time.UTC)

	t.Run("valid 0x03 within 30s transitions WAITING -> ONLINE, cancels timer, persists DB, idempotent on QoS1 dup", func(t *testing.T) {
		var mu sync.Mutex
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			mu.Lock()
			timers = append(timers, tm)
			mu.Unlock()
			return tm
		}))

		mockStore := &mockJoinReqStorage{casUpdated: true}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)

		var timeoutCalls int
		tracker.StartHandshake("gw-01", 5, 30*time.Second, baseTS, func(string, int, time.Time) { timeoutCalls++ })

		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
			payload: []byte{0x03, 5},
		})

		st, ok := tracker.GetNodeHandshakeStatus("gw-01", 5)
		if !ok || st != domain.HealthStatusOnline || !tracker.IsNodeOnline("gw-01", 5) {
			t.Fatalf("expected node 5 ONLINE, got status=%q ok=%v online=%v", st, ok, tracker.IsNodeOnline("gw-01", 5))
		}
		if !timers[0].isStopped() {
			t.Fatalf("expected 30s handshake timer to be stopped")
		}
		if len(mockStore.transitions) != 1 || mockStore.transitions[0] != "gw-01:5:WAITING->ONLINE" {
			t.Fatalf("expected single CAS WAITING->ONLINE transition, got %+v", mockStore.transitions)
		}
		if len(mockStore.transitionFences) != 1 || !mockStore.transitionFences[0].Equal(baseTS) {
			t.Fatalf("expected fence timestamp %v, got %+v", baseTS, mockStore.transitionFences)
		}

		// Firing timer callback after completion must not regress
		timers[0].fire()
		if timeoutCalls != 0 {
			t.Fatalf("expected 0 timeout callbacks after handshake completion")
		}

		// Duplicate QoS 1 0x03 when already ONLINE is an idempotent no-op
		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
			payload: []byte{0x03, 5},
		})
		if len(mockStore.transitions) != 1 {
			t.Fatalf("expected duplicate 0x03 not to re-write DB, got %+v", mockStore.transitions)
		}
	})

	t.Run("late 0x03 after HANDSHAKE_FAIL is fail-closed ignored", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		mockStore := &mockJoinReqStorage{casUpdated: true}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)

		tracker.StartHandshake("gw-01", 7, 30*time.Second, baseTS, nil)
		timers[0].fire() // expires -> HANDSHAKE_FAIL

		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
			payload: []byte{0x03, 7},
		})

		st, _ := tracker.GetNodeHandshakeStatus("gw-01", 7)
		if st != domain.HealthStatusHandshakeFail || tracker.IsNodeOnline("gw-01", 7) {
			t.Fatalf("late 0x03 must not flip HANDSHAKE_FAIL to ONLINE, got status=%q online=%v", st, tracker.IsNodeOnline("gw-01", 7))
		}
		if len(mockStore.transitions) != 0 {
			t.Fatalf("expected no DB transition on late 0x03, got %+v", mockStore.transitions)
		}
	})

	t.Run("wrong gateway_id, invalid lengths, and invalid node_id fail closed", func(t *testing.T) {
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			return &mockSubTimer{fn: f}
		}))
		mockStore := &mockJoinReqStorage{casUpdated: true}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)

		tracker.StartHandshake("gw-01", 9, 30*time.Second, baseTS, nil)

		cases := []struct {
			name    string
			topic   string
			payload []byte
		}{
			{"wrong gateway", "iot/v1/gw/gw-02/uplink/heartbeat", []byte{0x03, 9}},
			{"too short 1B", "iot/v1/gw/gw-01/uplink/heartbeat", []byte{0x03}},
			{"too long 3B", "iot/v1/gw/gw-01/uplink/heartbeat", []byte{0x03, 9, 0x00}},
			{"node_id 0", "iot/v1/gw/gw-01/uplink/heartbeat", []byte{0x03, 0}},
			{"node_id 255", "iot/v1/gw/gw-01/uplink/heartbeat", []byte{0x03, 255}},
		}

		for _, tc := range cases {
			sub.handleHeartbeatMessage(nil, &mockMessage{topic: tc.topic, payload: tc.payload})
		}

		st, _ := tracker.GetNodeHandshakeStatus("gw-01", 9)
		if st != domain.HealthStatusWaiting || tracker.IsNodeOnline("gw-01", 9) {
			t.Fatalf("expected gw-01 node 9 to remain WAITING, got status=%q online=%v", st, tracker.IsNodeOnline("gw-01", 9))
		}
		if len(mockStore.transitions) != 0 {
			t.Fatalf("expected 0 DB transitions on invalid/wrong-gw packets, got %+v", mockStore.transitions)
		}
	})

	t.Run("0x02 bitmap does not clobber WAITING or HANDSHAKE_FAIL", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, tracker)

		tracker.StartHandshake("gw-01", 1, 30*time.Second, baseTS, nil) // WAITING
		tracker.StartHandshake("gw-01", 2, 30*time.Second, baseTS, nil)
		timers[1].fire() // HANDSHAKE_FAIL

		// Type 0x02 bitmap for 8 nodes, all bits 0 (offline)
		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
			payload: []byte{0x02, 8, 0x00},
		})

		if st, _ := tracker.GetNodeHandshakeStatus("gw-01", 1); st != domain.HealthStatusWaiting {
			t.Fatalf("expected node 1 to remain WAITING after 0x02 bitmap, got %q", st)
		}
		if st, _ := tracker.GetNodeHandshakeStatus("gw-01", 2); st != domain.HealthStatusHandshakeFail {
			t.Fatalf("expected node 2 to remain HANDSHAKE_FAIL after 0x02 bitmap, got %q", st)
		}
	})

	t.Run("ABA fencing: delayed gen-1 0x03 completion does not clobber gen-2 WAITING row", func(t *testing.T) {
		t1 := time.Date(2026, 12, 4, 14, 0, 0, 1000, time.UTC)
		t2 := time.Date(2026, 12, 4, 14, 0, 0, 2000, time.UTC)

		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			return &mockSubTimer{fn: f}
		}))
		enteredDB := make(chan time.Time, 1)
		releaseDB := make(chan struct{})

		mockStore := &mockJoinReqStorage{
			nodeHealth: map[string]domain.HealthStatus{
				"gw-01:5": domain.HealthStatusWaiting,
			},
			nodeHealthTS: map[string]time.Time{
				"gw-01:5": t1,
			},
			onTransitionEnter: func(gatewayID string, nodeID int, expectedUpdatedAt time.Time) {
				enteredDB <- expectedUpdatedAt
				<-releaseDB
			},
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)

		// Gen-1 starts WAITING with T1
		tracker.StartHandshake("gw-01", 5, 30*time.Second, t1, nil)

		doneComplete := make(chan struct{})
		go func() {
			sub.handleHeartbeatMessage(nil, &mockMessage{
				topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
				payload: []byte{0x03, 5},
			})
			close(doneComplete)
		}()

		gotFence := <-enteredDB
		if !gotFence.Equal(t1) {
			t.Fatalf("expected gen-1 completion fence T1=%v, got %v", t1, gotFence)
		}

		// Gen-2 re-approves -> DB updated to (WAITING, T2), tracker reset to WAITING(T2)
		mockStore.mu.Lock()
		mockStore.nodeHealth["gw-01:5"] = domain.HealthStatusWaiting
		mockStore.nodeHealthTS["gw-01:5"] = t2
		mockStore.mu.Unlock()
		tracker.StartHandshake("gw-01", 5, 30*time.Second, t2, nil)

		// Unblock gen-1 delayed DB write -> carries T1, matches 0 rows against T2
		close(releaseDB)
		<-doneComplete

		mockStore.mu.Lock()
		finalStatus := mockStore.nodeHealth["gw-01:5"]
		finalTS := mockStore.nodeHealthTS["gw-01:5"]
		mockStore.mu.Unlock()

		if finalStatus != domain.HealthStatusWaiting {
			t.Fatalf("ABA race clobbered gen-2 DB status to %q", finalStatus)
		}
		if !finalTS.Equal(t2) {
			t.Fatalf("ABA race mutated gen-2 DB timestamp: want %v, got %v", t2, finalTS)
		}
	})

	t.Run("multi-gateway node_id=1 isolation across 0x03, 0x02 bitmap, and alert", func(t *testing.T) {
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			return &mockSubTimer{fn: f}
		}))
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, &mockEventStore{}, nil, tracker)

		// Alert from (gw-01, 1) marks only (gw-01, 1) online
		alertPayload := `{"node_id":1,"event_seq":"1","gateway_epoch":"550e8400-e29b-41d4-a716-446655440000","data":{"event_code":1,"event_value":10}}`
		sub.handleAlertMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/alert",
			payload: []byte(alertPayload),
		})
		if !tracker.IsNodeOnline("gw-01", 1) {
			t.Fatalf("expected (gw-01, 1) online after alert")
		}
		if tracker.IsNodeOnline("gw-02", 1) {
			t.Fatalf("alert on gw-01 leaked online status to (gw-02, 1)")
		}

		// Zero bitmap on gw-02 must NOT affect (gw-01, 1)
		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-02/uplink/heartbeat",
			payload: []byte{0x02, 8, 0x00},
		})
		if !tracker.IsNodeOnline("gw-01", 1) {
			t.Fatalf("gw-02 zero bitmap clobbered (gw-01, 1)")
		}
	})
}

type recordedTestModePublish struct {
	topic    string
	qos      byte
	retained bool
	payload  []byte
}

type testModeMqttToken struct {
	paho.Token
	doneCh chan struct{}
	err    error
}

func newReadyTestModeToken(err error) *testModeMqttToken {
	ch := make(chan struct{})
	close(ch)
	return &testModeMqttToken{doneCh: ch, err: err}
}

func (t *testModeMqttToken) Done() <-chan struct{}            { return t.doneCh }
func (t *testModeMqttToken) Wait() bool                       { <-t.doneCh; return true }
func (t *testModeMqttToken) WaitTimeout(d time.Duration) bool { return true }
func (t *testModeMqttToken) Error() error                     { return t.err }

type testModeMqttClient struct {
	paho.Client
	connected bool
	tokenFn   func(topic string, qos byte, retained bool, payload []byte) paho.Token
	mu        sync.Mutex
	publishes []recordedTestModePublish
}

func (c *testModeMqttClient) IsConnected() bool { return c.connected }

func (c *testModeMqttClient) Publish(topic string, qos byte, retained bool, payload interface{}) paho.Token {
	var raw []byte
	if b, ok := payload.([]byte); ok {
		raw = append([]byte(nil), b...)
	}
	c.mu.Lock()
	c.publishes = append(c.publishes, recordedTestModePublish{
		topic:    topic,
		qos:      qos,
		retained: retained,
		payload:  raw,
	})
	c.mu.Unlock()
	if c.tokenFn != nil {
		return c.tokenFn(topic, qos, retained, raw)
	}
	return newReadyTestModeToken(nil)
}

func TestBuildDownlinkTestModeTopic(t *testing.T) {
	topic, err := BuildDownlinkTestModeTopic("gw_lab-01")
	if err != nil {
		t.Fatalf("expected valid gateway_id to succeed, got %v", err)
	}
	if topic != "iot/v1/gw/gw_lab-01/downlink/test-mode" {
		t.Errorf("unexpected topic %q", topic)
	}

	invalidIDs := []string{"", "gw/1", "gw+", "gw#", "gw space", "abcdefghijklmnopqrstuvwxyz0123456"}
	for _, id := range invalidIDs {
		if _, err := BuildDownlinkTestModeTopic(id); !errors.Is(err, ErrInvalidGatewayID) {
			t.Errorf("expected ErrInvalidGatewayID for %q, got %v", id, err)
		}
	}
}

func TestPublishTestMode_ExactBinaryPayloadAndErrors(t *testing.T) {
	t.Run("publishes exact 1-byte 0x53 QoS1 retain=false", func(t *testing.T) {
		client := &testModeMqttClient{connected: true}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
		sub.client = client

		if err := sub.PublishTestMode(context.Background(), "gw01"); err != nil {
			t.Fatalf("PublishTestMode failed: %v", err)
		}
		if len(client.publishes) != 1 {
			t.Fatalf("expected 1 publish, got %d", len(client.publishes))
		}
		got := client.publishes[0]
		if got.topic != "iot/v1/gw/gw01/downlink/test-mode" {
			t.Errorf("unexpected topic %q", got.topic)
		}
		if got.qos != 1 {
			t.Errorf("expected QoS 1, got %d", got.qos)
		}
		if got.retained {
			t.Errorf("expected retained=false")
		}
		if len(got.payload) != 1 || got.payload[0] != 0x53 {
			t.Errorf("expected exact 1-byte payload [0x53], got %x", got.payload)
		}
	})

	t.Run("nil or disconnected client returns ErrMQTTNotConnected", func(t *testing.T) {
		subNil := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
		if err := subNil.PublishTestMode(context.Background(), "gw01"); !errors.Is(err, ErrMQTTNotConnected) {
			t.Fatalf("expected ErrMQTTNotConnected for nil client, got %v", err)
		}

		subDisc := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
		subDisc.client = &testModeMqttClient{connected: false}
		if err := subDisc.PublishTestMode(context.Background(), "gw01"); !errors.Is(err, ErrMQTTNotConnected) {
			t.Fatalf("expected ErrMQTTNotConnected for disconnected client, got %v", err)
		}
	})

	t.Run("propagates broker publish error", func(t *testing.T) {
		brokerErr := errors.New("broker refused publish")
		client := &testModeMqttClient{
			connected: true,
			tokenFn: func(string, byte, bool, []byte) paho.Token {
				return newReadyTestModeToken(brokerErr)
			},
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
		sub.client = client

		if err := sub.PublishTestMode(context.Background(), "gw01"); !errors.Is(err, brokerErr) {
			t.Fatalf("expected %v, got %v", brokerErr, err)
		}
	})

	t.Run("respects context cancellation before and during publish wait", func(t *testing.T) {
		canceledCtx, cancel := context.WithCancel(context.Background())
		cancel()

		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
		sub.client = &testModeMqttClient{connected: true}
		if err := sub.PublishTestMode(canceledCtx, "gw01"); !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled on pre-canceled ctx, got %v", err)
		}

		// Blocking token canceled via ctx
		pendingCh := make(chan struct{})
		waitCtx, cancelWait := context.WithCancel(context.Background())
		client := &testModeMqttClient{
			connected: true,
			tokenFn: func(string, byte, bool, []byte) paho.Token {
				go cancelWait()
				return &testModeMqttToken{doneCh: pendingCh}
			},
		}
		sub2 := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, nil, nil)
		sub2.client = client
		if err := sub2.PublishTestMode(waitCtx, "gw01"); !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled while awaiting token, got %v", err)
		}
	})
}

type joinStoreWithoutHealthReader struct {
	isRegistered bool
	customReq    *domain.DeviceJoinRequest
}

func (m *joinStoreWithoutHealthReader) CreateOrUpdatePendingRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, error) {
	return m.customReq, nil
}
func (m *joinStoreWithoutHealthReader) CreateOrUpdateJoinRequest(ctx context.Context, req *domain.DeviceJoinRequest) (*domain.DeviceJoinRequest, bool, error) {
	return m.customReq, false, nil
}
func (m *joinStoreWithoutHealthReader) ListPendingRequests(ctx context.Context) ([]*domain.DeviceJoinRequest, error) {
	return nil, nil
}
func (m *joinStoreWithoutHealthReader) ApproveRequest(ctx context.Context, id int64, requestedNodeID *int) (*domain.DeviceJoinRequest, error) {
	return nil, nil
}
func (m *joinStoreWithoutHealthReader) RejectRequest(ctx context.Context, id int64) error { return nil }
func (m *joinStoreWithoutHealthReader) IsDeviceRegistered(ctx context.Context, mac string) (bool, error) {
	return m.isRegistered, nil
}

type joinStoreWithRestarterOnly struct {
	joinStoreWithoutHealthReader
	restartUpdatedAt time.Time
	restartCalls     int
	transitions      []string
	transitionFences []time.Time
}

func (m *joinStoreWithRestarterOnly) RestartNodeHandshake(ctx context.Context, gatewayID string, nodeID int) (time.Time, bool, error) {
	m.restartCalls++
	return m.restartUpdatedAt, true, nil
}

func (m *joinStoreWithRestarterOnly) TransitionNodeHealthStatus(ctx context.Context, gatewayID string, nodeID int, fromStatus, toStatus domain.HealthStatus, expectedUpdatedAt time.Time) (bool, error) {
	m.transitions = append(m.transitions, fmt.Sprintf("%s:%d:%s->%s", gatewayID, nodeID, fromStatus, toStatus))
	m.transitionFences = append(m.transitionFences, expectedUpdatedAt)
	return true, nil
}

func TestHandleJoinMessage_AutoReacceptOnHandshakeFail(t *testing.T) {
	baseTS := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	fixedNow := baseTS.Add(45 * time.Second)
	clock := func() time.Time { return fixedNow }
	nodeID := 4
	approvedReq := &domain.DeviceJoinRequest{
		ID:             10,
		DeviceMAC:      "aabbccddeeff",
		GatewayID:      "gw-test-01",
		Status:         "APPROVED",
		AssignedNodeID: &nodeID,
		CreatedAt:      baseTS.Add(-time.Hour),
		UpdatedAt:      baseTS,
	}
	joinPayloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -70,
		SNR:       9.0,
	})

	for _, topicSuffix := range []string{"join-hello", "join-request"} {
		t.Run("in-memory HANDSHAKE_FAIL on "+topicSuffix+" auto re-accepts and publishes join-grant", func(t *testing.T) {
			var timers []*mockSubTimer
			tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
				tm := &mockSubTimer{fn: f}
				timers = append(timers, tm)
				return tm
			}))
			tracker.StartHandshake("gw-test-01", nodeID, 30*time.Second, baseTS, nil)
			timers[0].fire() // -> HANDSHAKE_FAIL

			restartTS := baseTS.Add(35 * time.Second)
			mockClient := &mockMqttClient{connected: true}
			mHub := &mockHub{}
			mockStore := &mockJoinReqStorage{
				isRegistered: true,
				customReq:    approvedReq,
				nodeHealth: map[string]domain.HealthStatus{
					"gw-test-01:4": domain.HealthStatusHandshakeFail,
				},
				nodeHealthTS: map[string]time.Time{
					"gw-test-01:4": baseTS,
				},
				restartUpdatedAt: restartTS,
			}
			sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker, WithClock(clock))
			sub.client = mockClient
			sub.hub = mHub

			sub.handleJoinMessage(nil, &mockMessage{
				topic:   "iot/v1/gw/gw-test-01/uplink/" + topicSuffix,
				payload: joinPayloadBytes,
			})

			if mockStore.restartCalls != 1 {
				t.Fatalf("expected 1 RestartNodeHandshake call, got %d", mockStore.restartCalls)
			}
			if st, ok := tracker.GetNodeHandshakeStatus("gw-test-01", nodeID); !ok || st != domain.HealthStatusWaiting {
				t.Fatalf("expected presenceTracker status WAITING, got (%q, %v)", st, ok)
			}
			if len(timers) != 2 {
				t.Fatalf("expected new 30s timer armed, got %d timers", len(timers))
			}

			// Verify WS NODE_STATUS_CHANGED (WAITING) with new ABA fence timestamp, and NO NODE_JOIN_REQUEST
			wsPayloads := mHub.getNodeStatusPayloads()
			if len(wsPayloads) != 1 || wsPayloads[0].Status != string(domain.HealthStatusWaiting) {
				t.Fatalf("expected 1 WS WAITING payload, got %+v", wsPayloads)
			}
			wantWSAt := realtime.FormatUTCZ(restartTS)
			if wsPayloads[0].UpdatedAt == nil || *wsPayloads[0].UpdatedAt != wantWSAt {
				t.Fatalf("expected WS WAITING updated_at=%q, got %v", wantWSAt, wsPayloads[0].UpdatedAt)
			}
			if len(mHub.envelopes) != 0 {
				t.Fatalf("expected 0 NODE_JOIN_REQUEST envelopes, got %d", len(mHub.envelopes))
			}

			// Verify downlink/join-grant published and join-wait NOT published
			if _, ok := mockClient.published["iot/v1/gw/gw-test-01/downlink/join-wait"]; ok {
				t.Fatalf("expected NO join-wait downlink")
			}
			if _, ok := mockClient.published["iot/v1/gw/gw-test-01/downlink/join-grant"]; !ok {
				t.Fatalf("expected downlink/join-grant to be published")
			}
		})
	}

	t.Run("persisted DB HANDSHAKE_FAIL after backend restart (via NodeHealthStatusReader) auto re-accepts", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		})) // fresh empty tracker after restart

		restartTS := baseTS.Add(50 * time.Second)
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		mockStore := &mockJoinReqStorage{
			isRegistered: true,
			customReq:    approvedReq,
			nodeHealth: map[string]domain.HealthStatus{
				"gw-test-01:4": domain.HealthStatusHandshakeFail,
			},
			nodeHealthTS: map[string]time.Time{
				"gw-test-01:4": baseTS,
			},
			restartUpdatedAt: restartTS,
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker, WithClock(clock))
		sub.client = mockClient
		sub.hub = mHub

		sub.handleJoinMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
			payload: joinPayloadBytes,
		})

		if mockStore.restartCalls != 1 {
			t.Fatalf("expected 1 RestartNodeHandshake call, got %d", mockStore.restartCalls)
		}
		if st, ok := tracker.GetNodeHandshakeStatus("gw-test-01", nodeID); !ok || st != domain.HealthStatusWaiting {
			t.Fatalf("expected RAM tracker re-armed to WAITING, got (%q, %v)", st, ok)
		}
		if len(timers) != 1 {
			t.Fatalf("expected 1 armed 30s timer, got %d", len(timers))
		}
		wsPayloads := mHub.getNodeStatusPayloads()
		if len(wsPayloads) != 1 || wsPayloads[0].Status != string(domain.HealthStatusWaiting) {
			t.Fatalf("expected 1 WS WAITING payload, got %+v", wsPayloads)
		}
		if _, ok := mockClient.published["iot/v1/gw/gw-test-01/downlink/join-grant"]; !ok {
			t.Fatalf("expected downlink/join-grant to be published")
		}
	})

	t.Run("persisted DB HANDSHAKE_FAIL via eventStore.GetNodeHealth fallback auto re-accepts when store implements NodeHandshakeRestarter", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		restartTS := baseTS.Add(55 * time.Second)
		store := &joinStoreWithRestarterOnly{
			joinStoreWithoutHealthReader: joinStoreWithoutHealthReader{
				isRegistered: true,
				customReq:    approvedReq,
			},
			restartUpdatedAt: restartTS,
		}
		evtStore := &mockEventStore{
			nodeHealth: &domain.NodeHealth{
				GatewayID:    "gw-test-01",
				NodeID:       uint8(nodeID),
				HealthStatus: domain.HealthStatusHandshakeFail,
			},
		}
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, evtStore, store, tracker, WithClock(clock))
		sub.client = mockClient
		sub.hub = mHub

		sub.handleJoinMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
			payload: joinPayloadBytes,
		})

		if store.restartCalls != 1 {
			t.Fatalf("expected 1 RestartNodeHandshake call, got %d", store.restartCalls)
		}
		if st, ok := tracker.GetNodeHandshakeStatus("gw-test-01", nodeID); !ok || st != domain.HealthStatusWaiting {
			t.Fatalf("expected WAITING in tracker, got (%q, %v)", st, ok)
		}
		if _, ok := mockClient.published["iot/v1/gw/gw-test-01/downlink/join-grant"]; !ok {
			t.Fatalf("expected downlink/join-grant to be published")
		}
	})

	t.Run("0x03 handshake_done within re-accepted 30s window transitions WAITING -> ONLINE with new ABA fence", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		tracker.StartHandshake("gw-test-01", nodeID, 30*time.Second, baseTS, nil)
		timers[0].fire() // -> HANDSHAKE_FAIL

		restartTS := baseTS.Add(40 * time.Second)
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		mockStore := &mockJoinReqStorage{
			isRegistered: true,
			customReq:    approvedReq,
			nodeHealth: map[string]domain.HealthStatus{
				"gw-test-01:4": domain.HealthStatusHandshakeFail,
			},
			nodeHealthTS: map[string]time.Time{
				"gw-test-01:4": baseTS,
			},
			restartUpdatedAt: restartTS,
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker, WithClock(clock))
		sub.client = mockClient
		sub.hub = mHub

		// Re-accept on join-hello
		sub.handleJoinMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
			payload: joinPayloadBytes,
		})

		// Receive 0x03 handshake_done
		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-test-01/uplink/heartbeat",
			payload: []byte{0x03, byte(nodeID)},
		})

		if st, ok := tracker.GetNodeHandshakeStatus("gw-test-01", nodeID); !ok || st != domain.HealthStatusOnline {
			t.Fatalf("expected ONLINE in tracker after 0x03, got (%q, %v)", st, ok)
		}
		if mockStore.nodeHealth["gw-test-01:4"] != domain.HealthStatusOnline {
			t.Fatalf("expected DB node_health ONLINE, got %q", mockStore.nodeHealth["gw-test-01:4"])
		}
		if len(mockStore.transitionFences) != 1 || !mockStore.transitionFences[0].Equal(restartTS) {
			t.Fatalf("expected TransitionNodeHealthStatus fenced by new attemptUpdatedAt=%v, got %+v", restartTS, mockStore.transitionFences)
		}
		wsPayloads := mHub.getNodeStatusPayloads()
		if len(wsPayloads) != 2 || wsPayloads[0].Status != string(domain.HealthStatusWaiting) || wsPayloads[1].Status != string(domain.HealthStatusOnline) {
			t.Fatalf("expected WS [WAITING, ONLINE], got %+v", wsPayloads)
		}
	})

	t.Run("repeated 30s timeout after auto re-acceptance transitions WAITING -> HANDSHAKE_FAIL and allows subsequent retry", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		tracker.StartHandshake("gw-test-01", nodeID, 30*time.Second, baseTS, nil)
		timers[0].fire() // initial timeout -> HANDSHAKE_FAIL

		attempt1TS := baseTS.Add(40 * time.Second)
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		mockStore := &mockJoinReqStorage{
			isRegistered: true,
			customReq:    approvedReq,
			nodeHealth: map[string]domain.HealthStatus{
				"gw-test-01:4": domain.HealthStatusHandshakeFail,
			},
			nodeHealthTS: map[string]time.Time{
				"gw-test-01:4": baseTS,
			},
			restartUpdatedAt: attempt1TS,
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker, WithClock(clock))
		sub.client = mockClient
		sub.hub = mHub

		// Retry 1: HANDSHAKE_FAIL -> WAITING
		sub.handleJoinMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
			payload: joinPayloadBytes,
		})
		if len(timers) != 2 {
			t.Fatalf("expected 2nd timer armed on retry 1, got %d", len(timers))
		}

		// Fire retry 1 timeout -> WAITING -> HANDSHAKE_FAIL fenced by attempt1TS
		timers[1].fire()

		if st, ok := tracker.GetNodeHandshakeStatus("gw-test-01", nodeID); !ok || st != domain.HealthStatusHandshakeFail {
			t.Fatalf("expected HANDSHAKE_FAIL after retry 1 timeout, got (%q, %v)", st, ok)
		}
		if mockStore.nodeHealth["gw-test-01:4"] != domain.HealthStatusHandshakeFail {
			t.Fatalf("expected DB HANDSHAKE_FAIL after retry 1 timeout, got %q", mockStore.nodeHealth["gw-test-01:4"])
		}
		if len(mockStore.transitionFences) != 1 || !mockStore.transitionFences[0].Equal(attempt1TS) {
			t.Fatalf("expected timeout transition fenced by attempt1TS=%v, got %+v", attempt1TS, mockStore.transitionFences)
		}
		if approvedReq.Status != "APPROVED" {
			t.Fatalf("expected join request status to stay APPROVED, got %q", approvedReq.Status)
		}

		// Retry 2: node sends join-hello again -> auto re-accepts again with strictly newer ABA fence
		attempt2TS := attempt1TS.Add(35 * time.Second)
		mockStore.restartUpdatedAt = attempt2TS
		sub.handleJoinMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
			payload: joinPayloadBytes,
		})

		if mockStore.restartCalls != 2 {
			t.Fatalf("expected 2 RestartNodeHandshake calls across retries, got %d", mockStore.restartCalls)
		}
		if st, ok := tracker.GetNodeHandshakeStatus("gw-test-01", nodeID); !ok || st != domain.HealthStatusWaiting {
			t.Fatalf("expected WAITING on retry 2, got (%q, %v)", st, ok)
		}
		wsPayloads := mHub.getNodeStatusPayloads()
		if len(wsPayloads) != 3 ||
			wsPayloads[0].Status != string(domain.HealthStatusWaiting) ||
			wsPayloads[1].Status != string(domain.HealthStatusHandshakeFail) ||
			wsPayloads[2].Status != string(domain.HealthStatusWaiting) {
			t.Fatalf("expected WS [WAITING, HANDSHAKE_FAIL, WAITING], got %+v", wsPayloads)
		}
		wantAttempt2TS := realtime.FormatUTCZ(attempt2TS)
		if wsPayloads[2].UpdatedAt == nil || *wsPayloads[2].UpdatedAt != wantAttempt2TS {
			t.Fatalf("expected retry 2 WS WAITING updated_at=%q, got %v", wantAttempt2TS, wsPayloads[2].UpdatedAt)
		}
	})
}

func TestHandleJoinMessage_FailClosedOnHandshakeFail(t *testing.T) {
	now := time.Now().UTC()
	nodeID := 4
	approvedReq := &domain.DeviceJoinRequest{
		ID:             10,
		DeviceMAC:      "aabbccddeeff",
		GatewayID:      "gw-test-01",
		Status:         "APPROVED",
		AssignedNodeID: &nodeID,
		CreatedAt:      now.Add(-time.Hour),
		UpdatedAt:      now,
	}
	joinPayloadBytes, _ := json.Marshal(JoinRelayPayload{
		GatewayID: "gw-test-01",
		DeviceMAC: "aabbccddeeff",
		RSSI:      -70,
		SNR:       9.0,
	})
	joinMsg := &mockMessage{
		topic:   "iot/v1/gw/gw-test-01/uplink/join-hello",
		payload: joinPayloadBytes,
	}

	t.Run("APPROVED node absent from memory fails closed on GetNodeHealthStatus DB read error", func(t *testing.T) {
		tracker := presence.NewTracker()
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		mockStore := &mockJoinReqStorage{
			isRegistered:  true,
			customReq:     approvedReq,
			healthReadErr: errors.New("db timeout"),
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)
		sub.client = mockClient
		sub.hub = mHub

		sub.handleJoinMessage(nil, joinMsg)

		if mockStore.restartCalls != 0 || len(mockClient.published) != 0 || len(mHub.getNodeStatusPayloads()) != 0 {
			t.Fatalf("expected fail-closed (no restart, no grant, no WS), got restart=%d published=%+v ws=%+v", mockStore.restartCalls, mockClient.published, mHub.getNodeStatusPayloads())
		}
	})

	t.Run("APPROVED node absent from memory fails closed on eventStore.GetNodeHealth DB read error", func(t *testing.T) {
		tracker := presence.NewTracker()
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		store := &joinStoreWithRestarterOnly{
			joinStoreWithoutHealthReader: joinStoreWithoutHealthReader{
				isRegistered: true,
				customReq:    approvedReq,
			},
		}
		evtStore := &mockEventStore{nodeHealthErr: errors.New("db connection refused")}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, evtStore, store, tracker)
		sub.client = mockClient
		sub.hub = mHub

		sub.handleJoinMessage(nil, joinMsg)

		if store.restartCalls != 0 || len(mockClient.published) != 0 || len(mHub.getNodeStatusPayloads()) != 0 {
			t.Fatalf("expected fail-closed on eventStore error")
		}
	})

	t.Run("fails closed when store does not implement NodeHandshakeRestarter (in-memory and eventStore fallback)", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		tracker.StartHandshake("gw-test-01", nodeID, 30*time.Second, now, nil)
		timers[0].fire()

		storeNoRestarter := &joinStoreWithoutHealthReader{
			isRegistered: true,
			customReq:    approvedReq,
		}
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, storeNoRestarter, tracker)
		sub.client = mockClient
		sub.hub = mHub

		sub.handleJoinMessage(nil, joinMsg)
		if len(mockClient.published) != 0 || len(mHub.getNodeStatusPayloads()) != 0 || len(timers) != 1 {
			t.Fatalf("expected fail-closed without NodeHandshakeRestarter (in-memory)")
		}

		// Also verify eventStore fallback without NodeHandshakeRestarter
		freshTracker := presence.NewTracker()
		evtStore := &mockEventStore{
			nodeHealth: &domain.NodeHealth{
				GatewayID:    "gw-test-01",
				NodeID:       uint8(nodeID),
				HealthStatus: domain.HealthStatusHandshakeFail,
			},
		}
		sub2 := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, evtStore, storeNoRestarter, freshTracker)
		sub2.client = &mockMqttClient{connected: true}
		sub2.hub = &mockHub{}
		sub2.handleJoinMessage(nil, joinMsg)
		if len(sub2.client.(*mockMqttClient).published) != 0 {
			t.Fatalf("expected fail-closed without NodeHandshakeRestarter (eventStore fallback)")
		}
	})

	t.Run("fails closed on RestartNodeHandshake DB write error", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		tracker.StartHandshake("gw-test-01", nodeID, 30*time.Second, now, nil)
		timers[0].fire()

		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		mockStore := &mockJoinReqStorage{
			isRegistered: true,
			customReq:    approvedReq,
			restartErr:   errors.New("write deadlock"),
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)
		sub.client = mockClient
		sub.hub = mHub

		sub.handleJoinMessage(nil, joinMsg)

		if len(timers) != 1 {
			t.Fatalf("expected NO new handshake timer on RestartNodeHandshake error, got %d", len(timers))
		}
		if st, _ := tracker.GetNodeHandshakeStatus("gw-test-01", nodeID); st != domain.HealthStatusHandshakeFail {
			t.Fatalf("expected tracker to stay HANDSHAKE_FAIL, got %q", st)
		}
		if len(mHub.getNodeStatusPayloads()) != 0 || len(mockClient.published) != 0 {
			t.Fatalf("expected NO WS broadcast or join-grant on RestartNodeHandshake error")
		}
	})

	t.Run("fails closed when RestartNodeHandshake returns restarted=false (concurrent retry race)", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		tracker.StartHandshake("gw-test-01", nodeID, 30*time.Second, now, nil)
		timers[0].fire()

		restartedFalse := false
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		mockStore := &mockJoinReqStorage{
			isRegistered:  true,
			customReq:     approvedReq,
			restartResult: &restartedFalse,
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)
		sub.client = mockClient
		sub.hub = mHub

		sub.handleJoinMessage(nil, joinMsg)

		if len(timers) != 1 || len(mHub.getNodeStatusPayloads()) != 0 || len(mockClient.published) != 0 {
			t.Fatalf("expected NO timer, NO WS WAITING, and NO join-grant when restarted=false")
		}
	})

	t.Run("concurrent join-hello race executes RestartNodeHandshake CAS safely under -race", func(t *testing.T) {
		freshTracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			return &mockSubTimer{fn: f}
		}))
		mockClient := &mockMqttClient{connected: true}
		mHub := &mockHub{}
		mockStore := &mockJoinReqStorage{
			isRegistered: true,
			customReq:    approvedReq,
			nodeHealth: map[string]domain.HealthStatus{
				"gw-test-01:4": domain.HealthStatusHandshakeFail,
			},
			nodeHealthTS: map[string]time.Time{
				"gw-test-01:4": now,
			},
		}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, freshTracker)
		sub.client = mockClient
		sub.hub = mHub

		const workers = 8
		startGate := make(chan struct{})
		var wg sync.WaitGroup
		wg.Add(workers)
		for i := 0; i < workers; i++ {
			go func() {
				defer wg.Done()
				<-startGate
				sub.handleJoinMessage(nil, joinMsg)
			}()
		}
		close(startGate)
		wg.Wait()

		wsPayloads := mHub.getNodeStatusPayloads()
		if len(wsPayloads) != 1 || wsPayloads[0].Status != string(domain.HealthStatusWaiting) {
			t.Fatalf("expected exactly 1 WS WAITING broadcast across concurrent retries, got %+v", wsPayloads)
		}
		if st, ok := freshTracker.GetNodeHandshakeStatus("gw-test-01", nodeID); !ok || st != domain.HealthStatusWaiting {
			t.Fatalf("expected tracker status WAITING after concurrent race, got (%q, %v)", st, ok)
		}
		if mockClient.getPublishCount("iot/v1/gw/gw-test-01/downlink/join-grant") < 1 {
			t.Fatalf("expected join-grant to be published")
		}
	})

	t.Run("APPROVED node in WAITING or ONLINE still auto re-dispatches PublishJoinGrant without restarting handshake", func(t *testing.T) {
		for _, mode := range []string{"WAITING", "ONLINE"} {
			tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
				return &mockSubTimer{fn: f}
			}))
			tracker.StartHandshake("gw-test-01", nodeID, 30*time.Second, now, nil)
			if mode == "ONLINE" {
				tracker.CompleteHandshake("gw-test-01", nodeID)
			}

			mockClient := &mockMqttClient{connected: true}
			mHub := &mockHub{}
			mockStore := &mockJoinReqStorage{
				isRegistered: true,
				customReq:    approvedReq,
			}
			sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)
			sub.client = mockClient
			sub.hub = mHub

			sub.handleJoinMessage(nil, joinMsg)

			grantTopic := "iot/v1/gw/gw-test-01/downlink/join-grant"
			if _, ok := mockClient.published[grantTopic]; !ok {
				t.Fatalf("mode=%s: expected auto re-dispatched join-grant on %s", mode, grantTopic)
			}
			if mockStore.restartCalls != 0 {
				t.Fatalf("mode=%s: expected 0 RestartNodeHandshake calls, got %d", mode, mockStore.restartCalls)
			}
			if len(mHub.getNodeStatusPayloads()) != 0 {
				t.Fatalf("mode=%s: expected 0 WS NODE_STATUS_CHANGED broadcasts, got %+v", mode, mHub.getNodeStatusPayloads())
			}
		}
	})

	t.Run("PENDING and REJECTED requests never auto-grant or restart handshake", func(t *testing.T) {
		for _, st := range []string{"PENDING", "REJECTED"} {
			tracker := presence.NewTracker()
			mockClient := &mockMqttClient{connected: true}
			mockStore := &mockJoinReqStorage{
				isRegistered: true,
				customReq: &domain.DeviceJoinRequest{
					ID:             11,
					DeviceMAC:      "aabbccddeeff",
					GatewayID:      "gw-test-01",
					Status:         st,
					AssignedNodeID: &nodeID,
				},
			}
			sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker)
			sub.client = mockClient

			sub.handleJoinMessage(nil, joinMsg)

			if _, ok := mockClient.published["iot/v1/gw/gw-test-01/downlink/join-grant"]; ok {
				t.Fatalf("status=%s: expected NO downlink/join-grant", st)
			}
			if mockStore.restartCalls != 0 {
				t.Fatalf("status=%s: expected 0 RestartNodeHandshake calls", st)
			}
		}
	})
}

func TestHandleAlertMessage_RecordsTestModePackets(t *testing.T) {
	t0 := time.Date(2026, 12, 4, 16, 0, 0, 0, time.UTC)
	now := t0
	clock := func() time.Time { return now }

	tracker := testmode.NewSessionTracker(testmode.WithClock(clock))
	startSnap, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw01", NodeID: 5},
		{GatewayID: "gw01", NodeID: 6},
	}, func(context.Context, []string) error { return nil })
	if err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}
	if startSnap.DurationSeconds != 500 {
		t.Fatalf("expected test-mode session duration 500s, got %d", startSnap.DurationSeconds)
	}

	sub := NewGatewayStatusSubscriber(
		"tcp://localhost:1883",
		nil,
		nil,
		nil,
		nil,
		nil,
		WithTestModeTracker(tracker),
		WithClock(clock),
	)

	// Packet 1 for node 5 with valid RF at t0 + 1s
	now = t0.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "event_code": 1, "event_value": 1, "rf": {"rssi_dbm": -70, "snr_db": 8.5}}`),
	})

	// Packet 2 for node 5 with valid RF at t0 + 15s (beyond old N*5s=10s window, inside 500s window)
	now = t0.Add(15 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "event_code": 1, "event_value": 1, "rf": {"rssi_dbm": -80, "snr_db": 9.5}}`),
	})

	// Packet 3 for node 6 without RF at t0 + 499s -> received increments, RF averages stay nil
	now = t0.Add(499 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 6, "event_code": 1, "event_value": 1}`),
	})

	// Unselected node 99 and unselected gateway gw02 -> ignored
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 99, "event_code": 1, "event_value": 1, "rf": {"rssi_dbm": -50, "snr_db": 12}}`),
	})
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw02/uplink/alert",
		payload: []byte(`{"node_id": 5, "event_code": 1, "event_value": 1, "rf": {"rssi_dbm": -50, "snr_db": 12}}`),
	})

	// Post-ends_at packet (fixed 500s duration; advance to exact t0 + 500s) -> ignored
	now = t0.Add(500 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "event_code": 1, "event_value": 1, "rf": {"rssi_dbm": -40, "snr_db": 15}}`),
	})

	snap := tracker.Snapshot()
	if snap.Status != testmode.StatusCompleted {
		t.Fatalf("expected COMPLETED at t0+500s, got %q", snap.Status)
	}
	if snap.DurationSeconds != 500 {
		t.Errorf("expected DurationSeconds=500, got %d", snap.DurationSeconds)
	}
	if len(snap.Nodes) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(snap.Nodes))
	}

	n5 := snap.Nodes[0]
	if n5.ReceivedPackets != 2 {
		t.Errorf("expected node 5 received=2, got %d", n5.ReceivedPackets)
	}
	if n5.AvgRSSIDbm == nil || *n5.AvgRSSIDbm != -75.0 {
		t.Errorf("expected node 5 avg_rssi=-75.0, got %v", n5.AvgRSSIDbm)
	}
	if n5.AvgSNRDb == nil || *n5.AvgSNRDb != 9.0 {
		t.Errorf("expected node 5 avg_snr=9.0, got %v", n5.AvgSNRDb)
	}
	if n5.CompletionRate == nil || *n5.CompletionRate != 0.02 {
		t.Errorf("expected node 5 completion_rate=0.02, got %v", n5.CompletionRate)
	}

	n6 := snap.Nodes[1]
	if n6.ReceivedPackets != 1 {
		t.Errorf("expected node 6 received=1, got %d", n6.ReceivedPackets)
	}
	if n6.AvgRSSIDbm != nil || n6.AvgSNRDb != nil {
		t.Errorf("expected nil RF averages for node 6, got rssi=%v snr=%v", n6.AvgRSSIDbm, n6.AvgSNRDb)
	}
	if n6.CompletionRate == nil || *n6.CompletionRate != 0.01 {
		t.Errorf("expected node 6 completion_rate=0.01, got %v", n6.CompletionRate)
	}
}

func TestHandleAlertMessage_TestMode_DeduplicatesQoS1AndExcludesBuffered(t *testing.T) {
	now := time.Date(2026, 12, 4, 17, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }

	tracker := testmode.NewSessionTracker(testmode.WithClock(clock))
	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw01", NodeID: 5},
	}, func(context.Context, []string) error { return nil }); err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}

	sub := NewGatewayStatusSubscriber(
		"tcp://localhost:1883",
		nil,
		nil,
		nil,
		nil,
		nil,
		WithTestModeTracker(tracker),
		WithClock(clock),
	)

	// (a) Initial alert with explicit event_seq -> counted
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "100", "buffered": false, "rf": {"rssi_dbm": -80, "snr_db": 8.0}}`),
	})

	// (a) Duplicate QoS 1 redelivery with identical event_seq (both duplicate=true and duplicate=false) -> deduplicated, RF not skewed
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "100", "buffered": false, "rf": {"rssi_dbm": -20, "snr_db": 20.0}}`),
		duplicate: true,
	})
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "100", "buffered": false, "rf": {"rssi_dbm": -10, "snr_db": 25.0}}`),
		duplicate: false,
	})

	// (a) Distinct event_seq -> counted
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "101", "buffered": false, "rf": {"rssi_dbm": -90, "snr_db": 10.0}}`),
	})

	// (b) Offline-buffered historical replay (buffered: true) -> ignored by test-mode tracker
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "102", "buffered": true, "rf": {"rssi_dbm": -30, "snr_db": 18.0}}`),
	})

	// (c) Alert without event_seq and msg.Duplicate() == true -> skipped by test-mode tracker
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "rf": {"rssi_dbm": -30, "snr_db": 18.0}}`),
		duplicate: true,
	})

	// Non-duplicate alert without event_seq -> still counted
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "rf": {"rssi_dbm": -70, "snr_db": 6.0}}`),
		duplicate: false,
	})

	snap := tracker.Snapshot()
	if len(snap.Nodes) != 1 {
		t.Fatalf("expected 1 node in snapshot, got %d", len(snap.Nodes))
	}
	n5 := snap.Nodes[0]
	if n5.ReceivedPackets != 3 {
		t.Errorf("expected exactly 3 counted packets (seq 100, seq 101, non-dup without seq), got %d", n5.ReceivedPackets)
	}
	// Expected averages: RSSI = (-80 + -90 + -70) / 3 = -80.0; SNR = (8.0 + 10.0 + 6.0) / 3 = 8.0
	if n5.AvgRSSIDbm == nil || *n5.AvgRSSIDbm != -80.0 {
		t.Errorf("expected unskewed avg_rssi=-80.0, got %v", n5.AvgRSSIDbm)
	}
	if n5.AvgSNRDb == nil || *n5.AvgSNRDb != 8.0 {
		t.Errorf("expected unskewed avg_snr=8.0, got %v", n5.AvgSNRDb)
	}
}

func TestHandleHeartbeatMessage_HandshakeDone_BroadcastsNodeStatus(t *testing.T) {
	baseTS := time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	fixedNow := time.Date(2026, 12, 6, 10, 0, 5, 0, time.UTC)
	clock := func() time.Time { return fixedNow }

	t.Run("valid 0x03 WAITING->ONLINE with CAS updated=true broadcasts ONLINE once and ignores duplicate", func(t *testing.T) {
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			return &mockSubTimer{fn: f}
		}))
		mockStore := &mockJoinReqStorage{casUpdated: true}
		mHub := &mockHub{}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker, WithClock(clock))
		sub.hub = mHub

		tracker.StartHandshake("gw-01", 5, 30*time.Second, baseTS, nil)

		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
			payload: []byte{0x03, 5},
		})

		got := mHub.getNodeStatusPayloads()
		if len(got) != 1 {
			t.Fatalf("expected 1 NODE_STATUS_CHANGED broadcast, got %d", len(got))
		}
		if got[0].GatewayID != "gw-01" || got[0].NodeID != 5 || got[0].Status != string(domain.HealthStatusOnline) {
			t.Fatalf("unexpected broadcast payload: %+v", got[0])
		}
		expectedTS := realtime.FormatUTCZ(fixedNow)
		if got[0].UpdatedAt == nil || *got[0].UpdatedAt != expectedTS {
			t.Fatalf("expected updated_at %q, got %v", expectedTS, got[0].UpdatedAt)
		}

		// Duplicate QoS 1 0x03 (HandshakeAlreadyOnline) MUST NOT broadcast again
		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
			payload: []byte{0x03, 5},
		})
		if len(mHub.getNodeStatusPayloads()) != 1 {
			t.Fatalf("expected duplicate 0x03 not to broadcast again, got %d", len(mHub.getNodeStatusPayloads()))
		}
	})

	t.Run("late 0x03 after HANDSHAKE_FAIL does not broadcast", func(t *testing.T) {
		var timers []*mockSubTimer
		tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
			tm := &mockSubTimer{fn: f}
			timers = append(timers, tm)
			return tm
		}))
		mockStore := &mockJoinReqStorage{casUpdated: true}
		mHub := &mockHub{}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker, WithClock(clock))
		sub.hub = mHub

		tracker.StartHandshake("gw-01", 7, 30*time.Second, baseTS, nil)
		timers[0].fire()

		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
			payload: []byte{0x03, 7},
		})
		if len(mHub.getNodeStatusPayloads()) != 0 {
			t.Fatalf("expected 0 broadcasts on late 0x03, got %+v", mHub.getNodeStatusPayloads())
		}
	})

	t.Run("unmatched 0x03 does not broadcast", func(t *testing.T) {
		tracker := presence.NewTracker()
		mockStore := &mockJoinReqStorage{casUpdated: true}
		mHub := &mockHub{}
		sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker, WithClock(clock))
		sub.hub = mHub

		sub.handleHeartbeatMessage(nil, &mockMessage{
			topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
			payload: []byte{0x03, 9},
		})
		if len(mHub.getNodeStatusPayloads()) != 0 {
			t.Fatalf("expected 0 broadcasts on unmatched 0x03, got %+v", mHub.getNodeStatusPayloads())
		}
	})

	t.Run("DB error or ABA-fenced CAS updated=false suppresses broadcast", func(t *testing.T) {
		cases := []struct {
			name       string
			casUpdated bool
			casErr     error
		}{
			{name: "CAS updated=false (ABA fenced)", casUpdated: false, casErr: nil},
			{name: "DB error", casUpdated: false, casErr: errors.New("db unavailable")},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
					return &mockSubTimer{fn: f}
				}))
				mockStore := &mockJoinReqStorage{
					casUpdated: tc.casUpdated,
					casErr:     tc.casErr,
				}
				mHub := &mockHub{}
				sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, nil, mockStore, tracker, WithClock(clock))
				sub.hub = mHub

				tracker.StartHandshake("gw-01", 11, 30*time.Second, baseTS, nil)

				sub.handleHeartbeatMessage(nil, &mockMessage{
					topic:   "iot/v1/gw/gw-01/uplink/heartbeat",
					payload: []byte{0x03, 11},
				})
				if len(mHub.getNodeStatusPayloads()) != 0 {
					t.Fatalf("expected 0 broadcasts when %s, got %+v", tc.name, mHub.getNodeStatusPayloads())
				}
			})
		}
	})
}

func TestHandleAlertMessage_EventRefParsingAndFallback(t *testing.T) {
	fixedNow := time.Date(2026, 12, 7, 15, 30, 45, 0, time.UTC)
	fallbackRef := uint32(fixedNow.Unix())
	clock := func() time.Time { return fixedNow }

	cases := []struct {
		name         string
		payload      string
		wantEventRef uint32
	}{
		{
			name:         "valid event_ref=1",
			payload:      `{"node_id": 5, "event_seq": "1", "data": {"event_ref": 1, "event_code": 1, "event_value": 1}}`,
			wantEventRef: 1,
		},
		{
			name:         "valid event_ref=1001",
			payload:      `{"node_id": 5, "event_seq": "2", "data": {"event_ref": 1001, "event_code": 1, "event_value": 1}}`,
			wantEventRef: 1001,
		},
		{
			name:         "valid event_ref=MaxUint32",
			payload:      fmt.Sprintf(`{"node_id": 5, "event_seq": "3", "data": {"event_ref": %d, "event_code": 1, "event_value": 1}}`, uint32(math.MaxUint32)),
			wantEventRef: math.MaxUint32,
		},
		{
			name:         "missing data object falls back to unix timestamp",
			payload:      `{"node_id": 5, "event_seq": "4", "event_code": 1, "event_value": 1}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "top-level event_ref without data object is ignored and falls back",
			payload:      `{"node_id": 5, "event_seq": "5", "event_ref": 999, "event_code": 1, "event_value": 1}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "data present without event_ref falls back",
			payload:      `{"node_id": 5, "event_seq": "6", "data": {"event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "event_ref=0 falls back",
			payload:      `{"node_id": 5, "event_seq": "7", "data": {"event_ref": 0, "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "negative event_ref falls back",
			payload:      `{"node_id": 5, "event_seq": "8", "data": {"event_ref": -1, "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "fractional event_ref falls back",
			payload:      `{"node_id": 5, "event_seq": "9", "data": {"event_ref": 12.5, "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "overflow uint32 event_ref (4294967296) falls back",
			payload:      `{"node_id": 5, "event_seq": "10", "data": {"event_ref": 4294967296, "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "string event_ref falls back",
			payload:      `{"node_id": 5, "event_seq": "11", "data": {"event_ref": "1001", "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "null event_ref falls back",
			payload:      `{"node_id": 5, "event_seq": "12", "data": {"event_ref": null, "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "boolean event_ref falls back",
			payload:      `{"node_id": 5, "event_seq": "13", "data": {"event_ref": true, "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "object event_ref falls back",
			payload:      `{"node_id": 5, "event_seq": "14", "data": {"event_ref": {}, "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
		{
			name:         "array event_ref falls back",
			payload:      `{"node_id": 5, "event_seq": "15", "data": {"event_ref": [1001], "event_code": 1, "event_value": 1}}`,
			wantEventRef: fallbackRef,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			evtStore := &mockEventStore{}
			mHub := &mockHub{}
			sub := NewGatewayStatusSubscriber("tcp://localhost:1883", nil, nil, evtStore, nil, nil, WithClock(clock))
			sub.hub = mHub

			sub.handleAlertMessage(nil, &mockMessage{
				topic:   "iot/v1/gw/gw01/uplink/alert",
				payload: []byte(tc.payload),
			})

			evtStore.mu.Lock()
			recorded := evtStore.recorded
			evtStore.mu.Unlock()
			if recorded == nil {
				t.Fatalf("expected RecordEvent to be called for payload %s", tc.payload)
			}
			if recorded.Data.EventRef != tc.wantEventRef {
				t.Errorf("DB domain.Event.Data.EventRef = %d, want %d (payload=%s)", recorded.Data.EventRef, tc.wantEventRef, tc.payload)
			}

			alerts := mHub.getAlertPayloads()
			if len(alerts) != 1 {
				t.Fatalf("expected 1 BroadcastAlert call, got %d", len(alerts))
			}
			if alerts[0].EventRef != tc.wantEventRef {
				t.Errorf("WS AlertTriggeredPayload.EventRef = %d, want %d (payload=%s)", alerts[0].EventRef, tc.wantEventRef, tc.payload)
			}
		})
	}
}

func TestHandleAlertMessage_TestMode_EventRefDedupAndARQRetransmissionRegression(t *testing.T) {
	now := time.Date(2026, 12, 7, 16, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }

	tracker := testmode.NewSessionTracker(testmode.WithClock(clock))
	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw01", NodeID: 5},
		{GatewayID: "gw01", NodeID: 6},
		{GatewayID: "gw02", NodeID: 5},
	}, func(context.Context, []string) error { return nil }); err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}

	sub := NewGatewayStatusSubscriber(
		"tcp://localhost:1883",
		nil,
		nil,
		nil,
		nil,
		nil,
		WithTestModeTracker(tracker),
		WithClock(clock),
	)

	// 1. Original LoRa uplink event_ref=1001 on (gw01, 5) with event_seq=10 -> counted (#1)
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "10", "buffered": false, "data": {"event_ref": 1001, "event_code": 1, "event_value": 1}, "rf": {"rssi_dbm": -70, "snr_db": 9.0}}`),
	})

	// 2. ARQ retransmissions of SAME event_ref=1001 with DIFFERENT gateway event_seq (11, 12) and skewed RF -> MUST be deduplicated
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "11", "buffered": false, "data": {"event_ref": 1001, "event_code": 1, "event_value": 1}, "rf": {"rssi_dbm": -20, "snr_db": 20.0}}`),
		duplicate: false,
	})
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "12", "buffered": false, "data": {"event_ref": 1001, "event_code": 1, "event_value": 1}, "rf": {"rssi_dbm": -10, "snr_db": 25.0}}`),
		duplicate: true,
	})

	// 3. Distinct event_ref=1002 on (gw01, 5), even when first delivery has msg.Duplicate()==true -> counted (#2), then retransmit deduped
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "13", "buffered": false, "data": {"event_ref": 1002, "event_code": 1, "event_value": 2}, "rf": {"rssi_dbm": -90, "snr_db": 7.0}}`),
		duplicate: true,
	})
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "14", "buffered": false, "data": {"event_ref": 1002, "event_code": 1, "event_value": 2}, "rf": {"rssi_dbm": -15, "snr_db": 22.0}}`),
		duplicate: false,
	})

	// 4. High boundary event_ref=MaxUint32 on (gw01, 5) -> counted (#3), retransmit with new event_seq deduped
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(fmt.Sprintf(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "15", "buffered": false, "data": {"event_ref": %d, "event_code": 1, "event_value": 3}, "rf": {"rssi_dbm": -80, "snr_db": 8.0}}`, uint32(math.MaxUint32))),
	})
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(fmt.Sprintf(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "16", "buffered": false, "data": {"event_ref": %d, "event_code": 1, "event_value": 3}, "rf": {"rssi_dbm": -25, "snr_db": 18.0}}`, uint32(math.MaxUint32))),
	})

	// 5. Buffered replay (buffered: true) with fresh event_ref=1003 -> ignored by test-mode tracker
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "17", "buffered": true, "data": {"event_ref": 1003, "event_code": 1, "event_value": 4}, "rf": {"rssi_dbm": -30, "snr_db": 19.0}}`),
	})

	// 6. Same event_ref=1001 on different node (gw01, 6) and different gateway (gw02, 5) -> counted independently
	now = now.Add(1 * time.Second)
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 6, "gateway_epoch": "ep-1", "event_seq": "18", "buffered": false, "data": {"event_ref": 1001, "event_code": 1, "event_value": 1}, "rf": {"rssi_dbm": -84, "snr_db": 6.5}}`),
	})
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw02/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-2", "event_seq": "1", "buffered": false, "data": {"event_ref": 1001, "event_code": 1, "event_value": 1}, "rf": {"rssi_dbm": -76, "snr_db": 10.5}}`),
	})

	snap := tracker.Snapshot()
	if len(snap.Nodes) != 3 {
		t.Fatalf("expected 3 nodes in snapshot, got %d", len(snap.Nodes))
	}

	// (gw01, 5): 3 packets, avg_rssi = (-70 + -90 + -80)/3 = -80.0, avg_snr = (9.0 + 7.0 + 8.0)/3 = 8.0
	n5 := snap.Nodes[0]
	if n5.ReceivedPackets != 3 {
		t.Errorf("(gw01, 5): received_packets = %d, want 3", n5.ReceivedPackets)
	}
	if n5.AvgRSSIDbm == nil || *n5.AvgRSSIDbm != -80.0 {
		t.Errorf("(gw01, 5): avg_rssi_dbm = %v, want -80.0", n5.AvgRSSIDbm)
	}
	if n5.AvgSNRDb == nil || *n5.AvgSNRDb != 8.0 {
		t.Errorf("(gw01, 5): avg_snr_db = %v, want 8.0", n5.AvgSNRDb)
	}

	// (gw01, 6): 1 packet, rssi=-84.0, snr=6.5
	n6 := snap.Nodes[1]
	if n6.ReceivedPackets != 1 {
		t.Errorf("(gw01, 6): received_packets = %d, want 1", n6.ReceivedPackets)
	}
	if n6.AvgRSSIDbm == nil || *n6.AvgRSSIDbm != -84.0 {
		t.Errorf("(gw01, 6): avg_rssi_dbm = %v, want -84.0", n6.AvgRSSIDbm)
	}
	if n6.AvgSNRDb == nil || *n6.AvgSNRDb != 6.5 {
		t.Errorf("(gw01, 6): avg_snr_db = %v, want 6.5", n6.AvgSNRDb)
	}

	// (gw02, 5): 1 packet, rssi=-76.0, snr=10.5
	gw2n5 := snap.Nodes[2]
	if gw2n5.ReceivedPackets != 1 {
		t.Errorf("(gw02, 5): received_packets = %d, want 1", gw2n5.ReceivedPackets)
	}
	if gw2n5.AvgRSSIDbm == nil || *gw2n5.AvgRSSIDbm != -76.0 {
		t.Errorf("(gw02, 5): avg_rssi_dbm = %v, want -76.0", gw2n5.AvgRSSIDbm)
	}
	if gw2n5.AvgSNRDb == nil || *gw2n5.AvgSNRDb != 10.5 {
		t.Errorf("(gw02, 5): avg_snr_db = %v, want 10.5", gw2n5.AvgSNRDb)
	}
}

func TestHandleAlertMessage_TestMode_InvalidEventRefFallsBackToEventIDAndDuplicate(t *testing.T) {
	now := time.Date(2026, 12, 7, 17, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }

	tracker := testmode.NewSessionTracker(testmode.WithClock(clock))
	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw01", NodeID: 5},
	}, func(context.Context, []string) error { return nil }); err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}

	sub := NewGatewayStatusSubscriber(
		"tcp://localhost:1883",
		nil,
		nil,
		nil,
		nil,
		nil,
		WithTestModeTracker(tracker),
		WithClock(clock),
	)

	now = now.Add(1 * time.Second)
	// Invalid event_ref=0 with explicit event_seq -> dedup by event_id
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "200", "data": {"event_ref": 0}, "rf": {"rssi_dbm": -80, "snr_db": 8.0}}`),
	})
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "200", "data": {"event_ref": 0}, "rf": {"rssi_dbm": -20, "snr_db": 20.0}}`),
	})

	// Invalid negative event_ref=-5 with distinct event_seq -> counted by event_id fallback
	sub.handleAlertMessage(nil, &mockMessage{
		topic:   "iot/v1/gw/gw01/uplink/alert",
		payload: []byte(`{"node_id": 5, "gateway_epoch": "ep-1", "event_seq": "201", "data": {"event_ref": -5}, "rf": {"rssi_dbm": -90, "snr_db": 10.0}}`),
	})

	// Invalid fractional event_ref=3.14 without event_seq: duplicate=true skipped, duplicate=false counted
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "data": {"event_ref": 3.14}, "rf": {"rssi_dbm": -10, "snr_db": 25.0}}`),
		duplicate: true,
	})
	sub.handleAlertMessage(nil, &mockMessage{
		topic:     "iot/v1/gw/gw01/uplink/alert",
		payload:   []byte(`{"node_id": 5, "data": {"event_ref": 3.14}, "rf": {"rssi_dbm": -70, "snr_db": 6.0}}`),
		duplicate: false,
	})

	snap := tracker.Snapshot()
	n5 := snap.Nodes[0]
	if n5.ReceivedPackets != 3 {
		t.Errorf("received_packets = %d, want 3", n5.ReceivedPackets)
	}
	if n5.AvgRSSIDbm == nil || *n5.AvgRSSIDbm != -80.0 {
		t.Errorf("avg_rssi_dbm = %v, want -80.0", n5.AvgRSSIDbm)
	}
	if n5.AvgSNRDb == nil || *n5.AvgSNRDb != 8.0 {
		t.Errorf("avg_snr_db = %v, want 8.0", n5.AvgSNRDb)
	}
}
