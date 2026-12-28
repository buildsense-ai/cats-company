package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func TestHasKnowledgeWikiCapabilitiesRequiresBothReadOperations(t *testing.T) {
	tests := []struct {
		name string
		caps []DeviceGrantOperation
		want bool
	}{
		{"both", []DeviceGrantOperation{DeviceGrantKnowledgeDocumentList, DeviceGrantKnowledgeDocumentRead}, true},
		{"list-only", []DeviceGrantOperation{DeviceGrantKnowledgeDocumentList}, false},
		{"read-only", []DeviceGrantOperation{DeviceGrantKnowledgeDocumentRead}, false},
		{"other-agent", []DeviceGrantOperation{DeviceGrantReadFile, DeviceGrantKnowledgeDocumentList}, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := hasKnowledgeWikiCapabilities(tc.caps); got != tc.want {
				t.Fatalf("hasKnowledgeWikiCapabilities(%v)=%v, want %v", tc.caps, got, tc.want)
			}
		})
	}
}

func TestKnowledgeWikiDeviceBindsLiveRuntimeByAgentIdentity(t *testing.T) {
	h := &AgentHandler{hub: NewHub(nil, nil)}
	hub := h.hub
	hub.userDevices.ttl = time.Hour
	register := func(bot int64, deviceID, bodyID string) UserDevice {
		d, err := hub.userDevices.register(7, RegisterUserDeviceRequest{
			BotUID: bot, DeviceID: deviceID, BodyID: bodyID, InstallationID: deviceID,
			RuntimeRole: "server", Status: "online",
			Capabilities: []string{"knowledge.document.list", "knowledge.document.read"},
		})
		if err != nil {
			t.Fatal(err)
		}
		client := &Client{hub: hub, uid: bot, accountType: types.AccountBot, bodyID: d.BodyID, installationID: d.InstallationID, connectionID: deviceID + "-connection", deviceID: d.DeviceID, deviceBodyID: d.BodyID, deviceInstallationID: d.InstallationID, deviceOwnerUID: 7, send: make(chan []byte, 1)}
		hub.addClient(client)
		hub.bindDeviceClient(7, d, client)
		hub.mu.Lock()
		if hub.deviceClients[7] == nil {
			hub.deviceClients[7] = make(map[string]*Client)
		}
		hub.deviceClients[7][d.DeviceID] = client
		hub.mu.Unlock()
		return d
	}

	register(999, "other-device", "body-1")
	target := register(42, "runtime-device", "body-1")
	if got, online := h.knowledgeWikiDevice(7, 42, "body-1"); got != target.DeviceID || !online {
		t.Fatalf("got device=%q online=%v, want %q/true", got, online, target.DeviceID)
	}
	if got, online := h.knowledgeWikiDevice(7, 42, "wrong-body"); got != target.DeviceID || !online {
		t.Fatalf("unique BotUID candidate should survive body mismatch: got device=%q online=%v", got, online)
	}

	register(42, "second-runtime", "body-1")
	if got, online := h.knowledgeWikiDevice(7, 42, "body-1"); online || got != "body-1" {
		t.Fatalf("ambiguous live runtimes must fail closed: got device=%q online=%v", got, online)
	}
}

type agentTestStore struct {
	store.Store
	ownerBots      []map[string]interface{}
	friends        []*types.User
	friendsErr     error
	users          map[int64]*types.User
	owners         map[int64]int64
	friendPairs    map[string]bool
	groupMembers   map[string]bool
	groupsByUser   map[int64][]*types.Group
	membersByGroup map[int64][]*types.GroupMember
	groupMuted     map[string]bool
	createdTopics  []string
	botBodyIDs     map[int64]string
	modelConfigs   map[int64]*types.BotModelConfig
	tenantNames    map[int64]string
}

func (s *agentTestStore) ListBotsByOwner(ownerID int64) ([]map[string]interface{}, error) {
	return s.ownerBots, nil
}

func (s *agentTestStore) GetFriends(uid int64) ([]*types.User, error) {
	return s.friends, s.friendsErr
}

func (s *agentTestStore) GetUserGroups(uid int64) ([]*types.Group, error) {
	return s.groupsByUser[uid], nil
}

func (s *agentTestStore) GetGroupMembers(groupID int64) ([]*types.GroupMember, error) {
	return s.membersByGroup[groupID], nil
}

func (s *agentTestStore) GetUser(id int64) (*types.User, error) {
	if s.users == nil {
		return nil, errors.New("not found")
	}
	user := s.users[id]
	if user == nil {
		return nil, errors.New("not found")
	}
	return user, nil
}

func (s *agentTestStore) GetBotOwner(botUID int64) (int64, error) {
	if s.owners == nil {
		return 0, errors.New("not found")
	}
	owner, ok := s.owners[botUID]
	if !ok {
		return 0, errors.New("not found")
	}
	return owner, nil
}

func (s *agentTestStore) GetBotBodyID(botUID int64) (string, error) {
	bodyID, ok := s.botBodyIDs[botUID]
	if !ok {
		return "", errors.New("not found")
	}
	return bodyID, nil
}

func (s *agentTestStore) GetBotModelConfig(botUID int64) (*types.BotModelConfig, error) {
	config, ok := s.modelConfigs[botUID]
	if !ok {
		return nil, errors.New("not found")
	}
	return config, nil
}

func (s *agentTestStore) GetTenantName(botUID int64) (string, error) {
	if s.tenantNames == nil {
		return "", errors.New("not found")
	}
	tenantName, ok := s.tenantNames[botUID]
	if !ok {
		return "", errors.New("not found")
	}
	return tenantName, nil
}

func (s *agentTestStore) AreFriends(uid1, uid2 int64) (bool, error) {
	return s.friendPairs[agentPairKey(uid1, uid2)], nil
}

