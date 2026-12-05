package presence

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/domain"
)

func TestTracker_GatewayPresence(t *testing.T) {
	tracker := NewTracker()

	if tracker.IsGatewayOnline("gw-a") {
		t.Errorf("expected gw-a to be offline initially")
	}

	tracker.SetGatewayStatus("gw-a", true)
	if !tracker.IsGatewayOnline("gw-a") {
		t.Errorf("expected gw-a to be online")
	}

	gws := tracker.GetAllOnlineGateways()
	if len(gws) != 1 || gws[0] != "gw-a" {
		t.Errorf("expected [gw-a], got %v", gws)
	}

	tracker.SetGatewayStatus("gw-a", false)
	if tracker.IsGatewayOnline("gw-a") {
		t.Errorf("expected gw-a to be offline after SetGatewayStatus(false)")
	}
}

func TestTracker_NodePresence(t *testing.T) {
	tracker := NewTracker()

	if tracker.IsNodeOnline("gw-a", 1) {
		t.Errorf("expected node 1 on gw-a to be offline initially")
	}

	tracker.SetNodeStatus("gw-a", 1, true)
	if !tracker.IsNodeOnline("gw-a", 1) {
		t.Errorf("expected node 1 on gw-a to be online")
	}
	if tracker.IsNodeOnline("gw-b", 1) {
		t.Errorf("expected node 1 on gw-b to remain offline")
	}

	nodes := tracker.GetAllOnlineNodes()
	if len(nodes) != 1 || nodes[0] != (NodeKey{GatewayID: "gw-a", NodeID: 1}) {
		t.Errorf("expected [{gw-a 1}], got %v", nodes)
	}

	tracker.SetNodeStatus("gw-a", 1, false)
	if tracker.IsNodeOnline("gw-a", 1) {
		t.Errorf("expected node 1 on gw-a to be offline after SetNodeStatus(false)")
	}
}

func TestTracker_ApplyNodeBitmap(t *testing.T) {
	tracker := NewTracker()

	// Bitmap for 8 nodes: node 1, 3, 5 are online (binary: 00010101 = 0x15)
	bitmap := []byte{0x15}
	tracker.ApplyNodeBitmap("gw-a", 8, bitmap)

	if !tracker.IsNodeOnline("gw-a", 1) {
		t.Errorf("expected node 1 to be online")
	}
	if tracker.IsNodeOnline("gw-a", 2) {
		t.Errorf("expected node 2 to be offline")
	}
	if !tracker.IsNodeOnline("gw-a", 3) {
		t.Errorf("expected node 3 to be online")
	}
	if tracker.IsNodeOnline("gw-a", 4) {
		t.Errorf("expected node 4 to be offline")
	}
	if !tracker.IsNodeOnline("gw-a", 5) {
		t.Errorf("expected node 5 to be online")
	}
	if tracker.IsNodeOnline("gw-a", 6) {
		t.Errorf("expected node 6 to be offline")
	}
}

func TestTracker_GatewayHeartbeatAndTimeout(t *testing.T) {
	tracker := NewTracker()

	tracker.UpdateGatewayHeartbeat("gw-a", 0x01, -65, 3600, 180000, 42)

	if !tracker.IsGatewayOnline("gw-a") {
		t.Errorf("expected gw-a to be online after heartbeat")
	}

	tel := tracker.GetGatewayTelemetry("gw-a")
	if tel == nil || !tel.LoraOK || tel.WifiRSSI != -65 || tel.UptimeS != 3600 {
		t.Errorf("unexpected telemetry: %+v", tel)
	}

	// Immediate timeout check with 1 hour threshold should not timeout
	timedOut := tracker.CheckGatewayTimeouts(3600 * 1000000000)
	if len(timedOut) > 0 {
		t.Errorf("expected no timed out gateways, got %v", timedOut)
	}
}

type fakeHandshakeTimer struct {
	mu      sync.Mutex
	stopped bool
	delay   time.Duration
	fn      func()
}

func (f *fakeHandshakeTimer) Stop() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	wasActive := !f.stopped
	f.stopped = true
	return wasActive
}

