// Package server implements Cats Company user registration and authentication.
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
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// maxUsernameLen 是平台用户名的硬上限。
//
// 用户注册之后**改不了 username**（只有 display_name 可改），所以必须在创建那一刻
// 就挡住：超长的 username 一旦写进 DB 就永久留在那儿。而共享集群要用它拼租户名 ——
// tenant = "bot-" + username，容器名 = "packed-" + tenant（failover 再加 "-sb"），
// incus 要求实例名 ≤63 字符（2026-11-05 实测：63 建得出，64 报 "Invalid instance name"）。
// 53 - len("bot-") = 49。
//
// 这条只管"新写入"。历史遗留的超长用户名不会被改写，那种账号开通共享集群时会在
// cloud-worker 那边被明确拒绝（用户没有自助改名的入口，需要人工处理）。
const maxUsernameLen = 49

func registrationUsernameBase(email string) string {
	local := strings.ToLower(strings.SplitN(strings.TrimSpace(email), "@", 2)[0])
	var builder strings.Builder
	lastDash := false
	for _, r := range local {
		valid := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' || r == '-'
		if valid {
			builder.WriteRune(r)
			lastDash = false
		} else if !lastDash {
			builder.WriteByte('-')
			lastDash = true
		}
	}
	base := strings.Trim(builder.String(), "-_")
	if len(base) < 3 {
		base = "user-" + base
	}
	// attempt=0 时直接用它当用户名，所以必须 ≤ maxUsernameLen。
	if len(base) > maxUsernameLen {
		base = strings.TrimRight(base[:maxUsernameLen], "-_")
	}
	if len(base) < 3 {
		return "user"
	}
	return base
}

func resolveRegistrationUsername(db store.Store, requestedUsername, email string) (string, error) {
	requestedUsername = strings.TrimSpace(requestedUsername)
	if requestedUsername != "" {
		existing, err := db.GetUserByUsername(requestedUsername)
		if err != nil {
			return "", err
		}
		if existing != nil {
			return "", errors.New("username taken")
		}
		return requestedUsername, nil
	}

	base := registrationUsernameBase(email)
	for attempt := 0; attempt < 16; attempt++ {
		candidate := base
		if attempt > 0 {
			digest := sha256.Sum256([]byte(fmt.Sprintf("%s:%d", strings.ToLower(email), attempt)))
			candidate = fmt.Sprintf("%s-%x", base, digest[:4])
			// 追加 "-" + 8 位 hex 会占 9 个字符，超了就把 base 截到刚好放得下。
			if len(candidate) > maxUsernameLen {
				keep := maxUsernameLen - 9
				if keep < 1 {
					keep = 1
				}
				candidate = fmt.Sprintf("%s-%x", strings.TrimRight(base[:keep], "-_"), digest[:4])
			}
		}
		existing, err := db.GetUserByUsername(candidate)
		if err != nil {
			return "", err
		}
		if existing == nil {
			return candidate, nil
		}
	}
	return "", errors.New("username generation exhausted")
}

// UserHandler handles user-related API requests.
type UserHandler struct {
	db                       store.Store
	relayRegistrationCreate  func(context.Context, int64, string) error
	relayRegistrationReady   func(int64)
	relayRegistrationDelays  []time.Duration
	relayRegistrationTimeout time.Duration
	skillHubProfileSync      func(context.Context, string) error
	skillHubProfileSyncSlots chan struct{}
	referralWorkerEnsure     func(int64)
	artifactV2Enabled        bool
}

// SetArtifactV2Enabled exposes the opt-in Artifact V2 capability flag on
// /api/me so the web client skips probing /api/v1/artifact-v2/apps when
// CATSCO_ARTIFACT_V2_URL is unset.
func (h *UserHandler) SetArtifactV2Enabled(enabled bool) {
	if h == nil {
		return
	}
	h.artifactV2Enabled = enabled
}

// SetSkillHubProfileSync keeps SkillHub's cached publisher display name aligned
// with CatsCo after a profile change. Sync failures never roll back the CatsCo
// profile update.
func (h *UserHandler) SetSkillHubProfileSync(sync func(context.Context, string) error) {
	if h != nil {
		h.skillHubProfileSync = sync
	}
}

