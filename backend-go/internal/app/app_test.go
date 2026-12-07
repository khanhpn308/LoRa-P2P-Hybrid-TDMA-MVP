package app_test

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/app"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/auth"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/config"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/presence"
)

func TestApp_New_InMemoryDefaults(t *testing.T) {
	cfg := config.LoadFromEnv(func(key string) string {
		if key == "PORT" {
			return "0" // pick random port
		}
		return ""
	})

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize App: %v", err)
	}

	if application == nil {
		t.Fatal("expected non-nil application")
	}

	if application.Config() != cfg {
		t.Errorf("expected application config to match")
	}

	if application.Server() == nil {
		t.Errorf("expected non-nil http.Server")
	}

	if application.Hub() == nil {
		t.Errorf("expected non-nil Hub")
	}

	if application.StatusSub() != nil {
		t.Errorf("expected nil StatusSub in default in-memory mode")
	}

	if application.DB() != nil {
		t.Errorf("expected nil DB in default in-memory mode")
	}

	// Verify health check route is served via the configured server handler
	srv := application.Server()
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	srv.Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("expected 200 for /healthz, got %d", rec.Code)
	}
}

func TestApp_Run_GracefulShutdown(t *testing.T) {
	cfg := config.LoadFromEnv(func(key string) string {
		if key == "PORT" {
			return "0"
		}
		return ""
	})
	cfg.ShutdownTimeout = 500 * time.Millisecond

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize app: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())

	errCh := make(chan error, 1)
	go func() {
		errCh <- application.Run(ctx)
	}()

	// Allow server goroutine to start
	time.Sleep(50 * time.Millisecond)

	// Trigger graceful shutdown
	cancel()

	select {
	case err := <-errCh:
		if err != nil {
			t.Errorf("expected clean shutdown, got error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("application.Run did not terminate within timeout")
	}
}

func TestApp_New_NoPrematureDNSOrSubscriber(t *testing.T) {
	dnsCalled := false
	dnsLookup := func(host string) ([]string, error) {
		dnsCalled = true
		return []string{"192.168.1.50"}, nil
	}

	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "MQTT_HOST":
			return "mqtt-dev"
		default:
			return ""
		}
	}, dnsLookup)

	// In in-memory mode (empty DATABASE_URL), statusStore is nil.
	// app.New MUST NOT resolve MQTT host via DNS or instantiate/start statusSub.
	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize app: %v", err)
	}

	if dnsCalled {
		t.Errorf("app.New MUST NOT trigger DNS lookup when statusStore is nil")
	}
	if application.StatusSub() != nil {
		t.Errorf("expected nil statusSub when statusStore is nil, got %v", application.StatusSub())
	}
}

func closedLocalPort(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to allocate ephemeral port: %v", err)
	}
	port := fmt.Sprintf("%d", l.Addr().(*net.TCPAddr).Port)
	_ = l.Close()
	return port
}

func TestApp_New_PersistentMode_SubscriberInitialized(t *testing.T) {
	dnsCalled := false
	dnsLookup := func(host string) ([]string, error) {
		dnsCalled = true
		return []string{"192.168.1.50"}, nil
	}
	dbPort := closedLocalPort(t)

	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "DATABASE_URL":
			return fmt.Sprintf("postgres://user:pass@127.0.0.1:%s/testdb?sslmode=disable&connect_timeout=1", dbPort)
		case "MQTT_HOST":
			return "mqtt-dev"
		default:
			return ""
		}
	}, dnsLookup)

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize app in persistent mode: %v", err)
	}

	if application.DB() == nil {
		t.Fatal("expected non-nil DB in persistent mode")
	}
	if application.StatusSub() == nil {
		t.Fatal("expected non-nil StatusSub in persistent mode")
	}
	if application.Subscriber() == nil {
		t.Fatal("expected non-nil Subscriber lifecycle instance in persistent mode")
	}
	if !dnsCalled {
		t.Errorf("app.New in persistent mode MUST resolve MQTT broker URI via DNS fallback")
	}
}

