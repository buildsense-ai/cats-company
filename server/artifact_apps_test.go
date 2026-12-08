package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// artifactAppsCall is one request the fake gateway saw, so a test can assert on
// what the platform actually forwarded instead of on the response alone.
type artifactAppsCall struct {
	method string
	path   string
	auth   string
	body   []byte
}

func TestArtifactAppsListsAccessibleAgentWithoutGrantingMutationAccess(t *testing.T) {
	for _, tc := range []struct {
		name  string
		agent string
		want  int
	}{
		{"owner", "42", http.StatusOK},
		{"friend", "43", http.StatusOK},
		{"stranger", "44", http.StatusForbidden},
		{"human", "45", http.StatusBadRequest},
		{"missing", "46", http.StatusNotFound},
		{"invalid", "abc", http.StatusBadRequest},
		{"negative", "-1", http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gateway := newArtifactAppsGateway(t)
			gateway.setApps(
				artifactApp{ID: "own-app", Agent: "42", Title: "Owned"},
				artifactApp{ID: "friend-app", Agent: "43", Title: "Friend"},
				artifactApp{ID: "stranger-app", Agent: "44", Title: "Stranger"},
			)
			handler := gateway.handler()
			handler.SetStore(&agentTestStore{
				users: map[int64]*types.User{
					7:  {ID: 7},
					42: {ID: 42, AccountType: types.AccountBot},
					43: {ID: 43, AccountType: types.AccountBot},
					44: {ID: 44, AccountType: types.AccountBot},
					45: {ID: 45},
				},
				owners:      map[int64]int64{42: 7, 43: 8, 44: 9},
				friendPairs: map[string]bool{agentPairKey(7, 43): true},
			})
			recorder := httptest.NewRecorder()
			handler.HandleApps(recorder, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps?agent="+tc.agent, ""))
			if recorder.Code != tc.want {
				t.Fatalf("status=%d, want %d: %s", recorder.Code, tc.want, recorder.Body.String())
			}
			if tc.want != http.StatusOK {
				if len(gateway.recorded()) != 0 {
					t.Fatal("unauthorized request reached the gateway")
				}
				return
			}
			var payload struct {
				Apps []artifactApp `json:"apps"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if len(payload.Apps) != 1 || payload.Apps[0].Agent != tc.agent {
				t.Fatalf("wrong Agent apps: %+v", payload.Apps)
			}
			if tc.name == "owner" {
				// Reading the caller's own list cannot "grant" what ownership
				// already gives, so there is nothing to assert here.
				return
			}
			denied := httptest.NewRecorder()
			handler.HandleApps(denied, artifactAppsRequest(7, http.MethodDelete, "/api/artifacts/apps/"+payload.Apps[0].ID+"?agent="+tc.agent, ""))
			if denied.Code != http.StatusNotFound {
				t.Fatalf("read access granted delete access: %d", denied.Code)
			}
			for _, call := range gateway.recorded() {
				if call.method != http.MethodGet {
					t.Fatal("unexpected gateway mutation")
				}
			}
		})
	}
}

// artifactAppsGateway stands in for the real gateway: it records calls, answers
// the documented shapes by default, and lets a test override the answer to
// exercise the failure mapping.
type artifactAppsGateway struct {
	server  *httptest.Server
	mu      sync.Mutex
	calls   []artifactAppsCall
	apps    []artifactApp
	respond http.HandlerFunc
	delay   time.Duration
}

func newArtifactAppsGateway(t *testing.T) *artifactAppsGateway {
	t.Helper()
	gateway := &artifactAppsGateway{}
	gateway.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		gateway.mu.Lock()
		gateway.calls = append(gateway.calls, artifactAppsCall{
			method: r.Method,
			path:   r.URL.Path,
			auth:   r.Header.Get("Authorization"),
			body:   raw,
		})
		apps := append([]artifactApp(nil), gateway.apps...)
		respond := gateway.respond
		delay := gateway.delay
		gateway.mu.Unlock()

		if delay > 0 {
			time.Sleep(delay)
		}
		if respond != nil {
			respond(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.Method {
		case http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{"apps": apps})
		case http.MethodPost:
			var forwarded map[string]any
			_ = json.Unmarshal(raw, &forwarded)
			id, _ := forwarded["id"].(string)
			w.WriteHeader(http.StatusCreated)
			response := map[string]any{
				"status":        "registered",
				"id":            id,
				"title":         forwarded["title"],
				"agent":         forwarded["agent"],
				"remote_port":   28193,
				"url":           "https://artifact.catsco.cc/" + id + "/",
				"urls":          []string{"https://artifact.catsco.cc/" + id + "/", "https://artifact.catsco.cn/" + id + "/"},
				"transport_url": "wss://artifact.catsco.cc/_gateway/tunnel",
				"updated_at":    "2026-09-20T00:00:00Z",
			}
			// The gateway echoes the ownership fields it stored (§14.2).
			if owner, ok := forwarded["ownerUid"]; ok {
				response["owner_uid"] = owner
			}
			if visibility, ok := forwarded["visibility"]; ok {
				response["visibility"] = visibility
			}
			_ = json.NewEncoder(w).Encode(response)
		case http.MethodDelete:
			_ = json.NewEncoder(w).Encode(map[string]string{"status": "removed", "id": strings.TrimPrefix(r.URL.Path, artifactAppsGatewayPath+"/")})
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	t.Cleanup(gateway.server.Close)
	return gateway
}

// artifactAppsAccounts is the account model these tests share. Every route
// derives an artifact's owner from it, so even a test that does not care about a
// particular ownership graph needs an answer: 42/43/44 are bots owned by 7/8/9,
// 365 and 441 are humans.
func artifactAppsAccounts() *agentTestStore {
	return &agentTestStore{
		users: map[int64]*types.User{
			7:   {ID: 7},
			8:   {ID: 8},
			9:   {ID: 9},
			42:  {ID: 42, AccountType: types.AccountBot},
			43:  {ID: 43, AccountType: types.AccountBot},
			44:  {ID: 44, AccountType: types.AccountBot},
			365: {ID: 365},
			441: {ID: 441},
		},
		owners: map[int64]int64{42: 7, 43: 8, 44: 9},
	}
}

func (g *artifactAppsGateway) handler() *ArtifactAppsHandler {
	return &ArtifactAppsHandler{
		gatewayURL: g.server.URL,
		token:      "test-gateway-token-0123456789abcdef",
		httpClient: g.server.Client(),
		db:         artifactAppsAccounts(),
	}
}

// artifactAppsCountingStore counts owner lookups so a test can prove a list
// resolves each legacy publisher once instead of once per application.
type artifactAppsCountingStore struct {
	*agentTestStore
	mu            sync.Mutex
	botOwnerCalls map[int64]int
}

func (s *artifactAppsCountingStore) GetBotOwner(botUID int64) (int64, error) {
	s.mu.Lock()
	s.botOwnerCalls[botUID]++
	s.mu.Unlock()
	return s.agentTestStore.GetBotOwner(botUID)
}

func (g *artifactAppsGateway) setApps(apps ...artifactApp) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.apps = apps
}

func (g *artifactAppsGateway) setRespond(respond http.HandlerFunc) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.respond = respond
}

func (g *artifactAppsGateway) setDelay(delay time.Duration) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.delay = delay
}

func (g *artifactAppsGateway) recorded() []artifactAppsCall {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]artifactAppsCall(nil), g.calls...)
}

// artifactAppsRequest mirrors the middleware, which stores the uid in the
// request context after a valid login.
func artifactAppsRequest(uid int64, method, path, body string) *http.Request {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	if uid > 0 {
		request = request.WithContext(context.WithValue(request.Context(), uidKey, uid))
	}
	return request
}

func artifactAppsForwarded(t *testing.T, call artifactAppsCall) map[string]any {
	t.Helper()
	var forwarded map[string]any
	if err := json.Unmarshal(call.body, &forwarded); err != nil {
		t.Fatalf("forwarded body is not JSON: %s", call.body)
	}
	return forwarded
}

func TestArtifactAppsUnconfigured(t *testing.T) {
	t.Setenv("CATSCO_ARTIFACT_GATEWAY_URL", "")
	t.Setenv("CATSCO_ARTIFACT_GATEWAY_TOKEN", "")
	handler := NewArtifactAppsHandlerFromEnv()
	if handler.Enabled() {
		t.Fatal("handler without configuration must not be enabled")
	}
	for _, path := range []string{"/api/artifacts/apps", "/api/artifacts/apps/saturday-board"} {
		recorder := httptest.NewRecorder()
		handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodGet, path, ""))
		if recorder.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s status = %d, want 503 (body %s)", path, recorder.Code, recorder.Body.String())
		}
	}

	// A token without a URL, and a URL without a token, are both incomplete.
	t.Setenv("CATSCO_ARTIFACT_GATEWAY_TOKEN", strings.Repeat("a", 32))
	if NewArtifactAppsHandlerFromEnv().Enabled() {
		t.Fatal("a token without a gateway URL must not be enabled")
	}
	t.Setenv("CATSCO_ARTIFACT_GATEWAY_URL", "https://artifact.catsco.cc")
	t.Setenv("CATSCO_ARTIFACT_GATEWAY_TOKEN", "")
	if NewArtifactAppsHandlerFromEnv().Enabled() {
		t.Fatal("a gateway URL without a token must not be enabled")
	}

	t.Setenv("CATSCO_ARTIFACT_GATEWAY_TOKEN", strings.Repeat("a", 32))
	if !NewArtifactAppsHandlerFromEnv().Enabled() {
		t.Fatal("a complete configuration must be enabled")
	}
	t.Setenv("CATSCO_ARTIFACT_GATEWAY_URL", "http://artifact.example.cc")
	if NewArtifactAppsHandlerFromEnv().Enabled() {
		t.Fatal("plain http gateway must not be accepted")
	}

	t.Setenv("CATSCO_ARTIFACT_GATEWAY_URL", "https://artifact.catsco.cc")
	configured := NewArtifactAppsHandlerFromEnv()
	if !configured.Enabled() {
		t.Fatal("a complete configuration must be enabled")
	}
	if configured.httpClient.Timeout != artifactUpstreamTimeout {
		t.Errorf("timeout = %s, want %s", configured.httpClient.Timeout, artifactUpstreamTimeout)
	}
}

// The routes are registered behind jwtAuthWithDB, so an unauthenticated caller
// must be refused by the middleware and never reach the gateway.
func TestArtifactAppsRequireLoginThroughTheMiddleware(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	mux := http.NewServeMux()
	mux.HandleFunc(artifactAppsAPIPath, JWTAuthMiddlewareWithDB(nil)(handler.HandleApps))
	mux.HandleFunc(artifactAppsAPIPath+"/", JWTAuthMiddlewareWithDB(nil)(handler.HandleApps))

	requests := []*http.Request{
		httptest.NewRequest(http.MethodGet, "/api/artifacts/apps", nil),
		httptest.NewRequest(http.MethodPost, "/api/artifacts/apps", strings.NewReader(`{"id":"saturday-board","title":"t","publicKey":"ssh-ed25519 AAAA"}`)),
		httptest.NewRequest(http.MethodGet, "/api/artifacts/apps/saturday-board", nil),
		httptest.NewRequest(http.MethodDelete, "/api/artifacts/apps/saturday-board", nil),
		httptest.NewRequest(http.MethodPatch, "/api/artifacts/apps/saturday-board", strings.NewReader(`{"title":"Updated"}`)),
	}
	for _, request := range requests {
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, request)
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s status = %d, want 401 (body %s)", request.Method, request.URL.Path, recorder.Code, recorder.Body.String())
		}
	}
	if calls := gateway.recorded(); len(calls) != 0 {
		t.Errorf("unauthenticated requests reached the gateway: %+v", calls)
	}
}

// artifactAppsBotKeyStore authenticates a bot by API key and resolves the owner
// that key publishes for.
type artifactAppsBotKeyStore struct {
	*agentTestStore
	botKeys map[string]int64
}

func (s *artifactAppsBotKeyStore) GetBotByAPIKey(apiKey string) (int64, error) {
	return s.botKeys[apiKey], nil
}

// These routes also accept a bot API key. The application lands under the bot's
// owner, not under the bot: that owner is what the bot's sidebar and the
// platform's permission checks agree on, and it is why the second bot of the
// same person can find the first one's artifact. Nothing else in the suite
// covers that wiring, so a later tidy-up could put the routes back behind
// login-only auth and the failure would show up only as an application nobody
// can find.
func TestArtifactAppsAcceptABotKeyAndPublishForItsOwner(t *testing.T) {
	const (
		botKey  = "cc_16d_ownkey"
		botUID  = 365
		ownerID = 12
	)

	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	db := &artifactAppsBotKeyStore{
		agentTestStore: &agentTestStore{
			users:  map[int64]*types.User{botUID: {ID: botUID, Username: "bot-saturday", AccountType: types.AccountBot}},
			owners: map[int64]int64{botUID: ownerID},
		},
		botKeys: map[string]int64{botKey: botUID},
	}
	handler.SetStore(db)
	mux := http.NewServeMux()
	mux.HandleFunc(artifactAppsAPIPath, AuthMiddlewareWithDB(db)(handler.HandleApps))
	mux.HandleFunc(artifactAppsAPIPath+"/", AuthMiddlewareWithDB(db)(handler.HandleApps))

	post := func(key string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, artifactAppsAPIPath,
			strings.NewReader(`{"id":"saturday-board","title":"看板","publicKey":"ssh-ed25519 AAAA"}`))
		request.Header.Set("Content-Type", "application/json")
		if key != "" {
			request.Header.Set("Authorization", "ApiKey "+key)
		}
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, request)
		return recorder
	}

	if recorder := post(""); recorder.Code != http.StatusUnauthorized {
		t.Errorf("no credential: status = %d, want 401", recorder.Code)
	}
	// A well-formed key that is not in the database must not authenticate: the
	// uid inside it is a claim, not proof.
	if recorder := post(fmt.Sprintf("cc_%x_forged", botUID)); recorder.Code != http.StatusUnauthorized {
		t.Errorf("unknown key: status = %d, want 401", recorder.Code)
	}

	recorder := post(botKey)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("bot key: status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if forwarded["agent"] != fmt.Sprint(botUID) {
		t.Errorf("forwarded agent = %v, want the calling bot's own uid %d", forwarded["agent"], botUID)
	}
	if forwarded["ownerUid"] != fmt.Sprint(ownerID) {
		t.Errorf("forwarded ownerUid = %v, want the bot's owner %d", forwarded["ownerUid"], ownerID)
	}
}

// The registration path reads the application list before writing, to prove the
// id is not already somebody else's, so the write is the last call rather than
// the only one.
func artifactAppsWrite(t *testing.T, gateway *artifactAppsGateway) artifactAppsCall {
	t.Helper()
	calls := gateway.recorded()
	if len(calls) == 0 {
		t.Fatal("the gateway was never called")
	}
	last := calls[len(calls)-1]
	if last.method != http.MethodPost {
		t.Fatalf("last upstream call = %s %s, want POST", last.method, last.path)
	}
	return last
}

func TestArtifactAppsRegisterForwardsTheSessionOwner(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
		`{"id":"saturday-board","title":"我的看板","publicKey":"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA example","localPort":20000}`))

	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	calls := gateway.recorded()
	if len(calls) != 2 || calls[0].method != http.MethodGet {
		t.Fatalf("gateway calls = %+v, want an ownership lookup then the write", calls)
	}
	write := artifactAppsWrite(t, gateway)
	if write.path != artifactAppsGatewayPath {
		t.Errorf("upstream request = %s %s, want POST %s", write.method, write.path, artifactAppsGatewayPath)
	}
	if write.auth != "Bearer "+handler.token {
		t.Errorf("upstream authorization = %q", write.auth)
	}
	forwarded := artifactAppsForwarded(t, write)
	// Ownership is derived from the session, never the body.
	if forwarded["agent"] != "441" {
		t.Errorf("forwarded agent = %v, want the authenticated caller 441", forwarded["agent"])
	}
	if forwarded["ownerUid"] != "441" {
		t.Errorf("forwarded ownerUid = %v, want the authenticated human 441", forwarded["ownerUid"])
	}
	// A new entry starts public; private is an explicit owner choice.
	if forwarded["visibility"] != artifactAppVisibilityPublic {
		t.Errorf("forwarded visibility = %v, want %q", forwarded["visibility"], artifactAppVisibilityPublic)
	}
	if forwarded["id"] != "saturday-board" || forwarded["title"] != "我的看板" {
		t.Errorf("forwarded id/title = %v/%v", forwarded["id"], forwarded["title"])
	}
	if forwarded["publicKey"] != "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA example" {
		t.Errorf("forwarded publicKey = %v", forwarded["publicKey"])
	}
	if forwarded["localPort"] != float64(20000) {
		t.Errorf("forwarded localPort = %v (%T), want 20000", forwarded["localPort"], forwarded["localPort"])
	}
	for _, field := range []string{`"url"`, `"urls"`, `"remote_port"`, `"transport_url"`, `"status"`, `"owner_uid":"441"`, `"visibility":"public"`} {
		if !strings.Contains(recorder.Body.String(), field) {
			t.Errorf("response is missing %s: %s", field, recorder.Body.String())
		}
	}
	// remote_port is assigned by the gateway, so it must be the gateway's value.
	if !strings.Contains(recorder.Body.String(), `"remote_port":28193`) {
		t.Errorf("response does not carry the gateway's remote_port: %s", recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), `"url":"https://artifact.catsco.cc/saturday-board/"`) {
		t.Errorf("response does not carry the gateway's url: %s", recorder.Body.String())
	}
}

// A body that names a publisher or an owner of its own must not be able to
// publish under that account: the gateway routes the tunnel by `agent` and
// cannot verify either field.
func TestArtifactAppsRegisterIgnoresAnAgentInTheBody(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
		`{"id":"saturday-board","title":"看板","publicKey":"ssh-ed25519 AAAA","agent":"365","ownerUid":"365","localPort":20000}`))

	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	write := artifactAppsWrite(t, gateway)
	forwarded := artifactAppsForwarded(t, write)
	if forwarded["agent"] != "441" {
		t.Errorf("forwarded agent = %v, want the session's 441 rather than the body's 365", forwarded["agent"])
	}
	if forwarded["ownerUid"] != "441" {
		t.Errorf("forwarded ownerUid = %v, want the session's 441 rather than the body's 365", forwarded["ownerUid"])
	}
	if strings.Contains(string(write.body), "365") {
		t.Errorf("the body's identity leaked into the payload: %s", write.body)
	}
}

// localPort is optional, and an absent one must stay absent: the gateway treats
// a requested port as a demand, so sending 0 would not mean "no preference".
func TestArtifactAppsRegisterOmitsAnAbsentLocalPort(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
		`{"id":"saturday-board","title":"看板","publicKey":"ssh-ed25519 AAAA"}`))

	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if _, present := forwarded["localPort"]; present {
		t.Errorf("localPort = %v, want the field to be omitted", forwarded["localPort"])
	}
	if _, present := forwarded["maxBody"]; present {
		t.Errorf("maxBody = %v, want the field to be omitted", forwarded["maxBody"])
	}
}

func TestArtifactAppsRegisterTranslatesAllowedUploadLimits(t *testing.T) {
	for _, testCase := range []struct {
		megabytes int
		maxBody   string
	}{
		{megabytes: 1, maxBody: "1m"},
		{megabytes: 16, maxBody: "16m"},
		{megabytes: 64, maxBody: "64m"},
		{megabytes: 128, maxBody: "128m"},
		{megabytes: 256, maxBody: "256m"},
	} {
		t.Run(fmt.Sprintf("%dMiB", testCase.megabytes), func(t *testing.T) {
			gateway := newArtifactAppsGateway(t)
			handler := gateway.handler()
			recorder := httptest.NewRecorder()
			handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
				fmt.Sprintf(`{"id":"image-workbench","title":"图片工作台","publicKey":"ssh-ed25519 AAAA","uploadLimitMb":%d}`, testCase.megabytes)))

			if recorder.Code != http.StatusCreated {
				t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
			}
			forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
			if forwarded["maxBody"] != testCase.maxBody {
				t.Errorf("maxBody = %v (%T), want %q", forwarded["maxBody"], forwarded["maxBody"], testCase.maxBody)
			}
			if _, present := forwarded["uploadLimitMb"]; present {
				t.Errorf("platform-only uploadLimitMb leaked to gateway: %v", forwarded["uploadLimitMb"])
			}
		})
	}
}

func TestArtifactAppsRejectsBadInputWithoutCallingGateway(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	valid := `"title":"看板","publicKey":"ssh-ed25519 AAAA"`

	cases := []struct {
		name   string
		method string
		path   string
		uid    int64
		body   string
		want   int
	}{
		{name: "missing session", method: http.MethodPost, path: "/api/artifacts/apps", body: `{"id":"saturday-board","title":"t","publicKey":"k"}`, want: http.StatusUnauthorized},
		{name: "missing id", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{` + valid + `}`, want: http.StatusBadRequest},
		{name: "empty body", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: "", want: http.StatusBadRequest},
		{name: "broken json", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":`, want: http.StatusBadRequest},
		{name: "id with path", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"../etc",` + valid + `}`, want: http.StatusBadRequest},
		{name: "id uppercase", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"Saturday",` + valid + `}`, want: http.StatusBadRequest},
		{name: "id too long", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"` + strings.Repeat("a", 49) + `",` + valid + `}`, want: http.StatusBadRequest},
		{name: "id starting with a digit", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"1board",` + valid + `}`, want: http.StatusBadRequest},
		{name: "missing title", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"saturday-board","publicKey":"ssh-ed25519 AAAA"}`, want: http.StatusBadRequest},
		{name: "title with a newline", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"saturday-board","title":"a\nb","publicKey":"ssh-ed25519 AAAA"}`, want: http.StatusBadRequest},
		{name: "publicKey with a newline", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"saturday-board","title":"看板","publicKey":"ssh-ed25519 AAAA\nevil"}`, want: http.StatusBadRequest},
		{name: "localPort zero", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"saturday-board",` + valid + `,"localPort":0}`, want: http.StatusBadRequest},
		{name: "localPort too large", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"saturday-board",` + valid + `,"localPort":65536}`, want: http.StatusBadRequest},
		{name: "upload limit outside the allowlist", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"saturday-board",` + valid + `,"uploadLimitMb":17}`, want: http.StatusBadRequest},
		{name: "upload limit zero", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"saturday-board",` + valid + `,"uploadLimitMb":0}`, want: http.StatusBadRequest},
		{name: "body too large", method: http.MethodPost, path: "/api/artifacts/apps", uid: 441, body: `{"id":"saturday-board",` + valid + `,"comment":"` + strings.Repeat("c", artifactAppsMaxBody) + `"}`, want: http.StatusRequestEntityTooLarge},
		{name: "item with a malformed id", method: http.MethodGet, path: "/api/artifacts/apps/Saturday", uid: 441, want: http.StatusNotFound},
		{name: "item with a nested path", method: http.MethodGet, path: "/api/artifacts/apps/%2e%2e%2fetc", uid: 441, want: http.StatusNotFound},
		{name: "item with a trailing slash", method: http.MethodGet, path: "/api/artifacts/apps/saturday-board/", uid: 441, want: http.StatusNotFound},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			handler.HandleApps(recorder, artifactAppsRequest(testCase.uid, testCase.method, testCase.path, testCase.body))
			if recorder.Code != testCase.want {
				t.Fatalf("status = %d, want %d (body %s)", recorder.Code, testCase.want, recorder.Body.String())
			}
		})
	}
	if calls := gateway.recorded(); len(calls) != 0 {
		t.Errorf("gateway was called %d times for input it could have rejected: %+v", len(calls), calls)
	}
}

func TestArtifactAppsListReturnsOnlyTheCallersApps(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(
		artifactApp{ID: "mine", Title: "我的看板", Agent: "441", RemotePort: 28193, URL: "https://artifact.catsco.cc/mine/"},
		artifactApp{ID: "theirs", Title: "别人的看板", Agent: "365", RemotePort: 28194, URL: "https://artifact.catsco.cc/theirs/"},
	)
	handler := gateway.handler()
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodGet, "/api/artifacts/apps", ""))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var payload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("response is not JSON: %s", recorder.Body.String())
	}
	if len(payload.Apps) != 1 || payload.Apps[0].ID != "mine" {
		t.Fatalf("apps = %+v, want only the caller's own", payload.Apps)
	}
	if payload.Apps[0].RemotePort != 28193 || payload.Apps[0].URL != "https://artifact.catsco.cc/mine/" {
		t.Errorf("app = %+v, want the gateway's own port and url", payload.Apps[0])
	}
	if strings.Contains(recorder.Body.String(), "theirs") {
		t.Errorf("another account's application leaked: %s", recorder.Body.String())
	}
}

// Registration can also be an update, and the gateway replaces an entry by id
// alone — it has no account of its own to check against. That is the same reason
// DELETE proves ownership first: without it any signed-in caller could move
// another account's application, and the public key its tunnel is built from,
// onto itself.
func TestArtifactAppsRegisterRefusesAnotherAccountsID(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(
		artifactApp{ID: "taken", Agent: "365", RemotePort: 28194, URL: "https://artifact.catsco.cc/taken/"},
		artifactApp{ID: "mine", Agent: "441", RemotePort: 28193, URL: "https://artifact.catsco.cc/mine/"},
	)
	handler := gateway.handler()
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
		`{"id":"taken","title":"我的看板","publicKey":"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA example"}`))

	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	// The same answer GET and DELETE give, so this route cannot be used to tell
	// "somebody else has it" from "nothing has it".
	if !strings.Contains(recorder.Body.String(), "artifact_app_not_found") {
		t.Errorf("body = %s", recorder.Body.String())
	}
	// Proving ownership is a read: nothing may reach the gateway's write path.
	for _, call := range gateway.recorded() {
		if call.method != http.MethodGet {
			t.Errorf("forwarded %s %s, want only the ownership lookup", call.method, call.path)
		}
	}

	// The caller's own id is an update, not a conflict.
	before := len(gateway.recorded())
	own := httptest.NewRecorder()
	handler.HandleApps(own, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
		`{"id":"mine","title":"我的看板","publicKey":"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA example"}`))
	if own.Code != http.StatusCreated {
		t.Fatalf("re-publishing the caller's own application: status = %d, body = %s", own.Code, own.Body.String())
	}
	if len(gateway.recorded()) != before+2 {
		t.Errorf("gateway calls = %d, want a lookup and a write", len(gateway.recorded())-before)
	}
}

// A rename must not force a key rotation. The stored key cannot be read back, so
// an update that does not name one keeps whatever is registered — that decision
// lives at the gateway, which is why the field is simply left out here.
func TestArtifactAppsRegisterOmitsAnAbsentPublicKey(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "saturday-board", Agent: "441", RemotePort: 28193, URL: "https://artifact.catsco.cc/saturday-board/"})
	handler := gateway.handler()
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
		`{"id":"saturday-board","title":"只改标题"}`))

	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if _, present := forwarded["publicKey"]; present {
		t.Errorf("publicKey = %v, want the field to be omitted", forwarded["publicKey"])
	}
	if forwarded["title"] != "只改标题" {
		t.Errorf("forwarded title = %v", forwarded["title"])
	}
}

func TestArtifactAppsRefusesAnotherAccountsApp(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(
		artifactApp{ID: "theirs", Agent: "365", RemotePort: 28194, URL: "https://artifact.catsco.cc/theirs/"},
		artifactApp{ID: "mine", Agent: "441", RemotePort: 28193, URL: "https://artifact.catsco.cc/mine/"},
	)
	handler := gateway.handler()

	for _, testCase := range []struct {
		name   string
		method string
		path   string
	}{
		{name: "read someone else's app", method: http.MethodGet, path: "/api/artifacts/apps/theirs"},
		{name: "delete someone else's app", method: http.MethodDelete, path: "/api/artifacts/apps/theirs"},
		{name: "read an app that does not exist", method: http.MethodGet, path: "/api/artifacts/apps/unknown-board"},
		{name: "delete an app that does not exist", method: http.MethodDelete, path: "/api/artifacts/apps/unknown-board"},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			handler.HandleApps(recorder, artifactAppsRequest(441, testCase.method, testCase.path, ""))
			if recorder.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want 404 (body %s)", recorder.Code, recorder.Body.String())
			}
		})
	}

	// The gateway's delete is not owner-scoped, so a refused delete must never
	// have been forwarded at all.
	for _, call := range gateway.recorded() {
		if call.method == http.MethodDelete {
			t.Errorf("a delete reached the gateway: %+v", call)
		}
	}
}

func TestArtifactAppsDeleteRemovesTheCallersOwnApp(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "saturday-board", Agent: "441", RemotePort: 28193, URL: "https://artifact.catsco.cc/saturday-board/"})
	handler := gateway.handler()
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodDelete, "/api/artifacts/apps/saturday-board", ""))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), `"status":"removed"`) || !strings.Contains(recorder.Body.String(), `"id":"saturday-board"`) {
		t.Errorf("body = %s", recorder.Body.String())
	}
	calls := gateway.recorded()
	if len(calls) != 2 {
		t.Fatalf("gateway calls = %d, want a ownership lookup then a delete: %+v", len(calls), calls)
	}
	if calls[0].method != http.MethodGet {
		t.Errorf("first call = %s %s, want the ownership lookup", calls[0].method, calls[0].path)
	}
	if calls[1].method != http.MethodDelete || calls[1].path != artifactAppsGatewayPath+"/saturday-board" {
		t.Errorf("second call = %s %s, want DELETE %s/saturday-board", calls[1].method, calls[1].path, artifactAppsGatewayPath)
	}
}

func TestArtifactAppsMapsGatewayFailures(t *testing.T) {
	cases := []struct {
		name       string
		upstream   int
		body       string
		wantStatus int
		wantBody   string
	}{
		{
			name: "validation error is relayed", upstream: http.StatusBadRequest,
			body: `{"error":"localPort 20000 is already in use by another application"}`, wantStatus: http.StatusBadRequest,
			wantBody: "localPort 20000 is already in use by another application",
		},
		{
			name: "validation error without a message", upstream: http.StatusBadRequest,
			body: `{"oops":true}`, wantStatus: http.StatusBadRequest, wantBody: "artifact_request_invalid",
		},
		{name: "unknown application", upstream: http.StatusNotFound, body: `{"error":"unknown app"}`, wantStatus: http.StatusNotFound, wantBody: "artifact_app_not_found"},
		{name: "our token rejected", upstream: http.StatusUnauthorized, body: `{"error":"unauthorized"}`, wantStatus: http.StatusBadGateway, wantBody: "artifact_gateway_unauthorized"},
		{name: "our token forbidden", upstream: http.StatusForbidden, body: `{"error":"forbidden"}`, wantStatus: http.StatusBadGateway, wantBody: "artifact_gateway_unauthorized"},
		{name: "gateway failure", upstream: http.StatusInternalServerError, body: `{}`, wantStatus: http.StatusBadGateway, wantBody: "artifact_gateway_unavailable"},
		{name: "gateway overloaded", upstream: http.StatusServiceUnavailable, body: `{}`, wantStatus: http.StatusBadGateway, wantBody: "artifact_gateway_unavailable"},
		{name: "invalid success payload", upstream: http.StatusCreated, body: `{"id":`, wantStatus: http.StatusBadGateway, wantBody: "artifact_gateway_unavailable"},
		{name: "success payload without an id", upstream: http.StatusCreated, body: `{"status":"registered"}`, wantStatus: http.StatusBadGateway, wantBody: "artifact_gateway_unavailable"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			gateway := newArtifactAppsGateway(t)
			gateway.setRespond(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(testCase.upstream)
				_, _ = w.Write([]byte(testCase.body))
			})
			recorder := httptest.NewRecorder()
			gateway.handler().HandleApps(recorder, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
				`{"id":"saturday-board","title":"看板","publicKey":"ssh-ed25519 AAAA"}`))
			if recorder.Code != testCase.wantStatus {
				t.Fatalf("status = %d, want %d (body %s)", recorder.Code, testCase.wantStatus, recorder.Body.String())
			}
			if !strings.Contains(recorder.Body.String(), testCase.wantBody) {
				t.Errorf("body = %s, want %s", recorder.Body.String(), testCase.wantBody)
			}
			// Our own credential problem must never look like the caller's.
			if testCase.upstream == http.StatusUnauthorized || testCase.upstream == http.StatusForbidden {
				if strings.Contains(recorder.Body.String(), `"error":"unauthorized"`) {
					t.Errorf("the gateway's own 401 was passed on as a caller problem: %s", recorder.Body.String())
				}
			}
		})
	}
}

// A list that fails must not be answered as "you have no applications".
func TestArtifactAppsListFailureIsNotAnEmptyList(t *testing.T) {
	for _, testCase := range []struct {
		name     string
		upstream int
		body     string
	}{
		{name: "gateway failure", upstream: http.StatusInternalServerError, body: `{"error":"boom"}`},
		{name: "unreadable list", upstream: http.StatusOK, body: `{"apps":"not-a-list"}`},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			gateway := newArtifactAppsGateway(t)
			gateway.setRespond(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(testCase.upstream)
				_, _ = w.Write([]byte(testCase.body))
			})
			recorder := httptest.NewRecorder()
			gateway.handler().HandleApps(recorder, artifactAppsRequest(441, http.MethodGet, "/api/artifacts/apps", ""))
			if recorder.Code != http.StatusBadGateway {
				t.Fatalf("status = %d, want 502 (body %s)", recorder.Code, recorder.Body.String())
			}
			if !strings.Contains(recorder.Body.String(), "artifact_gateway_unavailable") {
				t.Errorf("body = %s", recorder.Body.String())
			}
		})
	}
}

func TestArtifactAppsMapsAGatewayTimeout(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setDelay(200 * time.Millisecond)
	handler := &ArtifactAppsHandler{
		gatewayURL: gateway.server.URL,
		token:      "test-gateway-token-0123456789abcdef",
		httpClient: &http.Client{Timeout: 20 * time.Millisecond},
		db:         artifactAppsAccounts(),
	}
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(441, http.MethodPost, "/api/artifacts/apps",
		`{"id":"saturday-board","title":"看板","publicKey":"ssh-ed25519 AAAA"}`))
	if recorder.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502 (body %s)", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "artifact_gateway_unavailable") {
		t.Errorf("body = %s", recorder.Body.String())
	}
}

func TestArtifactAppsRoutesOwnTheAppsPrefix(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "mine", Agent: "441", RemotePort: 28193, URL: "https://artifact.catsco.cc/mine/"})
	handler := gateway.handler()

	// The same registration server/cmd/server.go performs, next to the existing
	// artifact routes: registering these on one mux must not conflict with the
	// /api/artifacts/ subtree, and the more specific patterns must win.
	mux := http.NewServeMux()
	subtree := func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusTeapot, map[string]string{"error": "artifact subtree"})
	}
	mux.HandleFunc("/api/artifacts", subtree)
	mux.HandleFunc("/api/artifacts/", subtree)
	mux.HandleFunc(artifactAppsAPIPath, handler.HandleApps)
	mux.HandleFunc(artifactAppsAPIPath+"/", handler.HandleApps)

	cases := []struct {
		name       string
		method     string
		path       string
		wantStatus int
		wantAllow  string
	}{
		{name: "collection reaches the apps handler", method: http.MethodGet, path: "/api/artifacts/apps", wantStatus: http.StatusOK},
		{name: "collection with a trailing slash", method: http.MethodGet, path: "/api/artifacts/apps/", wantStatus: http.StatusOK},
		{name: "item reaches the apps handler", method: http.MethodGet, path: "/api/artifacts/apps/mine", wantStatus: http.StatusOK},
		{name: "unsupported collection method", method: http.MethodPut, path: "/api/artifacts/apps", wantStatus: http.StatusMethodNotAllowed, wantAllow: "GET, POST"},
		{name: "unsupported item method", method: http.MethodPut, path: "/api/artifacts/apps/mine", wantStatus: http.StatusMethodNotAllowed, wantAllow: "GET, DELETE, PATCH"},
		{name: "the artifact subtree is untouched", method: http.MethodGet, path: "/api/artifacts/saturday-demo", wantStatus: http.StatusTeapot},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			mux.ServeHTTP(recorder, artifactAppsRequest(441, testCase.method, testCase.path, ""))
			if recorder.Code != testCase.wantStatus {
				t.Fatalf("status = %d, want %d (body %s)", recorder.Code, testCase.wantStatus, recorder.Body.String())
			}
			if testCase.wantAllow != "" && recorder.Header().Get("Allow") != testCase.wantAllow {
				t.Errorf("Allow = %q, want %q", recorder.Header().Get("Allow"), testCase.wantAllow)
			}
		})
	}
}

func TestArtifactAppsItemID(t *testing.T) {
	valid := map[string]string{
		"/api/artifacts/apps/saturday-board": "saturday-board",
		"/api/artifacts/apps/a":              "a",
	}
	for path, want := range valid {
		got, ok := artifactAppsItemID(path)
		if !ok || got != want {
			t.Errorf("artifactAppsItemID(%q) = %q/%v, want %q", path, got, ok, want)
		}
	}
	for _, path := range []string{
		"/api/artifacts/apps",
		"/api/artifacts/apps/",
		"/api/artifacts/apps/saturday-board/",
		"/api/artifacts/apps/../etc",
		"/api/artifacts/apps/Saturday",
		"/api/artifacts/apps/a/b",
	} {
		if got, ok := artifactAppsItemID(path); ok {
			t.Errorf("artifactAppsItemID(%q) = %q, want a refusal", path, got)
		}
	}
}

// §12.1 1: the same person's two bots share one namespace. The second bot can
// list and update what the first one published, and the first one stays the
// recorded publisher.
func TestArtifactAppsSecondBotOfTheSameOwnerListsAndUpdates(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.users[43] = &types.User{ID: 43, AccountType: types.AccountBot}
	db.owners[43] = 7
	db.messages = []*types.Message{{ID: 12, TopicID: "p2p_7_42", FromUID: 7}}
	handler.SetStore(db)

	published := httptest.NewRecorder()
	handler.HandleApps(published, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"首发","publicKey":"ssh-ed25519 AAAA","source_topic_id":"p2p_7_42","source_message_id":12}`))
	if published.Code != http.StatusCreated {
		t.Fatalf("publish status = %d, body = %s", published.Code, published.Body.String())
	}
	forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if forwarded["agent"] != "42" || forwarded["ownerUid"] != "7" || forwarded["visibility"] != artifactAppVisibilityPublic {
		t.Fatalf("published identity = %v", forwarded)
	}
	if item := db.items["board"]; item.OwnerUID != 7 || item.AgentUID != 42 || item.CreatorUID != 7 {
		t.Fatalf("metadata = %+v, want owner 7 / agent 42 / creator 7", item)
	}

	// The gateway now stores the entry as the platform described it.
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPublic, Title: "首发"})

	listed := httptest.NewRecorder()
	handler.HandleApps(listed, artifactAppsRequest(43, http.MethodGet, "/api/artifacts/apps", ""))
	if listed.Code != http.StatusOK {
		t.Fatalf("list status = %d, body = %s", listed.Code, listed.Body.String())
	}
	var payload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Apps) != 1 || payload.Apps[0].ID != "board" {
		t.Fatalf("second bot's list = %+v, want the first bot's artifact", payload.Apps)
	}
	if payload.Apps[0].Agent != "42" || payload.Apps[0].OwnerUID != "7" {
		t.Fatalf("listed identity = %+v", payload.Apps[0])
	}

	updated := httptest.NewRecorder()
	handler.HandleApps(updated, artifactAppsRequest(43, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"第二版","publicKey":"ssh-ed25519 BBBB"}`))
	if updated.Code != http.StatusCreated {
		t.Fatalf("update status = %d, body = %s", updated.Code, updated.Body.String())
	}
	forwarded = artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if forwarded["agent"] != "42" {
		t.Errorf("update rewrote the first publisher: %v", forwarded["agent"])
	}
	if ownerUid, present := forwarded["ownerUid"]; present {
		t.Errorf("update sent ownerUid = %v for an entry that already names one; the gateway keeps it and refuses a different one", ownerUid)
	}
	if _, present := forwarded["visibility"]; present {
		t.Errorf("update sent visibility again: %v", forwarded["visibility"])
	}
	if item := db.items["board"]; item.AgentUID != 42 || item.OwnerUID != 7 {
		t.Errorf("update rewrote metadata provenance: %+v", item)
	}
}

// A conversation's sidebar lists what its Agent published, which is not the same
// question as what the person behind the Agent owns: the person window stays the
// answer for the Applications page and for app_open.
func TestArtifactAppsPublisherViewSelectsOnlyThatAgentsApplications(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(
		artifactApp{ID: "first-bot-a", Agent: "42", OwnerUID: "7", Title: "A"},
		artifactApp{ID: "first-bot-b", Agent: "42", OwnerUID: "7", Title: "B"},
		artifactApp{ID: "second-bot", Agent: "43", OwnerUID: "7", Title: "C"},
		artifactApp{ID: "friend-bot", Agent: "44", OwnerUID: "9", Title: "D"},
		// The row a publication without a recorded creator leaves behind: the
		// gateway names the Agent, and nobody owns the entry.
		artifactApp{ID: "orphan-bot", Agent: "42", OwnerUID: "42", Title: "E"},
		// An Agent whose bot_config row is gone: it has no owner to resolve, and
		// its applications are still the ones it published.
		artifactApp{ID: "configless-bot", Agent: "45", OwnerUID: "7", Title: "F"},
	)
	db := newAppMetadataTestStore()
	db.users[43] = &types.User{ID: 43, AccountType: types.AccountBot}
	db.owners[43] = 7
	db.items["orphan-bot"] = store.ArtifactAppMetadata{AppID: "orphan-bot", AgentUID: 42, OwnerUID: 42, Title: "E"}
	// A friend's Agent: the caller may read what it published, not manage it.
	db.users[44] = &types.User{ID: 44, AccountType: types.AccountBot}
	db.owners[44] = 9
	db.friendPairs[agentPairKey(7, 44)] = true
	db.users[45] = &types.User{ID: 45, AccountType: types.AccountBot}
	db.friendPairs[agentPairKey(7, 45)] = true
	handler := gateway.handler()
	handler.SetStore(db)

	ids := func(uid int64, path string) (int, []string) {
		t.Helper()
		recorder := httptest.NewRecorder()
		handler.HandleApps(recorder, artifactAppsRequest(uid, http.MethodGet, path, ""))
		var payload struct {
			Apps []artifactApp `json:"apps"`
		}
		json.Unmarshal(recorder.Body.Bytes(), &payload)
		got := make([]string, 0, len(payload.Apps))
		for _, app := range payload.Apps {
			got = append(got, app.ID)
		}
		return recorder.Code, got
	}

	// An entry nobody owns remains part of the Agent that published it: the
	// conversation still lists it, which is the only place it can appear.
	if code, got := ids(7, "/api/artifacts/apps?publisher=42"); code != http.StatusOK || strings.Join(got, ",") != "first-bot-a,first-bot-b,orphan-bot" {
		t.Fatalf("publisher view = %d %v, want the first bot's applications", code, got)
	}
	unowned := httptest.NewRecorder()
	handler.HandleApps(unowned, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps?publisher=42", ""))
	var unownedView struct {
		Apps []artifactApp `json:"apps"`
	}
	json.Unmarshal(unowned.Body.Bytes(), &unownedView)
	for _, app := range unownedView.Apps {
		if app.ID == "orphan-bot" && app.CanManage {
			t.Fatalf("an entry nobody owns became manageable: %+v", app)
		}
	}
	// The person's own catalogue is unchanged: it is what the Applications page
	// asks for, and it spans both bots.
	if code, got := ids(7, "/api/artifacts/apps"); code != http.StatusOK || len(got) != 4 {
		t.Fatalf("person catalogue = %d %v, want every entry of theirs", code, got)
	}
	// A friend's Agent shows what it published, and those entries stay theirs to
	// manage: the caller sees the card, not the edit action.
	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps?publisher=44", ""))
	var friendView struct {
		Apps []artifactApp `json:"apps"`
	}
	json.Unmarshal(recorder.Body.Bytes(), &friendView)
	if recorder.Code != http.StatusOK || len(friendView.Apps) != 1 || friendView.Apps[0].ID != "friend-bot" {
		t.Fatalf("friend publisher view = %d %+v, want the friend's application", recorder.Code, friendView.Apps)
	}
	if friendView.Apps[0].CanManage {
		t.Fatalf("a friend's application became manageable: %+v", friendView.Apps[0])
	}
	// An Agent whose bot_config row is gone has no owner to resolve; the list
	// must still answer with what it published.
	if code, got := ids(7, "/api/artifacts/apps?publisher=45"); code != http.StatusOK || strings.Join(got, ",") != "configless-bot" {
		t.Fatalf("configless publisher view = %d %v, want its application", code, got)
	}
	// Selecting another account's Agent is refused, the same as the agent window.
	if code, _ := ids(99, "/api/artifacts/apps?publisher=42"); code != http.StatusForbidden {
		t.Fatalf("stranger publisher view = %d, want 403", code)
	}
}

// §12.1 3: another person can neither see nor change the artifact.
func TestArtifactAppsOtherOwnerCannotListUpdateOrDelete(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Title: "Owner's"})
	handler := gateway.handler()
	handler.SetStore(newAppMetadataTestStore())

	listed := httptest.NewRecorder()
	handler.HandleApps(listed, artifactAppsRequest(8, http.MethodGet, "/api/artifacts/apps", ""))
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), `"apps":[]`) {
		t.Fatalf("other owner's list = %d %s, want an empty list", listed.Code, listed.Body.String())
	}

	for _, testCase := range []struct {
		name   string
		method string
		path   string
		body   string
		want   int
	}{
		{"read", http.MethodGet, "/api/artifacts/apps/board", "", http.StatusNotFound},
		{"delete", http.MethodDelete, "/api/artifacts/apps/board", "", http.StatusNotFound},
		{"presentation", http.MethodPatch, "/api/artifacts/apps/board", `{"title":"stolen"}`, http.StatusNotFound},
		{"register", http.MethodPost, "/api/artifacts/apps", `{"id":"board","title":"stolen","publicKey":"ssh-ed25519 AAAA"}`, http.StatusNotFound},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			handler.HandleApps(recorder, artifactAppsRequest(8, testCase.method, testCase.path, testCase.body))
			if recorder.Code != testCase.want {
				t.Fatalf("status = %d, want %d (body %s)", recorder.Code, testCase.want, recorder.Body.String())
			}
		})
	}
	for _, call := range gateway.recorded() {
		if call.method != http.MethodGet {
			t.Fatalf("another owner reached a gateway write: %+v", call)
		}
	}
}

// §12.1 8: a friend may query the list through an accessible Agent but gains no
// management power.
func TestArtifactAppsFriendCanListButNotManage(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Title: "Owner's"})
	handler := gateway.handler()
	handler.SetStore(newAppMetadataTestStore())

	listed := httptest.NewRecorder()
	handler.HandleApps(listed, artifactAppsRequest(8, http.MethodGet, "/api/artifacts/apps?agent=42", ""))
	if listed.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", listed.Code, listed.Body.String())
	}
	var payload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Apps) != 1 || payload.Apps[0].CanManage {
		t.Fatalf("friend list = %+v, want the artifact without management", payload.Apps)
	}

	patch := httptest.NewRecorder()
	handler.HandleApps(patch, artifactAppsRequest(8, http.MethodPatch, "/api/artifacts/apps/board", `{"title":"stolen"}`))
	if patch.Code != http.StatusNotFound {
		t.Fatalf("friend patch status = %d, want 404", patch.Code)
	}
	removal := httptest.NewRecorder()
	handler.HandleApps(removal, artifactAppsRequest(8, http.MethodDelete, "/api/artifacts/apps/board", ""))
	if removal.Code != http.StatusNotFound {
		t.Fatalf("friend delete status = %d, want 404", removal.Code)
	}
}

// §12.1 9: ownership is fixed at publication, so a bot changing hands does not
// move the artifact.
func TestArtifactAppsOwnershipFollowsThePublicationNotTheBot(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "7", Title: "Owner's"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.owners[42] = 8 // the bot moved to another account
	handler.SetStore(db)

	original := httptest.NewRecorder()
	handler.HandleApps(original, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps", ""))
	if original.Code != http.StatusOK || !strings.Contains(original.Body.String(), `"id":"board"`) {
		t.Fatalf("original owner lost the artifact: %d %s", original.Code, original.Body.String())
	}

	inherited := httptest.NewRecorder()
	handler.HandleApps(inherited, artifactAppsRequest(8, http.MethodGet, "/api/artifacts/apps", ""))
	if inherited.Code != http.StatusOK || !strings.Contains(inherited.Body.String(), `"apps":[]`) {
		t.Fatalf("new bot owner inherited the artifact: %d %s", inherited.Code, inherited.Body.String())
	}

	register := httptest.NewRecorder()
	handler.HandleApps(register, artifactAppsRequest(8, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"stolen","publicKey":"ssh-ed25519 AAAA"}`))
	if register.Code != http.StatusNotFound {
		t.Fatalf("register status = %d, want 404", register.Code)
	}
}