func (h *UserHandler) SetRelayRegistrationReadyHook(hook func(int64)) {
	if h != nil {
		h.relayRegistrationReady = hook
	}
}

// NewUserHandler creates a new UserHandler.
func NewUserHandler(db store.Store) *UserHandler {
	return &UserHandler{
		db:                       db,
		relayRegistrationDelays:  []time.Duration{0, 2 * time.Second, 10 * time.Second},
		relayRegistrationTimeout: defaultRelayAdminTimeout,
		skillHubProfileSyncSlots: make(chan struct{}, 4),
	}
}

func (h *UserHandler) synchronizeSkillHubPublisherProfile(uid int64, token string) {
	if h == nil || h.skillHubProfileSync == nil || strings.TrimSpace(token) == "" {
		return
	}
	select {
	case h.skillHubProfileSyncSlots <- struct{}{}:
	default:
		log.Printf("[skillhub] publisher profile sync queue is full for uid=%d; entry calibration will retry", uid)
		return
	}
	sync := h.skillHubProfileSync
	go func() {
		defer func() { <-h.skillHubProfileSyncSlots }()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := sync(ctx, token); err != nil {
			log.Printf("[skillhub] publisher profile sync failed for uid=%d: %v", uid, err)
		}
	}()
}

// SetRelayRegistrationProvisioning asynchronously provisions a relay key for
// newly registered users. Relay availability must never gate account creation.
// The create closure is idempotent: it queries the existing key first and only
// creates when none exists (query-before-create), so a retried run after a lost
// response cannot mint duplicate keys.
func (h *UserHandler) SetRelayRegistrationProvisioning(admin *RelayAdminClient) {
	if h == nil {
		return
	}
	if admin == nil {
		h.relayRegistrationCreate = nil
		return
	}
	h.relayRegistrationCreate = func(ctx context.Context, uid int64, username string) error {
		var existing relayKeyResponse
		if err := admin.Do(ctx, http.MethodGet, fmt.Sprintf("/internal/users/%d/key", uid), nil, &existing); err == nil {
			if existing.Configured {
				return nil // already provisioned; keep it idempotent
			}
		} else if !isNotFoundRelayError(err) {
			// GET failed for a non-404 reason; let the retry policy decide.
			return err
		}
		var out relayKeyResponse
		return admin.Do(ctx, http.MethodPost, fmt.Sprintf("/internal/users/%d/key", uid), relayKeyProxyRequest{
			Name:     defaultRelayKeyName(uid),
			Username: username,
		}, &out)
	}
}

// RegisterRequest is the JSON body for user registration.
type RegisterRequest struct {
	Username      string `json:"username"`
	Password      string `json:"password"`
	DisplayName   string `json:"display_name"`
	Email         string `json:"email,omitempty"`
	Phone         string `json:"phone,omitempty"`
	Code          string `json:"code,omitempty"`
	BotInviteCode string `json:"bot_invite_code,omitempty"`
	ReferralCode  string `json:"referral_code,omitempty"`
}

// SendCodeRequest is the JSON body for sending verification code.
type SendCodeRequest struct {
	Email string `json:"email"`
}

// ResetPasswordRequest is the JSON body for resetting a password by email code.
type ResetPasswordRequest struct {
	Email    string `json:"email"`
	Code     string `json:"code"`
	Password string `json:"password"`
}

// LoginRequest is the JSON body for login.
type LoginRequest struct {
	Account    string `json:"account"` // 支持用户名或邮箱
	Password   string `json:"password"`
	Persistent bool   `json:"persistent,omitempty"`
}

// UpdateProfileRequest is the JSON body for updating the current user's profile.
type UpdateProfileRequest struct {
	DisplayName string `json:"display_name"`
	AvatarURL   string `json:"avatar_url"`
}