func TestApp_Run_PersistentMode_RealSubscriberLifecycle(t *testing.T) {
	dbPort := closedLocalPort(t)
	mqttPort := closedLocalPort(t)
	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "DATABASE_URL":
			return fmt.Sprintf("postgres://user:pass@127.0.0.1:%s/testdb?sslmode=disable&connect_timeout=1", dbPort)
		case "MQTT_HOST":
			return "127.0.0.1"
		case "MQTT_PORT":
			return mqttPort
		default:
			return ""
		}
	})
	cfg.ShutdownTimeout = 500 * time.Millisecond

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize app: %v", err)
	}

	if application.StatusSub() == nil {
		t.Fatal("expected non-nil StatusSub in persistent mode")
	}

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		errCh <- application.Run(ctx)
	}()

	time.Sleep(50 * time.Millisecond)
	cancel()

	select {
	case err := <-errCh:
		if err != nil {
			t.Errorf("expected clean shutdown, got error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("application.Run did not terminate within timeout")
	}
}

type recordingSubscriber struct {
	mu           sync.Mutex
	events       []string
	startCalled  bool
	stopCalled   bool
	startErr     error
	onStartBlock chan struct{}
	startOnce    sync.Once
	stopOnce     sync.Once
	startedCh    chan struct{}
	stoppedCh    chan struct{}
}

func (r *recordingSubscriber) Start(ctx context.Context) error {
	r.mu.Lock()
	r.startCalled = true
	r.events = append(r.events, "subscriber_start")
	blockCh := r.onStartBlock
	err := r.startErr
	r.mu.Unlock()

	if r.startedCh != nil {
		r.startOnce.Do(func() { close(r.startedCh) })
	}
	if blockCh != nil {
		<-blockCh
	}
	return err
}

func (r *recordingSubscriber) Stop() {
	r.mu.Lock()
	r.stopCalled = true
	r.events = append(r.events, "subscriber_stop")
	r.mu.Unlock()

	if r.stoppedCh != nil {
		r.stopOnce.Do(func() { close(r.stoppedCh) })
	}
}

func (r *recordingSubscriber) getEvents() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	copied := make([]string, len(r.events))
	copy(copied, r.events)
	return copied
}

func TestApp_Run_DeterministicLifecycleOrdering(t *testing.T) {
	cfg := config.LoadFromEnv(func(key string) string {
		if key == "PORT" {
			return "0"
		}
		return ""
	})
	cfg.ShutdownTimeout = 500 * time.Millisecond

	recSub := &recordingSubscriber{}

	application, err := app.New(cfg, app.WithSubscriber(recSub))
	if err != nil {
		t.Fatalf("failed to initialize app: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		errCh <- application.Run(ctx)
	}()

	// Wait for subscriber to start and server to respond
	time.Sleep(50 * time.Millisecond)

	recSub.mu.Lock()
	started := recSub.startCalled
	recSub.mu.Unlock()
	if !started {
		t.Fatal("expected subscriber.Start to be invoked during startup")
	}

	// Trigger graceful shutdown
	cancel()

	select {
	case err := <-errCh:
		if err != nil {
			t.Errorf("expected clean shutdown, got error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("application.Run did not terminate within timeout")
	}

	recSub.mu.Lock()
	stopped := recSub.stopCalled
	recSub.mu.Unlock()
	if !stopped {
		t.Fatal("expected subscriber.Stop to be invoked during shutdown")
	}

	events := recSub.getEvents()
	if len(events) != 2 || events[0] != "subscriber_start" || events[1] != "subscriber_stop" {
		t.Errorf("unexpected subscriber event order: %v", events)
	}
}

func TestApp_Run_FatalServerError(t *testing.T) {
	// Pre-bind a TCP port to trigger a listen conflict
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to bind port: %v", err)
	}
	defer l.Close()

	port := fmt.Sprintf("%d", l.Addr().(*net.TCPAddr).Port)

	cfg := config.LoadFromEnv(func(key string) string {
		if key == "PORT" {
			return port
		}
		return ""
	})

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize app: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	err = application.Run(ctx)
	if err == nil {
		t.Fatal("expected server error due to address conflict, got nil")
	}
	if !strings.Contains(err.Error(), "server error:") {
		t.Errorf("expected wrapped 'server error:', got %v", err)
	}
}

func TestApp_New_PersistentMode_FailsClosedOnUnresolvedMQTTHost(t *testing.T) {
	dnsLookup := func(host string) ([]string, error) {
		return nil, errors.New("dns unavailable")
	}
	dbPort := closedLocalPort(t)

	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "DATABASE_URL":
			return fmt.Sprintf("postgres://user:pass@127.0.0.1:%s/testdb?sslmode=disable&connect_timeout=1", dbPort)
		case "MQTT_HOST":
			return "mqtt-dev"
		default:
			return ""
		}
	}, dnsLookup)

	application, err := app.New(cfg)
	if !errors.Is(err, config.ErrUnresolvedMQTTHost) {
		t.Fatalf("expected ErrUnresolvedMQTTHost, got (%v, %v)", application, err)
	}
}

