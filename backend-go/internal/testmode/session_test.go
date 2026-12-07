package testmode_test

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/testmode"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock(start time.Time) *fakeClock {
	return &fakeClock{now: start.UTC()}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func floatPtr(v float64) *float64 {
	return &v
}

func TestSessionTracker_InitialIdleSnapshot(t *testing.T) {
	clk := newFakeClock(time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC))
	tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

	snap := tracker.Snapshot()
	if snap.Status != testmode.StatusIdle {
		t.Fatalf("expected status %q, got %q", testmode.StatusIdle, snap.Status)
	}
	if snap.SessionID != nil {
		t.Errorf("expected nil SessionID in IDLE, got %v", *snap.SessionID)
	}
	if snap.StartedAt != nil || snap.EndsAt != nil {
		t.Errorf("expected nil timestamps in IDLE, got started=%v ends=%v", snap.StartedAt, snap.EndsAt)
	}
	if snap.ExpectedPacketsPerNode != testmode.ExpectedPacketsPerNode {
		t.Errorf("expected ExpectedPacketsPerNode=%d, got %d", testmode.ExpectedPacketsPerNode, snap.ExpectedPacketsPerNode)
	}
	if snap.Nodes == nil || len(snap.Nodes) != 0 {
		t.Errorf("expected non-nil empty Nodes slice in IDLE, got %#v", snap.Nodes)
	}
}

func TestSessionTracker_ValidationAndDeduplication(t *testing.T) {
	t.Run("empty selection rejected", func(t *testing.T) {
		tracker := testmode.NewSessionTracker()
		_, err := tracker.StartWithPublish(context.Background(), nil, func(context.Context, []string) error {
			t.Fatal("publishFn must not be called on empty targets")
			return nil
		})
		if !errors.Is(err, testmode.ErrEmptyNodeSelection) {
			t.Fatalf("expected ErrEmptyNodeSelection, got %v", err)
		}
	})

	t.Run("invalid targets rejected", func(t *testing.T) {
		cases := []struct {
			name   string
			target testmode.NodeTarget
		}{
			{name: "empty gateway", target: testmode.NodeTarget{GatewayID: "", NodeID: 1}},
			{name: "slash in gateway", target: testmode.NodeTarget{GatewayID: "gw/1", NodeID: 1}},
			{name: "wildcard in gateway", target: testmode.NodeTarget{GatewayID: "gw+", NodeID: 1}},
			{name: "gateway too long", target: testmode.NodeTarget{GatewayID: "abcdefghijklmnopqrstuvwxyz0123456", NodeID: 1}},
			{name: "node zero", target: testmode.NodeTarget{GatewayID: "gw-1", NodeID: 0}},
			{name: "node negative", target: testmode.NodeTarget{GatewayID: "gw-1", NodeID: -5}},
			{name: "node 255", target: testmode.NodeTarget{GatewayID: "gw-1", NodeID: 255}},
		}
		tracker := testmode.NewSessionTracker()
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				_, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{tc.target}, func(context.Context, []string) error {
					t.Fatal("publishFn must not be called on invalid target")
					return nil
				})
				if !errors.Is(err, testmode.ErrInvalidNodeTarget) {
					t.Fatalf("expected ErrInvalidNodeTarget, got %v", err)
				}
			})
		}
	})

	t.Run("too many unique nodes rejected", func(t *testing.T) {
		targets := make([]testmode.NodeTarget, 0, 255)
		for i := 1; i <= 254; i++ {
			targets = append(targets, testmode.NodeTarget{GatewayID: "gw-a", NodeID: i})
		}
		targets = append(targets, testmode.NodeTarget{GatewayID: "gw-b", NodeID: 1})

		tracker := testmode.NewSessionTracker()
		_, err := tracker.StartWithPublish(context.Background(), targets, func(context.Context, []string) error {
			t.Fatal("publishFn must not be called when exceeding MaxSelectedNodes")
			return nil
		})
		if !errors.Is(err, testmode.ErrTooManyNodes) {
			t.Fatalf("expected ErrTooManyNodes, got %v", err)
		}
	})

	t.Run("raw input exceeding maxItems 254 with duplicates rejected before deduplication", func(t *testing.T) {
		targets := make([]testmode.NodeTarget, 255)
		for i := range targets {
			targets[i] = testmode.NodeTarget{GatewayID: "gw-01", NodeID: 1}
		}

		tracker := testmode.NewSessionTracker()
		_, err := tracker.StartWithPublish(context.Background(), targets, func(context.Context, []string) error {
			t.Fatal("publishFn must not be called when raw targets length exceeds MaxSelectedNodes")
			return nil
		})
		if !errors.Is(err, testmode.ErrTooManyNodes) {
			t.Fatalf("expected ErrTooManyNodes for 255 duplicate targets, got %v", err)
		}
	})

	t.Run("deduplicates nodes and gateways in deterministic order", func(t *testing.T) {
		clk := newFakeClock(time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC))
		tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

		var publishedGWs []string
		snap, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
			{GatewayID: "gw-b", NodeID: 2},
			{GatewayID: "gw-a", NodeID: 1},
			{GatewayID: "gw-b", NodeID: 2}, // duplicate
			{GatewayID: "gw-b", NodeID: 3},
		}, func(_ context.Context, gatewayIDs []string) error {
			publishedGWs = append([]string(nil), gatewayIDs...)
			return nil
		})
		if err != nil {
			t.Fatalf("StartWithPublish failed: %v", err)
		}

		// Fixed session duration: 5s max interval * 100 packets = 500s regardless of selected node count
		if snap.DurationSeconds != testmode.SessionDurationSeconds {
			t.Errorf("expected duration %ds, got %d", testmode.SessionDurationSeconds, snap.DurationSeconds)
		}
		if snap.RemainingSeconds != testmode.SessionDurationSeconds {
			t.Errorf("expected remaining %ds, got %d", testmode.SessionDurationSeconds, snap.RemainingSeconds)
		}
		if snap.StartedAt == nil || snap.EndsAt == nil {
			t.Fatalf("expected non-nil StartedAt and EndsAt, got started=%v ends=%v", snap.StartedAt, snap.EndsAt)
		}
		wantEndsAt := snap.StartedAt.Add(time.Duration(testmode.SessionDurationSeconds) * time.Second)
		if !snap.EndsAt.Equal(wantEndsAt) {
			t.Errorf("expected EndsAt=%v, got %v", wantEndsAt, *snap.EndsAt)
		}
		if snap.Status != testmode.StatusRunning {
			t.Errorf("expected RUNNING, got %q", snap.Status)
		}
		if len(publishedGWs) != 2 || publishedGWs[0] != "gw-a" || publishedGWs[1] != "gw-b" {
			t.Errorf("expected unique gateways sorted ascending [gw-a gw-b], got %v", publishedGWs)
		}
		if len(snap.Nodes) != 3 {
			t.Fatalf("expected 3 deduplicated nodes, got %d", len(snap.Nodes))
		}
		if snap.Nodes[0].GatewayID != "gw-b" || snap.Nodes[0].NodeID != 2 ||
			snap.Nodes[1].GatewayID != "gw-a" || snap.Nodes[1].NodeID != 1 ||
			snap.Nodes[2].GatewayID != "gw-b" || snap.Nodes[2].NodeID != 3 {
			t.Errorf("unexpected node order: %+v", snap.Nodes)
		}
		for _, n := range snap.Nodes {
			if n.CompletionRate != nil {
				t.Errorf("expected nil completion_rate while RUNNING, got %v", *n.CompletionRate)
			}
			if n.AvgRSSIDbm != nil || n.AvgSNRDb != nil {
				t.Errorf("expected nil RF averages initially, got rssi=%v snr=%v", n.AvgRSSIDbm, n.AvgSNRDb)
			}
		}
	})

	t.Run("ValidateAndDeduplicateTargets deduplicates single-gateway nodes and sorts multi-gateway IDs ascending", func(t *testing.T) {
		dedupedSingle, gwsSingle, err := testmode.ValidateAndDeduplicateTargets([]testmode.NodeTarget{
			{GatewayID: "gw-a", NodeID: 3},
			{GatewayID: "gw-a", NodeID: 1},
			{GatewayID: "gw-a", NodeID: 3}, // duplicate
			{GatewayID: "gw-a", NodeID: 2},
		})
		if err != nil {
			t.Fatalf("ValidateAndDeduplicateTargets single-gw failed: %v", err)
		}
		if len(dedupedSingle) != 3 {
			t.Fatalf("expected 3 deduplicated targets, got %d (%+v)", len(dedupedSingle), dedupedSingle)
		}
		if len(gwsSingle) != 1 || gwsSingle[0] != "gw-a" {
			t.Fatalf("expected 1 unique gateway [gw-a], got %v", gwsSingle)
		}

		dedupedMulti, gwsMulti, err := testmode.ValidateAndDeduplicateTargets([]testmode.NodeTarget{
			{GatewayID: "gw-c", NodeID: 5},
			{GatewayID: "gw-a", NodeID: 1},
			{GatewayID: "gw-b", NodeID: 2},
			{GatewayID: "gw-c", NodeID: 5}, // duplicate
		})
		if err != nil {
			t.Fatalf("ValidateAndDeduplicateTargets multi-gw failed: %v", err)
		}
		if len(dedupedMulti) != 3 {
			t.Fatalf("expected 3 deduplicated targets, got %d (%+v)", len(dedupedMulti), dedupedMulti)
		}
		if len(gwsMulti) != 3 || gwsMulti[0] != "gw-a" || gwsMulti[1] != "gw-b" || gwsMulti[2] != "gw-c" {
			t.Fatalf("expected ascending gateways [gw-a gw-b gw-c], got %v", gwsMulti)
		}
	})
}

