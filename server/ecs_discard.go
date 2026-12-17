package server

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
)

type ecsDiscardRequest struct {
	Action       string `json:"action"`
	RentalID     string `json:"quote_id"`
	Index        *int   `json:"machine_index"`
	Confirmation string `json:"confirmation"`
	Discard      *bool  `json:"discard_unarchived"`
}

// HandleDiscardRelease is mounted only behind OwnerMiddlewareWithDB. Neither
// the rental tool nor a receipt can supply the human owner's approval.
func (h *ECSRentalHandler) HandleDiscardRelease(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int) { writeJSON(w, status, map[string]string{"error": http.StatusText(status)}) }
	if r.Method != http.MethodPost {
		fail(http.StatusMethodNotAllowed)
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 || !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
		fail(http.StatusUnauthorized)
		return
	}
	origin, site := r.Header.Get("Origin"), r.Header.Get("Sec-Fetch-Site")
	if origin == "" || !strings.EqualFold(origin, requestOriginFromRequest(r)) || (site != "" && site != "same-origin") {
		fail(http.StatusForbidden)
		return
	}
	if typ, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || typ != "application/json" {
		fail(http.StatusUnsupportedMediaType)
		return
	}
	var req ecsDiscardRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || !ecsRentalID.MatchString(req.RentalID) || req.Index == nil || *req.Index < 0 || *req.Index >= 32 {
		fail(http.StatusBadRequest)
		return
	}
	db, ok := h.store.(store.ECSDiscardStore)
	if !ok || h.codec == nil || h.codec.aead == nil {
		fail(http.StatusServiceUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	storeError := func(err error) {
		switch {
		case errors.Is(err, store.ErrComputeTaskNotFound):
			fail(http.StatusNotFound)
		case errors.Is(err, store.ErrComputeTaskConflict):
			fail(http.StatusConflict)
		default:
			fail(http.StatusServiceUnavailable)
		}
	}
	index := *req.Index
	out := map[string]any{"quote_id": req.RentalID, "machine_index": index}
	// Domain-separated AAD prevents reuse of ciphertext for any other purpose,
	// even where the same account and encryption key are used.
	aad := []byte(fmt.Sprintf("catsco:ecs-discard:v1:%d:%s:%d", uid, req.RentalID, index))
	aead := h.codec.aead
	switch req.Action {
	case "preview":
		if req.Discard != nil || req.Confirmation != "" {
			fail(http.StatusBadRequest)
			return
		}
		plan, err := db.PreviewECSDiscard(ctx, uid, req.RentalID, index)
		if err != nil {
			storeError(err)
			return
		}
		raw, err := json.Marshal(plan)
		if err != nil {
			fail(http.StatusServiceUnavailable)
			return
		}
		nonce := make([]byte, aead.NonceSize())
		rand.Read(nonce)
		sealed := aead.Seal(nonce, nonce, raw, aad)
		out["confirmation"] = "v1:" + base64.RawURLEncoding.EncodeToString(sealed)
		out["pending_jobs"], out["expires_at"] = plan.PendingJobs, plan.ExpiresAt
	case "confirm":
		if req.Discard == nil || !*req.Discard || req.Confirmation == "" {
			fail(http.StatusBadRequest)
			return
		}
		encoded, ok := strings.CutPrefix(req.Confirmation, "v1:")
		sealed, err := base64.RawURLEncoding.Strict().DecodeString(encoded)
		n := aead.NonceSize()
		if !ok || err != nil || len(sealed) < n+aead.Overhead() {
			fail(http.StatusConflict)
			return
		}
		raw, err := aead.Open(nil, sealed[:n], sealed[n:], aad)
		var plan store.ECSDiscardSnapshot
		if err != nil || json.Unmarshal(raw, &plan) != nil || plan.UID != uid || plan.RentalID != req.RentalID || plan.MachineIndex != index || !time.Now().Before(plan.ExpiresAt) {
			fail(http.StatusConflict)
			return
		}
		if err := db.ConfirmECSDiscard(ctx, plan); err != nil {
			storeError(err)
			return
		}
		out["release_requested"] = true
	default:
		fail(http.StatusBadRequest)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