func TestApp_New_PersistentMode_FailsClosedOnMissingTLSCerts(t *testing.T) {
	dbPort := closedLocalPort(t)
	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "DATABASE_URL":
			return fmt.Sprintf("postgres://user:pass@127.0.0.1:%s/testdb?sslmode=disable&connect_timeout=1", dbPort)
		case "MQTT_HOST":
			return "mqtt-tls"
		case "MQTT_TLS_ENABLED":
			return "true"
		case "MQTT_TLS_CA_FILE":
			return filepath.Join(t.TempDir(), "nonexistent-ca.crt")
		default:
			return ""
		}
	})

	application, err := app.New(cfg)
	if !errors.Is(err, config.ErrInvalidMQTTConfig) {
		t.Fatalf("expected ErrInvalidMQTTConfig, got (%v, %v)", application, err)
	}
}

func TestApp_New_PersistentMode_TLSValidCerts_Succeeds(t *testing.T) {
	dir := t.TempDir()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate ca key: %v", err)
	}
	caSerial, _ := rand.Int(rand.Reader, big.NewInt(1<<62))
	caTmpl := &x509.Certificate{
		SerialNumber:          caSerial,
		Subject:               pkix.Name{CommonName: "test-ca"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatalf("create ca cert: %v", err)
	}
	caPath := filepath.Join(dir, "ca.crt")
	if err := os.WriteFile(caPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}), 0o600); err != nil {
		t.Fatalf("write ca cert: %v", err)
	}

	dbPort := closedLocalPort(t)
	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "DATABASE_URL":
			return fmt.Sprintf("postgres://user:pass@127.0.0.1:%s/testdb?sslmode=disable&connect_timeout=1", dbPort)
		case "MQTT_HOST":
			return "mqtt-tls"
		case "MQTT_TLS_ENABLED":
			return "true"
		case "MQTT_TLS_CA_FILE":
			return caPath
		default:
			return ""
		}
	})

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("expected app.New to succeed with valid TLS CA cert, got %v", err)
	}
	if application.DB() != nil {
		_ = application.DB().Close()
	}
	uri, err := cfg.ResolveMQTTBrokerURI()
	if err != nil || uri != "tls://mqtt-tls:8883" {
		t.Errorf("expected tls://mqtt-tls:8883, got (%q, %v)", uri, err)
	}
}

func TestApp_New_ProductionFailFastSecretValidation(t *testing.T) {
	weakJWT := "short-secret-value-not-leaked"
	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "APP_ENV":
			return "production"
		case "JWT_SECRET_KEY":
			return weakJWT
		default:
			return ""
		}
	})

	application, err := app.New(cfg)
	if err == nil {
		t.Fatal("expected app.New to fail fast on invalid production secrets, got nil")
	}
	if application != nil {
		t.Errorf("expected nil application on config validation failure")
	}
	if !strings.Contains(err.Error(), "invalid configuration:") {
		t.Errorf("expected wrapped 'invalid configuration:' error, got %v", err)
	}
	if strings.Contains(err.Error(), weakJWT) {
		t.Errorf("app.New error leaked weak JWT secret: %v", err)
	}

	validCfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "APP_ENV":
			return "production"
		case "JWT_SECRET_KEY":
			return "prod-super-secure-jwt-secret-key-at-least-32-bytes!"
		case "DEVICE_PROVISION_MASTER_KEY":
			return "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
		default:
			return ""
		}
	})
	validApp, err := app.New(validCfg)
	if err != nil {
		t.Fatalf("expected app.New to succeed with valid production secrets, got %v", err)
	}
	if validApp == nil {
		t.Fatal("expected non-nil application")
	}
}

