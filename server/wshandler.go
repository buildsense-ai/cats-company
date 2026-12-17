// Package server implements the WebSocket hub and client connections for Cats Company.
package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
	CheckOrigin:     func(r *http.Request) bool { return true },
}

const (
	pageVisibilityVisible         = "visible"
	pageVisibilityHidden          = "hidden"
	maxPushNotificationBodyRunes  = 180
	maxPushNotificationTitleRunes = 80
	// Visibility leases cover a missed heartbeat but expire promptly after a
	// crashed node, so stale pages do not suppress pushes indefinitely.
	pageVisibilityLeaseTTL = 2 * pongWait
)

// Hub maintains the set of active clients and broadcasts messages.
type Hub struct {
	betaOps                    *BetaOps
	mu                         sync.RWMutex
	clients                    map[int64]map[*Client]struct{}
	clientsByConn              map[string]*Client
	register                   chan *Client
	unregister                 chan *Client
	presence                   chan presenceEvent
	db                         store.Store
	rateLimiter                *RateLimiter
	botStats                   *BotStats
	botConvo                   botConvoTracker
	nodeID                     string
	sharedRuntime              sharedRuntimeState
	deviceAuthorization        deviceAuthorizationStore
	bodyLeases                 *botBodyLeaseManager
	userDevices                *userDeviceRegistry
	deviceAudit                *deviceAuditLog
	deviceRevokes              *deviceConnectorRevocationList
	deviceClients              map[int64]map[string]*Client
	deviceRPC                  *deviceRPCRouter
	thinToolRPC                *thinToolRPCRouter
	botRuntimeCredentials      *botRuntimeCredentialSigner
	skillMutationGrants        *skillMutationGrantSigner
	artifactPreviewSessions    *artifactPreviewSessionSigner
	channelOut                 *ChannelOutboundDispatcher
	groupTurns                 *groupAgentTurnTracker
	artifactContextResolver    ArtifactContextResolver
	artifactTaskIntentResolver ArtifactTaskIntentResolver
	artifactRuntimeResolver    ArtifactRuntimeManifestResolver
	// gatewayAnnotationAppResolver answers server-canonical gateway
	// application ownership for annotation-bearing messages; nil fails closed.
	gatewayAnnotationAppResolver GatewayAnnotationsAppResolver
	artifactContextSnapshots     *artifactContextSnapshotStore
	artifactResultWritebacks     *artifactResultWritebackStore
	artifactTasks                *artifactTaskStore
	artifactOpenBindings         *ArtifactOpenBindingHandler
	artifactV2SidebarResolver    ArtifactV2SidebarResolver
	artifactWebMcp               *artifactWebMcpRouter
	push                         *PushNotificationService
	nativePush                   *NativePushService
	nativeAgentPush              *agentPushTurnCoordinator
	agentPush                    *agentPushTurnCoordinator
	taskGrace                    time.Duration
	// taskReaperInterval is how often the disconnected-task recovery reaper
	// scans durable rows. It complements the per-disconnect time.AfterFunc so
	// a crashed/restarted process or transient DB error cannot permanently
	// skip recovery.
	taskReaperInterval   time.Duration
	taskStatusDeliveryMu sync.Mutex
	taskControlRequests  sync.Map // taskControlRequestKey -> *taskControlRequest
	taskStatusDelivery   chan struct{}
	// botConnectionEpochs is incremented every time a bot registers a new
	// connection. Disconnected-task recovery timers snapshot the current epoch
	// and skip recovery when a newer connection generation appeared, so an old
	// timer never marks work owned by a fresh connection as stale.
	botConnectionEpochs map[int64]uint64
	// groupActivation decides which bots a group message activates. It is nil
	// unless a deployment installs the semantic judge, in which case the
	// pre-existing mention rules remain the fallback.
	groupActivation GroupActivationResolver
	// activationNoticeAt rate limits the degraded-routing notice per group, so a
	// sustained outage explains itself once instead of once per message.
	activationNoticeMu sync.Mutex
	activationNoticeAt map[int64]time.Time

	publicationWorkspaceEntries bool
	publicationEntryLimits      *HTTPRateLimiter
	publicationAdmissions       chan struct{}
	publicationDelivery         *publicationDeliveryWorker
	publicationCapture          *publicationCaptureTransport
	publicationRepairSource     *publicationRepairSourceTransport
	publicationUpload           *publicationUploadTransport
}

// SetGroupActivationResolver installs the group activation judge used by the
// group broadcaster, mirroring the existing resolver-injection pattern so tests
// can substitute deterministic judging.
func (h *Hub) SetGroupActivationResolver(resolver GroupActivationResolver) {
	if h == nil {
		return
	}
	h.groupActivation = resolver
}

type presenceEvent struct {
	uid  int64
	what string
}

// streamPubAuthCacheTTL bounds how long an already-authorized (topic, stream_id)
// pair skips repeated DB authorization/membership lookups on stream_delta frames.
// Trade-off: for up to streamPubAuthCacheTTL (5s) on an in-flight stream, a newly
// muted or removed member can continue emitting stream_delta frames, and a newly
// joined group member can miss cached group stream_delta fanout; stream_cancel
// and final persisted pub messages always re-check authorization and membership immediately.
const (
	streamPubAuthCacheTTL        = 5 * time.Second
	streamPubAuthCacheMaxEntries = 64
)

type streamPubCacheKey struct {
	topic    string
	streamID string
}

type clientStreamPubCacheEntry struct {
	expiresAt      time.Time
	channelManaged bool
	groupMembers   []*types.GroupMember
}

// Client represents a single WebSocket connection.
type Client struct {
	hub                       *Hub
	conn                      *websocket.Conn
	uid                       int64
	remoteAddr                string
	displayName               string
	accountType               types.AccountType
	bodyID                    string
	installationID            string
	connectionID              string
	authSessionFingerprint    [32]byte
	hasAuthSessionFingerprint bool
	deviceOwnerUID            int64
	deviceID                  string
	deviceBodyID              string
	deviceInstallationID      string
	deviceConnector           *DeviceConnectorClaims
	wikiAgentUID              int64
	botRuntimeCredential      *botRuntimeCredentialClaims
	runtimeCapabilities       map[string]struct{}
	runtimeCapabilitiesMu     sync.RWMutex
	messagingAttention        messagingClientAttention
	messagingAttentionMu      sync.RWMutex
	attentionSyncMu           sync.Mutex
	lastRouteTouchUnix        atomic.Int64
	streamPubCacheMu          sync.Mutex
	streamPubCache            map[streamPubCacheKey]clientStreamPubCacheEntry
	send                      chan []byte
	sendMu                    sync.RWMutex
	sendClosed                bool
}

func (c *Client) getStreamPubCache(topic, streamID string, now time.Time) (clientStreamPubCacheEntry, bool) {
	if c == nil {
		return clientStreamPubCacheEntry{}, false
	}
	key := streamPubCacheKey{topic: topic, streamID: streamID}
	c.streamPubCacheMu.Lock()
	defer c.streamPubCacheMu.Unlock()
	if len(c.streamPubCache) == 0 {
		return clientStreamPubCacheEntry{}, false
	}
	entry, ok := c.streamPubCache[key]
	if !ok {
		return clientStreamPubCacheEntry{}, false
	}
	if !now.Before(entry.expiresAt) {
		delete(c.streamPubCache, key)
		return clientStreamPubCacheEntry{}, false
	}
	return entry, true
}

func (c *Client) setStreamPubCache(topic, streamID string, entry clientStreamPubCacheEntry, now time.Time) {
	if c == nil {
		return
	}
	key := streamPubCacheKey{topic: topic, streamID: streamID}
	c.streamPubCacheMu.Lock()
	defer c.streamPubCacheMu.Unlock()
	if c.streamPubCache == nil {
		c.streamPubCache = make(map[streamPubCacheKey]clientStreamPubCacheEntry, 4)
	}
	if _, exists := c.streamPubCache[key]; !exists && len(c.streamPubCache) >= streamPubAuthCacheMaxEntries {
		for k, v := range c.streamPubCache {
			if !now.Before(v.expiresAt) {
				delete(c.streamPubCache, k)
			}
		}
		if len(c.streamPubCache) >= streamPubAuthCacheMaxEntries {
			var oldestKey streamPubCacheKey
			var oldestExpiry time.Time
			first := true
			for k, v := range c.streamPubCache {
				if first || v.expiresAt.Before(oldestExpiry) {
					oldestKey = k
					oldestExpiry = v.expiresAt
					first = false
				}
			}
			delete(c.streamPubCache, oldestKey)
		}
	}
	c.streamPubCache[key] = entry
}

func (c *Client) deleteStreamPubCache(topic, streamID string) {
	if c == nil {
		return
	}
	c.streamPubCacheMu.Lock()
	delete(c.streamPubCache, streamPubCacheKey{topic: topic, streamID: streamID})
	c.streamPubCacheMu.Unlock()
}

func (c *Client) setRuntimeCapabilities(values []string) {
	if c == nil {
		return
	}
	capabilities := make(map[string]struct{}, 1)
	for _, value := range values {
		// Capability names are a closed, server-owned vocabulary. Do not retain
		// arbitrary client strings in this long-lived WebSocket object.
		switch strings.TrimSpace(value) {
		case xiaobaDeviceTargetsCapability, groupDeviceShareCapability, taskControlCapability:
			capabilities[strings.TrimSpace(value)] = struct{}{}
		}
	}
	c.runtimeCapabilitiesMu.Lock()
	c.runtimeCapabilities = capabilities
	c.runtimeCapabilitiesMu.Unlock()
}

func (c *Client) hasRuntimeCapability(capability string) bool {
	if c == nil || capability == "" {
		return false
	}
	c.runtimeCapabilitiesMu.RLock()
	_, ok := c.runtimeCapabilities[capability]
	c.runtimeCapabilitiesMu.RUnlock()
	return ok
}

// NewHub creates a new Hub.
func NewHub(db store.Store, rl *RateLimiter) *Hub {
	return NewHubWithRuntime(db, rl, nil, "")
}

func NewHubWithRuntime(db store.Store, rl *RateLimiter, shared sharedRuntimeState, nodeID string) *Hub {
	return newHubWithState(db, rl, shared, nodeID, nil)
}

func newHubWithState(db store.Store, rl *RateLimiter, shared sharedRuntimeState, nodeID string, auth deviceAuthorizationStore) *Hub {
	if strings.TrimSpace(nodeID) == "" {
		nodeID = newRuntimeNodeID()
	}
	runtimeCredentialSigner, _ := newBotRuntimeCredentialSigner(jwtSecret, time.Now)
	grantSigner, _ := newSkillMutationGrantSigner(jwtSecret, time.Now)
	previewSessionSigner, _ := newArtifactPreviewSessionSigner(jwtSecret)
	hub := &Hub{
		clients:                 make(map[int64]map[*Client]struct{}),
		clientsByConn:           make(map[string]*Client),
		register:                make(chan *Client, 256),
		unregister:              make(chan *Client, 256),
		presence:                make(chan presenceEvent, 256),
		db:                      db,
		rateLimiter:             rl,
		botStats:                NewBotStats(),
		botConvo:                botConvoTracker{counters: make(map[string]*botConvoCount)},
		nodeID:                  nodeID,
		sharedRuntime:           shared,
		deviceAuthorization:     auth,
		bodyLeases:              newBotBodyLeaseManager(defaultBotBodyLeaseTTL).withSharedRuntime(shared, nodeID),
		userDevices:             newUserDeviceRegistry(defaultUserDeviceTTL).withSharedRuntime(shared).withSelectionStore(db).withAuthorizationStore(auth),
		deviceAudit:             newDeviceAuditLog(),
		deviceRevokes:           newDeviceConnectorRevocationList(),
		deviceClients:           make(map[int64]map[string]*Client),
		deviceRPC:               newDeviceRPCRouter(defaultDeviceRPCTTL).withSharedRuntime(shared),
		thinToolRPC:             newThinToolRPCRouter(defaultThinToolRPCTTL),
		botRuntimeCredentials:   runtimeCredentialSigner,
		skillMutationGrants:     grantSigner,
		artifactPreviewSessions: previewSessionSigner,
		groupTurns:              newGroupAgentTurnTracker(defaultGroupAgentTurnTTL),
		artifactContextSnapshots: newArtifactContextSnapshotStore(
			artifactContextSnapshotTTLDefault,
			artifactContextTombstoneTTLDefault,
			artifactContextSnapshotMaxEntries,
		),
		artifactResultWritebacks: newArtifactResultWritebackStore(
			artifactWritebackTTLDefault,
			artifactResultDeliveryTTLDefault,
			artifactResultStoreMaxEntries,
		),
		artifactTasks: newArtifactTaskStore(
			artifactTaskTTLDefault,
			artifactTaskTombstoneTTLDefault,
			artifactTaskAgentFinishGrace,
			artifactTaskStoreMaxEntries,
		).withRuntimeStore(db),
		artifactWebMcp:      newArtifactWebMcpRouter(),
		agentPush:           newAgentPushTurnCoordinator(),
		taskGrace:           90 * time.Second,
		taskReaperInterval:  30 * time.Second,
		taskStatusDelivery:  make(chan struct{}, 1),
		botConnectionEpochs: make(map[int64]uint64),
	}
	hub.userDevices.groupShareCurrent = hub.groupDeviceGrantCurrent
	hub.publicationWorkspaceEntries = publicationWorkspaceEntriesEnabled()
	hub.publicationEntryLimits = NewHTTPRateLimiter()
	hub.publicationAdmissions = make(chan struct{}, 16)
	hub.publicationDelivery = newPublicationDeliveryWorkerFromEnv(hub)
	hub.publicationCapture = newPublicationCaptureTransportFromEnv(hub)
	hub.publicationRepairSource = newPublicationRepairSourceTransportFromEnv(hub)
	hub.publicationUpload = newPublicationUploadTransportFromEnv(hub)
	if shared != nil {
		shared.registerRuntimeNode(nodeID, hub)
	}
	go hub.runPresence()
	go hub.runDeviceRPCTimeouts()
	// Periodic + startup reaper for disconnected bot task recovery. The
	// disconnect-triggered time.AfterFunc can be lost on process crash/restart
	// or a transient DB error; the reaper re-scans durable rows so a missed
	// timer still converges to stale (review 2026-08-05).
	go hub.runConversationTaskReaper()
	go hub.runConversationTaskStatusDelivery()
	go hub.runArtifactRuntimeRunReaper()
	go hub.runArtifactWebMcpReaper()
	// Bounds how long a session fork may stay pending. A runtime that predates
	// session forks ignores the control frame silently, so the create path's
	// single dispatch would otherwise leave the copy open forever.
	go hub.runSessionForkReaper()
	return hub
}

// SetPushNotificationService enables optional Web Push delivery for users who
// do not currently have a visible messaging page.
func (h *Hub) SetPushNotificationService(service *PushNotificationService) {
	if h != nil {
		h.push = service
	}
}

func (h *Hub) SetNativePushService(service *NativePushService) {
	if h != nil {
		h.nativePush = service
		h.nativeAgentPush = newAgentPushTurnCoordinator()
	}
}

// NotifyCloudArtifactShared sends the generic owner notification over every
// connected messaging session and queues the same privacy-minimized message
// for offline Web Push subscribers.
func (h *Hub) NotifyCloudArtifactShared(ownerUID int64) {
	if h == nil || ownerUID <= 0 {
		return
	}
	message := &ServerMessage{Notification: &MsgServerNotification{
		Type:    "cloud_artifact_shared",
		Message: "有新文件在云端共享",
	}}
	delivered := false
	if h.sharedRuntime != nil {
		delivered = h.sharedRuntime.broadcastUserMessage(ownerUID, message)
	}
	if !delivered {
		h.SendToUser(ownerUID, message)
	}
	if !h.IsOnline(ownerUID) && h.push != nil && h.push.Enabled() {
		if !h.push.EnqueueToUser(ownerUID, PushNotification{
			Title: "CatsCo",
			Body:  "有新文件在云端共享",
			URL:   "/",
			Tag:   "catsco-cloud-artifact-shared",
		}) {
			log.Printf("cloud artifact: owner push notification was not queued for uid=%d", ownerUID)
		}
	}
}