// §14.6's last resort: an entry without owner_uid and with no ownership on
// record belongs to whoever owns its first publisher now, and the next
// registration writes that owner down.
func TestArtifactAppsLegacyEntryFallsBackToThePublishersCurrentOwner(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Legacy"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.owners[42] = 8
	handler.SetStore(db)

	listed := httptest.NewRecorder()
	handler.HandleApps(listed, artifactAppsRequest(8, http.MethodGet, "/api/artifacts/apps", ""))
	if listed.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", listed.Code, listed.Body.String())
	}
	var payload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Apps) != 1 || payload.Apps[0].OwnerUID != "" {
		t.Fatalf("legacy entry = %+v, want the entry under owner 8 with no recorded owner_uid", payload.Apps)
	}
	if payload.Apps[0].Visibility != artifactAppVisibilityPublic {
		t.Fatalf("legacy entry visibility = %q, want public", payload.Apps[0].Visibility)
	}
	// The key stays in the JSON, empty, so a client can tell "not recorded" from
	// "field not sent at all".
	if !strings.Contains(listed.Body.String(), `"owner_uid":""`) {
		t.Fatalf("legacy entry dropped the owner_uid key: %s", listed.Body.String())
	}

	updated := httptest.NewRecorder()
	handler.HandleApps(updated, artifactAppsRequest(8, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"Legacy","publicKey":"ssh-ed25519 AAAA"}`))
	if updated.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", updated.Code, updated.Body.String())
	}
	forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if forwarded["ownerUid"] != "8" || forwarded["agent"] != "42" {
		t.Fatalf("legacy upgrade identity = %v, want owner 8 / agent 42", forwarded)
	}
}

// §9.1: ownership is fixed at publication. A legacy entry records no owner in
// the gateway, so the ownership the platform recorded when it was published is
// what it keeps — the bot moving to another account must not take it along, and
// the new owner must be refused as a stranger rather than answered 503 for a row
// it cannot claim.
func TestArtifactAppsLegacyEntryKeepsTheOwnershipTheBackfillRecorded(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Legacy"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.owners[42] = 8 // the publishing bot has since moved to account 8
	db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: 7, CreatorUID: 7, Title: "Legacy"}
	handler.SetStore(db)

	listed := httptest.NewRecorder()
	handler.HandleApps(listed, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps", ""))
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), `"id":"board"`) {
		t.Fatalf("the owner lost the artifact: %d %s", listed.Code, listed.Body.String())
	}

	inherited := httptest.NewRecorder()
	handler.HandleApps(inherited, artifactAppsRequest(8, http.MethodGet, "/api/artifacts/apps", ""))
	if inherited.Code != http.StatusOK || strings.Contains(inherited.Body.String(), `"id":"board"`) {
		t.Fatalf("the bot's new owner inherited the artifact: %d %s", inherited.Code, inherited.Body.String())
	}

	patch := httptest.NewRecorder()
	handler.HandleApps(patch, artifactAppsRequest(8, http.MethodPatch, "/api/artifacts/apps/board", `{"title":"stolen"}`))
	if patch.Code != http.StatusNotFound {
		t.Fatalf("patch status = %d, want 404: %s", patch.Code, patch.Body.String())
	}

	edit := httptest.NewRecorder()
	handler.HandleApps(edit, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board", `{"title":"Renamed"}`))
	if edit.Code != http.StatusOK {
		t.Fatalf("owner edit status = %d, want 200: %s", edit.Code, edit.Body.String())
	}
}

// A publishing bot whose config names no owner — owner_id cleared, or never
// written — used to take the artifact with it: attribution stopped at the bot, so
// the application appeared in nobody's catalogue and nobody could manage it. The
// account that asked for the publication is the only person the record names, so
// it inherits the artifact until an operator records the owner that was lost.
func TestArtifactAppsOwnerlessPublisherFallsBackToTheCreator(t *testing.T) {
	for _, tc := range []struct {
		name          string
		owners        map[int64]int64
		recordedOwner int64
		gatewayOwner  string
	}{
		// bot_config.owner_id is NULL: GetBotOwner answers zero.
		{"bot without an owner", map[int64]int64{42: 0}, 0, ""},
		// The config row is gone entirely: GetBotOwner answers an error.
		{"publisher without a config row", map[int64]int64{}, 0, ""},
		// What the startup backfill writes: COALESCE(owner_id, agent_uid), so the
		// recorded owner of an ownerless publisher is the publisher itself.
		{"owner backfilled to the publisher itself", map[int64]int64{42: 0}, 42, ""},
		// What a publication through the new platform writes: ownerUid is the
		// owner it derived, which is the publisher when it had none.
		{"gateway recorded the publisher as owner", map[int64]int64{42: 0}, 0, "42"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gateway := newArtifactAppsGateway(t)
			gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: tc.gatewayOwner, Title: "Legacy"})
			db := newAppMetadataTestStore()
			db.owners = tc.owners
			db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: tc.recordedOwner, CreatorUID: 8, Title: "Legacy"}
			handler := gateway.handler()
			handler.SetStore(db)

			listed := httptest.NewRecorder()
			handler.HandleApps(listed, artifactAppsRequest(8, http.MethodGet, "/api/artifacts/apps", ""))
			if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), `"id":"board"`) {
				t.Fatalf("the creator lost the artifact: %d %s", listed.Code, listed.Body.String())
			}
			other := httptest.NewRecorder()
			handler.HandleApps(other, artifactAppsRequest(9, http.MethodGet, "/api/artifacts/apps", ""))
			if other.Code != http.StatusOK || strings.Contains(other.Body.String(), `"id":"board"`) {
				t.Fatalf("an unrelated account inherited the artifact: %d %s", other.Code, other.Body.String())
			}

			// Management follows the same answer, and the edit records the owner the
			// fallback attributed so the row stops depending on the inference.
			edit := httptest.NewRecorder()
			handler.HandleApps(edit, artifactAppsRequest(8, http.MethodPatch, "/api/artifacts/apps/board", `{"title":"Renamed"}`))
			if edit.Code != http.StatusOK {
				t.Fatalf("creator edit status = %d, want 200: %s", edit.Code, edit.Body.String())
			}
			if db.items["board"].OwnerUID != 8 {
				t.Fatalf("edit recorded owner %d, want 8", db.items["board"].OwnerUID)
			}
			stranger := httptest.NewRecorder()
			handler.HandleApps(stranger, artifactAppsRequest(9, http.MethodPatch, "/api/artifacts/apps/board", `{"title":"Stolen"}`))
			if stranger.Code != http.StatusNotFound {
				t.Fatalf("stranger patch status = %d, want 404: %s", stranger.Code, stranger.Body.String())
			}
		})
	}
}

// The fallback has to stop somewhere: an application whose publisher has no owner
// and whose creator was never recorded stays out of every catalogue. It is
// unowned rather than lent out, and the pre-rollout query is what lists it. The
// recorded owner being the publisher itself — what the backfill writes — must not
// turn into an attribute to the first account that happens to own the bot later.
func TestArtifactAppsUnrecordedCreatorStaysUnattributed(t *testing.T) {
	for _, owner := range []int64{0, 42} {
		gateway := newArtifactAppsGateway(t)
		gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Legacy"})
		db := newAppMetadataTestStore()
		db.owners = map[int64]int64{42: 0}
		db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: owner, Title: "Legacy"}
		handler := gateway.handler()
		handler.SetStore(db)

		listed := httptest.NewRecorder()
		handler.HandleApps(listed, artifactAppsRequest(8, http.MethodGet, "/api/artifacts/apps", ""))
		if listed.Code != http.StatusOK || strings.Contains(listed.Body.String(), `"id":"board"`) {
			t.Fatalf("an unowned artifact (recorded owner %d) was lent to somebody: %d %s", owner, listed.Code, listed.Body.String())
		}
	}
}

// §9.8: a recorded ownership outlives the bot that published the application, so
// deleting the publisher does not make the artifact disappear: the owner still
// lists it through their remaining bots and still manages it from their own
// session. This is the row a publication after this change writes, and the row an
// operator correction can write; the backfill cannot produce it for a bot that
// was already deleted, which is what the rollout notes tell operators to review.
func TestArtifactAppsLegacyEntrySurvivesThePublishersDeletion(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Legacy"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	delete(db.users, 42)
	db.owners[45] = 7
	db.users[45] = &types.User{ID: 45, AccountType: types.AccountBot}
	db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: 7, CreatorUID: 7, Title: "Legacy"}
	handler.SetStore(db)

	listed := httptest.NewRecorder()
	handler.HandleApps(listed, artifactAppsRequest(45, http.MethodGet, "/api/artifacts/apps", ""))
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), `"id":"board"`) {
		t.Fatalf("the owner's remaining bot cannot see the artifact: %d %s", listed.Code, listed.Body.String())
	}

	edit := httptest.NewRecorder()
	handler.HandleApps(edit, artifactAppsRequest(7, http.MethodPatch, "/api/artifacts/apps/board", `{"title":"Renamed"}`))
	if edit.Code != http.StatusOK {
		t.Fatalf("edit status = %d, want 200: %s", edit.Code, edit.Body.String())
	}
}

// The ownership record can be unreadable while the gateway list is fine. That is
// a fault, not "you do not own it": a single-application route must say so
// instead of answering 404 for an artifact that is still there.
func TestArtifactAppsSingleAppRouteReportsAnUnreadableOwnershipRecord(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "Legacy"})
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: 7, Title: "Legacy"}
	db.fail = true
	handler.SetStore(db)

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/artifacts/apps/board"},
		{http.MethodDelete, "/api/artifacts/apps/board"},
		{http.MethodGet, "/api/artifacts/apps"},
	} {
		response := httptest.NewRecorder()
		handler.HandleApps(response, artifactAppsRequest(7, tc.method, tc.path, ""))
		if response.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s %s status = %d, want 503: %s", tc.method, tc.path, response.Code, response.Body.String())
		}
	}
}

// Two legacy shapes that only the recorded ownership can answer: a row the
// backfill left at zero (the publisher still decides) and an entry whose
// publisher was never recorded at all (a hosted-node app).
func TestArtifactAppsLegacyEntryOwnershipEdgeShapes(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(
		artifactApp{ID: "unbackfilled", Agent: "42", Title: "No owner recorded"},
		artifactApp{ID: "without-publisher", Agent: "", Title: "No publisher recorded"},
	)
	handler := gateway.handler()
	db := newAppMetadataTestStore()
	db.owners[42] = 7
	db.items["unbackfilled"] = store.ArtifactAppMetadata{AppID: "unbackfilled", AgentUID: 42, OwnerUID: 0, Title: "No owner recorded"}
	db.items["without-publisher"] = store.ArtifactAppMetadata{AppID: "without-publisher", AgentUID: 0, OwnerUID: 7, Title: "No publisher recorded"}
	handler.SetStore(db)

	listed := httptest.NewRecorder()
	handler.HandleApps(listed, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps", ""))
	if listed.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", listed.Code, listed.Body.String())
	}
	var payload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Apps) != 2 {
		t.Fatalf("apps = %+v, want both legacy shapes listed for their owner", payload.Apps)
	}
}

// D5: a private artifact is the owner's alone. A friend who may query the
// catalogue through an accessible Agent must not receive its title, description
// or URL — the gateway refuses the page, but the metadata must not leak here.
func TestArtifactAppsFriendListOmitsPrivateArtifacts(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(
		artifactApp{ID: "shared", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPublic, Title: "Shared"},
		artifactApp{ID: "secret", Agent: "42", OwnerUID: "7", Visibility: artifactAppVisibilityPrivate, Title: "Secret title"},
		artifactApp{ID: "legacy", Agent: "42", Title: "Legacy title"},
	)
	handler := gateway.handler()
	handler.SetStore(newAppMetadataTestStore())

	// User 8 is a friend of bot 42, which user 7 owns.
	friend := httptest.NewRecorder()
	handler.HandleApps(friend, artifactAppsRequest(8, http.MethodGet, "/api/artifacts/apps?agent=42", ""))
	if friend.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", friend.Code, friend.Body.String())
	}
	var friendPayload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(friend.Body.Bytes(), &friendPayload); err != nil {
		t.Fatal(err)
	}
	if len(friendPayload.Apps) != 2 || friendPayload.Apps[0].ID != "shared" || friendPayload.Apps[1].ID != "legacy" {
		t.Fatalf("friend list = %+v, want the public and legacy entries only", friendPayload.Apps)
	}
	for _, app := range friendPayload.Apps {
		if app.CanManage {
			t.Fatalf("friend gained management of %q", app.ID)
		}
		// An entry without a visibility field is public, not hidden.
		if app.Visibility != artifactAppVisibilityPublic {
			t.Fatalf("%q visibility = %q, want public", app.ID, app.Visibility)
		}
	}
	if body := friend.Body.String(); strings.Contains(body, "secret") || strings.Contains(body, "Secret title") {
		t.Fatalf("private artifact leaked through the friend window: %s", body)
	}

	// The owner's own window, even when named through one of their bots, still
	// carries the private entry.
	owner := httptest.NewRecorder()
	handler.HandleApps(owner, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps?agent=42", ""))
	if owner.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", owner.Code, owner.Body.String())
	}
	var ownerPayload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(owner.Body.Bytes(), &ownerPayload); err != nil {
		t.Fatal(err)
	}
	if len(ownerPayload.Apps) != 3 {
		t.Fatalf("owner window = %+v, want all three entries", ownerPayload.Apps)
	}
	foundPrivate := false
	for _, app := range ownerPayload.Apps {
		if app.ID == "secret" {
			foundPrivate = app.Visibility == artifactAppVisibilityPrivate
		}
	}
	if !foundPrivate {
		t.Fatalf("owner window lost the private entry: %s", owner.Body.String())
	}

	// The same holds for the default, no-agent list.
	defaultList := httptest.NewRecorder()
	handler.HandleApps(defaultList, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps", ""))
	if !strings.Contains(defaultList.Body.String(), `"id":"secret"`) {
		t.Fatalf("owner's default list lost the private entry: %s", defaultList.Body.String())
	}
}

// §12.1 10 / §9.2: a bot whose owner cannot be read cannot publish. The lookup
// error is not treated as "no owner", because a guessed owner cannot be undone.
func TestArtifactAppsRejectsABotWhoseOwnerCannotBeRead(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	db := artifactAppsAccounts()
	delete(db.owners, 42)
	handler.SetStore(db)

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"看板","publicKey":"ssh-ed25519 AAAA"}`))
	if recorder.Code != http.StatusServiceUnavailable || !strings.Contains(recorder.Body.String(), "artifact_management_unavailable") {
		t.Fatalf("status = %d, body = %s, want the fail-closed refusal", recorder.Code, recorder.Body.String())
	}
	if calls := gateway.recorded(); len(calls) != 0 {
		t.Fatalf("an unowned bot reached the gateway: %+v", calls)
	}
}

