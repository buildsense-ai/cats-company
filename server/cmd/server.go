package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/pprof"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"google.golang.org/grpc"

	"github.com/openchat/openchat/server"
	"github.com/openchat/openchat/server/db/mysql"
	"github.com/openchat/openchat/server/db/postgres"
	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func envString(name string) string {
	return strings.TrimSpace(os.Getenv(name))
}

func envBool(name string) bool {
	switch strings.ToLower(envString(name)) {
	case "1", "true", "yes", "on", "enabled":
		return true
	default:
		return false
	}
}

func envInt64Set(name string) map[int64]bool {
	out := map[int64]bool{}
	raw := envString(name)
	if raw == "" {
		return out
	}
	for _, item := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == ' ' || r == '\n' || r == '\t'
	}) {
		var uid int64
		if _, err := fmt.Sscan(strings.TrimSpace(item), &uid); err == nil && uid > 0 {
			out[uid] = true
		}
	}
	return out
}

func isProductionEnv() bool {
	for _, name := range []string{"OC_ENV", "APP_ENV", "GO_ENV", "ENV"} {
		switch strings.ToLower(envString(name)) {
		case "prod", "production":
			return true
		}
	}
	return false
}

func schemaInitializationFatal(err error) bool {
	return err != nil && (isProductionEnv() || errors.Is(err, mysql.ErrSessionForkSchema))
}

func configureJWTSecret() error {
	secret := envString("OC_JWT_SECRET")
	if secret != "" {
		server.SetJWTSecret(secret)
		return nil
	}

	if isProductionEnv() {
		return fmt.Errorf("OC_JWT_SECRET is required when running in production")
	}

	log.Printf("OC_JWT_SECRET not set; using an ephemeral in-memory secret (development only)")
	return nil
}

func buildMySQLPoolConfig(cfg DBConfig) mysql.PoolConfig {
	pool := mysql.DefaultPoolConfig()
	if cfg.MaxOpenConns > 0 {
		pool.MaxOpenConns = cfg.MaxOpenConns
	}
	if cfg.MaxIdleConns > 0 {
		pool.MaxIdleConns = cfg.MaxIdleConns
	}
	if pool.MaxOpenConns > 0 && pool.MaxIdleConns > pool.MaxOpenConns {
		pool.MaxIdleConns = pool.MaxOpenConns
	}
	if cfg.ConnMaxLifetime != "" {
		if duration, err := time.ParseDuration(cfg.ConnMaxLifetime); err == nil {
			pool.ConnMaxLifetime = duration
		} else {
			log.Printf("ignoring invalid database.conn_max_lifetime=%q", cfg.ConnMaxLifetime)
		}
	}
	if cfg.ConnMaxIdleTime != "" {
		if duration, err := time.ParseDuration(cfg.ConnMaxIdleTime); err == nil {
			pool.ConnMaxIdleTime = duration
		} else {
			log.Printf("ignoring invalid database.conn_max_idle_time=%q", cfg.ConnMaxIdleTime)
		}
	}
	return pool
}

func buildPostgresPoolConfig(cfg DBConfig) postgres.PoolConfig {
	pool := postgres.DefaultPoolConfig()
	if cfg.MaxOpenConns > 0 {
		pool.MaxOpenConns = cfg.MaxOpenConns
	}
	if cfg.MaxIdleConns > 0 {
		pool.MaxIdleConns = cfg.MaxIdleConns
	}
	if pool.MaxOpenConns > 0 && pool.MaxIdleConns > pool.MaxOpenConns {
		pool.MaxIdleConns = pool.MaxOpenConns
	}
	if cfg.ConnMaxLifetime != "" {
		if duration, err := time.ParseDuration(cfg.ConnMaxLifetime); err == nil {
			pool.ConnMaxLifetime = duration
		} else {
			log.Printf("ignoring invalid database.conn_max_lifetime=%q", cfg.ConnMaxLifetime)
		}
	}
	if cfg.ConnMaxIdleTime != "" {
		if duration, err := time.ParseDuration(cfg.ConnMaxIdleTime); err == nil {
			pool.ConnMaxIdleTime = duration
		} else {
			log.Printf("ignoring invalid database.conn_max_idle_time=%q", cfg.ConnMaxIdleTime)
		}
	}
	return pool
}

func openStore(cfg DBConfig) (store.Store, string, error) {
	driver := strings.ToLower(strings.TrimSpace(cfg.Driver))
	if driver == "" {
		driver = "mysql"
	}
	dsn := strings.TrimSpace(cfg.DSN)
	if dsn == "" {
		return nil, driver, fmt.Errorf("database DSN is required for driver %s", driver)
	}
	switch driver {
	case "mysql":
		db := &mysql.Adapter{}
		pool := buildMySQLPoolConfig(cfg)
		if err := db.OpenWithConfig(dsn, pool); err != nil {
			return nil, driver, err
		}
		log.Printf("database pool configured: driver=%s max_open=%d max_idle=%d conn_max_lifetime=%s conn_max_idle_time=%s",
			driver,
			pool.MaxOpenConns,
			pool.MaxIdleConns,
			pool.ConnMaxLifetime,
			pool.ConnMaxIdleTime,
		)
		return db, driver, nil
	case "postgres", "postgresql", "pg":
		parsed, err := url.Parse(dsn)
		if err != nil || parsed.Scheme == "" {
			return nil, driver, fmt.Errorf("PostgreSQL DSN must be a URL DSN")
		}
		if parsed.Scheme != "postgres" && parsed.Scheme != "postgresql" {
			return nil, driver, fmt.Errorf("PostgreSQL DSN scheme must be postgres or postgresql")
		}
		db := &postgres.Adapter{}
		pool := buildPostgresPoolConfig(cfg)
		if err := db.OpenWithConfig(dsn, pool); err != nil {
			return nil, driver, err
		}
		log.Printf("database pool configured: driver=%s max_open=%d max_idle=%d conn_max_lifetime=%s conn_max_idle_time=%s",
			driver,
			pool.MaxOpenConns,
			pool.MaxIdleConns,
			pool.ConnMaxLifetime,
			pool.ConnMaxIdleTime,
		)
		return db, driver, nil
	default:
		return nil, driver, fmt.Errorf("unsupported database driver %q", cfg.Driver)
	}
}

func chainHTTP(handler http.HandlerFunc, middlewares ...func(http.HandlerFunc) http.HandlerFunc) http.HandlerFunc {
	for i := len(middlewares) - 1; i >= 0; i-- {
		handler = middlewares[i](handler)
	}
	return handler
}

func limitHTTPMethod(method string, middleware func(http.HandlerFunc) http.HandlerFunc) func(http.HandlerFunc) http.HandlerFunc {
	return func(next http.HandlerFunc) http.HandlerFunc {
		limited := middleware(next)
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Method == method {
				limited(w, r)
				return
			}
			next(w, r)
		}
	}
}

func registerStaticRoutes(mux *http.ServeMux, staticDir string) {
	if staticDir == "" {
		return
	}

	fs := http.FileServer(http.Dir(staticDir))
	serveSPAIndex := func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			server.WriteJSONPublic(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		http.ServeFile(w, r, filepath.Join(staticDir, "index.html"))
	}
	for _, path := range []string{
		"/e/",
		"/mobile-upload/",
		"/login",
		"/login/",
		"/register",
		"/register/",
		"/reset-password",
		"/reset-password/",
		"/onboarding/name",
		"/onboarding/name/",
	} {
		mux.HandleFunc(path, serveSPAIndex)
	}
	mux.Handle("/", fs)
}

func useRedisRuntime(cfg RuntimeConfig) bool {
	store := strings.ToLower(strings.TrimSpace(cfg.Store))
	return store == "redis" || (store == "" && strings.TrimSpace(cfg.RedisURL) != "")
}

func validateRuntimeConfig(cfg RuntimeConfig) error {
	store := strings.ToLower(strings.TrimSpace(cfg.Store))
	if store != "" && store != "memory" && store != "redis" {
		return fmt.Errorf("unsupported runtime store (expected memory or redis)")
	}
	if cfg.RequireDurable && !useRedisRuntime(cfg) {
		return fmt.Errorf("durable runtime required: configure redis runtime; process-local device grants are lost on restart")
	}
	if useRedisRuntime(cfg) && strings.TrimSpace(cfg.RedisURL) == "" {
		return fmt.Errorf("redis runtime URL is required")
	}
	return nil
}

func runtimeConfigurationWarning(cfg RuntimeConfig) string {
	if !useRedisRuntime(cfg) && strings.TrimSpace(cfg.RedisURL) != "" {
		return "explicit memory runtime ignores shared runtime Redis URL; independent device authorization settings are separate"
	}
	return ""
}

func openRedisRuntimeState(ctx context.Context, cfg RuntimeConfig) (*server.RedisRuntimeState, error) {
	return server.NewRedisRuntimeState(ctx, server.RedisRuntimeOptions{
		URL:       cfg.RedisURL,
		KeyPrefix: cfg.RedisKeyPrefix,
	})
}

// startDiagnosticsServer exposes the Go runtime profiles on loopback when
// CATS_DIAGNOSTICS_ADDR is set (for example 127.0.0.1:6063). It stays off by
// default because these endpoints are unauthenticated: the listener is loopback
// only and is read with docker exec or an SSH tunnel. Without it a slow heap
// regression can only be guessed at from RSS (2026-11-01: the process reached
// anon-rss 5.2GB and the host OOM-killed it with no profile to inspect).
func startDiagnosticsServer() {
	addr := strings.TrimSpace(os.Getenv("CATS_DIAGNOSTICS_ADDR"))
	if addr == "" {
		return
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/debug/pprof/", pprof.Index)
	mux.HandleFunc("/debug/pprof/cmdline", pprof.Cmdline)
	mux.HandleFunc("/debug/pprof/profile", pprof.Profile)
	mux.HandleFunc("/debug/pprof/symbol", pprof.Symbol)
	mux.HandleFunc("/debug/pprof/trace", pprof.Trace)
	diagnostics := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		log.Printf("diagnostics endpoints listening on %s", addr)
		if err := diagnostics.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("diagnostics server stopped: %v", err)
		}
	}()
}