func TestSessionTracker_PublishFailureDoesNotMutateState(t *testing.T) {
	clk := newFakeClock(time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC))
	tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

	pubErr := errors.New("broker down")
	_, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 1},
	}, func(context.Context, []string) error {
		return pubErr
	})
	if !errors.Is(err, pubErr) {
		t.Fatalf("expected %v, got %v", pubErr, err)
	}

	snap := tracker.Snapshot()
	if snap.Status != testmode.StatusIdle {
		t.Fatalf("expected IDLE after failed publish, got %q", snap.Status)
	}
	if snap.SessionID != nil {
		t.Errorf("expected nil SessionID after failed publish")
	}

	// Nil publish callback also fails cleanly without entering RUNNING
	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 1},
	}, nil); err == nil {
		t.Fatal("expected error for nil publishFn")
	}
	if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
		t.Fatalf("expected IDLE after nil publishFn, got %q", snap.Status)
	}
}

func TestSessionTracker_ConcurrentStartGuardWithoutHoldingLock(t *testing.T) {
	clk := newFakeClock(time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC))
	tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

	enteredPublish := make(chan struct{})
	releasePublish := make(chan struct{})

	var wg sync.WaitGroup
	wg.Add(1)
	var firstErr error
	go func() {
		defer wg.Done()
		_, firstErr = tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
			{GatewayID: "gw-1", NodeID: 1},
		}, func(context.Context, []string) error {
			close(enteredPublish)
			<-releasePublish
			return nil
		})
	}()

	<-enteredPublish

	// Snapshot MUST NOT block while publishFn is in progress (mutex not held during I/O)
	snapDuringPublish := tracker.Snapshot()
	if snapDuringPublish.Status != testmode.StatusIdle {
		t.Errorf("expected IDLE while publish is still in flight, got %q", snapDuringPublish.Status)
	}

	// Concurrent second start MUST fail immediately with ErrSessionAlreadyRunning
	_, secondErr := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 2},
	}, func(context.Context, []string) error {
		t.Error("second start must not invoke publishFn")
		return nil
	})
	if !errors.Is(secondErr, testmode.ErrSessionAlreadyRunning) {
		t.Fatalf("expected ErrSessionAlreadyRunning for concurrent start, got %v", secondErr)
	}

	close(releasePublish)
	wg.Wait()

	if firstErr != nil {
		t.Fatalf("first StartWithPublish failed: %v", firstErr)
	}

	// Starting again while RUNNING also returns ErrSessionAlreadyRunning
	_, thirdErr := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 2},
	}, func(context.Context, []string) error {
		t.Error("third start while running must not invoke publishFn")
		return nil
	})
	if !errors.Is(thirdErr, testmode.ErrSessionAlreadyRunning) {
		t.Fatalf("expected ErrSessionAlreadyRunning while RUNNING, got %v", thirdErr)
	}
}

