package server

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// ConversationHandler serves chat-list summaries without per-topic N+1 fetches.
type ConversationHandler struct {
	db  store.Store
	hub *Hub
}

type conversationTitleStore interface {
	GetConversationTitles(ownerID int64, topicIDs []string) (map[string]string, error)
	UpdateConversationTitle(ownerID int64, topicID, title string) (bool, error)
}

type updateConversationTitleRequest struct {
	TopicID string `json:"topic_id"`
	Name    string `json:"name"`
}

type updateConversationNotificationPreferenceRequest struct {
	TopicID string `json:"topic_id"`
	Muted   *bool  `json:"muted"`
}

// NewConversationHandler creates a new ConversationHandler.
func NewConversationHandler(db store.Store, hub *Hub) *ConversationHandler {
	return &ConversationHandler{db: db, hub: hub}
}

// Handle serves conversation listing and task-title updates.
func (h *ConversationHandler) Handle(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.HandleList(w, r)
	case http.MethodPatch:
		h.HandleUpdateTitle(w, r)
	default:
		w.Header().Set("Allow", "GET, PATCH")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

// HandleList handles GET /api/conversations
func (h *ConversationHandler) HandleList(w http.ResponseWriter, r *http.Request) {
	conversations, err := h.listConversations(r.Context(), UIDFromContext(r.Context()), false)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, map[string]interface{}{"conversations": conversations})
}

// HandleTaskCounts returns only totals for the authenticated account. Local
// history filters may subtract topics, but cannot grant access to any topic.
func (h *ConversationHandler) HandleTaskCounts(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	var filter struct {
		Excluded []string `json:"excluded"`
	}
	if decodeStrictJSON(w, r, 256<<10, &filter) != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid history filter"})
		return
	}
	running, completed, err := h.taskCounts(uid, filter.Excluded)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "task counts unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"uid": uid, "running": running, "completed": completed})
}

func (h *ConversationHandler) taskCounts(uid int64, excluded []string) (int, int, error) {
	statusStore, ok := h.db.(store.ConversationTaskStatusStore)
	if !ok {
		return 0, 0, errors.New("task statuses unavailable")
	}
	friends, err := h.db.GetFriends(uid)
	if err != nil {
		return 0, 0, err
	}
	bots, err := h.db.ListBotsByOwner(uid)
	if err != nil {
		return 0, 0, err
	}
	groups, err := h.db.GetUserGroups(uid)
	if err != nil {
		return 0, 0, err
	}
	// As in the sidebar, count one current status per group or bot chat.
	topics := make(map[string]struct{})
	for _, friend := range friends {
		if friend.BotDisclose || friend.AccountType == types.AccountBot {
			topics[p2pTopicID(uid, friend.ID)] = struct{}{}
		}
	}
	for _, bot := range ownerBotUsersFromMaps(bots) {
		topics[p2pTopicID(uid, bot.ID)] = struct{}{}
	}
	for _, group := range groups {
		topics["grp_"+formatInt64(group.ID)] = struct{}{}
	}
	for _, id := range excluded {
		delete(topics, id)
	}
	ids := make([]string, 0, len(topics))
	for id := range topics {
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return 0, 0, nil
	}
	statuses, err := statusStore.GetConversationTaskStatuses(ids)
	if err != nil {
		return 0, 0, err
	}
	running, completed := 0, 0
	now := time.Now()
	for _, id := range ids {
		status := statuses[id]
		if status == nil || (status.ExpiresAt != nil && !status.ExpiresAt.After(now)) {
			continue
		}
		switch status.State {
		case "running":
			running++
		case "completed":
			completed++
		}
	}
	return running, completed, nil
}

