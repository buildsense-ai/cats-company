package server

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestArtifactV2OpenBindingDisabledAndUnavailable(t *testing.T) {
	t.Setenv("CATSCO_ARTIFACT_V2_URL", "")

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	_ = NewArtifactOpenBindingHandler(hub, nil, nil)
	disabledHandler := NewArtifactV2HandlerFromEnv(db, hub, NewConversationHandler(db, hub))

	mux := http.NewServeMux()
	disabledHandler.RegisterRoutes(mux)

	rec404 := httptest.NewRecorder()
	mux.ServeHTTP(rec404, httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/art_todo/open-binding", strings.NewReader(`{"topic_id":"p2p_7_9"}`)))
	if rec404.Code != http.StatusNotFound {
		t.Fatalf("POST open-binding when disabled = %d, want 404", rec404.Code)
	}

	// Direct invocation when disabled -> 503 artifact_v2_unavailable.
	recDisabled := httptest.NewRecorder()
	disabledHandler.HandleCreateOpenBinding(recDisabled, httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/art_todo/open-binding", strings.NewReader(`{"topic_id":"p2p_7_9"}`)))
	if recDisabled.Code != http.StatusServiceUnavailable {
		t.Fatalf("direct HandleCreateOpenBinding when disabled = %d, want 503", recDisabled.Code)
	}
	if !strings.Contains(recDisabled.Body.String(), "artifact_v2_unavailable") {
		t.Fatalf("expected artifact_v2_unavailable error, got %s", recDisabled.Body.String())
	}

	// Enabled handler but nil hub / nil artifactOpenBindings -> 503 gracefully.
	enabledNoBindings := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:   "https://artifacts.catsco.cc",
		AppDomain: "app.catsco.fun",
	}, db, NewHub(db, nil), nil)
	recNoBindings := httptest.NewRecorder()
	enabledNoBindings.HandleCreateOpenBinding(recNoBindings, httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/art_todo/open-binding", strings.NewReader(`{"topic_id":"p2p_7_9"}`)))
	if recNoBindings.Code != http.StatusServiceUnavailable {
		t.Fatalf("HandleCreateOpenBinding with nil artifactOpenBindings = %d, want 503", recNoBindings.Code)
	}

	enabledNilHub := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:   "https://artifacts.catsco.cc",
		AppDomain: "app.catsco.fun",
	}, db, nil, nil)
	recNilHub := httptest.NewRecorder()
	enabledNilHub.HandleCreateOpenBinding(recNilHub, httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/art_todo/open-binding", strings.NewReader(`{"topic_id":"p2p_7_9"}`)))
	if recNilHub.Code != http.StatusServiceUnavailable {
		t.Fatalf("HandleCreateOpenBinding with nil hub = %d, want 503", recNilHub.Code)
	}
}