type fakeAppHandshakeTimer struct {
	mu      sync.Mutex
	stopped bool
	fn      func()
}

func (f *fakeAppHandshakeTimer) Stop() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	was := !f.stopped
	f.stopped = true
	return was
}

func (f *fakeAppHandshakeTimer) isStopped() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stopped
}

func (f *fakeAppHandshakeTimer) fireRaw() {
	if f.fn != nil {
		f.fn()
	}
}

func TestApp_Run_CancelsHandshakeTimersOnShutdown(t *testing.T) {
	cfg := config.LoadFromEnv(func(key string) string {
		if key == "PORT" {
			return "0"
		}
		return ""
	})
	cfg.ShutdownTimeout = 500 * time.Millisecond

	var mu sync.Mutex
	var timers []*fakeAppHandshakeTimer
	tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
		tm := &fakeAppHandshakeTimer{fn: f}
		mu.Lock()
		timers = append(timers, tm)
		mu.Unlock()
		return tm
	}))

	application, err := app.New(cfg, app.WithPresenceTracker(tracker))
	if err != nil {
		t.Fatalf("failed to initialize app: %v", err)
	}
	if application.PresenceTracker() != tracker {
		t.Fatalf("expected application.PresenceTracker() to return injected tracker")
	}

	var timeoutCalls int
	var cbMu sync.Mutex
	ts := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	tracker.StartHandshake("gw-01", 1, 30*time.Second, ts, func(string, int, time.Time) {
		cbMu.Lock()
		timeoutCalls++
		cbMu.Unlock()
	})
	tracker.StartHandshake("gw-02", 2, 30*time.Second, ts, func(string, int, time.Time) {
		cbMu.Lock()
		timeoutCalls++
		cbMu.Unlock()
	})

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		errCh <- application.Run(ctx)
	}()

	time.Sleep(50 * time.Millisecond)
	cancel()

	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("expected clean shutdown, got error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("application.Run did not terminate within timeout")
	}

	mu.Lock()
	gotTimers := append([]*fakeAppHandshakeTimer(nil), timers...)
	mu.Unlock()
	if len(gotTimers) != 2 {
		t.Fatalf("expected 2 scheduled timers, got %d", len(gotTimers))
	}
	for i, tm := range gotTimers {
		if !tm.isStopped() {
			t.Fatalf("expected timer %d to be stopped on graceful shutdown", i)
		}
		tm.fireRaw()
	}

	cbMu.Lock()
	calls := timeoutCalls
	cbMu.Unlock()
	if calls != 0 {
		t.Fatalf("expected 0 timeout callbacks firing after shutdown, got %d", calls)
	}
}