func (f *fakeHandshakeTimer) isStopped() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stopped
}

func (f *fakeHandshakeTimer) fire() {
	f.mu.Lock()
	stopped := f.stopped
	fn := f.fn
	f.mu.Unlock()
	if !stopped && fn != nil {
		fn()
	}
}

// fireRaw invokes the scheduled callback even if Stop() was called, to simulate an in-flight timer race.
func (f *fakeHandshakeTimer) fireRaw() {
	if f.fn != nil {
		f.fn()
	}
}

type fakeScheduler struct {
	mu     sync.Mutex
	timers []*fakeHandshakeTimer
}

func (s *fakeScheduler) afterFunc(d time.Duration, f func()) HandshakeTimer {
	t := &fakeHandshakeTimer{delay: d, fn: f}
	s.mu.Lock()
	s.timers = append(s.timers, t)
	s.mu.Unlock()
	return t
}

func (s *fakeScheduler) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.timers)
}

func (s *fakeScheduler) at(idx int) *fakeHandshakeTimer {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.timers[idx]
}

func TestTracker_HandshakeCompleteWithinWindow(t *testing.T) {
	sched := &fakeScheduler{}
	fixedNow := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	attemptTS := time.Date(2026, 12, 4, 12, 0, 1, 500000, time.UTC)
	tracker := NewTracker(
		WithAfterFunc(sched.afterFunc),
		WithNowFunc(func() time.Time { return fixedNow }),
	)

	var timeoutCalls int
	tracker.StartHandshake("gw-01", 3, 30*time.Second, attemptTS, func(gw string, nodeID int, ts time.Time) {
		timeoutCalls++
	})

	if sched.count() != 1 || sched.at(0).delay != 30*time.Second {
		t.Fatalf("expected 1 timer with 30s delay, got count=%d", sched.count())
	}

	st, ok := tracker.GetNodeHandshakeStatus("gw-01", 3)
	if !ok || st != domain.HealthStatusWaiting {
		t.Fatalf("expected (WAITING, true), got (%q, %v)", st, ok)
	}
	if tracker.IsNodeOnline("gw-01", 3) {
		t.Fatalf("expected node 3 not to be online while WAITING")
	}

	res, gotTS := tracker.CompleteHandshake("gw-01", 3)
	if res != HandshakeCompleted {
		t.Fatalf("expected HandshakeCompleted, got %v", res)
	}
	if !gotTS.Equal(attemptTS) {
		t.Fatalf("expected attemptUpdatedAt %v, got %v", attemptTS, gotTS)
	}
	if !sched.at(0).isStopped() {
		t.Fatalf("expected timer to be stopped upon handshake completion")
	}
	st, ok = tracker.GetNodeHandshakeStatus("gw-01", 3)
	if !ok || st != domain.HealthStatusOnline {
		t.Fatalf("expected (ONLINE, true), got (%q, %v)", st, ok)
	}
	if !tracker.IsNodeOnline("gw-01", 3) {
		t.Fatalf("expected node 3 to be online after CompleteHandshake")
	}

	// Duplicate 0x03 is idempotent
	if res, dupTS := tracker.CompleteHandshake("gw-01", 3); res != HandshakeAlreadyOnline || !dupTS.IsZero() {
		t.Fatalf("expected (HandshakeAlreadyOnline, zero), got (%v, %v)", res, dupTS)
	}

	// Even if old timer callback raced in-flight, it MUST NOT regress ONLINE to HANDSHAKE_FAIL
	sched.at(0).fireRaw()
	if timeoutCalls != 0 {
		t.Fatalf("expected 0 timeout callbacks after completion, got %d", timeoutCalls)
	}
	st, _ = tracker.GetNodeHandshakeStatus("gw-01", 3)
	if st != domain.HealthStatusOnline || !tracker.IsNodeOnline("gw-01", 3) {
		t.Fatalf("late timer regressed status: status=%q online=%v", st, tracker.IsNodeOnline("gw-01", 3))
	}
}