func preparePostgresSchema(cfgPath string) error {
	cfg, err := loadConfig(cfgPath)
	if err != nil {
		return fmt.Errorf("load configuration: %w", err)
	}
	if !strings.EqualFold(strings.TrimSpace(cfg.Database.Driver), "postgres") &&
		!strings.EqualFold(strings.TrimSpace(cfg.Database.Driver), "postgresql") {
		return fmt.Errorf("postgres schema preflight requires a PostgreSQL database")
	}
	db, _, err := openStore(cfg.Database)
	if err != nil {
		return fmt.Errorf("connect to database: %w", err)
	}
	defer db.Close()
	return db.CreateSchema()
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--check-task-inputs" {
		if err := server.CheckTaskInputs(); err != nil {
			log.Fatalf("task input preflight failed: %v", err)
		}
		log.Print("task input preflight passed: rental policy, signed multipart, private Range, cleanup")
		return
	}
	cfgPath := "tinode.conf"
	if len(os.Args) > 1 {
		cfgPath = os.Args[1]
	}
	// Production runs this mode before replacing the healthy API container.
	if len(os.Args) > 2 && os.Args[2] == "--prepare-postgres-schema" {
		if err := preparePostgresSchema(cfgPath); err != nil {
			log.Fatalf("schema preflight failed: %v", err)
		}
		log.Print("postgres schema preflight succeeded")
		// Configuration only: never contact ZOS or gate unrelated releases.
		if _, err := server.NewTaskStorageFromEnv(); err != nil {
			log.Printf("task storage not configured: %v", err)
		} else {
			log.Print("task storage configured; activation requires private storage preflight")
		}
		return
	}

	cfg, err := loadConfig(cfgPath)
	if err != nil {
		log.Printf("using default config: %v", err)
		cfg = defaultConfig()
	}

	if err := configureJWTSecret(); err != nil {
		log.Fatal(err)
	}
	if err := validateRuntimeConfig(cfg.Runtime); err != nil {
		log.Fatalf("runtime configuration invalid: %v", err)
	}
	if err := validateDeviceAuthorizationConfig(cfg.Runtime, cfg.DeviceAuthorization); err != nil {
		log.Fatalf("device authorization configuration invalid: %v", err)
	}
	if warning := runtimeConfigurationWarning(cfg.Runtime); warning != "" {
		log.Printf("WARNING: %s", warning)
	}
	startDiagnosticsServer()

	// Initialize database
	db, dbDriver, err := openStore(cfg.Database)
	if err != nil {
		log.Fatalf("database connection failed: %v", err)
	}
	defer db.Close()
	if _, ok := db.(store.ConversationDeviceSelectionStore); !ok {
		log.Fatal("database adapter must support durable conversation device selections")
	}

	if err := db.CreateSchema(); err != nil {
		if schemaInitializationFatal(err) {
			log.Fatalf("schema initialization failed: %v", err)
		}
		log.Printf("schema creation (may already exist): %v", err)
	}
	log.Printf("database initialized: driver=%s", dbDriver)

	// Initialize components
	rateLimiter := server.NewRateLimiter(server.DefaultRateLimits())
	httpLimiter := server.NewHTTPRateLimiter()
	var redisRuntime *server.RedisRuntimeState
	var deviceAuthorization *server.RedisDeviceAuthorizationStore
	if useRedisRuntime(cfg.Runtime) {
		redisRuntime, err = openRedisRuntimeState(context.Background(), cfg.Runtime)
		if err != nil {
			log.Fatalf("redis runtime initialization failed: %v", err)
		}
		defer redisRuntime.Close()
		log.Printf("runtime state initialized: mode=redis")
	} else if useRedisDeviceAuthorization(cfg.DeviceAuthorization) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		deviceAuthorization, err = server.NewRedisDeviceAuthorizationStore(ctx, server.RedisDeviceAuthorizationOptions{
			URL: cfg.DeviceAuthorization.RedisURL, KeyPrefix: cfg.DeviceAuthorization.RedisKeyPrefix,
		})
		cancel()
		if err != nil {
			log.Fatalf("device authorization initialization failed: %v", err)
		}
		defer deviceAuthorization.Close()
		log.Printf("runtime state initialized: mode=memory; device_authorization=redis (grants and revocations only)")
	} else {
		log.Printf("WARNING: runtime state initialized: mode=memory; device_authorization=memory; active device grants and logout watermarks will not survive a server restart")
	}
	var hub *server.Hub
	if redisRuntime != nil {
		hub = server.NewHubWithRuntime(db, rateLimiter, redisRuntime, envString("CATSCO_NODE_ID"))
	} else if deviceAuthorization != nil {
		hub, err = server.NewHubWithDeviceAuthorization(db, rateLimiter, deviceAuthorization)
		if err != nil {
			log.Fatalf("device authorization hub initialization failed: %v", err)
		}
	} else {
		hub = server.NewHub(db, rateLimiter)
	}
	go hub.Run()
	publicationCtx, stopPublicationDelivery := context.WithCancel(context.Background())
	defer stopPublicationDelivery()
	go hub.RunPublicationDeliveries(publicationCtx)
	stopCaptureDispatch := server.StartSkillHubPublicationCaptureDispatch(publicationCtx, hub)
	defer stopCaptureDispatch()
	stopUploadDispatch := server.StartSkillHubPublicationUploadDispatch(publicationCtx, hub)
	defer stopUploadDispatch()
	stopCommitDispatch := server.StartSkillHubPublicationCommitDispatch(publicationCtx, db)
	defer stopCommitDispatch()
	stopDescriptionReconcile := server.StartSkillHubPublicationDescriptionReconcile(publicationCtx, db)
	defer stopDescriptionReconcile()

	server.SetBotStats(hub.BotStats())

	userHandler := server.NewUserHandler(db)
	accountServiceVerifier, err := server.NewAccountServiceVerifier(os.Getenv("OC_ACCOUNT_SERVICE_TOKENS"), db)
	if err != nil {
		log.Fatalf("invalid OC_ACCOUNT_SERVICE_TOKENS: %v", err)
	}
	var commercialStore server.CommercialStore
	if candidate, ok := db.(server.CommercialStore); ok {
		commercialStore = candidate
	}
	var commercialPaymentStore server.CommercialPaymentStore
	if candidate, ok := db.(server.CommercialPaymentStore); ok {
		commercialPaymentStore = candidate
	}
	var commercialRelayManagedStore server.CommercialRelayManagedStore
	if candidate, ok := db.(server.CommercialRelayManagedStore); ok {
		commercialRelayManagedStore = candidate
	}
	var commercialOperationsStore server.CommercialOperationsStore
	if candidate, ok := db.(server.CommercialOperationsStore); ok {
		commercialOperationsStore = candidate
	}
	accountCenterHandler := server.NewAccountCenterHandler(db, accountServiceVerifier)
	accountAdminHandler := server.NewAccountAdminHandler(db, accountServiceVerifier, db, commercialStore)
	modelCreditReader, ok := db.(server.ModelCreditReader)
	if !ok {
		log.Fatal("database adapter does not support model credit reads")
	}
	modelCreditHandler := server.NewModelCreditHandler(modelCreditReader)
	if creditAdmin, ok := db.(server.CloudWorkerCreditAdminStore); ok {
		accountAdminHandler.SetCloudWorkerCreditAdmin(creditAdmin)
	}
	friendHandler := server.NewFriendHandler(db, hub)
	conversationHandler := server.NewConversationHandler(db, hub)
	projectHandler := server.NewProjectHandler(db)
	agentHandler := server.NewAgentHandler(db, hub)
	channelAgentBindingHandler := server.NewChannelAgentBindingHandler(db, hub)
	uploadStorage, err := server.NewUploadStorageFromEnv("./uploads")
	if err != nil {
		log.Fatalf("upload storage configuration invalid: %v", err)
	}
	feishuChannelHandler := server.NewFeishuChannelHandlerFromEnv(db, hub)
	weixinChannelHandler := server.NewWeixinChannelHandlerFromEnv(db, hub)
	weixinClawBotHandler := server.NewWeixinClawBotHandlerFromEnv(db, hub)
	feishuChannelHandler.SetUploadStorage(uploadStorage, "./uploads")
	weixinChannelHandler.SetUploadStorage(uploadStorage, "./uploads")
	weixinClawBotHandler.SetUploadStorage(uploadStorage, "./uploads")
	feishuChannelHandler.InstallOutboundDispatcher()
	weixinChannelHandler.InstallOutboundDispatcher()
	weixinClawBotHandler.InstallOutboundDispatcher()
	weixinClawBotHandler.Start()
	defer weixinClawBotHandler.Stop()
	botHandler := server.NewBotHandler(db)
	botHandler.SetHub(hub)
	cloudWorkerHandler := server.NewCloudWorkerHandler(db, botHandler, server.CloudWorkerConfigFromEnv())
	accountAdminHandler.SetCloudWorkerRenewer(cloudWorkerHandler.RenewForOwner)
	accountAdminHandler.SetCloudWorkerCounter(cloudWorkerHandler.PlatformLifecycleCount)
	go func() {
		// The sweep owns trial suspension, paid conversion and grace-period
		// destruction. A one-minute cadence keeps a paid trial worker down for
		// at most a minute after the payment is fulfilled. Overlap is safe:
		// SweepExpiredWorkers takes opMu via TryLock (concurrent ticks are
		// skipped, never queued) and every provider action is claimed in the
		// database first, so a faster tick cannot double-order.
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		cloudWorkerHandler.SweepExpiredWorkers(time.Now().UTC())
		for range ticker.C {
			cloudWorkerHandler.SweepExpiredWorkers(time.Now().UTC())
		}
	}()
	botModelStore, _ := db.(store.BotModelConfigStore)
	conversationModelStore, _ := db.(store.ConversationModelStore)
	botModelConfigHandler := server.NewBotModelConfigHandler(db, botModelStore)
	conversationModelHandler := server.NewConversationModelHandler(db, botModelStore, conversationModelStore, botModelConfigHandler)
	artifactRuntimeConfigHandler := server.NewArtifactRuntimeConfigHandlerFromEnv()
	botDefinitionStore, _ := db.(store.BotDefinitionStore)
	botDefinitionHandler := server.NewBotDefinitionHandler(db, botDefinitionStore, botModelStore, botModelConfigHandler)
	botSkillActivationStore, _ := db.(store.BotSkillMutationActivationStore)
	botSkillActivationHandler := server.NewSkillMutationActivationHandler(db, botSkillActivationStore, hub)
	botSkillActivationPublicEnabled := envBool("CATSCO_SKILL_MUTATION_ACTIVATION_ACK_ENABLED")
	botSkillActivationTestUIDs := envInt64Set("CATSCO_SKILL_MUTATION_ACTIVATION_ACK_BOT_UIDS")
	botSkillActivationHandler.SetRollout(botSkillActivationPublicEnabled, botSkillActivationTestUIDs)
	botHandler.SetRuntimeActivationAckScopeAllowed(botSkillActivationHandler.Allowed)
	if botSkillActivationPublicEnabled {
		log.Printf("Skill mutation activation acknowledgement is enabled for Bot Runtimes")
	} else if len(botSkillActivationTestUIDs) > 0 {
		log.Printf("Skill mutation activation acknowledgement allowlist is enabled for %d Bot(s)", len(botSkillActivationTestUIDs))
	}
	botDefinitionHandler.SetPromptOnlineResolver(func(uid int64) bool {
		return hub != nil && hub.BotRuntimeOnline(uid)
	})
	skillHubProxyHandler := server.NewSkillHubProxyHandlerFromEnv()
	userHandler.SetSkillHubProfileSync(skillHubProxyHandler.SyncPublisherProfile)
	botDefinitionHandler.SetSkillMetadataResolver(func(ctx context.Context, botUID int64, skills []types.BotSkillRef) (map[string]server.BotSkillDisplayMetadata, error) {
		apiKey, err := db.GetBotAPIKey(botUID)
		if err != nil {
			return nil, err
		}
		metadata, err := skillHubProxyHandler.ResolvePrivateSkillMetadata(
			ctx,
			strconv.FormatInt(botUID, 10),
			apiKey,
			skills,
		)
		if err != nil {
			return nil, err
		}
		actorNames := make(map[int64]string)
		for key, presentation := range metadata {
			if presentation.LastChangedByUserUID > 0 {
				actorName, lookedUp := actorNames[presentation.LastChangedByUserUID]
				if !lookedUp {
					if actor, lookupErr := db.GetUser(presentation.LastChangedByUserUID); lookupErr == nil && actor != nil {
						actorName = strings.TrimSpace(actor.Username)
					}
					actorNames[presentation.LastChangedByUserUID] = actorName
				}
				presentation.LastChangedBy = actorName
			}
			if presentation.LastChangedBy == "" {
				if presentation.ChangeSource == "runtime_backup" {
					presentation.LastChangedBy = "Bot 自动同步"
				} else {
					presentation.LastChangedBy = "修改者未记录"
				}
			}
			metadata[key] = presentation
		}
		return metadata, nil
	})
	botDefinitionHandler.SetSkillHistoryResolver(func(ctx context.Context, botUID int64, skillID string, limit int64, beforeRevision int64) (server.BotSkillVersionHistory, error) {
		apiKey, err := db.GetBotAPIKey(botUID)
		if err != nil {
			return server.BotSkillVersionHistory{}, err
		}
		return skillHubProxyHandler.ResolvePrivateSkillHistory(
			ctx,
			strconv.FormatInt(botUID, 10),
			apiKey,
			skillID,
			limit,
			beforeRevision,
		)
	})
	botModelCloudPublicEnabled := envBool("CATSCO_BOT_MODEL_CLOUD_ENABLED")
	botModelCloudTestUIDs := envInt64Set("CATSCO_BOT_MODEL_CLOUD_TEST_UIDS")
	botModelConfigHandler.SetRollout(botModelCloudPublicEnabled, botModelCloudTestUIDs)
	if botModelCloudPublicEnabled {
		log.Printf("cloud bot model management is enabled for authenticated owners")
	} else if len(botModelCloudTestUIDs) > 0 {
		log.Printf("cloud bot model management allowlist is enabled for %d uid(s)", len(botModelCloudTestUIDs))
	}
	desktopConnectHandler := server.NewDesktopConnectHandler(db)
	msgHandler := server.NewMessageHandler(db, hub)
	pushSubscriptionStore, _ := db.(store.PushSubscriptionStore)
	pushNotificationService := server.NewPushNotificationService(pushSubscriptionStore)
	nativePushService := server.NewNativePushService(pushSubscriptionStore)
	hub.SetNativePushService(nativePushService)
	nativeSurfaceHandler := server.NewNativeSurfaceHandler(nativePushService, db, hub, agentHandler, conversationHandler)
	if err := nativePushService.ConfigError(); err != nil {
		log.Printf("native push disabled: %v", err)
	}
	hub.SetPushNotificationService(pushNotificationService)
	if pushNotificationService.Enabled() {
		log.Printf("web push notifications are enabled")
	} else if err := pushNotificationService.ConfigError(); err != nil {
		log.Printf("web push notifications are disabled: %v", err)
	} else {
		log.Printf("web push notifications are disabled; configure VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT")
	}
	deviceHandler := server.NewDeviceHandler(db, hub)
	deviceConnectorHandler := server.NewDeviceConnectorHandler(db, hub)
	uploadHandler := server.NewUploadHandler("./uploads", "/uploads")
	uploadHandler.SetStorage(uploadStorage)
	linkCtx, stopLinks := context.WithCancel(context.Background())
	defer stopLinks()
	taskStorage := uploadStorage
	taskInputs := os.Getenv("CATSCO_TASK_INPUTS") == "1"
	if taskInputs {
		taskStorage, err = server.NewTaskStorageFromEnv()
		if err != nil {
			log.Fatalf("task storage configuration invalid: %v", err)
		}
	}
	uploadHandler.EnableChatLinks(linkCtx, hub, taskStorage)
	server.StartTransferMetrics(linkCtx, db, uploadHandler)
	defer uploadHandler.StopTransferMetrics()
	tutorialTaskHandler := server.NewTutorialTaskHandler("./uploads", "/uploads")
	tutorialTaskHandler.SetUploadStorage(uploadStorage)
	readerHandler := server.NewReaderProxyHandlerFromEnv()
	shimoConnectorHandler := server.NewShimoConnectorHandlerFromEnv()
	shimoConnectorHandler.SetLoginResumePublisher(hub.DeliverShimoLoginResume)
	cloudArtifactHandler := server.NewCloudArtifactHandlerFromEnv()
	cloudArtifactHandler.SetStore(db)
	cloudArtifactHandler.SetUploadSourceValidator(uploadHandler)
	cloudArtifactHandler.SetNotifier(hub)
	hub.SetArtifactContextResolver(cloudArtifactHandler)
	hub.SetArtifactTaskIntentResolver(cloudArtifactHandler)
	hub.SetArtifactRuntimeManifestResolver(cloudArtifactHandler)
	// Group activation judging is optional: without a configured relay endpoint
	// the hub keeps the deterministic mention rules.
	//
	// Two judges share one interface. CATS_JEV_BACKEND=chat selects a chat model
	// over the relay's Anthropic endpoint; anything else keeps the Jev lane. The
	// chat backend exists because the Jev upstream can become unreachable for
	// reasons this service cannot fix — it began answering 451 "not available in
	// your region", which turned every multi-bot message into a retry-then-
	// degrade cycle.
	if chatJudge := server.NewChatJudgeFromEnv(); chatJudge.Enabled() {
		hub.SetGroupActivationResolver(server.NewGroupActivationResolver(chatJudge))
	} else if jevClient := server.NewJevClientFromEnv(); jevClient.Enabled() {
		hub.SetGroupActivationResolver(server.NewJevGroupActivationResolver(jevClient))
	}
	artifactContextSnapshotHandler := server.NewArtifactContextSnapshotHandler(hub)
	artifactResultHandler := server.NewArtifactResultHandler(hub)
	artifactTaskHandler := server.NewArtifactTaskHandler(hub)
	artifactRuntimeHandler := server.NewArtifactRuntimeHandler(hub, db)
	artifactLaunchHandler := server.NewArtifactLaunchHandlerFromEnv()
	// Publishing an Artifact application goes through the platform: the bot
	// authenticates with its own login and the platform uses the shared gateway
	// token, so a bot never needs write access to the gateway configuration.
	artifactAppsHandler := server.NewArtifactAppsHandlerFromEnv()
	artifactAppsHandler.SetStore(db)
	// Gateway annotation authorization reads application ownership from the
	// gateway itself, so an annotated message never trusts a client claim.
	hub.SetGatewayAnnotationsAppResolver(artifactAppsHandler)
	artifactOpenBindingHandler := server.NewArtifactOpenBindingHandler(hub, msgHandler, artifactAppsHandler)
	artifactOpenBindingHandler.SetUploadHandler(uploadHandler)
	fileOpenBindingHandler := server.NewFileOpenBindingHandler(hub, msgHandler, uploadHandler)
	fileVersionBindingHandler := server.NewFileVersionBindingHandler(hub)
	artifactLaunchHandler.SetOpenBindingHandler(artifactOpenBindingHandler)
	// Optional: issue the domain-level Artifact identity cookie and serve the
	// read-only lookup the gateway uses. Off unless configured.
	server.ConfigureArtifactIdentity(server.ArtifactIdentityConfigFromEnv())
	artifactIdentityHandler := server.NewArtifactIdentityHandlerFromEnv()
	imageGenerationHandler := server.NewImageGenerationProxyHandlerFromEnv()
	imageUpscaleTaskStore, _ := db.(store.ImageUpscaleTaskStore)
	imageUpscaleHandler := server.NewImageUpscaleProxyHandlerFromEnv(imageUpscaleTaskStore)
	sttHandler := server.NewSTTHandlerFromEnv()
	feedbackHandler := server.NewFeedbackHandler(db)
	relayConfigHandler := server.NewRelayConfigHandler()
	relayKeyHandler := server.NewRelayKeyHandlerFromEnv()
	relayKeyHandler.SetCommercialStore(commercialStore)
	relayKeyHandler.SetDeviceModelStatusResolver(func(uid int64) (server.DeviceModelStatus, bool) {
		return server.LatestDeviceModelStatus(hub, uid)
	})
	relayAdminClient := server.NewRelayAdminClientFromEnv()
	userHandler.SetRelayRegistrationProvisioning(relayAdminClient)
	botModelConfigHandler.SetRelayUsageClient(relayAdminClient)
	agentHandler.SetRelayUsageDependencies(relayAdminClient, func(uid int64, bodyID string) (server.DeviceModelStatus, bool) {
		if strings.TrimSpace(bodyID) == "" {
			return server.LatestDeviceModelStatus(hub, uid)
		}
		return server.DeviceModelStatusForBody(hub, uid, bodyID)
	})
	relayCommercialPublicEnabled := envBool("CATS_RELAY_COMMERCIAL_ENABLED")
	relayCommercialTestUIDs := envInt64Set("CATS_RELAY_COMMERCIAL_TEST_UIDS")
	relayCommercialEnforceEnabled := envBool("CATS_RELAY_COMMERCIAL_ENFORCE_ENABLED")
	relayCommercialEnforceUIDs := envInt64Set("CATS_RELAY_COMMERCIAL_ENFORCE_UIDS")
	if relayCommercialPublicEnabled {
		log.Printf("relay commercial package UI is enabled for authenticated owners")
	}
	if len(relayCommercialTestUIDs) > 0 {
		log.Printf("relay commercial package UI allowlist is enabled for %d uid(s)", len(relayCommercialTestUIDs))
	}
	if relayCommercialEnforceEnabled {
		log.Printf("relay commercial enforce sync is enabled")
	}
	if len(relayCommercialEnforceUIDs) > 0 {
		log.Printf("relay commercial enforce sync allowlist is enabled for %d uid(s)", len(relayCommercialEnforceUIDs))
	}
	relayKeyHandler.SetCommercialQuotaSource(commercialStore, relayCommercialEnforceEnabled, relayCommercialEnforceUIDs)
	// relay key 轮换后，把该用户名下每个 bot 的 BotDefinition revision 推一格，
	// 让 worker 下一次激活时重新物化模型配置并取到新 key。
	// 2026-11-06 事故：rotate 之后 worker 一直用物化时缓存的旧 key，
	// 只在模型调用时报 "模型服务暂时不稳定"，无法自愈。
	relayKeyHandler.SetBotDefinitionToucher(func(uid int64) {
		lister, ok := db.(interface {
			ListBotsByOwner(int64) ([]map[string]interface{}, error)
		})
		if !ok {
			return
		}
		bots, err := lister.ListBotsByOwner(uid)
		if err != nil {
			log.Printf("relay key rotated but listing bots failed uid=%d: %v", uid, err)
			return
		}
		for _, bot := range bots {
			botUID, _ := bot["id"].(int64)
			if botUID <= 0 {
				continue
			}
			record, err := botDefinitionStore.GetBotDefinition(botUID)
			if err != nil || record == nil || record.Definition.Prompt == nil {
				continue
			}
			if _, err := botDefinitionStore.UpdateBotDefinitionPrompt(botUID, -1, *record.Definition.Prompt); err != nil {
				log.Printf("relay key rotated but definition revision bump failed bot=%d: %v", botUID, err)
			}
		}
	})
	botModelConfigHandler.SetCommercialQuotaSource(commercialStore, relayCommercialEnforceEnabled, relayCommercialEnforceUIDs)
	accountAdminHandler.SetCommercialRelayAdmin(relayAdminClient, relayCommercialEnforceEnabled, relayCommercialEnforceUIDs)
	commercialServiceCtx, commercialServiceCancel := context.WithCancel(context.Background())
	defer commercialServiceCancel()
	cloudWorkerHandler.StartECSChecks(commercialServiceCtx)
	server.StartCloudWorkerReminders(commercialServiceCtx, db, pushNotificationService)
	modelCatalog := server.NewCommercialModelCatalogFromEnv()
	botModelConfigHandler.SetCommercialModelCatalog(modelCatalog)
	relayConfigHandler.SetBotModelConfig(botModelConfigHandler)
	if modelCatalog != nil {
		accountAdminHandler.SetCommercialModelCatalog(modelCatalog)
		if reconciler, ok := db.(interface {
			ReconcileCommercialPlanModelsWithInternal(context.Context, []string, []string, bool) error
		}); ok {
			modelCatalog.StartPlanReconcile(commercialServiceCtx, reconciler.ReconcileCommercialPlanModelsWithInternal)
		}
	} else {
		log.Printf("commercial model catalog is not configured; paid plan model sets will not follow the relay")
	}
	var commercialRelaySyncer *server.CommercialRelaySyncer
	if issuer, ok := db.(interface{ SetGPT62CatalogGate(func() bool) }); ok {
		issuer.SetGPT62CatalogGate(func() bool { return modelCatalog.GPT62SolEnabled(context.Background()) })
	}
	if issuer, ok := db.(interface{ SetMiniMaxM4CatalogGate(func() bool) }); ok {
		issuer.SetMiniMaxM4CatalogGate(func() bool {
			return modelCatalog.RestrictedLegacyModelEnabled(context.Background(), types.MiniMaxM4)
		})
	}
	betaOps := server.StartBetaOps(commercialServiceCtx, db, envString("CATSCO_BETA_OPS_START"))
	betaOps.Attach(hub, cloudArtifactHandler)
	if creditExpiryLedger, ok := db.(server.ModelCreditExpiryReleaser); ok {
		server.StartModelCreditExpiryReaper(commercialServiceCtx, creditExpiryLedger)
	}
	if monthlyReconciler, ok := db.(server.ModelCreditMonthlyReconciler); ok {
		// 月额度按自然月换期：到期作废旧周期剩余额度、下一周期开始时发放。账本事件
		// 键保证幂等，多实例重复跑不会多发。
		server.StartModelCreditMonthlyReconciler(commercialServiceCtx, monthlyReconciler)
	}
	if commercialRelayManagedStore != nil && relayAdminClient != nil {
		commercialRelaySyncer = server.NewCommercialRelaySyncer(commercialRelayManagedStore, relayAdminClient, server.CommercialRelaySyncerOptions{
			EnforceEnabled: relayCommercialEnforceEnabled,
			EnforceUIDs:    relayCommercialEnforceUIDs,
			ModelCatalog:   modelCatalog,
		})
		commercialRelaySyncer.Start(commercialServiceCtx)
		accountAdminHandler.SetCommercialRelaySyncer(commercialRelaySyncer)
		relayKeyHandler.SetCommercialRelaySyncer(commercialRelaySyncer)
		userHandler.SetRelayRegistrationReadyHook(func(uid int64) {
			if commercialRelaySyncer.EnforcedFor(uid) {
				commercialRelaySyncer.Enqueue(uid)
			}
		})
	}
	if autoRenewStore, ok := db.(server.CommercialAutoRenewStore); ok {
		if envBool("CATS_COMMERCIAL_AUTO_RENEW_DISABLED") {
			log.Printf("commercial auto-renew runner is disabled by CATS_COMMERCIAL_AUTO_RENEW_DISABLED")
		} else {
			renewBefore := 7 * 24 * time.Hour
			if raw := envString("CATS_COMMERCIAL_AUTO_RENEW_DAYS_BEFORE"); raw != "" {
				if days, err := strconv.Atoi(raw); err == nil && days >= 1 && days <= 30 {
					renewBefore = time.Duration(days) * 24 * time.Hour
				} else {
					log.Printf("invalid CATS_COMMERCIAL_AUTO_RENEW_DAYS_BEFORE=%q; using the default lead time", raw)
				}
			}
			commercialAutoRenewRunner := server.NewCommercialAutoRenewRunner(autoRenewStore, accountAdminHandler, renewBefore)
			commercialAutoRenewRunner.Start(commercialServiceCtx)
			log.Printf("commercial auto-renew runner is active (%d day lead time)", int(renewBefore.Hours()/24))
		}
	}
	relayCommercialHandler := server.NewRelayCommercialHandlerWithOptions(commercialStore, server.RelayCommercialOptions{
		PublicEnabled:  relayCommercialPublicEnabled,
		TestUIDs:       relayCommercialTestUIDs,
		EnforceEnabled: relayCommercialEnforceEnabled,
		EnforceUIDs:    relayCommercialEnforceUIDs,
		Syncer:         commercialRelaySyncer,
	})
	relayCommercialHandler.SetCloudWorkerRenewer(cloudWorkerHandler.RenewForOwner)
	// Invite redemptions grant the same worker credits a purchase does, so they
	// get the same first-provision hook; it skips accounts that already own a
	// worker, leaving only the renewal path for those.
	relayCommercialHandler.SetCloudWorkerEnsure(cloudWorkerHandler.AutoProvisionForOwner)
	userHandler.SetReferralWorkerEnsure(cloudWorkerHandler.AutoProvisionForOwner)
	commercialOpsHandler := server.NewCommercialOpsHandler(accountAdminHandler, accountServiceVerifier, commercialOperationsStore)
	commercialOpsHandler.SetCloudWorkerAdmin(cloudWorkerHandler)
	commercialOpsHandler.StartActions(commercialServiceCtx)
	paymentTestUIDs := envInt64Set("CATS_COMMERCIAL_TEST_PAYMENT_UIDS")
	paymentProviders := []server.CommercialPaymentProvider{}
	paymentSaleChannels := map[string]bool{}
	alipaySalesEnabled := envBool("CATS_ALIPAY_SALES_ENABLED")
	if envBool("CATS_COMMERCIAL_TEST_PAYMENT_ENABLED") {
		paymentProviders = append(paymentProviders, server.NewTestCommercialPaymentProvider())
		paymentSaleChannels["test"] = true
		log.Printf("commercial test payment is enabled for %d uid(s)", len(paymentTestUIDs))
	}
	if envBool("CATS_ALIPAY_ENABLED") {
		provider, missing, err := server.NewAlipayPagePaymentProviderFromEnv()
		if err != nil {
			log.Printf("Alipay is disabled due to configuration error: %v", err)
		} else if provider == nil {
			log.Printf("Alipay is waiting for configuration: %s", strings.Join(missing, ", "))
		} else {
			paymentProviders = append(paymentProviders, provider)
			if alipaySalesEnabled {
				paymentSaleChannels["alipay_page"] = true
				log.Printf("Alipay page payment sales are enabled")
			} else {
				log.Printf("Alipay payment provider is enabled for callback and reconciliation only")
			}
		}
	}
	if alipaySalesEnabled && (!relayCommercialEnforceEnabled && len(relayCommercialEnforceUIDs) == 0) {
		log.Printf("Alipay sales are configured, but no uid is eligible until relay commercial enforcement is enabled")
	}
	commercialPaymentHandler := server.NewCommercialPaymentHandler(commercialPaymentStore, server.CommercialPaymentHandlerOptions{
		PublicEnabled:     relayCommercialPublicEnabled,
		TestUIDs:          relayCommercialTestUIDs,
		TestPayments:      paymentTestUIDs,
		TrialPlanSlug:     envString("CATS_COMMERCIAL_TRIAL_PLAN_SLUG"),
		Providers:         paymentProviders,
		SaleChannels:      paymentSaleChannels,
		Syncer:            commercialRelaySyncer,
		RenewCloudWorkers: cloudWorkerHandler.RenewForOwner,
		EnsureCloudWorker: cloudWorkerHandler.AutoProvisionForOwner,
		// An upgrade changes the shared-fleet tier; fulfilment only extends the
		// paid window, so the container must be told about the new tier or the
		// customer pays for resources they never get.
		SyncCloudWorkerPlan: cloudWorkerHandler.ApplyPlanToOwner,
	})
	commercialPaymentHandler.StartReconciliation(commercialServiceCtx, 5*time.Minute)
	accountAdminHandler.SetCommercialPaymentHandler(commercialPaymentHandler)
	// usageHandler := server.NewUsageHandler(db)

	authSendCodeIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "auth_send_code_ip", Limit: 30, Window: time.Minute, Burst: 10,
	})
	authSendCodeEmailLimit := httpLimiter.LimitJSONField(server.HTTPRateLimitConfig{
		Name: "auth_send_code_email", Limit: 6, Window: 10 * time.Minute, Burst: 4,
	}, "email")
	authResetCodeIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "auth_reset_code_ip", Limit: 20, Window: time.Minute, Burst: 6,
	})
	authResetCodeEmailLimit := httpLimiter.LimitJSONField(server.HTTPRateLimitConfig{
		Name: "auth_reset_code_email", Limit: 6, Window: 10 * time.Minute, Burst: 4,
	}, "email")
	authResetPasswordIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "auth_reset_password_ip", Limit: 20, Window: time.Minute, Burst: 5,
	})
	authResetPasswordEmailLimit := httpLimiter.LimitJSONField(server.HTTPRateLimitConfig{
		Name: "auth_reset_password_email", Limit: 5, Window: 10 * time.Minute, Burst: 3,
	}, "email")
	authLoginIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "auth_login_ip", Limit: 60, Window: time.Minute, Burst: 10,
	})
	authLoginAccountLimit := httpLimiter.LimitJSONField(server.HTTPRateLimitConfig{
		// 10 attempts per rolling 5 minutes (was 10 minutes): the shorter window
		// refills tokens twice as fast, so repeated login failures recover sooner
		// and legitimate retries are less likely to trip the limit.
		Name: "auth_login_account", Limit: 10, Window: 5 * time.Minute, Burst: 5,
	}, "account")
	authRegisterIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "auth_register_ip", Limit: 10, Window: time.Hour, Burst: 3,
	})
	authRegisterEmailLimit := httpLimiter.LimitJSONField(server.HTTPRateLimitConfig{
		Name: "auth_register_email", Limit: 5, Window: time.Hour, Burst: 3,
	}, "email")
	authRegisterUsernameLimit := httpLimiter.LimitJSONField(server.HTTPRateLimitConfig{
		Name: "auth_register_username", Limit: 5, Window: time.Hour, Burst: 3,
	}, "username")
	uploadIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "upload_ip", Limit: 60, Window: time.Minute, Burst: 20,
	})
	uploadUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "upload_user", Limit: 30, Window: time.Minute, Burst: 10,
	})
	pushSubscriptionUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "push_subscription_user", Limit: 30, Window: time.Minute, Burst: 10,
	})
	pushTestUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "push_test_user", Limit: 6, Window: time.Minute, Burst: 2,
	})
	readerIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "reader_ip", Limit: 20, Window: time.Minute, Burst: 5,
	})
	readerUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "reader_user", Limit: 10, Window: time.Minute, Burst: 3,
	})
	imageGenerationIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "image_generation_ip", Limit: 20, Window: time.Minute, Burst: 4,
	})
	imageGenerationUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "image_generation_user", Limit: 6, Window: time.Minute, Burst: 2,
	})
	imageTaskPollIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "image_task_poll_ip", Limit: 120, Window: time.Minute, Burst: 30,
	})
	imageTaskPollUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "image_task_poll_user", Limit: 60, Window: time.Minute, Burst: 15,
	})
	feedbackIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "feedback_ip", Limit: 20, Window: time.Minute, Burst: 5,
	})
	feedbackUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "feedback_user", Limit: 10, Window: 10 * time.Minute, Burst: 3,
	})
	recruitingSubmitLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "recruiting_submit_ip", Limit: 12, Window: 10 * time.Minute, Burst: 3,
	})
	botInviteRedeemIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "bot_invite_redeem_ip", Limit: 30, Window: time.Minute, Burst: 8,
	})
	botInviteRedeemUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "bot_invite_redeem_user", Limit: 12, Window: time.Minute, Burst: 4,
	})
	deviceConnectorEnrollIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "device_connector_enroll_ip", Limit: 20, Window: time.Minute, Burst: 5,
	})
	commercialOrderUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "commercial_order_user", Limit: 12, Window: 10 * time.Minute, Burst: 3,
	})
	commercialOrderCancelUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "commercial_order_cancel_user", Limit: 20, Window: 10 * time.Minute, Burst: 4,
	})
	commercialTrialUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "commercial_trial_user", Limit: 5, Window: time.Hour, Burst: 2,
	})
	commercialTestPaymentUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "commercial_test_payment_user", Limit: 10, Window: time.Minute, Burst: 3,
	})
	commercialNotifyIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "commercial_alipay_notify_ip", Limit: 3000, Window: time.Minute, Burst: 500,
	})
	cloudWorkerCreateUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "cloud_worker_create_user", Limit: 3, Window: 10 * time.Minute, Burst: 1,
	})
	cloudWorkerReadUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "cloud_worker_read_user", Limit: 120, Window: time.Minute, Burst: 10,
	})
	cloudWorkerActionUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "cloud_worker_action_user", Limit: 20, Window: 10 * time.Minute, Burst: 4,
	})
	cloudWorkerSubtreeUserLimit := func(next http.HandlerFunc) http.HandlerFunc {
		readLimited := cloudWorkerReadUserLimit(next)
		actionLimited := cloudWorkerActionUserLimit(next)
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodPost || r.Method == http.MethodDelete {
				actionLimited(w, r)
				return
			}
			readLimited(w, r)
		}
	}

	// HTTP routes
	mux := http.NewServeMux()

	// Health check endpoints (no auth required)
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("OK"))
	})

	mux.HandleFunc("/ready", func(w http.ResponseWriter, r *http.Request) {
		health := db.HealthCheck()
		w.Header().Set("Content-Type", "application/json")
		if health["status"] == "healthy" {
			w.WriteHeader(http.StatusOK)
		} else {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		json.NewEncoder(w).Encode(health)
	})

	// Auth
	mux.HandleFunc("/api/auth/send-code", chainHTTP(userHandler.HandleSendCode, authSendCodeIPLimit, authSendCodeEmailLimit))
	mux.HandleFunc("/api/auth/reset-password/send-code", chainHTTP(userHandler.HandleResetPasswordSendCode, authResetCodeIPLimit, authResetCodeEmailLimit))
	mux.HandleFunc("/api/auth/reset-password", chainHTTP(userHandler.HandleResetPassword, authResetPasswordIPLimit, authResetPasswordEmailLimit))
	mux.HandleFunc("/api/auth/register", chainHTTP(userHandler.HandleRegister, authRegisterIPLimit, authRegisterEmailLimit, authRegisterUsernameLimit))
	mux.HandleFunc("/api/auth/login", chainHTTP(userHandler.HandleLogin, authLoginIPLimit, authLoginAccountLimit))

	// Account center (service-to-service auth)
	mux.HandleFunc("/api/account/introspect", accountCenterHandler.HandleIntrospect)
	mux.HandleFunc("/api/account/users/", accountCenterHandler.HandleGetUser)
	mux.HandleFunc("/api/account/commercial-ops/overview", commercialOpsHandler.HandleOverview)
	mux.HandleFunc("/api/account/commercial-ops/compute-ops", commercialOpsHandler.HandleComputeOps)
	mux.HandleFunc("/local/account-admin/compute-ops", commercialOpsHandler.HandleLocalComputeOps)
	mux.HandleFunc("/api/account/commercial-ops/beta-ops", commercialOpsHandler.BetaOpsReadHandler(betaOps))
	mux.HandleFunc("/api/account/commercial-ops/records", commercialOpsHandler.HandleRecords)
	mux.HandleFunc("/api/account/commercial-ops/plans", commercialOpsHandler.HandlePlans)
	mux.HandleFunc("/api/account/commercial-ops/invites", commercialOpsHandler.HandleInvites)
	mux.HandleFunc("/api/account/commercial-ops/grants", commercialOpsHandler.HandleGrants)
	mux.HandleFunc("/api/account/commercial-ops/cloud-worker-credits", commercialOpsHandler.HandleCloudWorkerCredits)
	mux.HandleFunc("/api/account/commercial-ops/cloud-worker-provision", commercialOpsHandler.HandleCloudWorkerProvision)
	mux.HandleFunc("/api/account/commercial-ops/cloud-workers", commercialOpsHandler.HandleCloudWorkers)
	mux.HandleFunc("/api/account/commercial-ops/cloud-workers/import", commercialOpsHandler.HandleCloudWorkerImport)
	mux.HandleFunc("/api/account/commercial-ops/cloud-workers/billing", commercialOpsHandler.HandleCloudWorkerBilling)
	mux.HandleFunc("/api/account/commercial-ops/adjustments", commercialOpsHandler.HandleAdjustments)
	mux.HandleFunc("/api/account/commercial-ops/model-credit-grants", commercialOpsHandler.HandleModelCreditGrants)
	mux.HandleFunc("/api/account/commercial-ops/model-credit-balance", commercialOpsHandler.HandleModelCreditBalance)
	mux.HandleFunc("/api/account/commercial-ops/actions", commercialOpsHandler.HandleActions)
	mux.HandleFunc("/api/account/commercial-ops/baseline-repair", commercialOpsHandler.HandleBaselineRepair)
	mux.HandleFunc("/api/account/commercial-ops/auto-renew", commercialOpsHandler.HandleAutoRenew)
	mux.HandleFunc("/api/account/commercial-ops/users", commercialOpsHandler.HandleUsers)
	mux.HandleFunc("/api/account/commercial-ops/orders", commercialOpsHandler.HandleOrders)
	mux.HandleFunc("/api/account/commercial-ops/order-refunds", commercialOpsHandler.HandleOrderRefund)
	mux.HandleFunc("/api/account/commercial-ops/relay-dry-run", commercialOpsHandler.HandleRelayDryRun)
	mux.HandleFunc("/api/account/commercial-ops/relay-sync", commercialOpsHandler.HandleRelaySync)
	mux.HandleFunc("/local/account-admin", accountAdminHandler.HandlePage)
	mux.HandleFunc("/local/account-admin/", accountAdminHandler.HandlePage)
	mux.HandleFunc("/local/account-admin/users", accountAdminHandler.HandleUserLookup)
	mux.HandleFunc("/local/account-admin/users/list", accountAdminHandler.HandleUserList)
	mux.HandleFunc("/local/account-admin/users/search", accountAdminHandler.HandleUserSearch)
	mux.HandleFunc("/local/account-admin/users/state", accountAdminHandler.HandleUserState)
	mux.HandleFunc("/local/account-admin/services", accountAdminHandler.HandleServices)
	mux.HandleFunc("/local/account-admin/services/revoke", accountAdminHandler.HandleRevokeService)
	mux.HandleFunc("/local/account-admin/commercial/plans", accountAdminHandler.HandleCommercialPlans)
	mux.HandleFunc("/local/account-admin/commercial/invites", accountAdminHandler.HandleCommercialInvites)
	mux.HandleFunc("/local/account-admin/commercial/grants", accountAdminHandler.HandleCommercialGrant)
	mux.HandleFunc("/local/account-admin/commercial/cloud-worker-credits", accountAdminHandler.HandleCloudWorkerCredits)
	mux.HandleFunc("/local/account-admin/commercial/adjustments", accountAdminHandler.HandleCommercialAdjustment)
	mux.HandleFunc("/local/account-admin/commercial/auto-renew", accountAdminHandler.HandleCommercialAutoRenew)
	mux.HandleFunc("/local/account-admin/commercial/users", accountAdminHandler.HandleCommercialUserSummary)
	mux.HandleFunc("/local/account-admin/commercial/relay-dry-run", accountAdminHandler.HandleCommercialRelayDryRun)
	mux.HandleFunc("/local/account-admin/commercial/relay-sync", accountAdminHandler.HandleCommercialRelaySync)
	mux.HandleFunc("/local/account-admin/commercial/orders", accountAdminHandler.HandleCommercialOrders)
	mux.HandleFunc("/local/account-admin/commercial/order-refunds", accountAdminHandler.HandleCommercialOrderRefund)
	mux.HandleFunc("/local/tutorial-admin", tutorialTaskHandler.HandleAdminPage)
	mux.HandleFunc("/local/tutorial-admin/", tutorialTaskHandler.HandleAdminPage)
	mux.HandleFunc("/local/tutorial-admin/tasks", tutorialTaskHandler.HandleAdminTasks)
	mux.HandleFunc("/local/tutorial-admin/upload", chainHTTP(tutorialTaskHandler.HandleAdminUpload, uploadIPLimit))

	// Friends (require auth — JWT or API Key for bot access)
	authWithDB := server.AuthMiddlewareWithDB(db)
	deviceConnectorUploadAuth := server.DeviceConnectorUploadAuthWithDB(db, hub)
	jwtAuthWithDB := server.JWTAuthMiddlewareWithDB(db)
	ownerAuthWithDB := server.OwnerMiddlewareWithDB(db)
	betaOpsIPLimit := httpLimiter.LimitIP(server.HTTPRateLimitConfig{
		Name: "beta-ops-pages-ip", Limit: 180, Window: time.Minute, Burst: 40,
	})
	betaOpsUserLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{
		Name: "beta-ops-pages-user", Limit: 30, Window: time.Minute, Burst: 12,
	})
	mux.HandleFunc("/api/beta-ops/page-events", chainHTTP(betaOps.HandlePageEvents, betaOpsIPLimit, ownerAuthWithDB, betaOpsUserLimit))
	mux.HandleFunc("/api/user-referrals", ownerAuthWithDB(userHandler.HandleUserReferrals))
	mux.HandleFunc("/api/user-referrals/codes", ownerAuthWithDB(userHandler.HandleUserReferrals))
	mux.HandleFunc("/api/user-referrals/onboarding", ownerAuthWithDB(userHandler.HandleUserReferrals))
	botAPIKeyAuthWithDB := server.BotAPIKeyMiddlewareWithDB(db)
	adminAuthWithDB := server.AdminMiddlewareWithDB(db)

	// Relay usage admin portal (internal; session-cookie-first + JWT fallback,
	// whitelist-only, guarded proxy)
	relayAdminHandler := server.NewRelayAdminProxyHandler(server.RelayAdminConfigFromEnv(), commercialRelayManagedStore)
	relayAdminAuth := relayAdminHandler.AuthMiddleware(jwtAuthWithDB)
	mux.HandleFunc("/api/admin/relay/access", relayAdminAuth(relayAdminHandler.HandleAccess))
	accountAdminPortal := relayAdminAuth(relayAdminHandler.AccountAdminPortal(accountAdminHandler))
	mux.HandleFunc(server.ComputeOpsPortalPath, accountAdminPortal)
	mux.HandleFunc(server.AccountAdminPortalPath, accountAdminPortal)
	mux.HandleFunc(server.AccountAdminPortalPath+"/", accountAdminPortal)
	mux.HandleFunc("/api/admin/relay/", relayAdminAuth(relayAdminHandler.HandleProxy))

	mux.HandleFunc("/api/friends", authWithDB(friendHandler.HandleGetFriends))
	mux.HandleFunc("/api/friends/pending", authWithDB(friendHandler.HandleGetPendingRequests))
	mux.HandleFunc("/api/friends/request", authWithDB(friendHandler.HandleSendRequest))
	mux.HandleFunc("/api/friends/accept", authWithDB(friendHandler.HandleAcceptRequest))
	mux.HandleFunc("/api/friends/reject", authWithDB(friendHandler.HandleRejectRequest))
	mux.HandleFunc("/api/friends/block", authWithDB(friendHandler.HandleBlock))
	mux.HandleFunc("/api/friends/remove", authWithDB(friendHandler.HandleRemoveFriend))

	// User search
	mux.HandleFunc("/api/users/search", authWithDB(friendHandler.HandleSearchUsers))

	// User profile (require auth — JWT or API Key)
	yearReviewHandler := server.NewYearReviewHandlerFromEnv(db)
	mux.HandleFunc("/api/me", authWithDB(userHandler.HandleMe))
	mux.HandleFunc("/api/me/update", jwtAuthWithDB(userHandler.HandleUpdateMe))
	mux.HandleFunc("/api/me/year-review", jwtAuthWithDB(yearReviewHandler.HandleMyYearReview))

	// Messages (require auth — JWT or API Key for bot access)
	mux.HandleFunc("/api/messages/send", authWithDB(msgHandler.HandleSendMessage))
	mux.HandleFunc("/api/messages/search", authWithDB(msgHandler.HandleSearchMessages))
	mux.HandleFunc("/api/messages", authWithDB(msgHandler.HandleGetMessages))
	mux.HandleFunc("/api/artifact-context/snapshots", jwtAuthWithDB(artifactContextSnapshotHandler.HandleUserSnapshots))
	mux.HandleFunc("/api/artifact-tasks", jwtAuthWithDB(artifactTaskHandler.HandleUserTasks))
	mux.HandleFunc("/api/artifact-runtime", jwtAuthWithDB(artifactRuntimeHandler.HandleUser))
	mux.HandleFunc("/api/stt/sessions", jwtAuthWithDB(sttHandler.HandleSession))
	mux.HandleFunc("/api/stt/realtime", sttHandler.HandleRealtime)
	mux.HandleFunc("/api/push/ios/config", jwtAuthWithDB(nativePushService.HandleStatus))
	mux.HandleFunc("/api/push/ios/registrations", chainHTTP(nativePushService.HandleRegistration, jwtAuthWithDB, pushSubscriptionUserLimit))
	mux.HandleFunc("/api/push/ios/activities", chainHTTP(nativeSurfaceHandler.HandleActivities, jwtAuthWithDB, pushSubscriptionUserLimit))
	mux.HandleFunc("/api/push/ios/surfaces", chainHTTP(nativeSurfaceHandler.HandleSurfaces, jwtAuthWithDB, pushSubscriptionUserLimit))
	mux.HandleFunc("/api/push/ios/snapshot", nativeSurfaceHandler.HandleSnapshot)
	mux.HandleFunc("/api/push/ios/test", chainHTTP(nativePushService.HandleTest, jwtAuthWithDB, pushTestUserLimit))
	mux.HandleFunc("/api/push/config", pushNotificationService.HandleStatus)
	mux.HandleFunc("/api/push/subscriptions", chainHTTP(
		pushNotificationService.HandleSubscription,
		jwtAuthWithDB,
		pushSubscriptionUserLimit,
	))
	mux.HandleFunc("/api/push/test", chainHTTP(
		pushNotificationService.HandleTest,
		jwtAuthWithDB,
		pushTestUserLimit,
	))
	mux.HandleFunc("/api/conversations", authWithDB(conversationHandler.Handle))
	mux.HandleFunc("/api/conversations/task-counts", jwtAuthWithDB(conversationHandler.HandleTaskCounts))
	mux.HandleFunc("/api/conversations/fork", server.JWTAuthMiddlewareWithDB(db)(conversationHandler.HandleFork))
	mux.HandleFunc("/api/bot/session-forks", server.BotAPIKeyMiddlewareWithDB(db)(conversationHandler.HandleBotFork))
	mux.HandleFunc("/api/bot/session-forks/complete", server.BotAPIKeyMiddlewareWithDB(db)(conversationHandler.HandleForkComplete))
	mux.HandleFunc("/api/conversations/notification-preferences", authWithDB(conversationHandler.HandleNotificationPreference))
	mux.HandleFunc("/api/projects", authWithDB(projectHandler.HandleProjects))
	mux.HandleFunc("/api/projects/topic", authWithDB(projectHandler.HandleProjectTopic))
	mux.HandleFunc("/api/artifacts", jwtAuthWithDB(cloudArtifactHandler.Handle))
	mux.HandleFunc("/api/artifacts/", jwtAuthWithDB(cloudArtifactHandler.Handle))
	if workbenches, ok := db.(store.PersonalWorkbenchStore); ok {
		workbench := server.NewPersonalWorkbenchHandler(workbenches)
		mux.HandleFunc("POST /api/artifacts/personal-workbench/open", ownerAuthWithDB(workbench.Open))
		mux.HandleFunc("PUT /api/artifacts/personal-workbench/{app_id}", ownerAuthWithDB(workbench.Save))
	}
	mux.HandleFunc("POST /api/artifacts/launch", jwtAuthWithDB(artifactLaunchHandler.HandleLaunch))
	mux.HandleFunc("POST /api/artifacts/annotations", jwtAuthWithDB(artifactOpenBindingHandler.HandleAnnotations))
	mux.HandleFunc("GET /api/artifacts/annotation-access", jwtAuthWithDB(artifactOpenBindingHandler.HandleAnnotationAccess))
	mux.HandleFunc("PUT /api/artifacts/annotation-access", jwtAuthWithDB(artifactOpenBindingHandler.HandleAnnotationAccess))
	mux.HandleFunc("GET /api/artifacts/annotation-access/{app}", jwtAuthWithDB(artifactOpenBindingHandler.HandleArtifactReviewAccess))
	mux.HandleFunc("POST /api/artifacts/annotation-access/{app}", jwtAuthWithDB(artifactOpenBindingHandler.HandleArtifactReviewAccess))
	mux.HandleFunc("GET /api/artifacts/annotation-access/{app}/{section}", jwtAuthWithDB(artifactOpenBindingHandler.HandleArtifactReviewAccess))
	mux.HandleFunc("DELETE /api/artifacts/open-bindings/{open_ref}", jwtAuthWithDB(artifactOpenBindingHandler.HandleRevoke))
	mux.HandleFunc("POST /api/files/open-bindings", jwtAuthWithDB(fileOpenBindingHandler.HandleOpenBinding))
	mux.HandleFunc("POST /api/files/annotations", jwtAuthWithDB(fileOpenBindingHandler.HandleAnnotations))
	mux.HandleFunc("DELETE /api/files/open-bindings/{open_ref}", jwtAuthWithDB(fileOpenBindingHandler.HandleRevoke))
	mux.HandleFunc("POST /api/files/version-bindings", jwtAuthWithDB(fileVersionBindingHandler.Handle))
	mux.HandleFunc("GET /api/files/version-bindings", jwtAuthWithDB(fileVersionBindingHandler.Handle))
	mux.HandleFunc("GET /api/artifacts/identity", artifactIdentityHandler.HandleIdentity)
	// The apps routes sit next to the other artifact routes and are more specific
	// than the /api/artifacts/ subtree above, which would otherwise read "apps"
	// as an artifact id.
	//
	// Unlike the launch route, these accept a bot API key as well as a login,
	// because ownership is taken from whoever calls: a bot publishing with its own
	// key gets an application under its own uid, which is the only thing its
	// sidebar lists. With a login the application would be owned by the person,
	// and no bot's sidebar would ever show it.
	mux.HandleFunc("/api/artifacts/apps", authWithDB(artifactAppsHandler.HandleApps))
	mux.HandleFunc("/api/artifacts/apps/", authWithDB(artifactAppsHandler.HandleApps))
	// Strictly opt-in Artifact V2 thin adapter (completely inactive when CATSCO_ARTIFACT_V2_URL is unset).
	if artifactV2Handler := server.NewArtifactV2HandlerFromEnv(db, hub, conversationHandler); artifactV2Handler.Enabled() {
		userHandler.SetArtifactV2Enabled(true)
		hub.SetArtifactV2SidebarResolver(artifactV2Handler)
		artifactV2Handler.RegisterRoutes(mux)
	}
	mux.HandleFunc("/api/agents", jwtAuthWithDB(agentHandler.HandleListAgents))
	// Service-agents invocation surface (MCP over Streamable HTTP; design §3.3).
	// Registered only when the configured platform store supports service-agent
	// orchestration (both PG and MySQL adapters do).
	if serviceAgentStore, ok := db.(store.ServiceAgentStore); ok {
		serviceAgentsMCPHandler := server.NewServiceAgentsMCPHandler(serviceAgentStore)
		serviceAgentsMCPHandler.SetComputeSnapshotPath(os.Getenv("CATSCOMPANY_COMPUTE_SLURM_SNAPSHOT_FILE"))
		computeStore, _ := db.(store.ComputeTaskStore)
		computeTasks, err := server.NewComputeTaskHandlerFromEnv(computeStore)
		if err != nil {
			log.Fatalf("configure compute tasks: %v", err)
		}
		if computeTasks != nil {
			serviceAgentsMCPHandler.SetComputeTasks(computeTasks)
			computeTasks.RegisterRoutes(mux, jwtAuthWithDB)
			// 报价目录与镜像/数据清单由运维直接改文件；热加载让复核或补镜像
			// 不必重启 server（重启会把 worker 的进度写入打进退避窗口）。
			go computeTasks.WatchCatalog(30 * time.Second)
			// 排队超时：确认后既没等到容量也没被 worker 领走的任务，到点整体取消并
			// 全额退预占。没有它，一次长时间排队就会静默扣着用户额度。
			if expiryStore, ok := db.(store.ComputeTaskQueueExpiryStore); ok {
				go server.RunComputeTaskQueueReaper(expiryStore, computeTasks.QueueTimeout())
			} else {
				log.Printf("compute task queue expiry disabled: store does not implement ComputeTaskQueueExpiryStore")
			}
			// 无进展巡检：worker 每 4 秒续租并写进度，超过 15 分钟既没续租也没
			// 进度就说明没有 worker 在处理。还没进 Slurm 的任务重新排队让别的
			// worker 接着跑；已经跑起来的只告警，绝不因重排触发排队超时误杀。
			if stallStore, ok := db.(store.ComputeTaskStallStore); ok {
				go server.RunComputeTaskStallWatch(stallStore, 15*time.Minute, time.Minute)
			} else {
				log.Printf("compute task stall watch disabled: store does not implement ComputeTaskStallStore")
			}
		}
		rentalStore, _ := db.(store.ECSRentalStore)
		ecsRentals, err := server.NewECSRentalHandlerFromEnv(rentalStore)
		if err != nil {
			log.Fatalf("configure ECS rental: %v", err)
		}
		if ecsRentals != nil {
			rentalCtx, stopRentals := context.WithCancel(context.Background())
			defer stopRentals()
			ecsRentals.SetJobStorage(taskStorage)
			ecsRentals.UseChatLinks(uploadHandler)
			statusIP := httpLimiter.LimitIP(server.HTTPRateLimitConfig{Name: "ecs_status_ip", Limit: 600, Window: time.Minute, Burst: 40})
			statusUser := httpLimiter.LimitUser(server.HTTPRateLimitConfig{Name: "ecs_status_user", Limit: 120, Window: time.Minute, Burst: 12})
			mux.HandleFunc("GET /api/ecs-rentals/status", chainHTTP(ecsRentals.HandleECSStatus, statusIP, ownerAuthWithDB, statusUser))
			discardIP := httpLimiter.LimitIP(server.HTTPRateLimitConfig{Name: "ecs_discard_ip", Limit: 120, Window: time.Minute, Burst: 20})
			discardUser := httpLimiter.LimitUser(server.HTTPRateLimitConfig{Name: "ecs_discard_user", Limit: 20, Window: time.Minute, Burst: 6})
			mux.HandleFunc("POST /api/ecs-rentals/discard-release", chainHTTP(ecsRentals.HandleDiscardRelease, discardIP, ownerAuthWithDB, discardUser))
			if taskInputs {
				inputIP := httpLimiter.LimitIP(server.HTTPRateLimitConfig{Name: "task_input_ip", Limit: 300, Window: time.Minute, Burst: 40})
				inputUser := httpLimiter.LimitUser(server.HTTPRateLimitConfig{Name: "task_input_user", Limit: 120, Window: time.Minute, Burst: 20})
				mux.HandleFunc("/api/task-inputs", chainHTTP(ecsRentals.HandleTaskInput, inputIP, jwtAuthWithDB, inputUser))
				go ecsRentals.RunTaskInputCleanup(rentalCtx)
			}
			serviceAgentsMCPHandler.SetECSRentals(ecsRentals)
			go ecsRentals.Run(rentalCtx, hub)
		}
		// Cats 算力任务的终态回执投递（独立于 service_run_receipts：算力任务不走
		// service_runs）。回执在 FinishComputeTask 的同一事务里入箱，这里周期扫描
		// 兜底 + worker finish 成功后由同一个 deliverer 的 Kick 立即投递。
		if receiptStore, ok := db.(store.ComputeTaskReceiptStore); ok {
			computeReceiptDeliverer := server.NewComputeTaskReceiptDeliverer(receiptStore, hub)
			go computeReceiptDeliverer.Start(5 * time.Second)
			if computeTasks != nil {
				computeTasks.SetReceiptKicker(computeReceiptDeliverer)
			}
		} else if computeTasks != nil {
			log.Printf("compute task receipt delivery disabled: store does not implement ComputeTaskReceiptStore")
		}
		// 会话与 server 实例的回收：SessionTimeout 关掉空闲会话，reaper 再把没有
		// 会话的 server 摘出注册表（否则要等下一次清单变更才释放）。
		serviceAgentsMCPHandler.StartLiveServerReaper(context.Background(), 0)
		// 三级可见性（公开/好友/自用）里的「好友」需要一个关系源；
		// 未注入时 friends 级应用只对发布者自己可见（fail-closed，不会变成公开）。
		if friendReader, ok := db.(server.ServiceAgentFriendReader); ok {
			serviceAgentsMCPHandler.SetFriendReader(friendReader)
		}
		// 好友关系变了 → 在线 MCP 会话要重算工具集（list_changed）：
		// 「好友可见」的应用增删都发生在好友关系变化的那一刻，不推就只等到重连才生效。
		friendHandler.SetCatalogNotifier(serviceAgentsMCPHandler)
		balanceChecker := server.NewServiceBalanceCheckerFromEnv()
		// 待扣金额（外部 runner 已跑但还没结算的部分）也要算进已用额度，
		// 否则没结算前调用方可以绕过预算反复调。
		if pendingReader, ok := db.(server.ServicePendingChargeReader); ok {
			balanceChecker.SetPendingChargeReader(pendingReader)
		}
		serviceAgentsMCPHandler.SetBalanceChecker(balanceChecker)
		// bot 身份（设计 P1b）：tools/call 可携带 bot_uid，校验 owner==caller 与
		// bot 定义的 serviceAgents 清单，并把 caller_bot_uid 落进会话。
		if botIdentity, ok := db.(server.ServiceAgentBotIdentity); ok {
			serviceAgentsMCPHandler.SetBotIdentity(botIdentity)
		}
		// 外部执行后端（设计 §4.4）：声明 runner.type=http 的 agent 由平台转发执行。
		externalRunner := server.NewServiceExternalRunnerFromEnv(serviceAgentStore)
		serviceAgentsMCPHandler.SetExternalRunner(externalRunner)
		// 进程重启后把「已创建但没转发成功」的外部 run 重新派发（否则永远卡在 submitted）。
		externalRunner.StartPendingRecovery(time.Minute, 10*time.Second)
		// bot-as-tool（runner.type=bot）：把 run 交给另一个 bot 执行，天生异步。
		// 需要消息读写 + 推送，所以传完整 store（不是 ServiceAgentStore 子集）；
		// 缺能力时构造结果为 nil，该能力自动关闭（老部署/测试替身不受影响）。
		if botRunner := server.NewServiceBotRunner(db, hub); botRunner != nil {
			// 谁能调这个应用由可见性（公开/好友/自用）决定，runner 只管执行 ——
			// 不再单独限制 bot 归属：两套授权规则会互生矛盾。
			serviceAgentsMCPHandler.SetBotRunner(botRunner)
		}
		mux.HandleFunc("/api/mcp", jwtAuthWithDB(serviceAgentsMCPHandler.ServeHTTP))
		// 应用目录管理 API（设计 §3.3-9 目录与订阅）：网页 cats 的目录/管理界面数据面；
		// 清单跟账号，变更即时同步在线 MCP 会话（list_changed）。
		// 内测门（2026-10-16）：仅白名单 uid（CATSCO_SERVICE_CATALOG_UID_WHITELIST）可用。
		catalogHandler := server.NewServiceAgentCatalogHandlerFromEnv(serviceAgentStore)
		catalogHandler.SetSubscriptionNotifier(serviceAgentsMCPHandler)
		if friendReader, ok := db.(server.ServiceAgentFriendReader); ok {
			catalogHandler.SetFriendReader(friendReader)
		}
		mux.HandleFunc("GET /api/service-agents/catalog/access", jwtAuthWithDB(catalogHandler.HandleAccess))
		mux.HandleFunc("GET /api/service-agents/catalog", jwtAuthWithDB(catalogHandler.HandleCatalog))
		// 「我的应用」：含已下架，只有本人看得到（目录接口仍只列 active）。
		mux.HandleFunc("GET /api/service-agents/mine", jwtAuthWithDB(catalogHandler.HandleMine))
		mux.HandleFunc("PUT /api/service-agents/{slug}/subscription", jwtAuthWithDB(catalogHandler.HandleAdd))
		mux.HandleFunc("DELETE /api/service-agents/{slug}/subscription", jwtAuthWithDB(catalogHandler.HandleRemove))
		// 自述建议：只有「丢弃」这一个动作。采纳 = 面板预填编辑表单 + 人点发布，
		// 不开第二条改动线上文案的写入路径。
		mux.HandleFunc("DELETE /api/service-agents/{slug}/self-intro", jwtAuthWithDB(catalogHandler.HandleDismissSelfIntro))
		// 用户自助上架（设计 §4.3 P2）：JWT + 同一套内测白名单；首次发布占位 owner，
		// 之后仅本人可继续发版；平台内部 slug 不可抢占。
		publishHandler := server.NewServiceAgentPublishHandlerFromEnv(serviceAgentStore)
		// bot-as-tool：把 bot 分享成工具时，工具标签默认取 bot 自己的自我介绍。
		if botProfiles, ok := db.(server.ServiceBotProfileReader); ok {
			publishHandler.SetBotProfiles(botProfiles)
		}
		// bot-as-tool 安全闸：runner.bot_uid 必须是自己名下的 bot。
		// 线上装配必须走到这一行 —— 少了它，「把别人的 bot 包装成自己的工具上架」就是敞开的。
		if botOwners, ok := db.(server.ServiceBotOwnerReader); ok {
			publishHandler.SetBotOwners(botOwners)
		}
		// 下架/上架都会改变目录可见性 → 让在线 MCP 会话立即收到 list_changed。
		publishHandler.SetCatalogNotifier(serviceAgentsMCPHandler)
		mux.HandleFunc("POST /api/service-agents/publish", jwtAuthWithDB(publishHandler.HandlePublish))
		// 收回分享（下架）：只有发布者本人能操作；重新发布同一 slug 即重新上架。
		mux.HandleFunc("DELETE /api/service-agents/{slug}", jwtAuthWithDB(publishHandler.HandleUnpublish))
		// 彻底删除：只对「已下架」的应用开放（先收回再删，留一次反悔）。
		mux.HandleFunc("DELETE /api/service-agents/{slug}/purge", jwtAuthWithDB(publishHandler.HandlePurge))
		// Orchestration internal API for runtime instances (design §4.3; instances
		// reach it over the shared VPC). Authn = per-instance bearer token
		// (CATS_SERVICE_INSTANCE_TOKEN); service tokens are minted on claim with
		// CATS_SERVICE_TOKEN_SECRET, exp=+4h. The reaper reclaims expired leases
		// so another instance can resume from the latest checkpoint.
		serviceOrchestrator := server.NewServiceRunOrchestratorFromEnv(serviceAgentStore)
		serviceOrchestrator.RegisterRoutes(mux)
		// per-user worker 凭据：worker 跑在用户自己机器上，凭据只能认领
		// 「自己名下应用」的 run（不再把全局实例 token 发给用户）。
		if workerTokenStore, ok := db.(store.ServiceWorkerTokenStore); ok {
			serviceOrchestrator.SetWorkerTokenStore(workerTokenStore)
			credentialHandler := server.NewServiceWorkerCredentialHandlerFromEnv(workerTokenStore)
			mux.HandleFunc("GET /api/service-worker/credentials", jwtAuthWithDB(credentialHandler.HandleList))
			mux.HandleFunc("POST /api/service-worker/credentials", jwtAuthWithDB(credentialHandler.HandleCreate))
			mux.HandleFunc("DELETE /api/service-worker/credentials/{id}", jwtAuthWithDB(credentialHandler.HandleRevoke))
		}
		// 账号登录态 → 短期 worker 券：桌面端拉起 worker 时在进程内交给它，
		// 用户不需要看见/复制任何密钥（券只能接单，换不出账号权限）。
		workerSessionHandler := server.NewServiceWorkerSessionHandlerFromEnv()
		mux.HandleFunc("POST /api/service-worker/session", jwtAuthWithDB(workerSessionHandler.HandleCreate))
		go serviceOrchestrator.StartReaper(15 * time.Second)
		// Lifecycle write-back delivery (design §3.3-2/§4.8-2): receipts persisted
		// in the same transaction as terminal run transitions are pushed to the
		// caller's live connections; offline receipts are retained and retried.
		receiptDeliverer := server.NewServiceRunReceiptDeliverer(serviceAgentStore, hub)
		serviceOrchestrator.SetReceiptKicker(receiptDeliverer)
		go receiptDeliverer.Start(5 * time.Second)
		// run 级账本（设计 §4.5）：谁调用谁付费、按量给。补账扫描 + 结算闭环。
		ledgerWriter := server.NewServiceRunLedgerWriterFromEnv(serviceAgentStore)
		// 有 relay admin 配置时，把 pending_credit（http / mcp / worker runner）
		// 真扣到调用方在 relay 的当月用量上；没配置就只记账不动钱。
		if charger := server.NewRelayAdminClientFromEnv(); charger != nil {
			ledgerWriter.SetCharger(charger)
		}
		go ledgerWriter.Start(30 * time.Second)
	} else {
		log.Printf("service agents MCP endpoint disabled: store does not implement ServiceAgentStore")
	}
	mux.HandleFunc("POST /api/agents/{uid}/knowledge/handoff", jwtAuthWithDB(agentHandler.IssueKnowledgeWikiHandoff))
	mux.HandleFunc("GET /api/agents/{uid}/knowledge/manifest", agentHandler.WikiAuth(agentHandler.HandleKnowledgeWikiManifest, jwtAuthWithDB(agentHandler.HandleKnowledgeWikiManifest)))
	mux.HandleFunc("GET /api/agents/{uid}/knowledge/ws-ticket", agentHandler.WikiAuth(agentHandler.HandleKnowledgeWikiWebSocketTicket, jwtAuthWithDB(agentHandler.HandleKnowledgeWikiWebSocketTicket)))
	mux.HandleFunc("POST /wiki/handoff", agentHandler.HandleKnowledgeWikiHandoff)
	dailyNotesHandler := server.NewDailyNotesHandler(db, os.Getenv("CATSCO_DAILY_NOTES_BASE_URL"))
	mux.HandleFunc("POST /api/agents/{uid}/daily-notes", jwtAuthWithDB(dailyNotesHandler.HandleQuery))
	mux.HandleFunc("POST /api/agents/{uid}/memory-sources", jwtAuthWithDB(dailyNotesHandler.HandleMemoryRead))
	wikiMemoryHandler := server.NewWikiMemoryHandler(db, hub, os.Getenv("CATSCO_WIKI_MEMORY_BASE_URL"), os.Getenv("CATSCO_WIKI_MEMORY_TOKEN"))
	wikiCatalogCtx, stopWikiCatalogSync := context.WithCancel(context.Background())
	defer stopWikiCatalogSync()
	go wikiMemoryHandler.RunCatalogSync(wikiCatalogCtx)
	mux.HandleFunc("GET /api/memories/availability", jwtAuthWithDB(wikiMemoryHandler.HandleAvailability))
	mux.HandleFunc("GET /api/agents/{uid}/memories", jwtAuthWithDB(wikiMemoryHandler.HandleCatalog))
	mux.HandleFunc("GET /api/agents/{uid}/memories/{id}", jwtAuthWithDB(wikiMemoryHandler.HandleDocument))
	mux.HandleFunc("POST /api/bot/wiki-injections", botAPIKeyAuthWithDB(wikiMemoryHandler.HandlePublishInjection))
	mux.HandleFunc("GET /api/agents/{uid}/wiki-injections/{event}", jwtAuthWithDB(wikiMemoryHandler.HandleInjection))
	mux.HandleFunc("PUT /api/agents/{uid}/wiki-injections/{event}", jwtAuthWithDB(wikiMemoryHandler.HandleInjection))
	mux.HandleFunc("POST /internal/memory/wiki-injection-feedback", wikiMemoryHandler.HandleInjectionFeedback)
	mux.HandleFunc("/api/agents/", jwtAuthWithDB(cloudArtifactHandler.HandleAgentArtifacts))
	mux.HandleFunc("GET /api/workbench/files", jwtAuthWithDB(cloudArtifactHandler.HandleWorkbenchFiles))
	mux.HandleFunc("/api/topics/", jwtAuthWithDB(cloudArtifactHandler.HandleTopicFiles))
	mux.HandleFunc("/api/agents/quota", jwtAuthWithDB(agentHandler.HandleAgentQuota))
	mux.HandleFunc("/api/agents/open", jwtAuthWithDB(agentHandler.HandleOpenAgent))
	mux.HandleFunc("GET /api/cloud-workers", chainHTTP(cloudWorkerHandler.HandleList, jwtAuthWithDB, cloudWorkerReadUserLimit))
	mux.HandleFunc("POST /api/cloud-workers", chainHTTP(cloudWorkerHandler.HandleCreate, jwtAuthWithDB, cloudWorkerCreateUserLimit))
	mux.HandleFunc("/api/cloud-workers/", chainHTTP(cloudWorkerHandler.HandleSub, jwtAuthWithDB, cloudWorkerSubtreeUserLimit))
	mux.HandleFunc("/api/desktop-connect/session", jwtAuthWithDB(desktopConnectHandler.HandleCreateSession))
	mux.HandleFunc("/api/desktop-connect/exchange", desktopConnectHandler.HandleExchange)
	mux.HandleFunc("/api/desktop-connect/status", desktopConnectHandler.HandleStatus)
	mux.HandleFunc("/api/agent-entries", ownerAuthWithDB(channelAgentBindingHandler.HandleAgentEntries))
	mux.HandleFunc("/api/agent-entries/", ownerAuthWithDB(channelAgentBindingHandler.HandleAgentEntryByID))
	mux.HandleFunc("/api/channel-agent-entry/preview", channelAgentBindingHandler.HandleAgentEntryPreview)
	mux.HandleFunc("/api/channel-agent-bindings", ownerAuthWithDB(channelAgentBindingHandler.HandleListAgentChannelBindings))
	mux.HandleFunc("/api/channel-agent-bindings/confirm", channelAgentBindingHandler.HandleConfirmChannelAgentBinding)
	mux.HandleFunc("/api/channel-agent-bindings/resolve", channelAgentBindingHandler.HandleResolveChannelAgentBinding)
	mux.HandleFunc("/api/channel-agent-bindings/link-user", jwtAuthWithDB(channelAgentBindingHandler.HandleLinkChannelAgentBindingUser))
	mux.HandleFunc("/api/channel-agent-bindings/mobile-link", jwtAuthWithDB(channelAgentBindingHandler.HandleCreateChannelIdentityMobileLink))
	mux.HandleFunc("/api/channel-agent-bindings/group-mobile-link", jwtAuthWithDB(channelAgentBindingHandler.HandleCreateChannelGroupMobileLink))
	mux.HandleFunc("/api/channel-private-bindings", jwtAuthWithDB(channelAgentBindingHandler.HandleChannelPrivateBindings))
	mux.HandleFunc("/api/channel-agent-bindings/weixin-clawbot/qrcode-status", jwtAuthWithDB(weixinClawBotHandler.HandleQRCodeStatus))
	mux.HandleFunc("/api/f/", feishuChannelHandler.HandleOAuthShortLink)
	mux.HandleFunc("/api/fn/", feishuChannelHandler.HandleNativeEntryShortLink)
	mux.HandleFunc("/api/channel-agent-bindings/oauth/feishu/start", feishuChannelHandler.HandleOAuthStart)
	mux.HandleFunc("/api/channel-agent-bindings/oauth/feishu/callback", feishuChannelHandler.HandleOAuthCallback)
	mux.HandleFunc("/api/channels/feishu/events", feishuChannelHandler.HandleEvents)
	mux.HandleFunc("/api/channel-agent-entry/weixin-qrcode", weixinChannelHandler.HandleQRCode)
	mux.HandleFunc("/api/channels/weixin/events", weixinChannelHandler.HandleEvents)
	mux.HandleFunc("/api/feedback", chainHTTP(feedbackHandler.HandleCreateFeedback, feedbackIPLimit, authWithDB, feedbackUserLimit))
	if provider, ok := db.(interface{ RecruitingStore() store.RecruitingStore }); ok {
		recruiting, err := server.NewRecruitingHandler(provider.RecruitingStore(), db,
			os.Getenv("CATSCO_RECRUITING_OPENINGS"), os.Getenv("CATSCO_RECRUITING_ADMINS"))
		if err != nil {
			log.Printf("Recruiting endpoints disabled: %v", err)
		} else {
			mux.HandleFunc("GET /api/recruiting/openings", recruiting.HandleOpenings)
			mux.HandleFunc("POST /api/recruiting/applications", recruitingSubmitLimit(recruiting.HandleSubmit))
			mux.HandleFunc("GET /api/recruiting/session", recruiting.HandleSession)
			mux.HandleFunc("POST /api/recruiting/session", chainHTTP(recruiting.HandleSession, authLoginIPLimit, authLoginAccountLimit))
			mux.HandleFunc("DELETE /api/recruiting/session", recruiting.HandleSession)
			mux.HandleFunc("GET /api/recruiting/admin/applications", recruiting.HandleApplications)
			mux.HandleFunc("PATCH /api/recruiting/admin/applications/{id}", recruiting.HandleUpdateStatus)
			mux.HandleFunc("GET /api/recruiting/admin/applications/{id}/attachments/{index}", recruiting.HandleAttachment)
		}
	}
	mux.HandleFunc("/api/relay/config", ownerAuthWithDB(relayConfigHandler.HandleConfig))
	mux.HandleFunc("/api/relay/commercial", ownerAuthWithDB(relayCommercialHandler.HandleSummary))
	mux.HandleFunc("/api/relay/credits", ownerAuthWithDB(modelCreditHandler.HandleAccount))
	mux.HandleFunc("/api/relay/credits/ledger", ownerAuthWithDB(modelCreditHandler.HandleLedger))
	modelCreditEligibilityReader, ok := db.(server.ModelCreditEligibilityReader)
	if !ok {
		log.Fatal("database adapter does not support model credit eligibility reads")
	}
	modelCreditEligibilityHandler := server.NewModelCreditEligibilityHandler(modelCreditEligibilityReader)
	modelCreditEligibilityHandler.SetCommercialModelCatalog(modelCatalog)
	mux.Handle("/internal/relay/credits/eligibility", modelCreditEligibilityHandler)

	mux.HandleFunc("/internal/relay/credits/reserve", modelCreditHandler.HandleInternalMutation)
	mux.HandleFunc("/internal/relay/credits/settle", modelCreditHandler.HandleInternalMutation)
	mux.HandleFunc("/internal/relay/credits/confirm-no-usage", modelCreditHandler.HandleInternalMutation)
	mux.HandleFunc("/internal/relay/credits/release", modelCreditHandler.HandleInternalMutation)
	// 原始任务门禁（Relay → CatsCo）：额度/欠款/权限/单任务保留的判定都在服务端一次
	// 事务里完成，Relay 只把 uid（服务端认证得到）+ action + root task id 递进来。
	if creditTaskStore, ok := db.(store.ModelCreditTaskStore); ok {
		creditTaskHandler := server.NewModelCreditTaskHandler(creditTaskStore)
		mux.Handle("/internal/relay/credit-tasks", creditTaskHandler)
		mux.Handle("/internal/relay/credits/tasks", creditTaskHandler)
	} else {
		log.Printf("model credit task gate disabled: database adapter does not implement ModelCreditTaskStore")
	}
	mux.HandleFunc("/api/relay/invite/redeem", ownerAuthWithDB(relayCommercialHandler.HandleRedeemInvite))
	mux.HandleFunc("/api/relay/commercial/catalog", ownerAuthWithDB(commercialPaymentHandler.HandleCatalog))
	mux.HandleFunc("/api/relay/commercial/orders", chainHTTP(commercialPaymentHandler.HandleOrders, ownerAuthWithDB, limitHTTPMethod(http.MethodPost, commercialOrderUserLimit)))
	mux.HandleFunc("/api/relay/commercial/orders/cancel", chainHTTP(commercialPaymentHandler.HandleCancel, ownerAuthWithDB, commercialOrderCancelUserLimit))
	mux.HandleFunc("/api/relay/commercial/orders/test-confirm", chainHTTP(commercialPaymentHandler.HandleTestConfirm, ownerAuthWithDB, commercialTestPaymentUserLimit))
	mux.HandleFunc("/api/relay/commercial/trial/claim", chainHTTP(commercialPaymentHandler.HandleClaimTrial, ownerAuthWithDB, commercialTrialUserLimit))
	mux.HandleFunc("/api/payments/alipay/notify", commercialNotifyIPLimit(commercialPaymentHandler.HandleAlipayNotify))
	mux.HandleFunc("/api/relay/session", ownerAuthWithDB(relayConfigHandler.HandleSession))
	mux.HandleFunc("/api/relay/key", ownerAuthWithDB(relayKeyHandler.HandleKey))
	mux.HandleFunc("/api/relay/key/rotate", ownerAuthWithDB(relayKeyHandler.HandleRotate))
	mux.HandleFunc("/api/relay/key/reveal", ownerAuthWithDB(relayKeyHandler.HandleReveal))
	mux.HandleFunc("/api/relay/usage", ownerAuthWithDB(relayKeyHandler.HandleUsage))
	groupDeviceShares := server.NewGroupDeviceShareHandler(hub)
	mux.HandleFunc("/api/groups/device-shares", ownerAuthWithDB(groupDeviceShares.HandleShares))
	mux.HandleFunc("/api/groups/device-share-requests", func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "device sharing requests are no longer available", http.StatusGone)
	})
	mux.HandleFunc("/api/devices", authWithDB(deviceHandler.HandleListDevices))
	mux.HandleFunc("/api/conversations/device-selection", ownerAuthWithDB(deviceHandler.HandleConversationSelection))
	mux.HandleFunc("/api/devices/", jwtAuthWithDB(deviceHandler.HandleDeviceByID))
	mux.HandleFunc("/api/devices/register", authWithDB(deviceHandler.HandleRegisterDevice))
	mux.HandleFunc("/api/devices/rpc-status", jwtAuthWithDB(deviceHandler.HandleDeviceRPCStatus))
	mux.HandleFunc("/api/devices/audit", jwtAuthWithDB(deviceConnectorHandler.HandleAudit))
	mux.HandleFunc("/api/device-connectors/pairings", ownerAuthWithDB(deviceConnectorHandler.HandleCreatePairing))
	mux.HandleFunc("/api/device-connectors/pairings/", ownerAuthWithDB(deviceConnectorHandler.HandlePairingByID))
	mux.HandleFunc("/api/device-connectors/enroll", chainHTTP(deviceConnectorHandler.HandleEnroll, deviceConnectorEnrollIPLimit))
	mux.HandleFunc("/api/device-connectors/token/refresh", deviceConnectorHandler.HandleRefreshToken)
	mux.HandleFunc("/api/device-connectors/register", deviceConnectorHandler.HandleRegisterDevice)
	mux.HandleFunc("/api/device-connectors/releases", deviceConnectorHandler.HandleReleases)
	mux.HandleFunc("/api/catsco/desktop-releases", server.HandleCatsCoDesktopReleases)

	// Online status API
	mux.HandleFunc("/api/users/online", jwtAuthWithDB(func(w http.ResponseWriter, r *http.Request) {
		uid := server.UIDFromContext(r.Context())
		onlineList, err := server.BuildOnlineStatusList(db, hub, uid)
		if err != nil {
			server.WriteJSONPublic(w, http.StatusInternalServerError, map[string]string{"error": "failed"})
			return
		}
		server.WriteJSONPublic(w, http.StatusOK, map[string]interface{}{"users": onlineList})
	}))

	// Bot management (admin — legacy)
	mux.HandleFunc("/api/admin/bots", adminAuthWithDB(botHandler.HandleListBots))
	mux.HandleFunc("/api/admin/bots/register", adminAuthWithDB(botHandler.HandleRegisterBot))
	mux.HandleFunc("/api/admin/bots/toggle", adminAuthWithDB(botHandler.HandleToggleBot))
	mux.HandleFunc("/api/admin/bots/rotate-key", adminAuthWithDB(botHandler.HandleRotateAPIKey))
	mux.HandleFunc("/api/admin/bots/stats", adminAuthWithDB(botHandler.HandleBotStats))
	mux.HandleFunc("/api/admin/bots/debug", adminAuthWithDB(botHandler.HandleBotDebugLog))

	// Bot management (user-facing — owner creates/manages their bots)
	mux.HandleFunc("/api/bots", ownerAuthWithDB(botHandler.HandleBotsRouter))
	mux.HandleFunc("/api/bots/api-key", ownerAuthWithDB(botHandler.HandleGetBotAPIKey))
	mux.HandleFunc("/api/bots/invite-code", ownerAuthWithDB(botHandler.HandleBotInviteCode))
	mux.HandleFunc("/api/bots/invite/redeem", chainHTTP(botHandler.HandleRedeemBotInvite, botInviteRedeemIPLimit, jwtAuthWithDB, botInviteRedeemUserLimit))
	mux.HandleFunc("/api/bots/body-status", ownerAuthWithDB(botHandler.HandleGetBotBodyStatus))
	mux.HandleFunc("/api/bots/body-transfer", ownerAuthWithDB(botHandler.HandleTransferBotBody))
	mux.HandleFunc("/api/bots/runtime-credential", ownerAuthWithDB(botHandler.HandleIssueRuntimeCredential))
	mux.HandleFunc("/api/bots/visibility", ownerAuthWithDB(botHandler.HandleSetBotVisibility))
	mux.HandleFunc("/api/bots/skills-visibility", ownerAuthWithDB(botHandler.HandleSetBotSkillsVisibility))
	mux.HandleFunc("/api/bots/avatar", ownerAuthWithDB(botHandler.HandleUpdateBotAvatar))
	mux.HandleFunc("/api/bots/friends", ownerAuthWithDB(botHandler.HandleGetBotFriends))
	mux.HandleFunc("/api/bots/model-config", ownerAuthWithDB(botModelConfigHandler.HandleOwnerConfig))
	mux.HandleFunc("/api/bot/model-config", botAPIKeyAuthWithDB(botModelConfigHandler.HandleRuntimeConfig))
	mux.HandleFunc("/api/bot/model-config/ack", botAPIKeyAuthWithDB(botModelConfigHandler.HandleRuntimeAck))
	mux.HandleFunc("/api/conversations/model", ownerAuthWithDB(conversationModelHandler.HandleOwner))
	mux.HandleFunc("/api/bot/conversation-model", botAPIKeyAuthWithDB(conversationModelHandler.HandleRuntime))
	// Ops-only: bump a bot's desired model-config revision so its device
	// re-applies and picks up server-side catalog descriptor changes (for
	// example the DeepSeek Flash protocol lane). See bot_model_config.go.
	mux.HandleFunc("/api/admin/bots/model-config/reapply", adminAuthWithDB(botModelConfigHandler.HandleAdminReapplyModelConfig))
	mux.HandleFunc("/api/admin/cloud-workers/upgrade/retry", adminAuthWithDB(cloudWorkerHandler.HandleAdminMachineUpgradeRetry))
	mux.HandleFunc("/api/bot/identity", botAPIKeyAuthWithDB(server.HandleBotIdentity))
	mux.HandleFunc("/api/bot/artifact-runtime-config", botAPIKeyAuthWithDB(artifactRuntimeConfigHandler.Handle))
	mux.HandleFunc("/api/bot/artifact-context", botAPIKeyAuthWithDB(artifactContextSnapshotHandler.HandleBotRead))
	mux.HandleFunc("/api/bot/artifact-task", botAPIKeyAuthWithDB(artifactTaskHandler.HandleBotRead))
	mux.HandleFunc("/api/bot/artifact-results", botAPIKeyAuthWithDB(artifactResultHandler.HandleBotResults))
	mux.HandleFunc("/api/bot/artifact-runtime", botAPIKeyAuthWithDB(artifactRuntimeHandler.HandleBot))
	mux.HandleFunc("/api/bots/skill-summaries", ownerAuthWithDB(botDefinitionHandler.OwnerSummarySettings(skillHubProxyHandler)))
	mux.HandleFunc("/api/bots/skill-summary-owner", ownerAuthWithDB(botDefinitionHandler.HandleSummaryOwner))
	mux.HandleFunc("/api/bots/skill-summary-scope", botDefinitionHandler.HandleSummaryScope)
	mux.HandleFunc("/api/bots/definition", ownerAuthWithDB(botDefinitionHandler.HandleOwnerDefinition))
	mux.HandleFunc("/api/bots/definition/model", ownerAuthWithDB(botDefinitionHandler.HandleOwnerModel))
	mux.HandleFunc("/api/bots/definition/prompt", ownerAuthWithDB(botDefinitionHandler.HandleOwnerPrompt))
	annualLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{Name: "annual_report", Limit: 24, Window: time.Minute, Burst: 6})
	mux.HandleFunc("/api/annual-report", ownerAuthWithDB(annualLimit(server.NewAnnualReportHandler(db, conversationHandler, botModelConfigHandler, agentHandler))))
	previewLimit := httpLimiter.LimitUser(server.HTTPRateLimitConfig{Name: "bot_prompt_preview", Limit: 12, Window: time.Minute, Burst: 4})
	mux.HandleFunc("/api/bots/definition/prompt-preview", ownerAuthWithDB(previewLimit(botDefinitionHandler.HandleOwnerPromptPreview)))
	mux.HandleFunc("/api/bots/definition/prompt-visibility", ownerAuthWithDB(botDefinitionHandler.HandleOwnerPromptVisibility))
	mux.HandleFunc("/api/bots/definition/skills", ownerAuthWithDB(botDefinitionHandler.HandleOwnerSkills))
	mux.HandleFunc("/api/bots/definition/service-agents", ownerAuthWithDB(botDefinitionHandler.HandleOwnerServiceAgents))
	mux.HandleFunc("/api/agents/prompt", jwtAuthWithDB(botDefinitionHandler.HandleViewerPrompt))
	mux.HandleFunc("/api/agents/skills", jwtAuthWithDB(botDefinitionHandler.HandleViewerSkills))
	mux.HandleFunc("/api/agents/skill-versions", jwtAuthWithDB(botDefinitionHandler.HandleViewerSkillHistory))
	mux.HandleFunc("/api/skillhub/skills", jwtAuthWithDB(skillHubProxyHandler.HandleSkills))
	mux.HandleFunc("/api/skillhub/skills/", jwtAuthWithDB(skillHubProxyHandler.HandleSkill))
	mux.HandleFunc("/api/skillhub/publisher-profile/sync", jwtAuthWithDB(skillHubProxyHandler.HandlePublisherProfileSync))
	// Presentation editing uses the current human identity, never the selected
	// Bot's credentials. This additive subtree defaults off in production.
	skillHubMarketplaceHandler := server.NewSkillHubMarketplaceHandlerFromEnv(skillHubProxyHandler)
	mux.HandleFunc("/api/skillhub/marketplace/", ownerAuthWithDB(skillHubMarketplaceHandler.Handle))
	// Read-only publication status authenticates an active human internally,
	// including no-store error responses. It cannot create or dispatch work.
	skillHubPublicationReadHandler := server.NewSkillHubPublicationReadHandlerFromEnv(db)
	mux.HandleFunc("/api/skillhub/publications", skillHubPublicationReadHandler.Handle)
	mux.HandleFunc("/api/skillhub/publications/", skillHubPublicationReadHandler.Handle)
	publicationHumanCommit := server.NewSkillHubPublicationHumanCommitHandlerFromEnv(db)
	mux.HandleFunc(server.SkillHubPublicationHumanCommitPrefix, publicationHumanCommit.Handle)
	// Dedicated, default-off service authentication. Never wrap this in human
	// JWT/Bot auth or let the read API issue credentials on its behalf.
	publicationPeer := server.NewSkillHubPublicationPeerHandlerFromEnv(db)
	mux.HandleFunc(server.SkillHubPublicationIntrospectionPath, publicationPeer.Handle)
	mux.HandleFunc(server.SkillHubPublicationCloudReceiptPath, publicationPeer.Handle)
	mux.HandleFunc(server.SkillHubPublicationCommitPermitPath, publicationPeer.Handle)
	mux.HandleFunc(server.SkillHubPublicationDescriptionReleasePermitPath, publicationPeer.Handle)
	mux.HandleFunc("/api/bot/definition", botAPIKeyAuthWithDB(botDefinitionHandler.HandleRuntimeDefinition))
	mux.HandleFunc("/api/bot/definition/skills", botAPIKeyAuthWithDB(botDefinitionHandler.HandleRuntimeSkills))
	mux.HandleFunc("/api/bot/definition/default-prompt", botAPIKeyAuthWithDB(botDefinitionHandler.HandleRuntimeDefaultPrompt))
	mux.HandleFunc("/api/bot/definition/ack", botAPIKeyAuthWithDB(botDefinitionHandler.HandleRuntimeAck))
	mux.HandleFunc("/api/bot/skill-mutations/", botSkillActivationHandler.Handle)

	// Groups (require auth)
	groupHandler := server.NewGroupHandler(db, hub)
	mux.HandleFunc("/api/groups", jwtAuthWithDB(groupHandler.HandleGetGroups))
	mux.HandleFunc("/api/groups/create", jwtAuthWithDB(groupHandler.HandleCreateGroup))
	mux.HandleFunc("/api/groups/info", jwtAuthWithDB(groupHandler.HandleGetGroupInfo))
	mux.HandleFunc("/api/groups/update", jwtAuthWithDB(groupHandler.HandleUpdateGroup))
	mux.HandleFunc("/api/groups/invite", jwtAuthWithDB(groupHandler.HandleInviteMembers))
	mux.HandleFunc("/api/groups/invite/resolve", jwtAuthWithDB(groupHandler.HandleResolveGroupInviteRequest))
	mux.HandleFunc("/api/groups/leave", jwtAuthWithDB(groupHandler.HandleLeaveGroup))
	mux.HandleFunc("/api/groups/kick", jwtAuthWithDB(groupHandler.HandleKickMember))
	mux.HandleFunc("/api/groups/mute", jwtAuthWithDB(groupHandler.HandleMuteMember))
	mux.HandleFunc("/api/groups/unmute", jwtAuthWithDB(groupHandler.HandleUnmuteMember))
	mux.HandleFunc("/api/groups/announcement", jwtAuthWithDB(groupHandler.HandleSetAnnouncement))
	mux.HandleFunc("/api/groups/disband", jwtAuthWithDB(groupHandler.HandleDisbandGroup))
	mux.HandleFunc("/api/groups/role", jwtAuthWithDB(groupHandler.HandleUpdateRole))

	// File upload accepts JWT/API Key clients plus explicitly scoped device Connector uploads.
	mux.HandleFunc("/api/tutorial-tasks", tutorialTaskHandler.HandleTasks)
	mux.HandleFunc("/api/upload", chainHTTP(uploadHandler.HandleUpload, uploadIPLimit, deviceConnectorUploadAuth, uploadUserLimit))
	mux.HandleFunc("/api/chat-files", chainHTTP(uploadHandler.HandleLinkUpload, uploadIPLimit, deviceConnectorUploadAuth, uploadUserLimit))
	directIP := httpLimiter.LimitIP(server.HTTPRateLimitConfig{Name: "chat_direct_ip", Limit: 300, Window: time.Minute, Burst: 40})
	directUser := httpLimiter.LimitUser(server.HTTPRateLimitConfig{Name: "chat_direct_user", Limit: 120, Window: time.Minute, Burst: 20})
	mux.HandleFunc("/api/chat-files/direct", chainHTTP(uploadHandler.HandleChatDirect, directIP, deviceConnectorUploadAuth, directUser))
	mux.HandleFunc("GET /api/chat-download/{ticket}", uploadHandler.HandleDownloadPage)
	mux.HandleFunc("POST /api/chat-download/{ticket}", jwtAuthWithDB(uploadHandler.HandleDownloadGrant))
	feedbackIP := httpLimiter.LimitIP(server.HTTPRateLimitConfig{Name: "chat_feedback_ip", Limit: 120, Window: time.Minute, Burst: 20})
	feedbackUser := httpLimiter.LimitUser(server.HTTPRateLimitConfig{Name: "chat_feedback_user", Limit: 30, Window: time.Minute, Burst: 6})
	mux.HandleFunc("POST /api/chat-download/{ticket}/feedback", chainHTTP(uploadHandler.HandleDownloadFeedback, feedbackIP, jwtAuthWithDB, feedbackUser))
	mux.HandleFunc("/api/mobile-upload/sessions", chainHTTP(uploadHandler.HandleMobileUploadSession, uploadIPLimit, authWithDB, uploadUserLimit))
	mux.HandleFunc("/api/mobile-upload/sessions/", uploadIPLimit(uploadHandler.HandleMobileUploadSession))
	mux.HandleFunc("/api/reader/analyze", chainHTTP(readerHandler.HandleAnalyze, readerIPLimit, authWithDB, readerUserLimit))
	mux.HandleFunc("/v1/shimo/connection", shimoConnectorHandler.HandleConnection)
	mux.HandleFunc("/v1/shimo/connection-link", shimoConnectorHandler.HandleConnectionLink)
	mux.HandleFunc("/v1/shimo/sheets/list", shimoConnectorHandler.HandleListSheets)
	mux.HandleFunc("/v1/shimo/sheets/read", shimoConnectorHandler.HandleReadSheet)
	mux.HandleFunc("/v1/shimo/sheets/append-plan", shimoConnectorHandler.HandleInspectSheetAppend)
	mux.HandleFunc("/v1/shimo/sheets/update", shimoConnectorHandler.HandleUpdateSheet)
	mux.HandleFunc("/v1/shimo/sheets/append", shimoConnectorHandler.HandleAppendSheet)
	mux.HandleFunc("/v1/shimo/documents/read", shimoConnectorHandler.HandleReadDocument)
	mux.HandleFunc("/connect/shimo/", shimoConnectorHandler.HandleLoginAttempt)
	mux.HandleFunc("/internal/shimo/login-complete", shimoConnectorHandler.HandleLoginComplete)
	mux.HandleFunc("/v1/images/generations", chainHTTP(imageGenerationHandler.HandleGenerate, imageGenerationIPLimit, authWithDB, imageGenerationUserLimit))
	mux.HandleFunc("/v1/images/edits", chainHTTP(imageGenerationHandler.HandleEdit, imageGenerationIPLimit, authWithDB, imageGenerationUserLimit))
	mux.HandleFunc("/v1/images/upscale/tasks/", chainHTTP(imageUpscaleHandler.HandleUpscaleTask, imageTaskPollIPLimit, authWithDB, imageTaskPollUserLimit))
	mux.HandleFunc("/v1/images/upscale", chainHTTP(imageUpscaleHandler.HandleUpscale, imageGenerationIPLimit, authWithDB, imageGenerationUserLimit))
	mux.HandleFunc("/v1/tasks/", chainHTTP(imageGenerationHandler.HandleTask, imageTaskPollIPLimit, authWithDB, imageTaskPollUserLimit))
	mux.HandleFunc("/uploads/", uploadHandler.HandleServeFile)

	if err := readerHandler.ConfigError(); err != nil {
		log.Printf("Reader proxy is unavailable until configured: %v", err)
	}
	if err := imageGenerationHandler.ConfigError(); err != nil {
		log.Printf("Image generation proxy is unavailable until configured: %v", err)
	}
	if imageGenerationHandler.ConfigError() == nil {
		if err := imageGenerationHandler.EditConfigError(); err != nil {
			log.Printf("Reference-image proxy is unavailable until configured: %v", err)
		}
	}
	if err := imageUpscaleHandler.ConfigError(); err != nil {
		log.Printf("Image upscale proxy is unavailable until configured: %v", err)
	}
	if err := sttHandler.ConfigError(); err != nil {
		log.Printf("Streaming STT is unavailable: %v", err)
	} else {
		log.Printf("Streaming STT is enabled with provider %s", server.STTProviderVolcengineDoubaoStreamingV2)
	}

	// Token usage tracking (API Key auth for bots)
	// mux.HandleFunc("/api/v1/usage/report", authWithDB(usageHandler.HandleReportUsage))
	// mux.HandleFunc("/api/v1/usage", authWithDB(usageHandler.HandleGetUsage))

	// WebSocket
	mux.HandleFunc(cfg.WebSocket.Path, func(w http.ResponseWriter, r *http.Request) {
		server.ServeWS(hub, w, r)
	})

	// Static files
	registerStaticRoutes(mux, cfg.Static.Dir)

	// Start HTTP server
	// Note: no ReadTimeout/WriteTimeout here — WebSocket connections are long-lived.
	// The WS pump handles its own deadlines (writeWait, pongWait).
	httpServer := &http.Server{
		Addr:              cfg.Listen,
		Handler:           server.CORSMiddleware(mux),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	// Start gRPC server
	grpcServer := grpc.NewServer()
	go func() {
		lis, err := net.Listen("tcp", cfg.GRPCPort)
		if err != nil {
			log.Fatalf("gRPC listen failed: %v", err)
		}
		log.Printf("gRPC server listening on %s", cfg.GRPCPort)
		if err := grpcServer.Serve(lis); err != nil {
			log.Fatalf("gRPC serve failed: %v", err)
		}
	}()

	// Start HTTP server
	go func() {
		log.Printf("HTTP server listening on %s", cfg.Listen)
		if err := httpServer.ListenAndServe(); err != http.ErrServerClosed {
			log.Fatalf("HTTP server failed: %v", err)
		}
	}()

	// Graceful shutdown
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	log.Println("shutting down gracefully...")
	stopWikiCatalogSync()
	stopPublicationDelivery()
	stopCommitDispatch()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// Stop accepting new connections
	log.Println("stopping gRPC server...")
	grpcServer.GracefulStop()

	log.Println("stopping HTTP server...")
	if err := httpServer.Shutdown(ctx); err != nil {
		log.Printf("HTTP shutdown error: %v", err)
	}

	// Close WebSocket connections gracefully
	log.Println("closing WebSocket connections...")
	// hub.Shutdown()

	betaOps.Shutdown(ctx)
	log.Println("server stopped")
}