func TestApp_Run_DrainsInFlightHandshakeTimeoutBeforeClosingDB(t *testing.T) {
	dbPort := closedLocalPort(t)
	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "DATABASE_URL":
			return fmt.Sprintf("postgres://user:pass@127.0.0.1:%s/testdb?sslmode=disable&connect_timeout=1", dbPort)
		case "MQTT_HOST":
			return "127.0.0.1"
		default:
			return ""
		}
	})
	cfg.ShutdownTimeout = 500 * time.Millisecond

	var mu sync.Mutex
	var timers []*fakeAppHandshakeTimer
	tracker := presence.NewTracker(presence.WithAfterFunc(func(d time.Duration, f func()) presence.HandshakeTimer {
		tm := &fakeAppHandshakeTimer{fn: f}
		mu.Lock()
		timers = append(timers, tm)
		mu.Unlock()
		return tm
	}))

	recSub := &recordingSubscriber{
		startedCh: make(chan struct{}),
		stoppedCh: make(chan struct{}),
	}

	application, err := app.New(cfg, app.WithPresenceTracker(tracker), app.WithSubscriber(recSub))
	if err != nil {
		t.Fatalf("failed to initialize app: %v", err)
	}
	if application.DB() == nil {
		t.Fatal("expected non-nil DB in persistent mode")
	}

	cbEntered := make(chan struct{})
	releaseCB := make(chan struct{})
	cbDone := make(chan struct{})
	var dbClosedDuringCB bool

	ts := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	tracker.StartHandshake("gw-01", 1, 30*time.Second, ts, func(string, int, time.Time) {
		close(cbEntered)
		<-releaseCB
		// Verify DB pool is still open until this in-flight callback returns.
		checkCtx, checkCancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
		defer checkCancel()
		if conn, connErr := application.DB().Conn(checkCtx); connErr == nil {
			_ = conn.Close()
		} else if strings.Contains(connErr.Error(), "database is closed") {
			dbClosedDuringCB = true
		}
		close(cbDone)
	})

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		errCh <- application.Run(ctx)
	}()

	select {
	case <-recSub.startedCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for subscriber to start")
	}

	mu.Lock()
	if len(timers) != 1 {
		mu.Unlock()
		t.Fatalf("expected 1 scheduled timer, got %d", len(timers))
	}
	tm := timers[0]
	mu.Unlock()

	go tm.fireRaw()

	select {
	case <-cbEntered:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for in-flight onTimeout callback to enter")
	}

	// Trigger graceful shutdown while onTimeout is actively running.
	cancel()

	select {
	case <-recSub.stoppedCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for shutdown to stop subscriber")
	}

	// App.Run must block in CancelAllHandshakes() and MUST NOT close DB while onTimeout is in-flight.
	select {
	case runErr := <-errCh:
		t.Fatalf("App.Run returned before in-flight onTimeout drained: err=%v", runErr)
	case <-time.After(50 * time.Millisecond):
	}
	checkCtx, checkCancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	if conn, connErr := application.DB().Conn(checkCtx); connErr == nil {
		_ = conn.Close()
	} else if strings.Contains(connErr.Error(), "database is closed") {
		checkCancel()
		t.Fatal("expected DB to remain open while in-flight onTimeout callback is blocked")
	}
	checkCancel()

	// Unblock callback; shutdown should now drain cleanly and close DB afterwards.
	close(releaseCB)

	select {
	case <-cbDone:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for in-flight onTimeout callback to finish")
	}
	select {
	case runErr := <-errCh:
		if runErr != nil {
			t.Fatalf("expected clean shutdown after callback drained, got error: %v", runErr)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("App.Run did not terminate after in-flight onTimeout completed")
	}

	if dbClosedDuringCB {
		t.Fatal("DB was closed before in-flight onTimeout callback finished")
	}
	if pingErr := application.DB().PingContext(context.Background()); pingErr == nil || !strings.Contains(pingErr.Error(), "database is closed") {
		t.Fatalf("expected DB to be closed after App.Run returned, got %v", pingErr)
	}
}