func TestSessionTracker_StrictTimeWindowAndAggregationAndRestart(t *testing.T) {
	t0 := time.Date(2026, 12, 4, 15, 0, 0, 0, time.UTC)
	clk := newFakeClock(t0)
	tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

	snap, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 10},
		{GatewayID: "gw-1", NodeID: 20},
	}, func(context.Context, []string) error { return nil })
	if err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}
	if snap.DurationSeconds != testmode.SessionDurationSeconds {
		t.Fatalf("expected %ds for 2 nodes, got %d", testmode.SessionDurationSeconds, snap.DurationSeconds)
	}
	endsAt := t0.Add(time.Duration(testmode.SessionDurationSeconds) * time.Second)

	// 1. Before started_at -> ignored
	if tracker.RecordPacket("gw-1", 10, floatPtr(-80), floatPtr(9.0), t0.Add(-time.Nanosecond)) {
		t.Error("packet before started_at must be ignored")
	}
	// 2. Exactly at started_at -> accepted (inclusive start)
	if !tracker.RecordPacket("gw-1", 10, floatPtr(-80), floatPtr(8.0), t0) {
		t.Error("packet at exact started_at must be accepted")
	}
	// 3. Inside window (beyond old N*5s=10s limit) with valid RF -> accepted
	if !tracker.RecordPacket("gw-1", 10, floatPtr(-90), floatPtr(10.0), t0.Add(120*time.Second)) {
		t.Error("packet inside 500s window must be accepted")
	}
	// 4. Inside window with missing RF & non-finite RF -> packet counted, RF average unaffected
	nan := math.NaN()
	inf := math.Inf(1)
	if !tracker.RecordPacket("gw-1", 10, &nan, &inf, t0.Add(300*time.Second)) {
		t.Error("packet with non-finite RF must still count packet")
	}
	if !tracker.RecordPacket("gw-1", 20, nil, nil, endsAt.Add(-time.Nanosecond)) {
		t.Error("packet without RF at ends_at - 1ns for node 20 must be accepted")
	}
	// 5. Unselected node or gateway -> ignored
	if tracker.RecordPacket("gw-1", 99, floatPtr(-70), floatPtr(12.0), t0.Add(3*time.Second)) {
		t.Error("unselected node must be ignored")
	}
	if tracker.RecordPacket("gw-other", 10, floatPtr(-70), floatPtr(12.0), t0.Add(3*time.Second)) {
		t.Error("unselected gateway must be ignored")
	}
	// 6. Exactly at ends_at -> ignored (exclusive end)
	if tracker.RecordPacket("gw-1", 10, floatPtr(-50), floatPtr(15.0), endsAt) {
		t.Error("packet at exact ends_at must be ignored")
	}
	// 7. After ends_at -> ignored
	if tracker.RecordPacket("gw-1", 10, floatPtr(-50), floatPtr(15.0), endsAt.Add(time.Second)) {
		t.Error("packet after ends_at must be ignored")
	}

	// Mid-session check at t0 + 3.2s -> RUNNING, remaining ceil(496.8) = 497, completion_rate == nil
	clk.Advance(3200 * time.Millisecond)
	midSnap := tracker.Snapshot()
	if midSnap.Status != testmode.StatusRunning {
		t.Fatalf("expected RUNNING at t+3.2s, got %q", midSnap.Status)
	}
	if midSnap.RemainingSeconds != 497 {
		t.Errorf("expected remaining 497s, got %d", midSnap.RemainingSeconds)
	}
	if midSnap.Nodes[0].CompletionRate != nil || midSnap.Nodes[1].CompletionRate != nil {
		t.Errorf("expected nil completion_rate while RUNNING")
	}

	// Complete at exact ends_at -> COMPLETED, remaining = 0, completion_rate = received / 100.0
	clk.Advance(496800 * time.Millisecond)
	doneSnap := tracker.Snapshot()
	if doneSnap.Status != testmode.StatusCompleted {
		t.Fatalf("expected COMPLETED at ends_at, got %q", doneSnap.Status)
	}
	if doneSnap.RemainingSeconds != 0 {
		t.Errorf("expected remaining 0s after completion, got %d", doneSnap.RemainingSeconds)
	}

	n10 := doneSnap.Nodes[0]
	if n10.ReceivedPackets != 3 {
		t.Errorf("expected node 10 received=3, got %d", n10.ReceivedPackets)
	}
	if n10.AvgRSSIDbm == nil || *n10.AvgRSSIDbm != -85.0 {
		t.Errorf("expected node 10 avg_rssi=-85.0, got %v", n10.AvgRSSIDbm)
	}
	if n10.AvgSNRDb == nil || *n10.AvgSNRDb != 9.0 {
		t.Errorf("expected node 10 avg_snr=9.0, got %v", n10.AvgSNRDb)
	}
	if n10.CompletionRate == nil || math.Abs(*n10.CompletionRate-0.03) > 1e-9 {
		t.Errorf("expected node 10 completion_rate=0.03, got %v", n10.CompletionRate)
	}

	n20 := doneSnap.Nodes[1]
	if n20.ReceivedPackets != 1 {
		t.Errorf("expected node 20 received=1, got %d", n20.ReceivedPackets)
	}
	if n20.AvgRSSIDbm != nil || n20.AvgSNRDb != nil {
		t.Errorf("expected nil RF averages for node 20 without RF, got rssi=%v snr=%v", n20.AvgRSSIDbm, n20.AvgSNRDb)
	}
	if n20.CompletionRate == nil || math.Abs(*n20.CompletionRate-0.01) > 1e-9 {
		t.Errorf("expected node 20 completion_rate=0.01, got %v", n20.CompletionRate)
	}

	// Starting a new session after COMPLETED succeeds and resets counters
	newSnap, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-2", NodeID: 5},
	}, func(context.Context, []string) error { return nil })
	if err != nil {
		t.Fatalf("expected restart after COMPLETED to succeed, got %v", err)
	}
	if newSnap.Status != testmode.StatusRunning {
		t.Errorf("expected new session RUNNING, got %q", newSnap.Status)
	}
	if newSnap.SessionID == nil || *newSnap.SessionID == *doneSnap.SessionID {
		t.Errorf("expected distinct session ID on new session")
	}
	if newSnap.DurationSeconds != testmode.SessionDurationSeconds || len(newSnap.Nodes) != 1 || newSnap.Nodes[0].ReceivedPackets != 0 {
		t.Errorf("unexpected restarted session snapshot: %+v", newSnap)
	}
}

