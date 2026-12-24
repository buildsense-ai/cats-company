package server

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const (
	// A Bot publishes its whole local workspace into its own BotDefinition as
	// Bot-private packages, so these bounds cover every Skill an operator
	// accumulated locally. Real workspaces already hold 374 entries, which is
	// why the previous 256/128KiB pair could never be written.
	//
	// Both values are shared with the XiaoBa runtime and the SkillHub metadata
	// service; the body bound is derived from the reference bound: 1024
	// references at the widest permitted fields (240B id + 120B version + 64B
	// hash) serialize to roughly 509KiB, so 1MiB leaves real headroom instead of
	// a few percent and also covers a client that pretty-prints its JSON.
	maxBotSkillConfigBodyBytes = 1 << 20
	maxBotSkillRefs            = 1024
	maxBotSkillIDBytes         = 240
	maxBotSkillVersionBytes    = 120
)

type botDefinitionSkillsPatchRequest struct {
	Revision *int64               `json:"revision"`
	Skills   *[]types.BotSkillRef `json:"skills"`
}

type botDefinitionSkillsResponse struct {
	BotID     string                       `json:"botId"`
	Skills    []botDefinitionSkillResponse `json:"skills"`
	Revision  int64                        `json:"revision"`
	UpdatedAt string                       `json:"updatedAt,omitempty"`
}

type botViewerSkill struct {
	AddedAt        string `json:"addedAt,omitempty"`
	Source         string `json:"source"`
	SkillID        string `json:"skillId"`
	Version        string `json:"version"`
	DisplayName    string `json:"displayName,omitempty"`
	Description    string `json:"description,omitempty"`
	RevisionNumber int64  `json:"revisionNumber,omitempty"`
	LastChangedBy  string `json:"lastChangedBy,omitempty"`
	LastChangedAt  string `json:"lastChangedAt,omitempty"`
	ChangeSource   string `json:"changeSource,omitempty"`
}

type botDefinitionSkillResponse struct {
	AddedAt        string `json:"addedAt,omitempty"`
	Source         string `json:"source"`
	SkillID        string `json:"skillId"`
	Version        string `json:"version"`
	ContentHash    string `json:"contentHash"`
	DisplayName    string `json:"displayName,omitempty"`
	Description    string `json:"description,omitempty"`
	RevisionNumber int64  `json:"revisionNumber,omitempty"`
	LastChangedBy  string `json:"lastChangedBy,omitempty"`
	LastChangedAt  string `json:"lastChangedAt,omitempty"`
	ChangeSource   string `json:"changeSource,omitempty"`
}

type botViewerSkillsResponse struct {
	BotID            string                    `json:"botId"`
	SkillsVisibility types.BotSkillsVisibility `json:"skills_visibility"`
	Skills           []botViewerSkill          `json:"skills"`
}

type botViewerSkillHistoryResponse struct {
	BotID                    string                        `json:"botId"`
	SkillID                  string                        `json:"skillId"`
	CurrentVersion           string                        `json:"currentVersion"`
	Versions                 []BotSkillVersionHistoryEntry `json:"versions"`
	NextBeforeRevisionNumber int64                         `json:"nextBeforeRevisionNumber,omitempty"`
}

type botSkillAccessStore interface {
	GetBotConfig(botUID int64) (*types.BotConfig, error)
	AreFriends(uid1, uid2 int64) (bool, error)
}

func validBotSkillsVisibility(visibility types.BotSkillsVisibility) bool {
	return visibility == types.BotSkillsOwner ||
		visibility == types.BotSkillsAuthorized ||
		visibility == types.BotSkillsPublic
}

func normalizeBotSkillsVisibility(visibility types.BotSkillsVisibility) types.BotSkillsVisibility {
	if validBotSkillsVisibility(visibility) {
		return visibility
	}
	return types.BotSkillsOwner
}