func TestArtifactV2OpenBindingAuthValidationAndAccessControl(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-open-binding-test-jwt-secret")

	var upstreamCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		uid, _, _, ok := readArtifactIdentityCookie(r)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"allowed": false})
			return
		}
		switch r.URL.Path {
		case "/v1/apps/art_todo/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":    true,
				"app_id":     "art_todo",
				"slug":       "todo-app",
				"title":      "Todo App",
				"visibility": "friends",
				"owner_id":   "7",
				"is_owner":   uid == 7,
			})
		case "/v1/apps/art_private/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":    true,
				"app_id":     "art_private",
				"slug":       "alice-diary",
				"title":      "Alice Private Diary",
				"visibility": "private",
				"owner_id":   "7",
				"is_owner":   uid == 7,
			})
		case "/v1/apps/art_denied/access":
			writeJSON(w, http.StatusForbidden, map[string]any{"allowed": false})
		case "/v1/apps/art_bad_slug/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":    true,
				"app_id":     "art_bad_slug",
				"slug":       "../evil",
				"title":      "Bad Slug",
				"visibility": "public",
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
	bindings := NewArtifactOpenBindingHandler(hub, nil, nil)
	now := time.Now().UTC()
	bindings.now = func() time.Time { return now }

	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:   upstream.URL,
		AppDomain: "app.catsco.fun",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()
	h.now = func() time.Time { return now }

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

	doReq := func(appID, token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/"+appID+"/open-binding", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	// 1. Unauthenticated -> 401.
	if rec := doReq("art_todo", "", `{"topic_id":"p2p_7_9"}`); rec.Code != http.StatusUnauthorized {
		t.Errorf("unauthenticated = %d (%s), want 401", rec.Code, rec.Body.String())
	}
	if rec := doReq("art_todo", "not-a-valid-jwt", `{"topic_id":"p2p_7_9"}`); rec.Code != http.StatusUnauthorized {
		t.Errorf("invalid jwt = %d (%s), want 401", rec.Code, rec.Body.String())
	}

	// 2. Bot JWT -> 403.
	if rec := doReq("art_todo", botJWT, `{"topic_id":"p2p_7_9"}`); rec.Code != http.StatusForbidden {
		t.Errorf("bot jwt = %d (%s), want 403", rec.Code, rec.Body.String())
	}

	// 3. Invalid artifact ref -> 400.
	badRefReq := httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/bad/open-binding", strings.NewReader(`{"topic_id":"p2p_7_9"}`))
	badRefReq.SetPathValue("id", "..")
	badRefReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	badRefRec := httptest.NewRecorder()
	h.HandleCreateOpenBinding(badRefRec, badRefReq)
	if badRefRec.Code != http.StatusBadRequest {
		t.Errorf("invalid artifact ref = %d (%s), want 400", badRefRec.Code, badRefRec.Body.String())
	}

	// 4. Invalid JSON / missing topic_id / non-canonical topic_id -> 400.
	if rec := doReq("art_todo", aliceJWT, `{bad json`); rec.Code != http.StatusBadRequest {
		t.Errorf("invalid json = %d (%s), want 400", rec.Code, rec.Body.String())
	}
	if rec := doReq("art_todo", aliceJWT, `{}`); rec.Code != http.StatusBadRequest {
		t.Errorf("missing topic_id = %d (%s), want 400", rec.Code, rec.Body.String())
	}
	if rec := doReq("art_todo", aliceJWT, `{"topic_id":"p2p_9_7"}`); rec.Code != http.StatusBadRequest {
		t.Errorf("non-canonical topic_id = %d (%s), want 400", rec.Code, rec.Body.String())
	}

	// 5. Human-only topic (no bot) -> 403.
	if rec := doReq("art_todo", aliceJWT, `{"topic_id":"p2p_7_8"}`); rec.Code != http.StatusForbidden {
		t.Errorf("human-only topic = %d (%s), want 403", rec.Code, rec.Body.String())
	}

	// None of the above invalid requests should have called upstream.
	if got := upstreamCalls.Load(); got != 0 {
		t.Errorf("expected 0 upstream calls before valid auth/topic, got %d", got)
	}

	// 6. Unauthorized viewer (upstream denies) -> 403.
	if rec := doReq("art_denied", aliceJWT, `{"topic_id":"p2p_7_9"}`); rec.Code != http.StatusForbidden {
		t.Errorf("denied viewer = %d (%s), want 403", rec.Code, rec.Body.String())
	}

	// 7. Private Artifact with another owner's Bot (Alice in Bob's group grp_51 with BobBot) -> 403.
	if rec := doReq("art_private", aliceJWT, `{"topic_id":"grp_51"}`); rec.Code != http.StatusForbidden {
		t.Errorf("private artifact with foreign bot = %d (%s), want 403", rec.Code, rec.Body.String())
	}

	// 8. Malformed slug from upstream -> 502 (or rejected, never 200).
	if rec := doReq("art_bad_slug", aliceJWT, `{"topic_id":"p2p_7_9"}`); rec.Code == http.StatusOK {
		t.Errorf("malformed slug must not succeed, got 200: %s", rec.Body.String())
	}

	// 9. Valid open-binding request makes exactly 1 upstream call and returns canonical ArtifactOpenBinding.
	before := upstreamCalls.Load()
	okRec := doReq("art_todo", aliceJWT, `{"topic_id":"p2p_7_9"}`)
	if okRec.Code != http.StatusOK {
		t.Fatalf("valid open-binding = %d (%s), want 200", okRec.Code, okRec.Body.String())
	}
	if okRec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", okRec.Header().Get("Cache-Control"))
	}
	if delta := upstreamCalls.Load() - before; delta != 1 {
		t.Errorf("upstream calls for single open-binding = %d, want 1", delta)
	}

	var binding ArtifactOpenBinding
	if err := json.Unmarshal(okRec.Body.Bytes(), &binding); err != nil {
		t.Fatalf("unmarshal binding: %v", err)
	}
	if binding.ContractVersion != ArtifactOpenBindingContractV1 {
		t.Errorf("contract_version = %q, want %q", binding.ContractVersion, ArtifactOpenBindingContractV1)
	}
	if !strings.HasPrefix(binding.OpenRef, "aob_") {
		t.Errorf("open_ref = %q, want aob_ prefix", binding.OpenRef)
	}
	if binding.AppID != "art_todo" {
		t.Errorf("app_id = %q, want art_todo", binding.AppID)
	}
	if binding.AppOrigin != "https://todo-app.app.catsco.fun" {
		t.Errorf("app_origin = %q, want https://todo-app.app.catsco.fun", binding.AppOrigin)
	}
	if binding.TopicID != "p2p_7_9" {
		t.Errorf("topic_id = %q, want p2p_7_9", binding.TopicID)
	}
	if binding.AgentUID != 9 {
		t.Errorf("agent_uid = %d, want 9", binding.AgentUID)
	}
	if !binding.ExpiresAt.After(now) {
		t.Errorf("expires_at = %v, want after %v", binding.ExpiresAt, now)
	}

	// Verify binding was stored with matching JWT fingerprint.
	fp := sha256.Sum256([]byte(aliceJWT))
	stored, ok := bindings.store.lookup(binding.OpenRef, 7, fp, now, false)
	if !ok {
		t.Fatal("expected issued open_ref to be stored under actor 7 and JWT fingerprint")
	}
	if stored.AppOrigin != "https://todo-app.app.catsco.fun" {
		t.Errorf("stored AppOrigin = %q, want https://todo-app.app.catsco.fun", stored.AppOrigin)
	}
}

