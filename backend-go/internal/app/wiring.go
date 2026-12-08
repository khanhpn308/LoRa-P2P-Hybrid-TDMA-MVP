package app

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"net/http"

	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/api"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/auth"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/config"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/mqtt"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/presence"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/realtime"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/security"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/storage"
	"github.com/khanhpn308/LoRa-P2P-Hybrid-TDMA-MVP/backend-go/internal/testmode"
)

// Option configures an App instance during composition.
type Option func(*App)

// WithSubscriber overrides the subscriber lifecycle instance (e.g. for deterministic testing).
func WithSubscriber(sub Subscriber) Option {
	return func(a *App) {
		a.subscriber = sub
	}
}

// WithPresenceTracker overrides the presence.Tracker instance (e.g. for deterministic testing).
func WithPresenceTracker(tracker *presence.Tracker) Option {
	return func(a *App) {
		if tracker != nil {
			a.presenceTracker = tracker
		}
	}
}

// New initializes the Composition Root and wires dependencies per application configuration.
func New(cfg *config.Config, opts ...Option) (*App, error) {
	if cfg == nil {
		cfg = config.Load()
	}
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}

	application := &App{
		cfg: cfg,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(application)
		}
	}

	var db *sql.DB
	var statusStore storage.StatusStorage
	var pgStatusStore *storage.PostgresStatusStorage
	var channelRepo storage.ChannelRepository
	var userRepo auth.UserRepository
	var provisionRepo storage.ProvisionRepository
	var eventStorage *storage.PostgresEventStorage
	var joinReqStore storage.JoinRequestStorage
	var spatialStorage *storage.PostgresSpatialStorage
	var channelHandler *api.ChannelHandler
	var alertHandler *api.AlertHandler
	var nodeHandler *api.NodeHandler
	var spatialHandler *api.SpatialHandler

	if cfg.DatabaseURL != "" {
		openedDB, err := sql.Open("postgres", cfg.DatabaseURL)
		if err != nil {
			return nil, fmt.Errorf("failed to open database connection: %w", err)
		}
		db = openedDB

		pgStatusStore = storage.NewPostgresStatusStorage(db)
		statusStore = pgStatusStore
		channelRepo = storage.NewPostgresChannelRepository(db)
		userRepo = auth.NewPostgresUserRepository(db)
		eventStorage = storage.NewPostgresEventStorage(db)
		joinReqStore = storage.NewPostgresJoinRequestStorage(db)
		spatialStorage = storage.NewPostgresSpatialStorage(db)
		nodeHandler = api.NewNodeHandler(eventStorage)
		provisionRepo = storage.NewPostgresProvisionStorage(db)
		log.Println("PostgreSQL persistent storage initialized.")
	} else {
		log.Println("DATABASE_URL not set; initializing thread-safe in-memory storage.")
		userRepo = auth.NewInMemoryUserRepository()
		provisionRepo = storage.NewMemoryProvisionStorage()
		nodeHandler = api.NewNodeHandler(nil)
	}

	// Seed / verify default test accounts (admin, operator01, viewer01)
	if err := auth.SeedDefaultUsers(context.Background(), userRepo); err != nil {
		log.Printf("Warning: failed to seed default users: %v", err)
	} else {
		log.Println("Default user accounts verified/seeded (admin, operator01, viewer01).")
	}

	// Initialize Realtime Hub
	hub := realtime.NewHub()

	// Initialize MQTT Status Subscriber for live gateway tracking
	presenceTracker := application.presenceTracker
	if presenceTracker == nil {
		presenceTracker = presence.NewTracker()
	}
	testModeTracker := testmode.NewSessionTracker()

	var statusSub *mqtt.GatewayStatusSubscriber
	if statusStore != nil {
		brokerURI, err := cfg.ResolveMQTTBrokerURI()
		if err != nil {
			if db != nil {
				_ = db.Close()
			}
			return nil, fmt.Errorf("failed to resolve MQTT broker URI: %w", err)
		}
		tlsCfg, err := cfg.BuildMQTTTLSConfig()
		if err != nil {
			if db != nil {
				_ = db.Close()
			}
			return nil, fmt.Errorf("failed to configure MQTT TLS: %w", err)
		}
		subOpts := []mqtt.SubscriberOption{
			mqtt.WithTestModeTracker(testModeTracker),
		}
		if tlsCfg != nil {
			subOpts = append(subOpts, mqtt.WithTLSConfig(tlsCfg))
		}
		if cfg.MQTTUsername != "" || cfg.MQTTPassword != "" {
			subOpts = append(subOpts, mqtt.WithCredentials(cfg.MQTTUsername, cfg.MQTTPassword))
		}
		statusSub = mqtt.NewGatewayStatusSubscriber(brokerURI, statusStore, hub, eventStorage, joinReqStore, presenceTracker, subOpts...)
	}

	var joinReqHandler *api.JoinRequestHandler

	jwtService, err := auth.NewJWTService([]byte(cfg.JWTSecretKey))
	if err != nil {
		if db != nil {
			_ = db.Close()
		}
		return nil, fmt.Errorf("failed to initialize JWT service: %w", err)
	}

	ticketStore := auth.NewTicketStore()
	authService := auth.NewService(userRepo, jwtService, ticketStore)
	authHandler := auth.NewHandler(authService)

	realtimeHandler := realtime.NewHandler(hub, ticketStore, jwtService,
		realtime.WithAllowEmptyOrigin(true),
	)
	wsHandler := api.NewWebSocketHandler(realtimeHandler)

	jwtAuth := api.NewJWTAuthenticator(jwtService)

	if channelRepo != nil {
		channelHandler = api.NewChannelHandler(channelRepo, jwtAuth)
	}
	if eventStorage != nil {
		alertHandler = api.NewAlertHandler(eventStorage, jwtAuth)
	}
	if joinReqStore != nil {
		joinReqHandler = api.NewJoinRequestHandler(joinReqStore, statusSub, jwtAuth)
		joinReqHandler.SetPresenceTracker(presenceTracker)
		joinReqHandler.SetNodeStatusBroadcaster(hub)
		if spatialStorage != nil {
			joinReqHandler.SetSpatialAssigner(spatialStorage)
		}
	}
	if spatialStorage != nil {
		mapStorageDir := cfg.MapStorageDir
		if mapStorageDir == "" {
			mapStorageDir = config.DefaultMapStorageDir
		}
		spatialHandler = api.NewSpatialHandler(spatialStorage, mapStorageDir, jwtAuth)
	}

	var provisionHandler *api.ProvisionHandler
	if provisionRepo != nil {
		keyWrapper := security.NewAESGCMKeyWrapper(cfg.DeviceProvisionMasterKey)
		provisionHandler = api.NewProvisionHandler(provisionRepo, keyWrapper, jwtAuth)
	}

	var testModePub api.TestModePublisher
	if statusSub != nil {
		testModePub = statusSub
	}
	testModeHandler := api.NewTestModeHandler(testModeTracker, testModePub, jwtAuth)
	if pgStatusStore != nil {
		testModeHandler.SetNodeResolver(pgStatusStore)
	}

	mux := api.BuildServeMuxWithSpatial(
		statusStore,
		cfg.OfflineThreshold,
		wsHandler,
		authHandler,
		channelHandler,
		alertHandler,
		provisionHandler,
		joinReqHandler,
		presenceTracker,
		nodeHandler,
		testModeHandler,
		spatialHandler,
		jwtService,
		jwtAuth,
	)

	srv := &http.Server{
		Addr:         ":" + cfg.Port,
		Handler:      api.CORSMiddleware(mux),
		ReadTimeout:  cfg.ReadTimeout,
		WriteTimeout: cfg.WriteTimeout,
		IdleTimeout:  cfg.IdleTimeout,
	}

	if application.subscriber == nil && statusSub != nil {
		application.subscriber = statusSub
	}

	application.server = srv
	application.db = db
	application.hub = hub
	application.presenceTracker = presenceTracker
	application.statusSub = statusSub

	return application, nil
}
