package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store/types"
)

func TestSummaryScopeIsBoundToBotAndCurrentOwner(t *testing.T) {
	s := &botDefinitionTestStore{owners: map[int64]int64{42: 7}, records: map[int64]*types.BotDefinitionRecord{
		42: {Exists: true, Definition: types.BotDefinition{Skills: []types.BotSkillRef{
			{Source: "skillhub", SkillID: "priv_first", Version: "v_1", ContentHash: strings.Repeat("a", 64)},
			{Source: "skillhub", SkillID: "public/tools", Version: "1", ContentHash: strings.Repeat("b", 64)},
		}}},
	}}
	h := NewBotDefinitionHandler(s, s, nil, nil)
	request := func(fn http.HandlerFunc, uid int64, auth string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/?uid=42&issue=1", nil)
		req.Header.Set("Authorization", auth)
		w := httptest.NewRecorder()
		fn(w, req.WithContext(context.WithValue(req.Context(), uidKey, uid)))
		return w
	}
	if request(h.HandleSummaryOwner, 8, "").Code != 403 {
		t.Fatal("non-owner got proof")
	}
	var proof map[string]string
	w := request(h.HandleSummaryOwner, 7, "")
	if json.Unmarshal(w.Body.Bytes(), &proof) != nil || proof["ticket"] == "" {
		t.Fatal("missing ticket")
	}
	if _, err := ParseToken(proof["ticket"]); err == nil {
		t.Fatal("read ticket accepted as login")
	}
	login, _ := GenerateToken(7, "alice", "")
	if request(h.HandleSummaryScope, 7, "Summary "+login).Code != 401 {
		t.Fatal("login accepted as read ticket")
	}
	ticket := "Summary " + proof["ticket"]
	w = request(h.HandleSummaryScope, 0, ticket)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "priv_first") || strings.Contains(w.Body.String(), "public/tools") {
		t.Fatal("incorrect inventory")
	}
	s.owners[42] = 9
	if request(h.HandleSummaryScope, 0, ticket).Code != 403 {
		t.Fatal("ticket survived transfer")
	}
}

func TestSummaryOwnerProxy(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer jwt" || r.URL.RequestURI() != "/api/bots/skill-summaries?uid=42" {
			t.Error("wrong upstream")
		}
		writeJSON(w, 200, map[string]any{"revision": "abc", "enabled": true, "ticket": "never-return"})
	}))
	defer upstream.Close()
	s := &botDefinitionTestStore{owners: map[int64]int64{42: 7}}
	handler := NewBotDefinitionHandler(s, s, nil, nil).OwnerSummarySettings(NewSkillHubProxyHandler(upstream.URL, SkillHubProxyOptions{}))
	for _, tc := range []struct {
		uid    int64
		body   string
		status int
	}{
		{9, "{}", 403}, {7, "{}", 400}, {7, `{"enabled":true,"revision":"off","references":[]}`, 400}, {7, `{"enabled":true,"revision":"off"}`, 200},
	} {
		req := httptest.NewRequest("PUT", "/?uid=42", strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer jwt")
		w := httptest.NewRecorder()
		handler(w, req.WithContext(context.WithValue(req.Context(), uidKey, tc.uid)))
		if w.Code != tc.status || strings.Contains(w.Body.String(), "ticket") {
			t.Fatalf("unexpected response %d", w.Code)
		}
	}
}
