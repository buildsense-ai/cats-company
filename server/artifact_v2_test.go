package server

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

type artifactV2TestStore struct {
	store.Store
	mu           sync.Mutex
	users        map[int64]*types.User
	friends      map[[2]int64]bool
	botOwners    map[int64]int64
	groups       map[int64]*types.Group
	groupMembers map[int64][]*types.GroupMember
	groupMuted   map[[2]int64]bool
	topics       map[string]bool
	messages     []*types.Message
	clientMsgIDs map[string]int64
	nextMsgID    int64
}

func newArtifactV2TestStore() *artifactV2TestStore {
	return &artifactV2TestStore{
		users: map[int64]*types.User{
			7:  {ID: 7, Username: "alice", DisplayName: "Alice", AccountType: types.AccountHuman, State: 0},
			8:  {ID: 8, Username: "bob", DisplayName: "Bob", AccountType: types.AccountHuman, State: 0},
			9:  {ID: 9, Username: "xiaoba", DisplayName: "XiaoBa", AccountType: types.AccountBot, State: 0},
			10: {ID: 10, Username: "charlie", DisplayName: "", AccountType: types.AccountHuman, State: 0},
			11: {ID: 11, Username: "disabled_user", DisplayName: "Disabled", AccountType: types.AccountHuman, State: 1},
			12: {ID: 12, Username: "bob_bot", DisplayName: "BobBot", AccountType: types.AccountBot, State: 0},
		},
		friends: map[[2]int64]bool{
			{7, 8}: true,
			{8, 7}: true,
		},
		botOwners: map[int64]int64{
			9:  7,
			12: 8,
		},
		groups: map[int64]*types.Group{
			50: {ID: 50, Name: "Alice XiaoBa Group", OwnerID: 7, AgentIDs: []int64{9}},
			51: {ID: 51, Name: "Bob Private Group", OwnerID: 8, AgentIDs: []int64{12}},
		},
		groupMembers: map[int64][]*types.GroupMember{
			50: {{UserID: 7, Role: "owner"}, {UserID: 9, Role: "member", IsBot: true}},
			51: {{UserID: 8, Role: "owner"}, {UserID: 12, Role: "member", IsBot: true}},
		},
		groupMuted:   map[[2]int64]bool{},
		topics:       map[string]bool{},
		clientMsgIDs: map[string]int64{},
		nextMsgID:    100,
	}
}

func (s *artifactV2TestStore) GetUser(id int64) (*types.User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if u, ok := s.users[id]; ok {
		cp := *u
		return &cp, nil
	}
	return nil, nil
}

func (s *artifactV2TestStore) AreFriends(uid1, uid2 int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.friends[[2]int64{uid1, uid2}], nil
}

func (s *artifactV2TestStore) GetFriends(uid int64) ([]*types.User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*types.User
	for pair, ok := range s.friends {
		if !ok || pair[0] != uid {
			continue
		}
		if u, exists := s.users[pair[1]]; exists {
			cp := *u
			out = append(out, &cp)
		}
	}
	return out, nil
}

func (s *artifactV2TestStore) GetBotOwner(botUID int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.botOwners[botUID], nil
}

func (s *artifactV2TestStore) ListBotsByOwner(ownerUID int64) ([]map[string]interface{}, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []map[string]interface{}
	for botID, owner := range s.botOwners {
		if owner != ownerUID {
			continue
		}
		if u, ok := s.users[botID]; ok {
			out = append(out, map[string]interface{}{
				"id":           u.ID,
				"username":     u.Username,
				"display_name": u.DisplayName,
			})
		}
	}
	return out, nil
}

func (s *artifactV2TestStore) GetUserGroups(uid int64) ([]*types.Group, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*types.Group
	for gid, members := range s.groupMembers {
		for _, m := range members {
			if m.UserID == uid {
				if g, ok := s.groups[gid]; ok {
					cp := *g
					out = append(out, &cp)
				}
				break
			}
		}
	}
	return out, nil
}

func (s *artifactV2TestStore) GetGroup(id int64) (*types.Group, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if g, ok := s.groups[id]; ok {
		cp := *g
		return &cp, nil
	}
	return nil, nil
}

func (s *artifactV2TestStore) IsGroupMember(groupID, uid int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, m := range s.groupMembers[groupID] {
		if m.UserID == uid {
			return true, nil
		}
	}
	return false, nil
}

func (s *artifactV2TestStore) GetGroupMembers(groupID int64) ([]*types.GroupMember, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]*types.GroupMember(nil), s.groupMembers[groupID]...), nil
}

func (s *artifactV2TestStore) IsMemberMuted(groupID, uid int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.groupMuted[[2]int64{groupID, uid}], nil
}

func (s *artifactV2TestStore) GetLatestMessagesForTopics(_ []string) (map[string]*types.Message, error) {
	return map[string]*types.Message{}, nil
}

func (s *artifactV2TestStore) CreateTopic(id, _ string, _ int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.topics[id] = true
	return nil
}

func (s *artifactV2TestStore) SaveMessage(topicID string, fromUID int64, content string, msgType string) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.nextMsgID++
	msg := &types.Message{
		ID:        s.nextMsgID,
		TopicID:   topicID,
		FromUID:   fromUID,
		Content:   content,
		MsgType:   msgType,
		CreatedAt: time.Now().UTC(),
	}
	s.messages = append(s.messages, msg)
	return msg.ID, nil
}

func (s *artifactV2TestStore) SaveMessageIdempotent(topicID string, fromUID int64, content string, _ []types.ContentBlock, _, _, msgType string, _ int64, clientMsgID string) (int64, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if clientMsgID != "" {
		key := topicID + ":" + clientMsgID
		if existingID, ok := s.clientMsgIDs[key]; ok {
			return existingID, true, nil
		}
	}
	s.nextMsgID++
	msg := &types.Message{
		ID:        s.nextMsgID,
		TopicID:   topicID,
		FromUID:   fromUID,
		Content:   content,
		MsgType:   msgType,
		CreatedAt: time.Now().UTC(),
	}
	s.messages = append(s.messages, msg)
	if clientMsgID != "" {
		s.clientMsgIDs[topicID+":"+clientMsgID] = msg.ID
	}
	return msg.ID, false, nil
}

func (s *artifactV2TestStore) CheckBotAccess(botUID, userUID int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.botOwners[botUID] == userUID, nil
}

func (s *artifactV2TestStore) IsChannelManagedGroup(_ int64) (bool, error) {
	return false, nil
}

func (s *artifactV2TestStore) IsUserBot(id int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if u, ok := s.users[id]; ok {
		return u.AccountType == types.AccountBot, nil
	}
	return false, nil
}

func (s *artifactV2TestStore) SaveMessageWithMetadata(topicID string, fromUID int64, content string, _ []types.ContentBlock, _, _, msgType string, _ int64, clientMsgID string, metadata map[string]interface{}) (int64, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if clientMsgID != "" {
		key := topicID + ":" + clientMsgID
		if existingID, ok := s.clientMsgIDs[key]; ok {
			return existingID, true, nil
		}
	}
	s.nextMsgID++
	var metaCopy map[string]interface{}
	if metadata != nil {
		metaCopy = make(map[string]interface{}, len(metadata))
		for k, v := range metadata {
			metaCopy[k] = v
		}
	}
	msg := &types.Message{
		ID:        s.nextMsgID,
		TopicID:   topicID,
		FromUID:   fromUID,
		Content:   content,
		MsgType:   msgType,
		Metadata:  metaCopy,
		CreatedAt: time.Now().UTC(),
	}
	s.messages = append(s.messages, msg)
	if clientMsgID != "" {
		s.clientMsgIDs[topicID+":"+clientMsgID] = msg.ID
	}
	return msg.ID, false, nil
}

func TestArtifactV2DisabledWhenURLUnset(t *testing.T) {
	t.Setenv("CATSCO_ARTIFACT_V2_URL", "")
	t.Setenv("CATSCO_ARTIFACT_V2_INTERNAL_SECRET", "internal-secret")
	t.Setenv("CATSCO_ARTIFACT_V2_HANDOFF_SECRET", "handoff-secret")

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2HandlerFromEnv(db, hub, NewConversationHandler(db, hub))
	if h.Enabled() {
		t.Fatal("adapter must remain disabled when CATSCO_ARTIFACT_V2_URL is unset")
	}

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/internal/auth/verify"},
		{http.MethodGet, "/internal/auth/verify"},
		{http.MethodGet, "/auth/artifact-handoff?redirect=https://demo.app.catsco.fun/"},
		{http.MethodGet, "/oauth/artifact-grant?artifact_id=art_1"},
		{http.MethodPost, "/oauth/artifact-grant"},
		{http.MethodPost, "/v1/external/sessions/p2p_7_9/messages"},
		{http.MethodPost, "/v1/external/sessions/inject"},
		{http.MethodGet, "/api/v1/artifact-v2/apps"},
		{http.MethodPost, "/api/v1/artifact-v2/apps/art_1/open-binding"},
		{http.MethodGet, "/api/v1/artifact-v2/apps/art_1/grant-context"},
		{http.MethodPut, "/api/v1/artifact-v2/apps/art_1/grant"},
		{http.MethodPatch, "/api/v1/artifact-v2/apps/art_1/grant/grt_1"},
		{http.MethodDelete, "/api/v1/artifact-v2/apps/art_1/grant/grt_1"},
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s %s = %d, want 404 when disabled", tc.method, tc.path, rec.Code)
		}
	}
}

func TestArtifactV2InternalAuthVerify(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-test-jwt-secret")

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	const internalSecret = "v2-internal-shared-secret"
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:        "https://artifacts.catsco.cc",
		AppDomain:      "app.catsco.fun",
		HandoffSecret:  "v2-handoff-secret",
		InternalSecret: internalSecret,
	}, db, hub, NewConversationHandler(db, hub))

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	bobJWT, err := GenerateToken(8, "bob", "bob@example.com")
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	disabledJWT, err := GenerateToken(11, "disabled_user", "disabled@example.com")
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	aliceCookie := signedIdentityValue(7, time.Now().Add(time.Hour), "alice")
	charlieLegacyCookie := legacySignedIdentityValue(10, time.Now().Add(time.Hour))

	// 1. Missing, wrong, or legacy-alias shared secret -> 403
	for name, hdr := range map[string][2]string{
		"missing secret":      {"", ""},
		"wrong secret":        {"X-Internal-Secret", "wrong-secret"},
		"legacy alias header": {"X-Artifact-V2-Secret", internalSecret},
	} {
		req := httptest.NewRequest(http.MethodPost, "/internal/auth/verify?friend_of_owner=7", nil)
		req.Header.Set("Authorization", "Bearer "+bobJWT)
		if hdr[0] != "" {
			req.Header.Set(hdr[0], hdr[1])
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s: status = %d, want 403", name, rec.Code)
		}
	}

	// 1b. GET /internal/auth/verify must NOT be mounted (POST-only contract)
	getReq := httptest.NewRequest(http.MethodGet, "/internal/auth/verify?friend_of_owner=7", nil)
	getReq.Header.Set("X-Internal-Secret", internalSecret)
	getReq.Header.Set("Authorization", "Bearer "+bobJWT)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET /internal/auth/verify = %d, want 405 Method Not Allowed", getRec.Code)
	}

	type verifyResp struct {
		Authenticated bool   `json:"authenticated"`
		UserID        string `json:"user_id"`
		DisplayName   string `json:"display_name"`
		IsFriend      bool   `json:"is_friend"`
	}
	call := func(t *testing.T, req *http.Request) verifyResp {
		t.Helper()
		req.Header.Set("X-Internal-Secret", internalSecret)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s = %d (%s)", req.Method, req.URL.String(), rec.Code, rec.Body.String())
		}
		var out verifyResp
		if err := json.NewDecoder(rec.Body).Decode(&out); err != nil {
			t.Fatalf("decode verify response: %v", err)
		}
		return out
	}

	// 2. POST with Bearer JWT + friend_of_owner (exact http_verifier.go wire format)
	req := httptest.NewRequest(http.MethodPost, "/internal/auth/verify?friend_of_owner=7", nil)
	req.Header.Set("Authorization", "Bearer "+bobJWT)
	got := call(t, req)
	if !got.Authenticated || got.UserID != "8" || got.DisplayName != "Bob" || !got.IsFriend {
		t.Fatalf("bob JWT friend of alice = %+v", got)
	}

	// 3. POST with catsco_artifact_id cookie + non-friend check
	req = httptest.NewRequest(http.MethodPost, "/internal/auth/verify?friend_of_owner=10", nil)
	req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	got = call(t, req)
	if !got.Authenticated || got.UserID != "7" || got.DisplayName != "Alice" || got.IsFriend {
		t.Fatalf("alice cookie vs charlie = %+v", got)
	}

	// 4. Legacy cookie resolves DisplayName fallback to Username ("charlie") and self is_friend=true
	req = httptest.NewRequest(http.MethodPost, "/internal/auth/verify?friend_of_owner=10", nil)
	req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: charlieLegacyCookie})
	got = call(t, req)
	if !got.Authenticated || got.UserID != "10" || got.DisplayName != "charlie" || !got.IsFriend {
		t.Fatalf("charlie legacy cookie self = %+v", got)
	}

	// 5. Friend-only lookup via query params (PAT / app-session caller via http_verifier.go)
	req = httptest.NewRequest(http.MethodPost, "/internal/auth/verify?user_id=8&friend_of_owner=7", nil)
	got = call(t, req)
	if !got.Authenticated || got.UserID != "8" || got.DisplayName != "Bob" || !got.IsFriend {
		t.Fatalf("PAT friend-only lookup (query) = %+v", got)
	}

	// 5b. Bare user_id without friend_of_owner must NOT authenticate
	req = httptest.NewRequest(http.MethodPost, "/internal/auth/verify?user_id=8", nil)
	got = call(t, req)
	if got.Authenticated {
		t.Fatalf("bare user_id without friend_of_owner must not authenticate: %+v", got)
	}

	// 6. Friend-only lookup via POST JSON body
	req = httptest.NewRequest(http.MethodPost, "/internal/auth/verify", strings.NewReader(`{"user_id":"10","friend_of_owner":"7"}`))
	req.Header.Set("Content-Type", "application/json")
	got = call(t, req)
	if !got.Authenticated || got.UserID != "10" || got.DisplayName != "charlie" || got.IsFriend {
		t.Fatalf("PAT friend-only lookup (JSON) = %+v", got)
	}

	// 6b. Bare user_id in JSON body without friend_of_owner must NOT authenticate
	req = httptest.NewRequest(http.MethodPost, "/internal/auth/verify", strings.NewReader(`{"user_id":"8"}`))
	req.Header.Set("Content-Type", "application/json")
	got = call(t, req)
	if got.Authenticated {
		t.Fatalf("bare JSON user_id without friend_of_owner must not authenticate: %+v", got)
	}

	// 7. Disabled account or invalid credentials -> authenticated=false
	req = httptest.NewRequest(http.MethodPost, "/internal/auth/verify", nil)
	req.Header.Set("Authorization", "Bearer "+disabledJWT)
	got = call(t, req)
	if got.Authenticated {
		t.Fatalf("disabled account must not authenticate: %+v", got)
	}

	req = httptest.NewRequest(http.MethodPost, "/internal/auth/verify", nil)
	req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: "forged.deadbeef"})
	got = call(t, req)
	if got.Authenticated {
		t.Fatalf("forged cookie must not authenticate: %+v", got)
	}
}