func (h *ConversationHandler) listConversations(ctx context.Context, uid int64, surface bool) ([]*types.ConversationSummary, error) {
	friends, err := h.db.GetFriends(uid)
	if err != nil {
		return nil, errors.New("failed to get friends")
	}

	groups, err := h.db.GetUserGroups(uid)
	if err != nil {
		return nil, errors.New("failed to get groups")
	}

	ownedBots, err := h.db.ListBotsByOwner(uid)
	if err != nil {
		log.Printf("conversations: failed to list owner bots for uid=%d: %v", uid, err)
		ownedBots = nil
	}
	ownerBotUsers := ownerBotUsersFromMaps(ownedBots)
	projectTopics := h.loadProjectTopics(uid)

	topicIDs := make([]string, 0, len(friends)+len(groups)+len(ownerBotUsers))
	seenP2P := make(map[int64]struct{})
	ownerConversationBots := make([]*types.User, 0, len(ownerBotUsers))
	for _, friend := range friends {
		seenP2P[friend.ID] = struct{}{}
		topicIDs = append(topicIDs, p2pTopicID(uid, friend.ID))
	}
	for _, bot := range ownerBotUsers {
		if _, ok := seenP2P[bot.ID]; ok {
			continue
		}
		seenP2P[bot.ID] = struct{}{}
		ownerConversationBots = append(ownerConversationBots, bot)
		topicIDs = append(topicIDs, p2pTopicID(uid, bot.ID))
	}
	for _, group := range groups {
		topicIDs = append(topicIDs, "grp_"+formatInt64(group.ID))
	}

	latestByTopic := map[string]*types.Message{}
	if !surface {
		latestByTopic, err = h.db.GetLatestMessagesForTopics(topicIDs)
	}
	if err != nil {
		return nil, errors.New("failed to load latest messages")
	}
	taskStatusByTopic := h.taskStatusesForTopics(topicIDs)
	mutedTopics := h.loadMutedConversationTopics(ctx, uid, topicIDs)

	conversations := make([]*types.ConversationSummary, 0, len(topicIDs))
	for _, friend := range friends {
		topicID := p2pTopicID(uid, friend.ID)
		summary := buildFriendConversationSummary(topicID, friend, latestByTopic[topicID], h.hub)
		summary.TaskStatus = taskStatusByTopic[topicID]
		summary.NotificationsMuted = mutedTopics[topicID]
		applyProjectTopic(summary, projectTopics[topicID])
		conversations = append(conversations, summary)
	}

	for _, bot := range ownerConversationBots {
		topicID := p2pTopicID(uid, bot.ID)
		summary := buildFriendConversationSummary(topicID, bot, latestByTopic[topicID], h.hub)
		summary.TaskStatus = taskStatusByTopic[topicID]
		summary.NotificationsMuted = mutedTopics[topicID]
		applyProjectTopic(summary, projectTopics[topicID])
		conversations = append(conversations, summary)
	}
	for _, group := range groups {
		topicID := "grp_" + formatInt64(group.ID)
		summary := buildGroupConversationSummary(topicID, group, latestByTopic[topicID])
		summary.TaskStatus = taskStatusByTopic[topicID]
		summary.NotificationsMuted = mutedTopics[topicID]
		applyProjectTopic(summary, projectTopics[topicID])
		conversations = append(conversations, summary)
	}

	if titleDB, ok := h.db.(conversationTitleStore); ok {
		titles, titleErr := titleDB.GetConversationTitles(uid, topicIDs)
		if titleErr != nil {
			log.Printf("conversations: failed to load custom titles for uid=%d: %v", uid, titleErr)
		} else {
			for _, conversation := range conversations {
				if conversation.IsGroup {
					continue
				}
				if title := strings.TrimSpace(titles[conversation.ID]); title != "" {
					conversation.Name = title
				}
			}
		}
	}

	sort.SliceStable(conversations, conversationLess(conversations))

	if surface {
		conversations = h.publicSurfaceConversations(uid, conversations)
	}
	return conversations, nil
}

func (h *ConversationHandler) taskStatusesForTopics(topicIDs []string) map[string]*types.ConversationTaskStatus {
	if h == nil || h.db == nil || len(topicIDs) == 0 {
		return map[string]*types.ConversationTaskStatus{}
	}
	statusStore, ok := h.db.(store.ConversationTaskStatusStore)
	if !ok {
		return map[string]*types.ConversationTaskStatus{}
	}
	statuses, err := statusStore.GetConversationTaskStatuses(topicIDs)
	if err != nil {
		log.Printf("conversations: failed to load task statuses: %v", err)
		return map[string]*types.ConversationTaskStatus{}
	}
	return statuses
}

func (h *ConversationHandler) loadMutedConversationTopics(ctx context.Context, uid int64, topicIDs []string) map[string]bool {
	preferences, ok := h.db.(store.ConversationNotificationPreferenceStore)
	if !ok || len(topicIDs) == 0 {
		return map[string]bool{}
	}
	muted, err := preferences.ListMutedConversationTopics(ctx, uid, topicIDs)
	if err != nil {
		log.Printf("conversations: failed to load notification preferences for uid=%d: %v", uid, err)
		return map[string]bool{}
	}
	return muted
}

func (h *ConversationHandler) loadProjectTopics(uid int64) map[string]*types.ProjectTopic {
	byTopic := make(map[string]*types.ProjectTopic)
	projects, ok := h.db.(store.ProjectTopicStore)
	if !ok {
		return byTopic
	}
	assignments, err := projects.ListProjectTopics(uid)
	if err != nil {
		log.Printf("conversations: failed to list project topics for uid=%d: %v", uid, err)
		return byTopic
	}
	for _, assignment := range assignments {
		if assignment == nil || assignment.TopicID == "" {
			continue
		}
		byTopic[assignment.TopicID] = assignment
	}
	return byTopic
}