func TestSessionTracker_RecordPacketWithKey_DeduplicationAndSessionReset(t *testing.T) {
	t0 := time.Date(2026, 12, 4, 16, 0, 0, 0, time.UTC)
	clk := newFakeClock(t0)
	tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 10},
	}, func(context.Context, []string) error { return nil }); err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}

	// First delivery of event key -> counted
	if !tracker.RecordPacketWithKey("gw-1", 10, "gw-1:ep1:1", floatPtr(-80), floatPtr(9.0), t0.Add(time.Second)) {
		t.Fatal("first delivery of event key must be counted")
	}
	// Duplicate delivery of identical event key -> rejected without skewing RF averages
	if tracker.RecordPacketWithKey("gw-1", 10, "gw-1:ep1:1", floatPtr(-40), floatPtr(15.0), t0.Add(2*time.Second)) {
		t.Fatal("duplicate event key within same session must be rejected")
	}
	// Distinct event key -> counted
	if !tracker.RecordPacketWithKey("gw-1", 10, "gw-1:ep1:2", floatPtr(-90), floatPtr(7.0), t0.Add(3*time.Second)) {
		t.Fatal("distinct event key must be counted")
	}

	snap1 := tracker.Snapshot()
	if snap1.Nodes[0].ReceivedPackets != 2 {
		t.Errorf("expected 2 unique packets, got %d", snap1.Nodes[0].ReceivedPackets)
	}
	if snap1.Nodes[0].AvgRSSIDbm == nil || *snap1.Nodes[0].AvgRSSIDbm != -85.0 {
		t.Errorf("expected avg_rssi=-85.0, got %v", snap1.Nodes[0].AvgRSSIDbm)
	}
	if snap1.Nodes[0].AvgSNRDb == nil || *snap1.Nodes[0].AvgSNRDb != 8.0 {
		t.Errorf("expected avg_snr=8.0, got %v", snap1.Nodes[0].AvgSNRDb)
	}

	// Advance past session end (fixed 500s duration) and start a new session
	clk.Advance(time.Duration(testmode.SessionDurationSeconds) * time.Second)
	t1 := clk.Now()
	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 10},
	}, func(context.Context, []string) error { return nil }); err != nil {
		t.Fatalf("second StartWithPublish failed: %v", err)
	}

	// Same event key must be accepted again in the new session
	if !tracker.RecordPacketWithKey("gw-1", 10, "gw-1:ep1:1", floatPtr(-75), floatPtr(10.0), t1.Add(time.Second)) {
		t.Fatal("same event key must be accepted after a new session starts")
	}
	snap2 := tracker.Snapshot()
	if snap2.Nodes[0].ReceivedPackets != 1 {
		t.Errorf("expected 1 packet in new session, got %d", snap2.Nodes[0].ReceivedPackets)
	}
	if snap2.Nodes[0].AvgRSSIDbm == nil || *snap2.Nodes[0].AvgRSSIDbm != -75.0 {
		t.Errorf("expected avg_rssi=-75.0 in new session, got %v", snap2.Nodes[0].AvgRSSIDbm)
	}
	if snap2.Nodes[0].AvgSNRDb == nil || *snap2.Nodes[0].AvgSNRDb != 10.0 {
		t.Errorf("expected avg_snr=10.0 in new session, got %v", snap2.Nodes[0].AvgSNRDb)
	}
}

func TestSessionTracker_FixedDurationIndependentOfNodeCount(t *testing.T) {
	if testmode.MaxSecondsPerPacket != 5 || testmode.ExpectedPacketsPerNode != 100 || testmode.SessionDurationSeconds != 500 {
		t.Fatalf(
			"unexpected constants: MaxSecondsPerPacket=%d ExpectedPacketsPerNode=%d SessionDurationSeconds=%d",
			testmode.MaxSecondsPerPacket,
			testmode.ExpectedPacketsPerNode,
			testmode.SessionDurationSeconds,
		)
	}

	cases := []struct {
		name      string
		nodeCount int
	}{
		{name: "1 node", nodeCount: 1},
		{name: "2 nodes", nodeCount: 2},
		{name: "3 nodes", nodeCount: 3},
		{name: "10 nodes", nodeCount: 10},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t0 := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
			clk := newFakeClock(t0)
			tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

			targets := make([]testmode.NodeTarget, 0, tc.nodeCount)
			for i := 1; i <= tc.nodeCount; i++ {
				targets = append(targets, testmode.NodeTarget{GatewayID: "gw-1", NodeID: i})
			}

			snap, err := tracker.StartWithPublish(context.Background(), targets, func(context.Context, []string) error {
				return nil
			})
			if err != nil {
				t.Fatalf("StartWithPublish(nodeCount=%d) failed: %v", tc.nodeCount, err)
			}

			wantEndsAt := t0.Add(500 * time.Second)
			if snap.DurationSeconds != 500 {
				t.Errorf("nodeCount=%d: expected DurationSeconds=500, got %d", tc.nodeCount, snap.DurationSeconds)
			}
			if snap.RemainingSeconds != 500 {
				t.Errorf("nodeCount=%d: expected RemainingSeconds=500, got %d", tc.nodeCount, snap.RemainingSeconds)
			}
			if snap.StartedAt == nil || !snap.StartedAt.Equal(t0) {
				t.Fatalf("nodeCount=%d: expected StartedAt=%v, got %v", tc.nodeCount, t0, snap.StartedAt)
			}
			if snap.EndsAt == nil || !snap.EndsAt.Equal(wantEndsAt) {
				t.Fatalf("nodeCount=%d: expected EndsAt=%v, got %v", tc.nodeCount, wantEndsAt, snap.EndsAt)
			}

			// Verify strict [started_at, started_at + 500s) acceptance/rejection boundaries,
			// including acceptance at the old buggy N*5s timestamp.
			if tracker.RecordPacket("gw-1", 1, floatPtr(-80), floatPtr(9.0), t0.Add(-time.Nanosecond)) {
				t.Errorf("nodeCount=%d: packet before started_at must be rejected", tc.nodeCount)
			}
			if !tracker.RecordPacket("gw-1", 1, floatPtr(-80), floatPtr(9.0), t0) {
				t.Errorf("nodeCount=%d: packet at started_at must be accepted", tc.nodeCount)
			}
			oldBugCutoff := t0.Add(time.Duration(tc.nodeCount*5) * time.Second)
			if !tracker.RecordPacket("gw-1", 1, floatPtr(-82), floatPtr(8.5), oldBugCutoff) {
				t.Errorf("nodeCount=%d: packet at old N*5s cutoff (%v) must be accepted within 500s window", tc.nodeCount, oldBugCutoff)
			}
			if !tracker.RecordPacket("gw-1", 1, floatPtr(-84), floatPtr(8.0), wantEndsAt.Add(-time.Nanosecond)) {
				t.Errorf("nodeCount=%d: packet at ends_at - 1ns must be accepted", tc.nodeCount)
			}
			if tracker.RecordPacket("gw-1", 1, floatPtr(-70), floatPtr(12.0), wantEndsAt) {
				t.Errorf("nodeCount=%d: packet at exact ends_at (started_at + 500s) must be rejected", tc.nodeCount)
			}

			gotSnap := tracker.Snapshot()
			if gotSnap.Nodes[0].ReceivedPackets != 3 {
				t.Errorf("nodeCount=%d: expected 3 accepted packets for node 1, got %d", tc.nodeCount, gotSnap.Nodes[0].ReceivedPackets)
			}
		})
	}
}