// BotStats returns the hub's bot stats tracker.
func (h *Hub) BotStats() *BotStats {
	return h.botStats
}

func (h *Hub) BotBodyStatus(botUID int64) BotBodyStatus {
	status := BotBodyStatus{BotUID: botUID, State: "offline", Active: false}
	if h == nil || h.bodyLeases == nil || botUID <= 0 {
		return status
	}
	status.RuntimeMode = h.RuntimeMode()
	status.RouteState = h.RuntimeRouteState()
	lease, ok := h.bodyLeases.status(botUID)
	if !ok {
		return status
	}

	if !h.hasRegisteredBotBodyClient(lease) {
		status.BodyID = lease.bodyID
		status.Bound = lease.bodyID != ""
		return status
	}

	connectedAt := lease.acquiredAt
	expiresAt := lease.expiresAt
	ttl := time.Until(expiresAt).Milliseconds()
	if ttl < 0 {
		ttl = 0
	}
	if h.bodyLeases != nil && h.bodyLeases.now != nil {
		ttl = expiresAt.Sub(h.bodyLeases.now()).Milliseconds()
		if ttl < 0 {
			ttl = 0
		}
	}
	status.State = "online"
	status.Active = true
	status.BodyID = lease.bodyID
	status.Bound = lease.bodyID != ""
	status.ConnectedAt = &connectedAt
	status.LeaseExpiresAt = &expiresAt
	status.LeaseTTLMS = ttl
	return status
}

// BotRuntimeOnline reports cluster-wide runtime presence. BotBodyStatus is
// intentionally scoped to this hub's registered WebSocket clients because it
// exposes connection details; callers that only need a presence signal must
// also account for a valid lease held by another node.
func (h *Hub) BotRuntimeOnline(botUID int64) bool {
	if h == nil || botUID <= 0 {
		return false
	}
	return h.BotBodyStatus(botUID).Active || h.botOnlineElsewhere(botUID)
}

func (h *Hub) hasRegisteredBotBodyClient(lease botBodyLease) bool {
	if h == nil || lease.botUID <= 0 || lease.bodyID == "" || lease.connectionID == "" {
		return false
	}

	h.mu.RLock()
	defer h.mu.RUnlock()

	for client := range h.clients[lease.botUID] {
		if client.accountType == types.AccountBot &&
			client.bodyID == lease.bodyID &&
			client.connectionID == lease.connectionID {
			return true
		}
	}
	return false
}

// botOnlineElsewhere reports whether the bot holds an active body lease owned
// by another node. With a shared runtime (Redis / shared memory) the lease is
// cluster-wide, so a bot that reconnected on node B must not be recovered as
// stale by node A. Process-local clients are covered by Hub.IsOnline; a lease
// owned by this node is intentionally ignored so a crash-leaked local lease is
// still reconciled by the database compare-and-set.
func (h *Hub) botOnlineElsewhere(botUID int64) bool {
	if h == nil || h.bodyLeases == nil || botUID <= 0 {
		return false
	}
	lease, ok := h.bodyLeases.status(botUID)
	if !ok || lease.nodeID == "" {
		return false
	}
	return lease.nodeID != h.nodeID
}

func (h *Hub) RuntimeMode() string {
	if h != nil && h.bodyLeases != nil {
		return h.bodyLeases.runtimeMode()
	}
	return "process"
}

func (h *Hub) RuntimeRouteState() string {
	if h == nil {
		return "unavailable"
	}
	if h.sharedRuntime != nil {
		return h.sharedRuntime.runtimeRouteState()
	}
	return "process_local"
}

// Run starts the hub's main loop.
func (h *Hub) Run() {
	for {
		select {
		case client := <-h.register:
			h.registerClient(client)

		case client := <-h.unregister:
			removed, lastConn, remaining, onlineUsers := h.removeClient(client)
			if !removed {
				continue
			}
			h.cancelThinToolRPCRequestsByRequesterRoute(h.clientRoute(client))
			client.closeSend()
			h.releaseBotBodyLease(client)
			h.clearClientRuntimeRoute(client)
			h.unbindDeviceClient(client)
			if client.accountType == types.AccountBot {
				log.Printf("client disconnected: uid=%d addr=%s account=%s body=%s (devices: %d, online users: %d)", client.uid, client.remoteAddr, client.accountType, client.bodyID, remaining, onlineUsers)
			} else {
				log.Printf("client disconnected: uid=%d addr=%s account=%s (devices: %d, online users: %d)", client.uid, client.remoteAddr, client.accountType, remaining, onlineUsers)
			}
			if lastConn {
				h.enqueuePresence(client.uid, "off")
				if client.accountType == types.AccountBot {
					h.scheduleDisconnectedBotTaskRecovery(client.uid, time.Now())
				}
			}
		}
	}
}

// OnlineCount returns the number of connected clients.
func (h *Hub) OnlineCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

// GetOnlineUIDs returns a list of online user IDs.
func (h *Hub) GetOnlineUIDs() []int64 {
	h.mu.RLock()
	defer h.mu.RUnlock()
	uids := make([]int64, 0, len(h.clients))
	for uid := range h.clients {
		uids = append(uids, uid)
	}
	return uids
}

// BuildOnlineStatusList returns online status for accepted friends, owned bots,
// and Agents shared through a group so every task icon can show availability.
func BuildOnlineStatusList(db store.Store, hub *Hub, uid int64) ([]map[string]interface{}, error) {
	friends, err := db.GetFriends(uid)
	if err != nil {
		return nil, err
	}

	seen := make(map[int64]struct{})
	onlineList := make([]map[string]interface{}, 0, len(friends))
	addUser := func(id int64, isBot bool) {
		if id <= 0 {
			return
		}
		if _, ok := seen[id]; ok {
			return
		}
		online := hub != nil && hub.IsOnline(id)
		if isBot {
			online = hub != nil && hub.BotBodyStatus(id).Active
		}
		seen[id] = struct{}{}
		onlineList = append(onlineList, map[string]interface{}{
			"uid":    id,
			"online": online,
		})
	}

	for _, friend := range friends {
		addUser(friend.ID, friend.AccountType == types.AccountBot || friend.BotDisclose)
	}

	bots, err := db.ListBotsByOwner(uid)
	if err != nil {
		log.Printf("online status: failed to list owner bots for uid=%d: %v", uid, err)
	} else {
		for _, bot := range bots {
			addUser(mapID(bot["id"]), true)
		}
	}

	groups, err := db.GetUserGroups(uid)
	if err != nil {
		log.Printf("online status: failed to list group agents for uid=%d: %v", uid, err)
		return onlineList, nil
	}
	for _, group := range groups {
		if group == nil {
			continue
		}
		for _, agentID := range group.AgentIDs {
			addUser(agentID, true)
		}
	}

	return onlineList, nil
}

func mapID(value interface{}) int64 {
	switch v := value.(type) {
	case int64:
		return v
	case int:
		return int64(v)
	case int32:
		return int64(v)
	case float64:
		return int64(v)
	case json.Number:
		id, _ := v.Int64()
		return id
	default:
		return 0
	}
}

func (h *Hub) addClient(client *Client) (firstConn bool, deviceCount int, onlineUsers int) {
	h.ensureClientRuntimeRoute(client)
	h.mu.Lock()
	defer h.mu.Unlock()

	clients := h.clients[client.uid]
	firstConn = client.deviceConnector == nil && !hasMessagingClient(clients)
	if clients == nil {
		clients = make(map[*Client]struct{})
		h.clients[client.uid] = clients
	}
	clients[client] = struct{}{}
	if client.connectionID != "" {
		h.clientsByConn[client.connectionID] = client
	}

	return firstConn, len(clients), len(h.clients)
}

func (h *Hub) registerClient(client *Client) bool {
	if client == nil {
		return false
	}
	if client.accountType == types.AccountBot && !h.bodyLeases.isCurrent(client.uid, client.bodyID, client.connectionID) {
		client.closeSend()
		if client.conn != nil {
			_ = client.conn.Close()
		}
		return false
	}

	// A bot registering a new connection starts a new connection generation:
	// recovery timers scheduled for an earlier disconnection must not recover
	// tasks owned by this generation. When a cluster-wide generation store is
	// available the bump must be durable BEFORE this connection is accepted:
	// a locally-only bump is invisible to other nodes (botConnectionEpoch reads
	// the persisted value), so accepting a bot whose generation was not
	// persisted would let an old timer recover the fresh connection's work.
	// Fail closed: reject the connection instead of carrying tasks without a
	// durable generation (review 2026-08-05).
	if client.accountType == types.AccountBot {
		if genStore, ok := h.db.(store.ConversationTaskGenerationStore); ok {
			bumped, err := genStore.BumpBotConnectionGeneration(client.uid)
			if err != nil {
				log.Printf("client connect: bump bot connection generation failed uid=%d, rejecting connection: %v", client.uid, err)
				client.closeSend()
				if client.conn != nil {
					_ = client.conn.Close()
				}
				return false
			}
			h.mu.Lock()
			h.botConnectionEpochs[client.uid] = bumped
			h.mu.Unlock()
		} else {
			// No generation store (single-process deployments): the per-process
			// map is the only fence and there are no other nodes to agree with.
			h.mu.Lock()
			h.botConnectionEpochs[client.uid]++
			h.mu.Unlock()
		}
	}

	firstConn, deviceCount, onlineUsers, replaced := h.addRegisteredClient(client)
	for _, stale := range replaced {
		staleRoute := h.clientRoute(stale)
		h.cancelThinToolRPCRequestsByRequesterRoute(staleRoute)
		h.clearClientRuntimeRoute(stale)
		h.unbindDeviceClient(stale)
		h.cancelThinToolRPCRequestsByTargetRoute(staleRoute)
		stale.closeSend()
		if stale.conn != nil {
			_ = stale.conn.Close()
		}
	}

	if client.accountType == types.AccountBot {
		log.Printf("client connected: uid=%d addr=%s account=%s body=%s (devices: %d, online users: %d)", client.uid, client.remoteAddr, client.accountType, client.bodyID, deviceCount, onlineUsers)
	} else {
		log.Printf("client connected: uid=%d addr=%s account=%s (devices: %d, online users: %d)", client.uid, client.remoteAddr, client.accountType, deviceCount, onlineUsers)
	}
	if firstConn {
		h.enqueuePresence(client.uid, "on")
	}
	h.bindClientRuntimeRoute(client)
	if client.accountType == types.AccountBot && client.deviceConnector == nil {
		h.replayArtifactWebMcpBridgesForBot(client)
	}
	return true
}

func (h *Hub) addRegisteredClient(client *Client) (firstConn bool, deviceCount int, onlineUsers int, replaced []*Client) {
	h.ensureClientRuntimeRoute(client)
	h.mu.Lock()
	defer h.mu.Unlock()

	clients := h.clients[client.uid]
	firstConn = client.deviceConnector == nil && !hasMessagingClient(clients)
	if clients == nil {
		clients = make(map[*Client]struct{})
		h.clients[client.uid] = clients
	}

	if client.accountType == types.AccountBot && client.bodyID != "" {
		for existing := range clients {
			shouldReplace := existing.accountType == types.AccountBot && existing.bodyID == client.bodyID
			if existing.accountType == types.AccountBot && isLegacyBotBodyID(existing.bodyID) && !isLegacyBotBodyID(client.bodyID) {
				shouldReplace = true
			}
			if shouldReplace {
				delete(clients, existing)
				replaced = append(replaced, existing)
			}
		}
	}
	clients[client] = struct{}{}
	if client.connectionID != "" {
		h.clientsByConn[client.connectionID] = client
	}

	return firstConn, len(clients), len(h.clients), replaced
}

func (h *Hub) ensureClientRuntimeRoute(client *Client) {
	if h == nil || client == nil {
		return
	}
	if client.hub == nil {
		client.hub = h
	}
	if client.connectionID == "" {
		client.connectionID = newBotBodyConnectionID()
	}
}

func (h *Hub) clientRoute(client *Client) runtimeRoute {
	if h == nil || client == nil || client.connectionID == "" {
		return runtimeRoute{}
	}
	return runtimeRoute{
		NodeID:       h.nodeID,
		ConnectionID: client.connectionID,
		ExpiresAt:    nowForRoute(h).Add(defaultUserDeviceTTL),
	}
}

func (h *Hub) bindClientRuntimeRoute(client *Client) {
	if h == nil || client == nil || h.sharedRuntime == nil {
		return
	}
	route := h.clientRoute(client)
	now := nowForRoute(h)
	route.ExpiresAt = now.Add(defaultUserDeviceTTL)
	h.sharedRuntime.bindRuntimeRoute(route, now)
	if err := h.syncClientMessagingAttention(client); err != nil {
		log.Printf("messaging attention: bind uid=%d connection=%s: %v", client.uid, client.connectionID, err)
	}
}

func (h *Hub) clearClientRuntimeRoute(client *Client) {
	if h == nil || client == nil || h.sharedRuntime == nil {
		return
	}
	client.attentionSyncMu.Lock()
	defer client.attentionSyncMu.Unlock()
	route := h.clientRoute(client)
	if err := h.sharedRuntime.clearMessagingClientAttention(client.uid, route); err != nil {
		log.Printf("messaging attention: clear uid=%d connection=%s: %v", client.uid, client.connectionID, err)
	}
	h.sharedRuntime.clearRuntimeRoute(route)
}

func (h *Hub) bindDeviceClient(ownerUID int64, device UserDevice, client *Client) {
	if h == nil || client == nil || ownerUID <= 0 || device.DeviceID == "" {
		return
	}
	h.mu.Lock()

	if h.deviceClients == nil {
		h.deviceClients = make(map[int64]map[string]*Client)
	}
	if client.deviceOwnerUID > 0 && client.deviceID != "" && (client.deviceOwnerUID != ownerUID || client.deviceID != device.DeviceID) {
		if previousOwnerDevices := h.deviceClients[client.deviceOwnerUID]; previousOwnerDevices != nil && previousOwnerDevices[client.deviceID] == client {
			delete(previousOwnerDevices, client.deviceID)
			if len(previousOwnerDevices) == 0 {
				delete(h.deviceClients, client.deviceOwnerUID)
			}
		}
	}
	ownerDevices := h.deviceClients[ownerUID]
	if ownerDevices == nil {
		ownerDevices = make(map[string]*Client)
		h.deviceClients[ownerUID] = ownerDevices
	}
	var replacedRoute runtimeRoute
	if existing := ownerDevices[device.DeviceID]; existing != nil && existing != client {
		replacedRoute = h.clientRoute(existing)
		existing.deviceOwnerUID = 0
		existing.deviceID = ""
		existing.deviceBodyID = ""
		existing.deviceInstallationID = ""
	}
	ownerDevices[device.DeviceID] = client
	client.deviceOwnerUID = ownerUID
	client.deviceID = device.DeviceID
	client.deviceBodyID = device.BodyID
	client.deviceInstallationID = device.InstallationID
	if h.sharedRuntime != nil {
		route := h.clientRoute(client)
		now := nowForRoute(h)
		route.ExpiresAt = now.Add(defaultUserDeviceTTL)
		h.sharedRuntime.bindRuntimeRoute(route, now)
		h.sharedRuntime.bindUserDeviceRoute(ownerUID, device, route, now)
	}
	h.mu.Unlock()

	if replacedRoute.NodeID != "" && replacedRoute.ConnectionID != "" {
		h.cancelThinToolRPCRequestsByTargetRoute(replacedRoute)
	}
}

