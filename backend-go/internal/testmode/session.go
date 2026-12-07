package testmode

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"sync"
	"time"
)

const (
	// MaxSecondsPerPacket is the maximum inter-packet interval in seconds per sensor node (1-5s).
	MaxSecondsPerPacket = 5
	// ExpectedPacketsPerNode is the target number of uplink packets per selected node.
	ExpectedPacketsPerNode = 100
	// SessionDurationSeconds is the fixed test session duration (5s * 100 packets = 500s).
	SessionDurationSeconds = MaxSecondsPerPacket * ExpectedPacketsPerNode
	// MaxSelectedNodes bounds the number of unique nodes allowed in a single test session.
	MaxSelectedNodes = 254
	// MaxSeenEventsPerSession bounds the per-session QoS 1 event deduplication cache.
	MaxSeenEventsPerSession = 65536

	// StatusIdle indicates no test session has been started yet.
	StatusIdle = "IDLE"
	// StatusRunning indicates a test session is currently collecting packets.
	StatusRunning = "RUNNING"
	// StatusCompleted indicates the test session window has elapsed or was stopped early and completion rates are finalized.
	StatusCompleted = "COMPLETED"
)

var (
	// ErrEmptyNodeSelection is returned when a start request specifies no target nodes.
	ErrEmptyNodeSelection = errors.New("at least one node target must be selected")
	// ErrInvalidNodeTarget is returned when a target has an invalid gateway_id or node_id.
	ErrInvalidNodeTarget = errors.New("invalid node target")
	// ErrTooManyNodes is returned when unique selected targets exceed MaxSelectedNodes.
	ErrTooManyNodes = errors.New("selected node count exceeds maximum limit")
	// ErrSessionAlreadyRunning is returned when starting while a session is starting or active.
	ErrSessionAlreadyRunning = errors.New("a test-mode session is already running")
	// ErrNoActiveSession is returned when stopping while no test-mode session is running.
	ErrNoActiveSession = errors.New("no active test-mode session is running")

	gatewayIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,32}$`)
)

// NodeTarget identifies a unique LoRa node behind a specific Gateway.
type NodeTarget struct {
	GatewayID string `json:"gateway_id"`
	NodeID    int    `json:"node_id"`
}

// NodeStats captures per-node packet reception and RF signal averages for a test session.
type NodeStats struct {
	GatewayID       string   `json:"gateway_id"`
	NodeID          int      `json:"node_id"`
	ReceivedPackets int      `json:"received_packets"`
	ExpectedPackets int      `json:"expected_packets"`
	AvgRSSIDbm      *float64 `json:"avg_rssi_dbm"`
	AvgSNRDb        *float64 `json:"avg_snr_db"`
	CompletionRate  *float64 `json:"completion_rate"`
}

// StatusSnapshot is an immutable view of the current or most recently completed test session.
type StatusSnapshot struct {
	SessionID              *string     `json:"session_id"`
	Status                 string      `json:"status"`
	DurationSeconds        int         `json:"duration_seconds"`
	RemainingSeconds       int         `json:"remaining_seconds"`
	ExpectedPacketsPerNode int         `json:"expected_packets_per_node"`
	StartedAt              *time.Time  `json:"started_at"`
	EndsAt                 *time.Time  `json:"ends_at"`
	Nodes                  []NodeStats `json:"nodes"`
}

// TrackerOption configures optional behavior on SessionTracker.
type TrackerOption func(*SessionTracker)

// WithClock overrides the UTC wall clock used by SessionTracker (for deterministic tests).
func WithClock(clock func() time.Time) TrackerOption {
	return func(t *SessionTracker) {
		if clock != nil {
			t.clock = clock
		}
	}
}

type nodeKey struct {
	gatewayID string
	nodeID    int
}

type nodeAccumulator struct {
	target          NodeTarget
	receivedPackets int
	rssiSum         float64
	rssiCount       int
	snrSum          float64
	snrCount        int
}

type activeSession struct {
	id              string
	startedAt       time.Time
	endsAt          time.Time
	durationSeconds int
	stopped         bool
	nodes           []*nodeAccumulator
	index           map[nodeKey]*nodeAccumulator
	seenEvents      map[string]struct{}
}

// SessionTracker owns the single active in-memory ADMIN test-mode session invariant.
type SessionTracker struct {
	mu       sync.RWMutex
	clock    func() time.Time
	starting bool
	session  *activeSession
}

// NewSessionTracker creates a new SessionTracker in IDLE state.
func NewSessionTracker(opts ...TrackerOption) *SessionTracker {
	t := &SessionTracker{
		clock: func() time.Time { return time.Now().UTC() },
	}
	for _, opt := range opts {
		if opt != nil {
			opt(t)
		}
	}
	return t
}

func (t *SessionTracker) nowUTC() time.Time {
	return t.clock().UTC()
}

// StartWithPublish validates targets, reserves single-session exclusivity without holding
// the mutex during publishFn network I/O, and activates the session only if publishFn succeeds.
func (t *SessionTracker) StartWithPublish(
	ctx context.Context,
	targets []NodeTarget,
	publishFn func(ctx context.Context, gatewayIDs []string) error,
) (StatusSnapshot, error) {
	deduped, uniqueGateways, err := ValidateAndDeduplicateTargets(targets)
	if err != nil {
		return StatusSnapshot{}, err
	}

	t.mu.Lock()
	now := t.nowUTC()
	if t.starting || (t.session != nil && !t.session.stopped && now.Before(t.session.endsAt)) {
		t.mu.Unlock()
		return StatusSnapshot{}, ErrSessionAlreadyRunning
	}
	t.starting = true
	t.mu.Unlock()

	var publishErr error
	func() {
		defer func() {
			if r := recover(); r != nil {
				t.mu.Lock()
				t.starting = false
				t.mu.Unlock()
				panic(r)
			}
		}()
		if publishFn == nil {
			publishErr = errors.New("test-mode publish callback is nil")
			return
		}
		publishErr = publishFn(ctx, uniqueGateways)
	}()

	if publishErr != nil {
		t.mu.Lock()
		t.starting = false
		t.mu.Unlock()
		return StatusSnapshot{}, publishErr
	}

	sessionID, err := generateSessionID()
	if err != nil {
		t.mu.Lock()
		t.starting = false
		t.mu.Unlock()
		return StatusSnapshot{}, fmt.Errorf("generate test-mode session id: %w", err)
	}

	t.mu.Lock()
	defer t.mu.Unlock()
	t.starting = false

	startedAt := t.nowUTC()
	durationSeconds := SessionDurationSeconds
	endsAt := startedAt.Add(time.Duration(durationSeconds) * time.Second)

	nodes := make([]*nodeAccumulator, 0, len(deduped))
	index := make(map[nodeKey]*nodeAccumulator, len(deduped))
	for _, target := range deduped {
		acc := &nodeAccumulator{target: target}
		nodes = append(nodes, acc)
		index[nodeKey{gatewayID: target.GatewayID, nodeID: target.NodeID}] = acc
	}

	t.session = &activeSession{
		id:              sessionID,
		startedAt:       startedAt,
		endsAt:          endsAt,
		durationSeconds: durationSeconds,
		nodes:           nodes,
		index:           index,
		seenEvents:      make(map[string]struct{}),
	}

	return t.snapshotLocked(startedAt), nil
}

// Stop immediately terminates an active RUNNING session, freezes packet counters and RF averages,
// records endsAt as the stop timestamp while preserving durationSeconds and ExpectedPacketsPerNode,
// and returns the finalized COMPLETED snapshot. Returns ErrNoActiveSession if no session is RUNNING.
func (t *SessionTracker) Stop() (StatusSnapshot, error) {
	t.mu.Lock()
	defer t.mu.Unlock()

	now := t.nowUTC()
	if t.starting || t.session == nil || t.session.stopped || !now.Before(t.session.endsAt) {
		return StatusSnapshot{}, ErrNoActiveSession
	}

	t.session.stopped = true
	t.session.endsAt = now
	return t.snapshotLocked(now), nil
}

// EventRefDedupKey builds a deterministic, collision-proof deduplication key for a LoRa uplink
// packet identified by (gatewayID, nodeID, eventRef). It uses '/' separators (disallowed in
// gatewayIDPattern) so keys cannot collide with colon-delimited fallback MQTT event IDs
// (gatewayID:epoch:seq). Returns "" if eventRef == 0, gatewayID is invalid, or nodeID is
// outside [1, 254].
func EventRefDedupKey(gatewayID string, nodeID int, eventRef uint32) string {
	if eventRef == 0 || !gatewayIDPattern.MatchString(gatewayID) || nodeID < 1 || nodeID > 254 {
		return ""
	}
	return fmt.Sprintf("ref/%s/%d/%d", gatewayID, nodeID, eventRef)
}

// RecordPacket counts an incoming uplink packet if the session is active (not stopped), its timestamp
// falls within the strict [started_at, ends_at) window, and its (gatewayID, nodeID) belongs to the session.
func (t *SessionTracker) RecordPacket(
	gatewayID string,
	nodeID int,
	rssiDbm *float64,
	snrDb *float64,
	receivedAt time.Time,
) bool {
	return t.RecordPacketWithKey(gatewayID, nodeID, "", rssiDbm, snrDb, receivedAt)
}

// RecordPacketWithEventRef counts an incoming uplink packet using (gatewayID, nodeID, eventRef)
// deduplication when eventRef > 0, and otherwise falls back to RecordPacketWithKey with
// fallbackEventKey (deduplicating when non-empty, or counting unkeyed when empty).
func (t *SessionTracker) RecordPacketWithEventRef(
	gatewayID string,
	nodeID int,
	eventRef uint32,
	fallbackEventKey string,
	rssiDbm *float64,
	snrDb *float64,
	receivedAt time.Time,
) bool {
	if eventRef > 0 {
		key := EventRefDedupKey(gatewayID, nodeID, eventRef)
		if key == "" {
			return false
		}
		return t.RecordPacketWithKey(gatewayID, nodeID, key, rssiDbm, snrDb, receivedAt)
	}
	return t.RecordPacketWithKey(gatewayID, nodeID, fallbackEventKey, rssiDbm, snrDb, receivedAt)
}

// RecordPacketWithKey counts an incoming uplink packet if its timestamp falls within the strict
// [started_at, ends_at) window, its (gatewayID, nodeID) belongs to the active session, and
// (when eventKey is non-empty) eventKey has not already been counted in the current session.
func (t *SessionTracker) RecordPacketWithKey(
	gatewayID string,
	nodeID int,
	eventKey string,
	rssiDbm *float64,
	snrDb *float64,
	receivedAt time.Time,
) bool {
	ts := receivedAt.UTC()

	t.mu.Lock()
	defer t.mu.Unlock()

	if t.session == nil || t.session.stopped {
		return false
	}
	if ts.Before(t.session.startedAt) || !ts.Before(t.session.endsAt) {
		return false
	}

	acc, ok := t.session.index[nodeKey{gatewayID: gatewayID, nodeID: nodeID}]
	if !ok {
		return false
	}

	if eventKey != "" {
		if _, seen := t.session.seenEvents[eventKey]; seen {
			return false
		}
		if len(t.session.seenEvents) < MaxSeenEventsPerSession {
			t.session.seenEvents[eventKey] = struct{}{}
		}
	}

	acc.receivedPackets++
	if rssiDbm != nil && isFinite(*rssiDbm) {
		acc.rssiSum += *rssiDbm
		acc.rssiCount++
	}
	if snrDb != nil && isFinite(*snrDb) {
		acc.snrSum += *snrDb
		acc.snrCount++
	}
	return true
}

// Snapshot returns a thread-safe snapshot of the current or most recent test session.
func (t *SessionTracker) Snapshot() StatusSnapshot {
	t.mu.RLock()
	defer t.mu.RUnlock()
	return t.snapshotLocked(t.nowUTC())
}

func (t *SessionTracker) snapshotLocked(now time.Time) StatusSnapshot {
	if t.session == nil {
		return StatusSnapshot{
			Status:                 StatusIdle,
			ExpectedPacketsPerNode: ExpectedPacketsPerNode,
			Nodes:                  []NodeStats{},
		}
	}

	s := t.session
	running := !s.stopped && now.Before(s.endsAt)

	status := StatusCompleted
	remainingSeconds := 0
	if running {
		status = StatusRunning
		rem := int(math.Ceil(s.endsAt.Sub(now).Seconds()))
		if rem < 1 {
			rem = 1
		}
		if rem > s.durationSeconds {
			rem = s.durationSeconds
		}
		remainingSeconds = rem
	}

	nodes := make([]NodeStats, 0, len(s.nodes))
	for _, acc := range s.nodes {
		stats := NodeStats{
			GatewayID:       acc.target.GatewayID,
			NodeID:          acc.target.NodeID,
			ReceivedPackets: acc.receivedPackets,
			ExpectedPackets: ExpectedPacketsPerNode,
		}
		if acc.rssiCount > 0 {
			avg := acc.rssiSum / float64(acc.rssiCount)
			stats.AvgRSSIDbm = &avg
		}
		if acc.snrCount > 0 {
			avg := acc.snrSum / float64(acc.snrCount)
			stats.AvgSNRDb = &avg
		}
		if !running {
			rate := float64(acc.receivedPackets) / float64(ExpectedPacketsPerNode)
			stats.CompletionRate = &rate
		}
		nodes = append(nodes, stats)
	}

	sid := s.id
	started := s.startedAt
	ends := s.endsAt

	return StatusSnapshot{
		SessionID:              &sid,
		Status:                 status,
		DurationSeconds:        s.durationSeconds,
		RemainingSeconds:       remainingSeconds,
		ExpectedPacketsPerNode: ExpectedPacketsPerNode,
		StartedAt:              &started,
		EndsAt:                 &ends,
		Nodes:                  nodes,
	}
}

// ValidateAndDeduplicateTargets validates target syntax and bounds, deduplicates
// (gateway_id, node_id) pairs preserving first-seen target order, and returns unique
// gateway IDs sorted in deterministic ascending order.
func ValidateAndDeduplicateTargets(targets []NodeTarget) ([]NodeTarget, []string, error) {
	if len(targets) == 0 {
		return nil, nil, ErrEmptyNodeSelection
	}
	if len(targets) > MaxSelectedNodes {
		return nil, nil, ErrTooManyNodes
	}

	deduped := make([]NodeTarget, 0, len(targets))
	seenNodes := make(map[nodeKey]struct{}, len(targets))
	uniqueGateways := make([]string, 0, len(targets))
	seenGateways := make(map[string]struct{}, len(targets))

	for _, target := range targets {
		if !gatewayIDPattern.MatchString(target.GatewayID) {
			return nil, nil, fmt.Errorf("%w: gateway_id %q must match ^[A-Za-z0-9_-]{1,32}$", ErrInvalidNodeTarget, target.GatewayID)
		}
		if target.NodeID < 1 || target.NodeID > 254 {
			return nil, nil, fmt.Errorf("%w: node_id %d must be between 1 and 254", ErrInvalidNodeTarget, target.NodeID)
		}

		key := nodeKey{gatewayID: target.GatewayID, nodeID: target.NodeID}
		if _, exists := seenNodes[key]; exists {
			continue
		}
		seenNodes[key] = struct{}{}
		deduped = append(deduped, target)

		if len(deduped) > MaxSelectedNodes {
			return nil, nil, ErrTooManyNodes
		}

		if _, gwSeen := seenGateways[target.GatewayID]; !gwSeen {
			seenGateways[target.GatewayID] = struct{}{}
			uniqueGateways = append(uniqueGateways, target.GatewayID)
		}
	}

	sort.Strings(uniqueGateways)
	return deduped, uniqueGateways, nil
}

func generateSessionID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}