func verifyIndependentHandoffCode(t *testing.T, secret, code string) (userID, displayName, slug, nonce string, exp int64) {
	t.Helper()
	parts := strings.Split(code, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		t.Fatalf("malformed handoff_code: %q", code)
	}
	gotSig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("decode handoff sig: %v", err)
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte("catsco-handoff-v1:"))
	mac.Write([]byte(parts[0]))
	wantSig := mac.Sum(nil)
	if !hmac.Equal(gotSig, wantSig) {
		t.Fatalf("handoff_code HMAC signature mismatch")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		t.Fatalf("decode handoff payload: %v", err)
	}
	var claims struct {
		UserID      string `json:"user_id"`
		DisplayName string `json:"display_name"`
		Slug        string `json:"slug"`
		Nonce       string `json:"nonce"`
		Exp         int64  `json:"exp"`
	}
	if err := json.Unmarshal(raw, &claims); err != nil {
		t.Fatalf("unmarshal handoff claims: %v", err)
	}
	return claims.UserID, claims.DisplayName, claims.Slug, claims.Nonce, claims.Exp
}

func TestArtifactV2Handoff(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-handoff-jwt-secret")

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	const handoffSecret = "shared-handoff-secret-0123456789"
	fixedNow := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)

	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:       "https://artifacts.catsco.cc",
		AppDomain:     "app.catsco.fun",
		HandoffSecret: handoffSecret,
	}, db, hub, NewConversationHandler(db, hub))
	h.now = func() time.Time { return fixedNow }

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceCookie := signedIdentityValue(7, time.Now().Add(time.Hour), "alice")
	bobJWT, err := GenerateToken(8, "bob", "bob@example.com")
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}

	// 1. Callback redirect from catsco-artifacts on .cc domain with cookie
	callbackTarget := "https://todo-app.app.catsco.fun/__catsco_auth?next=%2Ftasks%3Fsort%3Ddue"
	req := httptest.NewRequest(http.MethodGet, "/auth/artifact-handoff?redirect="+url.QueryEscape(callbackTarget), nil)
	req.Host = "app.catsco.cc"
	req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusFound {
		t.Fatalf(".cc callback handoff = %d (%s), want 302", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", rec.Header().Get("Cache-Control"))
	}
	loc, err := url.Parse(rec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse Location: %v", err)
	}
	if loc.Scheme != "https" || loc.Host != "todo-app.app.catsco.fun" || loc.Path != "/__catsco_auth" {
		t.Fatalf("unexpected Location: %s", loc.String())
	}
	if gotNext := loc.Query().Get("next"); gotNext != "/tasks?sort=due" {
		t.Errorf("next = %q, want /tasks?sort=due", gotNext)
	}
	uid, name, slug, nonce1, exp := verifyIndependentHandoffCode(t, handoffSecret, loc.Query().Get("code"))
	if uid != "7" || name != "Alice" || slug != "todo-app" || nonce1 == "" || exp != fixedNow.Add(30*time.Second).Unix() {
		t.Fatalf("unexpected handoff claims: uid=%q name=%q slug=%q nonce=%q exp=%d", uid, name, slug, nonce1, exp)
	}

	// 2. Direct app URL on .cn domain with Bearer JWT -> rewrites to /__catsco_auth?code=...&next=...
	directTarget := "https://todo-app.app.catsco.fun/board?tab=2"
	req = httptest.NewRequest(http.MethodGet, "/auth/artifact-handoff?redirect="+url.QueryEscape(directTarget), nil)
	req.Host = "app.catsco.cn"
	req.Header.Set("Authorization", "Bearer "+bobJWT)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusFound {
		t.Fatalf(".cn direct handoff = %d (%s), want 302", rec.Code, rec.Body.String())
	}
	loc2, _ := url.Parse(rec.Header().Get("Location"))
	if loc2.Host != "todo-app.app.catsco.fun" || loc2.Path != "/__catsco_auth" || loc2.Query().Get("next") != "/board?tab=2" {
		t.Fatalf("unexpected direct handoff Location: %s", loc2.String())
	}
	uid2, name2, slug2, nonce2, _ := verifyIndependentHandoffCode(t, handoffSecret, loc2.Query().Get("code"))
	if uid2 != "8" || name2 != "Bob" || slug2 != "todo-app" || nonce2 == "" || nonce2 == nonce1 {
		t.Fatalf("unexpected .cn handoff claims: uid=%q name=%q slug=%q nonce=%q", uid2, name2, slug2, nonce2)
	}

	// 3. Open-redirect next param inside /__catsco_auth is sanitized away
	evilNext := "https://todo-app.app.catsco.fun/__catsco_auth?next=https://evil.example/steal"
	req = httptest.NewRequest(http.MethodGet, "/auth/artifact-handoff?redirect="+url.QueryEscape(evilNext), nil)
	req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusFound {
		t.Fatalf("sanitized next handoff = %d, want 302", rec.Code)
	}
	loc3, _ := url.Parse(rec.Header().Get("Location"))
	if loc3.Query().Get("next") != "" {
		t.Errorf("unsafe next must be stripped, got %q", loc3.Query().Get("next"))
	}

	// 4. Untrusted redirect targets must be rejected with 400
	badRedirects := []string{
		"",
		"https://evil.com/__catsco_auth",
		"https://todo-app.app.catsco.fun.evil.com/__catsco_auth",
		"https://app.catsco.fun/__catsco_auth",
		"https://a.b.app.catsco.fun/__catsco_auth",
		"https://user:pass@todo-app.app.catsco.fun/__catsco_auth",
		"http://todo-app.app.catsco.fun/__catsco_auth",
		"javascript:alert(1)",
	}
	for _, bad := range badRedirects {
		req := httptest.NewRequest(http.MethodGet, "/auth/artifact-handoff?redirect="+url.QueryEscape(bad), nil)
		req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("redirect %q = %d, want 400", bad, rec.Code)
		}
	}

	// 5. Unauthenticated browser GET redirects to /login?next=...; API GET gets 401
	browserReq := httptest.NewRequest(http.MethodGet, "/auth/artifact-handoff?redirect="+url.QueryEscape(callbackTarget), nil)
	browserReq.Header.Set("Accept", "text/html,application/xhtml+xml")
	browserRec := httptest.NewRecorder()
	mux.ServeHTTP(browserRec, browserReq)
	if browserRec.Code != http.StatusFound || !strings.HasPrefix(browserRec.Header().Get("Location"), "/login?next=") {
		t.Fatalf("unauth browser handoff = %d loc=%q, want 302 to /login?next=...", browserRec.Code, browserRec.Header().Get("Location"))
	}

	apiReq := httptest.NewRequest(http.MethodGet, "/auth/artifact-handoff?redirect="+url.QueryEscape(callbackTarget), nil)
	apiReq.Header.Set("Accept", "application/json")
	apiRec := httptest.NewRecorder()
	mux.ServeHTTP(apiRec, apiReq)
	if apiRec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth api handoff = %d, want 401", apiRec.Code)
	}
}

func extractHiddenInput(t *testing.T, htmlBody, name string) string {
	t.Helper()
	re := regexp.MustCompile(`name="` + regexp.QuoteMeta(name) + `"\s+value="([^"]*)"`)
	m := re.FindStringSubmatch(htmlBody)
	if len(m) < 2 {
		t.Fatalf("hidden input %q not found in HTML:\n%s", name, htmlBody)
	}
	return m[1]
}