func TestTracker_HandshakeTimeoutAndFailClosedLate(t *testing.T) {
	sched := &fakeScheduler{}
	tracker := NewTracker(WithAfterFunc(sched.afterFunc))
	attemptTS := time.Date(2026, 12, 4, 12, 10, 0, 42000, time.UTC)

	var timedOut []string
	var timedOutTS time.Time
	tracker.StartHandshake("gw-01", 4, 30*time.Second, attemptTS, func(gw string, nodeID int, ts time.Time) {
		timedOut = append(timedOut, gw)
		timedOutTS = ts
	})

	sched.at(0).fire()
	if len(timedOut) != 1 || timedOut[0] != "gw-01" {
		t.Fatalf("expected timeout callback for gw-01, got %v", timedOut)
	}
	if !timedOutTS.Equal(attemptTS) {
		t.Fatalf("expected timeout attemptUpdatedAt %v, got %v", attemptTS, timedOutTS)
	}

	st, ok := tracker.GetNodeHandshakeStatus("gw-01", 4)
	if !ok || st != domain.HealthStatusHandshakeFail {
		t.Fatalf("expected (HANDSHAKE_FAIL, true), got (%q, %v)", st, ok)
	}
	if tracker.IsNodeOnline("gw-01", 4) {
		t.Fatalf("expected node 4 offline after timeout")
	}

	// Late 0x03 after timeout must fail closed
	if res, ts := tracker.CompleteHandshake("gw-01", 4); res != HandshakeRejectedTimeout || !ts.IsZero() {
		t.Fatalf("expected (HandshakeRejectedTimeout, zero), got (%v, %v)", res, ts)
	}
	st, _ = tracker.GetNodeHandshakeStatus("gw-01", 4)
	if st != domain.HealthStatusHandshakeFail || tracker.IsNodeOnline("gw-01", 4) {
		t.Fatalf("late 0x03 mutated HANDSHAKE_FAIL: status=%q online=%v", st, tracker.IsNodeOnline("gw-01", 4))
	}
}

func TestTracker_HandshakeWrongGatewayAndInvalid(t *testing.T) {
	sched := &fakeScheduler{}
	tracker := NewTracker(WithAfterFunc(sched.afterFunc))

	tracker.StartHandshake("gw-01", 5, 30*time.Second, time.Now().UTC(), nil)

	if res, _ := tracker.CompleteHandshake("gw-02", 5); res != HandshakeRejectedNotWaiting {
		t.Fatalf("expected HandshakeRejectedNotWaiting for wrong gateway, got %v", res)
	}
	st, _ := tracker.GetNodeHandshakeStatus("gw-01", 5)
	if st != domain.HealthStatusWaiting {
		t.Fatalf("wrong gateway mutated gw-01 status to %q", st)
	}

	if res, _ := tracker.CompleteHandshake("gw-01", 0); res != HandshakeInvalid {
		t.Fatalf("expected HandshakeInvalid for node_id 0, got %v", res)
	}
	if res, _ := tracker.CompleteHandshake("gw-01", 255); res != HandshakeInvalid {
		t.Fatalf("expected HandshakeInvalid for node_id 255, got %v", res)
	}
	if res, _ := tracker.CompleteHandshake("", 5); res != HandshakeInvalid {
		t.Fatalf("expected HandshakeInvalid for empty gateway, got %v", res)
	}
}