func (h *Hub) disconnectDeviceConnector(ownerUID int64, deviceID string, reason string) {
	if h == nil || ownerUID <= 0 || strings.TrimSpace(deviceID) == "" {
		return
	}
	var client *Client
	h.mu.RLock()
	if ownerDevices := h.deviceClients[ownerUID]; ownerDevices != nil {
		client = ownerDevices[deviceID]
	}
	h.mu.RUnlock()
	if client == nil || client.deviceConnector == nil {
		return
	}
	h.disconnectClient(client, reason)
}

func (h *Hub) unbindDeviceClient(client *Client) {
	if h == nil || client == nil || client.deviceOwnerUID <= 0 || client.deviceID == "" {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()

	ownerDevices := h.deviceClients[client.deviceOwnerUID]
	if ownerDevices != nil && ownerDevices[client.deviceID] == client {
		delete(ownerDevices, client.deviceID)
		if len(ownerDevices) == 0 {
			delete(h.deviceClients, client.deviceOwnerUID)
		}
	}
	if h.sharedRuntime != nil {
		h.sharedRuntime.clearUserDeviceRoute(client.deviceOwnerUID, client.deviceID, h.clientRoute(client))
	}
	client.deviceOwnerUID = 0
	client.deviceID = ""
	client.deviceBodyID = ""
	client.deviceInstallationID = ""
}

func (h *Hub) getDeviceClient(ownerUID int64, deviceID string) *Client {
	if h == nil || ownerUID <= 0 || deviceID == "" {
		return nil
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.deviceClients[ownerUID][deviceID]
}

func (h *Hub) removeClient(client *Client) (removed bool, lastConn bool, remaining int, onlineUsers int) {
	h.mu.Lock()

	clients, ok := h.clients[client.uid]
	if !ok {
		onlineUsers = len(h.clients)
		h.mu.Unlock()
		return false, false, 0, onlineUsers
	}
	if _, ok := clients[client]; !ok {
		remaining = len(clients)
		onlineUsers = len(h.clients)
		h.mu.Unlock()
		return false, false, remaining, onlineUsers
	}

	delete(clients, client)
	if client.connectionID != "" && h.clientsByConn[client.connectionID] == client {
		delete(h.clientsByConn, client.connectionID)
	}
	removed = true
	remaining = len(clients)
	if remaining == 0 {
		delete(h.clients, client.uid)
		lastConn = client.deviceConnector == nil
	} else if client.deviceConnector == nil && !hasMessagingClient(clients) {
		lastConn = true
	}
	onlineUsers = len(h.clients)
	h.mu.Unlock()

	h.cleanupArtifactWebMcpForClient(client)
	return removed, lastConn, remaining, onlineUsers
}

func hasMessagingClient(clients map[*Client]struct{}) bool {
	for client := range clients {
		if client != nil && client.deviceConnector == nil {
			return true
		}
	}
	return false
}

func normalizePageVisibility(value string) string {
	if value == pageVisibilityVisible {
		return pageVisibilityVisible
	}
	return pageVisibilityHidden
}

func (h *Hub) setClientPageVisibility(client *Client, visibility string) {
	if h == nil || client == nil {
		return
	}
	client.messagingAttentionMu.Lock()
	client.messagingAttention.Visible = normalizePageVisibility(visibility) == pageVisibilityVisible
	client.messagingAttentionMu.Unlock()
	if err := h.syncClientMessagingAttention(client); err != nil {
		log.Printf("messaging attention: visibility uid=%d connection=%s: %v", client.uid, client.connectionID, err)
	}
}

func (h *Hub) setClientMessagingAttention(client *Client, attention messagingClientAttention) {
	if h == nil || client == nil {
		return
	}
	client.messagingAttentionMu.Lock()
	client.messagingAttention = attention.normalized()
	client.messagingAttentionMu.Unlock()
	if err := h.syncClientMessagingAttention(client); err != nil {
		log.Printf("messaging attention: update uid=%d connection=%s: %v", client.uid, client.connectionID, err)
	}
}

func (h *Hub) clientMessagingAttention(client *Client) messagingClientAttention {
	if client == nil {
		return messagingClientAttention{}
	}
	client.messagingAttentionMu.RLock()
	defer client.messagingAttentionMu.RUnlock()
	return client.messagingAttention
}

func (h *Hub) syncClientMessagingAttention(client *Client) error {
	if h == nil || client == nil || client.deviceConnector != nil || h.sharedRuntime == nil {
		return nil
	}
	client.attentionSyncMu.Lock()
	defer client.attentionSyncMu.Unlock()
	attention := h.clientMessagingAttention(client)
	h.mu.RLock()
	uid := client.uid
	_, connected := h.clients[uid][client]
	h.mu.RUnlock()
	if !connected {
		return nil
	}

	route := h.clientRoute(client)
	now := nowForRoute(h)
	return h.sharedRuntime.setMessagingClientAttention(
		uid,
		route,
		attention,
		now,
		pageVisibilityLeaseTTL,
	)
}

func hasMessagingClientAttention(clients map[*Client]struct{}, subscriptionID, topic string) bool {
	for client := range clients {
		if client == nil || client.deviceConnector != nil {
			continue
		}
		client.messagingAttentionMu.RLock()
		suppresses := client.messagingAttention.suppresses(subscriptionID, topic)
		client.messagingAttentionMu.RUnlock()
		if suppresses {
			return true
		}
	}
	return false
}

func (h *Hub) hasMessagingClientAttention(uid int64, subscriptionID, topic string) bool {
	if h == nil || uid <= 0 {
		return false
	}
	h.mu.RLock()
	localVisible := hasMessagingClientAttention(h.clients[uid], subscriptionID, topic)
	h.mu.RUnlock()
	if localVisible {
		return true
	}
	return h.sharedRuntime != nil && h.sharedRuntime.hasMessagingClientAttention(h.nodeID, uid, subscriptionID, topic, nowForRoute(h))
}

// hasLocalMessagingClientAttentionForRoute confirms the exact connection that
// advertised attention. Redis records only locate a candidate; remote nodes
// must ask this owner before they suppress a Push.
func (h *Hub) hasLocalMessagingClientAttentionForRoute(uid int64, route runtimeRoute, subscriptionID, topic string) bool {
	if h == nil || route.NodeID != h.nodeID || route.ConnectionID == "" || uid <= 0 {
		return false
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	client := h.clientsByConn[route.ConnectionID]
	if client == nil || client.uid != uid || client.deviceConnector != nil {
		return false
	}
	client.messagingAttentionMu.RLock()
	defer client.messagingAttentionMu.RUnlock()
	suppresses := client.messagingAttention.suppresses(subscriptionID, topic)
	return suppresses
}

func (h *Hub) releaseBotBodyLease(client *Client) {
	if client == nil || client.accountType != types.AccountBot {
		return
	}
	h.bodyLeases.release(client.uid, client.bodyID, client.connectionID)
}

func (h *Hub) renewBotBodyLease(client *Client) {
	if h == nil || client == nil || client.accountType != types.AccountBot {
		return
	}
	h.bodyLeases.renew(client.uid, client.bodyID, client.connectionID)
}

func (h *Hub) getClientByConnectionID(connectionID string) *Client {
	if h == nil || connectionID == "" {
		return nil
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.clientsByConn[connectionID]
}

func (h *Hub) sendDeviceRPCToLocalRoute(route runtimeRoute, msg *MsgDeviceRPC) bool {
	if h == nil || route.ConnectionID == "" {
		return false
	}
	client := h.getClientByConnectionID(route.ConnectionID)
	if client == nil {
		return false
	}
	h.SendToClient(client, &ServerMessage{DeviceRPC: msg})
	return true
}

// broadcastPresence notifies friends and, for bots, their owner and fellow
// group members of online/offline status.
func (h *Hub) broadcastPresence(uid int64, what string) {
	if h.db == nil {
		return
	}
	friends, err := h.db.GetFriends(uid)
	if err != nil {
		log.Printf("presence: failed to get friends for uid=%d: %v", uid, err)
		friends = nil
	}
	msg := &ServerMessage{
		Pres: &MsgServerPres{
			Topic: "me",
			What:  what,
			Src:   formatUID(uid),
		},
	}
	recipients := make(map[int64]struct{}, len(friends)+1)
	for _, f := range friends {
		recipients[f.ID] = struct{}{}
	}
	if ownerID, err := h.db.GetBotOwner(uid); err == nil {
		if ownerID > 0 {
			recipients[ownerID] = struct{}{}
		}
		groups, groupErr := h.db.GetUserGroups(uid)
		if groupErr != nil {
			log.Printf("presence: failed to get groups for bot uid=%d: %v", uid, groupErr)
		} else {
			for _, group := range groups {
				if group == nil {
					continue
				}
				members, memberErr := h.db.GetGroupMembers(group.ID)
				if memberErr != nil {
					log.Printf("presence: failed to get members for group=%d: %v", group.ID, memberErr)
					continue
				}
				for _, member := range members {
					if member != nil && member.UserID != uid {
						recipients[member.UserID] = struct{}{}
					}
				}
			}
		}
	}
	if len(recipients) == 0 {
		return
	}
	data, marshalErr := json.Marshal(msg)
	if marshalErr != nil {
		log.Printf("presence: failed to marshal message for uid=%d: %v", uid, marshalErr)
		return
	}
	for id := range recipients {
		h.sendRawToUser(id, data)
	}
}

func (h *Hub) enqueuePresence(uid int64, what string) {
	select {
	case h.presence <- presenceEvent{uid: uid, what: what}:
	default:
		go h.broadcastPresence(uid, what)
	}
}

func (h *Hub) runPresence() {
	for evt := range h.presence {
		h.broadcastPresence(evt.uid, evt.what)
	}
}

// ServeWS handles WebSocket upgrade requests with JWT or API Key authentication.
func ServeWS(hub *Hub, w http.ResponseWriter, r *http.Request) {
	var uid int64
	acctType := types.AccountHuman
	displayName := ""
	isBotAPIKey := false
	var connectorClaims *DeviceConnectorClaims
	var runtimeCredentialClaims *botRuntimeCredentialClaims
	bodyID := ""
	installationID := ""
	connectionID := ""
	wikiAgentUID := int64(0)
	tokenStr := ""

	// Wiki uses a short-lived, agent-scoped token issued after the handoff.
	wikiToken := r.URL.Query().Get("wiki_token")
	if wikiToken != "" {
		claims, err := ParseKnowledgeWikiWebSocketToken(wikiToken)
		if err != nil {
			http.Error(w, "invalid wiki websocket token", http.StatusUnauthorized)
			return
		}
		usr, err := hub.db.GetUser(claims.ViewerUID)
		if err != nil || usr == nil || usr.State != 0 || usr.AccountType != types.AccountHuman {
			http.Error(w, "invalid wiki websocket owner", http.StatusUnauthorized)
			return
		}
		owner, err := hub.db.GetBotOwner(claims.AgentUID)
		if err != nil || owner <= 0 {
			http.Error(w, "wiki agent access denied", http.StatusForbidden)
			return
		}
		if _, _, _, accessErr := accessibleAgentUser(hub.db, claims.ViewerUID, claims.AgentUID); accessErr != nil {
			http.Error(w, "wiki agent access denied", http.StatusForbidden)
			return
		}
		uid, displayName, wikiAgentUID = claims.ViewerUID, usr.DisplayName, claims.AgentUID
	} else {
		// Native clients send their session token in the Authorization header.
		// Browser WebSocket clients retain the query parameter for compatibility.
		tokenStr = r.URL.Query().Get("token")
		if authorization := r.Header.Get("Authorization"); strings.HasPrefix(authorization, "Bearer ") {
			tokenStr = strings.TrimPrefix(authorization, "Bearer ")
			if tokenStr == "" {
				http.Error(w, "invalid token", http.StatusUnauthorized)
				return
			}
		}
		connectorTokenStr := extractDeviceConnectorToken(r)
		apiKeyStr := r.Header.Get("X-API-Key")
		if apiKeyStr == "" {
			apiKeyStr = r.URL.Query().Get("api_key")
		}

		if connectorTokenStr != "" {
			claims, err := ParseDeviceConnectorToken(connectorTokenStr)
			if err != nil {
				http.Error(w, "invalid device connector token", http.StatusUnauthorized)
				return
			}
			if !deviceConnectorHasScope(claims, "device:ws") {
				http.Error(w, "device connector token cannot open websocket", http.StatusForbidden)
				return
			}
			if hub.isDeviceConnectorRevoked(claims) {
				http.Error(w, "device connector token has been revoked", http.StatusForbidden)
				return
			}
			uid = claims.UID
			displayName = firstNonEmpty(claims.DisplayName, claims.Username, claims.DeviceID)
			usr, err := hub.db.GetUser(uid)
			if err != nil || usr == nil {
				http.Error(w, "invalid device connector token", http.StatusUnauthorized)
				return
			}
			if usr.State != 0 {
				http.Error(w, "user account is disabled", http.StatusForbidden)
				return
			}
			if usr.AccountType != types.AccountHuman {
				http.Error(w, "device connector requires a human owner", http.StatusForbidden)
				return
			}
			acctType = types.AccountHuman
			connectorClaims = claims
			bodyID = claims.DeviceID
			installationID = firstNonEmpty(claims.InstallationID, claims.DeviceID)
		} else if tokenStr != "" {
			claims, err := ParseToken(tokenStr)
			if err != nil {
				http.Error(w, "invalid token", http.StatusUnauthorized)
				return
			}
			uid = claims.UID
			displayName = claims.Username
			usr, err := hub.db.GetUser(uid)
			if err != nil || usr == nil {
				http.Error(w, "invalid token", http.StatusUnauthorized)
				return
			}
			if usr.State != 0 {
				http.Error(w, "user account is disabled", http.StatusForbidden)
				return
			}
			acctType = usr.AccountType
			if usr.DisplayName != "" {
				displayName = usr.DisplayName
			}
		} else if apiKeyStr != "" {
			parsedUID, err := ParseAPIKey(apiKeyStr)
			if err != nil {
				http.Error(w, "invalid api key format", http.StatusUnauthorized)
				return
			}
			botUID, err := hub.db.GetBotByAPIKey(apiKeyStr)
			if err != nil || botUID != parsedUID {
				http.Error(w, "invalid api key", http.StatusUnauthorized)
				return
			}
			usr, err := hub.db.GetUser(parsedUID)
			if err != nil || usr == nil {
				http.Error(w, "invalid api key", http.StatusUnauthorized)
				return
			}
			if usr.State != 0 {
				http.Error(w, "user account is disabled", http.StatusForbidden)
				return
			}
			uid = parsedUID
			acctType = usr.AccountType
			isBotAPIKey = true
			if usr.DisplayName != "" {
				displayName = usr.DisplayName
			}
		} else {
			http.Error(w, "missing token or api_key", http.StatusUnauthorized)
			return
		}

		if tokenStr != "" && acctType == types.AccountBot {
			http.Error(w, "bot websocket connections must use api key authentication", http.StatusForbidden)
			return
		}
	}

	if isBotAPIKey {
		var err error
		bodyID, err = normalizeBotBodyID(r.Header.Get(botBodyIDHeader))
		installationID = normalizeDeviceText(r.Header.Get(botInstallationIDHeader))
		runtimeCredential := extractBotRuntimeCredential(r)
		if runtimeCredential != "" {
			if err != nil || strings.TrimSpace(installationID) == "" {
				http.Error(w, "Bot Runtime credential requires body and installation ids", http.StatusBadRequest)
				return
			}
			if hub == nil || hub.botRuntimeCredentials == nil {
				http.Error(w, "Bot Runtime credential service unavailable", http.StatusServiceUnavailable)
				return
			}
			claims, verifyErr := hub.botRuntimeCredentials.verify(runtimeCredential)
			if verifyErr != nil {
				http.Error(w, "invalid Bot Runtime credential", http.StatusUnauthorized)
				return
			}
			if claims.BotUID != uid || claims.BodyID != bodyID || claims.InstallationID != installationID {
				http.Error(w, "Bot Runtime credential does not match this Runtime", http.StatusForbidden)
				return
			}
			runtimeCredentialClaims = claims
		}
		// Platform-managed cloud workers take priority over both the legacy
		// and the generic first-writer-wins paths below: the official body
		// minted at provisioning time is the only runtime allowed to connect.
		//
		// Fail-open on lookup errors: this is an additive guard, and a database
		// hiccup must never block every bot connection platform-wide. If the
		// lookup cannot run, the connection falls through to the legacy paths
		// exactly as before this guard existed (enforcement pauses, monitoring
		// still covers the workers).
		officialBodyID, officialErr := hub.db.GetCloudWorkerOfficialBodyID(uid)
		if officialErr != nil {
			log.Printf("cloud worker official body lookup failed (treating as unmanaged): uid=%d err=%v", uid, officialErr)
			officialBodyID = ""
		}
		if officialBodyID != "" {
			if err != nil || bodyID != officialBodyID {
				requestedBody := bodyID
				if err != nil {
					requestedBody = strings.TrimSpace(r.Header.Get(botBodyIDHeader))
					if requestedBody == "" {
						requestedBody = "(none)"
					}
				}
				log.Printf("cloud worker connection denied: uid=%d requested_body=%s official_body=%s addr=%s", uid, requestedBody, officialBodyID, requestRemoteAddr(r))
				http.Error(w, "this bot is managed by the cloud worker platform; only its provisioned runtime may connect", http.StatusConflict)
				return
			}
			// The official runtime is connecting: repair a drifted durable
			// binding and take the active lease over from any foreign holder
			// (for example a local runtime that grabbed the binding while the
			// worker was restarting). Without this the worker would spin on
			// 409s silently forever.
			boundBodyID, boundErr := hub.db.GetBotBodyID(uid)
			if boundErr != nil {
				log.Printf("cloud worker binding lookup failed: uid=%d err=%v", uid, boundErr)
				http.Error(w, "failed to verify bot body binding", http.StatusInternalServerError)
				return
			}
			if boundBodyID != officialBodyID {
				if setErr := hub.db.SetBotBodyBinding(uid, officialBodyID); setErr != nil {
					log.Printf("cloud worker binding repair failed: uid=%d err=%v", uid, setErr)
					http.Error(w, "failed to verify bot body binding", http.StatusInternalServerError)
					return
				}
				log.Printf("cloud worker binding repaired: uid=%d was=%s official_body=%s addr=%s", uid, boundBodyID, officialBodyID, requestRemoteAddr(r))
			}
			if existing, ok := hub.bodyLeases.conflicts(uid, officialBodyID); ok {
				log.Printf("cloud worker takeover: uid=%d kicking_body=%s connection=%s addr=%s", uid, existing.bodyID, existing.connectionID, requestRemoteAddr(r))
				if holder := hub.getClientByConnectionID(existing.connectionID); holder != nil {
					_ = holder.conn.Close()
				}
				// The closed connection releases its lease asynchronously; wait
				// briefly so this connection can take over without a 30s retry.
				deadline := time.Now().Add(2 * time.Second)
				for time.Now().Before(deadline) {
					if _, still := hub.bodyLeases.conflicts(uid, officialBodyID); !still {
						break
					}
					time.Sleep(25 * time.Millisecond)
				}
			}
		} else if err != nil {
			if strings.TrimSpace(r.Header.Get(botBodyIDHeader)) != "" || botBodyIDStrictMode() {
				http.Error(w, "missing or invalid bot body id", http.StatusBadRequest)
				return
			}
			bodyID = legacyBotBodyID(uid)
			boundBodyID, err := hub.db.GetBotBodyID(uid)
			if err != nil {
				log.Printf("legacy bot body lookup failed: uid=%d err=%v", uid, err)
				http.Error(w, "failed to verify bot body binding", http.StatusInternalServerError)
				return
			}
			if boundBodyID != "" {
				log.Printf("legacy bot websocket denied: uid=%d bound_body=%s addr=%s", uid, boundBodyID, requestRemoteAddr(r))
				http.Error(w, fmt.Sprintf("bot is bound to body %s; update agent to send %s", boundBodyID, botBodyIDHeader), http.StatusConflict)
				return
			}
			log.Printf("legacy bot websocket without %s accepted temporarily: uid=%d addr=%s", botBodyIDHeader, uid, requestRemoteAddr(r))
		} else {
			boundBodyID, allowed, err := hub.db.EnsureBotBodyBinding(uid, bodyID)
			if err != nil {
				log.Printf("bot body binding failed: uid=%d body=%s err=%v", uid, bodyID, err)
				http.Error(w, "failed to verify bot body binding", http.StatusInternalServerError)
				return
			}
			if !allowed {
				if existing, ok := hub.bodyLeases.conflicts(uid, bodyID); ok {
					log.Printf("bot duplicate connection denied: uid=%d body=%s existing_body=%s addr=%s", uid, bodyID, existing.bodyID, requestRemoteAddr(r))
					http.Error(w, fmt.Sprintf("bot already connected from body %s", existing.bodyID), http.StatusConflict)
					return
				}
				// A missing in-memory lease only means the previous Runtime is
				// currently disconnected. It is not owner authorization to move a
				// durable Bot identity to another body. Keep the binding unchanged;
				// an explicit owner-authorized transfer flow must perform migration.
				log.Printf("bot body rebind denied: uid=%d bound_body=%s requested_body=%s addr=%s", uid, boundBodyID, bodyID, requestRemoteAddr(r))
				http.Error(w, fmt.Sprintf("bot is bound to body %s; explicit owner-authorized Runtime transfer required", boundBodyID), http.StatusConflict)
				return
			}
		}
		if existing, ok := hub.bodyLeases.conflicts(uid, bodyID); ok {
			log.Printf("bot duplicate connection denied: uid=%d body=%s existing_body=%s addr=%s", uid, bodyID, existing.bodyID, requestRemoteAddr(r))
			http.Error(w, fmt.Sprintf("bot already connected from body %s", existing.bodyID), http.StatusConflict)
			return
		}
	}

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("ws upgrade error: %v", err)
		return
	}
	if isBotAPIKey {
		connectionID = newBotBodyConnectionID()
		result, err := hub.bodyLeases.acquire(uid, bodyID, connectionID)
		if err != nil {
			closeBotBodyRejectedConn(conn, result.Lease)
			return
		}
	}

	var authSessionFingerprint [32]byte
	hasAuthSessionFingerprint := false
	if tok := extractToken(r); tok != "" {
		authSessionFingerprint = sha256.Sum256([]byte(tok))
		hasAuthSessionFingerprint = true
	}

	client := &Client{
		hub:                       hub,
		conn:                      conn,
		uid:                       uid,
		remoteAddr:                requestRemoteAddr(r),
		displayName:               displayName,
		accountType:               acctType,
		bodyID:                    bodyID,
		installationID:            installationID,
		connectionID:              connectionID,
		authSessionFingerprint:    authSessionFingerprint,
		hasAuthSessionFingerprint: hasAuthSessionFingerprint,
		deviceConnector:           connectorClaims,
		botRuntimeCredential:      runtimeCredentialClaims,
		wikiAgentUID:              wikiAgentUID,
		send:                      make(chan []byte, 256),
	}

	if !hub.registerClient(client) {
		hub.bodyLeases.release(uid, bodyID, connectionID)
		return
	}

	go client.WritePump()
	go client.ReadPump(hub.handleMessage)
}

func closeBotBodyRejectedConn(conn *websocket.Conn, lease botBodyLease) {
	reason := "bot already connected"
	if lease.bodyID != "" {
		reason = fmt.Sprintf("bot already connected from body %s", lease.bodyID)
	}
	_ = conn.WriteControl(
		websocket.CloseMessage,
		websocket.FormatCloseMessage(websocket.ClosePolicyViolation, reason),
		time.Now().Add(writeWait),
	)
	_ = conn.Close()
}

func requestRemoteAddr(r *http.Request) string {
	if r == nil {
		return ""
	}

	if realIP := strings.TrimSpace(r.Header.Get("X-Real-IP")); realIP != "" {
		return realIP
	}

	if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
		parts := strings.Split(forwarded, ",")
		if len(parts) > 0 {
			if addr := strings.TrimSpace(parts[0]); addr != "" {
				return addr
			}
		}
	}

	return r.RemoteAddr
}

// handleMessage dispatches incoming client messages.
func (h *Hub) handleMessage(client *Client, msg *ClientMessage) {
	if client != nil && client.wikiAgentUID > 0 && msg != nil && (msg.Pub != nil || msg.Sub != nil || msg.Get != nil || msg.Note != nil || msg.Set != nil || msg.Del != nil || msg.Friend != nil || msg.ArtifactResult != nil || msg.SkillMutationGrant != nil) {
		h.SendToClient(client, &ServerMessage{Ctrl: &MsgServerCtrl{Code: http.StatusForbidden, Text: "wiki connections are read-only"}})
		return
	}
	if client != nil && client.deviceConnector != nil && !deviceConnectorMessageAllowed(msg) {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{
				Code: http.StatusForbidden,
				Text: "device connector connections may only register a device and return device_rpc results",
			},
		})
		return
	}
	switch {
	case msg.Pub != nil:
		h.handlePub(client, msg.Pub)
	case msg.Sub != nil:
		h.handleSub(client, msg.Sub)
	case msg.Note != nil:
		h.handleNote(client, msg.Note)
	case msg.Hi != nil:
		h.handleHi(client, client.displayName, msg.Hi)
	case msg.Get != nil:
		h.handleGet(client, msg.Get)
	case msg.DeviceRPC != nil:
		h.handleDeviceRPC(client, msg.DeviceRPC)
	case msg.ThinToolRPC != nil:
		h.handleThinToolRPC(client, msg.ThinToolRPC)
	case msg.ArtifactResult != nil:
		h.handleArtifactResultReceipt(client, msg.ArtifactResult)
	case msg.ArtifactWebMcp != nil:
		h.handleArtifactWebMcp(client, msg.ArtifactWebMcp)
	case msg.SkillMutationGrant != nil:
		h.handleSkillMutationGrant(client, msg.SkillMutationGrant)
	case msg.DeviceGrantRenewal != nil:
		h.handleDeviceGrantRenewal(client, msg.DeviceGrantRenewal)
	}
}