func TestArtifactV2GrantFlow(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-grant-jwt-secret")

	type capturedGrantReq struct {
		Path   string
		Cookie string
		Auth   string
		Body   struct {
			GrantToken         string `json:"grant_token"`
			UserID             string `json:"user_id"`
			TargetSessionID    string `json:"target_session_id"`
			HarnessLabel       string `json:"harness_label"`
			AllowCreateSession *bool  `json:"allow_create_session"`
			Status             string `json:"status"`
		}
	}
	var (
		mu       sync.Mutex
		captured []capturedGrantReq
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && (r.URL.Path == "/v1/apps/art_todo" || r.URL.Path == "/v1/apps/todo-app") {
			writeJSON(w, http.StatusOK, map[string]any{
				"id":    "art_todo",
				"slug":  "todo-app",
				"title": "Todo App",
			})
			return
		}
		var rec capturedGrantReq
		rec.Path = r.URL.Path
		rec.Cookie = r.Header.Get("Cookie")
		rec.Auth = r.Header.Get("Authorization")
		if err := json.NewDecoder(r.Body).Decode(&rec.Body); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		captured = append(captured, rec)
		mu.Unlock()
		writeJSON(w, http.StatusCreated, map[string]any{
			"id":                "grt_test_1",
			"artifact_id":       "art_todo",
			"user_id":           rec.Body.UserID,
			"target_session_id": rec.Body.TargetSessionID,
			"status":            "active",
		})
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:        upstream.URL,
		AppDomain:      "app.catsco.fun",
		HandoffSecret:  "v2-handoff-secret",
		InternalSecret: "v2-internal-secret",
		GrantSecret:    "v2-grant-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceCookie := signedIdentityValue(7, time.Now().Add(time.Hour), "alice")
	returnURL := "https://todo-app.app.catsco.fun/settings"

	// 1. GET /oauth/artifact-grant lists Alice's XiaoBa topics only
	getReq := httptest.NewRequest(http.MethodGet,
		"/oauth/artifact-grant?artifact_id=art_todo&slug=todo-app&user_id=7&return_url="+url.QueryEscape(returnURL), nil)
	getReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)

	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /oauth/artifact-grant = %d (%s), want 200", getRec.Code, getRec.Body.String())
	}
	if ct := getRec.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Errorf("Content-Type = %q, want text/html", ct)
	}
	if getRec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", getRec.Header().Get("Cache-Control"))
	}
	htmlBody := getRec.Body.String()
	for _, want := range []string{"p2p_7_9", "XiaoBa", "grp_50", "Alice XiaoBa Group", "todo-app"} {
		if !strings.Contains(htmlBody, want) {
			t.Errorf("grant HTML missing %q:\n%s", want, htmlBody)
		}
	}
	for _, forbid := range []string{"p2p_8_12", "grp_51", "p2p_7_8", "BobBot"} {
		if strings.Contains(htmlBody, forbid) {
			t.Errorf("grant HTML leaked forbidden topic %q", forbid)
		}
	}
	csrfToken := extractHiddenInput(t, htmlBody, "csrf_token")

	// 2. GET rejects mismatched user_id hint and untrusted return_url
	wrongHintReq := httptest.NewRequest(http.MethodGet, "/oauth/artifact-grant?artifact_id=art_todo&user_id=8", nil)
	wrongHintReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	wrongHintRec := httptest.NewRecorder()
	mux.ServeHTTP(wrongHintRec, wrongHintReq)
	if wrongHintRec.Code != http.StatusForbidden {
		t.Errorf("mismatched user_id hint = %d, want 403", wrongHintRec.Code)
	}

	badRetReq := httptest.NewRequest(http.MethodGet, "/oauth/artifact-grant?artifact_id=art_todo&return_url=https://evil.com/x", nil)
	badRetReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	badRetRec := httptest.NewRecorder()
	mux.ServeHTTP(badRetRec, badRetReq)
	if badRetRec.Code != http.StatusBadRequest {
		t.Errorf("untrusted return_url = %d, want 400", badRetRec.Code)
	}

	// 3. POST rejects bad CSRF token, foreign topic, and human-only topic without calling upstream
	postForm := func(values url.Values) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/oauth/artifact-grant", strings.NewReader(values.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
		req.AddCookie(&http.Cookie{Name: "main_session", Value: "secret-session-cookie"})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	if rec := postForm(url.Values{
		"artifact_id": {"art_todo"},
		"slug":        {"todo-app"},
		"topic_id":    {"p2p_7_9"},
		"csrf_token":  {"invalid-csrf"},
	}); rec.Code != http.StatusForbidden {
		t.Errorf("invalid csrf = %d, want 403", rec.Code)
	}

	for _, badTopic := range []string{"p2p_8_12", "grp_51", "p2p_7_8"} {
		rec := postForm(url.Values{
			"artifact_id": {"art_todo"},
			"slug":        {"todo-app"},
			"topic_id":    {badTopic},
			"csrf_token":  {csrfToken},
		})
		if rec.Code != http.StatusForbidden {
			t.Errorf("unauthorized topic %q = %d (%s), want 403", badTopic, rec.Code, rec.Body.String())
		}
	}

	mu.Lock()
	if len(captured) != 0 {
		t.Fatalf("rejected requests must not call upstream, got %d calls", len(captured))
	}
	mu.Unlock()

	// 4. Valid POST creates Session Grant on catsco-artifacts and redirects to return_url
	okRec := postForm(url.Values{
		"artifact_id": {"art_todo"},
		"slug":        {"todo-app"},
		"topic_id":    {"p2p_7_9"},
		"return_url":  {returnURL},
		"csrf_token":  {csrfToken},
	})
	if okRec.Code != http.StatusSeeOther {
		t.Fatalf("valid POST grant = %d (%s), want 303", okRec.Code, okRec.Body.String())
	}
	if okRec.Header().Get("Location") != returnURL {
		t.Errorf("Location = %q, want %q", okRec.Header().Get("Location"), returnURL)
	}
	if okRec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", okRec.Header().Get("Cache-Control"))
	}

	mu.Lock()
	if len(captured) != 1 {
		mu.Unlock()
		t.Fatalf("upstream grant calls = %d, want 1", len(captured))
	}
	got := captured[0]
	mu.Unlock()

	if got.Path != "/v1/apps/art_todo/grants" {
		t.Errorf("upstream path = %q, want /v1/apps/art_todo/grants", got.Path)
	}
	if got.Auth != "" {
		t.Errorf("upstream grant must not forward Authorization header, got %q", got.Auth)
	}
	if !strings.Contains(got.Cookie, artifactIdentityCookieName+"=") || strings.Contains(got.Cookie, "main_session") {
		t.Errorf("upstream Cookie must contain ONLY %s, got %q", artifactIdentityCookieName, got.Cookie)
	}
	if got.Body.GrantToken == "" || got.Body.UserID != "7" || got.Body.TargetSessionID != "p2p_7_9" || got.Body.Status != "active" {
		t.Fatalf("unexpected upstream grant body: %+v", got.Body)
	}
	if got.Body.AllowCreateSession == nil || *got.Body.AllowCreateSession != false {
		t.Errorf("allow_create_session must be explicitly false, got %v", got.Body.AllowCreateSession)
	}
	if got.Body.HarnessLabel != "XiaoBa" {
		t.Errorf("harness_label = %q, want XiaoBa", got.Body.HarnessLabel)
	}

	// 5. Valid POST without return_url renders confirmation HTML
	confirmRec := postForm(url.Values{
		"artifact_id": {"art_todo"},
		"slug":        {"todo-app"},
		"topic_id":    {"grp_50"},
		"csrf_token":  {csrfToken},
	})
	if confirmRec.Code != http.StatusOK || !strings.Contains(confirmRec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("confirm POST without return_url = %d ct=%q", confirmRec.Code, confirmRec.Header().Get("Content-Type"))
	}
	if !strings.Contains(confirmRec.Body.String(), "Alice XiaoBa Group") {
		t.Errorf("confirmation HTML missing chosen conversation name:\n%s", confirmRec.Body.String())
	}
}

func TestArtifactV2GrantCanonicalArtifactIDResolution(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-canonical-grant-jwt-secret")

	var (
		mu             sync.Mutex
		grantPostPaths []string
		grantToken     string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if uid, _, _, ok := readArtifactIdentityCookie(r); !ok || uid != 7 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		switch {
		case r.Method == http.MethodGet && (r.URL.Path == "/v1/apps/reading-vault" || r.URL.Path == "/v1/apps/art_123"):
			writeJSON(w, http.StatusOK, map[string]any{
				"id":    "art_123",
				"slug":  "reading-vault",
				"title": "Reading Vault",
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/apps/forbidden-app":
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "access_denied"})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/apps/broken-app":
			writeJSON(w, http.StatusOK, map[string]any{"slug": "broken-app"})
		case r.Method == http.MethodGet:
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "not_found"})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/apps/art_123/grants":
			var body struct {
				GrantToken string `json:"grant_token"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			mu.Lock()
			grantPostPaths = append(grantPostPaths, r.URL.Path)
			grantToken = body.GrantToken
			mu.Unlock()
			writeJSON(w, http.StatusCreated, map[string]any{
				"id":                "grt_canonical_1",
				"artifact_id":       "art_123",
				"user_id":           "7",
				"target_session_id": "p2p_7_9",
				"status":            "active",
			})
		default:
			mu.Lock()
			grantPostPaths = append(grantPostPaths, r.Method+" "+r.URL.Path)
			mu.Unlock()
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:        upstream.URL,
		AppDomain:      "app.catsco.fun",
		HandoffSecret:  "v2-handoff-secret",
		InternalSecret: "v2-internal-secret",
		GrantSecret:    "v2-grant-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceCookie := signedIdentityValue(7, time.Now().Add(time.Hour), "alice")

	// 1. Open grant page with slug-only ?artifact=reading-vault -> resolves canonical art_123.
	getReq := httptest.NewRequest(http.MethodGet, "/oauth/artifact-grant?artifact=reading-vault", nil)
	getReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /oauth/artifact-grant?artifact=reading-vault = %d (%s), want 200", getRec.Code, getRec.Body.String())
	}
	htmlBody := getRec.Body.String()
	if gotID := extractHiddenInput(t, htmlBody, "artifact_id"); gotID != "art_123" {
		t.Fatalf("hidden artifact_id = %q, want canonical art_123", gotID)
	}
	if gotSlug := extractHiddenInput(t, htmlBody, "slug"); gotSlug != "reading-vault" {
		t.Fatalf("hidden slug = %q, want reading-vault", gotSlug)
	}
	if !strings.Contains(htmlBody, "Reading Vault") {
		t.Errorf("grant page missing canonical title Reading Vault")
	}
	csrfToken := extractHiddenInput(t, htmlBody, "csrf_token")

	// 2. Submit POST with slug only -> resolves canonical art_123, registers at /v1/apps/art_123/grants,
	// and signs canonical art_123 into grant_token.
	form := url.Values{
		"artifact":   {"reading-vault"},
		"topic_id":   {"p2p_7_9"},
		"csrf_token": {csrfToken},
	}
	postReq := httptest.NewRequest(http.MethodPost, "/oauth/artifact-grant", strings.NewReader(form.Encode()))
	postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	postReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	postRec := httptest.NewRecorder()
	mux.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("POST /oauth/artifact-grant = %d (%s), want 200", postRec.Code, postRec.Body.String())
	}

	mu.Lock()
	token := grantToken
	paths := append([]string(nil), grantPostPaths...)
	mu.Unlock()
	if len(paths) != 1 || paths[0] != "/v1/apps/art_123/grants" {
		t.Fatalf("upstream grant paths = %v, want [/v1/apps/art_123/grants]", paths)
	}
	if token == "" {
		t.Fatal("missing grant_token")
	}

	// 3. InjectMessage sends canonical artifact_id: "art_123" -> MUST succeed (no 403 grant_artifact_mismatch!).
	injReq := httptest.NewRequest(http.MethodPost, "/v1/external/sessions/inject",
		strings.NewReader(`{"artifact_id":"art_123","user_id":"7","session_id":"p2p_7_9","message":"Daily digest ready"}`))
	injReq.Header.Set("Content-Type", "application/json")
	injReq.Header.Set("Authorization", "Bearer "+token)
	injRec := httptest.NewRecorder()
	mux.ServeHTTP(injRec, injReq)
	if injRec.Code != http.StatusOK {
		t.Fatalf("POST /v1/external/sessions/inject with canonical art_123 = %d (%s), want 200", injRec.Code, injRec.Body.String())
	}
	if !strings.Contains(injRec.Body.String(), "[Artifact: reading-vault] Daily digest ready") {
		t.Errorf("unexpected injected message body: %s", injRec.Body.String())
	}

	// 4. Fail-closed when canonical app cannot be resolved (404, 403, malformed/empty id).
	for _, tc := range []struct {
		name     string
		ref      string
		wantCode int
	}{
		{"missing artifact", "missing-app", http.StatusNotFound},
		{"forbidden artifact", "forbidden-app", http.StatusForbidden},
		{"missing canonical id", "broken-app", http.StatusBadGateway},
	} {
		req := httptest.NewRequest(http.MethodGet, "/oauth/artifact-grant?artifact="+tc.ref, nil)
		req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.wantCode {
			t.Errorf("GET %s = %d (%s), want %d", tc.name, rec.Code, rec.Body.String(), tc.wantCode)
		}

		aliceJWT, _ := GenerateToken(7, "alice", "alice@example.com")
		pReq := httptest.NewRequest(http.MethodPost, "/oauth/artifact-grant",
			strings.NewReader(`{"artifact":"`+tc.ref+`","topic_id":"p2p_7_9"}`))
		pReq.Header.Set("Content-Type", "application/json")
		pReq.Header.Set("Authorization", "Bearer "+aliceJWT)
		pRec := httptest.NewRecorder()
		mux.ServeHTTP(pRec, pReq)
		if pRec.Code != tc.wantCode {
			t.Errorf("POST %s = %d (%s), want %d", tc.name, pRec.Code, pRec.Body.String(), tc.wantCode)
		}
	}

	mu.Lock()
	finalPaths := append([]string(nil), grantPostPaths...)
	mu.Unlock()
	if len(finalPaths) != 1 {
		t.Fatalf("failed canonical lookups must never register grants upstream, got %v", finalPaths)
	}
}

func TestArtifactV2ExternalSessionMessageInjection(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-inject-jwt-secret")

	var (
		mu         sync.Mutex
		grantToken string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && (r.URL.Path == "/v1/apps/art_todo" || r.URL.Path == "/v1/apps/todo-app") {
			writeJSON(w, http.StatusOK, map[string]any{
				"id":    "art_todo",
				"slug":  "todo-app",
				"title": "Todo App",
			})
			return
		}
		var body struct {
			GrantToken string `json:"grant_token"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		grantToken = body.GrantToken
		mu.Unlock()
		writeJSON(w, http.StatusCreated, map[string]any{"id": "grt_live_1", "artifact_id": "art_todo", "status": "active"})
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	const internalSecret = "v2-internal-secret"
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:        upstream.URL,
		AppDomain:      "app.catsco.fun",
		HandoffSecret:  "v2-handoff-secret",
		InternalSecret: internalSecret,
		GrantSecret:    "v2-grant-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	// Mint a real grant_token through the public /oauth/artifact-grant seam.
	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	grantReq := httptest.NewRequest(http.MethodPost, "/oauth/artifact-grant",
		strings.NewReader(`{"artifact_id":"art_todo","slug":"todo-app","topic_id":"p2p_7_9"}`))
	grantReq.Header.Set("Content-Type", "application/json")
	grantReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	grantRec := httptest.NewRecorder()
	mux.ServeHTTP(grantRec, grantReq)
	if grantRec.Code != http.StatusOK {
		t.Fatalf("setup grant failed: %d (%s)", grantRec.Code, grantRec.Body.String())
	}
	mu.Lock()
	token := grantToken
	mu.Unlock()
	if token == "" {
		t.Fatal("upstream did not receive grant_token")
	}

	// Attach online Alice and online XiaoBa clients to Hub to observe real fanout.
	aliceClient := &Client{hub: hub, uid: 7, accountType: types.AccountHuman, send: make(chan []byte, 16)}
	botClient := &Client{hub: hub, uid: 9, accountType: types.AccountBot, send: make(chan []byte, 16)}
	hub.mu.Lock()
	hub.clients[7] = map[*Client]struct{}{aliceClient: {}}
	hub.clients[9] = map[*Client]struct{}{botClient: {}}
	hub.mu.Unlock()

	readFanout := func(t *testing.T, ch <-chan []byte, label string) ServerMessage {
		t.Helper()
		select {
		case raw := <-ch:
			var msg ServerMessage
			if err := json.Unmarshal(raw, &msg); err != nil || msg.Data == nil {
				t.Fatalf("%s invalid fanout (%v): %s", label, err, raw)
			}
			return msg
		default:
			t.Fatalf("%s did not receive fanned-out message", label)
			return ServerMessage{}
		}
	}

	// 1. POST /v1/external/sessions/{topic}/messages delivers visible prefixed message
	injReq := httptest.NewRequest(http.MethodPost, "/v1/external/sessions/p2p_7_9/messages",
		strings.NewReader(`{"artifact_id":"art_todo","user_id":"7","message":"Summarize today's urgent tasks"}`))
	injReq.Header.Set("Content-Type", "application/json")
	injReq.Header.Set("Authorization", "Bearer "+token)
	injReq.Header.Set("X-Internal-Secret", internalSecret)
	injRec := httptest.NewRecorder()
	mux.ServeHTTP(injRec, injReq)

	if injRec.Code != http.StatusOK {
		t.Fatalf("POST /v1/external/sessions/p2p_7_9/messages = %d (%s), want 200", injRec.Code, injRec.Body.String())
	}
	var injResp struct {
		MessageID string `json:"message_id"`
		SessionID string `json:"session_id"`
	}
	if err := json.NewDecoder(injRec.Body).Decode(&injResp); err != nil {
		t.Fatalf("decode inject response: %v", err)
	}
	if injResp.MessageID == "" || injResp.SessionID != "p2p_7_9" {
		t.Fatalf("unexpected inject response: %+v", injResp)
	}

	const wantText = "[Artifact: todo-app] Summarize today's urgent tasks"
	db.mu.Lock()
	if len(db.messages) != 1 || db.messages[0].TopicID != "p2p_7_9" || db.messages[0].FromUID != 7 || db.messages[0].Content != wantText {
		db.mu.Unlock()
		t.Fatalf("unexpected persisted messages: %+v", db.messages)
	}
	db.mu.Unlock()

	aliceMsg := readFanout(t, aliceClient.send, "alice")
	botMsg := readFanout(t, botClient.send, "xiaoba")
	for label, m := range map[string]ServerMessage{"alice": aliceMsg, "xiaoba": botMsg} {
		if m.Data.Topic != "p2p_7_9" || m.Data.From != "usr7" || m.Data.Content != wantText {
			t.Errorf("%s received topic=%q from=%q content=%v, want %q", label, m.Data.Topic, m.Data.From, m.Data.Content, wantText)
		}
	}

	// 2. POST /v1/external/sessions/inject matches catsco-artifacts chathub.HTTPClient directly
	hubReq := httptest.NewRequest(http.MethodPost, "/v1/external/sessions/inject",
		strings.NewReader(`{"artifact_id":"art_todo","user_id":"7","session_id":"p2p_7_9","message":"Check calendar"}`))
	hubReq.Header.Set("Content-Type", "application/json")
	hubReq.Header.Set("Authorization", "Bearer "+token)
	hubRec := httptest.NewRecorder()
	mux.ServeHTTP(hubRec, hubReq)
	if hubRec.Code != http.StatusOK {
		t.Fatalf("POST /v1/external/sessions/inject = %d (%s), want 200", hubRec.Code, hubRec.Body.String())
	}
	_ = readFanout(t, aliceClient.send, "alice-2")
	botMsg2 := readFanout(t, botClient.send, "xiaoba-2")
	if botMsg2.Data.Content != "[Artifact: todo-app] Check calendar" {
		t.Errorf("chathub inject content = %v", botMsg2.Data.Content)
	}

	// 3. Rejections: missing/tampered token, wrong secret, wrong topic, wrong user, wrong artifact, empty message
	badCases := []struct {
		name       string
		path       string
		authHeader string
		secretHdr  string
		body       string
		wantCode   int
	}{
		{"missing token", "/v1/external/sessions/p2p_7_9/messages", "", "", `{"message":"hi"}`, http.StatusUnauthorized},
		{"tampered token", "/v1/external/sessions/p2p_7_9/messages", "Bearer " + token + "tamper", "", `{"message":"hi"}`, http.StatusUnauthorized},
		{"wrong internal secret", "/v1/external/sessions/p2p_7_9/messages", "Bearer " + token, "wrong", `{"message":"hi"}`, http.StatusForbidden},
		{"wrong topic", "/v1/external/sessions/p2p_8_12/messages", "Bearer " + token, "", `{"message":"hi"}`, http.StatusForbidden},
		{"wrong user_id", "/v1/external/sessions/p2p_7_9/messages", "Bearer " + token, "", `{"user_id":"8","message":"hi"}`, http.StatusForbidden},
		{"wrong artifact_id", "/v1/external/sessions/p2p_7_9/messages", "Bearer " + token, "", `{"artifact_id":"art_other","message":"hi"}`, http.StatusForbidden},
		{"empty message", "/v1/external/sessions/p2p_7_9/messages", "Bearer " + token, "", `{"message":"   "}`, http.StatusBadRequest},
	}
	for _, tc := range badCases {
		r := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.body))
		r.Header.Set("Content-Type", "application/json")
		if tc.authHeader != "" {
			r.Header.Set("Authorization", tc.authHeader)
		}
		if tc.secretHdr != "" {
			r.Header.Set("X-Internal-Secret", tc.secretHdr)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != tc.wantCode {
			t.Errorf("%s: status = %d (%s), want %d", tc.name, w.Code, w.Body.String(), tc.wantCode)
		}
	}

	// 4. Disabled user is rejected even with previously minted grant_token
	db.mu.Lock()
	db.users[7].State = 1
	db.mu.Unlock()
	disabledReq := httptest.NewRequest(http.MethodPost, "/v1/external/sessions/p2p_7_9/messages",
		strings.NewReader(`{"message":"should fail"}`))
	disabledReq.Header.Set("Content-Type", "application/json")
	disabledReq.Header.Set("Authorization", "Bearer "+token)
	disabledRec := httptest.NewRecorder()
	mux.ServeHTTP(disabledRec, disabledReq)
	if disabledRec.Code != http.StatusForbidden {
		t.Errorf("disabled user = %d (%s), want 403", disabledRec.Code, disabledRec.Body.String())
	}

	db.mu.Lock()
	gotCount := len(db.messages)
	db.mu.Unlock()
	if gotCount != 2 {
		t.Errorf("rejected requests must not persist messages, total = %d want 2", gotCount)
	}
}