func TestTracker_HandshakeReapproveAndCancel(t *testing.T) {
	sched := &fakeScheduler{}
	tracker := NewTracker(WithAfterFunc(sched.afterFunc))
	t1 := time.Date(2026, 12, 4, 12, 0, 0, 1000, time.UTC)
	t2 := time.Date(2026, 12, 4, 12, 0, 0, 2000, time.UTC)

	var timeoutCount int
	tracker.StartHandshake("gw-01", 6, 30*time.Second, t1, func(string, int, time.Time) { timeoutCount++ })
	tracker.StartHandshake("gw-01", 6, 30*time.Second, t2, func(string, int, time.Time) { timeoutCount++ })

	if !sched.at(0).isStopped() {
		t.Fatalf("expected first timer to be stopped on re-approve")
	}
	if sched.at(1).isStopped() {
		t.Fatalf("expected second timer to remain active")
	}

	// Old timer firing raw must be ignored via generation check
	sched.at(0).fireRaw()
	if timeoutCount != 0 {
		t.Fatalf("stale timer fired after re-approve")
	}
	if st, _ := tracker.GetNodeHandshakeStatus("gw-01", 6); st != domain.HealthStatusWaiting {
		t.Fatalf("expected WAITING after stale timer, got %q", st)
	}

	// CancelHandshake stops active timer cleanly
	tracker.CancelHandshake("gw-01", 6)
	if !sched.at(1).isStopped() {
		t.Fatalf("expected active timer to be stopped on CancelHandshake")
	}
	sched.at(1).fireRaw()
	if timeoutCount != 0 {
		t.Fatalf("cancelled timer still triggered timeout callback")
	}
	if _, ok := tracker.GetNodeHandshakeStatus("gw-01", 6); ok {
		t.Fatalf("expected handshake entry removed after CancelHandshake")
	}

	// CancelGatewayHandshakes only cancels matching gateway
	tracker.StartHandshake("gw-01", 8, 30*time.Second, t1, func(string, int, time.Time) { timeoutCount++ })
	tracker.StartHandshake("gw-02", 8, 30*time.Second, t2, func(string, int, time.Time) { timeoutCount++ })
	tracker.CancelGatewayHandshakes("gw-01")
	if !sched.at(2).isStopped() {
		t.Fatalf("expected gw-01 timer stopped")
	}
	if sched.at(3).isStopped() {
		t.Fatalf("expected gw-02 timer untouched")
	}
}

func TestTracker_ApplyNodeBitmap_PreservesWaitingAndHandshakeFail(t *testing.T) {
	sched := &fakeScheduler{}
	tracker := NewTracker(WithAfterFunc(sched.afterFunc))
	ts := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

	tracker.StartHandshake("gw-01", 1, 30*time.Second, ts, nil) // WAITING
	tracker.StartHandshake("gw-01", 2, 30*time.Second, ts, nil)
	sched.at(1).fire() // HANDSHAKE_FAIL
	tracker.StartHandshake("gw-01", 3, 30*time.Second, ts, nil)
	tracker.CompleteHandshake("gw-01", 3) // ONLINE

	// All-zero bitmap reports every node offline; WAITING and HANDSHAKE_FAIL must stay intact
	tracker.ApplyNodeBitmap("gw-01", 8, []byte{0x00})

	if st, ok := tracker.GetNodeHandshakeStatus("gw-01", 1); !ok || st != domain.HealthStatusWaiting {
		t.Fatalf("expected node 1 to remain WAITING, got (%q, %v)", st, ok)
	}
	if st, ok := tracker.GetNodeHandshakeStatus("gw-01", 2); !ok || st != domain.HealthStatusHandshakeFail {
		t.Fatalf("expected node 2 to remain HANDSHAKE_FAIL, got (%q, %v)", st, ok)
	}
	if tracker.IsNodeOnline("gw-01", 3) {
		t.Fatalf("expected node 3 to be offline after zero bitmap")
	}

	// All-one bitmap must not bypass WAITING or HANDSHAKE_FAIL either
	tracker.ApplyNodeBitmap("gw-01", 8, []byte{0xFF})
	if st, _ := tracker.GetNodeHandshakeStatus("gw-01", 1); st != domain.HealthStatusWaiting || tracker.IsNodeOnline("gw-01", 1) {
		t.Fatalf("expected node 1 to remain WAITING and not online")
	}
	if st, _ := tracker.GetNodeHandshakeStatus("gw-01", 2); st != domain.HealthStatusHandshakeFail || tracker.IsNodeOnline("gw-01", 2) {
		t.Fatalf("expected node 2 to remain HANDSHAKE_FAIL and not online")
	}
	if !tracker.IsNodeOnline("gw-01", 3) {
		t.Fatalf("expected node 3 to come back online from bitmap")
	}
}