// HandleOwnerSkills exposes a field-level convenience API for WebApp callers.
// Persistence and concurrency still belong to the canonical BotDefinition.
func (h *BotDefinitionHandler) HandleOwnerSkills(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPatch {
		w.Header().Set("Allow", "GET, PATCH")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	_, botUID, ok := h.authorizeOwner(w, r)
	if !ok {
		return
	}
	h.handleSkillsForBot(w, r, botUID, true)
}

// HandleViewerSkills exposes only the skill identity fields allowed by the
// owner's visibility policy. The full Bot definition remains owner-only.
func (h *BotDefinitionHandler) HandleViewerSkills(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	viewerUID := UIDFromContext(r.Context())
	if viewerUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	botUID, err := strconv.ParseInt(r.URL.Query().Get("uid"), 10, 64)
	if err != nil || botUID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid uid"})
		return
	}
	access, ok := h.owners.(botSkillAccessStore)
	if !ok {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "skill access policy is unavailable"})
		return
	}
	config, err := access.GetBotConfig(botUID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "bot not found"})
		return
	}
	ownerUID, err := h.owners.GetBotOwner(botUID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "bot not found"})
		return
	}
	visibility := normalizeBotSkillsVisibility(config.SkillsVisibility)
	// A friend may inspect the Bot's synchronized Skill inventory, including
	// private SkillHub references. This endpoint is deliberately metadata-only:
	// it never returns content, local paths, hashes, credentials, or mutation
	// controls. The visibility setting still describes public catalogue sharing
	// for non-friends, while friendship grants the safe read-only inventory view.
	allowed := viewerUID == ownerUID || visibility == types.BotSkillsPublic
	if !allowed {
		allowed, err = access.AreFriends(viewerUID, botUID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to check Agent access"})
			return
		}
	}
	if !allowed {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Agent 所有者未公开技能列表"})
		return
	}
	if h == nil || h.definitions == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "bot definition is unavailable"})
		return
	}
	record, err := h.loadDefinition(botUID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load bot definition"})
		return
	}
	response := botViewerSkillsResponse{
		BotID:            strconv.FormatInt(botUID, 10),
		SkillsVisibility: visibility,
		Skills:           []botViewerSkill{},
	}
	if record != nil {
		if strings.TrimSpace(record.Definition.BotID) != "" {
			response.BotID = strings.TrimSpace(record.Definition.BotID)
		}
		metadata := h.resolveSkillDisplayMetadata(r, botUID, record.Definition.Skills)
		for _, skill := range record.Definition.Skills {
			presentation := metadata[botSkillMetadataKey(skill.SkillID, skill.Version)]
			response.Skills = append(response.Skills, botViewerSkill{
				Description: presentation.ViewerSummary,
				AddedAt:     record.SkillAddedAt[skill.SkillID],
				Source:      skill.Source, SkillID: skill.SkillID, Version: skill.Version,
				DisplayName: presentation.DisplayName, RevisionNumber: presentation.RevisionNumber,
				LastChangedBy: presentation.LastChangedBy, LastChangedAt: presentation.LastChangedAt,
				ChangeSource: presentation.ChangeSource,
			})
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, response)
}

// HandleViewerSkillHistory exposes version metadata only for a private Skill
// that is currently referenced by an Agent the viewer may inspect. It never
// returns package content or enables activation/rollback.
func (h *BotDefinitionHandler) HandleViewerSkillHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	viewerUID := UIDFromContext(r.Context())
	if viewerUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	botUID, err := strconv.ParseInt(r.URL.Query().Get("uid"), 10, 64)
	if err != nil || botUID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid uid"})
		return
	}
	skillID := strings.TrimSpace(r.URL.Query().Get("skill_id"))
	if !isPrivateBotSkillReference(skillID) || !validBotSkillID(skillID) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid private skill_id"})
		return
	}
	limit := int64(20)
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		limit, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || limit < 1 || limit > 50 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid limit"})
			return
		}
	}
	var beforeRevision int64
	if raw := strings.TrimSpace(r.URL.Query().Get("before_revision")); raw != "" {
		beforeRevision, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || beforeRevision < 1 || beforeRevision > 1_000_000_000 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid before_revision"})
			return
		}
	}
	access, ok := h.owners.(botSkillAccessStore)
	if !ok {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "skill access policy is unavailable"})
		return
	}
	config, err := access.GetBotConfig(botUID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "bot not found"})
		return
	}
	ownerUID, err := h.owners.GetBotOwner(botUID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "bot not found"})
		return
	}
	visibility := normalizeBotSkillsVisibility(config.SkillsVisibility)
	allowed := viewerUID == ownerUID || visibility == types.BotSkillsPublic
	if !allowed {
		allowed, err = access.AreFriends(viewerUID, botUID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to check Agent access"})
			return
		}
	}
	if !allowed {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Agent 所有者未公开技能列表"})
		return
	}
	if h == nil || h.definitions == nil || h.skillHistoryResolver == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "skill history is unavailable"})
		return
	}
	record, err := h.loadDefinition(botUID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load bot definition"})
		return
	}
	var currentVersion string
	if record != nil {
		for _, skill := range record.Definition.Skills {
			if strings.TrimSpace(skill.SkillID) == skillID && isPrivateBotSkillReference(skill.SkillID) {
				currentVersion = strings.TrimSpace(skill.Version)
				break
			}
		}
	}
	if currentVersion == "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "skill history not found"})
		return
	}
	history, err := h.skillHistoryResolver(r.Context(), botUID, skillID, limit, beforeRevision)
	if err != nil {
		log.Printf("resolve private Skill history failed bot_uid=%d skill_id=%q: %v", botUID, skillID, err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "SkillHub history is unavailable"})
		return
	}
	for index := range history.Versions {
		history.Versions[index].Current = history.Versions[index].Version == currentVersion
		if history.Versions[index].LastChangedBy == "" {
			if history.Versions[index].ChangeSource == "runtime_backup" {
				history.Versions[index].LastChangedBy = "Bot 自动同步"
			} else {
				history.Versions[index].LastChangedBy = "修改者未记录"
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, botViewerSkillHistoryResponse{
		BotID: strconv.FormatInt(botUID, 10), SkillID: skillID,
		CurrentVersion: currentVersion, Versions: history.Versions,
		NextBeforeRevisionNumber: history.NextBeforeRevisionNumber,
	})
}

// HandleRuntimeSkills is the bot API-key form of the same field-level API.
func (h *BotDefinitionHandler) HandleRuntimeSkills(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPatch {
		w.Header().Set("Allow", "GET, PATCH")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	botUID := UIDFromContext(r.Context())
	if botUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if _, err := h.owners.GetBotOwner(botUID); err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "bot api key required"})
		return
	}
	h.handleSkillsForBot(w, r, botUID, false)
}