func TestArtifactV2OpenBindingCanonicalAppOrigin(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-open-binding-origin-jwt-secret")

	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken alice: %v", err)
	}

	cases := []struct {
		name          string
		appDomain     string
		allowInsecure bool
		upstreamURL   string
		wantOrigin    string
	}{
		{
			name:        "standard https without upstream url",
			appDomain:   "app.catsco.fun",
			upstreamURL: "",
			wantOrigin:  "https://todo-app.app.catsco.fun",
		},
		{
			name:        "https with non-default port from upstream url",
			appDomain:   "app.catsco.fun",
			upstreamURL: "https://todo-app.app.catsco.fun:18443",
			wantOrigin:  "https://todo-app.app.catsco.fun:18443",
		},
		{
			name:        "https strips default 443 port",
			appDomain:   "app.catsco.fun",
			upstreamURL: "https://todo-app.app.catsco.fun:443/dashboard?x=1",
			wantOrigin:  "https://todo-app.app.catsco.fun",
		},
		{
			name:        "appDomain carries non-default port",
			appDomain:   "app.catsco.fun:18443",
			upstreamURL: "",
			wantOrigin:  "https://todo-app.app.catsco.fun:18443",
		},
		{
			name:          "allowInsecure uses http by default",
			appDomain:     "app.localhost",
			allowInsecure: true,
			upstreamURL:   "",
			wantOrigin:    "http://todo-app.app.localhost",
		},
		{
			name:          "allowInsecure preserves upstream http port",
			appDomain:     "app.localhost",
			allowInsecure: true,
			upstreamURL:   "http://todo-app.app.localhost:8080",
			wantOrigin:    "http://todo-app.app.localhost:8080",
		},
		{
			name:        "untrusted upstream url falls back to canonical origin",
			appDomain:   "app.catsco.fun",
			upstreamURL: "https://evil.example.com:18443",
			wantOrigin:  "https://todo-app.app.catsco.fun",
		},
		{
			name:        "http upstream url rejected when allowInsecure is false",
			appDomain:   "app.catsco.fun",
			upstreamURL: "http://todo-app.app.catsco.fun:8080",
			wantOrigin:  "https://todo-app.app.catsco.fun",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				writeJSON(w, http.StatusOK, map[string]any{
					"allowed":    true,
					"app_id":     "art_todo",
					"slug":       "todo-app",
					"title":      "Todo App",
					"url":        tc.upstreamURL,
					"visibility": "public",
				})
			}))
			defer upstream.Close()

			db := newArtifactV2TestStore()
			hub := NewHub(db, nil)
			_ = NewArtifactOpenBindingHandler(hub, nil, nil)
			h := NewArtifactV2Handler(ArtifactV2Config{
				BaseURL:               upstream.URL,
				AppDomain:             tc.appDomain,
				AllowInsecureRedirect: tc.allowInsecure,
			}, db, hub, nil)
			h.httpClient = upstream.Client()

			mux := http.NewServeMux()
			h.RegisterRoutes(mux)

			req := httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/art_todo/open-binding", strings.NewReader(`{"topic_id":"p2p_7_9"}`))
			req.Header.Set("Authorization", "Bearer "+aliceJWT)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d (%s), want 200", rec.Code, rec.Body.String())
			}
			var binding ArtifactOpenBinding
			if err := json.Unmarshal(rec.Body.Bytes(), &binding); err != nil {
				t.Fatalf("unmarshal binding: %v", err)
			}
			if binding.AppOrigin != tc.wantOrigin {
				t.Errorf("app_origin = %q, want %q", binding.AppOrigin, tc.wantOrigin)
			}
		})
	}
}