func TestTracker_MultiGatewayNodeIDIsolation(t *testing.T) {
	sched := &fakeScheduler{}
	tracker := NewTracker(WithAfterFunc(sched.afterFunc))
	t1 := time.Date(2026, 12, 4, 12, 0, 0, 1000, time.UTC)
	t2 := time.Date(2026, 12, 4, 12, 0, 0, 2000, time.UTC)

	// (gw-01, node 1) completes handshake -> ONLINE
	tracker.StartHandshake("gw-01", 1, 30*time.Second, t1, nil)
	if res, _ := tracker.CompleteHandshake("gw-01", 1); res != HandshakeCompleted {
		t.Fatalf("expected gw-01 node 1 completed, got %v", res)
	}
	if !tracker.IsNodeOnline("gw-01", 1) {
		t.Fatalf("expected (gw-01, 1) online")
	}

	// Starting handshake for (gw-02, node 1) MUST NOT clobber (gw-01, node 1) online state
	tracker.StartHandshake("gw-02", 1, 30*time.Second, t2, nil)
	if !tracker.IsNodeOnline("gw-01", 1) {
		t.Fatalf("StartHandshake on (gw-02, 1) clobbered (gw-01, 1) online presence")
	}
	if tracker.IsNodeOnline("gw-02", 1) {
		t.Fatalf("expected (gw-02, 1) offline while WAITING")
	}

	// Timeout on (gw-02, node 1) MUST NOT clobber (gw-01, node 1)
	sched.at(1).fire()
	if !tracker.IsNodeOnline("gw-01", 1) {
		t.Fatalf("timeout on (gw-02, 1) clobbered (gw-01, 1) online presence")
	}
	if st, _ := tracker.GetNodeHandshakeStatus("gw-02", 1); st != domain.HealthStatusHandshakeFail {
		t.Fatalf("expected (gw-02, 1) HANDSHAKE_FAIL, got %q", st)
	}

	// All-zero bitmap on gw-02 MUST NOT mark (gw-01, 1) offline
	tracker.ApplyNodeBitmap("gw-02", 8, []byte{0x00})
	if !tracker.IsNodeOnline("gw-01", 1) {
		t.Fatalf("gw-02 zero bitmap clobbered (gw-01, 1)")
	}

	// All-one bitmap on gw-02 marks (gw-02, 2) online without affecting (gw-01, 2)
	tracker.ApplyNodeBitmap("gw-02", 8, []byte{0x02})
	if !tracker.IsNodeOnline("gw-02", 2) || tracker.IsNodeOnline("gw-01", 2) {
		t.Fatalf("gw-02 bitmap leaked into gw-01")
	}

	// ClearGatewayNodes("gw-02") clears gw-02 nodes while keeping gw-01 nodes intact
	tracker.ClearGatewayNodes("gw-02")
	if tracker.IsNodeOnline("gw-02", 2) {
		t.Fatalf("expected (gw-02, 2) cleared after ClearGatewayNodes")
	}
	if !tracker.IsNodeOnline("gw-01", 1) {
		t.Fatalf("ClearGatewayNodes(gw-02) clobbered (gw-01, 1)")
	}
}

func TestTracker_CancelAllHandshakes(t *testing.T) {
	// Nil receiver is safe
	var nilTracker *Tracker
	nilTracker.CancelAllHandshakes()

	sched := &fakeScheduler{}
	tracker := NewTracker(WithAfterFunc(sched.afterFunc))
	ts := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

	var timeoutCalls int
	tracker.StartHandshake("gw-01", 1, 30*time.Second, ts, func(string, int, time.Time) { timeoutCalls++ })
	tracker.StartHandshake("gw-01", 2, 30*time.Second, ts, func(string, int, time.Time) { timeoutCalls++ })
	tracker.StartHandshake("gw-02", 1, 30*time.Second, ts, func(string, int, time.Time) { timeoutCalls++ })

	tracker.CancelAllHandshakes()
	// Idempotent second call
	tracker.CancelAllHandshakes()

	for i := 0; i < sched.count(); i++ {
		if !sched.at(i).isStopped() {
			t.Fatalf("expected timer %d to be stopped after CancelAllHandshakes", i)
		}
		// Simulate in-flight callback racing with shutdown
		sched.at(i).fireRaw()
	}

	if timeoutCalls != 0 {
		t.Fatalf("expected 0 timeout callbacks after CancelAllHandshakes, got %d", timeoutCalls)
	}
	if _, ok := tracker.GetNodeHandshakeStatus("gw-01", 1); ok {
		t.Fatalf("expected gw-01 node 1 handshake entry removed")
	}
	if _, ok := tracker.GetNodeHandshakeStatus("gw-02", 1); ok {
		t.Fatalf("expected gw-02 node 1 handshake entry removed")
	}
}