func TestArtifactV2ListAppsProxy(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-list-apps-jwt-secret")

	type capturedReq struct {
		Method string
		Path   string
		Query  string
		Auth   string
		Cookie string
	}
	var (
		mu             sync.Mutex
		captured       []capturedReq
		upstreamStatus = http.StatusOK
		upstreamBody   = `{
			"artifacts": [
				{"id":"art_own","slug":"my-todo","title":"My Todo","owner_id":"7","visibility":"private","url":"https://my-todo.app.catsco.fun"},
				{"id":"art_friend","slug":"bob-board","title":"Bob Board","owner_id":"8","visibility":"friends","url":"https://bob-board.app.catsco.fun"},
				{"id":"art_pub","slug":"pub-calc","title":"Public Calc","owner_id":"10","visibility":"public","url":"https://pub-calc.app.catsco.fun"}
			]
		}`
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		captured = append(captured, capturedReq{
			Method: r.Method,
			Path:   r.URL.Path,
			Query:  r.URL.RawQuery,
			Auth:   r.Header.Get("Authorization"),
			Cookie: r.Header.Get("Cookie"),
		})
		status := upstreamStatus
		body := upstreamBody
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:       upstream.URL,
		AppDomain:     "app.catsco.fun",
		HandoffSecret: "v2-handoff-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	// 1. Unauthenticated caller -> 401 and no upstream request
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, httptest.NewRequest(http.MethodGet, "/api/v1/artifact-v2/apps", nil))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated GET /api/v1/artifact-v2/apps = %d, want 401", unauthRec.Code)
	}
	mu.Lock()
	if len(captured) != 0 {
		mu.Unlock()
		t.Fatalf("unauthenticated request must not call upstream, got %d calls", len(captured))
	}
	mu.Unlock()

	// Ensure legacy CATSCO_ARTIFACT_IDENTITY_ENABLED is OFF so we prove V2 opt-in
	// issues catsco_artifact_id independently without toggling legacy enablement.
	prevIdentity := artifactIdentity
	ConfigureArtifactIdentity(ArtifactIdentityConfig{})
	defer func() { ConfigureArtifactIdentity(prevIdentity) }()

	// 2. Signed-in JWT caller receives all visible apps (own + friend + public) + app_domain,
	// gets catsco_artifact_id cookie issued for .catsco.cc, and forwards ONLY signed
	// catsco_artifact_id (never main-site JWT or unrelated cookies) to catsco-artifacts.
	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	jwtReq := httptest.NewRequest(http.MethodGet, "/api/v1/artifact-v2/apps?mine=false&visibility=public", nil)
	jwtReq.Host = "app.catsco.cc"
	jwtReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	jwtReq.AddCookie(&http.Cookie{Name: "main_session", Value: "do-not-forward"})
	jwtRec := httptest.NewRecorder()
	mux.ServeHTTP(jwtRec, jwtReq)
	if jwtRec.Code != http.StatusOK {
		t.Fatalf("JWT GET /api/v1/artifact-v2/apps = %d (%s), want 200", jwtRec.Code, jwtRec.Body.String())
	}
	if jwtRec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", jwtRec.Header().Get("Cache-Control"))
	}
	issuedCookies := jwtRec.Result().Cookies()
	if len(issuedCookies) != 1 || issuedCookies[0].Name != artifactIdentityCookieName {
		t.Fatalf("expected catsco_artifact_id Set-Cookie from HandleListApps even with legacy identity disabled, got %+v", issuedCookies)
	}
	if normalizeDomain(issuedCookies[0].Domain) != "catsco.cc" || !issuedCookies[0].HttpOnly || !issuedCookies[0].Secure || issuedCookies[0].SameSite != http.SameSiteLaxMode {
		t.Errorf("unexpected catsco_artifact_id cookie attributes: %+v", issuedCookies[0])
	}
	if uid, _, uname, ok := (ArtifactIdentityConfig{}).readCookie(identityRequest("app.catsco.cc", issuedCookies[0].Value)); !ok || uid != 7 || uname != "alice" {
		t.Errorf("issued cookie did not verify: uid=%d uname=%q ok=%v", uid, uname, ok)
	}
	var listResp struct {
		Apps      []map[string]any `json:"apps"`
		AppDomain string           `json:"app_domain"`
	}
	if err := json.NewDecoder(jwtRec.Body).Decode(&listResp); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if listResp.AppDomain != "app.catsco.fun" {
		t.Errorf("app_domain = %q, want app.catsco.fun", listResp.AppDomain)
	}
	if len(listResp.Apps) != 3 {
		t.Fatalf("apps count = %d, want 3 (%+v)", len(listResp.Apps), listResp.Apps)
	}
	if listResp.Apps[0]["id"] != "art_own" || listResp.Apps[1]["visibility"] != "friends" || listResp.Apps[2]["slug"] != "pub-calc" {
		t.Fatalf("unexpected apps payload: %+v", listResp.Apps)
	}

	mu.Lock()
	if len(captured) != 1 || captured[0].Path != "/v1/apps" {
		mu.Unlock()
		t.Fatalf("unexpected upstream request: %+v", captured)
	}
	if captured[0].Auth != "" {
		mu.Unlock()
		t.Fatalf("upstream must NEVER receive raw main-site Authorization header, got %q", captured[0].Auth)
	}
	if !strings.Contains(captured[0].Cookie, artifactIdentityCookieName+"=") || strings.Contains(captured[0].Cookie, "main_session") {
		mu.Unlock()
		t.Fatalf("upstream Cookie must contain ONLY %s, got %q", artifactIdentityCookieName, captured[0].Cookie)
	}
	if !strings.Contains(captured[0].Query, "visibility=public") {
		mu.Unlock()
		t.Fatalf("expected visibility query param forwarded, got %q", captured[0].Query)
	}
	mu.Unlock()

	// 2b. Insecure localhost mode issues host-only non-Secure cookie so local dev handoff works.
	localH := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:               upstream.URL,
		AppDomain:             "app.localhost",
		HandoffSecret:         "v2-handoff-secret",
		AllowInsecureRedirect: true,
	}, db, hub, NewConversationHandler(db, hub))
	localH.httpClient = upstream.Client()
	localMux := http.NewServeMux()
	localH.RegisterRoutes(localMux)
	localReq := httptest.NewRequest(http.MethodGet, "/api/v1/artifact-v2/apps", nil)
	localReq.Host = "localhost:6060"
	localReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	localRec := httptest.NewRecorder()
	localMux.ServeHTTP(localRec, localReq)
	if localRec.Code != http.StatusOK {
		t.Fatalf("local GET /api/v1/artifact-v2/apps = %d", localRec.Code)
	}
	localCookies := localRec.Result().Cookies()
	if len(localCookies) != 1 || localCookies[0].Name != artifactIdentityCookieName || localCookies[0].Domain != "" || localCookies[0].Secure {
		t.Fatalf("local dev cookie = %+v, want host-only non-Secure catsco_artifact_id", localCookies)
	}
	mu.Lock()
	captured = captured[:1] // keep index expectations below aligned
	mu.Unlock()

	// 3. Signed-in cookie caller forwards ONLY catsco_artifact_id cookie; null artifacts normalizes to []
	mu.Lock()
	upstreamBody = `{"artifacts":null}`
	mu.Unlock()
	aliceCookie := signedIdentityValue(7, time.Now().Add(time.Hour), "alice")
	cookieReq := httptest.NewRequest(http.MethodGet, "/api/v1/artifact-v2/apps", nil)
	cookieReq.Host = "app.catsco.cn"
	cookieReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	cookieReq.AddCookie(&http.Cookie{Name: "other_cookie", Value: "secret"})
	cookieRec := httptest.NewRecorder()
	mux.ServeHTTP(cookieRec, cookieReq)
	if cookieRec.Code != http.StatusOK {
		t.Fatalf("cookie GET /api/v1/artifact-v2/apps = %d (%s), want 200", cookieRec.Code, cookieRec.Body.String())
	}
	if !strings.Contains(cookieRec.Body.String(), `"apps":[]`) {
		t.Errorf("empty upstream list should serialize as apps:[], got %s", cookieRec.Body.String())
	}
	mu.Lock()
	if len(captured) != 2 || !strings.Contains(captured[1].Cookie, artifactIdentityCookieName+"=") || strings.Contains(captured[1].Cookie, "other_cookie") || captured[1].Auth != "" {
		mu.Unlock()
		t.Fatalf("cookie request must forward ONLY catsco_artifact_id cookie: %+v", captured)
	}
	mu.Unlock()

	// 4. Upstream 500 -> 502 Bad Gateway
	mu.Lock()
	upstreamStatus = http.StatusInternalServerError
	upstreamBody = `{"error":"boom"}`
	mu.Unlock()
	errReq := httptest.NewRequest(http.MethodGet, "/api/v1/artifact-v2/apps", nil)
	errReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	errRec := httptest.NewRecorder()
	mux.ServeHTTP(errRec, errReq)
	if errRec.Code != http.StatusBadGateway {
		t.Errorf("upstream 500 -> %d, want 502", errRec.Code)
	}
}