func TestApp_New_WiresAdminTestModeRoutesWithAuth(t *testing.T) {
	jwtSecret := "app-test-mode-jwt-secret-minimum-32-bytes!!"
	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "JWT_SECRET_KEY":
			return jwtSecret
		default:
			return ""
		}
	})

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize app: %v", err)
	}

	jwtSvc, err := auth.NewJWTService([]byte(jwtSecret))
	if err != nil {
		t.Fatalf("create jwt service: %v", err)
	}
	adminTok, err := jwtSvc.GenerateToken(&auth.User{ID: "u1", Username: "admin", Role: auth.RoleAdmin}, time.Hour)
	if err != nil {
		t.Fatalf("generate admin token: %v", err)
	}
	operatorTok, err := jwtSvc.GenerateToken(&auth.User{ID: "u2", Username: "operator01", Role: auth.RoleOperator}, time.Hour)
	if err != nil {
		t.Fatalf("generate operator token: %v", err)
	}
	viewerTok, err := jwtSvc.GenerateToken(&auth.User{ID: "u3", Username: "viewer01", Role: auth.RoleViewer}, time.Hour)
	if err != nil {
		t.Fatalf("generate viewer token: %v", err)
	}

	handler := application.Server().Handler

	// Unauthenticated -> 401
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/v1/admin/test-mode/status", nil)
	recUnauth := httptest.NewRecorder()
	handler.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without JWT, got %d", recUnauth.Code)
	}

	// OPERATOR & VIEWER -> 403
	for _, tok := range []string{operatorTok, viewerTok} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/test-mode/status", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for non-admin, got %d", rec.Code)
		}
	}

	// ADMIN status -> 200 IDLE
	reqStatus := httptest.NewRequest(http.MethodGet, "/api/v1/admin/test-mode/status", nil)
	reqStatus.Header.Set("Authorization", "Bearer "+adminTok)
	recStatus := httptest.NewRecorder()
	handler.ServeHTTP(recStatus, reqStatus)
	if recStatus.Code != http.StatusOK {
		t.Fatalf("expected 200 for ADMIN status, got %d (%s)", recStatus.Code, recStatus.Body.String())
	}

	// ADMIN start in in-memory mode (DATABASE_URL == "" -> nil nodeResolver fails closed) -> 503 NODE_REGISTRY_UNAVAILABLE
	reqStart := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
		strings.NewReader(`{"nodes":[{"gateway_id":"gw01","node_id":1}]}`))
	reqStart.Header.Set("Authorization", "Bearer "+adminTok)
	reqStart.Header.Set("X-Request-Id", "req-inmem-503")
	recStart := httptest.NewRecorder()
	handler.ServeHTTP(recStart, reqStart)
	if recStart.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when node resolver is nil in in-memory mode, got %d (%s)", recStart.Code, recStart.Body.String())
	}
	var errResp map[string]string
	if err := json.Unmarshal(recStart.Body.Bytes(), &errResp); err != nil {
		t.Fatalf("decode 503 error body: %v", err)
	}
	if errResp["code"] != "NODE_REGISTRY_UNAVAILABLE" {
		t.Errorf("expected code=NODE_REGISTRY_UNAVAILABLE in in-memory mode, got %q (%s)", errResp["code"], recStart.Body.String())
	}
	if errResp["request_id"] != "req-inmem-503" {
		t.Errorf("expected request_id=req-inmem-503, got %q", errResp["request_id"])
	}
}

func TestApp_New_PersistentMode_WiresTestModeNodeResolver(t *testing.T) {
	var logBuf bytes.Buffer
	origOut := log.Writer()
	log.SetOutput(&logBuf)
	t.Cleanup(func() { log.SetOutput(origOut) })

	jwtSecret := "app-test-mode-persist-jwt-secret-min-32-bytes!"
	dbPort := closedLocalPort(t)
	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "JWT_SECRET_KEY":
			return jwtSecret
		case "DATABASE_URL":
			return fmt.Sprintf("postgres://secretuser:supersecretpass@127.0.0.1:%s/testdb?sslmode=disable&connect_timeout=1", dbPort)
		case "MQTT_HOST":
			return "127.0.0.1"
		default:
			return ""
		}
	})

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize app in persistent mode: %v", err)
	}
	defer func() {
		if application.DB() != nil {
			_ = application.DB().Close()
		}
	}()

	jwtSvc, err := auth.NewJWTService([]byte(jwtSecret))
	if err != nil {
		t.Fatalf("create jwt service: %v", err)
	}
	adminTok, err := jwtSvc.GenerateToken(&auth.User{ID: "u1", Username: "admin", Role: auth.RoleAdmin}, time.Hour)
	if err != nil {
		t.Fatalf("generate admin token: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/test-mode/start",
		strings.NewReader(`{"nodes":[{"gateway_id":"gw-a","node_id":1}]}`))
	req.Header.Set("Authorization", "Bearer "+adminTok)
	req.Header.Set("X-Request-Id", "req-persist-resolver-534")
	rec := httptest.NewRecorder()
	application.Server().Handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when PostgreSQL is unreachable, got %d (%s)", rec.Code, rec.Body.String())
	}
	bodyStr := rec.Body.String()
	for _, forbidden := range []string{"supersecretpass", "secretuser", "postgres://", "connection refused"} {
		if strings.Contains(bodyStr, forbidden) {
			t.Errorf("HTTP response leaked sensitive/internal detail %q: %s", forbidden, bodyStr)
		}
	}
	var errResp map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil {
		t.Fatalf("decode error body: %v", err)
	}
	if errResp["code"] != "NODE_REGISTRY_UNAVAILABLE" {
		t.Errorf("expected code=NODE_REGISTRY_UNAVAILABLE, got %q", errResp["code"])
	}
	if errResp["request_id"] != "req-persist-resolver-534" {
		t.Errorf("expected request_id=req-persist-resolver-534, got %q", errResp["request_id"])
	}

	logged := logBuf.String()
	if !strings.Contains(logged, "node registry DB lookup failed") {
		t.Errorf("expected DB lookup failure log proving PostgresStatusStorage was wired, got: %s", logged)
	}
	if strings.Contains(logged, "node resolver nil/unconfigured") {
		t.Errorf("unexpected nil-resolver log in persistent mode: %s", logged)
	}
	if !strings.Contains(logged, "request_id=req-persist-resolver-534") {
		t.Errorf("expected request_id in DB lookup failure log, got: %s", logged)
	}
}