func TestTracker_StartHandshake_RejectsStaleOutOfOrderAttempt(t *testing.T) {
	t1 := time.Date(2026, 12, 4, 12, 0, 0, 1000, time.UTC)
	t2 := time.Date(2026, 12, 4, 12, 0, 0, 2000, time.UTC)

	t.Run("StartHandshake(T2) then stale StartHandshake(T1) ignores T1 and preserves T2", func(t *testing.T) {
		sched := &fakeScheduler{}
		tracker := NewTracker(WithAfterFunc(sched.afterFunc))

		var t2TimeoutCalls, t1TimeoutCalls int
		tracker.StartHandshake("gw-01", 4, 30*time.Second, t2, func(string, int, time.Time) { t2TimeoutCalls++ })
		tracker.StartHandshake("gw-01", 4, 30*time.Second, t1, func(string, int, time.Time) { t1TimeoutCalls++ })

		if sched.count() != 1 {
			t.Fatalf("expected stale StartHandshake(T1) not to schedule a new timer; got count=%d", sched.count())
		}
		if sched.at(0).isStopped() {
			t.Fatalf("expected T2 timer to remain active after stale StartHandshake(T1)")
		}

		res, gotTS := tracker.CompleteHandshake("gw-01", 4)
		if res != HandshakeCompleted {
			t.Fatalf("expected HandshakeCompleted, got %v", res)
		}
		if !gotTS.Equal(t2) {
			t.Fatalf("expected CompleteHandshake to preserve T2=%v, got %v", t2, gotTS)
		}
		if t1TimeoutCalls != 0 || t2TimeoutCalls != 0 {
			t.Fatalf("expected 0 timeout callbacks, got t1=%d t2=%d", t1TimeoutCalls, t2TimeoutCalls)
		}
	})

	t.Run("StartHandshake(T2) -> CompleteHandshake -> stale StartHandshake(T1) preserves ONLINE", func(t *testing.T) {
		sched := &fakeScheduler{}
		tracker := NewTracker(WithAfterFunc(sched.afterFunc))

		tracker.StartHandshake("gw-01", 5, 30*time.Second, t2, nil)
		res, gotTS := tracker.CompleteHandshake("gw-01", 5)
		if res != HandshakeCompleted || !gotTS.Equal(t2) {
			t.Fatalf("expected (HandshakeCompleted, %v), got (%v, %v)", t2, res, gotTS)
		}

		// Late/stale StartHandshake(T1) must NOT regress ONLINE back to WAITING.
		tracker.StartHandshake("gw-01", 5, 30*time.Second, t1, nil)

		if sched.count() != 1 {
			t.Fatalf("expected stale StartHandshake(T1) not to schedule a new timer; got count=%d", sched.count())
		}
		st, ok := tracker.GetNodeHandshakeStatus("gw-01", 5)
		if !ok || st != domain.HealthStatusOnline {
			t.Fatalf("expected status ONLINE after stale StartHandshake(T1), got (%q, %v)", st, ok)
		}
		if !tracker.IsNodeOnline("gw-01", 5) {
			t.Fatalf("expected node 5 to remain online after stale StartHandshake(T1)")
		}
	})

	t.Run("StartHandshake(T1) then newer StartHandshake(T2) supersedes T1 and cancels T1 timer", func(t *testing.T) {
		sched := &fakeScheduler{}
		tracker := NewTracker(WithAfterFunc(sched.afterFunc))

		var t1TimeoutCalls int
		tracker.StartHandshake("gw-01", 6, 30*time.Second, t1, func(string, int, time.Time) { t1TimeoutCalls++ })
		tracker.StartHandshake("gw-01", 6, 30*time.Second, t2, nil)

		if sched.count() != 2 {
			t.Fatalf("expected 2 scheduled timers for T1 then T2, got %d", sched.count())
		}
		if !sched.at(0).isStopped() {
			t.Fatalf("expected T1 timer to be stopped when superseded by T2")
		}
		if sched.at(1).isStopped() {
			t.Fatalf("expected T2 timer to remain active")
		}

		// Raw stale T1 timer firing must be ignored.
		sched.at(0).fireRaw()
		if t1TimeoutCalls != 0 {
			t.Fatalf("expected 0 T1 timeout callbacks after T2 superseded it, got %d", t1TimeoutCalls)
		}

		res, gotTS := tracker.CompleteHandshake("gw-01", 6)
		if res != HandshakeCompleted || !gotTS.Equal(t2) {
			t.Fatalf("expected (HandshakeCompleted, %v), got (%v, %v)", t2, res, gotTS)
		}
	})
}

