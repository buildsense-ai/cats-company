package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/openchat/openchat/server/store"
)

type workbenchTestStore struct {
	sync.Mutex
	apps map[int64]store.PersonalWorkbench
}

func (s *workbenchTestStore) GetPersonalWorkbench(_ context.Context, owner int64) (store.PersonalWorkbench, error) {
	s.Lock()
	defer s.Unlock()
	app, exists := s.apps[owner]
	if !exists {
		return app, sql.ErrNoRows
	}
	return app, nil
}

func (s *workbenchTestStore) CreatePersonalWorkbench(_ context.Context, owner int64, app store.PersonalWorkbench) error {
	s.Lock()
	defer s.Unlock()
	if _, exists := s.apps[owner]; !exists {
		s.apps[owner] = app
	}
	return nil
}

func (s *workbenchTestStore) SavePersonalWorkbench(_ context.Context, owner int64, app store.PersonalWorkbench) (bool, error) {
	s.Lock()
	defer s.Unlock()
	current := s.apps[owner]
	if current.ID != app.ID || current.Revision != app.Revision {
		return false, nil
	}
	app.Revision++
	s.apps[owner] = app
	return true, nil
}

func TestPersonalWorkbenchLifecycle(t *testing.T) {
	db := &workbenchTestStore{apps: make(map[int64]store.PersonalWorkbench)}
	handler := NewPersonalWorkbenchHandler(db)
	mux := http.NewServeMux()
	mux.HandleFunc("/api/artifacts/", http.NotFound)
	mux.HandleFunc("POST /api/artifacts/personal-workbench/open", handler.Open)
	mux.HandleFunc("PUT /api/artifacts/personal-workbench/{app_id}", handler.Save)
	request := func(owner int64, method, suffix, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/artifacts/personal-workbench/"+suffix, strings.NewReader(body))
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req.WithContext(context.WithValue(req.Context(), uidKey, owner)))
		return res
	}
	readApp := func(res *httptest.ResponseRecorder, status int) store.PersonalWorkbench {
		t.Helper()
		if res.Code != status {
			t.Fatalf("status %d, want %d: %s", res.Code, status, res.Body)
		}
		var payload struct {
			App store.PersonalWorkbench `json:"app"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &payload); err != nil {
			t.Fatal(err)
		}
		return payload.App
	}
	if res := request(0, http.MethodPost, "open", "{}"); res.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated open returned %d", res.Code)
	}
	first := readApp(request(1, http.MethodPost, "open", `{"initial":{"title":"  小林  ","layout":"grid"}}`), http.StatusOK)
	other := readApp(request(2, http.MethodPost, "open", "{}"), http.StatusOK)
	if len(first.ID) != 32 || first.ID == other.ID || first.Revision != 1 || first.Definition.Title != "小林" || len(first.Definition.Modules) != 3 {
		t.Fatalf("invalid initial applications: %+v, %+v", first, other)
	}
	const update = `{"revision":1,"definition":{"title":"我的空间","layout":"list","modules":["shortcuts","file"],"shortcuts":["app:123"],"favoriteIds":["file:grp_123:1"]}}`
	if res := request(2, http.MethodPut, first.ID, update); res.Code != http.StatusNotFound {
		t.Fatalf("foreign update returned %d", res.Code)
	}
	saved := readApp(request(1, http.MethodPut, first.ID, update), http.StatusOK)
	if saved.Revision != 2 || saved.Definition.Modules[0] != "shortcuts" || saved.Definition.Shortcuts[0] != "app:123" {
		t.Fatalf("update did not persist: %+v", saved)
	}
	stale := readApp(request(1, http.MethodPut, first.ID, update), http.StatusConflict)
	reopened := readApp(request(1, http.MethodPost, "open", `{"initial":{"title":"旧本地配置","layout":"grid"}}`), http.StatusOK)
	for _, current := range []store.PersonalWorkbench{stale, reopened} {
		if current.ID != first.ID || current.Revision != 2 || current.Definition.Title != "我的空间" {
			t.Fatalf("expected current application: %+v", current)
		}
		if len(current.Definition.FavoriteIDs) != 1 || current.Definition.FavoriteIDs[0] != "file:grp_123:1" {
			t.Fatalf("expected saved favorite: %+v", current)
		}
	}
}

func TestWorkbenchDeviceAliases(t *testing.T) {
	db := &workbenchTestStore{apps: make(map[int64]store.PersonalWorkbench)}
	h := NewPersonalWorkbenchHandler(db)
	call := func(uid int64, body string, status int) store.PersonalWorkbench {
		t.Helper()
		method := "PUT"
		if body == "" {
			method = "POST"
			body = "{}"
		}
		req := httptest.NewRequest(method, "/", strings.NewReader(body))
		req.SetPathValue("app_id", db.apps[uid].ID)
		req = req.WithContext(context.WithValue(req.Context(), uidKey, uid))
		w := httptest.NewRecorder()
		if method == "POST" {
			h.Open(w, req)
		} else {
			h.Save(w, req)
		}
		if w.Code != status {
			t.Fatalf("unexpected %d: %s", w.Code, w.Body)
		}
		return db.apps[uid]
	}
	call(1, "", 200)
	call(1, `{"revision":1,"definition":{"title":"工作台","layout":"grid","deviceAliases":{"pc":"书房"}}}`, 200)
	call(1, `{"revision":2,"definition":{"title":"新版","layout":"list"}}`, 200)
	if call(1, "", 200).Definition.DeviceAliases["pc"] != "书房" || len(call(2, "", 200).Definition.DeviceAliases) != 0 {
		t.Fatal("alias loss or cross-account disclosure")
	}
	call(1, `{"revision":3,"definition":{"title":"新版","layout":"list","deviceAliases":{"pc":" "}}}`, 400)
	if len(call(1, `{"revision":3,"definition":{"title":"新版","layout":"list","deviceAliases":{}}}`, 200).Definition.DeviceAliases) != 0 {
		t.Fatal("alias was not reset")
	}
}