func (s *agentTestStore) CreateTopic(id, topicType string, ownerID int64) error {
	s.createdTopics = append(s.createdTopics, id)
	return nil
}

func (s *agentTestStore) IsGroupMember(groupID, userID int64) (bool, error) {
	return s.groupMembers[groupMemberKey(groupID, userID)], nil
}

func (s *agentTestStore) IsMemberMuted(groupID, userID int64) (bool, error) {
	return s.groupMuted[groupMemberKey(groupID, userID)], nil
}

func (s *agentTestStore) IsChannelManagedGroup(groupID int64) (bool, error) {
	return false, nil
}

func TestHandleListAgentsIncludesOwnedAndFriendBots(t *testing.T) {
	store := &agentTestStore{
		ownerBots: []map[string]interface{}{
			{
				"id":           int64(42),
				"username":     "dev-agent",
				"display_name": "Dev Agent",
				"visibility":   "private",
			},
		},
		friends: []*types.User{
			{ID: 43, Username: "review-agent", DisplayName: "Review Agent", AccountType: types.AccountBot},
			{ID: 44, Username: "alice", DisplayName: "Alice", AccountType: types.AccountHuman},
		},
	}
	hub := NewHub(nil, nil)
	if _, err := hub.bodyLeases.acquire(43, "body-review", "conn-review"); err != nil {
		t.Fatalf("acquire bot body lease: %v", err)
	}
	hub.addRegisteredClient(&Client{
		uid:          43,
		accountType:  types.AccountBot,
		bodyID:       "body-review",
		connectionID: "conn-review",
		send:         make(chan []byte, 1),
	})
	handler := NewAgentHandler(store, hub)
	req := httptest.NewRequest(http.MethodGet, "/api/agents", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleListAgents(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Agents []AgentSummary `json:"agents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Agents) != 2 {
		t.Fatalf("agent count=%d, want 2: %+v", len(body.Agents), body.Agents)
	}
	if body.Agents[0].UID != 42 || body.Agents[0].Relation != "owner" || body.Agents[0].TopicID != "p2p_7_42" {
		t.Fatalf("unexpected owned agent: %+v", body.Agents[0])
	}
	if body.Agents[0].IsOnline {
		t.Fatalf("owned agent without active body must be offline: %+v", body.Agents[0])
	}
	if body.Agents[1].UID != 43 || body.Agents[1].Relation != "friend" || !body.Agents[1].IsOnline {
		t.Fatalf("unexpected friend agent: %+v", body.Agents[1])
	}
}

type agentSelectionTestStore struct {
	*agentTestStore
	metadata    map[int64]store.AgentSelectionMetadata
	metadataErr error
}

func (s *agentSelectionTestStore) ListAgentSelectionMetadata(viewerUID int64) (map[int64]store.AgentSelectionMetadata, error) {
	return s.metadata, s.metadataErr
}

func TestHandleListAgentsOwnerDoesNotReadFriendsOrPickerMetadata(t *testing.T) {
	db := &agentSelectionTestStore{
		agentTestStore: &agentTestStore{
			ownerBots:  []map[string]interface{}{{"id": int64(42)}, {"id": int64(45)}},
			friendsErr: errors.New("friend list unavailable"),
		},
		metadataErr: errors.New("picker metadata unavailable"),
	}
	handler := NewAgentHandler(db, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents?relation=owner", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	handler.HandleListAgents(rec, req)
	var body struct {
		Agents []AgentSummary `json:"agents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("decode response: %v; status=%d body=%s", err, rec.Code, rec.Body.String())
	}
	if len(body.Agents) != 2 || body.Agents[0].UID != 42 || body.Agents[1].UID != 45 ||
		body.Agents[0].Relation != "owner" || body.Agents[1].Relation != "owner" {
		t.Fatalf("unexpected owned agents: %+v", body.Agents)
	}
}

func TestHandleListAgentsIncludesViewerSelectionMetadata(t *testing.T) {
	addedAt := time.Date(2026, 11, 13, 12, 0, 0, 0, time.UTC)
	db := &agentSelectionTestStore{
		agentTestStore: &agentTestStore{
			ownerBots: []map[string]interface{}{{"id": int64(42), "display_name": "Owned"}},
			friends:   []*types.User{{ID: 43, DisplayName: "Shared", AccountType: types.AccountBot}},
		},
		metadata: map[int64]store.AgentSelectionMetadata{
			42: {IsCloud: false, AddedAt: addedAt.Add(-time.Hour)},
			43: {IsCloud: true, AddedAt: addedAt},
		},
	}
	handler := NewAgentHandler(db, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	handler.HandleListAgents(rec, req)
	var body struct {
		Agents []AgentSummary `json:"agents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("decode response: %v; status=%d body=%s", err, rec.Code, rec.Body.String())
	}
	if len(body.Agents) != 2 || body.Agents[1].UID != 43 || body.Agents[1].IsCloud == nil || !*body.Agents[1].IsCloud || body.Agents[1].AddedAt == nil || !body.Agents[1].AddedAt.Equal(addedAt) {
		t.Fatalf("unexpected selection metadata: %+v", body.Agents)
	}
	if body.Agents[0].IsCloud == nil || *body.Agents[0].IsCloud || body.Agents[0].AddedAt == nil || !body.Agents[0].AddedAt.Equal(addedAt.Add(-time.Hour)) {
		t.Fatalf("unexpected owned agent metadata: %+v", body.Agents[0])
	}
	db.metadataErr = errors.New("metadata read failed")
	rec = httptest.NewRecorder()
	handler.HandleListAgents(rec, req)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("metadata failure status=%d, want 500", rec.Code)
	}
}

func TestHandleListAgentsExcludesDisclosedHumanFriends(t *testing.T) {
	store := &agentTestStore{
		friends: []*types.User{
			{ID: 43, Username: "friend-agent", DisplayName: "Friend Agent", AccountType: types.AccountBot},
			{ID: 44, Username: "disclosed-human", DisplayName: "Disclosed Human", AccountType: types.AccountHuman, BotDisclose: true},
			{ID: 45, Username: "service", DisplayName: "Service", AccountType: types.AccountService, BotDisclose: true},
		},
	}
	handler := NewAgentHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleListAgents(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Agents []AgentSummary `json:"agents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Agents) != 1 || body.Agents[0].UID != 43 || !body.Agents[0].IsBot {
		t.Fatalf("unexpected disclosed-human roster: %+v", body.Agents)
	}
}

func TestHandleListAgentsEnablesCloudArtifactsForAllBots(t *testing.T) {
	store := &agentTestStore{
		ownerBots: []map[string]interface{}{
			{"id": int64(42), "username": "owner-agent", "tenant_name": "tenant-owner"},
			{"id": int64(44), "username": "ordinary-agent"},
			{"id": int64(45), "username": "historical-virtual-employee"},
		},
		friends: []*types.User{
			{ID: 43, Username: "friend-agent", AccountType: types.AccountBot},
		},
		tenantNames: map[int64]string{43: "tenant-friend"},
		botBodyIDs:  map[int64]string{44: "body-self-hosted-agent"},
	}
	handler := NewAgentHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleListAgents(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Agents []AgentSummary `json:"agents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	enabled := make(map[int64]bool)
	for _, agent := range body.Agents {
		enabled[agent.UID] = agent.CloudArtifactsEnabled
	}
	for _, uid := range []int64{42, 43, 44, 45} {
		if !enabled[uid] {
			t.Fatalf("bot %d missing cloud Artifact entry: %+v", uid, enabled)
		}
	}
}

func TestHandleListAgentsDoesNotTreatGenericBotUIDConnectionAsRuntimeOnline(t *testing.T) {
	store := &agentTestStore{
		ownerBots: []map[string]interface{}{
			{
				"id":           int64(42),
				"username":     "dev-agent",
				"display_name": "Dev Agent",
			},
		},
	}
	hub := NewHub(nil, nil)
	hub.addClient(&Client{uid: 42, send: make(chan []byte, 1)})
	handler := NewAgentHandler(store, hub)
	req := httptest.NewRequest(http.MethodGet, "/api/agents", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleListAgents(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Agents []AgentSummary `json:"agents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(body.Agents) != 1 {
		t.Fatalf("agent count=%d, want 1: %+v", len(body.Agents), body.Agents)
	}
	if body.Agents[0].IsOnline {
		t.Fatalf("agent without active body lease must be offline: %+v", body.Agents[0])
	}
}

func TestBuildOnlineStatusListUsesBotBodyLeaseForBots(t *testing.T) {
	store := &agentTestStore{
		ownerBots: []map[string]interface{}{
			{"id": int64(42), "username": "owner-agent"},
		},
		friends: []*types.User{
			{ID: 43, Username: "friend-agent", AccountType: types.AccountBot},
			{ID: 44, Username: "human-friend", AccountType: types.AccountHuman},
		},
		groupsByUser: map[int64][]*types.Group{
			7: []*types.Group{{ID: 8, Name: "Shared Agent Task", AgentIDs: []int64{43, 45, 46}}},
		},
	}
	hub := NewHub(nil, nil)
	hub.addClient(&Client{uid: 42, send: make(chan []byte, 1)})
	hub.addClient(&Client{uid: 43, send: make(chan []byte, 1)})
	hub.addClient(&Client{uid: 44, send: make(chan []byte, 1)})
	if _, err := hub.bodyLeases.acquire(45, "body-group", "conn-group"); err != nil {
		t.Fatalf("acquire group bot body lease: %v", err)
	}
	hub.addRegisteredClient(&Client{
		uid:          45,
		accountType:  types.AccountBot,
		bodyID:       "body-group",
		connectionID: "conn-group",
		send:         make(chan []byte, 1),
	})
	if _, err := hub.bodyLeases.acquire(43, "body-friend", "conn-friend"); err != nil {
		t.Fatalf("acquire friend bot body lease: %v", err)
	}
	hub.addRegisteredClient(&Client{
		uid:          43,
		accountType:  types.AccountBot,
		bodyID:       "body-friend",
		connectionID: "conn-friend",
		send:         make(chan []byte, 1),
	})

	list, err := BuildOnlineStatusList(store, hub, 7)
	if err != nil {
		t.Fatalf("BuildOnlineStatusList error: %v", err)
	}
	onlineByUID := make(map[int64]bool)
	for _, item := range list {
		uid, _ := item["uid"].(int64)
		online, _ := item["online"].(bool)
		onlineByUID[uid] = online
	}

	if onlineByUID[42] {
		t.Fatalf("owned bot without body lease must be offline: %#v", onlineByUID)
	}
	if !onlineByUID[43] {
		t.Fatalf("friend bot with body lease must be online: %#v", onlineByUID)
	}
	if !onlineByUID[44] {
		t.Fatalf("human friend should still use generic online status: %#v", onlineByUID)
	}
	if !onlineByUID[45] {
		t.Fatalf("group Agent with body lease should be online: %#v", onlineByUID)
	}
	if onlineByUID[46] {
		t.Fatalf("group Agent without body lease should be offline: %#v", onlineByUID)
	}
}

func TestBotPresenceReachesFellowGroupMembers(t *testing.T) {
	store := &agentTestStore{
		friends: []*types.User{{ID: 7, Username: "friend-member", AccountType: types.AccountHuman}},
		owners:  map[int64]int64{45: 0},
		groupsByUser: map[int64][]*types.Group{
			45: []*types.Group{{ID: 8, Name: "Shared Agent Task", AgentIDs: []int64{45}}},
		},
		membersByGroup: map[int64][]*types.GroupMember{
			8: []*types.GroupMember{
				{GroupID: 8, UserID: 7},
				{GroupID: 8, UserID: 8},
				{GroupID: 8, UserID: 45},
			},
		},
	}
	hub := NewHub(store, nil)
	memberSeven := make(chan []byte, 1)
	memberEight := make(chan []byte, 1)
	outsider := make(chan []byte, 1)
	hub.addClient(&Client{uid: 7, send: memberSeven})
	hub.addClient(&Client{uid: 8, send: memberEight})
	hub.addClient(&Client{uid: 10, send: outsider})

	for _, what := range []string{"on", "off"} {
		hub.broadcastPresence(45, what)
		for uid, messages := range map[int64]chan []byte{7: memberSeven, 8: memberEight} {
			select {
			case payload := <-messages:
				var message ServerMessage
				if err := json.Unmarshal(payload, &message); err != nil {
					t.Fatalf("decode member %d presence: %v", uid, err)
				}
				if message.Pres == nil || message.Pres.Topic != "me" || message.Pres.What != what || message.Pres.Src != "usr45" {
					t.Fatalf("member %d received unexpected presence: %+v", uid, message.Pres)
				}
			default:
				t.Fatalf("member %d did not receive group Agent %s presence", uid, what)
			}
		}
		select {
		case payload := <-outsider:
			t.Fatalf("outsider received unexpected Agent presence: %s", payload)
		default:
		}
	}
}

func TestHandleOpenAgentCreatesP2PTopicForAccessibleAgent(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "review-agent", DisplayName: "Review Agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{
			43: 99,
		},
		friendPairs: map[string]bool{
			agentPairKey(7, 43): true,
		},
	}
	handler := NewAgentHandler(store, nil)
	req := httptest.NewRequest(http.MethodPost, "/api/agents/open", bytes.NewBufferString(`{"agent_uid":43}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleOpenAgent(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if len(store.createdTopics) != 1 || store.createdTopics[0] != "p2p_7_43" {
		t.Fatalf("created topics = %#v, want p2p_7_43", store.createdTopics)
	}
}

func TestHandleAgentQuotaUsesOwnerBudgetAndAppliedAgentModel(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "review-agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{43: 99},
		friendPairs: map[string]bool{
			agentPairKey(7, 43): true,
		},
		modelConfigs: map[int64]*types.BotModelConfig{
			43: {AppliedKind: "catalog", AppliedModelID: "MiniMax-M3", AppliedReasoning: "high", AppliedRevision: 3},
		},
	}
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.Query().Get("search"); got != "99" {
			t.Fatalf("relay usage search=%q, want owner uid 99", got)
		}
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID:        99,
			Configured: true,
			Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{{
				Provider: "minimax-m3-anthropic",
				Model:    "MiniMax-M3",
				Budget: commercialRelayBudget{
					MaxLimit:      1000,
					CurrentUsage:  250,
					ResetDuration: "1M",
				},
			}}},
		}}})
	}))
	defer admin.Close()

	handler := NewAgentHandler(store, nil)
	resolverCalls := 0
	handler.SetRelayUsageDependencies(&RelayAdminClient{
		baseURL: admin.URL,
		token:   "test-token",
		client:  admin.Client(),
	}, func(uid int64, bodyID string) (DeviceModelStatus, bool) {
		resolverCalls++
		return DeviceModelStatus{Source: "relay", Model: "stale-owner-device"}, uid == 99
	})
	req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleAgentQuota(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body agentQuotaResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !body.Configured || !body.Shared || body.Summary == nil {
		t.Fatalf("unexpected quota response: %+v", body)
	}
	if body.Summary.Model != "MiniMax-M3" || body.Summary.ReasoningEffort != "high" || body.Summary.RemainingPercent != 75 || body.Summary.Status != "normal" {
		t.Fatalf("unexpected sanitized summary: %+v", body.Summary)
	}
	if strings.Contains(rec.Body.String(), "used_cny") || strings.Contains(rec.Body.String(), "limit_cny") {
		t.Fatalf("friend-visible response leaked cost fields: %s", rec.Body.String())
	}
	if resolverCalls != 0 {
		t.Fatalf("applied bot model should not consult an owner device, calls=%d", resolverCalls)
	}
}

func TestHandleAgentQuotaDoesNotReuseCachedReasoningEffortAfterSwitch(t *testing.T) {
	config := &types.BotModelConfig{
		AppliedKind: "catalog", AppliedModelID: "MiniMax-M3", AppliedReasoning: "high", AppliedRevision: 3,
	}
	store := &agentTestStore{
		users:        map[int64]*types.User{43: {ID: 43, AccountType: types.AccountBot}},
		owners:       map[int64]int64{43: 99},
		friendPairs:  map[string]bool{agentPairKey(7, 43): true},
		modelConfigs: map[int64]*types.BotModelConfig{43: config},
	}
	adminCalls := 0
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		adminCalls++
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID: 99, Configured: true,
			Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{{
				Model: "MiniMax-M3", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 10},
			}}},
		}}})
	}))
	defer admin.Close()
	handler := NewAgentHandler(store, nil)
	handler.SetRelayUsageDependencies(&RelayAdminClient{baseURL: admin.URL, token: "test-token", client: admin.Client()}, nil)

	request := func() agentQuotaResponse {
		req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
		rec := httptest.NewRecorder()
		handler.HandleAgentQuota(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
		}
		var body agentQuotaResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		return body
	}

	if got := request().Summary; got == nil || got.ReasoningEffort != "high" {
		t.Fatalf("initial summary=%+v", got)
	}
	config.AppliedReasoning = "xhigh"
	config.AppliedRevision++
	if got := request().Summary; got == nil || got.ReasoningEffort != "xhigh" {
		t.Fatalf("updated summary=%+v", got)
	}
	if adminCalls != 2 {
		t.Fatalf("relay usage calls=%d, want 2 cache entries for distinct reasoning efforts", adminCalls)
	}
}

func TestHandleAgentQuotaKeepsAppliedModelWhenQuotaBucketUsesAnotherModelName(t *testing.T) {
	store := &agentTestStore{
		users:       map[int64]*types.User{43: {ID: 43, AccountType: types.AccountBot}},
		owners:      map[int64]int64{43: 99},
		friendPairs: map[string]bool{agentPairKey(7, 43): true},
		modelConfigs: map[int64]*types.BotModelConfig{43: {
			AppliedKind:      "catalog",
			AppliedModelID:   "gpt-6-sol",
			AppliedReasoning: "high",
			AppliedRevision:  2,
		}},
	}
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID: 99, Configured: true,
			Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{{
				Model:         "gpt-5.6-terra",
				AllowedModels: []string{"gpt-5.6-terra", "gpt-6-sol"},
				Budget: commercialRelayBudget{
					MaxLimit:      5000,
					CurrentUsage:  25,
					ResetDuration: "1M",
				},
			}}},
		}}})
	}))
	defer admin.Close()

	handler := NewAgentHandler(store, nil)
	handler.SetRelayUsageDependencies(&RelayAdminClient{
		baseURL: admin.URL,
		token:   "test-token",
		client:  admin.Client(),
	}, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleAgentQuota(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body agentQuotaResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if body.Summary == nil {
		t.Fatalf("missing summary: %+v", body)
	}
	if body.Summary.Model != "gpt-6-sol" || body.Summary.ReasoningEffort != "high" {
		t.Fatalf("summary must describe the applied bot model, got %+v", body.Summary)
	}
	if body.Summary.RemainingPercent != 99.5 || body.Summary.ResetDuration != "1M" {
		t.Fatalf("summary must retain the shared quota bucket values, got %+v", body.Summary)
	}
}

func TestHandleAgentQuotaPreservesCustomModelName(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "custom-agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{43: 99},
		friendPairs: map[string]bool{
			agentPairKey(7, 43): true,
		},
		modelConfigs: map[int64]*types.BotModelConfig{
			43: {AppliedKind: "custom", AppliedModelID: "gpt-5.6-terra", AppliedReasoning: "xhigh", AppliedRevision: 4},
		},
	}
	handler := NewAgentHandler(store, nil)
	handler.SetRelayUsageDependencies(nil, func(uid int64, bodyID string) (DeviceModelStatus, bool) {
		return DeviceModelStatus{Source: "custom", Model: "stale-custom"}, uid == 99
	})
	req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleAgentQuota(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body agentQuotaResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !body.Configured || body.Shared || body.Summary == nil {
		t.Fatalf("unexpected custom model response: %+v", body)
	}
	if body.Summary.Source != "custom" || body.Summary.Model != "gpt-5.6-terra" || body.Summary.ReasoningEffort != "xhigh" || body.Summary.Status != "custom" {
		t.Fatalf("unexpected custom model summary: %+v", body.Summary)
	}
}

func TestResolveAgentModelStatusKeepsAppliedModelDuringPendingOrFailedSwitch(t *testing.T) {
	for _, test := range []struct {
		name   string
		config *types.BotModelConfig
	}{
		{
			name: "pending",
			config: &types.BotModelConfig{
				Kind: "catalog", ModelID: "gpt-6-sol", Revision: 8,
				AppliedKind: "catalog", AppliedModelID: "minimax-m3", AppliedRevision: 7,
			},
		},
		{
			name: "failed",
			config: &types.BotModelConfig{
				Kind: "catalog", ModelID: "gpt-6-sol", Revision: 8,
				AppliedKind: "catalog", AppliedModelID: "minimax-m3", AppliedRevision: 7,
				LastAttemptRevision: 8, LastError: "upstream unavailable",
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			store := &agentTestStore{modelConfigs: map[int64]*types.BotModelConfig{43: test.config}}
			handler := NewAgentHandler(store, nil)
			handler.SetRelayUsageDependencies(nil, func(uid int64, bodyID string) (DeviceModelStatus, bool) {
				t.Fatal("an applied cloud model must not fall back to device state")
				return DeviceModelStatus{}, false
			})

			status, ok := handler.resolveAgentModelStatus(43, 99)
			if !ok || status.Source != "relay" || status.Model != "minimax-m3" {
				t.Fatalf("resolved status=%+v ok=%v", status, ok)
			}
		})
	}
}

func TestResolveAgentModelStatusFallsBackToBoundBody(t *testing.T) {
	store := &agentTestStore{
		botBodyIDs:   map[int64]string{43: "body-agent-43"},
		modelConfigs: map[int64]*types.BotModelConfig{43: {AppliedKind: "local", AppliedModelID: "local", AppliedRevision: 2}},
	}
	handler := NewAgentHandler(store, nil)
	handler.SetRelayUsageDependencies(nil, func(uid int64, bodyID string) (DeviceModelStatus, bool) {
		if uid != 99 || bodyID != "body-agent-43" {
			t.Fatalf("resolver received uid=%d bodyID=%q", uid, bodyID)
		}
		return DeviceModelStatus{Source: "relay", Model: "gpt-5.6-terra"}, true
	})

	status, ok := handler.resolveAgentModelStatus(43, 99)
	if !ok || status.Source != "relay" || status.Model != "gpt-5.6-terra" {
		t.Fatalf("resolved status=%+v ok=%v", status, ok)
	}
}

func TestResolveAgentModelStatusKeepsBotsSeparateUnderOneOwner(t *testing.T) {
	store := &agentTestStore{modelConfigs: map[int64]*types.BotModelConfig{
		43: {AppliedKind: "catalog", AppliedModelID: "minimax-m3", AppliedRevision: 1},
		44: {AppliedKind: "catalog", AppliedModelID: "gpt-6-sol", AppliedRevision: 1},
	}}
	handler := NewAgentHandler(store, nil)

	first, firstOK := handler.resolveAgentModelStatus(43, 99)
	second, secondOK := handler.resolveAgentModelStatus(44, 99)
	if !firstOK || !secondOK || first.Model != "minimax-m3" || second.Model != "gpt-6-sol" {
		t.Fatalf("unexpected per-bot models: first=%+v second=%+v", first, second)
	}
}

func TestAppliedBotModelStatusNormalizesCustomPlaceholder(t *testing.T) {
	status, ok := appliedBotModelStatus(&types.BotModelConfig{AppliedKind: "custom", AppliedModelID: "custom"})
	if !ok || status.Source != "custom" || status.Model != "自定义模型" {
		t.Fatalf("status=%+v ok=%v", status, ok)
	}
}

func TestHandleAgentQuotaRejectsNonFriend(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "private-agent", AccountType: types.AccountBot},
		},
		owners:      map[int64]int64{43: 99},
		friendPairs: map[string]bool{},
	}
	handler := NewAgentHandler(store, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleAgentQuota(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d want=%d body=%s", rec.Code, http.StatusForbidden, rec.Body.String())
	}
}

func TestSanitizeAgentQuotaPreservesZeroRemainingPercent(t *testing.T) {
	response := sanitizeAgentQuota(relayUsageResponse{
		Configured: true,
		Summary: &relayUsageSummary{
			Source:   "relay",
			Model:    "MiniMax-M3",
			Percent:  100,
			Status:   "high",
			LimitCNY: 1000,
		},
	})

	data, err := json.Marshal(response)
	if err != nil {
		t.Fatalf("marshal response: %v", err)
	}
	if !strings.Contains(string(data), `"remaining_percent":0`) {
		t.Fatalf("zero remaining percent must be explicit: %s", data)
	}
}

func TestHandleOpenAgentKeepsDifferentActorsOnDistinctTopics(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "school-agent", DisplayName: "School Agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{
			43: 99,
		},
		friendPairs: map[string]bool{
			agentPairKey(7, 43): true,
			agentPairKey(8, 43): true,
		},
	}
	handler := NewAgentHandler(store, nil)

	for _, actorUID := range []int64{7, 8} {
		req := httptest.NewRequest(http.MethodPost, "/api/agents/open", bytes.NewBufferString(`{"agent_uid":43}`))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, actorUID))
		rec := httptest.NewRecorder()
		handler.HandleOpenAgent(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("actor %d status=%d body=%s", actorUID, rec.Code, rec.Body.String())
		}
	}

	want := []string{"p2p_7_43", "p2p_8_43"}
	if len(store.createdTopics) != len(want) {
		t.Fatalf("created topics = %#v, want %#v", store.createdTopics, want)
	}
	for i := range want {
		if store.createdTopics[i] != want[i] {
			t.Fatalf("created topics = %#v, want %#v", store.createdTopics, want)
		}
	}
}

func TestHandleOpenAgentRejectsUnavailableAgent(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "review-agent", DisplayName: "Review Agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{
			43: 99,
		},
		friendPairs: map[string]bool{},
	}
	handler := NewAgentHandler(store, nil)
	req := httptest.NewRequest(http.MethodPost, "/api/agents/open", bytes.NewBufferString(`{"agent_uid":43}`))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleOpenAgent(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if len(store.createdTopics) != 0 {
		t.Fatalf("created topics = %#v, want none", store.createdTopics)
	}
}

func TestValidateMessagePublishRejectsUnavailableAgentTopic(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			7:  {ID: 7, Username: "alice", DisplayName: "Alice", AccountType: types.AccountHuman},
			43: {ID: 43, Username: "review-agent", DisplayName: "Review Agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{
			43: 99,
		},
		friendPairs: map[string]bool{},
	}
	hub := NewHub(store, nil)

	code, text := hub.validateMessagePublish(7, types.AccountHuman, "p2p_7_43", false)

	if code != http.StatusForbidden || text != "agent is not available to this user" {
		t.Fatalf("code=%d text=%q, want 403 agent unavailable", code, text)
	}
}

func TestValidateMessagePublishAllowsAccessibleAgentTopic(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			7:  {ID: 7, Username: "alice", DisplayName: "Alice", AccountType: types.AccountHuman},
			43: {ID: 43, Username: "review-agent", DisplayName: "Review Agent", AccountType: types.AccountBot},
			44: {ID: 44, Username: "dev-agent", DisplayName: "Dev Agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{
			43: 99,
			44: 7,
		},
		friendPairs: map[string]bool{
			agentPairKey(7, 43): true,
		},
	}
	hub := NewHub(store, nil)

	if code, text := hub.validateMessagePublish(7, types.AccountHuman, "p2p_7_43", false); code != 0 || text != "" {
		t.Fatalf("friend agent publish code=%d text=%q, want allowed", code, text)
	}
	if code, text := hub.validateMessagePublish(7, types.AccountHuman, "p2p_7_44", false); code != 0 || text != "" {
		t.Fatalf("owner agent publish code=%d text=%q, want allowed", code, text)
	}
}

func TestValidateMessagePublishDoesNotBlockBotReplyToHuman(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			7:  {ID: 7, Username: "alice", DisplayName: "Alice", AccountType: types.AccountHuman},
			43: {ID: 43, Username: "review-agent", DisplayName: "Review Agent", AccountType: types.AccountBot},
		},
	}
	hub := NewHub(store, nil)

	if code, text := hub.validateMessagePublish(43, types.AccountBot, "p2p_7_43", false); code != 0 || text != "" {
		t.Fatalf("bot reply code=%d text=%q, want allowed", code, text)
	}
}

func TestValidateMessagePublishDoesNotBlockHumanP2P(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			7: {ID: 7, Username: "alice", DisplayName: "Alice", AccountType: types.AccountHuman},
			8: {ID: 8, Username: "bob", DisplayName: "Bob", AccountType: types.AccountHuman},
		},
	}
	hub := NewHub(store, nil)

	if code, text := hub.validateMessagePublish(7, types.AccountHuman, "p2p_7_8", false); code != 0 || text != "" {
		t.Fatalf("human p2p code=%d text=%q, want allowed", code, text)
	}
}

func TestValidateMessagePublishChecksGroupBeforeAgentAccess(t *testing.T) {
	store := &agentTestStore{}
	hub := NewHub(store, nil)

	code, text := hub.validateMessagePublish(7, types.AccountHuman, "grp_80", false)

	if code != http.StatusForbidden || text != "not a group member" {
		t.Fatalf("group publish code=%d text=%q, want group membership failure", code, text)
	}
}

func TestValidateTopicReadAccessUsesPublishIdentityWithoutMutedCheck(t *testing.T) {
	store := &agentTestStore{
		users: map[int64]*types.User{
			7:  {ID: 7, Username: "alice", AccountType: types.AccountHuman},
			43: {ID: 43, Username: "agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{
			43: 99,
		},
		friendPairs: map[string]bool{},
		groupMembers: map[string]bool{
			groupMemberKey(80, 7): true,
		},
		groupMuted: map[string]bool{
			groupMemberKey(80, 7): true,
		},
	}
	hub := NewHub(store, nil)

	if code, text := hub.validateTopicReadAccess(7, types.AccountHuman, "grp_80"); code != 0 || text != "" {
		t.Fatalf("muted group member read code=%d text=%q, want allowed", code, text)
	}
	if code, text := hub.validateMessagePublish(7, types.AccountHuman, "grp_80", false); code != http.StatusForbidden || text != "you are muted in this group" {
		t.Fatalf("muted group publish code=%d text=%q, want muted", code, text)
	}
	if code, text := hub.validateTopicReadAccess(8, types.AccountHuman, "grp_80"); code != http.StatusForbidden || text != "not a group member" {
		t.Fatalf("non-member read code=%d text=%q, want not member", code, text)
	}
	if code, text := hub.validateTopicReadAccess(7, types.AccountHuman, "p2p_7_43"); code != http.StatusForbidden || text != "agent is not available to this user" {
		t.Fatalf("unavailable agent read code=%d text=%q, want forbidden", code, text)
	}
}

func agentPairKey(a, b int64) string {
	if a > b {
		a, b = b, a
	}
	return p2pTopicID(a, b)
}

func groupMemberKey(groupID, userID int64) string {
	return strconv.FormatInt(groupID, 10) + ":" + strconv.FormatInt(userID, 10)
}

// creditAgentQuotaStore 在同一份存储上提供老套餐摘要与 credit 资格读取（生产里的
// PostgreSQL 适配器两样都有）。只实现其中一个的存储走原来的老额度路径。
type creditAgentQuotaStore struct {
	*agentTestStore
	summary    *types.CommercialSummary
	summaryErr error
	enabled    bool
	eligErr    error
}

func (s *creditAgentQuotaStore) GetCommercialSummary(int64) (*types.CommercialSummary, error) {
	return s.summary, s.summaryErr
}

func (s *creditAgentQuotaStore) GetModelCreditEligibility(context.Context, int64) (bool, int, int64, error) {
	if s.eligErr != nil {
		return false, 0, 0, s.eligErr
	}
	// allowance=0：零余额的 credit 账户仍然是点数模式，不能据此回落到旧额度。
	return s.enabled, 0, 0, nil
}

// credit 计费的机器模型不能把旧额度百分比或超额状态交给好友看：只报计费方式。
func TestHandleAgentQuotaReportsAccountCreditsForCreditBilledModel(t *testing.T) {
	relayCalls := 0
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		relayCalls++
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID: 99, Configured: true,
			Limits: commercialRelayLimits{
				MonthlyBudget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 250, ResetDuration: "1M"},
				ModelLimits: []commercialRelayModelLimit{
					{Model: "deepseek-flash", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 250, ResetDuration: "1M"}},
				},
			},
		}}})
	}))
	defer admin.Close()

	base := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "review-agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{43: 99},
		friendPairs: map[string]bool{
			agentPairKey(7, 43): true,
		},
		modelConfigs: map[int64]*types.BotModelConfig{
			43: {AppliedKind: "catalog", AppliedModelID: "deepseek-flash", AppliedReasoning: "high", AppliedRevision: 3},
		},
	}
	quotaStore := &creditAgentQuotaStore{
		agentTestStore: base,
		summary:        &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled:        true,
	}
	handler := NewAgentHandler(quotaStore, nil)
	handler.SetRelayUsageDependencies(&RelayAdminClient{
		baseURL: admin.URL,
		token:   "test-token",
		client:  admin.Client(),
	}, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleAgentQuota(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body agentQuotaResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !body.Configured || body.Summary == nil {
		t.Fatalf("unexpected quota response: %+v", body)
	}
	if body.Summary.BillingMode != botModelBillingModeCredits || body.Summary.Status != "credits" {
		t.Fatalf("credit-billed agent summary=%+v, want billing_mode=credits", body.Summary)
	}
	if body.Summary.Model != "deepseek-flash" || body.Summary.ReasoningEffort != "high" {
		t.Fatalf("applied model lost in credit summary: %+v", body.Summary)
	}
	if body.Summary.RemainingPercent != 0 {
		t.Fatalf("credit summary kept a legacy percentage: %+v", body.Summary)
	}
	if relayCalls != 0 {
		t.Fatalf("credit-billed agent consulted the legacy relay budget %d times", relayCalls)
	}
	for _, leaked := range []string{"used_cny", "limit_cny", "remaining_cny"} {
		if strings.Contains(rec.Body.String(), leaked) {
			t.Fatalf("friend-visible credit summary leaked %s: %s", leaked, rec.Body.String())
		}
	}
}

// credit 计费的机器模型在好友端看到的是「使用账户点数」：线上形状里不能有
// remaining_percent 这种旧额度字段（0 会被渲染成「额度用完」）。直接看原始 wire。
func TestHandleAgentQuotaCreditSummaryOmitsLegacyWireFields(t *testing.T) {
	base := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "review-agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{43: 99},
		friendPairs: map[string]bool{
			agentPairKey(7, 43): true,
		},
		modelConfigs: map[int64]*types.BotModelConfig{
			43: {AppliedKind: "catalog", AppliedModelID: "deepseek-flash", AppliedReasoning: "high", AppliedRevision: 3},
		},
	}
	handler := NewAgentHandler(&creditAgentQuotaStore{
		agentTestStore: base,
		summary:        &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled:        true,
	}, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleAgentQuota(rec, req)

	body := rec.Body.String()
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, body)
	}
	for _, legacyField := range []string{"percent", "quota_configured", "reset_duration", "used_cny", "limit_cny", "remaining_cny"} {
		if strings.Contains(body, legacyField) {
			t.Fatalf("friend-visible credits wire shape leaked %q: %s", legacyField, body)
		}
	}
	if !strings.Contains(body, `"billing_mode":"credits"`) || !strings.Contains(body, `"reasoning_effort":"high"`) {
		t.Fatalf("credits wire shape lost billing mode or applied reasoning: %s", body)
	}
}

// legacy 真正的 0% 剩余额度必须留在 wire 上：不能为了 credits 干净给字段加
// omitempty，把「用满」变成「没有额度信息」。
func TestHandleAgentQuotaKeepsLegacyZeroRemainingOnWire(t *testing.T) {
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID: 99, Configured: true,
			Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
				{Model: "deepseek-flash", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 100, ResetDuration: "1M"}},
			}},
		}}})
	}))
	defer admin.Close()

	base := &agentTestStore{
		users: map[int64]*types.User{
			43: {ID: 43, Username: "review-agent", AccountType: types.AccountBot},
		},
		owners: map[int64]int64{43: 99},
		friendPairs: map[string]bool{
			agentPairKey(7, 43): true,
		},
		modelConfigs: map[int64]*types.BotModelConfig{
			43: {AppliedKind: "catalog", AppliedModelID: "deepseek-flash", AppliedReasoning: "high", AppliedRevision: 3},
		},
	}
	// 只实现套餐摘要的老替身（没有 credit 资格读取面）走原来的老额度路径。
	handler := NewAgentHandler(&legacyAgentQuotaStore{agentTestStore: base}, nil)
	handler.SetRelayUsageDependencies(&RelayAdminClient{
		baseURL: admin.URL,
		token:   "test-token",
		client:  admin.Client(),
	}, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleAgentQuota(rec, req)

	body := rec.Body.String()
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, body)
	}
	if !strings.Contains(body, `"remaining_percent":0`) || !strings.Contains(body, `"status":"high"`) {
		t.Fatalf("legacy zero remaining must stay on the wire: %s", body)
	}
	if strings.Contains(body, "billing_mode") {
		t.Fatalf("legacy summary must not carry a billing mode: %s", body)
	}
}

// 计费资格或旧权益读不出来时，好友端宁可不报额度（configured=false）也不能拿到
// 一个可能不属于这个模型的旧百分比。
func TestHandleAgentQuotaDoesNotInventQuotaWhenBillingCannotBeRead(t *testing.T) {
	cases := []struct {
		name  string
		store *creditAgentQuotaStore
	}{
		{
			name:  "eligibility read fails",
			store: &creditAgentQuotaStore{summary: &types.CommercialSummary{TotalsByModel: map[string]float64{}}, eligErr: errors.New("eligibility down")},
		},
		{
			name:  "legacy summary read fails",
			store: &creditAgentQuotaStore{summaryErr: errors.New("summary down"), enabled: true},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tc.store.agentTestStore = &agentTestStore{
				users: map[int64]*types.User{
					43: {ID: 43, Username: "review-agent", AccountType: types.AccountBot},
				},
				owners: map[int64]int64{43: 99},
				friendPairs: map[string]bool{
					agentPairKey(7, 43): true,
				},
				modelConfigs: map[int64]*types.BotModelConfig{
					43: {AppliedKind: "catalog", AppliedModelID: "deepseek-flash", AppliedReasoning: "high", AppliedRevision: 3},
				},
			}
			admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
					UID: 99, Configured: true,
					Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
						{Model: "deepseek-flash", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 25, ResetDuration: "1M"}},
					}},
				}}})
			}))
			defer admin.Close()

			handler := NewAgentHandler(tc.store, nil)
			handler.SetRelayUsageDependencies(&RelayAdminClient{
				baseURL: admin.URL,
				token:   "test-token",
				client:  admin.Client(),
			}, nil)
			req := httptest.NewRequest(http.MethodGet, "/api/agents/quota?uid=43", nil)
			req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
			rec := httptest.NewRecorder()

			handler.HandleAgentQuota(rec, req)

			body := rec.Body.String()
			if rec.Code != http.StatusOK {
				t.Fatalf("status=%d body=%s", rec.Code, body)
			}
			var out agentQuotaResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
				t.Fatalf("decode response: %v body=%s", err, body)
			}
			if out.Configured || out.Summary != nil || !out.Shared {
				t.Fatalf("unreadable billing must not report quota: %s", body)
			}
			if strings.Contains(body, "percent") {
				t.Fatalf("unreadable billing fabricated a percentage: %s", body)
			}
		})
	}
}

// legacyAgentQuotaStore 只有套餐摘要，没有 credit 资格读取面（老部署的形状）。
type legacyAgentQuotaStore struct {
	*agentTestStore
	summary *types.CommercialSummary
}

func (s *legacyAgentQuotaStore) GetCommercialSummary(int64) (*types.CommercialSummary, error) {
	return s.summary, nil
}
