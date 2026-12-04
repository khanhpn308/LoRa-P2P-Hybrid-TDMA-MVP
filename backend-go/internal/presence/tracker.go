package presence

import (
	"sync"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
)

// DefaultHandshakeTimeout is the maximum window a newly approved node has to complete join handshake (0x03).
const DefaultHandshakeTimeout = 30 * time.Second

// HandshakeTimer abstracts a cancellable timer (satisfied by *time.Timer) for deterministic testing.
type HandshakeTimer interface {
	Stop() bool
}

// AfterFunc schedules a callback after duration d and returns a cancellable HandshakeTimer.
type AfterFunc func(d time.Duration, f func()) HandshakeTimer

// NowFunc returns the current UTC time.
type NowFunc func() time.Time

// TrackerOption configures optional dependencies on Tracker.
type TrackerOption func(*Tracker)

// WithAfterFunc overrides the timer scheduler used for handshake timeouts (e.g., for unit tests).
func WithAfterFunc(fn AfterFunc) TrackerOption {
	return func(t *Tracker) {
		if fn != nil {
			t.afterFunc = fn
		}
	}
}

// WithNowFunc overrides the clock function used by Tracker.
func WithNowFunc(fn NowFunc) TrackerOption {
	return func(t *Tracker) {
		if fn != nil {
			t.nowFunc = fn
		}
	}
}

// HandshakeResult describes the outcome of processing a 0x03 handshake_done packet.
type HandshakeResult int

const (
	HandshakeInvalid HandshakeResult = iota
	HandshakeCompleted
	HandshakeAlreadyOnline
	HandshakeRejectedTimeout
	HandshakeRejectedNotWaiting
)

type nodeKey struct {
	GatewayID string
	NodeID    int
}

type handshakeEntry struct {
	status     domain.HealthStatus
	generation uint64
	timer      HandshakeTimer
	startedAt  time.Time
}

// GatewayTelemetry holds the latest ephemeral health metrics reported via heartbeat.
type GatewayTelemetry struct {
	Flags         uint8     `json:"flags"`
	LoraOK        bool      `json:"lora_ok"`
	WifiRSSI      int8      `json:"wifi_rssi"`
	UptimeS       uint32    `json:"uptime_s"`
	FreeHeapBytes uint32    `json:"free_heap_bytes"`
	RxEventsCount uint32    `json:"rx_events_count"`
	LastHeartbeat time.Time `json:"last_heartbeat"`
}

// Tracker manages ephemeral in-memory presence for Gateways and Nodes without disk writes.
type Tracker struct {
	mu           sync.RWMutex
	gateways     map[string]bool
	nodes        map[int]bool
	gwLastSeen   map[string]time.Time
	nodeLastSeen map[int]time.Time
	gwTelemetry  map[string]*GatewayTelemetry
	handshakes   map[nodeKey]*handshakeEntry
	handshakeGen uint64
	afterFunc    AfterFunc
	nowFunc      NowFunc
	rfTracker    *RFTracker
}

// NewTracker creates an initialized thread-safe Presence Tracker.
func NewTracker(opts ...TrackerOption) *Tracker {
	t := &Tracker{
		gateways:     make(map[string]bool),
		nodes:        make(map[int]bool),
		gwLastSeen:   make(map[string]time.Time),
		nodeLastSeen: make(map[int]time.Time),
		gwTelemetry:  make(map[string]*GatewayTelemetry),
		handshakes:   make(map[nodeKey]*handshakeEntry),
		afterFunc: func(d time.Duration, f func()) HandshakeTimer {
			return time.AfterFunc(d, f)
		},
		nowFunc: func() time.Time {
			return time.Now().UTC()
		},
		rfTracker: NewRFTracker(),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(t)
		}
	}
	return t
}

func (t *Tracker) now() time.Time {
	if t.nowFunc != nil {
		return t.nowFunc()
	}
	return time.Now().UTC()
}

// RF returns the associated RFTracker instance.
func (t *Tracker) RF() *RFTracker {
	if t == nil {
		return nil
	}
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.rfTracker
}

// SetRF sets a custom RFTracker instance.
func (t *Tracker) SetRF(rf *RFTracker) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.rfTracker = rf
}

// SetGatewayStatus explicitly sets the in-memory presence of a gateway.
func (t *Tracker) SetGatewayStatus(gatewayID string, online bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if online {
		t.gateways[gatewayID] = true
		t.gwLastSeen[gatewayID] = time.Now().UTC()
	} else {
		delete(t.gateways, gatewayID)
		delete(t.gwLastSeen, gatewayID)
	}
}