func TestTracker_CancelAllHandshakes_DrainsInFlightTimeoutCallback(t *testing.T) {
	sched := &fakeScheduler{}
	tracker := NewTracker(WithAfterFunc(sched.afterFunc))
	ts := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)

	cbEntered := make(chan struct{})
	releaseCB := make(chan struct{})
	cbFinished := make(chan struct{})

	tracker.StartHandshake("gw-01", 9, 30*time.Second, ts, func(gw string, nodeID int, attemptAt time.Time) {
		close(cbEntered)
		<-releaseCB
		// Calling read methods on Tracker inside onTimeout while CancelAllHandshakes waits must not deadlock.
		_, _ = tracker.GetNodeHandshakeStatus(gw, nodeID)
		_ = tracker.IsNodeOnline(gw, nodeID)
		close(cbFinished)
	})

	go sched.at(0).fire()

	select {
	case <-cbEntered:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for onTimeout callback to start")
	}

	cancelDone := make(chan struct{})
	go func() {
		tracker.CancelAllHandshakes()
		close(cancelDone)
	}()

	// CancelAllHandshakes MUST block until the in-flight onTimeout callback completes.
	select {
	case <-cancelDone:
		t.Fatal("CancelAllHandshakes returned before in-flight onTimeout callback finished")
	case <-time.After(50 * time.Millisecond):
	}

	close(releaseCB)

	select {
	case <-cbFinished:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for onTimeout callback to finish")
	}
	select {
	case <-cancelDone:
	case <-time.After(2 * time.Second):
		t.Fatal("CancelAllHandshakes did not return after onTimeout callback finished")
	}

	// Idempotent subsequent call must return immediately.
	tracker.CancelAllHandshakes()
}

func TestTracker_StartHandshake_NoOpAfterCancelAllHandshakes(t *testing.T) {
	sched := &fakeScheduler{}
	tracker := NewTracker(WithAfterFunc(sched.afterFunc))
	ts := time.Date(2026, 12, 5, 4, 30, 0, 0, time.UTC)

	tracker.CancelAllHandshakes()

	var timeoutCalls int
	tracker.StartHandshake("gw-01", 10, 30*time.Second, ts, func(string, int, time.Time) {
		timeoutCalls++
	})

	if sched.count() != 0 {
		t.Fatalf("expected 0 timers scheduled after CancelAllHandshakes, got %d", sched.count())
	}
	if st, ok := tracker.GetNodeHandshakeStatus("gw-01", 10); ok {
		t.Fatalf("expected no handshake entry after CancelAllHandshakes, got (%q, true)", st)
	}
	if timeoutCalls != 0 {
		t.Fatalf("expected 0 timeout callbacks after CancelAllHandshakes, got %d", timeoutCalls)
	}
}