func TestSessionTracker_Stop_RejectsInactiveStates(t *testing.T) {
	t.Run("IDLE returns ErrNoActiveSession", func(t *testing.T) {
		clk := newFakeClock(time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC))
		tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

		_, err := tracker.Stop()
		if !errors.Is(err, testmode.ErrNoActiveSession) {
			t.Fatalf("Stop() in IDLE: expected ErrNoActiveSession, got %v", err)
		}
		if snap := tracker.Snapshot(); snap.Status != testmode.StatusIdle {
			t.Errorf("expected IDLE to remain unchanged, got %q", snap.Status)
		}
	})

	t.Run("naturally COMPLETED returns ErrNoActiveSession", func(t *testing.T) {
		t0 := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
		clk := newFakeClock(t0)
		tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

		if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
			{GatewayID: "gw-1", NodeID: 1},
		}, func(context.Context, []string) error { return nil }); err != nil {
			t.Fatalf("StartWithPublish failed: %v", err)
		}

		clk.Advance(time.Duration(testmode.SessionDurationSeconds) * time.Second)
		_, err := tracker.Stop()
		if !errors.Is(err, testmode.ErrNoActiveSession) {
			t.Fatalf("Stop() after natural expiry: expected ErrNoActiveSession, got %v", err)
		}
	})

	t.Run("during in-flight StartWithPublish returns ErrNoActiveSession", func(t *testing.T) {
		clk := newFakeClock(time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC))
		tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

		enteredPublish := make(chan struct{})
		releasePublish := make(chan struct{})

		var wg sync.WaitGroup
		wg.Add(1)
		var startErr error
		go func() {
			defer wg.Done()
			_, startErr = tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
				{GatewayID: "gw-1", NodeID: 1},
			}, func(context.Context, []string) error {
				close(enteredPublish)
				<-releasePublish
				return nil
			})
		}()

		<-enteredPublish
		_, stopErr := tracker.Stop()
		if !errors.Is(stopErr, testmode.ErrNoActiveSession) {
			t.Errorf("Stop() during in-flight StartWithPublish: expected ErrNoActiveSession, got %v", stopErr)
		}

		close(releasePublish)
		wg.Wait()
		if startErr != nil {
			t.Fatalf("StartWithPublish failed: %v", startErr)
		}
	})
}