func deviceConnectorMessageAllowed(msg *ClientMessage) bool {
	if msg == nil {
		return false
	}
	if msg.DeviceGrantRenewal != nil {
		return false
	}
	if msg.Acc != nil || msg.Login != nil || msg.Sub != nil || msg.Pub != nil || msg.Get != nil || msg.Set != nil || msg.Del != nil || msg.Note != nil || msg.Friend != nil || msg.ArtifactResult != nil || msg.ArtifactWebMcp != nil || msg.SkillMutationGrant != nil {
		return false
	}
	actions := 0
	if msg.Hi != nil {
		actions++
	}
	if msg.DeviceRPC != nil {
		actions++
		if strings.ToLower(strings.TrimSpace(msg.DeviceRPC.Type)) != deviceRPCTypeResult {
			return false
		}
	}
	if msg.ThinToolRPC != nil {
		actions++
		if strings.ToLower(strings.TrimSpace(msg.ThinToolRPC.Type)) != thinToolRPCTypeResult {
			return false
		}
	}
	return actions == 1
}

// handleHi responds to the handshake message.
func (h *Hub) handleHi(client *Client, displayName string, msg *MsgClientHi) {
	// This replaces the complete capability set on every handshake. A
	// reconnect into an older runtime therefore cannot retain an opt-in made by
	// a previous connection.
	client.setRuntimeCapabilities(msg.RuntimeCapabilities)
	h.setClientMessagingAttention(client, messagingClientAttention{
		SubscriptionID: msg.PushSubscriptionID,
		ActiveTopic:    msg.ActiveTopic,
		Visible:        normalizePageVisibility(msg.Visibility) == pageVisibilityVisible,
		Focused:        msg.Focused,
	})
	deviceParams, ok := h.bindClientDeviceFromHi(client, msg)
	if !ok {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{
				ID:   msg.ID,
				Code: 400,
				Text: "invalid device",
			},
		})
		return
	}
	features := []string{"client_msg_id", "device_rpc", "thin_tool_rpc", "device_grant_renewal.v1", "remote_shell_timeout.v1", "artifact_webmcp.v1"}
	if client.accountType == types.AccountBot && client.deviceConnector == nil {
		features = append(features, "reply_preview.v1")
	}
	params := map[string]interface{}{
		"ver":   "0.1.0",
		"build": "catscompany",
		"uid":   formatUID(client.uid),
		"name":  displayName,
	}
	if client.accountType == types.AccountHuman && client.deviceConnector == nil && h.artifactPreviewSessions != nil {
		if session, err := h.artifactPreviewSessions.issue(client.uid, h.clientRoute(client)); err == nil {
			params["artifact_preview_session"] = session
			features = append(features, "artifact_result_precise_delivery")
		}
	}
	params["features"] = features
	if client.accountType == types.AccountBot && client.bodyID != "" {
		params["body_lease"] = h.BotBodyStatus(client.uid)
	}
	if deviceParams != nil {
		params["device"] = deviceParams
	}
	h.SendToClient(client, &ServerMessage{
		Ctrl: &MsgServerCtrl{
			ID:     msg.ID,
			Code:   200,
			Text:   "ok",
			Params: params,
		},
	})
}

func (h *Hub) validateMessagePublish(uid int64, accountType types.AccountType, topic string, applyRateLimit bool, annotationReview ...bool) (int, string) {
	if h == nil {
		return 0, ""
	}
	if code, text := sessionForkPublishError(h.db, topic); code != 0 {
		return code, text
	}
	if applyRateLimit && h.rateLimiter != nil {
		if !h.rateLimiter.Allow(uid, accountType) {
			return http.StatusTooManyRequests, "rate limit exceeded"
		}
	}

	if isGroupTopic(topic) {
		groupID := extractGroupID(topic)
		if groupID == 0 {
			return http.StatusBadRequest, "invalid group topic"
		}
		if h.isChannelManagedGroup(groupID) && accountType == types.AccountHuman && !(len(annotationReview) > 0 && annotationReview[0]) {
			return http.StatusNotFound, "group not found"
		}
		isMember, err := h.db.IsGroupMember(groupID, uid)
		if err != nil || !isMember {
			return http.StatusForbidden, "not a group member"
		}
		isMuted, _ := h.db.IsMemberMuted(groupID, uid)
		if isMuted {
			return http.StatusForbidden, "you are muted in this group"
		}
		return 0, ""
	}

	peerUID := extractPeerUID(topic, uid)
	if peerUID == 0 {
		return http.StatusBadRequest, "invalid p2p topic"
	}
	if code, text := validateAgentP2PMessageAccess(h.db, uid, accountType, peerUID); code != 0 {
		return code, text
	}
	if !h.checkBotToBot(uid, peerUID) {
		return http.StatusTooManyRequests, "bot-to-bot conversation limit reached"
	}
	return 0, ""
}