// UpdateGatewayHeartbeat records a binary heartbeat from a gateway.
func (t *Tracker) UpdateGatewayHeartbeat(gatewayID string, flags uint8, wifiRSSI int8, uptimeS uint32, freeHeap uint32, rxEvents uint32) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now().UTC()
	t.gateways[gatewayID] = true
	t.gwLastSeen[gatewayID] = now
	t.gwTelemetry[gatewayID] = &GatewayTelemetry{
		Flags:         flags,
		LoraOK:        (flags & 0x01) != 0,
		WifiRSSI:      wifiRSSI,
		UptimeS:       uptimeS,
		FreeHeapBytes: freeHeap,
		RxEventsCount: rxEvents,
		LastHeartbeat: now,
	}
}

// GetGatewayTelemetry retrieves the latest heartbeat metrics for a gateway.
func (t *Tracker) GetGatewayTelemetry(gatewayID string) *GatewayTelemetry {
	t.mu.RLock()
	defer t.mu.RUnlock()
	if tel, ok := t.gwTelemetry[gatewayID]; ok {
		cpy := *tel
		return &cpy
	}
	return nil
}

// ApplyNodeBitmap updates node presence based on the binary bitmap reported by a gateway.
func (t *Tracker) ApplyNodeBitmap(gatewayID string, nodeCount int, bitmap []byte) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()

	for i := 1; i <= nodeCount; i++ {
		key := nodeKey{GatewayID: gatewayID, NodeID: i}
		entry, hasHS := t.handshakes[key]
		if hasHS && (entry.status == domain.HealthStatusWaiting || entry.status == domain.HealthStatusHandshakeFail) {
			continue
		}

		byteIdx := (i - 1) / 8
		bitIdx := uint((i - 1) % 8)
		if byteIdx < len(bitmap) {
			isOnline := (bitmap[byteIdx] & (1 << bitIdx)) != 0
			if isOnline {
				t.nodes[i] = true
				t.nodeLastSeen[i] = now
			} else {
				delete(t.nodes, i)
				delete(t.nodeLastSeen, i)
				if hasHS && entry.status == domain.HealthStatusOnline {
					delete(t.handshakes, key)
				}
			}
		}
	}
}

// CheckGatewayTimeouts finds gateways that have exceeded the heartbeat timeout and marks them offline.
func (t *Tracker) CheckGatewayTimeouts(timeout time.Duration) []string {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now().UTC()
	var timedOut []string

	for gwID, online := range t.gateways {
		if online {
			last, ok := t.gwLastSeen[gwID]
			if !ok || now.Sub(last) > timeout {
				delete(t.gateways, gwID)
				delete(t.gwLastSeen, gwID)
				timedOut = append(timedOut, gwID)
			}
		}
	}
	return timedOut
}

// IsGatewayOnline checks if a gateway is currently online in memory.
func (t *Tracker) IsGatewayOnline(gatewayID string) bool {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.gateways[gatewayID]
}

// SetNodeStatus explicitly sets the in-memory presence of a node.
func (t *Tracker) SetNodeStatus(nodeID int, online bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if online {
		t.nodes[nodeID] = true
		t.nodeLastSeen[nodeID] = t.now()
	} else {
		delete(t.nodes, nodeID)
		delete(t.nodeLastSeen, nodeID)
		for k, entry := range t.handshakes {
			if k.NodeID == nodeID && entry.status == domain.HealthStatusOnline {
				delete(t.handshakes, k)
			}
		}
	}
}

// StartHandshake places (gatewayID, nodeID) in WAITING state and schedules a timeout callback.
// Any prior timer for the same (gatewayID, nodeID) is stopped cleanly.
func (t *Tracker) StartHandshake(gatewayID string, nodeID int, timeout time.Duration, onTimeout func(gatewayID string, nodeID int)) {
	if gatewayID == "" || nodeID < 1 || nodeID > 254 {
		return
	}
	if timeout <= 0 {
		timeout = DefaultHandshakeTimeout
	}

	key := nodeKey{GatewayID: gatewayID, NodeID: nodeID}

	t.mu.Lock()
	if existing, ok := t.handshakes[key]; ok && existing.timer != nil {
		existing.timer.Stop()
		existing.timer = nil
	}
	t.handshakeGen++
	gen := t.handshakeGen
	t.handshakes[key] = &handshakeEntry{
		status:     domain.HealthStatusWaiting,
		generation: gen,
		startedAt:  t.now(),
	}
	delete(t.nodes, nodeID)
	delete(t.nodeLastSeen, nodeID)
	afterFn := t.afterFunc
	t.mu.Unlock()

	timer := afterFn(timeout, func() {
		t.handleHandshakeTimeout(gatewayID, nodeID, gen, onTimeout)
	})

	t.mu.Lock()
	if cur, ok := t.handshakes[key]; ok && cur.generation == gen && cur.status == domain.HealthStatusWaiting {
		cur.timer = timer
	} else if timer != nil {
		timer.Stop()
	}
	t.mu.Unlock()
}