func TestArtifactV2SidebarDelivery(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-sidebar-jwt-secret")

	var (
		mu             sync.Mutex
		accessRequests []string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uid, _, _, ok := (ArtifactIdentityConfig{}).readCookie(r)
		if !ok || uid != 7 {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"allowed": false, "authenticated": false})
			return
		}
		mu.Lock()
		accessRequests = append(accessRequests, r.URL.Path)
		mu.Unlock()
		switch r.URL.Path {
		case "/v1/apps/art_todo/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":         true,
				"app_id":          "art_todo",
				"slug":            "todo-app",
				"title":           "Todo App",
				"visibility":      "private",
				"authenticated":   true,
				"visitor_user_id": "7",
			})
		case "/v1/apps/art_secret/access":
			writeJSON(w, http.StatusForbidden, map[string]any{
				"allowed":       false,
				"authenticated": true,
				"reason":        "private artifact",
			})
		default:
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	// Add Bob (human uid=8) to Alice's XiaoBa group (grp_50) so group fanout tests human non-leak.
	db.groupMembers[50] = append(db.groupMembers[50], &types.GroupMember{UserID: 8, Role: "member"})

	hub := NewHub(db, nil)
	msgHandler := NewMessageHandler(db, hub)

	aliceClient := &Client{hub: hub, uid: 7, accountType: types.AccountHuman, send: make(chan []byte, 32)}
	bobClient := &Client{hub: hub, uid: 8, accountType: types.AccountHuman, send: make(chan []byte, 32)}
	botClient := &Client{hub: hub, uid: 9, accountType: types.AccountBot, send: make(chan []byte, 32)}
	hub.mu.Lock()
	hub.clients[7] = map[*Client]struct{}{aliceClient: {}}
	hub.clients[8] = map[*Client]struct{}{bobClient: {}}
	hub.clients[9] = map[*Client]struct{}{botClient: {}}
	hub.mu.Unlock()

	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}

	readDelivery := func(t *testing.T, ch <-chan []byte, label string) ServerMessage {
		t.Helper()
		for {
			select {
			case raw := <-ch:
				var msg ServerMessage
				if err := json.Unmarshal(raw, &msg); err != nil {
					t.Fatalf("%s invalid json: %v (%s)", label, err, raw)
				}
				if msg.Data == nil {
					continue // skip ctrl acks
				}
				return msg
			default:
				t.Fatalf("%s missing data delivery", label)
				return ServerMessage{}
			}
		}
	}

	sendHTTP := func(t *testing.T, topic, clientMsgID string, meta map[string]interface{}) *httptest.ResponseRecorder {
		t.Helper()
		body, _ := json.Marshal(SendMessageRequest{
			TopicID:     topic,
			ClientMsgID: clientMsgID,
			Type:        "text",
			Content:     json.RawMessage(`"help me update this app"`),
			Metadata:    meta,
		})
		req := httptest.NewRequest(http.MethodPost, "/api/messages/send", strings.NewReader(string(body)))
		req.Header.Set("Authorization", "Bearer "+aliceJWT)
		rec := httptest.NewRecorder()
		JWTAuthMiddlewareWithDB(db)(msgHandler.HandleSendMessage)(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /api/messages/send (%s) = %d (%s)", clientMsgID, rec.Code, rec.Body.String())
		}
		return rec
	}

	baseMeta := map[string]interface{}{
		"artifact_v2_id":          "art_todo",
		artifactSidebarContextKey: map[string]string{"id": "forged", "title": "forged"},
		"custom_note":             "keep",
	}

	// 1. When V2 resolver is NOT attached (CATSCO_ARTIFACT_V2_URL unset), artifact_v2_id is still scrubbed everywhere.
	recDisabled := sendHTTP(t, "p2p_7_9", "v2-disabled", baseMeta)
	if strings.Contains(recDisabled.Body.String(), "artifact_v2_id") || strings.Contains(recDisabled.Body.String(), "artifact_sidebar") {
		t.Fatalf("HTTP response leaked artifact context when disabled: %s", recDisabled.Body.String())
	}
	if !strings.Contains(recDisabled.Body.String(), `"custom_note":"keep"`) {
		t.Fatalf("HTTP response dropped unrelated metadata: %s", recDisabled.Body.String())
	}
	botDisabled := readDelivery(t, botClient.send, "bot-disabled")
	_ = readDelivery(t, aliceClient.send, "alice-disabled")
	if _, found := botDisabled.Data.Metadata[artifactSidebarContextKey]; found {
		t.Fatalf("bot must not receive artifact_sidebar when V2 is disabled: %+v", botDisabled.Data.Metadata)
	}
	if _, found := botDisabled.Data.Metadata["artifact_v2_id"]; found {
		t.Fatalf("bot must never receive raw artifact_v2_id: %+v", botDisabled.Data.Metadata)
	}

	// 2. Attach V2 sidebar resolver.
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:       upstream.URL,
		AppDomain:     "app.catsco.fun",
		HandoffSecret: "v2-handoff-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()
	hub.SetArtifactV2SidebarResolver(h)

	assertSidebar := func(t *testing.T, msg ServerMessage, label string, wantID, wantTitle string) {
		t.Helper()
		if _, rawFound := msg.Data.Metadata["artifact_v2_id"]; rawFound {
			t.Fatalf("%s leaked raw artifact_v2_id: %+v", label, msg.Data.Metadata)
		}
		sidebar, found := msg.Data.Metadata[artifactSidebarContextKey].(map[string]interface{})
		if wantID == "" {
			if found {
				t.Fatalf("%s must not receive artifact_sidebar, got %+v", label, sidebar)
			}
			return
		}
		if !found || sidebar["id"] != wantID || sidebar["title"] != wantTitle {
			t.Fatalf("%s artifact_sidebar = %+v (found=%v), want id=%q title=%q", label, sidebar, found, wantID, wantTitle)
		}
	}

	// 2a. HTTP POST /api/messages/send -> XiaoBa gets artifact_sidebar, Alice gets none, HTTP response strips both.
	recHTTP := sendHTTP(t, "p2p_7_9", "v2-http-ok", baseMeta)
	if strings.Contains(recHTTP.Body.String(), "artifact_v2_id") || strings.Contains(recHTTP.Body.String(), "artifact_sidebar") || strings.Contains(recHTTP.Body.String(), "forged") {
		t.Fatalf("HTTP response leaked artifact context: %s", recHTTP.Body.String())
	}
	assertSidebar(t, readDelivery(t, botClient.send, "bot-http"), "bot-http", "art_todo", "Todo App")
	assertSidebar(t, readDelivery(t, aliceClient.send, "alice-http"), "alice-http", "", "")

	// 2b. WS P2P pub -> XiaoBa gets artifact_sidebar.
	hub.handlePub(aliceClient, &MsgClientPub{
		ID:          "ws-p2p-1",
		ClientMsgID: "ws-p2p-1",
		Topic:       "p2p_7_9",
		Type:        "text",
		Content:     json.RawMessage(`"ws p2p follow up"`),
		Metadata:    baseMeta,
	})
	assertSidebar(t, readDelivery(t, botClient.send, "bot-ws-p2p"), "bot-ws-p2p", "art_todo", "Todo App")
	// Drain any ctrl messages on aliceClient.
	for len(aliceClient.send) > 0 {
		<-aliceClient.send
	}

	// 2c. WS Group pub -> XiaoBa gets artifact_sidebar; human member Bob does NOT.
	hub.handlePub(aliceClient, &MsgClientPub{
		ID:          "ws-grp-1",
		ClientMsgID: "ws-grp-1",
		Topic:       "grp_50",
		Type:        "text",
		Content:     json.RawMessage(`"@XiaoBa check the right sidebar"`),
		Metadata:    baseMeta,
	})
	assertSidebar(t, readDelivery(t, botClient.send, "bot-ws-group"), "bot-ws-group", "art_todo", "Todo App")
	assertSidebar(t, readDelivery(t, bobClient.send, "bob-ws-group"), "bob-ws-group", "", "")
	for len(aliceClient.send) > 0 {
		<-aliceClient.send
	}

	// 2d. Denied (403) and missing (404) V2 artifacts must NOT attach artifact_sidebar.
	sendHTTP(t, "p2p_7_9", "v2-denied", map[string]interface{}{"artifact_v2_id": "art_secret"})
	assertSidebar(t, readDelivery(t, botClient.send, "bot-denied"), "bot-denied", "", "")
	_ = readDelivery(t, aliceClient.send, "alice-denied")

	sendHTTP(t, "p2p_7_9", "v2-missing", map[string]interface{}{"artifact_v2_id": "art_missing"})
	assertSidebar(t, readDelivery(t, botClient.send, "bot-missing"), "bot-missing", "", "")
	_ = readDelivery(t, aliceClient.send, "alice-missing")

	// 3. Durable message history must NEVER persist artifact_v2_id or artifact_sidebar.
	db.mu.Lock()
	defer db.mu.Unlock()
	if len(db.messages) < 5 {
		t.Fatalf("expected at least 5 durable messages, got %d", len(db.messages))
	}
	for _, m := range db.messages {
		if _, ok := m.Metadata["artifact_v2_id"]; ok {
			t.Errorf("durable message %d persisted artifact_v2_id", m.ID)
		}
		if _, ok := m.Metadata[artifactSidebarContextKey]; ok {
			t.Errorf("durable message %d persisted artifact_sidebar", m.ID)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if len(accessRequests) < 5 {
		t.Errorf("expected upstream access checks, got %v", accessRequests)
	}
}

func TestArtifactV2SidebarPrivateBotOwnerIsolation(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-sidebar-isolation-jwt-secret")

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uid, _, _, ok := readArtifactIdentityCookie(r)
		if !ok || uid != 7 {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"allowed": false, "authenticated": false})
			return
		}
		switch r.URL.Path {
		case "/v1/apps/art_alice_private/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":         true,
				"app_id":          "art_alice_private",
				"slug":            "alice-diary",
				"title":           "Alice Private Diary",
				"visibility":      "private",
				"is_owner":        true,
				"authenticated":   true,
				"visitor_user_id": "7",
			})
		case "/v1/apps/art_alice_friends/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":         true,
				"app_id":          "art_alice_friends",
				"slug":            "alice-board",
				"title":           "Alice Friends Board",
				"visibility":      "friends",
				"is_owner":        true,
				"authenticated":   true,
				"visitor_user_id": "7",
			})
		case "/v1/apps/art_alice_public/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":         true,
				"app_id":          "art_alice_public",
				"slug":            "alice-calc",
				"title":           "Alice Public Calc",
				"visibility":      "public",
				"is_owner":        true,
				"authenticated":   true,
				"visitor_user_id": "7",
			})
		default:
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	// Add Alice (uid=7) to Bob's group (grp_51) whose sole Bot is BobBot (uid=12, owner=8).
	db.groupMembers[51] = append(db.groupMembers[51], &types.GroupMember{UserID: 7, Role: "member"})

	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:       upstream.URL,
		AppDomain:     "app.catsco.fun",
		HandoffSecret: "v2-handoff-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()
	hub.SetArtifactV2SidebarResolver(h)

	aliceClient := &Client{hub: hub, uid: 7, accountType: types.AccountHuman, send: make(chan []byte, 32)}
	bobClient := &Client{hub: hub, uid: 8, accountType: types.AccountHuman, send: make(chan []byte, 32)}
	aliceBotClient := &Client{hub: hub, uid: 9, accountType: types.AccountBot, send: make(chan []byte, 32)}
	bobBotClient := &Client{hub: hub, uid: 12, accountType: types.AccountBot, send: make(chan []byte, 32)}
	hub.mu.Lock()
	hub.clients[7] = map[*Client]struct{}{aliceClient: {}}
	hub.clients[8] = map[*Client]struct{}{bobClient: {}}
	hub.clients[9] = map[*Client]struct{}{aliceBotClient: {}}
	hub.clients[12] = map[*Client]struct{}{bobBotClient: {}}
	hub.mu.Unlock()

	readBotDelivery := func(t *testing.T, ch <-chan []byte, label string) ServerMessage {
		t.Helper()
		for {
			select {
			case raw := <-ch:
				var msg ServerMessage
				if err := json.Unmarshal(raw, &msg); err != nil {
					t.Fatalf("%s invalid json: %v", label, err)
				}
				if msg.Data == nil {
					continue
				}
				return msg
			default:
				t.Fatalf("%s missing delivery", label)
				return ServerMessage{}
			}
		}
	}
	drain := func(ch <-chan []byte) {
		for len(ch) > 0 {
			<-ch
		}
	}

	// 1. Alice's private V2 Artifact MUST NOT leak {id, title} to Bob's Bot (owner=8 != 7).
	hub.handlePub(aliceClient, &MsgClientPub{
		ID:          "priv-foreign-bot",
		ClientMsgID: "priv-foreign-bot",
		Topic:       "grp_51",
		Type:        "text",
		Content:     json.RawMessage(`"@BobBot help"`),
		Metadata:    map[string]interface{}{"artifact_v2_id": "art_alice_private"},
	})
	bobBotPrivate := readBotDelivery(t, bobBotClient.send, "bobBot-private")
	if sidebar, found := bobBotPrivate.Data.Metadata[artifactSidebarContextKey]; found {
		t.Fatalf("private V2 Artifact leaked to foreign owner's Bot: %+v", sidebar)
	}
	drain(aliceClient.send)
	drain(bobClient.send)

	// 2. Alice's private V2 Artifact IS delivered to Alice's own Bot (XiaoBa, owner=7).
	hub.handlePub(aliceClient, &MsgClientPub{
		ID:          "priv-own-bot",
		ClientMsgID: "priv-own-bot",
		Topic:       "p2p_7_9",
		Type:        "text",
		Content:     json.RawMessage(`"update my diary"`),
		Metadata:    map[string]interface{}{"artifact_v2_id": "art_alice_private"},
	})
	aliceBotPrivate := readBotDelivery(t, aliceBotClient.send, "aliceBot-private")
	if sidebar, ok := aliceBotPrivate.Data.Metadata[artifactSidebarContextKey].(map[string]interface{}); !ok || sidebar["id"] != "art_alice_private" || sidebar["title"] != "Alice Private Diary" {
		t.Fatalf("own Bot missing private V2 Artifact sidebar: %+v", aliceBotPrivate.Data.Metadata)
	}
	drain(aliceClient.send)

	// 3. Alice's friends V2 Artifact IS delivered to Bob's Bot in grp_51.
	hub.handlePub(aliceClient, &MsgClientPub{
		ID:          "friends-foreign-bot",
		ClientMsgID: "friends-foreign-bot",
		Topic:       "grp_51",
		Type:        "text",
		Content:     json.RawMessage(`"@BobBot check shared board"`),
		Metadata:    map[string]interface{}{"artifact_v2_id": "art_alice_friends"},
	})
	bobBotFriends := readBotDelivery(t, bobBotClient.send, "bobBot-friends")
	if sidebar, ok := bobBotFriends.Data.Metadata[artifactSidebarContextKey].(map[string]interface{}); !ok || sidebar["id"] != "art_alice_friends" || sidebar["title"] != "Alice Friends Board" {
		t.Fatalf("foreign Bot should receive friends V2 Artifact sidebar: %+v", bobBotFriends.Data.Metadata)
	}
	drain(aliceClient.send)
	drain(bobClient.send)

	// 4. Alice's public V2 Artifact IS delivered to Bob's Bot in grp_51.
	hub.handlePub(aliceClient, &MsgClientPub{
		ID:          "public-foreign-bot",
		ClientMsgID: "public-foreign-bot",
		Topic:       "grp_51",
		Type:        "text",
		Content:     json.RawMessage(`"@BobBot check public calc"`),
		Metadata:    map[string]interface{}{"artifact_v2_id": "art_alice_public"},
	})
	bobBotPublic := readBotDelivery(t, bobBotClient.send, "bobBot-public")
	if sidebar, ok := bobBotPublic.Data.Metadata[artifactSidebarContextKey].(map[string]interface{}); !ok || sidebar["id"] != "art_alice_public" || sidebar["title"] != "Alice Public Calc" {
		t.Fatalf("foreign Bot should receive public V2 Artifact sidebar: %+v", bobBotPublic.Data.Metadata)
	}
	drain(aliceClient.send)
	drain(bobClient.send)
}