func (h *Hub) validateTopicReadAccess(uid int64, accountType types.AccountType, topic string) (int, string) {
	if h == nil {
		return 0, ""
	}
	if h.db == nil {
		return http.StatusInternalServerError, "topic access unavailable"
	}
	if isGroupTopic(topic) {
		groupID := extractGroupID(topic)
		if groupID == 0 {
			return http.StatusBadRequest, "invalid group topic"
		}
		if h.isChannelManagedGroup(groupID) && accountType == types.AccountHuman {
			return http.StatusNotFound, "group not found"
		}
		isMember, err := h.db.IsGroupMember(groupID, uid)
		if err != nil || !isMember {
			return http.StatusForbidden, "not a group member"
		}
		return 0, ""
	}

	peerUID := extractPeerUID(topic, uid)
	if peerUID == 0 {
		return http.StatusBadRequest, "invalid p2p topic"
	}
	if code, text := validateAgentP2PMessageAccess(h.db, uid, accountType, peerUID); code != 0 {
		return code, text
	}
	return 0, ""
}

func (h *Hub) isChannelManagedGroup(groupID int64) bool {
	if h == nil || h.db == nil || groupID <= 0 {
		return true
	}
	groups, ok := h.db.(store.ChannelManagedGroupStore)
	if !ok {
		log.Printf("channel-managed group lookup unavailable for group %d", groupID)
		return true
	}
	managed, err := groups.IsChannelManagedGroup(groupID)
	if err != nil {
		log.Printf("channel-managed group lookup failed for group %d: %v", groupID, err)
		return true
	}
	return managed
}

// handlePub handles a publish (send message) request.
func (h *Hub) handlePub(client *Client, msg *MsgClientPub) {
	uid := client.uid
	topic := msg.Topic
	if isStreamPub(msg) {
		h.handleStreamPub(client, msg, topic)
		return
	}

	// Rate limit check
	if h.rateLimiter != nil {
		if !h.rateLimiter.Allow(uid, client.accountType) {
			h.SendToClient(client, &ServerMessage{
				Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 429, Text: "rate limit exceeded"},
			})
			return
		}
	}

	req := messageRequestFromPub(msg)
	payload, err := normalizeMessageRequest(req)
	if err != nil {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 400, Text: err.Error()},
		})
		return
	}

	if code, text := h.validateMessagePublish(uid, client.accountType, topic, false); code != 0 {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: code, Text: text},
		})
		return
	}
	candidateMetadata := payload.Metadata
	payload.Metadata, payload.ArtifactContextRef = h.extractArtifactContextDelivery(uid, topic, candidateMetadata)
	_, payload.ArtifactTaskRef, err = h.extractArtifactTaskDelivery(uid, topic, payload.ClientMsgID, candidateMetadata)
	if err != nil {
		code := 400
		if errors.Is(err, errArtifactTaskDeliveryPending) {
			code = 409
		}
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: code, Text: err.Error()},
		})
		return
	}
	sawGatewayAnnotationsIngress := hasGatewayAnnotationsMetadata(payload.Metadata)
	payload.Metadata = h.validateAppOpenMetadata(uid, topic, payload.Metadata)
	payload.Metadata = h.validateGatewayAnnotationReplyMetadata(uid, topic, payload.Metadata)
	payload.Metadata, err = h.validateGatewayAnnotationsMetadata(uid, topic, payload.Metadata)
	if err != nil {
		// A rejected annotated message must never strand a task delivery
		// lease reserved by the earlier extraction step.
		if payload.ArtifactTaskRef != nil {
			h.artifactTasks.releaseDelivery(payload.ArtifactTaskRef)
		}
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: 400, Text: err.Error()},
		})
		return
	}
	payload.Metadata, payload.FileAnnotationsRef, err = h.validateFileAnnotationsMetadata(uid, topic, payload.Metadata, false)
	if err != nil {
		if payload.ArtifactTaskRef != nil {
			h.artifactTasks.releaseDelivery(payload.ArtifactTaskRef)
		}
		h.SendToClient(client, &ServerMessage{Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: 400, Text: err.Error()}})
		return
	}
	if sawGatewayAnnotationsIngress && (isTransientRuntimePayload(payload) || isTaskStatusPayload(payload)) {
		if payload.ArtifactTaskRef != nil {
			h.artifactTasks.releaseDelivery(payload.ArtifactTaskRef)
		}
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: 400, Text: "gateway_annotations require a persisted visible message"},
		})
		return
	}
	if payload.ArtifactTaskRef != nil && (isTransientRuntimePayload(payload) || isTaskStatusPayload(payload)) {
		h.artifactTasks.releaseDelivery(payload.ArtifactTaskRef)
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: 400, Text: "Artifact task references require a persisted visible message"},
		})
		return
	}
	if payload.ArtifactTaskRef != nil && !payload.ArtifactTaskRef.AlreadyDelivered &&
		!h.IsOnline(payload.ArtifactTaskRef.AgentUID) {
		h.artifactTasks.failDelivery(payload.ArtifactTaskRef, "agent_offline", "Artifact task Agent is not connected")
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: 409, Text: "Artifact task Agent is offline"},
		})
		return
	}

	// Route based on topic type
	if isGroupTopic(topic) {
		h.handleGroupPub(client, msg, topic, payload)
		return
	}

	// --- P2P message handling ---

	// Ensure topic exists
	h.db.CreateTopic(topic, "p2p", uid)

	if isTransientRuntimePayload(payload) {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{
				ID:    msg.ID,
				Topic: topic,
				Code:  200,
				Text:  "ok",
				Params: map[string]interface{}{
					"seq": 0,
				},
			},
		})
		h.fanoutNormalizedMessage(uid, topic, msg.ReplyTo, payload, 0, client)
		return
	}

	if isTaskStatusPayload(payload) {
		h.handleTaskStatusPub(client, msg, topic, payload)
		return
	}

	result, err := saveNormalizedMessage(h.db, topic, uid, msg.ReplyTo, payload)
	if err != nil {
		if payload.ArtifactTaskRef != nil {
			h.artifactTasks.releaseDelivery(payload.ArtifactTaskRef)
		}
		log.Printf("save message error: %v", err)
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 500, Text: "save failed"},
		})
		return
	}

	if !result.Duplicate && payload.ArtifactTaskRef == nil && client.hasAuthSessionFingerprint && client.accountType == types.AccountHuman {
		if sidebar := h.resolveArtifactSidebar(context.Background(), uid, topic, msg.Metadata, client.authSessionFingerprint); sidebar != nil {
			payload.ArtifactContextRef = sidebar
		}
	}
	if !result.Duplicate && payload.ArtifactTaskRef == nil && payload.ArtifactContextRef == nil && client.accountType == types.AccountHuman && msg.Metadata[artifactV2IDMetadataKey] != nil {
		if sidebar := h.resolveArtifactV2Sidebar(context.Background(), uid, topic, msg.Metadata); sidebar != nil {
			payload.ArtifactContextRef = sidebar
		}
	}
	if payload.ArtifactTaskRef != nil {
		if failure := h.deliverPersistedArtifactTaskMessage(
			uid, topic, msg.ReplyTo, payload, result, client,
		); failure != nil {
			h.SendToClient(client, &ServerMessage{
				Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: failure.HTTPStatus, Text: failure.PublicMessage},
			})
			return
		}
	}

	h.betaOps.recordChat(uid, payload, result)

	// Confirm to sender only after an Artifact task turn has reached the Agent queue.
	h.SendToClient(client, &ServerMessage{
		Ctrl: &MsgServerCtrl{
			ID:    msg.ID,
			Topic: topic,
			Code:  200,
			Text:  "ok",
			Params: map[string]interface{}{
				"seq":           result.ID,
				"duplicate":     result.Duplicate,
				"client_msg_id": payload.ClientMsgID,
			},
		},
	})

	if !result.Duplicate && payload.ArtifactTaskRef == nil {
		h.fanoutNormalizedMessage(uid, topic, msg.ReplyTo, payload, result.ID, client)
	}
}

func isStreamPub(msg *MsgClientPub) bool {
	if msg == nil {
		return false
	}
	msgType := strings.TrimSpace(firstNonEmpty(msg.Type, msg.MsgType))
	return msgType == "stream_delta" || msgType == "stream_cancel"
}

func (h *Hub) handleStreamPub(client *Client, msg *MsgClientPub, topic string) {
	if code, text := sessionForkPublishError(h.db, topic); code != 0 {
		h.SendToClient(client, &ServerMessage{Ctrl: &MsgServerCtrl{ID: msg.ID, Code: code, Text: text}})
		return
	}
	uid := client.uid
	streamID := firstMetadataString(msg.Metadata, "stream_id")
	streamType := strings.TrimSpace(firstNonEmpty(msg.Type, msg.MsgType))
	if strings.TrimSpace(topic) == "" {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 400, Text: "topic required"},
		})
		return
	}
	if streamID == "" {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 400, Text: "stream_id required"},
		})
		return
	}
	replyPreview := firstMetadataString(msg.Metadata, "control") == "reply_preview"
	if replyPreview && client.accountType != types.AccountBot {
		h.SendToClient(client, &ServerMessage{Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: 403, Text: "reply preview requires an Agent"}})
		return
	}
	if streamType == "stream_delta" {
		switch control := firstMetadataString(msg.Metadata, "control"); control {
		case "stop_task", "followup_task", "task_control_result":
			h.handleTaskControl(client, msg, topic, streamID, control)
			return
		}
	}

	_, displayContent := normalizeRawContent(msg.Content)
	delta := normalizeContentText(displayContent)

	if isGroupTopic(topic) {
		groupID := extractGroupID(topic)
		if groupID == 0 {
			h.SendToClient(client, &ServerMessage{
				Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 400, Text: "invalid group topic"},
			})
			return
		}
		if streamType == "stream_delta" {
			if cached, hit := client.getStreamPubCache(topic, streamID, time.Now()); hit {
				h.SendToClient(client, streamDeltaAck(msg.ID, topic, streamID))
				if delta != "" {
					h.fanoutGroupStreamEventWithMembers(uid, topic, streamType, delta, msg.Metadata, cached.groupMembers, cached.channelManaged)
				}
				return
			}
		}

		channelManaged := h.isChannelManagedGroup(groupID)
		if channelManaged && client.accountType == types.AccountHuman {
			h.SendToClient(client, &ServerMessage{
				Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 404, Text: "group not found"},
			})
			return
		}

		isMember, err := h.db.IsGroupMember(groupID, uid)
		if err != nil || !isMember {
			h.SendToClient(client, &ServerMessage{
				Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 403, Text: "not a group member"},
			})
			return
		}

		isMuted, _ := h.db.IsMemberMuted(groupID, uid)
		if isMuted {
			h.SendToClient(client, &ServerMessage{
				Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 403, Text: "you are muted in this group"},
			})
			return
		}

		if streamType == "stream_cancel" {
			client.deleteStreamPubCache(topic, streamID)
			if replyPreview {
				h.SendToClient(client, streamDeltaAck(msg.ID, topic, streamID))
				h.fanoutStreamEvent(uid, topic, streamType, "", msg.Metadata, client)
				return
			}
			targetBotUID, members, code, text := h.authorizeGroupStreamCancel(groupID, uid, msg.Metadata)
			if code != 0 {
				h.SendToClient(client, &ServerMessage{
					Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: code, Text: text},
				})
				return
			}
			h.SendToClient(client, streamDeltaAck(msg.ID, topic, streamID))
			h.fanoutGroupStreamCancel(uid, topic, streamID, targetBotUID, msg.Metadata, members)
			h.groupTurns.clear(groupID, targetBotUID)
			return
		}

		members, membersErr := h.db.GetGroupMembers(groupID)
		if membersErr == nil {
			now := time.Now()
			client.setStreamPubCache(topic, streamID, clientStreamPubCacheEntry{
				expiresAt:      now.Add(streamPubAuthCacheTTL),
				channelManaged: channelManaged,
				groupMembers:   members,
			}, now)
		}

		h.SendToClient(client, streamDeltaAck(msg.ID, topic, streamID))
		if delta != "" {
			if membersErr == nil {
				h.fanoutGroupStreamEventWithMembers(uid, topic, streamType, delta, msg.Metadata, members, channelManaged)
			} else {
				h.fanoutStreamEvent(uid, topic, streamType, delta, msg.Metadata, client)
			}
		}
		return
	}

	peerUID := extractPeerUID(topic, uid)
	if peerUID == 0 {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 400, Text: "invalid p2p topic"},
		})
		return
	}
	if streamType == "stream_delta" {
		if _, hit := client.getStreamPubCache(topic, streamID, time.Now()); hit {
			h.SendToClient(client, streamDeltaAck(msg.ID, topic, streamID))
			if delta != "" {
				h.fanoutStreamEvent(uid, topic, streamType, delta, msg.Metadata, client)
			}
			return
		}
	}
	if code, text := h.validateMessagePublish(uid, client.accountType, topic, false); code != 0 {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: code, Text: text},
		})
		return
	}

	h.db.CreateTopic(topic, "p2p", uid)
	if streamType == "stream_cancel" {
		client.deleteStreamPubCache(topic, streamID)
	} else {
		now := time.Now()
		client.setStreamPubCache(topic, streamID, clientStreamPubCacheEntry{
			expiresAt: now.Add(streamPubAuthCacheTTL),
		}, now)
	}
	h.SendToClient(client, streamDeltaAck(msg.ID, topic, streamID))
	if delta != "" || streamType == "stream_cancel" {
		h.fanoutStreamEvent(uid, topic, streamType, delta, msg.Metadata, client)
	}
}

func streamDeltaAck(id, topic, streamID string) *ServerMessage {
	return &ServerMessage{
		Ctrl: &MsgServerCtrl{
			ID:    id,
			Topic: topic,
			Code:  200,
			Text:  "ok",
			Params: map[string]interface{}{
				"stream_id": streamID,
			},
		},
	}
}

func buildStreamEventMessage(uid int64, topicID string, streamType string, content string, metadata map[string]interface{}) *ServerMessage {
	if streamType == "" {
		streamType = "stream_delta"
	}
	streamMetadata := map[string]interface{}{}
	// Streaming events are transport-only: neither the annotation attachment
	// nor any (forged) server-context copy may ride them.
	streamBase := metadataWithoutXiaobaRuntime(metadataWithoutGatewayAnnotationContext(metadataWithoutGatewayAnnotations(metadataWithoutArtifactContext(metadata))))
	// A stream fragment is not an answer: an application request must ride only
	// the persisted message, never a delta that repeats.
	streamBase = metadataWithoutAppOpen(streamBase)
	for key, value := range streamBase {
		streamMetadata[key] = value
	}
	streamMetadata["stream_event"] = strings.TrimPrefix(streamType, "stream_")

	return &ServerMessage{
		Data: &MsgServerData{
			Topic:    topicID,
			From:     formatUID(uid),
			SeqID:    0,
			Content:  content,
			Type:     streamType,
			MsgType:  "text",
			Metadata: streamMetadata,
			Mode:     "stream",
			Role:     "assistant",
		},
	}
}

func (h *Hub) fanoutGroupStreamEventWithMembers(uid int64, topicID string, streamType string, content string, metadata map[string]interface{}, members []*types.GroupMember, channelManaged bool) {
	if h == nil || len(members) == 0 {
		return
	}
	dataMsg := buildStreamEventMessage(uid, topicID, streamType, content, metadata)
	h.broadcastToGroupWithMembers(members, channelManaged, dataMsg, uid)
}