func TestArtifactV2OpenBindingWebMcpEndToEndAndSecurity(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-open-binding-webmcp-e2e-secret")

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uid, _, _, ok := readArtifactIdentityCookie(r)
		if !ok || uid != 7 {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"allowed": false})
			return
		}
		switch r.URL.Path {
		case "/v1/apps/art_oa/access":
			writeJSON(w, http.StatusOK, map[string]any{
				"allowed":    true,
				"app_id":     "art_oa",
				"slug":       "oa-leave",
				"title":      "OA Leave",
				"url":        "https://oa-leave.app.catsco.fun:18443",
				"visibility": "friends",
				"owner_id":   "7",
				"is_owner":   true,
			})
		default:
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	bindings := NewArtifactOpenBindingHandler(hub, nil, nil)
	now := time.Now().UTC()
	bindings.now = func() time.Time { return now }

	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:   upstream.URL,
		AppDomain: "app.catsco.fun",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()
	h.now = func() time.Time { return now }

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken alice: %v", err)
	}
	aliceOtherJWT, err := GenerateToken(7, "alice", "alice-other@example.com")
	if err != nil {
		t.Fatalf("GenerateToken aliceOther: %v", err)
	}
	bobJWT, err := GenerateToken(8, "bob", "bob@example.com")
	if err != nil {
		t.Fatalf("GenerateToken bob: %v", err)
	}

	// Mint V2 open_ref via HTTP endpoint.
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/art_oa/open-binding", strings.NewReader(`{"topic_id":"p2p_7_9"}`))
	req.Header.Set("Authorization", "Bearer "+aliceJWT)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST open-binding = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	var issued ArtifactOpenBinding
	if err := json.Unmarshal(rec.Body.Bytes(), &issued); err != nil {
		t.Fatalf("unmarshal binding: %v", err)
	}
	if issued.AppOrigin != "https://oa-leave.app.catsco.fun:18443" {
		t.Fatalf("app_origin = %q, want https://oa-leave.app.catsco.fun:18443", issued.AppOrigin)
	}

	// Wire real WS clients with exact JWT fingerprints matching wshandler.go.
	aliceClient := &Client{
		hub:                       hub,
		uid:                       7,
		accountType:               types.AccountHuman,
		connectionID:              "conn-alice-v2",
		authSessionFingerprint:    sha256.Sum256([]byte(aliceJWT)),
		hasAuthSessionFingerprint: true,
		send:                      make(chan []byte, 16),
	}
	aliceOtherSession := &Client{
		hub:                       hub,
		uid:                       7,
		accountType:               types.AccountHuman,
		connectionID:              "conn-alice-other-session",
		authSessionFingerprint:    sha256.Sum256([]byte(aliceOtherJWT)),
		hasAuthSessionFingerprint: true,
		send:                      make(chan []byte, 16),
	}
	bobClient := &Client{
		hub:                       hub,
		uid:                       8,
		accountType:               types.AccountHuman,
		connectionID:              "conn-bob-v2",
		authSessionFingerprint:    sha256.Sum256([]byte(bobJWT)),
		hasAuthSessionFingerprint: true,
		send:                      make(chan []byte, 16),
	}
	xiaobaBot := &Client{
		hub:          hub,
		uid:          9,
		accountType:  types.AccountBot,
		connectionID: "conn-bot-9",
		send:         make(chan []byte, 16),
	}
	bobBot := &Client{
		hub:          hub,
		uid:          12,
		accountType:  types.AccountBot,
		connectionID: "conn-bot-12",
		send:         make(chan []byte, 16),
	}
	hub.addClient(aliceClient)
	hub.addClient(aliceOtherSession)
	hub.addClient(bobClient)
	hub.addClient(xiaobaBot)
	hub.addClient(bobBot)

	uiBridgeTools := json.RawMessage(`[{"name":"ui.snapshot"},{"name":"ui.act"},{"name":"ui.diagnostics"}]`)

	// 1. Cross-user security: User B (Bob) trying to tools_sync with User A's (Alice's) open_ref -> rejected.
	hub.handleMessage(bobClient, &ClientMessage{
		ArtifactWebMcp: &MsgArtifactWebMcp{
			Type:    artifactWebMcpTypeToolsSync,
			OpenRef: issued.OpenRef,
			Tools:   uiBridgeTools,
		},
	})
	assertNoServerMsg(t, xiaobaBot.send)

	// 2. Wrong session fingerprint: Alice with a different JWT session -> rejected.
	hub.handleMessage(aliceOtherSession, &ClientMessage{
		ArtifactWebMcp: &MsgArtifactWebMcp{
			Type:    artifactWebMcpTypeToolsSync,
			OpenRef: issued.OpenRef,
			Tools:   uiBridgeTools,
		},
	})
	assertNoServerMsg(t, xiaobaBot.send)

	// 3. Owning human Alice syncs UI Bridge tools -> XiaoBa receives canonical tools_sync with NO open_ref.
	hub.handleMessage(aliceClient, &ClientMessage{
		ArtifactWebMcp: &MsgArtifactWebMcp{
			Type:        artifactWebMcpTypeToolsSync,
			OpenRef:     issued.OpenRef,
			ActorUserID: "usr999", // spoofed actor must be overwritten with server-derived usr7
			Tools:       uiBridgeTools,
		},
	})
	syncMsg := decodeServerMsg(t, xiaobaBot.send)
	if syncMsg.ArtifactWebMcp == nil || syncMsg.ArtifactWebMcp.Type != artifactWebMcpTypeToolsSync {
		t.Fatalf("expected tools_sync to XiaoBa, got %+v", syncMsg)
	}
	if syncMsg.ArtifactWebMcp.OpenRef != "" {
		t.Fatalf("open_ref leaked to bot: %q", syncMsg.ArtifactWebMcp.OpenRef)
	}
	if syncMsg.ArtifactWebMcp.AppID != "art_oa" || syncMsg.ArtifactWebMcp.TopicID != "p2p_7_9" || syncMsg.ArtifactWebMcp.ActorUserID != "usr7" {
		t.Fatalf("unexpected canonical routing fields: %+v", syncMsg.ArtifactWebMcp)
	}
	bridgeID := syncMsg.ArtifactWebMcp.BridgeID
	if bridgeID == "" {
		t.Fatal("expected non-empty bridge_id")
	}

	// 4. Cross-bot security: Bot X (BobBot, uid=12) calling bridge bound to Bot Y (XiaoBa, uid=9) -> rejected.
	hub.handleMessage(bobBot, &ClientMessage{
		ArtifactWebMcp: &MsgArtifactWebMcp{
			Type:     artifactWebMcpTypeToolCall,
			BridgeID: bridgeID,
			CallID:   "call-cross-bot",
			Name:     "ui.snapshot",
		},
	})
	crossBotReply := decodeServerMsg(t, bobBot.send)
	if crossBotReply.ArtifactWebMcp == nil || !crossBotReply.ArtifactWebMcp.IsError ||
		crossBotReply.ArtifactWebMcp.Error == nil || crossBotReply.ArtifactWebMcp.Error.Code != "page_not_open" {
		t.Fatalf("expected page_not_open for cross-bot call, got %+v", crossBotReply.ArtifactWebMcp)
	}
	assertNoServerMsg(t, aliceClient.send)

	// 5. Bound Bot (XiaoBa) invokes ui.snapshot -> Alice receives tool_call -> Alice returns tool_result -> XiaoBa receives it.
	hub.handleMessage(xiaobaBot, &ClientMessage{
		ArtifactWebMcp: &MsgArtifactWebMcp{
			Type:      artifactWebMcpTypeToolCall,
			BridgeID:  bridgeID,
			CallID:    "call-snap-1",
			Name:      "ui.snapshot",
			Arguments: map[string]interface{}{},
		},
	})
	callToAlice := decodeServerMsg(t, aliceClient.send)
	if callToAlice.ArtifactWebMcp == nil || callToAlice.ArtifactWebMcp.Type != artifactWebMcpTypeToolCall ||
		callToAlice.ArtifactWebMcp.CallID != "call-snap-1" || callToAlice.ArtifactWebMcp.Name != "ui.snapshot" {
		t.Fatalf("unexpected tool_call to Alice: %+v", callToAlice.ArtifactWebMcp)
	}

	hub.handleMessage(aliceClient, &ClientMessage{
		ArtifactWebMcp: &MsgArtifactWebMcp{
			Type:              artifactWebMcpTypeToolResult,
			OpenRef:           issued.OpenRef,
			BridgeID:          bridgeID,
			CallID:            "call-snap-1",
			Content:           json.RawMessage(`[{"type":"text","text":"{\"title\":\"OA Leave\",\"elements\":[]}"}]`),
			StructuredContent: json.RawMessage(`{"title":"OA Leave","elements":[]}`),
		},
	})
	resultToBot := decodeServerMsg(t, xiaobaBot.send)
	if resultToBot.ArtifactWebMcp == nil || resultToBot.ArtifactWebMcp.Type != artifactWebMcpTypeToolResult ||
		resultToBot.ArtifactWebMcp.CallID != "call-snap-1" || resultToBot.ArtifactWebMcp.IsError {
		t.Fatalf("unexpected tool_result to XiaoBa: %+v", resultToBot.ArtifactWebMcp)
	}
	if resultToBot.ArtifactWebMcp.OpenRef != "" {
		t.Fatalf("open_ref leaked in tool_result: %q", resultToBot.ArtifactWebMcp.OpenRef)
	}

	// 6. Alice sends detach -> XiaoBa receives detach.
	hub.handleMessage(aliceClient, &ClientMessage{
		ArtifactWebMcp: &MsgArtifactWebMcp{
			Type:     artifactWebMcpTypeDetach,
			OpenRef:  issued.OpenRef,
			BridgeID: bridgeID,
			Reason:   "sidebar_closed",
		},
	})
	detachMsg := decodeServerMsg(t, xiaobaBot.send)
	if detachMsg.ArtifactWebMcp == nil || detachMsg.ArtifactWebMcp.Type != artifactWebMcpTypeDetach ||
		detachMsg.ArtifactWebMcp.BridgeID != bridgeID {
		t.Fatalf("expected detach to XiaoBa, got %+v", detachMsg.ArtifactWebMcp)
	}

	// 7. Group topic open-binding + existing DELETE /api/artifacts/open-bindings/{open_ref} revoke triggers detach.
	grpReq := httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/art_oa/open-binding", strings.NewReader(`{"topic_id":"grp_50"}`))
	grpReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	grpRec := httptest.NewRecorder()
	mux.ServeHTTP(grpRec, grpReq)
	if grpRec.Code != http.StatusOK {
		t.Fatalf("POST group open-binding = %d (%s), want 200", grpRec.Code, grpRec.Body.String())
	}
	var grpIssued ArtifactOpenBinding
	if err := json.Unmarshal(grpRec.Body.Bytes(), &grpIssued); err != nil {
		t.Fatalf("unmarshal group binding: %v", err)
	}
	if grpIssued.TopicID != "grp_50" || grpIssued.AgentUID != 9 {
		t.Fatalf("unexpected group binding: %+v", grpIssued)
	}

	hub.handleMessage(aliceClient, &ClientMessage{
		ArtifactWebMcp: &MsgArtifactWebMcp{
			Type:    artifactWebMcpTypeToolsSync,
			OpenRef: grpIssued.OpenRef,
			Tools:   uiBridgeTools,
		},
	})
	grpSync := decodeServerMsg(t, xiaobaBot.send)
	grpBridgeID := grpSync.ArtifactWebMcp.BridgeID

	revokeMux := http.NewServeMux()
	revokeMux.HandleFunc("/api/artifacts/open-bindings/", OwnerMiddlewareWithDB(db)(bindings.HandleRevoke))
	revokeReq := httptest.NewRequest(http.MethodDelete, "/api/artifacts/open-bindings/"+grpIssued.OpenRef, nil)
	revokeReq.Header.Set("Authorization", "Bearer "+aliceJWT)
	revokeRec := httptest.NewRecorder()
	revokeMux.ServeHTTP(revokeRec, revokeReq)
	if revokeRec.Code != http.StatusNoContent {
		t.Fatalf("DELETE open-binding revoke = %d (%s), want 204", revokeRec.Code, revokeRec.Body.String())
	}
	revokeDetach := decodeServerMsg(t, xiaobaBot.send)
	if revokeDetach.ArtifactWebMcp == nil || revokeDetach.ArtifactWebMcp.Type != artifactWebMcpTypeDetach ||
		revokeDetach.ArtifactWebMcp.BridgeID != grpBridgeID {
		t.Fatalf("expected detach on open_ref revoke, got %+v", revokeDetach.ArtifactWebMcp)
	}
}

