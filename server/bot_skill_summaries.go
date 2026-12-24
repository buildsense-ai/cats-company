package server

import (
	"bytes"
	"crypto/hkdf"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/openchat/openchat/server/store/types"
)

const summaryAudience = "catsco:mounted-private-skill-refs:v1"

// A separate key and claims type keep a read-only inventory ticket out of
// every login and Bot authentication path. Never store the Owner's session.
func summaryScopeKey() ([]byte, error) {
	return hkdf.Key(sha256.New, jwtSecret, nil, summaryAudience, 32)
}

type summaryTicket struct {
	jwt.RegisteredClaims
	BotID   int64 `json:"bot"`
	OwnerID int64 `json:"owner"`
}

func (h *BotDefinitionHandler) HandleSummaryOwner(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	owner, bot, ok := h.authorizeOwner(w, r)
	if !ok {
		return
	}
	result := map[string]string{"botId": strconv.FormatInt(bot, 10), "ownerId": strconv.FormatInt(owner, 10)}
	if r.URL.Query().Get("issue") == "1" {
		key, err := summaryScopeKey()
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		claims := summaryTicket{OwnerID: owner, BotID: bot, RegisteredClaims: jwt.RegisteredClaims{
			Audience: jwt.ClaimStrings{summaryAudience}, Issuer: "catscompany", IssuedAt: jwt.NewNumericDate(time.Now()),
		}}
		result["ticket"], err = jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
	}
	writeJSON(w, http.StatusOK, result)
}

// HandleSummaryScope authenticates only the service ticket. No request
// parameter can select a different bot or widen the returned fields.
func (h *BotDefinitionHandler) HandleSummaryScope(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if r.Method != http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Summary ")
	if !ok || len(raw) > 2048 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	var claims summaryTicket
	token, err := jwt.ParseWithClaims(raw, &claims, func(*jwt.Token) (any, error) { return summaryScopeKey() },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer("catscompany"), jwt.WithAudience(summaryAudience))
	if err != nil || !token.Valid || claims.OwnerID <= 0 || claims.BotID <= 0 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	record, err := h.definitions.GetBotDefinition(claims.BotID)
	if err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	owner, err := h.owners.GetBotOwner(claims.BotID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	if owner != claims.OwnerID {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	refs := []types.BotSkillRef{}
	if record != nil && record.Exists {
		for _, ref := range record.Definition.Skills {
			if ref.Source == "skillhub" && isPrivateBotSkillReference(ref.SkillID) && validBotSkillContentHash(ref.ContentHash) {
				refs = append(refs, ref)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"botId": strconv.FormatInt(claims.BotID, 10), "ownerId": strconv.FormatInt(owner, 10), "references": refs})
}

type skillSummaryState struct {
	Enabled  bool   `json:"enabled"`
	Legacy   bool   `json:"legacy"`
	Revision string `json:"revision"`
}

func (h *BotDefinitionHandler) OwnerSummarySettings(proxy *SkillHubProxyHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		if r.Method != http.MethodGet && r.Method != http.MethodPut {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		_, bot, ok := h.authorizeOwner(w, r)
		if !ok {
			return
		}
		token := extractToken(r)
		if token == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var body io.Reader
		if r.Method == http.MethodPut {
			var change struct {
				Enabled  *bool  `json:"enabled"`
				Revision string `json:"revision"`
			}
			dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512))
			dec.DisallowUnknownFields()
			if dec.Decode(&change) != nil || dec.Decode(new(any)) != io.EOF || change.Enabled == nil || len(change.Revision) == 0 || len(change.Revision) > 36 {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			payload, _ := json.Marshal(change)
			body = bytes.NewReader(payload)
		}
		if proxy == nil || proxy.baseURL == nil || proxy.configError != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		target := *proxy.baseURL
		if target.Scheme != "https" && target.Hostname() != "127.0.0.1" && target.Hostname() != "::1" {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		target.Path += "/api/bots/skill-summaries"
		target.RawQuery = "uid=" + strconv.FormatInt(bot, 10)
		req, err := http.NewRequestWithContext(r.Context(), r.Method, target.String(), body)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		client := *proxy.client
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		resp, err := client.Do(req)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusConflict {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "设置已变化，请重新加载"})
			return
		}
		var state skillSummaryState
		data, err := readLimited(resp.Body, 1024)
		if err != nil || resp.StatusCode != http.StatusOK || json.Unmarshal(data, &state) != nil || state.Revision == "" || len(state.Revision) > 36 {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "暂时无法同步能力介绍设置"})
			return
		}
		writeJSON(w, http.StatusOK, state)
	}
}