func (h *Hub) fanoutStreamEvent(uid int64, topicID string, streamType string, content string, metadata map[string]interface{}, exclude *Client) {
	if h == nil {
		return
	}
	dataMsg := buildStreamEventMessage(uid, topicID, streamType, content, metadata)
	streamMetadata := dataMsg.Data.Metadata

	if isGroupTopic(topicID) {
		groupID := extractGroupID(topicID)
		if groupID == 0 {
			return
		}
		h.broadcastToGroup(groupID, dataMsg, uid)
		return
	}

	peerUID := extractPeerUID(topicID, uid)
	if peerUID == 0 {
		return
	}
	if firstMetadataString(streamMetadata, "control") == "reply_preview" {
		peer, err := h.db.GetUser(peerUID)
		if err == nil && peer != nil && peer.AccountType == types.AccountHuman {
			h.SendToUser(peerUID, dataMsg)
		}
		return
	}
	h.SendToUserExcept(uid, dataMsg, exclude)
	h.SendToUser(peerUID, dataMsg)
}

// handleGroupPub handles publishing a message to a group topic.
func (h *Hub) handleGroupPub(client *Client, msg *MsgClientPub, topic string, payload *normalizedMessagePayload) {
	uid := client.uid
	groupID := extractGroupID(topic)
	if groupID == 0 {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 400, Text: "invalid group topic"},
		})
		return
	}

	// Verify sender is a group member
	isMember, err := h.db.IsGroupMember(groupID, uid)
	if err != nil || !isMember {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 403, Text: "not a group member"},
		})
		return
	}

	// Check if member is muted
	isMuted, _ := h.db.IsMemberMuted(groupID, uid)
	if isMuted {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 403, Text: "you are muted in this group"},
		})
		return
	}

	if isTransientRuntimePayload(payload) {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{
				ID:    msg.ID,
				Topic: topic,
				Code:  200,
				Text:  "ok",
				Params: map[string]interface{}{
					"seq": 0,
				},
			},
		})
		h.fanoutNormalizedMessage(uid, topic, msg.ReplyTo, payload, 0, client)
		return
	}

	if isTaskStatusPayload(payload) {
		h.handleTaskStatusPub(client, msg, topic, payload)
		return
	}

	result, err := saveNormalizedMessage(h.db, topic, uid, msg.ReplyTo, payload)
	if err != nil {
		if payload.ArtifactTaskRef != nil {
			h.artifactTasks.releaseDelivery(payload.ArtifactTaskRef)
		}
		log.Printf("save group message error: %v", err)
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{ID: msg.ID, Code: 500, Text: "save failed"},
		})
		return
	}

	if !result.Duplicate && payload.ArtifactTaskRef == nil && client.hasAuthSessionFingerprint && client.accountType == types.AccountHuman {
		if sidebar := h.resolveArtifactSidebar(context.Background(), uid, topic, msg.Metadata, client.authSessionFingerprint); sidebar != nil {
			payload.ArtifactContextRef = sidebar
		}
	}
	if !result.Duplicate && payload.ArtifactTaskRef == nil && payload.ArtifactContextRef == nil && client.accountType == types.AccountHuman && msg.Metadata[artifactV2IDMetadataKey] != nil {
		if sidebar := h.resolveArtifactV2Sidebar(context.Background(), uid, topic, msg.Metadata); sidebar != nil {
			payload.ArtifactContextRef = sidebar
		}
	}
	if payload.ArtifactTaskRef != nil {
		if failure := h.deliverPersistedArtifactTaskMessage(
			uid, topic, msg.ReplyTo, payload, result, client,
		); failure != nil {
			h.SendToClient(client, &ServerMessage{
				Ctrl: &MsgServerCtrl{ID: msg.ID, Topic: topic, Code: failure.HTTPStatus, Text: failure.PublicMessage},
			})
			return
		}
	}

	h.betaOps.recordChat(uid, payload, result)

	// Confirm to sender only after an Artifact task turn has reached the Agent queue.
	h.SendToClient(client, &ServerMessage{
		Ctrl: &MsgServerCtrl{
			ID:    msg.ID,
			Topic: topic,
			Code:  200,
			Text:  "ok",
			Params: map[string]interface{}{
				"seq":           result.ID,
				"duplicate":     result.Duplicate,
				"client_msg_id": payload.ClientMsgID,
			},
		},
	})

	if !result.Duplicate && payload.ArtifactTaskRef == nil {
		h.fanoutNormalizedMessage(uid, topic, msg.ReplyTo, payload, result.ID, client)
	}
}

func messageRequestFromPub(msg *MsgClientPub) *SendMessageRequest {
	if msg == nil {
		return nil
	}
	return &SendMessageRequest{
		TopicID:       msg.Topic,
		ClientMsgID:   msg.ClientMsgID,
		Content:       msg.Content,
		ContentBlocks: msg.ContentBlocks,
		Metadata:      msg.Metadata,
		MsgType:       msg.MsgType,
		Type:          msg.Type,
		Mode:          msg.Mode,
		Role:          msg.Role,
		ReplyTo:       msg.ReplyTo,
		Mentions:      msg.Mentions,
	}
}

// broadcastToGroup sends a message to all online members of a group.
// If excludeUID > 0, that user is skipped.
func (h *Hub) broadcastToGroup(groupID int64, msg *ServerMessage, excludeUID int64) {
	channelManaged := h.isChannelManagedGroup(groupID)
	replyPreview := msg != nil && msg.Data != nil && (msg.Data.Type == "stream_delta" || msg.Data.Type == "stream_cancel") &&
		firstMetadataString(msg.Data.Metadata, "control") == "reply_preview"
	if replyPreview && channelManaged {
		return
	}
	members, err := h.db.GetGroupMembers(groupID)
	if err != nil {
		log.Printf("broadcastToGroup: failed to get members for group %d: %v", groupID, err)
		return
	}
	h.broadcastToGroupWithMembers(members, channelManaged, msg, excludeUID)
}

func (h *Hub) broadcastToGroupWithMembers(members []*types.GroupMember, channelManaged bool, msg *ServerMessage, excludeUID int64) {
	if len(members) == 0 || msg == nil {
		return
	}
	replyPreview := msg.Data != nil && (msg.Data.Type == "stream_delta" || msg.Data.Type == "stream_cancel") &&
		firstMetadataString(msg.Data.Metadata, "control") == "reply_preview"
	if replyPreview && channelManaged {
		return
	}
	data, err := json.Marshal(msg)
	if err != nil {
		log.Printf("broadcastToGroup: marshal error: %v", err)
		return
	}
	for _, m := range members {
		if m == nil || m.UserID == excludeUID || (replyPreview && m.IsBot) {
			continue
		}
		if channelManaged {
			isBot := m.IsBot
			if !isBot {
				if client := h.getClient(m.UserID); client != nil {
					isBot = client.accountType == types.AccountBot
				}
			}
			if !isBot {
				continue
			}
		}
		h.sendRawToUser(m.UserID, data)
	}
}

func cloneDataMessageWithMetadata(msg *ServerMessage, metadata map[string]interface{}) *ServerMessage {
	if msg == nil || msg.Data == nil {
		return msg
	}
	data := *msg.Data
	data.Metadata = metadata
	return &ServerMessage{
		Ctrl:                     msg.Ctrl,
		Data:                     &data,
		Pres:                     msg.Pres,
		Meta:                     msg.Meta,
		Info:                     msg.Info,
		Friend:                   msg.Friend,
		suppressPushNotification: msg.suppressPushNotification,
		artifactContextRef:       msg.artifactContextRef,
		artifactTaskRef:          msg.artifactTaskRef,
	}
}

// cloneDataMessageWithActivation copies a message for one bot recipient and
// stamps the activation verdict. The copy keeps sibling deliveries independent,
// so a verdict for one bot cannot leak into another's message.
//
// It also rewrites mentions to match the verdict. Deployed clients decide
// whether to answer from mentions and member_count, so a server that only set
// the new flag would see those clients drop messages the server had activated.
// Rewriting mentions makes one server-side decision authoritative for every
// client version, and the flag carries the same answer without the overloaded
// "someone typed @me" meaning.
func cloneDataMessageWithActivation(msg *ServerMessage, activated bool, botUID int64) *ServerMessage {
	if msg == nil || msg.Data == nil {
		return msg
	}
	data := *msg.Data
	data.Activated = &activated
	if activated {
		data.Mentions = []string{formatUID(botUID)}
	} else {
		data.Mentions = nil
	}
	return &ServerMessage{
		Ctrl:                     msg.Ctrl,
		Data:                     &data,
		Pres:                     msg.Pres,
		Meta:                     msg.Meta,
		Info:                     msg.Info,
		Friend:                   msg.Friend,
		suppressPushNotification: msg.suppressPushNotification,
		artifactContextRef:       msg.artifactContextRef,
		artifactTaskRef:          msg.artifactTaskRef,
	}
}

// isGroupTopic checks if a topic ID is a group topic.
func isGroupTopic(topic string) bool {
	return len(topic) > 4 && topic[:4] == "grp_"
}

// extractGroupID extracts the group ID from a group topic string "grp_{id}".
func extractGroupID(topic string) int64 {
	if !isGroupTopic(topic) {
		return 0
	}
	return parseInt64(topic[4:])
}

// handleSub handles a subscribe request (join a topic).
func (h *Hub) handleSub(client *Client, msg *MsgClientSub) {
	if code, text := h.validateTopicReadAccess(client.uid, client.accountType, msg.Topic); code != 0 {
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{
				ID:    msg.ID,
				Topic: msg.Topic,
				Code:  code,
				Text:  text,
			},
		})
		return
	}
	// For now, just acknowledge the subscription
	h.SendToClient(client, &ServerMessage{
		Ctrl: &MsgServerCtrl{
			ID:    msg.ID,
			Topic: msg.Topic,
			Code:  200,
			Text:  "ok",
		},
	})
}

// handleGet handles data retrieval requests (message history, online status).
func (h *Hub) handleGet(client *Client, msg *MsgClientGet) {
	uid := client.uid
	switch msg.What {
	case "task_statuses":
		h.handleTaskStatusHistory(client, msg)
	case "online":
		// Return online status of friends and owned bots.
		onlineList, err := BuildOnlineStatusList(h.db, h, uid)
		if err != nil {
			return
		}
		h.SendToClient(client, &ServerMessage{
			Meta: &MsgServerMeta{
				ID:    msg.ID,
				Topic: msg.Topic,
				Sub:   onlineList,
			},
		})

	case "history":
		if code, text := h.validateTopicReadAccess(uid, client.accountType, msg.Topic); code != 0 {
			h.SendToClient(client, &ServerMessage{
				Ctrl: &MsgServerCtrl{
					ID:    msg.ID,
					Topic: msg.Topic,
					Code:  code,
					Text:  text,
				},
			})
			return
		}
		// Fetch messages after a given seq ID for reconnection
		sinceID := int64(msg.SeqID)
		msgs, err := h.db.GetMessagesSince(msg.Topic, sinceID, 100)
		if err != nil {
			log.Printf("get history error: %v", err)
			return
		}
		// Send each message as a data message
		for _, m := range msgs {
			data := h.historyMessageDataForRecipient(client.uid, m)
			if data == nil {
				continue
			}
			h.SendToClient(client, &ServerMessage{
				Data: data,
			})
		}
		// Send ctrl to indicate history is complete
		h.SendToClient(client, &ServerMessage{
			Ctrl: &MsgServerCtrl{
				ID:    msg.ID,
				Topic: msg.Topic,
				Code:  200,
				Text:  "history complete",
			},
		})
	}
}

// handleNote handles typing indicators and read receipts.
func (h *Hub) handleNote(client *Client, msg *MsgClientNote) {
	if client == nil || msg == nil {
		return
	}
	if strings.EqualFold(strings.TrimSpace(msg.What), "attention") {
		h.setClientMessagingAttention(client, messagingClientAttention{
			SubscriptionID: msg.PushSubscriptionID,
			ActiveTopic:    msg.ActiveTopic,
			Visible:        normalizePageVisibility(msg.Visibility) == pageVisibilityVisible,
			Focused:        msg.Focused,
		})
		return
	}
	if strings.EqualFold(strings.TrimSpace(msg.What), "visibility") {
		h.setClientPageVisibility(client, msg.Visibility)
		return
	}
	uid := client.uid
	if code, _ := h.validateTopicReadAccess(uid, client.accountType, msg.Topic); code != 0 {
		return
	}
	infoMsg := &ServerMessage{
		Info: &MsgServerInfo{
			Topic: msg.Topic,
			From:  formatUID(uid),
			What:  msg.What,
			SeqID: msg.SeqID,
		},
	}

	// Group topic: broadcast to all members except sender
	if isGroupTopic(msg.Topic) {
		groupID := extractGroupID(msg.Topic)
		if groupID == 0 {
			return
		}
		h.broadcastToGroup(groupID, infoMsg, uid)
		return
	}

	// P2P topic: send to peer
	peerUID := extractPeerUID(msg.Topic, uid)
	if peerUID == 0 {
		return
	}
	h.SendToUser(peerUID, infoMsg)
}

// formatUID converts a numeric UID to a string identifier.
func formatUID(uid int64) string {
	return fmt.Sprintf("usr%d", uid)
}

// extractPeerUID extracts the other user's ID from a p2p topic ID.
// Topic format: "p2p_{smallerUID}_{largerUID}"
func extractPeerUID(topic string, selfUID int64) int64 {
	if len(topic) < 5 || topic[:4] != "p2p_" {
		return 0
	}
	rest := topic[4:]
	for i, c := range rest {
		if c == '_' {
			uid1 := parseInt64(rest[:i])
			uid2 := parseInt64(rest[i+1:])
			if uid1 == selfUID {
				return uid2
			}
			if uid2 == selfUID {
				return uid1
			}
			return 0
		}
	}
	return 0
}

func parseInt64(s string) int64 {
	var n int64
	for _, c := range s {
		if c < '0' || c > '9' {
			return 0
		}
		n = n*10 + int64(c-'0')
	}
	return n
}

func (h *Hub) getClient(uid int64) *Client {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for client := range h.clients[uid] {
		if client.deviceConnector != nil {
			continue
		}
		return client
	}
	return nil
}

// --- Bot-to-Bot loop protection ---

type botConvoTracker struct {
	mu       sync.Mutex
	counters map[string]*botConvoCount
}

type botConvoCount struct {
	count   int
	resetAt time.Time
}

const botConvoMaxTurns = 50 // max turns per 5 minutes between two bots
const botConvoWindow = 5 * time.Minute

func (h *Hub) checkBotToBot(senderUID, peerUID int64) bool {
	senderClient := h.getClient(senderUID)
	peerClient := h.getClient(peerUID)
	if senderClient == nil || peerClient == nil {
		return true
	}
	if senderClient.accountType != types.AccountBot || peerClient.accountType != types.AccountBot {
		return true // not bot-to-bot
	}

	// Generate a canonical key for this bot pair
	key := fmt.Sprintf("b2b_%d_%d", min64(senderUID, peerUID), max64(senderUID, peerUID))

	h.botConvo.mu.Lock()
	defer h.botConvo.mu.Unlock()

	cc, ok := h.botConvo.counters[key]
	now := time.Now()
	if !ok || now.After(cc.resetAt) {
		h.botConvo.counters[key] = &botConvoCount{count: 1, resetAt: now.Add(botConvoWindow)}
		return true
	}
	cc.count++
	if cc.count > botConvoMaxTurns {
		return false
	}
	return true
}

func min64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func shouldNotifyOfflineForMessage(msg *ServerMessage) bool {
	if msg == nil || msg.Data == nil || msg.Data.SeqID <= 0 {
		return false
	}
	if msg.suppressPushNotification {
		return false
	}

	data := msg.Data
	displayType := strings.ToLower(strings.TrimSpace(firstNonEmpty(data.Type, data.MsgType)))
	if !isUserVisibleMessageType(displayType) {
		return false
	}
	return !isInternalAgentWorkingMessage(displayType, data.Content, data.ContentBlocks)
}

