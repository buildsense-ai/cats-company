package server

import (
	"errors"
	"log"
	"net/http"

	"github.com/openchat/openchat/server/store"
)

func (h *UserHandler) SetReferralWorkerEnsure(ensure func(int64)) {
	h.referralWorkerEnsure = ensure
}

func (h *UserHandler) HandleUserReferrals(w http.ResponseWriter, r *http.Request) {
	var method string
	switch r.URL.Path {
	case "/api/user-referrals":
		method = http.MethodGet
	case "/api/user-referrals/codes", "/api/user-referrals/onboarding":
		method = http.MethodPost
	default:
		http.NotFound(w, r)
		return
	}
	if r.Method != method {
		w.Header().Set("Allow", method)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	referrals, ok := h.db.(store.UserReferralStore)
	if !ok {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "referral service unavailable"})
		return
	}
	// Keep returning a conflict to clients that still offer the retired bonus.
	if r.URL.Path == "/api/user-referrals/onboarding" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": store.ErrUserReferralOnboarding.Error()})
		return
	}
	var err error
	if r.URL.Path == "/api/user-referrals/codes" {
		err = referrals.CreateUserReferralCode(uid)
	}
	switch {
	case errors.Is(err, store.ErrUserReferralLimit):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrUserReferralUnavailable):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	case err != nil:
		log.Printf("user referrals update failed for uid=%d: %v", uid, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "referral service unavailable"})
		return
	}
	status, err := referrals.GetUserReferrals(uid)
	if err != nil {
		log.Printf("user referrals lookup failed for uid=%d: %v", uid, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "referral service unavailable"})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, status)
}