func TestArtifactV2OpenBindingUsesConsistentClock(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("artifact-v2-open-binding-clock-secret")

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"allowed":    true,
			"app_id":     "art_clock",
			"slug":       "clock-app",
			"title":      "Clock App",
			"visibility": "public",
		})
	}))
	defer upstream.Close()

	db := newArtifactV2TestStore()
	hub := NewHub(db, nil)
	bindings := NewArtifactOpenBindingHandler(hub, nil, nil)
	fixedNow := time.Now().UTC().Truncate(time.Second)
	// Deliberately skew bindings.now into the past so mixing h.now and bindings.now fails.
	bindings.now = func() time.Time { return fixedNow.Add(-2 * time.Hour) }

	h := NewArtifactV2Handler(ArtifactV2Config{
		BaseURL:   upstream.URL,
		AppDomain: "app.catsco.fun",
	}, db, hub, NewConversationHandler(db, hub))
	h.httpClient = upstream.Client()
	h.now = func() time.Time { return fixedNow }

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	aliceJWT, err := GenerateToken(7, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken alice: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifact-v2/apps/art_clock/open-binding", strings.NewReader(`{"topic_id":"p2p_7_9"}`))
	req.Header.Set("Authorization", "Bearer "+aliceJWT)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	var issued ArtifactOpenBinding
	if err := json.Unmarshal(rec.Body.Bytes(), &issued); err != nil {
		t.Fatalf("unmarshal binding: %v", err)
	}
	wantExpires := fixedNow.Add(artifactOpenBindingTTL)
	if !issued.ExpiresAt.Equal(wantExpires) {
		t.Fatalf("expires_at = %v, want %v", issued.ExpiresAt, wantExpires)
	}
}

