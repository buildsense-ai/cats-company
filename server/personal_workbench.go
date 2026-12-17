package server

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store"
)

type PersonalWorkbenchHandler struct {
	db store.PersonalWorkbenchStore
}

func NewPersonalWorkbenchHandler(db store.PersonalWorkbenchStore) *PersonalWorkbenchHandler {
	return &PersonalWorkbenchHandler{db: db}
}

func (h *PersonalWorkbenchHandler) Open(w http.ResponseWriter, r *http.Request) {
	owner := UIDFromContext(r.Context())
	if owner <= 0 {
		personalWorkbenchError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	var body struct {
		Initial *store.PersonalWorkbenchDefinition `json:"initial"`
	}
	if !readPersonalWorkbenchJSON(w, r, &body) {
		return
	}
	ctx := r.Context()
	app, err := h.db.GetPersonalWorkbench(ctx, owner)
	if errors.Is(err, sql.ErrNoRows) {
		definition := store.PersonalWorkbenchDefinition{Title: "个人工作台", Layout: "grid"}
		if body.Initial != nil {
			definition = *body.Initial
		}
		if !normalizePersonalWorkbench(&definition) {
			personalWorkbenchError(w, http.StatusBadRequest, "personal_workbench_invalid_definition")
			return
		}
		var randomID [16]byte
		if _, err := rand.Read(randomID[:]); err != nil {
			personalWorkbenchError(w, http.StatusInternalServerError, "personal_workbench_unavailable")
			return
		}
		app = store.PersonalWorkbench{ID: hex.EncodeToString(randomID[:]), Revision: 1, Definition: definition}
		err = h.db.CreatePersonalWorkbench(ctx, owner, app)
		if err == nil {
			// Concurrent opens may both see a missing row. Return the one that won.
			app, err = h.db.GetPersonalWorkbench(ctx, owner)
		}
	}
	if err != nil {
		personalWorkbenchError(w, http.StatusInternalServerError, "personal_workbench_unavailable")
		return
	}
	writePersonalWorkbench(w, app)
}

func (h *PersonalWorkbenchHandler) Save(w http.ResponseWriter, r *http.Request) {
	owner := UIDFromContext(r.Context())
	if owner <= 0 {
		personalWorkbenchError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	var body struct {
		Revision   int64                             `json:"revision"`
		Definition store.PersonalWorkbenchDefinition `json:"definition"`
	}
	if !readPersonalWorkbenchJSON(w, r, &body) {
		return
	}
	if body.Revision < 1 || !normalizePersonalWorkbench(&body.Definition) {
		personalWorkbenchError(w, http.StatusBadRequest, "personal_workbench_invalid_definition")
		return
	}
	ctx := r.Context()
	app := store.PersonalWorkbench{ID: r.PathValue("app_id"), Revision: body.Revision, Definition: body.Definition}
	// Older workbench clients omit aliases. Preserve them under the same revision check.
	if app.Definition.DeviceAliases == nil {
		current, err := h.db.GetPersonalWorkbench(ctx, owner)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			personalWorkbenchError(w, 500, "personal_workbench_unavailable")
			return
		}
		app.Definition.DeviceAliases = current.Definition.DeviceAliases
	}
	updated, err := h.db.SavePersonalWorkbench(ctx, owner, app)
	if err != nil {
		personalWorkbenchError(w, http.StatusInternalServerError, "personal_workbench_unavailable")
		return
	}
	if updated {
		app.Revision++
		writePersonalWorkbench(w, app)
		return
	}
	current, err := h.db.GetPersonalWorkbench(ctx, owner)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && current.ID != app.ID) {
		personalWorkbenchError(w, http.StatusNotFound, "personal_workbench_not_found")
		return
	}
	if err != nil {
		personalWorkbenchError(w, http.StatusInternalServerError, "personal_workbench_unavailable")
		return
	}
	writeJSON(w, http.StatusConflict, map[string]interface{}{
		"error": "personal_workbench_revision_conflict",
		"app":   current,
	})
}

func normalizePersonalWorkbench(value *store.PersonalWorkbenchDefinition) bool {
	if len(value.DeviceAliases) > 128 {
		return false
	}
	for id, alias := range value.DeviceAliases {
		if id == "" || len(id) > 256 || strings.TrimSpace(id) != id ||
			alias == "" || strings.TrimSpace(alias) != alias || utf8.RuneCountInString(alias) > 24 ||
			strings.IndexFunc(id, unicode.IsControl) >= 0 || strings.IndexFunc(alias, unicode.IsControl) >= 0 {
			return false
		}
	}
	value.Title = strings.TrimSpace(value.Title)
	value.Bio = strings.TrimSpace(value.Bio)
	if value.Title == "" || utf8.RuneCountInString(value.Title) > 60 || utf8.RuneCountInString(value.Bio) > 240 {
		return false
	}
	if value.Layout != "grid" && value.Layout != "list" {
		return false
	}
	if value.Modules == nil {
		value.Modules = []string{"image", "file", "app"}
	}
	if value.HiddenIDs == nil {
		value.HiddenIDs = []string{}
	}
	if value.Shortcuts == nil {
		value.Shortcuts = []string{}
	}
	if value.FavoriteIDs == nil {
		value.FavoriteIDs = []string{}
	}
	return validWorkbenchList(value.Modules, 4, func(key string) bool {
		switch key {
		case "image", "file", "app", "shortcuts":
			return true
		default:
			return false
		}
	}) && validWorkbenchList(value.HiddenIDs, 1024, func(key string) bool {
		return strings.HasPrefix(key, "file:") || strings.HasPrefix(key, "app:") || strings.HasPrefix(key, "upload:")
	}) && validWorkbenchList(value.Shortcuts, 8, func(key string) bool {
		return strings.HasPrefix(key, "app:") || strings.HasPrefix(key, "upload:")
	}) && validWorkbenchList(value.FavoriteIDs, 1024, func(key string) bool {
		return strings.HasPrefix(key, "file:")
	})
}

func validWorkbenchList(items []string, limit int, allowed func(string) bool) bool {
	if len(items) > limit {
		return false
	}
	seen := make(map[string]bool, len(items))
	for _, id := range items {
		if len(id) > 192 || seen[id] || !allowed(id) {
			return false
		}
		seen[id] = true
	}
	return true
}

func readPersonalWorkbenchJSON(w http.ResponseWriter, r *http.Request, target interface{}) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF {
		personalWorkbenchError(w, http.StatusBadRequest, "personal_workbench_invalid_request")
		return false
	}
	return true
}

func writePersonalWorkbench(w http.ResponseWriter, app store.PersonalWorkbench) {
	writeJSON(w, http.StatusOK, map[string]interface{}{"app": app, "deviceAliasSync": true})
}

func personalWorkbenchError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}