func (h *Hub) enqueueOfflineUserPush(uid int64, topic, body string) bool {
	native := h.enqueueUserPushTransport(uid, topic, body, true)
	web := h.enqueueUserPushTransport(uid, topic, body, false)
	return native || web
}
func (h *Hub) enqueueUserPushTransport(uid int64, topic, body string, native bool) bool {
	if h == nil || uid <= 0 || (native && !h.nativePush.Enabled()) || (!native && !h.push.Enabled()) {
		return false
	}
	user, err := h.db.GetUser(uid)
	if err != nil || user == nil || user.AccountType != types.AccountHuman || user.State != 0 {
		return false
	}
	notification := PushNotification{
		Title: h.pushNotificationTitle(uid, topic),
		Body:  firstNonEmpty(pushNotificationExcerpt(body), "你有一条新消息"),
		URL:   "/",
		Tag:   "catsco-new-message",
	}
	allowed := func(ctx context.Context) bool { return !h.isConversationNotificationsMuted(ctx, uid, topic) }
	if native {
		notification.URL = topic
		return h.nativePush.Enqueue(uid, notification, allowed)
	}
	return h.push.EnqueueToUserWhen(uid, notification, allowed, func(subscription *types.PushSubscription) bool {
		return !h.hasMessagingClientAttention(uid, pushSubscriptionID(subscription.Endpoint), topic)
	})
}

func (h *Hub) isConversationNotificationsMuted(ctx context.Context, uid int64, topic string) bool {
	preferences, ok := h.db.(store.ConversationNotificationPreferenceStore)
	if !ok {
		return false
	}
	muted, err := preferences.IsConversationNotificationsMuted(ctx, uid, topic)
	if err != nil {
		log.Printf("push notification: failed to load conversation preference for uid=%d topic=%q: %v", uid, topic, err)
		// Preference storage is an optional filter. If it is unavailable, keep
		// the normal account-level delivery behavior instead of silently
		// dropping every conversation notification for this user.
		return false
	}
	return muted
}

func (h *Hub) pushNotificationTitle(uid int64, topic string) string {
	if h == nil || h.db == nil {
		return "CatsCo"
	}
	if titleDB, ok := h.db.(conversationTitleStore); ok {
		if titles, err := titleDB.GetConversationTitles(uid, []string{topic}); err == nil {
			if title := strings.TrimSpace(titles[topic]); title != "" {
				return truncateUTF8(title, maxPushNotificationTitleRunes)
			}
		}
	}
	if isGroupTopic(topic) {
		group, err := h.db.GetGroup(extractGroupID(topic))
		if err == nil && group != nil {
			if name := strings.TrimSpace(group.Name); name != "" {
				return truncateUTF8(name, maxPushNotificationTitleRunes)
			}
		}
	} else if peerUID := extractPeerUID(topic, uid); peerUID > 0 {
		user, err := h.db.GetUser(peerUID)
		if err == nil && user != nil {
			if name := strings.TrimSpace(firstNonEmpty(user.DisplayName, user.Username)); name != "" {
				return truncateUTF8(name, maxPushNotificationTitleRunes)
			}
		}
	}
	return "CatsCo"
}

func (h *Hub) notifyOfflineUserForMessage(uid, senderUID int64, msg *ServerMessage, senderPublishesTaskStatus bool) {
	topic := ""
	if msg != nil && msg.Data != nil {
		topic = msg.Data.Topic
	}
	body := pushNotificationMessageBody(msg)
	if !senderPublishesTaskStatus {
		h.enqueueOfflineUserPush(uid, topic, body)
		return
	}
	if h == nil || h.agentPush == nil {
		return
	}
	deliver := func(notificationBody string) bool {
		return h.enqueueUserPushTransport(uid, topic, notificationBody, false)
	}
	h.agentPush.observeVisibleMessageBody(uid, senderUID, msg, body, deliver)
	if h.nativeAgentPush != nil && h.nativePush.Enabled() {
		h.nativeAgentPush.observeVisibleMessageBody(uid, senderUID, msg, body, func(body string) bool {
			return h.enqueueUserPushTransport(uid, topic, body, true)
		})
	}
}

func pushNotificationMessageBody(msg *ServerMessage) string {
	if msg == nil || msg.Data == nil {
		return ""
	}
	var texts []string
	for _, block := range msg.Data.ContentBlocks {
		switch strings.ToLower(strings.TrimSpace(block.Type)) {
		case "text", "assistant_text":
			if text := strings.TrimSpace(firstNonEmpty(block.Text, block.Content)); text != "" {
				texts = append(texts, text)
			}
		}
	}
	if len(texts) > 0 {
		return pushNotificationExcerpt(strings.Join(texts, " "))
	}
	if text := pushNotificationContentText(msg.Data.Content); text != "" && !hasInternalAgentContentBlocks(msg.Data.ContentBlocks) {
		return pushNotificationExcerpt(text)
	}
	displayType := strings.ToLower(strings.TrimSpace(firstNonEmpty(msg.Data.Type, msg.Data.MsgType)))
	for _, block := range msg.Data.ContentBlocks {
		blockType := strings.ToLower(strings.TrimSpace(block.Type))
		if blockType != "" && blockType != "text" && blockType != "assistant_text" && !isInternalAgentContentBlock(blockType) {
			displayType = blockType
			break
		}
	}
	switch displayType {
	case "image":
		return "发来了一张图片"
	case "file":
		return "发来了一个文件"
	case "voice", "audio":
		return "发来了一条语音消息"
	default:
		return ""
	}
}

func hasInternalAgentContentBlocks(blocks []types.ContentBlock) bool {
	for _, block := range blocks {
		if isInternalAgentContentBlock(block.Type) {
			return true
		}
	}
	return false
}

func pushNotificationContentText(content interface{}) string {
	switch value := content.(type) {
	case string:
		return value
	case map[string]interface{}:
		if blockType, ok := value["type"].(string); ok && isInternalAgentContentBlock(blockType) {
			return ""
		}
		for _, key := range []string{"text", "content", "message", "summary", "value", "output", "answer", "result"} {
			if text := pushNotificationContentText(value[key]); strings.TrimSpace(text) != "" {
				return text
			}
		}
	case []interface{}:
		texts := make([]string, 0, len(value))
		for _, item := range value {
			if text := strings.TrimSpace(pushNotificationContentText(item)); text != "" {
				texts = append(texts, text)
			}
		}
		return strings.Join(texts, "\n")
	case []string:
		return strings.Join(value, "\n")
	case json.RawMessage:
		var decoded interface{}
		if json.Unmarshal(value, &decoded) == nil {
			return pushNotificationContentText(decoded)
		}
	case []byte:
		return pushNotificationContentText(json.RawMessage(value))
	}
	return ""
}

func pushNotificationExcerpt(value string) string {
	value = strings.Join(strings.Fields(strings.ReplaceAll(value, "\x00", "")), " ")
	if value == "" {
		return ""
	}
	truncated := truncateUTF8(value, maxPushNotificationBodyRunes)
	if truncated != value {
		return truncateUTF8(value, maxPushNotificationBodyRunes-1) + "…"
	}
	return value
}

// broadcastToGroupWithMentions delivers a group message to every online member
// and marks which bots the message activates.
//
// Delivery and activation are separate concerns. Every member receives the
// message so bots can see each other's work as context, while activation decides
// which bots open a turn. Activation is resolved once per message: a group with
// a single bot always activates it, an explicit mention wins immediately, and
// otherwise a multi-bot group asks the activation judge. When judging is
// unavailable the group is told, rather than guessing on the bots' behalf.
// batchLoadUsers loads distinct user records in a single batch query when the
// store supports GetUsersByIDs, preserving exact AccountType (human/bot/service),
// and falls back to deduplicated GetUser calls otherwise.
func (h *Hub) batchLoadUsers(uids []int64) map[int64]*types.User {
	users := make(map[int64]*types.User, len(uids))
	if h == nil || h.db == nil || len(uids) == 0 {
		return users
	}
	seen := make(map[int64]struct{}, len(uids))
	unique := make([]int64, 0, len(uids))
	for _, uid := range uids {
		if uid <= 0 {
			continue
		}
		if _, ok := seen[uid]; ok {
			continue
		}
		seen[uid] = struct{}{}
		unique = append(unique, uid)
	}
	if len(unique) == 0 {
		return users
	}
	if batchStore, ok := h.db.(usersByIDsStore); ok {
		if loaded, err := batchStore.GetUsersByIDs(unique); err == nil && len(loaded) > 0 {
			for uid, u := range loaded {
				if u != nil {
					users[uid] = u
				}
			}
		}
	}
	if len(users) < len(unique) {
		for _, uid := range unique {
			if _, ok := users[uid]; ok {
				continue
			}
			if u, err := h.db.GetUser(uid); err == nil && u != nil {
				users[uid] = u
			}
		}
	}
	return users
}

// broadcastToGroupWithMentions delivers a group message to every member with
// per-recipient activation, metadata, and delivery rules.
func (h *Hub) broadcastToGroupWithMentions(groupID int64, msg *ServerMessage, excludeUID int64, mentions []string, senderUID int64, trustedChannelTrigger bool) bool {
	members, err := h.db.GetGroupMembers(groupID)
	if err != nil {
		log.Printf("broadcastToGroupWithMentions: failed to get members for group %d: %v", groupID, err)
		return false
	}
	taskDelivered := false
	shouldNotifyOffline := shouldNotifyOfflineForMessage(msg)

	memberCount := len(members)
	roster := groupRoster(members)
	if msg != nil && msg.Data != nil {
		msg.Data.MemberCount = memberCount
		msg.Data.BotCount = groupBotCount(members)
	}

	channelManaged := h.isChannelManagedGroup(groupID)
	senderIsBot := h.isBotUser(senderUID)
	senderPublishesTaskStatus := h.isTaskStatusPublisher(senderUID)

	decision := h.resolveGroupActivation(groupID, members, msg, mentions, senderUID, senderIsBot, trustedChannelTrigger)
	// Batch-load real user records once for the entire group fanout so every
	// AccountType (human, bot, service) is preserved without 2N GetUser queries.
	var identityUsers map[int64]*types.User
	normalizedContentText := ""
	if msg != nil && msg.Data != nil && senderUID > 0 {
		normalizedContentText = normalizeContentText(msg.Data.Content)
		uids := make([]int64, 0, len(members)+1)
		uids = append(uids, senderUID)
		for _, member := range members {
			if member != nil && member.UserID > 0 {
				uids = append(uids, member.UserID)
			}
		}
		identityUsers = h.batchLoadUsers(uids)
	}
	for _, m := range members {
		if m.UserID == excludeUID {
			continue
		}

		isBot := m.IsBot
		if !isBot {
			if client := h.getClient(m.UserID); client != nil {
				isBot = client.accountType == types.AccountBot
			}
		}
		if channelManaged && !isBot {
			continue
		}

		activated := false
		if isBot {
			_, activated = decision.Activated[m.UserID]
			if activated && !senderIsBot && isGroupAgentTurnRequest(msg) {
				h.groupTurns.begin(groupID, m.UserID, senderUID, msg.Data.SeqID)
			}
		}

		out := msg
		if msg != nil && msg.Data != nil && senderUID > 0 {
			explicitTargetsEnabled := xiaobaRuntimeV2EnabledForClient(h.getClient(m.UserID))
			metadata := withCatscoIdentityMetadata(
				msg.Data.Metadata,
				h.buildCatscoIdentityMetadata(senderUID, m.UserID, msg.Data.Topic, int64(msg.Data.SeqID), normalizedContentText, catscoIdentityMetadataOptions{
					SourceMetadata:         msg.Data.Metadata,
					ExplicitTargetsEnabled: &explicitTargetsEnabled,
					IdentityUsers:          identityUsers,
				}),
			)
			if isBot {
				metadata = withXiaobaRuntimeMetadata(metadata, h.buildXiaobaRuntimeMetadataWithExplicitTargets(senderUID, m.UserID, msg.Data.Topic, explicitTargetsEnabled, msg.Data.Metadata))
			}
			metadata = withGatewayAnnotationAgentContext(
				metadata,
				h.gatewayAnnotationAgentContext(senderUID, m.UserID, msg.Data.Topic, msg.Data.Metadata),
				m.UserID,
			)
			metadata = h.fileAnnotationsMetadataForRecipient(senderUID, m.UserID, msg.Data.Topic, metadata)
			metadata = withArtifactContextDeliveryRef(
				metadataWithoutArtifactContext(metadata),
				h.validatedArtifactContextDeliveryRef(senderUID, msg.Data.Topic, msg.artifactContextRef, m.UserID),
				m.UserID,
			)
			validatedTaskDelivery := h.validatedArtifactTaskDeliveryRef(
				senderUID,
				msg.Data.Topic,
				msg.artifactTaskRef,
				m.UserID,
			)
			metadata = withArtifactTaskDeliveryRef(
				metadata,
				validatedTaskDelivery,
				m.UserID,
			)
			if isBot {
				metadata = withSkillConnectorMetadata(
					metadata,
					h.buildShimoSkillConnectorMetadata(senderUID, m.UserID, msg.Data.Topic, int64(msg.Data.SeqID)),
				)
			}
			out = cloneDataMessageWithMetadata(
				msg,
				metadata,
			)
			out.artifactTaskRef = validatedTaskDelivery
		}
		if out != nil && out.Data != nil && isBot {
			out = cloneDataMessageWithActivation(out, activated, m.UserID)
			// The roster is Agent-only material: it exists so a receiving Agent
			// can tell a person from a peer, and a person's client already has
			// the member list in its own UI. Sending it to every human on every
			// message would be pure weight, so only the Agent copy carries it.
			if out != nil && out.Data != nil {
				out.Data.Roster = roster
			}
		}
		// Agent-side readability on the clone only: the target Agent's copy
		// gets the validated annotations through both consumer channels while
		// the shared template and every human copy stay byte-identical.
		if out != nil && out.Data != nil {
			if modelText := h.gatewayAnnotationModelText(senderUID, m.UserID, msg.Data.Topic, msg.Data.Metadata); modelText != "" {
				if out == msg {
					out = cloneDataMessageWithMetadata(msg, msg.Data.Metadata)
				}
				memberContent, memberBlocks := withGatewayAnnotationAgentDelivery(out.Data.ContentBlocks, out.Data.Content, modelText, out.Data.Type, out.Data.MsgType)
				out.Data.Content = memberContent
				out.Data.ContentBlocks = memberBlocks
			}
		}
		if out != nil && out != msg && out.Data != nil {
			out.Data.Content, out.Data.ContentBlocks = withFileAnnotationAgentDelivery(
				out.Data.ContentBlocks, out.Data.Content, out.Data.Metadata, out.Data.Type, out.Data.MsgType,
			)
		}
		if msg != nil && msg.artifactTaskRef != nil && msg.artifactTaskRef.AgentUID == m.UserID {
			// Never deliver a task-shaped message to its target Agent after the
			// reserved delivery stopped validating; that would become an ordinary
			// turn without artifact_task_ref.
			if out == nil || out.artifactTaskRef == nil {
				continue
			}
			if out.artifactTaskRef.AlreadyDelivered {
				taskDelivered = true
			} else if h.sendToUserExceptConfirmed(m.UserID, out, nil) > 0 {
				taskDelivered = h.artifactTasks.confirmDelivery(out.artifactTaskRef)
			}
		} else {
			h.SendToUser(m.UserID, out)
		}
		if !isBot && shouldNotifyOffline {
			h.notifyOfflineUserForMessage(m.UserID, senderUID, out, senderPublishesTaskStatus)
		}
	}
	if decision.Degraded {
		h.announceActivationUnavailable(groupID)
	}
	return taskDelivered
}