func TestSessionTracker_Stop_EarlyCompletionFreezesAndAllowsImmediateRestart(t *testing.T) {
	t0 := time.Date(2026, 12, 7, 11, 0, 0, 0, time.UTC)
	clk := newFakeClock(t0)
	tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

	startSnap, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 10},
		{GatewayID: "gw-1", NodeID: 20},
	}, func(context.Context, []string) error { return nil })
	if err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}

	// Record 2 packets for node 10, 0 packets for node 20
	if !tracker.RecordPacketWithKey("gw-1", 10, "ev-1", floatPtr(-80.0), floatPtr(9.0), t0.Add(10*time.Second)) {
		t.Fatal("expected packet 1 to be accepted")
	}
	if !tracker.RecordPacketWithKey("gw-1", 10, "ev-2", floatPtr(-90.0), floatPtr(7.0), t0.Add(20*time.Second)) {
		t.Fatal("expected packet 2 to be accepted")
	}

	// Advance clock to stopTime = t0 + 60s and stop early
	clk.Advance(60 * time.Second)
	stopTime := clk.Now()

	stopSnap, err := tracker.Stop()
	if err != nil {
		t.Fatalf("Stop() while RUNNING failed: %v", err)
	}
	if stopSnap.Status != testmode.StatusCompleted {
		t.Errorf("expected status COMPLETED, got %q", stopSnap.Status)
	}
	if stopSnap.RemainingSeconds != 0 {
		t.Errorf("expected remaining_seconds=0, got %d", stopSnap.RemainingSeconds)
	}
	if stopSnap.DurationSeconds != testmode.SessionDurationSeconds {
		t.Errorf("expected duration_seconds=%d unchanged, got %d", testmode.SessionDurationSeconds, stopSnap.DurationSeconds)
	}
	if stopSnap.ExpectedPacketsPerNode != testmode.ExpectedPacketsPerNode {
		t.Errorf("expected expected_packets_per_node=%d unchanged, got %d", testmode.ExpectedPacketsPerNode, stopSnap.ExpectedPacketsPerNode)
	}
	if stopSnap.EndsAt == nil || !stopSnap.EndsAt.Equal(stopTime) {
		t.Errorf("expected ends_at=%v, got %v", stopTime, stopSnap.EndsAt)
	}
	if stopSnap.StartedAt == nil || !stopSnap.StartedAt.Equal(t0) {
		t.Errorf("expected started_at=%v, got %v", t0, stopSnap.StartedAt)
	}

	// Verify node 10 stats: 2/100 = 0.02, avg_rssi = -85.0, avg_snr = 8.0
	n10 := stopSnap.Nodes[0]
	if n10.ReceivedPackets != 2 {
		t.Errorf("expected node 10 received=2, got %d", n10.ReceivedPackets)
	}
	if n10.CompletionRate == nil || math.Abs(*n10.CompletionRate-0.02) > 1e-9 {
		t.Errorf("expected node 10 completion_rate=0.02, got %v", n10.CompletionRate)
	}
	if n10.AvgRSSIDbm == nil || *n10.AvgRSSIDbm != -85.0 {
		t.Errorf("expected node 10 avg_rssi=-85.0, got %v", n10.AvgRSSIDbm)
	}
	if n10.AvgSNRDb == nil || *n10.AvgSNRDb != 8.0 {
		t.Errorf("expected node 10 avg_snr=8.0, got %v", n10.AvgSNRDb)
	}

	// Verify node 20 stats: 0/100 = 0.0, nil RF averages
	n20 := stopSnap.Nodes[1]
	if n20.ReceivedPackets != 0 {
		t.Errorf("expected node 20 received=0, got %d", n20.ReceivedPackets)
	}
	if n20.CompletionRate == nil || *n20.CompletionRate != 0.0 {
		t.Errorf("expected node 20 completion_rate=0.0, got %v", n20.CompletionRate)
	}
	if n20.AvgRSSIDbm != nil || n20.AvgSNRDb != nil {
		t.Errorf("expected nil RF averages for 0-packet node 20, got rssi=%v snr=%v", n20.AvgRSSIDbm, n20.AvgSNRDb)
	}

	// Calling Stop() a second time returns ErrNoActiveSession
	if _, err := tracker.Stop(); !errors.Is(err, testmode.ErrNoActiveSession) {
		t.Fatalf("second Stop(): expected ErrNoActiveSession, got %v", err)
	}

	// Subsequent Snapshot() without advancing clock stays COMPLETED
	snapSameTime := tracker.Snapshot()
	if snapSameTime.Status != testmode.StatusCompleted || snapSameTime.RemainingSeconds != 0 {
		t.Errorf("Snapshot() after Stop() without clock advance: expected COMPLETED/0s, got %q/%d", snapSameTime.Status, snapSameTime.RemainingSeconds)
	}
	if snapSameTime.Nodes[0].CompletionRate == nil || math.Abs(*snapSameTime.Nodes[0].CompletionRate-0.02) > 1e-9 {
		t.Errorf("Snapshot() after Stop(): expected preserved completion_rate=0.02, got %v", snapSameTime.Nodes[0].CompletionRate)
	}

	// Delayed packets after Stop() MUST be rejected even with timestamp strictly BEFORE stopTime
	if tracker.RecordPacket("gw-1", 10, floatPtr(-50.0), floatPtr(12.0), t0.Add(30*time.Second)) {
		t.Error("delayed RecordPacket with startedAt <= receivedAt < stopTime must be rejected after Stop()")
	}
	if tracker.RecordPacketWithKey("gw-1", 10, "ev-late-before-stop", floatPtr(-50.0), floatPtr(12.0), t0.Add(45*time.Second)) {
		t.Error("delayed RecordPacketWithKey with startedAt <= receivedAt < stopTime must be rejected after Stop()")
	}
	if tracker.RecordPacketWithKey("gw-1", 20, "ev-at-stop", floatPtr(-60.0), floatPtr(10.0), stopTime) {
		t.Error("RecordPacketWithKey at stopTime must be rejected after Stop()")
	}

	// Verify counters and averages remained completely frozen
	afterLateSnap := tracker.Snapshot()
	if afterLateSnap.Nodes[0].ReceivedPackets != 2 || afterLateSnap.Nodes[1].ReceivedPackets != 0 {
		t.Errorf("counters mutated after Stop(): got n10=%d n20=%d", afterLateSnap.Nodes[0].ReceivedPackets, afterLateSnap.Nodes[1].ReceivedPackets)
	}

	// Immediate StartWithPublish at the exact same timestamp (stopTime) succeeds and resets state
	newSnap, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 10},
	}, func(context.Context, []string) error { return nil })
	if err != nil {
		t.Fatalf("immediate StartWithPublish after Stop() failed: %v", err)
	}
	if newSnap.Status != testmode.StatusRunning {
		t.Errorf("expected new session RUNNING, got %q", newSnap.Status)
	}
	if newSnap.SessionID == nil || startSnap.SessionID == nil || *newSnap.SessionID == *startSnap.SessionID {
		t.Errorf("expected distinct new session_id, got old=%v new=%v", startSnap.SessionID, newSnap.SessionID)
	}
	if newSnap.RemainingSeconds != testmode.SessionDurationSeconds {
		t.Errorf("expected remaining_seconds=%d, got %d", testmode.SessionDurationSeconds, newSnap.RemainingSeconds)
	}
	if newSnap.Nodes[0].ReceivedPackets != 0 || newSnap.Nodes[0].CompletionRate != nil {
		t.Errorf("expected reset counters and nil completion_rate on restarted session, got %+v", newSnap.Nodes[0])
	}
	// New session accepts packets (stopped flag was cleared)
	if !tracker.RecordPacketWithKey("gw-1", 10, "ev-1", floatPtr(-75.0), floatPtr(10.0), stopTime.Add(time.Second)) {
		t.Error("new session after Stop() must accept packets cleanly")
	}
}

func TestSessionTracker_Stop_ConcurrentRecordSnapshotAndStop(t *testing.T) {
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	clk := newFakeClock(t0)
	tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 1},
		{GatewayID: "gw-1", NodeID: 2},
	}, func(context.Context, []string) error { return nil }); err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}

	clk.Advance(30 * time.Second)

	var wg sync.WaitGroup
	var stopSuccesses atomic.Int32
	var stopConflicts atomic.Int32
	var recordedCount atomic.Int32

	// 4 goroutines recording packets concurrently
	for w := 0; w < 4; w++ {
		workerID := w
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				key := fmt.Sprintf("w%d-ev%d", workerID, i)
				if tracker.RecordPacketWithKey("gw-1", 1, key, floatPtr(-80.0), floatPtr(9.0), t0.Add(10*time.Second)) {
					recordedCount.Add(1)
				}
			}
		}()
	}

	// 4 goroutines polling Snapshot concurrently
	for r := 0; r < 4; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				snap := tracker.Snapshot()
				if snap.Status != testmode.StatusRunning && snap.Status != testmode.StatusCompleted {
					t.Errorf("unexpected status during concurrent access: %q", snap.Status)
				}
			}
		}()
	}

	// 8 goroutines racing to Stop()
	for s := 0; s < 8; s++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			snap, err := tracker.Stop()
			if err == nil {
				stopSuccesses.Add(1)
				if snap.Status != testmode.StatusCompleted || snap.RemainingSeconds != 0 {
					t.Errorf("winning Stop() returned invalid snapshot: status=%q rem=%d", snap.Status, snap.RemainingSeconds)
				}
			} else if errors.Is(err, testmode.ErrNoActiveSession) {
				stopConflicts.Add(1)
			} else {
				t.Errorf("unexpected Stop() error: %v", err)
			}
		}()
	}

	wg.Wait()

	if stopSuccesses.Load() != 1 {
		t.Errorf("expected exactly 1 Stop() success, got %d", stopSuccesses.Load())
	}
	if stopConflicts.Load() != 7 {
		t.Errorf("expected 7 ErrNoActiveSession conflicts, got %d", stopConflicts.Load())
	}

	finalSnap := tracker.Snapshot()
	if finalSnap.Status != testmode.StatusCompleted || finalSnap.RemainingSeconds != 0 {
		t.Fatalf("expected final COMPLETED snapshot with 0s remaining, got %q/%d", finalSnap.Status, finalSnap.RemainingSeconds)
	}
	if int32(finalSnap.Nodes[0].ReceivedPackets) != recordedCount.Load() {
		t.Errorf("final received_packets (%d) != accepted count (%d)", finalSnap.Nodes[0].ReceivedPackets, recordedCount.Load())
	}
}