func (h *BotDefinitionHandler) handleSkillsForBot(
	w http.ResponseWriter,
	r *http.Request,
	botUID int64,
	includeDisplayMetadata bool,
) {
	w.Header().Set("Cache-Control", "no-store")
	if h == nil || h.definitions == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "bot definition is unavailable"})
		return
	}
	if r.Method == http.MethodGet {
		record, err := h.loadDefinition(botUID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load bot definition"})
			return
		}
		h.writeSkills(w, r, botUID, record, includeDisplayMetadata)
		return
	}

	revision, skills, ok := decodeBotDefinitionSkillsPatch(w, r)
	if !ok {
		return
	}
	record, err := h.definitions.UpdateBotDefinitionSkills(botUID, revision, skills)
	if errors.Is(err, store.ErrStaleBotModelRevision) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "bot definition changed before it was saved"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to save bot skill definition"})
		return
	}
	h.writeSkills(w, r, botUID, record, includeDisplayMetadata)
}

func (h *BotDefinitionHandler) writeSkills(
	w http.ResponseWriter,
	r *http.Request,
	botUID int64,
	record *types.BotDefinitionRecord,
	includeDisplayMetadata bool,
) {
	response := botDefinitionSkillsResponse{
		BotID:  strconv.FormatInt(botUID, 10),
		Skills: []botDefinitionSkillResponse{},
	}
	if record != nil {
		if strings.TrimSpace(record.Definition.BotID) != "" {
			response.BotID = strings.TrimSpace(record.Definition.BotID)
		}
		var metadata map[string]BotSkillDisplayMetadata
		if includeDisplayMetadata {
			metadata = h.resolveSkillDisplayMetadata(r, botUID, record.Definition.Skills)
		}
		for _, skill := range record.Definition.Skills {
			presentation := metadata[botSkillMetadataKey(skill.SkillID, skill.Version)]
			response.Skills = append(response.Skills, botDefinitionSkillResponse{
				Description: presentation.ViewerSummary,
				AddedAt:     record.SkillAddedAt[skill.SkillID],
				Source:      skill.Source, SkillID: skill.SkillID, Version: skill.Version,
				ContentHash: skill.ContentHash,
				DisplayName: presentation.DisplayName, RevisionNumber: presentation.RevisionNumber,
				LastChangedBy: presentation.LastChangedBy, LastChangedAt: presentation.LastChangedAt,
				ChangeSource: presentation.ChangeSource,
			})
		}
		response.Revision = record.Runtime.DesiredRevision
		response.UpdatedAt = record.Runtime.UpdatedAt
	}
	writeJSON(w, http.StatusOK, response)
}