// groupTopicID is the topic a group's messages are stored under. It mirrors
// the construction used by the group handlers so a topic-scoped lookup cannot
// drift from the stored form.
func groupTopicID(groupID int64) string {
	if groupID <= 0 {
		return ""
	}
	return "grp_" + formatInt64(groupID)
}

// groupBotCount reports how many of a group's members are Agents.
//
// It is what tells a multi-Agent room from a room that merely has several
// people. member_count cannot: one Agent plus three people needs no
// coordination, while two Agents do, and both can have the same head count.
func groupBotCount(members []*types.GroupMember) int {
	count := 0
	for _, member := range members {
		if member == nil || !member.IsBot {
			continue
		}
		count++
	}
	return count
}

// groupRoster renders the group's members for delivery to an Agent.
//
// The roster is what lets a receiving Agent tell a person from a peer: a name
// in the transcript says nothing about which it is, and member_count carries no
// names at all. Names are the display names the group itself shows, so the
// roster and the conversation agree on who is who.
//
// Muted members are included. A silenced member cannot be addressed, so a peer
// planning a handover needs to know that naming it will reach nobody; omitting
// it would make a silenced member look like an absent one.
func groupRoster(members []*types.GroupMember) []GroupRosterMember {
	if len(members) == 0 {
		return nil
	}
	roster := make([]GroupRosterMember, 0, len(members))
	for _, member := range members {
		if member == nil {
			continue
		}
		roster = append(roster, GroupRosterMember{
			UID:   formatUID(member.UserID),
			Name:  activationMemberName(member),
			IsBot: member.IsBot,
			Muted: member.Muted,
		})
	}
	if len(roster) == 0 {
		return nil
	}
	return roster
}

// activationMutedUIDs lists the group members the group has silenced.
//
// A muted member is forbidden from posting, so activating one only produces a
// rejected write: the judgement, the delivery and the model turn are all spent
// for nothing. Mute therefore acts as a lock on activation, which is also what
// makes it usable as one.
func activationMutedUIDs(members []*types.GroupMember) []int64 {
	var uids []int64
	for _, member := range members {
		if member == nil || !member.Muted {
			continue
		}
		uids = append(uids, member.UserID)
	}
	return uids
}

// activationWorkingUIDs lists the group members already mid-turn.
//
// The in-process turn tracker is the first source: it is exact for the node
// that routed the turn. The task-status store is the second, and it is what
// makes this work across nodes and across a restart — a bot that is running on
// another node, or whose turn outlived this process, still shows up there.
//
// Both are advisory. A failure to read either one degrades to "nobody is known
// to be working", which is the pre-change behaviour, rather than blocking
// activation entirely.
func (h *Hub) activationWorkingUIDs(groupID int64) []int64 {
	if h == nil || groupID <= 0 {
		return nil
	}
	seen := make(map[int64]struct{})
	var uids []int64
	add := func(uid int64) {
		if uid <= 0 {
			return
		}
		if _, ok := seen[uid]; ok {
			return
		}
		seen[uid] = struct{}{}
		uids = append(uids, uid)
	}
	for _, uid := range h.groupTurns.activeBots(groupID) {
		add(uid)
	}
	if h.db != nil {
		if statusStore, ok := h.db.(store.ConversationTaskStatusTopicStore); ok {
			topicID := groupTopicID(groupID)
			if working, err := statusStore.ListActiveConversationTaskStatusSources(topicID); err == nil {
				for _, uid := range working {
					add(uid)
				}
			} else {
				log.Printf("activation working members: list failed for group %d: %v", groupID, err)
			}
		}
	}
	return uids
}

// resolveGroupActivation asks the injected resolver which bots a message
// activates. Without a resolver the pre-existing behaviour is preserved: a
// single-bot group activates, larger groups require an explicit mention, and an
// agent-task group falls back to its current default agent.
func (h *Hub) resolveGroupActivation(
	groupID int64,
	members []*types.GroupMember,
	msg *ServerMessage,
	mentions []string,
	senderUID int64,
	senderIsBot bool,
	trustedChannelTrigger bool,
) GroupActivationDecision {
	req := GroupActivationRequest{
		GroupID:               groupID,
		SenderUID:             senderUID,
		SenderIsBot:           senderIsBot,
		Mentions:              mentions,
		Members:               members,
		TrustedChannelTrigger: trustedChannelTrigger,
		NotConversation:       !isJudgeableActivationMessage(msg),
		MutedUIDs:             activationMutedUIDs(members),
		WorkingUIDs:           func() []int64 { return h.activationWorkingUIDs(groupID) },
		DefaultAgentUID:       h.defaultAgentForGroup(groupID, len(members), mentions, senderIsBot, trustedChannelTrigger),
	}
	if msg != nil && msg.Data != nil {
		req.Message = normalizeContentText(msg.Data.Content)
		// The group name and transcript each cost a query, so they load lazily:
		// the resolver only asks for them on the path that actually judges.
		topicID := msg.Data.Topic
		req.JudgeContext = func() GroupJudgeContext {
			return GroupJudgeContext{
				GroupName:   h.groupNameForActivation(groupID),
				RecentTurns: h.recentActivationTurns(topicID),
			}
		}
	}
	if h.groupActivation != nil {
		decision := h.groupActivation.Resolve(context.Background(), req)
		h.logActivationDecision(groupID, req, decision)
		return decision
	}
	return deterministicGroupActivation(req)
}

// logActivationDecision records what the judge decided and why.
//
// A message that reaches nobody is indistinguishable from a broken prompt
// without this: Activated keeps only the winners, so "correctly nobody" and
// "the criteria never fire" produce the same empty map. The per-candidate
// scores make the difference visible, and the source says which rule ran.
func (h *Hub) logActivationDecision(groupID int64, req GroupActivationRequest, decision GroupActivationDecision) {
	if h == nil {
		return
	}
	sender := fmt.Sprintf("usr%d", req.SenderUID)
	if req.SenderIsBot {
		sender += "(bot)"
	}
	log.Printf(
		"group activation: group=%d sender=%s source=%s degraded=%t activated=%v scores=%v",
		groupID,
		sender,
		decision.Source,
		decision.Degraded,
		decision.Activated,
		decision.Scores,
	)
}

// deterministicGroupActivation applies the rules that predate semantic judging.
// It is the fallback used when no judge is installed, and it never reports
// itself as degraded: falling back to mentions is a designed outcome, not a
// failure worth telling the group about.
func deterministicGroupActivation(req GroupActivationRequest) GroupActivationDecision {
	if req.NotConversation {
		return GroupActivationDecision{Source: activationSourceNotConversation}
	}
	allBots := activationBots(req.Members)
	if len(allBots) == 0 {
		return GroupActivationDecision{Source: activationSourceNoBot}
	}
	muted := activationUIDSet(req.MutedUIDs)
	if len(allBots) == 1 {
		if allBots[0].UID == req.SenderUID {
			return GroupActivationDecision{Source: activationSourceBotSender}
		}
		if _, blocked := muted[allBots[0].UID]; blocked {
			return GroupActivationDecision{Source: activationSourceNoCandidate}
		}
		return GroupActivationDecision{
			Activated: map[int64]float64{allBots[0].UID: 1},
			Source:    activationSourceSingleBot,
		}
	}
	bots := activationExcludingSender(allBots, req.SenderUID)
	if len(bots) == 0 {
		return GroupActivationDecision{Source: activationSourceBotSender}
	}
	if req.TrustedChannelTrigger {
		reachable := activationExcludingUIDs(bots, muted)
		if len(reachable) == 0 {
			return GroupActivationDecision{Source: activationSourceNoCandidate}
		}
		return GroupActivationDecision{Activated: activationAll(reachable), Source: activationSourceChannel}
	}
	if activationMentionAll(req.Mentions) {
		reachable := activationExcludingUIDs(bots, muted)
		if len(reachable) == 0 {
			return GroupActivationDecision{Source: activationSourceNoCandidate}
		}
		return GroupActivationDecision{Activated: activationAll(reachable), Source: activationSourceMention}
	}
	// A mention is matched against the roster including silenced members, then
	// filtered: naming someone is a designation, so "@a muted bot" must not be
	// reinterpreted as an open request for a different member.
	if mentioned := activationMentionedBots(bots, req.Mentions); len(mentioned) > 0 {
		reachable := activationExcludingScores(mentioned, muted)
		if len(reachable) == 0 {
			return GroupActivationDecision{Source: activationSourceNoCandidate}
		}
		return GroupActivationDecision{Activated: reachable, Source: activationSourceMention}
	}
	bots = activationExcludingUIDs(bots, muted)
	if len(bots) == 0 {
		return GroupActivationDecision{Source: activationSourceNoCandidate}
	}
	// An agent-task group exists to finish one piece of work, so a message that
	// addresses nobody still needs its owner rather than stalling silently.
	//
	// This applies only when no judge is installed. Once judging runs, its
	// verdict is the decision — including a verdict of "nobody" — and a fallback
	// here would silently overrule it.
	if req.DefaultAgentUID > 0 {
		if _, ok := activationBotUIDs(bots)[req.DefaultAgentUID]; ok {
			return GroupActivationDecision{
				Activated: map[int64]float64{req.DefaultAgentUID: 1},
				Source:    activationSourceDefaultAgent,
			}
		}
	}
	return GroupActivationDecision{Source: activationSourceNoMention}
}

// activationBotUIDs indexes the candidate bots for membership checks.
func activationBotUIDs(bots []GroupActivationBot) map[int64]struct{} {
	index := make(map[int64]struct{}, len(bots))
	for _, bot := range bots {
		index[bot.UID] = struct{}{}
	}
	return index
}

// defaultAgentForGroup reports the agent an agent-task group falls back to when
// no judge is installed.
//
// The rule predates semantic judging and still applies on the deterministic
// path: the first current task agent owns messages that address nobody, and if
// it leaves the next current agent takes over. Judging supersedes it, which is
// why the lookup is skipped unless a fallback could actually apply.
func (h *Hub) defaultAgentForGroup(groupID int64, memberCount int, mentions []string, senderIsBot, trustedChannelTrigger bool) int64 {
	if h == nil || h.db == nil || groupID <= 0 || memberCount <= 2 {
		return 0
	}
	if trustedChannelTrigger || senderIsBot || len(mentions) > 0 {
		return 0
	}
	group, err := h.db.GetGroup(groupID)
	if err != nil || group == nil {
		return 0
	}
	if group.Kind != types.GroupKindAgentTask || len(group.AgentIDs) == 0 {
		return 0
	}
	return group.AgentIDs[0]
}

// groupNameForActivation reads the group label used in the judging prompt. A
// lookup failure only costs prompt detail, never correctness.
func (h *Hub) groupNameForActivation(groupID int64) string {
	if h == nil || h.db == nil || groupID <= 0 {
		return ""
	}
	group, err := h.db.GetGroup(groupID)
	if err != nil || group == nil {
		return ""
	}
	return strings.TrimSpace(group.Name)
}

// recentActivationTurns loads the transcript the judge reads. Only durable
// participant messages qualify, which already excludes internal agent working
// output (see message_visibility.go), so the judge sees conversation rather
// than tool traffic.
func (h *Hub) recentActivationTurns(topicID string) []GroupActivationTurn {
	if h == nil || h.db == nil || topicID == "" {
		return nil
	}
	limit := activationContextCutoff(0)
	messages, err := h.db.GetLatestMessages(topicID, limit*2, 0)
	if err != nil {
		log.Printf("recentActivationTurns: failed to load messages for %s: %v", topicID, err)
		return nil
	}
	uids := make([]int64, 0, len(messages))
	for _, message := range messages {
		if message != nil && message.FromUID > 0 {
			uids = append(uids, message.FromUID)
		}
	}
	speakerUsers := h.batchLoadUsers(uids)
	turns := make([]GroupActivationTurn, 0, len(messages))
	for _, message := range messages {
		if message == nil {
			continue
		}
		displayType := inferDisplayTypeFromStoredMessage(message.MsgType, message.Content, message.ContentBlocks)
		if !isDurableAgentContextMessage(message, displayType) {
			continue
		}
		text := strings.TrimSpace(normalizeContentText(decodeStoredContent(message.Content)))
		if text == "" {
			continue
		}
		speakerName := formatUID(message.FromUID)
		speakerIsBot := false
		if u := speakerUsers[message.FromUID]; u != nil {
			if name := strings.TrimSpace(u.DisplayName); name != "" {
				speakerName = name
			} else if name := strings.TrimSpace(u.Username); name != "" {
				speakerName = name
			}
			speakerIsBot = u.AccountType == types.AccountBot
		} else {
			speakerName = h.activationSpeakerName(message.FromUID)
			speakerIsBot = h.isBotUser(message.FromUID)
		}
		turns = append(turns, GroupActivationTurn{
			Speaker: speakerName,
			IsBot:   speakerIsBot,
			Text:    text,
		})
	}
	if len(turns) > limit {
		turns = turns[len(turns)-limit:]
	}
	return turns
}

// activationSpeakerName mirrors the name the speaker sees for itself: both the
// roster and a bot's own handshake read users.display_name, so the judge and the
// bot always agree on who is who.
func (h *Hub) activationSpeakerName(uid int64) string {
	if h != nil && h.db != nil && uid > 0 {
		if user, err := h.db.GetUser(uid); err == nil && user != nil {
			if name := strings.TrimSpace(user.DisplayName); name != "" {
				return name
			}
			if name := strings.TrimSpace(user.Username); name != "" {
				return name
			}
		}
	}
	return formatUID(uid)
}

// announceActivationUnavailable tells the group that routing failed instead of
// leaving it silently unanswered, and points at the fallback a person can use.
//
// The notice is attributed to the system rather than to whoever sent the
// message: it describes a service condition, so showing it as the sender
// speaking would misattribute the failure. It is also rate limited per group,
// because an outage affects every message and one notice each would bury the
// conversation it is trying to explain.
func (h *Hub) announceActivationUnavailable(groupID int64) {
	if h == nil || groupID <= 0 {
		return
	}
	if !h.activationNoticeAllowed(groupID) {
		return
	}
	message := &ServerMessage{Data: &MsgServerData{
		Topic:   fmt.Sprintf("grp_%d", groupID),
		Content: activationUnavailableNotice,
		Type:    "text",
		MsgType: "text",
		Metadata: map[string]interface{}{
			"catsco_transient":         true,
			"catsco_activation_notice": true,
		},
	}}
	h.broadcastToGroup(groupID, message, 0)
}

// activationNoticeAllowed applies a per-group cooldown to the degraded-routing
// notice so a sustained outage produces one explanation, not one per message.
func (h *Hub) activationNoticeAllowed(groupID int64) bool {
	if h == nil || groupID <= 0 {
		return false
	}
	h.activationNoticeMu.Lock()
	defer h.activationNoticeMu.Unlock()
	if h.activationNoticeAt == nil {
		h.activationNoticeAt = make(map[int64]time.Time)
	}
	now := time.Now()
	if last, ok := h.activationNoticeAt[groupID]; ok && now.Sub(last) < activationNoticeCooldown {
		return false
	}
	h.activationNoticeAt[groupID] = now
	return true
}

const (
	activationUnavailableNotice = "⚠️ 智能路由暂不可用，本条未触发任何成员。可再次发送，或 @ 对应成员。"
	// activationNoticeCooldown absorbs a burst without hiding the problem. It is
	// deliberately short: the notice is how a person learns routing is down, so
	// a long silence would be worse than a repeat. Ten seconds collapses the
	// messages of one back-and-forth into a single notice while still telling
	// someone who arrives a moment later.
	activationNoticeCooldown = 10 * time.Second
)
