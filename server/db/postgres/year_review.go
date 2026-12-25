package postgres

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
)

var _ store.YearReviewStore = (*Adapter)(nil)

const (
	maxYearReviewTopics   = 2000
	maxYearReviewMessages = 25000
)

func yearReviewP2PTopic(a, b int64) string {
	if a > b {
		a, b = b, a
	}
	return "p2p_" + strconv.FormatInt(a, 10) + "_" + strconv.FormatInt(b, 10)
}

// LoadYearReviewFacts loads bounded, indexed annual collaboration facts for one user.
// Every query scopes by indexed owner/user/topic columns; messages are never scanned
// by unindexed from_uid across the table.
func (a *Adapter) LoadYearReviewFacts(ctx context.Context, uid int64, start, end time.Time) (*store.YearReviewRawFacts, error) {
	facts := &store.YearReviewRawFacts{
		PartnerBots: make(map[int64]store.YearReviewPartnerBot),
	}

	actorSet := map[int64]bool{uid: true}
	actorList := []int64{uid}
	addActor := func(actor int64) {
		if actor > 0 && !actorSet[actor] {
			actorSet[actor] = true
			actorList = append(actorList, actor)
			facts.LinkedActorUIDs = append(facts.LinkedActorUIDs, actor)
		}
	}
	channelSet := make(map[string]bool)
	addChannel := func(ch string) {
		ch = strings.TrimSpace(ch)
		if ch != "" && !channelSet[ch] {
			channelSet[ch] = true
			facts.ConnectedChannels = append(facts.ConnectedChannels, ch)
		}
	}

	// 1. Linked external channel identities & channels.
	for _, query := range []string{
		`SELECT COALESCE(actor_uid, 0), channel FROM channel_agent_bindings WHERE canonical_uid = $1 AND status = 'active'`,
		`SELECT COALESCE(actor_uid, 0), channel FROM channel_group_bindings WHERE canonical_uid = $1 AND status = 'active'`,
	} {
		rows, err := a.db.QueryContext(ctx, query, uid)
		if err != nil {
			return nil, fmt.Errorf("load channel bindings: %w", err)
		}
		for rows.Next() {
			var actor int64
			var channel string
			if err := rows.Scan(&actor, &channel); err != nil {
				rows.Close()
				return nil, fmt.Errorf("scan channel binding: %w", err)
			}
			addActor(actor)
			addChannel(channel)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, fmt.Errorf("iterate channel bindings: %w", err)
		}
		rows.Close()
	}

	var wxChannel string
	if err := a.db.QueryRowContext(
		ctx,
		`SELECT 'weixin' FROM weixin_clawbot_tokens WHERE owner_uid = $1 AND status = 'active' LIMIT 1`,
		uid,
	).Scan(&wxChannel); err == nil {
		addChannel(wxChannel)
	}

	// 2. Owned bots & friends -> P2P topics.
	privateTopicSet := make(map[string]bool)
	allTopicSet := make(map[string]bool)
	var allTopics []string
	var privateTopics []string
	addTopic := func(topicID string, isPrivateTask bool) {
		if topicID == "" || len(allTopics) >= maxYearReviewTopics {
			return
		}
		if !allTopicSet[topicID] {
			allTopicSet[topicID] = true
			allTopics = append(allTopics, topicID)
		}
		if isPrivateTask && !privateTopicSet[topicID] {
			privateTopicSet[topicID] = true
			privateTopics = append(privateTopics, topicID)
		}
	}

	var ownedBotUIDs []int64
	ownedRows, err := a.db.QueryContext(
		ctx,
		`SELECT u.id, COALESCE(NULLIF(u.display_name, ''), u.username), COALESCE(u.avatar_url, ''), COALESCE(b.role, 'general')
		 FROM bot_config b
		 JOIN users u ON u.id = b.user_id
		 WHERE b.owner_id = $1 AND u.account_type = 'bot'
		 ORDER BY u.created_at ASC`,
		uid,
	)
	if err != nil {
		return nil, fmt.Errorf("load owned bots: %w", err)
	}
	for ownedRows.Next() {
		var bot store.YearReviewPartnerBot
		bot.IsOwned = true
		if err := ownedRows.Scan(&bot.UID, &bot.DisplayName, &bot.AvatarURL, &bot.Role); err != nil {
			ownedRows.Close()
			return nil, fmt.Errorf("scan owned bot: %w", err)
		}
		ownedBotUIDs = append(ownedBotUIDs, bot.UID)
		facts.OwnedBots = append(facts.OwnedBots, bot)
		facts.PartnerBots[bot.UID] = bot
		for _, actor := range actorList {
			addTopic(yearReviewP2PTopic(actor, bot.UID), true)
		}
	}
	if err := ownedRows.Err(); err != nil {
		ownedRows.Close()
		return nil, fmt.Errorf("iterate owned bots: %w", err)
	}
	ownedRows.Close()

	friendRows, err := a.db.QueryContext(
		ctx,
		`SELECT u.id, COALESCE(NULLIF(u.display_name, ''), u.username), COALESCE(u.avatar_url, ''), u.account_type, COALESCE(b.role, 'general')
		 FROM friends f
		 JOIN users u ON u.id = f.to_user_id
		 LEFT JOIN bot_config b ON b.user_id = u.id
		 WHERE f.from_user_id = $1 AND f.status = 'accepted'`,
		uid,
	)
	if err != nil {
		return nil, fmt.Errorf("load friends: %w", err)
	}
	for friendRows.Next() {
		var peerID int64
		var displayName, avatarURL, accountType, role string
		if err := friendRows.Scan(&peerID, &displayName, &avatarURL, &accountType, &role); err != nil {
			friendRows.Close()
			return nil, fmt.Errorf("scan friend: %w", err)
		}
		isBot := accountType == "bot"
		if isBot {
			if _, exists := facts.PartnerBots[peerID]; !exists {
				facts.PartnerBots[peerID] = store.YearReviewPartnerBot{
					UID:         peerID,
					DisplayName: displayName,
					AvatarURL:   avatarURL,
					Role:        role,
					IsOwned:     false,
				}
			}
		}
		addTopic(yearReviewP2PTopic(uid, peerID), isBot)
	}
	if err := friendRows.Err(); err != nil {
		friendRows.Close()
		return nil, fmt.Errorf("iterate friends: %w", err)
	}
	friendRows.Close()

	// 3. Groups where user (or linked channel actor) is a member.
	actorArgs := make([]interface{}, len(actorList))
	for i, actor := range actorList {
		actorArgs[i] = actor
	}
	groupQuery := fmt.Sprintf(
		`SELECT DISTINCT g.id, g.name, g.owner_id, COALESCE(g.group_kind, 'standard'), g.created_at
		 FROM group_members gm
		 JOIN "groups" g ON g.id = gm.group_id
		 WHERE gm.user_id IN (%s)
		 ORDER BY g.created_at DESC`,
		inPlaceholders(1, len(actorArgs)),
	)
	groupRows, err := a.db.QueryContext(ctx, groupQuery, actorArgs...)
	if err != nil {
		return nil, fmt.Errorf("load user groups: %w", err)
	}
	var agentTaskTitles []string
	for groupRows.Next() {
		var groupID, ownerID int64
		var name, groupKind string
		var createdAt time.Time
		if err := groupRows.Scan(&groupID, &name, &ownerID, &groupKind, &createdAt); err != nil {
			groupRows.Close()
			return nil, fmt.Errorf("scan user group: %w", err)
		}
		topicID := "grp_" + strconv.FormatInt(groupID, 10)
		if groupKind == "agent_task" {
			addTopic(topicID, true)
			if !createdAt.Before(start) && createdAt.Before(end) {
				facts.PrivateTasksCount++
			}
			// Never include titles not owned by this user.
			if actorSet[ownerID] && strings.TrimSpace(name) != "" && len(agentTaskTitles) < 12 {
				agentTaskTitles = append(agentTaskTitles, strings.TrimSpace(name))
			}
		} else {
			addTopic(topicID, false)
			facts.CollaborativeGroups++
		}
	}
	if err := groupRows.Err(); err != nil {
		groupRows.Close()
		return nil, fmt.Errorf("iterate user groups: %w", err)
	}
	groupRows.Close()

	// 4. Custom P2P conversation titles & owner projects (strictly user-owned).
	titleRows, err := a.db.QueryContext(
		ctx,
		`SELECT title FROM conversation_titles WHERE user_id = $1 AND updated_at >= $2 AND updated_at < $3 ORDER BY updated_at DESC LIMIT 8`,
		uid, start, end,
	)
	if err != nil {
		return nil, fmt.Errorf("load conversation titles: %w", err)
	}
	for titleRows.Next() {
		var title string
		if err := titleRows.Scan(&title); err != nil {
			titleRows.Close()
			return nil, fmt.Errorf("scan conversation title: %w", err)
		}
		if trimmed := strings.TrimSpace(title); trimmed != "" {
			facts.PrivateTaskTitles = append(facts.PrivateTaskTitles, trimmed)
		}
	}
	if err := titleRows.Err(); err != nil {
		titleRows.Close()
		return nil, fmt.Errorf("iterate conversation titles: %w", err)
	}
	titleRows.Close()
	facts.PrivateTaskTitles = append(facts.PrivateTaskTitles, agentTaskTitles...)

	projectRows, err := a.db.QueryContext(
		ctx,
		`SELECT name FROM projects WHERE owner_uid = $1 ORDER BY updated_at DESC, id DESC LIMIT 20`,
		uid,
	)
	if err != nil {
		return nil, fmt.Errorf("load projects: %w", err)
	}
	for projectRows.Next() {
		var name string
		if err := projectRows.Scan(&name); err != nil {
			projectRows.Close()
			return nil, fmt.Errorf("scan project: %w", err)
		}
		facts.ProjectsCount++
		if trimmed := strings.TrimSpace(name); trimmed != "" && len(facts.ProjectNames) < 8 {
			facts.ProjectNames = append(facts.ProjectNames, trimmed)
		}
	}
	if err := projectRows.Err(); err != nil {
		projectRows.Close()
		return nil, fmt.Errorf("iterate projects: %w", err)
	}
	projectRows.Close()

	// 5. Durable authorized devices.
	for _, devQuery := range []string{
		`SELECT DISTINCT device_id FROM conversation_device_selections WHERE actor_uid = $1 AND device_id <> ''`,
		`SELECT DISTINCT device_id FROM group_device_share_bindings WHERE owner_uid = $1 AND device_id <> ''`,
	} {
		devRows, devErr := a.db.QueryContext(ctx, devQuery, uid)
		if devErr != nil {
			return nil, fmt.Errorf("load authorized devices: %w", devErr)
		}
		for devRows.Next() {
			var deviceID string
			if err := devRows.Scan(&deviceID); err != nil {
				devRows.Close()
				return nil, fmt.Errorf("scan authorized device: %w", err)
			}
			if trimmed := strings.TrimSpace(deviceID); trimmed != "" {
				facts.AuthorizedDeviceID = append(facts.AuthorizedDeviceID, trimmed)
			}
		}
		if err := devRows.Err(); err != nil {
			devRows.Close()
			return nil, fmt.Errorf("iterate authorized devices: %w", err)
		}
		devRows.Close()
	}

	// 6. Indexed message scan strictly across user's topics within [start, end).
	if len(allTopics) > 0 {
		msgArgs := make([]interface{}, 0, len(allTopics)+3)
		msgArgs = append(msgArgs, start, end, uid)
		for _, t := range allTopics {
			msgArgs = append(msgArgs, t)
		}
		msgQuery := fmt.Sprintf(
			`SELECT m.id, m.topic_id, m.from_uid, (u.account_type = 'bot') AS is_bot,
			        COALESCE(NULLIF(u.display_name, ''), u.username), COALESCE(u.avatar_url, ''),
			        COALESCE(bc.role, 'general'), COALESCE(bc.owner_id, 0) = $3,
			        COALESCE(m.reply_to, 0), m.msg_type, m.content_blocks, m.metadata, m.created_at
			 FROM messages m
			 JOIN users u ON u.id = m.from_uid
			 LEFT JOIN bot_config bc ON bc.user_id = u.id
			 WHERE m.topic_id IN (%s) AND m.created_at >= $1 AND m.created_at < $2
			 ORDER BY m.created_at ASC, m.id ASC
			 LIMIT %d`,
			inPlaceholders(4, len(allTopics)),
			maxYearReviewMessages,
		)
		msgRows, msgErr := a.db.QueryContext(ctx, msgQuery, msgArgs...)
		if msgErr != nil {
			return nil, fmt.Errorf("load year review messages: %w", msgErr)
		}
		for msgRows.Next() {
			var m store.YearReviewMessageFact
			var senderName, avatarURL, botRole string
			var isOwned bool
			if err := msgRows.Scan(
				&m.ID, &m.TopicID, &m.FromUID, &m.IsBotSender,
				&senderName, &avatarURL, &botRole, &isOwned,
				&m.ReplyTo, &m.MsgType, &m.ContentBlocks, &m.Metadata, &m.CreatedAt,
			); err != nil {
				msgRows.Close()
				return nil, fmt.Errorf("scan year review message: %w", err)
			}
			m.IsPrivateTask = privateTopicSet[m.TopicID]
			if m.IsBotSender {
				if _, exists := facts.PartnerBots[m.FromUID]; !exists {
					facts.PartnerBots[m.FromUID] = store.YearReviewPartnerBot{
						UID:         m.FromUID,
						DisplayName: senderName,
						AvatarURL:   avatarURL,
						Role:        botRole,
						IsOwned:     isOwned,
					}
				}
			}
			facts.Messages = append(facts.Messages, m)
		}
		if err := msgRows.Err(); err != nil {
			msgRows.Close()
			return nil, fmt.Errorf("iterate year review messages: %w", err)
		}
		msgRows.Close()

		// 7a. Office revisions in user's topics (authored by user or inside user's private task topics).
		revArgs := make([]interface{}, 0, 2+len(allTopics)+len(actorList)+len(privateTopics))
		revArgs = append(revArgs, start, end)
		topicStart := 3
		for _, t := range allTopics {
			revArgs = append(revArgs, t)
		}
		actorStart := topicStart + len(allTopics)
		for _, actor := range actorList {
			revArgs = append(revArgs, actor)
		}
		revFilter := fmt.Sprintf("updated_by_uid IN (%s)", inPlaceholders(actorStart, len(actorList)))
		if len(privateTopics) > 0 {
			privStart := actorStart + len(actorList)
			for _, pt := range privateTopics {
				revArgs = append(revArgs, pt)
			}
			revFilter = fmt.Sprintf("(%s OR topic_id IN (%s))", revFilter, inPlaceholders(privStart, len(privateTopics)))
		}
		revQuery := fmt.Sprintf(
			`SELECT COUNT(*) FROM file_version_bindings WHERE topic_id IN (%s) AND updated_at >= $1 AND updated_at < $2 AND %s`,
			inPlaceholders(topicStart, len(allTopics)),
			revFilter,
		)
		if err := a.db.QueryRowContext(ctx, revQuery, revArgs...).Scan(&facts.OfficeRevisions); err != nil {
			return nil, fmt.Errorf("count office revisions: %w", err)
		}
	}

	// 7b. Artifact tags on owned bots.
	if len(ownedBotUIDs) > 0 {
		tagArgs := make([]interface{}, 0, len(ownedBotUIDs)+2)
		tagArgs = append(tagArgs, start, end)
		for _, botUID := range ownedBotUIDs {
			tagArgs = append(tagArgs, botUID)
		}
		tagQuery := fmt.Sprintf(
			`SELECT COUNT(DISTINCT artifact_id) FROM agent_artifact_tags WHERE agent_uid IN (%s) AND created_at >= $1 AND created_at < $2`,
			inPlaceholders(3, len(ownedBotUIDs)),
		)
		if err := a.db.QueryRowContext(ctx, tagQuery, tagArgs...).Scan(&facts.ArtifactTagsCount); err != nil {
			return nil, fmt.Errorf("count artifact tags: %w", err)
		}
	}

	// 7c. Wiki memories scoped to owned bots or user's private task topics.
	if len(ownedBotUIDs) > 0 || len(privateTopics) > 0 {
		wikiArgs := make([]interface{}, 0, 2+len(ownedBotUIDs)+len(privateTopics))
		wikiArgs = append(wikiArgs, start.UTC().Format(time.RFC3339), end.UTC().Format(time.RFC3339))
		var clauses []string
		nextIdx := 3
		if len(ownedBotUIDs) > 0 {
			for _, botUID := range ownedBotUIDs {
				wikiArgs = append(wikiArgs, botUID)
			}
			clauses = append(clauses, fmt.Sprintf("bot_uid IN (%s)", inPlaceholders(nextIdx, len(ownedBotUIDs))))
			nextIdx += len(ownedBotUIDs)
		}
		if len(privateTopics) > 0 {
			for _, pt := range privateTopics {
				wikiArgs = append(wikiArgs, pt)
			}
			clauses = append(clauses, fmt.Sprintf("topic_id IN (%s)", inPlaceholders(nextIdx, len(privateTopics))))
		}
		wikiQuery := fmt.Sprintf(
			`SELECT title FROM wiki_catalog WHERE (%s) AND created_at >= $1 AND created_at < $2 ORDER BY created_at DESC, id DESC LIMIT 50`,
			strings.Join(clauses, " OR "),
		)
		wikiRows, wikiErr := a.db.QueryContext(ctx, wikiQuery, wikiArgs...)
		if wikiErr != nil {
			return nil, fmt.Errorf("load wiki catalog: %w", wikiErr)
		}
		for wikiRows.Next() {
			var title string
			if err := wikiRows.Scan(&title); err != nil {
				wikiRows.Close()
				return nil, fmt.Errorf("scan wiki title: %w", err)
			}
			facts.WikiCount++
			if trimmed := strings.TrimSpace(title); trimmed != "" && len(facts.WikiTitles) < 6 {
				facts.WikiTitles = append(facts.WikiTitles, trimmed)
			}
		}
		if err := wikiRows.Err(); err != nil {
			wikiRows.Close()
			return nil, fmt.Errorf("iterate wiki catalog: %w", err)
		}
		wikiRows.Close()
	}

	// 7d. Skill evolutions & SkillHub publications.
	skillArgs := []interface{}{start, end, uid}
	skillScope := "actor_user_uid = $3"
	if len(ownedBotUIDs) > 0 {
		for _, botUID := range ownedBotUIDs {
			skillArgs = append(skillArgs, botUID)
		}
		skillScope = fmt.Sprintf("(actor_user_uid = $3 OR bot_uid IN (%s))", inPlaceholders(4, len(ownedBotUIDs)))
	}
	skillQuery := fmt.Sprintf(
		`SELECT COUNT(*) FROM bot_skill_mutations WHERE status = 'active' AND created_at >= $1 AND created_at < $2 AND %s`,
		skillScope,
	)
	if err := a.db.QueryRowContext(ctx, skillQuery, skillArgs...).Scan(&facts.SkillEvolutions); err != nil {
		return nil, fmt.Errorf("count skill evolutions: %w", err)
	}

	if err := a.db.QueryRowContext(
		ctx,
		`SELECT COUNT(*) FROM skillhub_publication_entries WHERE actor_uid = $1 AND created_at >= $2 AND created_at < $3`,
		uid, start, end,
	).Scan(&facts.SkillPublications); err != nil {
		return nil, fmt.Errorf("count skillhub publications: %w", err)
	}

	return facts, nil
}