func TestArtifactV2GrantProxyAuthAndValidation(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-grant-proxy-auth-secret")

	var (
		mu            sync.Mutex
		upstreamCalls int
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		upstreamCalls++
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:     upstream.URL,
		AppDomain:   "app.catsco.fun",
		GrantSecret: "v2-grant-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken alice: %v", err)
	}
	botJWT, err := GenerateToken(9, "xiaoba", "xiaoba@example.com")
	if err != nil {
		t.Fatalf("GenerateToken bot: %v", err)
	}
	disabledJWT, err := GenerateToken(11, "disabled_user", "disabled@example.com")
	if err != nil {
		t.Fatalf("GenerateToken disabled: %v", err)
	}
	aliceCookie := signedIdentityValue(7, time.Now().Add(time.Hour), "alice")

	endpoints := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/v1/artifact-v2/apps/art_todo/grant-context", ""},
		{http.MethodPut, "/api/v1/artifact-v2/apps/art_todo/grant", `{"topic_id":"p2p_7_9"}`},
		{http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/grt_1", `{"status":"paused"}`},
		{http.MethodDelete, "/api/v1/artifact-v2/apps/art_todo/grant/grt_1", ""},
	}

	for _, ep := range endpoints {
		// 1. Missing credentials -> 401
		req := httptest.NewRequest(ep.method, ep.path, strings.NewReader(ep.body))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s (no auth) = %d, want 401", ep.method, ep.path, rec.Code)
		}

		// 2. Cookie-only (no Bearer JWT) -> 401 (JSON APIs must enforce Bearer JWT)
		req = httptest.NewRequest(ep.method, ep.path, strings.NewReader(ep.body))
		req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s (cookie-only) = %d, want 401", ep.method, ep.path, rec.Code)
		}

		// 3. Invalid Bearer JWT -> 401
		req = httptest.NewRequest(ep.method, ep.path, strings.NewReader(ep.body))
		req.Header.Set("Authorization", "Bearer not-a-jwt")
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s (invalid jwt) = %d, want 401", ep.method, ep.path, rec.Code)
		}

		// 4. Bot JWT -> 403
		req = httptest.NewRequest(ep.method, ep.path, strings.NewReader(ep.body))
		req.Header.Set("Authorization", "Bearer "+botJWT)
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s %s (bot jwt) = %d, want 403", ep.method, ep.path, rec.Code)
		}

		// 5. Disabled human user -> 403
		req = httptest.NewRequest(ep.method, ep.path, strings.NewReader(ep.body))
		req.Header.Set("Authorization", "Bearer "+disabledJWT)
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s %s (disabled jwt) = %d, want 403", ep.method, ep.path, rec.Code)
		}
	}

	// 6. Path traversal / unsafe path segments -> 400
	badPaths := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/v1/artifact-v2/apps/%2e%2e/grant-context", ""},
		{http.MethodGet, "/api/v1/artifact-v2/apps/art%2f1/grant-context", ""},
		{http.MethodPut, "/api/v1/artifact-v2/apps/%2e%2e/grant", `{"topic_id":"p2p_7_9"}`},
		{http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/%2e%2e", `{"status":"paused"}`},
		{http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/grt%2f1", `{"status":"paused"}`},
		{http.MethodDelete, "/api/v1/artifact-v2/apps/art_todo/grant/%2e%2e", ""},
		{http.MethodDelete, "/api/v1/artifact-v2/apps/%2e/grant/grt_1", ""},
	}
	for _, tc := range badPaths {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer "+aliceJWT)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s %s = %d (%s), want 400", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	mu.Lock()
	calls := upstreamCalls
	mu.Unlock()
	if calls != 0 {
		t.Fatalf("rejected auth/validation requests must not hit upstream, got %d calls", calls)
	}
}

func TestArtifactV2GrantContextProxy(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-grant-context-secret")

	type capturedUp struct {
		Method string
		Path   string
		Auth   string
		Cookie string
	}
	var (
		mu       sync.Mutex
		captured []capturedUp
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		captured = append(captured, capturedUp{
			Method: r.Method,
			Path:   r.URL.Path,
			Auth:   r.Header.Get("Authorization"),
			Cookie: r.Header.Get("Cookie"),
		})
		mu.Unlock()

		uid, _, _, ok := readArtifactIdentityCookie(r)
		if !ok || uid <= 0 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}

		switch r.URL.Path {
		case "/v1/apps/todo-app/access", "/v1/apps/art_todo/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":       true,
				"app_id":        "art_todo",
				"slug":          "todo-app",
				"title":         "Todo App",
				"visibility":    "private",
				"authenticated": true,
				"session_injection": map[string]any{
					"enabled":      true,
					"default_mode": "follow_active",
					"reason":       "Send task reminders to your chat",
				},
			})
		case "/v1/apps/art_todo/grants":
			writeJSON(w, http.StatusOK, map[string]any{
				"grants": []map[string]any{
					{
						"id":                "grt_alice_1",
						"artifact_id":       "art_todo",
						"user_id":           "7",
						"target_session_id": "p2p_7_9",
						"harness_label":     "XiaoBa",
						"mode":              "follow_active",
						"status":            "active",
					},
				},
			})
		case "/v1/apps/art_static/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":       true,
				"app_id":        "art_static",
				"slug":          "static-viewer",
				"title":         "Static Viewer",
				"visibility":    "public",
				"authenticated": true,
			})
		case "/v1/apps/art_static/grants":
			writeJSON(w, http.StatusOK, map[string]any{"grants": []any{}})
		case "/v1/apps/art_denied/access":
			writeJSON(w, http.StatusForbidden, map[string]any{"allowed": false, "reason": "private"})
		case "/v1/apps/art_disallowed/access":
			writeJSON(w, http.StatusOK, map[string]any{"allowed": false, "reason": "not allowed"})
		default:
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:     upstream.URL,
		AppDomain:   "app.catsco.fun",
		GrantSecret: "v2-grant-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken alice: %v", err)
	}
	charlieJWT, err := GenerateToken(10, "charlie", "charlie@example.com")
	if err != nil {
		t.Fatalf("GenerateToken charlie: %v", err)
	}

	// 1. Slug lookup returns session_injection + current grant + Alice's eligible Bot sessions only
	req := httptest.NewRequest(http.MethodGet, "/api/v1/artifact-v2/apps/todo-app/grant-context", nil)
	req.Header.Set("Authorization", "Bearer "+aliceJWT)
	req.AddCookie(&http.Cookie{Name: "main_session", Value: "must-not-forward"})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET grant-context = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", rec.Header().Get("Cache-Control"))
	}

	var ctxResp struct {
		SessionInjection *struct {
			Enabled     bool   `json:"enabled"`
			DefaultMode string `json:"default_mode"`
			Reason      string `json:"reason"`
		} `json:"session_injection"`
		Grant *struct {
			ID              string `json:"id"`
			ArtifactID      string `json:"artifact_id"`
			UserID          string `json:"user_id"`
			TargetSessionID string `json:"target_session_id"`
			HarnessLabel    string `json:"harness_label"`
			Mode            string `json:"mode"`
			Status          string `json:"status"`
		} `json:"grant"`
		Sessions []struct {
			TopicID string `json:"topic_id"`
			Name    string `json:"name"`
			IsGroup bool   `json:"is_group"`
		} `json:"sessions"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&ctxResp); err != nil {
		t.Fatalf("decode grant-context: %v", err)
	}
	if ctxResp.SessionInjection == nil || !ctxResp.SessionInjection.Enabled ||
		ctxResp.SessionInjection.DefaultMode != "follow_active" ||
		ctxResp.SessionInjection.Reason != "Send task reminders to your chat" {
		t.Fatalf("unexpected session_injection: %+v", ctxResp.SessionInjection)
	}
	if ctxResp.Grant == nil || ctxResp.Grant.ID != "grt_alice_1" ||
		ctxResp.Grant.TargetSessionID != "p2p_7_9" ||
		ctxResp.Grant.Mode != "follow_active" ||
		ctxResp.Grant.Status != "active" {
		t.Fatalf("unexpected grant: %+v", ctxResp.Grant)
	}

	gotTopics := map[string]bool{}
	for _, s := range ctxResp.Sessions {
		gotTopics[s.TopicID] = true
		if s.TopicID == "p2p_7_9" && (s.Name != "XiaoBa" || s.IsGroup) {
			t.Errorf("unexpected p2p_7_9 session entry: %+v", s)
		}
		if s.TopicID == "grp_50" && (s.Name != "Alice XiaoBa Group" || !s.IsGroup) {
			t.Errorf("unexpected grp_50 session entry: %+v", s)
		}
	}
	if !gotTopics["p2p_7_9"] || !gotTopics["grp_50"] || len(ctxResp.Sessions) != 2 {
		t.Fatalf("unexpected sessions list: %+v", ctxResp.Sessions)
	}

	// Verify upstream requests forwarded ONLY catsco_artifact_id cookie and resolved canonical art_todo for /grants
	mu.Lock()
	if len(captured) != 2 {
		mu.Unlock()
		t.Fatalf("upstream calls = %d, want 2 (%+v)", len(captured), captured)
	}
	if captured[0].Path != "/v1/apps/todo-app/access" || captured[1].Path != "/v1/apps/art_todo/grants" {
		mu.Unlock()
		t.Fatalf("unexpected upstream paths: %+v", captured)
	}
	for i, c := range captured {
		if c.Auth != "" {
			mu.Unlock()
			t.Fatalf("upstream[%d] leaked Authorization header: %q", i, c.Auth)
		}
		if !strings.Contains(c.Cookie, artifactIdentityCookieName+"=") || strings.Contains(c.Cookie, "main_session") {
			mu.Unlock()
			t.Fatalf("upstream[%d] Cookie must contain ONLY %s, got %q", i, artifactIdentityCookieName, c.Cookie)
		}
	}
	mu.Unlock()

	// 2. Display-only artifact + user with no eligible Bot conversations -> null session_injection, null grant, sessions:[]
	staticReq := httptest.NewRequest(http.MethodGet, "/api/v1/artifact-v2/apps/art_static/grant-context", nil)
	staticReq.Header.Set("Authorization", "Bearer "+charlieJWT)
	staticRec := httptest.NewRecorder()
	mux.ServeHTTP(staticRec, staticReq)
	if staticRec.Code != http.StatusOK {
		t.Fatalf("static grant-context = %d (%s), want 200", staticRec.Code, staticRec.Body.String())
	}
	rawStatic := staticRec.Body.String()
	for _, want := range []string{`"session_injection":null`, `"grant":null`, `"sessions":[]`} {
		if !strings.Contains(rawStatic, want) {
			t.Errorf("static grant-context missing %s in %s", want, rawStatic)
		}
	}

	// 3. Upstream 403 / allowed:false / 404 propagate cleanly
	for _, tc := range []struct {
		ref      string
		wantCode int
	}{
		{"art_denied", http.StatusForbidden},
		{"art_disallowed", http.StatusForbidden},
		{"art_missing", http.StatusNotFound},
	} {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/artifact-v2/apps/"+tc.ref+"/grant-context", nil)
		r.Header.Set("Authorization", "Bearer "+aliceJWT)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != tc.wantCode {
			t.Errorf("GET grant-context %s = %d (%s), want %d", tc.ref, w.Code, w.Body.String(), tc.wantCode)
		}
	}
}

func TestArtifactV2GrantPutProxy(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-grant-put-secret")

	type capturedPost struct {
		Path   string
		Auth   string
		Cookie string
		Body   struct {
			GrantToken         string `json:"grant_token"`
			UserID             string `json:"user_id"`
			TargetSessionID    string `json:"target_session_id"`
			HarnessLabel       string `json:"harness_label"`
			Mode               string `json:"mode"`
			AllowCreateSession *bool  `json:"allow_create_session"`
			Status             string `json:"status"`
		}
	}
	var (
		mu       sync.Mutex
		allPaths []string
		posts    []capturedPost
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		allPaths = append(allPaths, r.Method+" "+r.URL.Path)
		mu.Unlock()

		if r.Header.Get("Authorization") != "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if uid, _, _, ok := readArtifactIdentityCookie(r); !ok || uid != 7 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}

		switch {
		case r.Method == http.MethodGet && (r.URL.Path == "/v1/apps/todo-app" || r.URL.Path == "/v1/apps/art_todo"):
			writeJSON(w, http.StatusOK, map[string]any{
				"id":    "art_todo",
				"slug":  "todo-app",
				"title": "Todo App",
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/apps/art_forbidden":
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "access_denied"})
		case r.Method == http.MethodGet:
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "not_found"})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/apps/art_todo/grants":
			var rec capturedPost
			rec.Path = r.URL.Path
			rec.Auth = r.Header.Get("Authorization")
			rec.Cookie = r.Header.Get("Cookie")
			if err := json.NewDecoder(r.Body).Decode(&rec.Body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			mu.Lock()
			posts = append(posts, rec)
			mu.Unlock()
			writeJSON(w, http.StatusCreated, map[string]any{
				"id":                "grt_put_1",
				"artifact_id":       "art_todo",
				"user_id":           rec.Body.UserID,
				"target_session_id": rec.Body.TargetSessionID,
				"harness_label":     rec.Body.HarnessLabel,
				"mode":              rec.Body.Mode,
				"status":            rec.Body.Status,
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:     upstream.URL,
		AppDomain:   "app.catsco.fun",
		GrantSecret: "v2-grant-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken alice: %v", err)
	}

	doPut := func(appRef, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, "/api/v1/artifact-v2/apps/"+appRef+"/grant", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+aliceJWT)
		req.AddCookie(&http.Cookie{Name: "main_session", Value: "do-not-forward"})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	// 1. Validation & cross-user topic rejections must NOT call upstream
	for _, tc := range []struct {
		name     string
		body     string
		wantCode int
	}{
		{"invalid json", `{bad`, http.StatusBadRequest},
		{"missing topic_id", `{"mode":"follow_active"}`, http.StatusBadRequest},
		{"invalid mode", `{"topic_id":"p2p_7_9","mode":"auto"}`, http.StatusBadRequest},
		{"bob bot p2p", `{"topic_id":"p2p_8_12"}`, http.StatusForbidden},
		{"bob private group", `{"topic_id":"grp_51"}`, http.StatusForbidden},
		{"human only p2p", `{"topic_id":"p2p_7_8"}`, http.StatusForbidden},
	} {
		rec := doPut("todo-app", tc.body)
		if rec.Code != tc.wantCode {
			t.Errorf("%s: status = %d (%s), want %d", tc.name, rec.Code, rec.Body.String(), tc.wantCode)
		}
	}
	mu.Lock()
	if len(allPaths) != 0 {
		mu.Unlock()
		t.Fatalf("rejected PUTs must not hit upstream, got %v", allPaths)
	}
	mu.Unlock()

	// 2. Valid PUT with slug ref and explicit mode=follow_active
	okRec := doPut("todo-app", `{"topic_id":"p2p_7_9","mode":"follow_active"}`)
	if okRec.Code != http.StatusOK {
		t.Fatalf("PUT grant follow_active = %d (%s), want 200", okRec.Code, okRec.Body.String())
	}
	if okRec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", okRec.Header().Get("Cache-Control"))
	}
	var putResp struct {
		Grant struct {
			ID              string `json:"id"`
			ArtifactID      string `json:"artifact_id"`
			TargetSessionID string `json:"target_session_id"`
			HarnessLabel    string `json:"harness_label"`
			Mode            string `json:"mode"`
			Status          string `json:"status"`
		} `json:"grant"`
	}
	if err := json.NewDecoder(okRec.Body).Decode(&putResp); err != nil {
		t.Fatalf("decode PUT grant response: %v", err)
	}
	if putResp.Grant.ID != "grt_put_1" || putResp.Grant.ArtifactID != "art_todo" ||
		putResp.Grant.TargetSessionID != "p2p_7_9" || putResp.Grant.HarnessLabel != "XiaoBa" ||
		putResp.Grant.Mode != "follow_active" || putResp.Grant.Status != "active" {
		t.Fatalf("unexpected PUT grant response: %+v", putResp)
	}

	mu.Lock()
	if len(posts) != 1 {
		mu.Unlock()
		t.Fatalf("upstream POST count = %d, want 1", len(posts))
	}
	p1 := posts[0]
	mu.Unlock()
	if p1.Path != "/v1/apps/art_todo/grants" || p1.Auth != "" ||
		!strings.Contains(p1.Cookie, artifactIdentityCookieName+"=") ||
		strings.Contains(p1.Cookie, "main_session") {
		t.Fatalf("unexpected upstream request headers/path: %+v", p1)
	}
	if p1.Body.UserID != "7" || p1.Body.TargetSessionID != "p2p_7_9" || p1.Body.HarnessLabel != "XiaoBa" ||
		p1.Body.Mode != "follow_active" || p1.Body.Status != "active" ||
		p1.Body.AllowCreateSession == nil || *p1.Body.AllowCreateSession != false || p1.Body.GrantToken == "" {
		t.Fatalf("unexpected upstream POST body: %+v", p1.Body)
	}

	// Prove the minted grant_token works end-to-end with /v1/external/sessions/inject
	injReq := httptest.NewRequest(http.MethodPost, "/v1/external/sessions/inject",
		strings.NewReader(`{"artifact_id":"art_todo","user_id":"7","session_id":"p2p_7_9","message":"Hello from PUT grant"}`))
	injReq.Header.Set("Content-Type", "application/json")
	injReq.Header.Set("Authorization", "Bearer "+p1.Body.GrantToken)
	injRec := httptest.NewRecorder()
	mux.ServeHTTP(injRec, injReq)
	if injRec.Code != http.StatusOK {
		t.Fatalf("inject with PUT grant_token = %d (%s), want 200", injRec.Code, injRec.Body.String())
	}

	// 3. Valid PUT with omitted mode defaults to pinned_session and resolves group display name
	pinRec := doPut("art_todo", `{"topic_id":"grp_50"}`)
	if pinRec.Code != http.StatusOK {
		t.Fatalf("PUT grant default mode = %d (%s), want 200", pinRec.Code, pinRec.Body.String())
	}
	mu.Lock()
	if len(posts) != 2 {
		mu.Unlock()
		t.Fatalf("upstream POST count = %d, want 2", len(posts))
	}
	p2 := posts[1]
	mu.Unlock()
	if p2.Body.Mode != "pinned_session" || p2.Body.HarnessLabel != "Alice XiaoBa Group" || p2.Body.TargetSessionID != "grp_50" {
		t.Fatalf("unexpected default-mode upstream POST body: %+v", p2.Body)
	}

	// 4. Upstream 403 / 404 on artifact resolution propagate cleanly without POST /grants
	if rec := doPut("art_forbidden", `{"topic_id":"p2p_7_9"}`); rec.Code != http.StatusForbidden {
		t.Errorf("forbidden artifact PUT = %d, want 403", rec.Code)
	}
	if rec := doPut("art_missing", `{"topic_id":"p2p_7_9"}`); rec.Code != http.StatusNotFound {
		t.Errorf("missing artifact PUT = %d, want 404", rec.Code)
	}
	mu.Lock()
	finalPostCount := len(posts)
	mu.Unlock()
	if finalPostCount != 2 {
		t.Fatalf("failed artifact lookups must not POST /grants, count = %d want 2", finalPostCount)
	}
}

func TestArtifactV2GrantPatchAndDeleteProxy(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-grant-patch-delete-secret")

	type capturedReq struct {
		Method string
		Path   string
		Auth   string
		Cookie string
		Body   map[string]any
	}
	var (
		mu       sync.Mutex
		captured []capturedReq
		curGrant = map[string]any{
			"id":                "grt_1",
			"artifact_id":       "art_todo",
			"user_id":           "7",
			"target_session_id": "p2p_7_9",
			"harness_label":     "XiaoBa",
			"mode":              "pinned_session",
			"status":            "active",
		}
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var bodyMap map[string]any
		if r.Body != nil {
			_ = json.NewDecoder(r.Body).Decode(&bodyMap)
		}
		mu.Lock()
		captured = append(captured, capturedReq{
			Method: r.Method,
			Path:   r.URL.Path,
			Auth:   r.Header.Get("Authorization"),
			Cookie: r.Header.Get("Cookie"),
			Body:   bodyMap,
		})
		mu.Unlock()

		if r.Header.Get("Authorization") != "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if uid, _, _, ok := readArtifactIdentityCookie(r); !ok || uid != 7 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}

		switch r.Method + " " + r.URL.Path {
		case "PATCH /v1/apps/art_todo/grants/grt_1":
			mu.Lock()
			if s, ok := bodyMap["status"].(string); ok && s != "" {
				curGrant["status"] = s
			}
			if m, ok := bodyMap["mode"].(string); ok && m != "" {
				curGrant["mode"] = m
			}
			out := map[string]any{}
			for k, v := range curGrant {
				out[k] = v
			}
			mu.Unlock()
			writeJSON(w, http.StatusOK, out)
		case "PATCH /v1/apps/art_todo/grants/grt_forbidden", "DELETE /v1/apps/art_todo/grants/grt_forbidden":
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		case "PATCH /v1/apps/art_todo/grants/grt_missing", "DELETE /v1/apps/art_todo/grants/grt_missing":
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "not_found"})
		case "DELETE /v1/apps/art_todo/grants/grt_1":
			w.WriteHeader(http.StatusNoContent)
		case "DELETE /v1/apps/art_todo/grants/grt_ok200":
			writeJSON(w, http.StatusOK, map[string]any{"revoked": true})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:     upstream.URL,
		AppDomain:   "app.catsco.fun",
		GrantSecret: "v2-grant-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken alice: %v", err)
	}

	doReq := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		req.Header.Set("Authorization", "Bearer "+aliceJWT)
		req.AddCookie(&http.Cookie{Name: "main_session", Value: "do-not-forward"})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	// 1. PATCH validation rejects bad payloads without calling upstream
	for _, tc := range []struct {
		name string
		body string
	}{
		{"invalid json", `{bad`},
		{"empty update", `{}`},
		{"invalid status", `{"status":"revoked"}`},
		{"invalid mode", `{"mode":"auto"}`},
	} {
		rec := doReq(http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/grt_1", tc.body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("PATCH %s = %d (%s), want 400", tc.name, rec.Code, rec.Body.String())
		}
	}
	mu.Lock()
	if len(captured) != 0 {
		mu.Unlock()
		t.Fatalf("rejected PATCH requests must not call upstream, got %+v", captured)
	}
	mu.Unlock()

	// 2. PATCH pause
	rec := doReq(http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/grt_1", `{"status":"paused"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH pause = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", rec.Header().Get("Cache-Control"))
	}
	var patchResp struct {
		Grant struct {
			ID     string `json:"id"`
			Status string `json:"status"`
			Mode   string `json:"mode"`
		} `json:"grant"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&patchResp); err != nil {
		t.Fatalf("decode PATCH pause: %v", err)
	}
	if patchResp.Grant.ID != "grt_1" || patchResp.Grant.Status != "paused" || patchResp.Grant.Mode != "pinned_session" {
		t.Fatalf("unexpected PATCH pause response: %+v", patchResp)
	}

	// 3. PATCH mode only -> follow_active
	rec = doReq(http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/grt_1", `{"mode":"follow_active"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH mode = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	if err := json.NewDecoder(rec.Body).Decode(&patchResp); err != nil {
		t.Fatalf("decode PATCH mode: %v", err)
	}
	if patchResp.Grant.Status != "paused" || patchResp.Grant.Mode != "follow_active" {
		t.Fatalf("unexpected PATCH mode response: %+v", patchResp)
	}

	// 4. PATCH resume + pinned_session
	rec = doReq(http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/grt_1", `{"status":"active","mode":"pinned_session"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH resume+mode = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	if err := json.NewDecoder(rec.Body).Decode(&patchResp); err != nil {
		t.Fatalf("decode PATCH resume+mode: %v", err)
	}
	if patchResp.Grant.Status != "active" || patchResp.Grant.Mode != "pinned_session" {
		t.Fatalf("unexpected PATCH resume+mode response: %+v", patchResp)
	}

	// 5. PATCH upstream 403 / 404 propagation
	if r := doReq(http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/grt_forbidden", `{"status":"paused"}`); r.Code != http.StatusForbidden {
		t.Errorf("PATCH forbidden = %d, want 403", r.Code)
	}
	if r := doReq(http.MethodPatch, "/api/v1/artifact-v2/apps/art_todo/grant/grt_missing", `{"status":"paused"}`); r.Code != http.StatusNotFound {
		t.Errorf("PATCH missing = %d, want 404", r.Code)
	}

	// 6. DELETE (upstream 204 and upstream 200) -> 200 {"revoked":true}
	for _, gid := range []string{"grt_1", "grt_ok200"} {
		delRec := doReq(http.MethodDelete, "/api/v1/artifact-v2/apps/art_todo/grant/"+gid, "")
		if delRec.Code != http.StatusOK {
			t.Fatalf("DELETE %s = %d (%s), want 200", gid, delRec.Code, delRec.Body.String())
		}
		var delResp struct {
			Revoked bool `json:"revoked"`
		}
		if err := json.NewDecoder(delRec.Body).Decode(&delResp); err != nil || !delResp.Revoked {
			t.Fatalf("DELETE %s body = %s, want {\"revoked\":true}", gid, delRec.Body.String())
		}
	}

	// 7. DELETE upstream 403 / 404 propagation
	if r := doReq(http.MethodDelete, "/api/v1/artifact-v2/apps/art_todo/grant/grt_forbidden", ""); r.Code != http.StatusForbidden {
		t.Errorf("DELETE forbidden = %d, want 403", r.Code)
	}
	if r := doReq(http.MethodDelete, "/api/v1/artifact-v2/apps/art_todo/grant/grt_missing", ""); r.Code != http.StatusNotFound {
		t.Errorf("DELETE missing = %d, want 404", r.Code)
	}

	// Verify EVERY upstream call forwarded ONLY signed catsco_artifact_id cookie (never Authorization or main_session)
	mu.Lock()
	defer mu.Unlock()
	if len(captured) != 9 {
		t.Fatalf("upstream calls = %d, want 9", len(captured))
	}
	if _, hasMode := captured[0].Body["mode"]; hasMode {
		t.Errorf("pause PATCH should omit mode, got %+v", captured[0].Body)
	}
	if _, hasStatus := captured[1].Body["status"]; hasStatus {
		t.Errorf("mode-only PATCH should omit status, got %+v", captured[1].Body)
	}
	for i, c := range captured {
		if c.Auth != "" {
			t.Errorf("upstream[%d] leaked Authorization: %q", i, c.Auth)
		}
		if !strings.Contains(c.Cookie, artifactIdentityCookieName+"=") || strings.Contains(c.Cookie, "main_session") {
			t.Errorf("upstream[%d] Cookie must contain ONLY %s, got %q", i, artifactIdentityCookieName, c.Cookie)
		}
	}
}

func TestArtifactV2GrantFallbackPageStyleAndMode(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-grant-fallback-secret")

	var (
		mu          sync.Mutex
		postedModes []string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/v1/apps/art_todo" {
			writeJSON(w, http.StatusOK, map[string]any{
				"id":    "art_todo",
				"slug":  "todo-app",
				"title": "Todo App",
			})
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/v1/apps/art_todo/grants" {
			var body struct {
				Mode string `json:"mode"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			mu.Lock()
			postedModes = append(postedModes, body.Mode)
			mu.Unlock()
			writeJSON(w, http.StatusCreated, map[string]any{
				"id":          "grt_html_1",
				"artifact_id": "art_todo",
				"mode":        body.Mode,
				"status":      "active",
			})
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:     upstream.URL,
		AppDomain:   "app.catsco.fun",
		GrantSecret: "v2-grant-secret",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceCookie := signedIdentityValue(7, time.Now().Add(time.Hour), "alice")
	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	returnURL := "https://todo-app.app.catsco.fun/settings"

	// 1. GET /oauth/artifact-grant renders neutral light card with mode options & cancel link to return_url
	req := httptest.NewRequest(http.MethodGet,
		"/oauth/artifact-grant?artifact_id=art_todo&return_url="+url.QueryEscape(returnURL), nil)
	req.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /oauth/artifact-grant = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if strings.Contains(body, "#0f1115") || strings.Contains(body, "#181c24") {
		t.Errorf("fallback HTML should use neutral light styling instead of legacy dark theme")
	}
	for _, want := range []string{
		`name="mode"`,
		`value="pinned_session"`,
		`value="follow_active"`,
		`href="` + returnURL + `"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("fallback grant HTML missing %q:\n%s", want, body)
		}
	}
	csrfToken := extractHiddenInput(t, body, "csrf_token")

	// 2. GET without return_url includes close button and honors ?mode=follow_active pre-selection
	noRetReq := httptest.NewRequest(http.MethodGet,
		"/oauth/artifact-grant?artifact_id=art_todo&mode=follow_active", nil)
	noRetReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	noRetRec := httptest.NewRecorder()
	mux.ServeHTTP(noRetRec, noRetReq)
	if noRetRec.Code != http.StatusOK {
		t.Fatalf("GET without return_url = %d, want 200", noRetRec.Code)
	}
	noRetBody := noRetRec.Body.String()
	if !strings.Contains(noRetBody, "window.close()") {
		t.Errorf("fallback grant HTML without return_url should provide close action")
	}
	if !strings.Contains(noRetBody, `value="follow_active" checked`) {
		t.Errorf("?mode=follow_active should pre-select follow_active:\n%s", noRetBody)
	}

	// 3. POST form with mode=follow_active forwards mode upstream
	form := url.Values{
		"artifact_id": {"art_todo"},
		"topic_id":    {"p2p_7_9"},
		"mode":        {"follow_active"},
		"csrf_token":  {csrfToken},
	}
	postReq := httptest.NewRequest(http.MethodPost, "/oauth/artifact-grant", strings.NewReader(form.Encode()))
	postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	postReq.AddCookie(&http.Cookie{Name: artifactIdentityCookieName, Value: aliceCookie})
	postRec := httptest.NewRecorder()
	mux.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("POST form with mode=follow_active = %d (%s), want 200", postRec.Code, postRec.Body.String())
	}
	if strings.Contains(postRec.Body.String(), "#0f1115") {
		t.Errorf("confirmation HTML should use neutral light styling")
	}

	// 4. POST JSON with explicit mode=follow_active and invalid mode rejection
	badModeReq := httptest.NewRequest(http.MethodPost, "/oauth/artifact-grant",
		strings.NewReader(`{"artifact_id":"art_todo","topic_id":"p2p_7_9","mode":"invalid"}`))
	badModeReq.Header.Set("Content-Type", "application/json")
	badModeReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	badModeRec := httptest.NewRecorder()
	mux.ServeHTTP(badModeRec, badModeReq)
	if badModeRec.Code != http.StatusBadRequest {
		t.Errorf("POST invalid mode = %d, want 400", badModeRec.Code)
	}

	jsonReq := httptest.NewRequest(http.MethodPost, "/oauth/artifact-grant",
		strings.NewReader(`{"artifact_id":"art_todo","topic_id":"p2p_7_9","mode":"pinned_session"}`))
	jsonReq.Header.Set("Content-Type", "application/json")
	jsonReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	jsonRec := httptest.NewRecorder()
	mux.ServeHTTP(jsonRec, jsonReq)
	if jsonRec.Code != http.StatusOK {
		t.Fatalf("POST JSON mode=pinned_session = %d (%s), want 200", jsonRec.Code, jsonRec.Body.String())
	}

	mu.Lock()
	defer mu.Unlock()
	if len(postedModes) != 2 || postedModes[0] != "follow_active" || postedModes[1] != "pinned_session" {
		t.Fatalf("upstream posted modes = %v, want [follow_active pinned_session]", postedModes)
	}
}