func TestEventRefDedupKey(t *testing.T) {
	t.Run("valid keys are deterministic and distinct across gateway, node, eventRef, and fallback eventID", func(t *testing.T) {
		k1 := testmode.EventRefDedupKey("gw-1", 10, 1001)
		if k1 != "ref/gw-1/10/1001" {
			t.Fatalf("EventRefDedupKey(gw-1, 10, 1001) = %q, want %q", k1, "ref/gw-1/10/1001")
		}
		kMax := testmode.EventRefDedupKey("gw01", 254, math.MaxUint32)
		wantMax := fmt.Sprintf("ref/gw01/254/%d", uint32(math.MaxUint32))
		if kMax != wantMax {
			t.Fatalf("EventRefDedupKey(gw01, 254, MaxUint32) = %q, want %q", kMax, wantMax)
		}

		// Distinct across gateway, node, and eventRef
		kOtherGW := testmode.EventRefDedupKey("gw-2", 10, 1001)
		kOtherNode := testmode.EventRefDedupKey("gw-1", 11, 1001)
		kOtherRef := testmode.EventRefDedupKey("gw-1", 10, 1002)
		if k1 == kOtherGW || k1 == kOtherNode || k1 == kOtherRef {
			t.Fatalf("keys must be distinct: k1=%q otherGW=%q otherNode=%q otherRef=%q", k1, kOtherGW, kOtherNode, kOtherRef)
		}

		// Cannot collide with fallback gw:epoch:seq keys even for adversarial gateway IDs
		kEventRefGW := testmode.EventRefDedupKey("event_ref", 1, 1)
		fallbackEventRefGW := "event_ref:1:1"
		if kEventRefGW == "" || kEventRefGW == fallbackEventRefGW {
			t.Fatalf("key %q must not be empty or collide with fallback %q", kEventRefGW, fallbackEventRefGW)
		}
		kRefGW := testmode.EventRefDedupKey("ref", 1, 1)
		fallbackRefGW := "ref:1:1"
		if kRefGW == "" || kRefGW == fallbackRefGW {
			t.Fatalf("key %q must not be empty or collide with fallback %q", kRefGW, fallbackRefGW)
		}
	})

	t.Run("invalid inputs return empty key", func(t *testing.T) {
		cases := []struct {
			name      string
			gatewayID string
			nodeID    int
			eventRef  uint32
		}{
			{name: "zero event_ref", gatewayID: "gw-1", nodeID: 10, eventRef: 0},
			{name: "empty gateway_id", gatewayID: "", nodeID: 10, eventRef: 1},
			{name: "slash in gateway_id", gatewayID: "gw/1", nodeID: 10, eventRef: 1},
			{name: "wildcard in gateway_id", gatewayID: "gw+", nodeID: 10, eventRef: 1},
			{name: "gateway_id too long", gatewayID: "abcdefghijklmnopqrstuvwxyz0123456", nodeID: 10, eventRef: 1},
			{name: "node_id zero", gatewayID: "gw-1", nodeID: 0, eventRef: 1},
			{name: "node_id negative", gatewayID: "gw-1", nodeID: -1, eventRef: 1},
			{name: "node_id 255", gatewayID: "gw-1", nodeID: 255, eventRef: 1},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				if got := testmode.EventRefDedupKey(tc.gatewayID, tc.nodeID, tc.eventRef); got != "" {
					t.Errorf("EventRefDedupKey(%q, %d, %d) = %q, want empty string", tc.gatewayID, tc.nodeID, tc.eventRef, got)
				}
			})
		}
	})
}