func (t *Tracker) handleHandshakeTimeout(gatewayID string, nodeID int, gen uint64, onTimeout func(gatewayID string, nodeID int)) {
	key := nodeKey{GatewayID: gatewayID, NodeID: nodeID}

	t.mu.Lock()
	entry, ok := t.handshakes[key]
	if !ok || entry.generation != gen || entry.status != domain.HealthStatusWaiting {
		t.mu.Unlock()
		return
	}
	entry.status = domain.HealthStatusHandshakeFail
	entry.timer = nil
	delete(t.nodes, nodeID)
	delete(t.nodeLastSeen, nodeID)
	t.mu.Unlock()

	if onTimeout != nil {
		onTimeout(gatewayID, nodeID)
	}
}

// CompleteHandshake transitions a WAITING (gatewayID, nodeID) to ONLINE and stops its timer.
// Duplicate calls when ONLINE are idempotent; late calls after HANDSHAKE_FAIL or unknown nodes fail closed.
func (t *Tracker) CompleteHandshake(gatewayID string, nodeID int) HandshakeResult {
	if gatewayID == "" || nodeID < 1 || nodeID > 254 {
		return HandshakeInvalid
	}

	key := nodeKey{GatewayID: gatewayID, NodeID: nodeID}
	t.mu.Lock()
	defer t.mu.Unlock()

	entry, ok := t.handshakes[key]
	if !ok {
		return HandshakeRejectedNotWaiting
	}

	switch entry.status {
	case domain.HealthStatusWaiting:
		if entry.timer != nil {
			entry.timer.Stop()
			entry.timer = nil
		}
		entry.generation++
		entry.status = domain.HealthStatusOnline
		t.nodes[nodeID] = true
		t.nodeLastSeen[nodeID] = t.now()
		return HandshakeCompleted
	case domain.HealthStatusOnline:
		return HandshakeAlreadyOnline
	case domain.HealthStatusHandshakeFail:
		return HandshakeRejectedTimeout
	default:
		return HandshakeRejectedNotWaiting
	}
}

// GetNodeHandshakeStatus returns the tracked handshake status for (gatewayID, nodeID), if any.
func (t *Tracker) GetNodeHandshakeStatus(gatewayID string, nodeID int) (domain.HealthStatus, bool) {
	t.mu.RLock()
	defer t.mu.RUnlock()
	entry, ok := t.handshakes[nodeKey{GatewayID: gatewayID, NodeID: nodeID}]
	if !ok {
		return "", false
	}
	return entry.status, true
}

// CancelHandshake stops and removes any handshake state and timer for (gatewayID, nodeID).
func (t *Tracker) CancelHandshake(gatewayID string, nodeID int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	key := nodeKey{GatewayID: gatewayID, NodeID: nodeID}
	if entry, ok := t.handshakes[key]; ok {
		if entry.timer != nil {
			entry.timer.Stop()
			entry.timer = nil
		}
		delete(t.handshakes, key)
	}
}

// CancelNodeHandshakes stops and removes all handshake entries/timers for a node across gateways.
func (t *Tracker) CancelNodeHandshakes(nodeID int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for k, entry := range t.handshakes {
		if k.NodeID == nodeID {
			if entry.timer != nil {
				entry.timer.Stop()
				entry.timer = nil
			}
			delete(t.handshakes, k)
		}
	}
}

// CancelGatewayHandshakes stops and removes all handshake entries/timers associated with gatewayID.
func (t *Tracker) CancelGatewayHandshakes(gatewayID string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for k, entry := range t.handshakes {
		if k.GatewayID == gatewayID {
			if entry.timer != nil {
				entry.timer.Stop()
				entry.timer = nil
			}
			delete(t.handshakes, k)
		}
	}
}

// IsNodeOnline checks if a node is currently online in memory.
func (t *Tracker) IsNodeOnline(nodeID int) bool {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.nodes[nodeID]
}

// GetAllOnlineGateways returns a slice of all currently online gateway IDs.
func (t *Tracker) GetAllOnlineGateways() []string {
	t.mu.RLock()
	defer t.mu.RUnlock()
	out := make([]string, 0, len(t.gateways))
	for gwID, online := range t.gateways {
		if online {
			out = append(out, gwID)
		}
	}
	return out
}

// GetAllOnlineNodes returns a slice of all currently online node IDs.
func (t *Tracker) GetAllOnlineNodes() []int {
	t.mu.RLock()
	defer t.mu.RUnlock()
	out := make([]int, 0, len(t.nodes))
	for nID, online := range t.nodes {
		if online {
			out = append(out, nID)
		}
	}
	return out
}