func applyProjectTopic(summary *types.ConversationSummary, assignment *types.ProjectTopic) {
	if summary == nil || assignment == nil {
		return
	}
	summary.ProjectID = assignment.ProjectID
	summary.ProjectName = assignment.ProjectName
}

// HandleUpdateTitle changes the current user's custom title for a P2P task.
func (h *ConversationHandler) HandleUpdateTitle(w http.ResponseWriter, r *http.Request) {
	uid := UIDFromContext(r.Context())
	var req updateConversationTitleRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}

	req.TopicID = strings.TrimSpace(req.TopicID)
	req.Name = strings.TrimSpace(req.Name)
	if !p2pTopicIncludesUID(req.TopicID, uid) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid task"})
		return
	}
	if req.Name == "" || utf8.RuneCountInString(req.Name) > 80 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "task name must be 1 to 80 characters"})
		return
	}

	titleDB, ok := h.db.(conversationTitleStore)
	if !ok {
		writeJSON(w, http.StatusNotImplemented, map[string]string{"error": "task rename is unavailable"})
		return
	}
	updated, err := titleDB.UpdateConversationTitle(uid, req.TopicID, req.Name)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to rename task"})
		return
	}
	if !updated {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "task not found"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok":       true,
		"topic_id": req.TopicID,
		"name":     req.Name,
	})
}

// HandleNotificationPreference updates the current user's account-level mute
// state for a single conversation.
func (h *ConversationHandler) HandleNotificationPreference(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		w.Header().Set("Allow", http.MethodPut)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	uid := UIDFromContext(r.Context())
	var req updateConversationNotificationPreferenceRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	req.TopicID = strings.TrimSpace(req.TopicID)
	if req.TopicID == "" || req.Muted == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "topic_id and muted are required"})
		return
	}

	accessible, err := h.canUpdateConversationNotificationPreference(uid, req.TopicID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to verify conversation access"})
		return
	}
	if !accessible {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "conversation is not accessible"})
		return
	}

	preferences, ok := h.db.(store.ConversationNotificationPreferenceStore)
	if !ok {
		writeJSON(w, http.StatusNotImplemented, map[string]string{"error": "conversation notification preferences are unavailable"})
		return
	}
	if err := preferences.SetConversationNotificationsMuted(r.Context(), uid, req.TopicID, *req.Muted); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to update conversation notification preference"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"topic_id":            req.TopicID,
		"notifications_muted": *req.Muted,
	})
}

func (h *ConversationHandler) canUpdateConversationNotificationPreference(uid int64, topicID string) (bool, error) {
	if isGroupTopic(topicID) {
		groupID := extractGroupID(topicID)
		if groupID <= 0 || topicID != "grp_"+formatInt64(groupID) {
			return false, nil
		}
		return h.db.IsGroupMember(groupID, uid)
	}
	if !p2pTopicIncludesUID(topicID, uid) {
		return false, nil
	}

	friends, err := h.db.GetFriends(uid)
	if err != nil {
		return false, err
	}
	for _, friend := range friends {
		if friend != nil && p2pTopicID(uid, friend.ID) == topicID {
			return true, nil
		}
	}

	ownedBots, err := h.db.ListBotsByOwner(uid)
	if err != nil {
		return false, err
	}
	for _, bot := range ownerBotUsersFromMaps(ownedBots) {
		if p2pTopicID(uid, bot.ID) == topicID {
			return true, nil
		}
	}
	return false, nil
}

func p2pTopicIncludesUID(topicID string, uid int64) bool {
	parts := strings.Split(topicID, "_")
	if len(parts) != 3 || parts[0] != "p2p" {
		return false
	}
	first, firstErr := strconv.ParseInt(parts[1], 10, 64)
	second, secondErr := strconv.ParseInt(parts[2], 10, 64)
	return firstErr == nil && secondErr == nil && (first == uid || second == uid)
}

func buildFriendConversationSummary(topicID string, friend *types.User, latest *types.Message, hub *Hub) *types.ConversationSummary {
	isBot := friend.BotDisclose || friend.AccountType == types.AccountBot
	isOnline := hub != nil && hub.IsOnline(friend.ID)
	if isBot {
		isOnline = hub != nil && hub.BotBodyStatus(friend.ID).Active
	}
	summary := &types.ConversationSummary{
		ID:        topicID,
		Name:      displayNameOrUsername(friend.DisplayName, friend.Username),
		IsGroup:   false,
		FriendID:  friend.ID,
		AvatarURL: friend.AvatarURL,
		IsBot:     isBot,
		IsOnline:  isOnline,
	}
	if isBot {
		summary.AgentIDs = []int64{friend.ID}
	}
	applyLatestMessage(summary, latest)
	return summary
}