func TestSessionTracker_RecordPacketWithEventRef(t *testing.T) {
	t0 := time.Date(2026, 12, 7, 16, 0, 0, 0, time.UTC)
	clk := newFakeClock(t0)
	tracker := testmode.NewSessionTracker(testmode.WithClock(clk.Now))

	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 10},
		{GatewayID: "gw-1", NodeID: 20},
		{GatewayID: "gw-2", NodeID: 10},
	}, func(context.Context, []string) error { return nil }); err != nil {
		t.Fatalf("StartWithPublish failed: %v", err)
	}

	// 1. Same (gw, node, eventRef) with different fallbackEventKey (ARQ retransmission with new event_seq) -> counted once, RF unskewed
	if !tracker.RecordPacketWithEventRef("gw-1", 10, 1001, "gw-1:ep1:1", floatPtr(-80.0), floatPtr(9.0), t0.Add(1*time.Second)) {
		t.Fatal("first delivery of eventRef=1001 for (gw-1, 10) must be accepted")
	}
	if tracker.RecordPacketWithEventRef("gw-1", 10, 1001, "gw-1:ep1:2", floatPtr(-20.0), floatPtr(25.0), t0.Add(2*time.Second)) {
		t.Fatal("duplicate eventRef=1001 with different fallbackEventKey must be rejected")
	}
	if tracker.RecordPacketWithEventRef("gw-1", 10, 1001, "", floatPtr(-10.0), floatPtr(30.0), t0.Add(3*time.Second)) {
		t.Fatal("duplicate eventRef=1001 with empty fallbackEventKey must be rejected")
	}

	// 2. Distinct eventRef for same node -> counted; MaxUint32 boundary -> counted once then deduped
	if !tracker.RecordPacketWithEventRef("gw-1", 10, 1002, "gw-1:ep1:3", floatPtr(-90.0), floatPtr(7.0), t0.Add(4*time.Second)) {
		t.Fatal("distinct eventRef=1002 for (gw-1, 10) must be accepted")
	}
	if !tracker.RecordPacketWithEventRef("gw-1", 10, math.MaxUint32, "gw-1:ep1:4", floatPtr(-70.0), floatPtr(8.0), t0.Add(5*time.Second)) {
		t.Fatal("eventRef=MaxUint32 for (gw-1, 10) must be accepted")
	}
	if tracker.RecordPacketWithEventRef("gw-1", 10, math.MaxUint32, "gw-1:ep1:5", floatPtr(-30.0), floatPtr(20.0), t0.Add(6*time.Second)) {
		t.Fatal("duplicate eventRef=MaxUint32 for (gw-1, 10) must be rejected")
	}

	// 3. Same eventRef=1001 across different node_id on same gateway AND same node_id on different gateway -> independent
	if !tracker.RecordPacketWithEventRef("gw-1", 20, 1001, "gw-1:ep1:6", floatPtr(-85.0), floatPtr(6.5), t0.Add(7*time.Second)) {
		t.Fatal("same eventRef=1001 on different node (gw-1, 20) must be accepted")
	}
	if !tracker.RecordPacketWithEventRef("gw-2", 10, 1001, "gw-2:ep1:1", floatPtr(-75.0), floatPtr(10.5), t0.Add(8*time.Second)) {
		t.Fatal("same eventRef=1001 on different gateway (gw-2, 10) must be accepted")
	}

	// 4. eventRef == 0 with non-empty fallbackEventKey -> deduplicates by fallbackEventKey
	if !tracker.RecordPacketWithEventRef("gw-1", 20, 0, "gw-1:ep1:fallback-1", floatPtr(-95.0), floatPtr(5.5), t0.Add(9*time.Second)) {
		t.Fatal("eventRef=0 with fresh fallbackEventKey must be accepted")
	}
	if tracker.RecordPacketWithEventRef("gw-1", 20, 0, "gw-1:ep1:fallback-1", floatPtr(-10.0), floatPtr(30.0), t0.Add(10*time.Second)) {
		t.Fatal("eventRef=0 with duplicate fallbackEventKey must be rejected")
	}

	// 5. eventRef == 0 with empty fallbackEventKey -> counted without dedup
	if !tracker.RecordPacketWithEventRef("gw-2", 10, 0, "", floatPtr(-85.0), floatPtr(9.5), t0.Add(11*time.Second)) {
		t.Fatal("first unkeyed packet with eventRef=0 must be accepted")
	}
	if !tracker.RecordPacketWithEventRef("gw-2", 10, 0, "", floatPtr(-65.0), floatPtr(11.5), t0.Add(12*time.Second)) {
		t.Fatal("second unkeyed packet with eventRef=0 must also be accepted")
	}

	// 6. Invalid gateway_id with non-zero eventRef fails closed
	if tracker.RecordPacketWithEventRef("gw/1", 10, 1001, "", floatPtr(-70.0), floatPtr(8.0), t0.Add(13*time.Second)) {
		t.Fatal("invalid gateway_id with eventRef > 0 must be rejected")
	}

	snap1 := tracker.Snapshot()
	// Node (gw-1, 10): 3 packets, avg RSSI = (-80 + -90 + -70) / 3 = -80.0, avg SNR = (9 + 7 + 8) / 3 = 8.0
	n10 := snap1.Nodes[0]
	if n10.ReceivedPackets != 3 {
		t.Errorf("(gw-1, 10): received_packets = %d, want 3", n10.ReceivedPackets)
	}
	if n10.AvgRSSIDbm == nil || *n10.AvgRSSIDbm != -80.0 {
		t.Errorf("(gw-1, 10): avg_rssi_dbm = %v, want -80.0", n10.AvgRSSIDbm)
	}
	if n10.AvgSNRDb == nil || *n10.AvgSNRDb != 8.0 {
		t.Errorf("(gw-1, 10): avg_snr_db = %v, want 8.0", n10.AvgSNRDb)
	}

	// Node (gw-1, 20): 2 packets, avg RSSI = (-85 + -95) / 2 = -90.0, avg SNR = (6.5 + 5.5) / 2 = 6.0
	n20 := snap1.Nodes[1]
	if n20.ReceivedPackets != 2 {
		t.Errorf("(gw-1, 20): received_packets = %d, want 2", n20.ReceivedPackets)
	}
	if n20.AvgRSSIDbm == nil || *n20.AvgRSSIDbm != -90.0 {
		t.Errorf("(gw-1, 20): avg_rssi_dbm = %v, want -90.0", n20.AvgRSSIDbm)
	}
	if n20.AvgSNRDb == nil || *n20.AvgSNRDb != 6.0 {
		t.Errorf("(gw-1, 20): avg_snr_db = %v, want 6.0", n20.AvgSNRDb)
	}

	// Node (gw-2, 10): 3 packets, avg RSSI = (-75 + -85 + -65) / 3 = -75.0, avg SNR = (10.5 + 9.5 + 11.5) / 3 = 10.5
	gw2n10 := snap1.Nodes[2]
	if gw2n10.ReceivedPackets != 3 {
		t.Errorf("(gw-2, 10): received_packets = %d, want 3", gw2n10.ReceivedPackets)
	}
	if gw2n10.AvgRSSIDbm == nil || *gw2n10.AvgRSSIDbm != -75.0 {
		t.Errorf("(gw-2, 10): avg_rssi_dbm = %v, want -75.0", gw2n10.AvgRSSIDbm)
	}
	if gw2n10.AvgSNRDb == nil || *gw2n10.AvgSNRDb != 10.5 {
		t.Errorf("(gw-2, 10): avg_snr_db = %v, want 10.5", gw2n10.AvgSNRDb)
	}

	// 7. Session restart resets dedup cache so same eventRef=1001 is accepted again
	clk.Advance(time.Duration(testmode.SessionDurationSeconds) * time.Second)
	t1 := clk.Now()
	if _, err := tracker.StartWithPublish(context.Background(), []testmode.NodeTarget{
		{GatewayID: "gw-1", NodeID: 10},
	}, func(context.Context, []string) error { return nil }); err != nil {
		t.Fatalf("second StartWithPublish failed: %v", err)
	}
	if !tracker.RecordPacketWithEventRef("gw-1", 10, 1001, "gw-1:ep2:1", floatPtr(-72.0), floatPtr(11.0), t1.Add(time.Second)) {
		t.Fatal("same eventRef=1001 must be accepted in a newly started session")
	}
	snap2 := tracker.Snapshot()
	if snap2.Nodes[0].ReceivedPackets != 1 {
		t.Errorf("new session received_packets = %d, want 1", snap2.Nodes[0].ReceivedPackets)
	}
	if snap2.Nodes[0].AvgRSSIDbm == nil || *snap2.Nodes[0].AvgRSSIDbm != -72.0 {
		t.Errorf("new session avg_rssi_dbm = %v, want -72.0", snap2.Nodes[0].AvgRSSIDbm)
	}
	if snap2.Nodes[0].AvgSNRDb == nil || *snap2.Nodes[0].AvgSNRDb != 11.0 {
		t.Errorf("new session avg_snr_db = %v, want 11.0", snap2.Nodes[0].AvgSNRDb)
	}
}