// HandleSendCode handles POST /api/auth/send-code
func (h *UserHandler) HandleSendCode(w http.ResponseWriter, r *http.Request) {
	var req SendCodeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	req.Email = strings.TrimSpace(req.Email)

	if req.Email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email required"})
		return
	}
	if !isValidEmailFormat(req.Email) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid email format"})
		return
	}

	// Check if email already registered
	existingUser, err := h.db.GetUserByEmail(req.Email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}
	if existingUser != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email already registered"})
		return
	}

	code, err := sendVerificationCode(req.Email)
	if err != nil {
		fmt.Printf("[EMAIL_ERROR] Failed to send verification code to %s: %v\n", req.Email, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to send verification code"})
		return
	}

	resp := map[string]interface{}{"success": true}
	if exposeVerificationCodeInResponse() {
		resp["devCode"] = code
	}
	writeJSON(w, http.StatusOK, resp)
}

// HandleResetPasswordSendCode handles POST /api/auth/reset-password/send-code.
func (h *UserHandler) HandleResetPasswordSendCode(w http.ResponseWriter, r *http.Request) {
	var req SendCodeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	req.Email = strings.TrimSpace(req.Email)

	if req.Email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email required"})
		return
	}
	if !isValidEmailFormat(req.Email) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid email format"})
		return
	}

	existingUser, err := h.db.GetUserByEmail(req.Email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}

	resp := map[string]interface{}{"success": true}
	if existingUser != nil {
		code, err := sendVerificationCodeForPurpose(req.Email, verificationPurposePasswordReset)
		if err != nil {
			fmt.Printf("[EMAIL_ERROR] Failed to send password reset code to %s: %v\n", req.Email, err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to send verification code"})
			return
		}
		if exposeVerificationCodeInResponse() {
			resp["devCode"] = code
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

// HandleResetPassword handles POST /api/auth/reset-password.
func (h *UserHandler) HandleResetPassword(w http.ResponseWriter, r *http.Request) {
	var req ResetPasswordRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	req.Email = strings.TrimSpace(req.Email)
	req.Code = strings.TrimSpace(req.Code)

	if req.Email == "" || req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email and code required"})
		return
	}
	if !isValidEmailFormat(req.Email) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid email format"})
		return
	}
	if len(req.Password) < 6 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "password min 6 chars"})
		return
	}

	user, err := h.db.GetUserByEmail(req.Email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}
	if user == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid or expired verification code"})
		return
	}
	switch consumeVerificationCode(req.Email, req.Code, verificationPurposePasswordReset) {
	case codeStatusValid:
		// fallthrough to reset the password
	case codeStatusExpired:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "verification code expired, please request a new one"})
		return
	case codeStatusMismatch:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "verification code does not match, please use the latest one"})
		return
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid or expired verification code"})
		return
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
		return
	}
	if err := h.db.UpdateUserPasswordHash(user.ID, hash); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to reset password"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{"success": true})
}