func ownerBotUsersFromMaps(bots []map[string]interface{}) []*types.User {
	users := make([]*types.User, 0, len(bots))
	for _, bot := range bots {
		uid := mapID(bot["id"])
		if uid <= 0 {
			continue
		}
		username := mapString(bot["username"])
		displayName := mapString(bot["display_name"])
		users = append(users, &types.User{
			ID:          uid,
			Username:    username,
			DisplayName: displayName,
			AvatarURL:   mapString(bot["avatar_url"]),
			AccountType: types.AccountBot,
			BotDisclose: true,
		})
	}
	return users
}

func buildGroupConversationSummary(topicID string, group *types.Group, latest *types.Message) *types.ConversationSummary {
	summary := &types.ConversationSummary{
		ID:          topicID,
		Name:        group.Name,
		IsGroup:     true,
		GroupID:     group.ID,
		AvatarURL:   group.AvatarURL,
		HasBot:      group.HasBot,
		IsAgentTask: group.Kind == types.GroupKindAgentTask,
		MemberCount: group.MemberCount,
		AgentIDs:    append([]int64(nil), group.AgentIDs...),
	}
	applyLatestMessage(summary, latest)
	applyGroupCreatedTime(summary, group)
	return summary
}

func applyGroupCreatedTime(summary *types.ConversationSummary, group *types.Group) {
	if summary == nil || group == nil || group.CreatedAt.IsZero() {
		return
	}
	if summary.LastTime != nil && !group.CreatedAt.After(*summary.LastTime) {
		return
	}
	t := group.CreatedAt
	summary.LastTime = &t
}

func applyLatestMessage(summary *types.ConversationSummary, latest *types.Message) {
	if summary == nil || latest == nil {
		return
	}

	summary.Preview = summarizeConversationMessage(latest)
	summary.LatestSeq = latest.ID
	t := latest.CreatedAt
	summary.LastTime = &t
}

func summarizeConversationMessage(msg *types.Message) string {
	if msg == nil {
		return ""
	}

	switch msg.MsgType {
	case "image":
		return "[图片]"
	case "file":
		if name := richPayloadField(msg.Content, "name"); name != "" {
			return name
		}
		return "[文件]"
	case "card":
		if title := richPayloadField(msg.Content, "title"); title != "" {
			return title
		}
		if text := richPayloadField(msg.Content, "text"); text != "" {
			return text
		}
		return "[卡片]"
	case "link_preview":
		if title := richPayloadField(msg.Content, "title"); title != "" {
			return title
		}
		if url := richPayloadField(msg.Content, "url"); url != "" {
			return url
		}
		return "[链接]"
	default:
		if text := richPayloadField(msg.Content, "text"); text != "" {
			return text
		}
		return msg.Content
	}
}

func richPayloadField(content, field string) string {
	if content == "" {
		return ""
	}

	var rich struct {
		Payload map[string]interface{} `json:"payload"`
	}
	if err := json.Unmarshal([]byte(content), &rich); err != nil {
		return ""
	}
	if rich.Payload == nil {
		return ""
	}
	if value, ok := rich.Payload[field].(string); ok {
		return value
	}
	return ""
}

func displayNameOrUsername(displayName, username string) string {
	if displayName != "" {
		return displayName
	}
	return username
}

// conversationLess returns a sort comparison function for ConversationSummary slices.
// Conversations are sorted by LastTime descending; nil LastTime items sink to the bottom.
func conversationLess(items []*types.ConversationSummary) func(int, int) bool {
	return func(i, j int) bool {
		left := items[i].LastTime
		right := items[j].LastTime
		switch {
		case left == nil && right == nil:
			return items[i].Name < items[j].Name
		case left == nil:
			return false
		case right == nil:
			return true
		default:
			if left.Equal(*right) {
				return conversationTieLess(items[i], items[j])
			}
			return left.After(*right)
		}
	}
}

func conversationTieLess(left, right *types.ConversationSummary) bool {
	if left == nil || right == nil {
		return right != nil
	}
	if left.IsGroup != right.IsGroup {
		return left.IsGroup
	}
	if left.IsGroup {
		return left.GroupID > right.GroupID
	}
	if left.FriendID != right.FriendID {
		return left.FriendID > right.FriendID
	}
	return left.ID > right.ID
}

func formatInt64(v int64) string {
	if v == 0 {
		return "0"
	}

	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + (v % 10))
		v /= 10
	}
	return string(buf[i:])
}