func (h *BotDefinitionHandler) resolveSkillDisplayMetadata(
	r *http.Request,
	botUID int64,
	skills []types.BotSkillRef,
) map[string]BotSkillDisplayMetadata {
	if h == nil || h.skillMetadataResolver == nil || len(skills) == 0 {
		return nil
	}
	private := make([]types.BotSkillRef, 0, len(skills))
	for _, skill := range skills {
		if isPrivateBotSkillReference(skill.SkillID) {
			private = append(private, skill)
		}
	}
	if len(private) == 0 {
		return nil
	}
	metadata, err := h.skillMetadataResolver(r.Context(), botUID, private)
	if err != nil {
		// Display metadata is best-effort. BotDefinition remains usable when
		// SkillHub is temporarily unavailable.
		log.Printf("resolve private Skill metadata failed bot_uid=%d: %v", botUID, err)
		return nil
	}
	return metadata
}

func decodeBotDefinitionSkillsPatch(w http.ResponseWriter, r *http.Request) (int64, []types.BotSkillRef, bool) {
	var request botDefinitionSkillsPatchRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBotSkillConfigBodyBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return 0, nil, false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return 0, nil, false
	}
	if request.Revision == nil || *request.Revision < 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "revision is required"})
		return 0, nil, false
	}
	if request.Skills == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "skills is required"})
		return 0, nil, false
	}
	skills, err := canonicalBotSkillRefs(*request.Skills)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return 0, nil, false
	}
	return *request.Revision, skills, true
}

func canonicalBotSkillRefs(input []types.BotSkillRef) ([]types.BotSkillRef, error) {
	if len(input) > maxBotSkillRefs {
		return nil, errors.New("too many skills")
	}
	skills := make([]types.BotSkillRef, 0, len(input))
	seen := make(map[string]struct{}, len(input))
	for _, inputRef := range input {
		ref := types.BotSkillRef{
			Source:      strings.ToLower(strings.TrimSpace(inputRef.Source)),
			SkillID:     strings.TrimSpace(inputRef.SkillID),
			Version:     strings.TrimSpace(inputRef.Version),
			ContentHash: strings.TrimSpace(inputRef.ContentHash),
		}
		if ref.Source != "skillhub" {
			return nil, errors.New("invalid skill source")
		}
		if !validBotSkillID(ref.SkillID) {
			return nil, errors.New("invalid skillId")
		}
		if !validBotSkillRefPart(ref.Version, maxBotSkillVersionBytes) {
			return nil, errors.New("invalid skill version")
		}
		if !validBotSkillContentHash(ref.ContentHash) {
			return nil, errors.New("invalid skill contentHash")
		}
		if _, exists := seen[ref.SkillID]; exists {
			return nil, errors.New("duplicate skillId")
		}
		seen[ref.SkillID] = struct{}{}
		skills = append(skills, ref)
	}
	sort.Slice(skills, func(i, j int) bool {
		return skills[i].SkillID < skills[j].SkillID
	})
	return skills, nil
}

func validBotSkillRefPart(value string, maxBytes int) bool {
	if value == "" || value == "." || value == ".." ||
		len(value) > maxBytes || !utf8.ValidString(value) ||
		strings.ContainsAny(value, `/\`) {
		return false
	}
	for _, char := range value {
		if unicode.IsControl(char) {
			return false
		}
	}
	return true
}

func validBotSkillID(value string) bool {
	if value == "" || len(value) > maxBotSkillIDBytes || !utf8.ValidString(value) ||
		strings.Contains(value, `\`) {
		return false
	}
	for _, segment := range strings.Split(value, "/") {
		if !validBotSkillRefPart(segment, maxBotSkillIDBytes) {
			return false
		}
	}
	return true
}

func validBotSkillContentHash(value string) bool {
	if len(value) != 64 {
		return false
	}
	for _, char := range value {
		if !((char >= '0' && char <= '9') || (char >= 'a' && char <= 'f')) {
			return false
		}
	}
	return true
}

// SkillHub supplies a separate, display-only sentence. Never fall back to the
// raw private package description. Match the Cloud output contract.
func safeSkillSummary(value string) string {
	if utf8.RuneCountInString(value) > 48 {
		return ""
	}
	han := 0
	for _, r := range value {
		if unicode.Is(unicode.Han, r) {
			han++
		} else if !strings.ContainsRune(" ，。！？、；：“”《》（）", r) {
			return ""
		}
	}
	if han < 8 {
		return ""
	}
	return value
}

func validBotSkillDisplayName(value string) bool {
	if value == "" || len(value) > 256 || !utf8.ValidString(value) {
		return false
	}
	for _, char := range value {
		if unicode.IsControl(char) {
			return false
		}
	}
	return true
}