func TestApp_New_PersistentMode_WiresJoinRequestHandlerAndHub(t *testing.T) {
	jwtSecret := "app-join-req-jwt-secret-minimum-32-bytes!!!!"
	dbPort := closedLocalPort(t)
	cfg := config.LoadFromEnv(func(key string) string {
		switch key {
		case "PORT":
			return "0"
		case "JWT_SECRET_KEY":
			return jwtSecret
		case "DATABASE_URL":
			return fmt.Sprintf("postgres://user:pass@127.0.0.1:%s/testdb?sslmode=disable&connect_timeout=1", dbPort)
		case "MQTT_HOST":
			return "127.0.0.1"
		default:
			return ""
		}
	})

	application, err := app.New(cfg)
	if err != nil {
		t.Fatalf("failed to initialize app in persistent mode: %v", err)
	}
	defer func() {
		if application.DB() != nil {
			_ = application.DB().Close()
		}
	}()

	if application.Hub() == nil {
		t.Fatal("expected non-nil Hub wired in persistent mode")
	}

	jwtSvc, err := auth.NewJWTService([]byte(jwtSecret))
	if err != nil {
		t.Fatalf("create jwt service: %v", err)
	}
	viewerTok, err := jwtSvc.GenerateToken(&auth.User{ID: "u-v", Username: "viewer01", Role: auth.RoleViewer}, time.Hour)
	if err != nil {
		t.Fatalf("generate viewer token: %v", err)
	}

	handler := application.Server().Handler

	// Unauthenticated GET /api/v1/devices/requests -> 401 (proves route is registered)
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/v1/devices/requests", nil)
	recUnauth := httptest.NewRecorder()
	handler.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /api/v1/devices/requests, got %d", recUnauth.Code)
	}

	// VIEWER POST /api/v1/devices/requests/1/approve -> 403 (proves approve route + RBAC wired)
	reqViewer := httptest.NewRequest(http.MethodPost, "/api/v1/devices/requests/1/approve", nil)
	reqViewer.Header.Set("Authorization", "Bearer "+viewerTok)
	recViewer := httptest.NewRecorder()
	handler.ServeHTTP(recViewer, reqViewer)
	if recViewer.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for VIEWER on approve route, got %d", recViewer.Code)
	}

	// VIEWER DELETE /api/v1/maps/1 -> 403 (proves SpatialHandler wired via BuildServeMuxWithSpatial without touching cmd/server)
	reqSpatial := httptest.NewRequest(http.MethodDelete, "/api/v1/maps/1", nil)
	reqSpatial.Header.Set("Authorization", "Bearer "+viewerTok)
	recSpatial := httptest.NewRecorder()
	handler.ServeHTTP(recSpatial, reqSpatial)
	if recSpatial.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for VIEWER on spatial delete route, got %d", recSpatial.Code)
	}
}