// §9.2's other half: an owner_id that is unset reads as 0, and that falls back
// to the bot itself rather than failing a publication.
func TestArtifactAppsBotWithoutAnOwnerPublishesAsItself(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	handler := gateway.handler()
	db := artifactAppsAccounts()
	db.owners[42] = 0
	handler.SetStore(db)

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"看板","publicKey":"ssh-ed25519 AAAA"}`))
	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if forwarded["ownerUid"] != "42" || forwarded["agent"] != "42" {
		t.Fatalf("identity = %v, want the bot itself as owner", forwarded)
	}
}

// The read paths attribute an ownerless publisher's entry to the creator, so the
// republish a runtime performs to keep its tunnel alive no longer derives the
// owner the entry was recorded under. The publisher of record must still be
// accepted, and the entry must stay with the person the reads resolved instead of
// being taken back by the bot.
func TestArtifactAppsPublisherOfRecordKeepsUpdatingItsEntry(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", Title: "看板"})
	db := newAppMetadataTestStore()
	db.owners = map[int64]int64{42: 0}
	db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: 42, CreatorUID: 8, Title: "看板"}
	handler := gateway.handler()
	handler.SetStore(db)

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"看板","publicKey":"ssh-ed25519 AAAA"}`))
	if recorder.Code != http.StatusCreated {
		t.Fatalf("republish status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	forwarded := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))
	if forwarded["ownerUid"] != "8" || forwarded["agent"] != "42" {
		t.Fatalf("identity = %v, want the creator as owner and the bot as publisher", forwarded)
	}
	if db.items["board"].OwnerUID != 8 {
		t.Fatalf("recorded owner = %d, want the creator 8", db.items["board"].OwnerUID)
	}

	// An account that never published the entry is refused, as every other route
	// refuses it, so this branch does not widen the update path.
	stranger := httptest.NewRecorder()
	handler.HandleApps(stranger, artifactAppsRequest(9, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"偷来的标题"}`))
	if stranger.Code != http.StatusNotFound {
		t.Fatalf("stranger republish status = %d, want 404", stranger.Code)
	}
}

// The gateway refuses an owner that differs from the one it recorded
// (`409 owner_mismatch`), so the republish that keeps a bot-published entry alive
// must not repeat the owner the platform resolved when the entry already names
// one: the platform maps that refusal to 404 and the runtime loses its tunnel.
func TestArtifactAppsPublisherUpdateLeavesTheGatewayOwnerAlone(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(artifactApp{ID: "board", Agent: "42", OwnerUID: "42", Title: "看板"})
	db := newAppMetadataTestStore()
	db.owners = map[int64]int64{42: 0}
	db.items["board"] = store.ArtifactAppMetadata{AppID: "board", AgentUID: 42, OwnerUID: 42, CreatorUID: 8, Title: "看板"}
	handler := gateway.handler()
	handler.SetStore(db)

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(42, http.MethodPost, "/api/artifacts/apps",
		`{"id":"board","title":"看板","publicKey":"ssh-ed25519 AAAA"}`))
	if recorder.Code != http.StatusCreated {
		t.Fatalf("republish status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if ownerUid, present := artifactAppsForwarded(t, artifactAppsWrite(t, gateway))["ownerUid"]; present {
		t.Fatalf("republish sent ownerUid = %v, and a different one is answered 409", ownerUid)
	}
	if db.items["board"].OwnerUID != 8 {
		t.Fatalf("recorded owner = %d, want the creator 8", db.items["board"].OwnerUID)
	}
}

// A legacy entry costs a GetUser plus a GetBotOwner, and the sidebar reads the
// list on every render. The list must resolve each distinct first publisher
// once, not once per application.
func TestArtifactAppsListResolvesEachLegacyPublisherOnce(t *testing.T) {
	gateway := newArtifactAppsGateway(t)
	gateway.setApps(
		artifactApp{ID: "one", Agent: "42"},
		artifactApp{ID: "two", Agent: "42"},
		artifactApp{ID: "three", Agent: "42"},
		artifactApp{ID: "other", Agent: "43"},
	)
	db := &artifactAppsCountingStore{agentTestStore: artifactAppsAccounts(), botOwnerCalls: map[int64]int{}}
	handler := gateway.handler()
	handler.SetStore(db)

	recorder := httptest.NewRecorder()
	handler.HandleApps(recorder, artifactAppsRequest(7, http.MethodGet, "/api/artifacts/apps", ""))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if got := db.botOwnerCalls[42]; got != 1 {
		t.Fatalf("GetBotOwner(42) calls = %d, want 1 for three applications", got)
	}
	// Another publisher's entries are filtered out, but deciding that still
	// needs its owner once.
	if got := db.botOwnerCalls[43]; got != 1 {
		t.Fatalf("GetBotOwner(43) calls = %d, want 1", got)
	}
	var payload struct {
		Apps []artifactApp `json:"apps"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Apps) != 3 {
		t.Fatalf("apps = %+v, want the three owned by 7", payload.Apps)
	}
}