func TestTracker_StartHandshake_RacesWithCancelAllHandshakes(t *testing.T) {
	t.Run("StartHandshake blocked in afterFn while CancelAllHandshakes runs stops late timer cleanly", func(t *testing.T) {
		afterEntered := make(chan struct{})
		releaseAfter := make(chan struct{})
		var (
			timerMu   sync.Mutex
			lateTimer *fakeHandshakeTimer
		)

		tracker := NewTracker(WithAfterFunc(func(d time.Duration, f func()) HandshakeTimer {
			close(afterEntered)
			<-releaseAfter
			ft := &fakeHandshakeTimer{delay: d, fn: f}
			timerMu.Lock()
			lateTimer = ft
			timerMu.Unlock()
			return ft
		}))

		ts := time.Date(2026, 12, 5, 4, 31, 0, 0, time.UTC)
		var timeoutCalls atomic.Int64
		startDone := make(chan struct{})
		go func() {
			tracker.StartHandshake("gw-01", 11, 30*time.Second, ts, func(string, int, time.Time) {
				timeoutCalls.Add(1)
			})
			close(startDone)
		}()

		select {
		case <-afterEntered:
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for StartHandshake to enter afterFn")
		}

		// Shutdown runs while StartHandshake is between its two lock acquisitions.
		tracker.CancelAllHandshakes()

		close(releaseAfter)
		select {
		case <-startDone:
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for StartHandshake to finish")
		}

		timerMu.Lock()
		ft := lateTimer
		timerMu.Unlock()
		if ft == nil {
			t.Fatal("expected afterFn to create a timer")
		}
		if !ft.isStopped() {
			t.Fatal("expected late timer returned after CancelAllHandshakes to be stopped")
		}
		if st, ok := tracker.GetNodeHandshakeStatus("gw-01", 11); ok {
			t.Fatalf("expected zero active handshakes for (gw-01, 11), got (%q, true)", st)
		}

		tracker.mu.RLock()
		activeCount := len(tracker.handshakes)
		tracker.mu.RUnlock()
		if activeCount != 0 {
			t.Fatalf("expected 0 active handshakes after CancelAllHandshakes, got %d", activeCount)
		}

		// Even if the late timer callback fires raw after CancelAllHandshakes, it must be a safe no-op.
		ft.fireRaw()
		if got := timeoutCalls.Load(); got != 0 {
			t.Fatalf("expected 0 timeout callbacks from late timer, got %d", got)
		}
	})

	t.Run("concurrent StartHandshake and CancelAllHandshakes have no WaitGroup race and leave zero handshakes", func(t *testing.T) {
		for iter := 0; iter < 5; iter++ {
			tracker := NewTracker()
			ts := time.Date(2026, 12, 5, 4, 32, 0, 0, time.UTC)

			var (
				wg       sync.WaitGroup
				fired    atomic.Int64
				startAll = make(chan struct{})
			)

			const workers = 16
			for i := 1; i <= workers; i++ {
				nodeID := i
				wg.Add(1)
				go func() {
					defer wg.Done()
					<-startAll
					for j := 0; j < 10; j++ {
						tracker.StartHandshake("gw-01", nodeID, time.Millisecond, ts.Add(time.Duration(j)*time.Microsecond), func(string, int, time.Time) {
							fired.Add(1)
						})
					}
				}()
			}

			cancelDone := make(chan struct{})
			go func() {
				<-startAll
				time.Sleep(time.Millisecond)
				tracker.CancelAllHandshakes()
				close(cancelDone)
			}()

			close(startAll)
			wg.Wait()
			<-cancelDone

			// No new callbacks may fire after CancelAllHandshakes returned.
			countAtCancel := fired.Load()
			time.Sleep(5 * time.Millisecond)
			if got := fired.Load(); got != countAtCancel {
				t.Fatalf("iter %d: timeout callback fired after CancelAllHandshakes returned: before=%d after=%d", iter, countAtCancel, got)
			}

			tracker.mu.RLock()
			activeCount := len(tracker.handshakes)
			tracker.mu.RUnlock()
			if activeCount != 0 {
				t.Fatalf("iter %d: expected 0 active handshakes after CancelAllHandshakes, got %d", iter, activeCount)
			}
		}
	})
}