// HandleRegister handles POST /api/auth/register
func (h *UserHandler) HandleRegister(w http.ResponseWriter, r *http.Request) {
	var req RegisterRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	req.Email = strings.TrimSpace(req.Email)
	req.Username = strings.TrimSpace(req.Username)

	if req.Email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email required"})
		return
	}
	if !isValidEmailFormat(req.Email) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid email format"})
		return
	}
	if len(req.Password) < 6 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "password min 6 chars"})
		return
	}

	email := req.Email
	if req.Username != "" && len(req.Username) < 3 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "username min 3 chars"})
		return
	}
	// 用户名是永久标识（没有改名入口），必须在注册时就挡住超长值。
	if len(req.Username) > maxUsernameLen {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": fmt.Sprintf("username max %d chars", maxUsernameLen),
		})
		return
	}

	existingEmail, err := h.db.GetUserByEmail(email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}
	if existingEmail != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email already registered"})
		return
	}

	username, err := resolveRegistrationUsername(h.db, req.Username, email)
	if err != nil {
		if err.Error() == "username taken" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "username taken"})
		} else {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		}
		return
	}

	if req.Code == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "verification code required"})
		return
	}
	referralCode := strings.ToUpper(strings.TrimSpace(req.ReferralCode))
	var referrals store.UserReferralStore
	if referralCode != "" {
		if strings.TrimSpace(req.BotInviteCode) != "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "only one invite code can be used"})
			return
		}
		var ok bool
		referrals, ok = h.db.(store.UserReferralStore)
		if !ok {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "referral service unavailable"})
			return
		}
		if len(referralCode) != 24 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": store.ErrUserReferralUnavailable.Error()})
			return
		}
		valid, lookupErr := referrals.UserReferralCodeExists(referralCode)
		if lookupErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
			return
		}
		if !valid {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": store.ErrUserReferralUnavailable.Error()})
			return
		}
	}
	if inviteCode := strings.ToUpper(strings.TrimSpace(req.BotInviteCode)); inviteCode != "" {
		if invites, ok := h.db.(store.BotInviteStore); ok {
			valid, err := invites.BotInviteCodeExists(inviteCode)
			if err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
				return
			}
			if !valid {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid or unavailable bot invite code"})
				return
			}
		}
	}

	switch consumeVerificationCode(email, req.Code, verificationPurposeRegister) {
	case codeStatusValid:
		// fallthrough to create the account
	case codeStatusExpired:
		fmt.Printf("[REGISTER_ERROR] Expired code for %s\n", email)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "verification code expired, please request a new one"})
		return
	case codeStatusMismatch:
		fmt.Printf("[REGISTER_ERROR] Code mismatch for %s\n", email)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "verification code does not match, please use the latest one"})
		return
	default:
		fmt.Printf("[REGISTER_ERROR] Invalid code for %s\n", email)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid or expired verification code"})
		return
	}

	displayName := strings.TrimSpace(req.DisplayName)
	hash, _ := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)

	user := &types.User{
		Username:    username,
		Email:       email,
		DisplayName: displayName,
		AccountType: types.AccountHuman,
		PassHash:    hash,
	}

	var uid int64
	if referrals != nil {
		uid, err = referrals.CreateUserWithReferral(user, referralCode)
	} else if inviteCode := strings.TrimSpace(req.BotInviteCode); inviteCode != "" {
		invites, ok := h.db.(store.BotInviteStore)
		if !ok {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "bot invite service unavailable"})
			return
		}
		uid, _, err = invites.CreateUserWithBotInvite(user, strings.ToUpper(inviteCode))
	} else {
		uid, err = h.db.CreateUser(user)
	}
	if err != nil {
		if errors.Is(err, store.ErrBotInviteUnavailable) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid or unavailable bot invite code"})
			return
		}
		if referrals != nil {
			if errors.Is(err, store.ErrUserReferralUnavailable) {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": store.ErrUserReferralUnavailable.Error()})
			} else {
				writeJSON(w, http.StatusConflict, map[string]string{"error": "could not register with referral code"})
			}
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "email already exists"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{"success": true})
	h.provisionRegisteredUserRelayKey(uid, username)
	if referrals != nil && h.referralWorkerEnsure != nil {
		go h.referralWorkerEnsure(uid)
	}
}

func (h *UserHandler) provisionRegisteredUserRelayKey(uid int64, username string) {
	if h == nil || h.relayRegistrationCreate == nil || uid <= 0 {
		return
	}
	create := h.relayRegistrationCreate
	delays := append([]time.Duration(nil), h.relayRegistrationDelays...)
	if len(delays) == 0 {
		delays = []time.Duration{0}
	}
	timeout := h.relayRegistrationTimeout
	if timeout <= 0 {
		timeout = defaultRelayAdminTimeout
	}

	go func() {
		var lastErr error
		for attempt, delay := range delays {
			if delay > 0 {
				timer := time.NewTimer(delay)
				<-timer.C
			}
			ctx, cancel := context.WithTimeout(context.Background(), timeout)
			lastErr = create(ctx, uid, username)
			cancel()
			if lastErr == nil {
				if h.relayRegistrationReady != nil {
					h.relayRegistrationReady(uid)
				}
				log.Printf("relay registration key provisioned: uid=%d username=%s", uid, username)
				return
			}
			log.Printf(
				"relay registration key provisioning failed: uid=%d attempt=%d/%d error=%v",
				uid,
				attempt+1,
				len(delays),
				lastErr,
			)
			if !retryableRelayError(lastErr) {
				log.Printf("relay registration key provisioning stopped: permanent error uid=%d error=%v", uid, lastErr)
				return
			}
		}
	}()
}

// retryableRelayError reports whether a relay admin failure may succeed on a
// retry. Transport/timeout errors and HTTP 408/429/5xx are retryable; permanent
// 4xx responses are not, so a doomed request is not hammered repeatedly.
func retryableRelayError(err error) bool {
	if err == nil {
		return false
	}
	var relayErr relayAdminError
	if !errors.As(err, &relayErr) {
		return true // network / transport / timeout
	}
	switch relayErr.status {
	case http.StatusRequestTimeout, http.StatusTooManyRequests:
		return true
	default:
		return relayErr.status >= http.StatusInternalServerError
	}
}

func isNotFoundRelayError(err error) bool {
	var relayErr relayAdminError
	return errors.As(err, &relayErr) && relayErr.status == http.StatusNotFound
}

// HandleLogin handles POST /api/auth/login
func (h *UserHandler) HandleLogin(w http.ResponseWriter, r *http.Request) {
	var req LoginRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}

	// 判断是邮箱还是用户名
	var user *types.User
	var err error
	if strings.Contains(req.Account, "@") {
		user, err = h.db.GetUserByEmail(req.Account)
	} else {
		user, err = h.db.GetUserByUsername(req.Account)
	}

	if err != nil || user == nil {
		fmt.Printf("[LOGIN_ERROR] User not found: %s, err: %v\n", req.Account, err)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "user not found"})
		return
	}

	if err := bcrypt.CompareHashAndPassword(user.PassHash, []byte(req.Password)); err != nil {
		fmt.Printf("[LOGIN_ERROR] Password mismatch for %s: %v\n", req.Account, err)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "password mismatch"})
		return
	}
	if user.State != 0 {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "user account is disabled"})
		return
	}

	tokenGenerator := GenerateToken
	if req.Persistent {
		tokenGenerator = GeneratePersistentUserToken
	}
	token, err := tokenGenerator(user.ID, user.Username, user.Email)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "token generation failed"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"token":        token,
		"uid":          user.ID,
		"username":     user.Username,
		"email":        user.Email,
		"display_name": user.DisplayName,
		"avatar_url":   user.AvatarURL,
		"account_type": user.AccountType,
		"created_at":   user.CreatedAt,
		"persistent":   req.Persistent,
	})
}

// HandleMe handles GET /api/me — returns the authenticated user's profile.
func (h *UserHandler) HandleMe(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	user, err := h.db.GetUser(uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load user"})
		return
	}
	if user == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "user not found"})
		return
	}

	payload := map[string]interface{}{
		"uid":          user.ID,
		"username":     user.Username,
		"email":        user.Email,
		"display_name": user.DisplayName,
		"avatar_url":   user.AvatarURL,
		"account_type": user.AccountType,
		"created_at":   user.CreatedAt,
	}
	if h.artifactV2Enabled {
		payload["artifact_v2_enabled"] = true
	}
	writeJSON(w, http.StatusOK, payload)
}

// HandleUpdateMe handles POST /api/me/update — updates the authenticated user's profile.
func (h *UserHandler) HandleUpdateMe(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	var req UpdateProfileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}

	req.DisplayName = strings.TrimSpace(req.DisplayName)

	if err := h.db.UpdateUser(uid, req.DisplayName, req.AvatarURL); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to update profile"})
		return
	}

	user, err := h.db.GetUser(uid)
	if err != nil || user == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load updated profile"})
		return
	}
	payload := map[string]interface{}{
		"uid":          user.ID,
		"username":     user.Username,
		"email":        user.Email,
		"display_name": user.DisplayName,
		"avatar_url":   user.AvatarURL,
		"account_type": user.AccountType,
		"created_at":   user.CreatedAt,
	}
	if h.artifactV2Enabled {
		payload["artifact_v2_enabled"] = true
	}
	writeJSON(w, http.StatusOK, payload)
	h.synchronizeSkillHubPublisherProfile(uid, extractToken(r))
}

// autoAddAssistantFriend adds the default AI assistant as a friend for new users.
func autoAddAssistantFriend(db store.Store, uid int64) {
	assistant, _ := db.GetUserByUsername("ai_assistant")
	if assistant != nil {
		db.CreateFriendRequest(assistant.ID, uid, "你好！我是 AI 助手，有什么可以帮你的？")
		db.AcceptFriendRequest(assistant.ID, uid)
	}
}
