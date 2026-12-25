package postgres

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
)

var _ store.YearReviewStore = (*Adapter)(nil)

const (
	yearReviewTopicBatchSize = 500
	yearReviewMsgPageSize    = 2000
	yearReviewWikiTimeLayout = "2006-01-02T15:04:05.000000Z"
)

func yearReviewP2PTopic(a, b int64) string {
	if a > b {
		a, b = b, a
	}
	return "p2p_" + strconv.FormatInt(a, 10) + "_" + strconv.FormatInt(b, 10)
}

type yearReviewWikiTitleRow struct {
	title     string
	createdAt string
	id        string
}

// LoadYearReviewFacts loads indexed annual collaboration facts for one user across
// the entire [start, end) window, streaming attributable message rows through visit
// so memory stays O(1) without truncating topics or losing activity to group chatter.
func (a *Adapter) LoadYearReviewFacts(
	ctx context.Context,
	uid int64,
	start, end time.Time,
	visit store.YearReviewMessageVisitor,
) (*store.YearReviewRawFacts, error) {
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

	// 2. Owned bots & accepted friends -> disjoint privateTopics vs sharedTopics (no arbitrary topic cap).
	privateTopicSet := make(map[string]bool)
	sharedTopicSet := make(map[string]bool)
	var privateTopics []string
	var sharedTopics []string

	addTopic := func(topicID string, isSingleHumanPrivate bool) {
		if topicID == "" {
			return
		}
		if isSingleHumanPrivate {
			if sharedTopicSet[topicID] || privateTopicSet[topicID] {
				return
			}
			privateTopicSet[topicID] = true
			privateTopics = append(privateTopics, topicID)
			return
		}
		if privateTopicSet[topicID] {
			delete(privateTopicSet, topicID)
			filtered := privateTopics[:0]
			for _, t := range privateTopics {
				if t != topicID {
					filtered = append(filtered, t)
				}
			}
			privateTopics = filtered
		}
		if !sharedTopicSet[topicID] {
			sharedTopicSet[topicID] = true
			sharedTopics = append(sharedTopics, topicID)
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
	// An agent_task is private ONLY when owned by this user AND has neither current
	// nor historical participation by another human (checked via indexed topic_id probes).
	groupArgs := make([]interface{}, len(actorList))
	for i, actor := range actorList {
		groupArgs[i] = actor
	}
	actorsSQL := inPlaceholders(1, len(actorList))
	groupQuery := fmt.Sprintf(
		`SELECT DISTINCT g.id, g.name, g.owner_id, COALESCE(g.group_kind, 'standard'), g.created_at,
		        CASE
		            WHEN COALESCE(g.group_kind, 'standard') = 'agent_task' AND g.owner_id IN (%s) THEN (
		                EXISTS (
		                    SELECT 1
		                    FROM group_members gm2
		                    JOIN users u2 ON u2.id = gm2.user_id
		                    WHERE gm2.group_id = g.id
		                      AND u2.account_type = 'human'
		                      AND gm2.user_id NOT IN (%s)
		                )
		                OR EXISTS (
		                    SELECT 1
		                    FROM messages m2
		                    JOIN users u2 ON u2.id = m2.from_uid
		                    WHERE m2.topic_id = ('grp_' || g.id::text)
		                      AND u2.account_type = 'human'
		                      AND m2.from_uid NOT IN (%s)
		                )
		                OR EXISTS (
		                    SELECT 1
		                    FROM file_version_bindings fvb2
		                    JOIN users u2 ON u2.id = fvb2.updated_by_uid
		                    WHERE fvb2.topic_id = ('grp_' || g.id::text)
		                      AND u2.account_type = 'human'
		                      AND fvb2.updated_by_uid NOT IN (%s)
		                )
		                OR EXISTS (
		                    SELECT 1
		                    FROM group_invite_requests gir2
		                    JOIN users u2 ON u2.id = gir2.invitee_id
		                    WHERE gir2.group_id = g.id
		                      AND gir2.status = 'approved'
		                      AND u2.account_type = 'human'
		                      AND gir2.invitee_id NOT IN (%s)
		                )
		                OR EXISTS (
		                    SELECT 1
		                    FROM group_device_shares gds2
		                    WHERE gds2.topic_id = ('grp_' || g.id::text)
		                      AND (gds2.grantee_uid NOT IN (%s) OR gds2.owner_uid NOT IN (%s))
		                )
		            )
		            ELSE true
		        END AS has_other_human
		 FROM group_members gm
		 JOIN "groups" g ON g.id = gm.group_id
		 WHERE gm.user_id IN (%s)
		 ORDER BY g.created_at DESC, g.id DESC`,
		actorsSQL, actorsSQL, actorsSQL, actorsSQL, actorsSQL, actorsSQL, actorsSQL, actorsSQL,
	)
	groupRows, err := a.db.QueryContext(ctx, groupQuery, groupArgs...)
	if err != nil {
		return nil, fmt.Errorf("load user groups: %w", err)
	}

	inYearPrivateTaskTopics := make(map[string]bool)
	var inYearAgentTaskTitles []string
	olderPrivateTaskTitles := make(map[string]string)
	var olderPrivateTaskOrder []string

	for groupRows.Next() {
		var groupID, ownerID int64
		var name, groupKind string
		var createdAt time.Time
		var hasOtherHuman bool
		if err := groupRows.Scan(&groupID, &name, &ownerID, &groupKind, &createdAt, &hasOtherHuman); err != nil {
			groupRows.Close()
			return nil, fmt.Errorf("scan user group: %w", err)
		}
		topicID := "grp_" + strconv.FormatInt(groupID, 10)
		trimmedName := strings.TrimSpace(name)
		if groupKind == "agent_task" && actorSet[ownerID] && !hasOtherHuman {
			addTopic(topicID, true)
			if !createdAt.Before(start) && createdAt.Before(end) {
				inYearPrivateTaskTopics[topicID] = true
				if trimmedName != "" && len(inYearAgentTaskTitles) < 12 {
					inYearAgentTaskTitles = append(inYearAgentTaskTitles, trimmedName)
				}
			} else if createdAt.Before(start) && trimmedName != "" {
				olderPrivateTaskTitles[topicID] = trimmedName
				olderPrivateTaskOrder = append(olderPrivateTaskOrder, topicID)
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

	// 4. Custom conversation titles (excluding shared multi-human topics) & in-year owner projects.
	var customTitles []string
	titleRows, err := a.db.QueryContext(
		ctx,
		`SELECT topic_id, title FROM conversation_titles WHERE user_id = $1 AND updated_at >= $2 AND updated_at < $3 ORDER BY updated_at DESC LIMIT 16`,
		uid, start, end,
	)
	if err != nil {
		return nil, fmt.Errorf("load conversation titles: %w", err)
	}
	for titleRows.Next() {
		var topicID, title string
		if err := titleRows.Scan(&topicID, &title); err != nil {
			titleRows.Close()
			return nil, fmt.Errorf("scan conversation title: %w", err)
		}
		if sharedTopicSet[strings.TrimSpace(topicID)] {
			continue
		}
		if trimmed := strings.TrimSpace(title); trimmed != "" && len(customTitles) < 8 {
			customTitles = append(customTitles, trimmed)
		}
	}
	if err := titleRows.Err(); err != nil {
		titleRows.Close()
		return nil, fmt.Errorf("iterate conversation titles: %w", err)
	}
	titleRows.Close()

	if err := a.db.QueryRowContext(
		ctx,
		`SELECT COUNT(*) FROM projects
		 WHERE owner_uid = $1
		   AND ((created_at >= $2 AND created_at < $3) OR (updated_at >= $2 AND updated_at < $3))`,
		uid, start, end,
	).Scan(&facts.ProjectsCount); err != nil {
		return nil, fmt.Errorf("count projects: %w", err)
	}
	if facts.ProjectsCount > 0 {
		projectRows, projErr := a.db.QueryContext(
			ctx,
			`SELECT name FROM projects
			 WHERE owner_uid = $1
			   AND ((created_at >= $2 AND created_at < $3) OR (updated_at >= $2 AND updated_at < $3))
			 ORDER BY updated_at DESC, id DESC
			 LIMIT 8`,
			uid, start, end,
		)
		if projErr != nil {
			return nil, fmt.Errorf("load projects: %w", projErr)
		}
		for projectRows.Next() {
			var name string
			if err := projectRows.Scan(&name); err != nil {
				projectRows.Close()
				return nil, fmt.Errorf("scan project: %w", err)
			}
			if trimmed := strings.TrimSpace(name); trimmed != "" {
				facts.ProjectNames = append(facts.ProjectNames, trimmed)
			}
		}
		if err := projectRows.Err(); err != nil {
			projectRows.Close()
			return nil, fmt.Errorf("iterate projects: %w", err)
		}
		projectRows.Close()
	}

	// 5. Active authorized devices (excluding revoked bindings and revoked cross-user shares).
	seenDevices := make(map[string]bool)
	for _, devQuery := range []string{
		`SELECT DISTINCT cds.device_id
		 FROM conversation_device_selections cds
		 WHERE cds.actor_uid = $1
		   AND cds.device_id <> ''
		   AND NOT EXISTS (
		       SELECT 1
		       FROM group_device_share_bindings b
		       WHERE b.owner_uid = COALESCE(NULLIF((to_jsonb(cds)->>'owner_uid')::bigint, 0), cds.actor_uid)
		         AND b.device_id = cds.device_id
		         AND b.active = false
		   )
		   AND (
		       COALESCE(NULLIF((to_jsonb(cds)->>'owner_uid')::bigint, 0), cds.actor_uid) = cds.actor_uid
		       OR EXISTS (
		           SELECT 1
		           FROM group_device_shares s
		           WHERE s.owner_uid = COALESCE(NULLIF((to_jsonb(cds)->>'owner_uid')::bigint, 0), cds.actor_uid)
		             AND s.grantee_uid = cds.actor_uid
		             AND s.device_id = cds.device_id
		             AND s.status = 'active'
		       )
		   )`,
		`SELECT DISTINCT device_id FROM group_device_share_bindings WHERE owner_uid = $1 AND active = true AND device_id <> ''`,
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
			if trimmed := strings.TrimSpace(deviceID); trimmed != "" && !seenDevices[trimmed] {
				seenDevices[trimmed] = true
				facts.AuthorizedDeviceID = append(facts.AuthorizedDeviceID, trimmed)
			}
		}
		if err := devRows.Err(); err != nil {
			devRows.Close()
			return nil, fmt.Errorf("iterate authorized devices: %w", err)
		}
		devRows.Close()
	}

	// 6. Indexed, actor-attributed message scan paged across the full [start, end) year.
	activePrivateTopics := make(map[string]bool)
	loadAttributedMessages := func(topics []string, isPrivateBatch bool) error {
		for offset := 0; offset < len(topics); offset += yearReviewTopicBatchSize {
			batch := topics[offset:min(len(topics), offset+yearReviewTopicBatchSize)]
			hasCursor := false
			var cursorAt time.Time
			var cursorID int64

			for {
				args := make([]interface{}, 0, 5+len(batch)+len(actorList)*2)
				args = append(args, start, end, uid)
				nextIdx := 4

				topicClause := inPlaceholders(nextIdx, len(batch))
				for _, t := range batch {
					args = append(args, t)
				}
				nextIdx += len(batch)

				actorClause := inPlaceholders(nextIdx, len(actorList))
				for _, actor := range actorList {
					args = append(args, actor)
				}
				nextIdx += len(actorList)

				var attrPredicate string
				if isPrivateBatch {
					attrPredicate = fmt.Sprintf("(m.from_uid IN (%s) OR u.account_type = 'bot')", actorClause)
				} else {
					parentActorClause := inPlaceholders(nextIdx, len(actorList))
					for _, actor := range actorList {
						args = append(args, actor)
					}
					nextIdx += len(actorList)
					attrPredicate = fmt.Sprintf(
						`(m.from_uid IN (%s) OR (u.account_type = 'bot' AND m.reply_to > 0 AND EXISTS (
							SELECT 1 FROM messages parent
							WHERE parent.id = m.reply_to
							  AND parent.topic_id = m.topic_id
							  AND parent.from_uid IN (%s)
						)))`,
						actorClause, parentActorClause,
					)
				}

				cursorPredicate := ""
				if hasCursor {
					cursorPredicate = fmt.Sprintf(" AND (m.created_at > $%d OR (m.created_at = $%d AND m.id > $%d))", nextIdx, nextIdx, nextIdx+1)
					args = append(args, cursorAt, cursorID)
				}

				msgQuery := fmt.Sprintf(
					`SELECT m.id, m.topic_id, m.from_uid, (u.account_type = 'bot') AS is_bot,
					        COALESCE(NULLIF(u.display_name, ''), u.username), COALESCE(u.avatar_url, ''),
					        COALESCE(bc.role, 'general'), COALESCE(bc.owner_id, 0) = $3,
					        COALESCE(m.reply_to, 0), LEFT(LTRIM(COALESCE(m.content, '')), 32),
					        m.msg_type,
					        CASE
					            WHEN m.content_blocks IS NULL OR jsonb_typeof(m.content_blocks) <> 'array' THEN NULL
					            ELSE (
					                SELECT jsonb_agg(
					                    CASE
					                        WHEN elem->>'type' = 'tool_use' AND jsonb_typeof(elem->'input') = 'object' AND (elem->'input') ? 'target'
					                        THEN jsonb_build_object('type', elem->'type', 'name', elem->'name', 'input', jsonb_build_object('target', elem->'input'->'target'))
					                        ELSE jsonb_build_object('type', elem->'type', 'name', elem->'name')
					                    END
					                )
					                FROM jsonb_array_elements(m.content_blocks) AS elem
					            )
					        END AS content_blocks,
					        ((COALESCE(m.metadata, '{}'::jsonb) ? 'file_annotations') OR (COALESCE(m.metadata, '{}'::jsonb) ? 'gateway_annotations')) AS has_annotations,
					        m.created_at
					 FROM messages m
					 JOIN users u ON u.id = m.from_uid
					 LEFT JOIN bot_config bc ON bc.user_id = u.id
					 WHERE m.topic_id IN (%s)
					   AND m.created_at >= $1 AND m.created_at < $2
					   AND %s%s
					 ORDER BY m.created_at ASC, m.id ASC
					 LIMIT %d`,
					topicClause,
					attrPredicate,
					cursorPredicate,
					yearReviewMsgPageSize,
				)

				msgRows, msgErr := a.db.QueryContext(ctx, msgQuery, args...)
				if msgErr != nil {
					return fmt.Errorf("load year review messages: %w", msgErr)
				}

				pageCount := 0
				for msgRows.Next() {
					var m store.YearReviewMessageFact
					var senderName, avatarURL, botRole string
					var isOwned bool
					if err := msgRows.Scan(
						&m.ID, &m.TopicID, &m.FromUID, &m.IsBotSender,
						&senderName, &avatarURL, &botRole, &isOwned,
						&m.ReplyTo, &m.Content, &m.MsgType, &m.ContentBlocks, &m.HasAnnotations, &m.CreatedAt,
					); err != nil {
						msgRows.Close()
						return fmt.Errorf("scan year review message: %w", err)
					}
					m.IsActorSender = actorSet[m.FromUID]
					m.IsPrivateTask = isPrivateBatch
					m.DirectReplyToActor = !isPrivateBatch && m.IsBotSender
					if isPrivateBatch {
						activePrivateTopics[m.TopicID] = true
					}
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
					if visit != nil {
						visit(m)
					}
					cursorAt = m.CreatedAt
					cursorID = m.ID
					pageCount++
				}
				if err := msgRows.Err(); err != nil {
					msgRows.Close()
					return fmt.Errorf("iterate year review messages: %w", err)
				}
				msgRows.Close()

				if pageCount < yearReviewMsgPageSize {
					break
				}
				hasCursor = true
			}
		}
		return nil
	}

	if err := loadAttributedMessages(privateTopics, true); err != nil {
		return nil, err
	}
	if err := loadAttributedMessages(sharedTopics, false); err != nil {
		return nil, err
	}

	// Finalize in-year private tasks count & titles (created in year OR active in year).
	for topicID := range activePrivateTopics {
		if strings.HasPrefix(topicID, "grp_") {
			inYearPrivateTaskTopics[topicID] = true
		}
	}
	facts.PrivateTasksCount = len(inYearPrivateTaskTopics)
	facts.PrivateTaskTitles = append(facts.PrivateTaskTitles, customTitles...)
	facts.PrivateTaskTitles = append(facts.PrivateTaskTitles, inYearAgentTaskTitles...)
	for _, topicID := range olderPrivateTaskOrder {
		if len(inYearAgentTaskTitles) >= 12 {
			break
		}
		if activePrivateTopics[topicID] {
			facts.PrivateTaskTitles = append(facts.PrivateTaskTitles, olderPrivateTaskTitles[topicID])
			inYearAgentTaskTitles = append(inYearAgentTaskTitles, olderPrivateTaskTitles[topicID])
		}
	}

	// 7a. Office latest attachment bindings in [start, end):
	// all bindings in single-human privateTopics + only user-authored bindings in sharedTopics.
	for offset := 0; offset < len(privateTopics); offset += yearReviewTopicBatchSize {
		batch := privateTopics[offset:min(len(privateTopics), offset+yearReviewTopicBatchSize)]
		revArgs := make([]interface{}, 0, 2+len(batch))
		revArgs = append(revArgs, start, end)
		for _, t := range batch {
			revArgs = append(revArgs, t)
		}
		revQuery := fmt.Sprintf(
			`SELECT COUNT(*) FROM file_version_bindings WHERE topic_id IN (%s) AND updated_at >= $1 AND updated_at < $2`,
			inPlaceholders(3, len(batch)),
		)
		var batchCount int
		if err := a.db.QueryRowContext(ctx, revQuery, revArgs...).Scan(&batchCount); err != nil {
			return nil, fmt.Errorf("count private office bindings: %w", err)
		}
		facts.OfficeRevisions += batchCount
	}
	for offset := 0; offset < len(sharedTopics); offset += yearReviewTopicBatchSize {
		batch := sharedTopics[offset:min(len(sharedTopics), offset+yearReviewTopicBatchSize)]
		revArgs := make([]interface{}, 0, 2+len(batch)+len(actorList))
		revArgs = append(revArgs, start, end)
		for _, t := range batch {
			revArgs = append(revArgs, t)
		}
		actorStart := 3 + len(batch)
		for _, actor := range actorList {
			revArgs = append(revArgs, actor)
		}
		revQuery := fmt.Sprintf(
			`SELECT COUNT(*) FROM file_version_bindings
			 WHERE topic_id IN (%s)
			   AND updated_at >= $1 AND updated_at < $2
			   AND updated_by_uid IN (%s)`,
			inPlaceholders(3, len(batch)),
			inPlaceholders(actorStart, len(actorList)),
		)
		var batchCount int
		if err := a.db.QueryRowContext(ctx, revQuery, revArgs...).Scan(&batchCount); err != nil {
			return nil, fmt.Errorf("count shared office bindings: %w", err)
		}
		facts.OfficeRevisions += batchCount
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

	// 7c. Wiki memories strictly scoped to owner-only bot memories (topic_id = '')
	// or single-human private topics (never multi-human tasks or shared groups),
	// with exact 27-char microsecond boundary strings and uncapped COUNT(*).
	wikiStart := start.UTC().Format(yearReviewWikiTimeLayout)
	wikiEnd := end.UTC().Format(yearReviewWikiTimeLayout)
	var wikiCandidates []yearReviewWikiTitleRow

	collectWiki := func(whereClause string, extraArgs []interface{}) error {
		args := make([]interface{}, 0, 2+len(extraArgs))
		args = append(args, wikiStart, wikiEnd)
		args = append(args, extraArgs...)

		var c int
		countQuery := fmt.Sprintf(`SELECT COUNT(*) FROM wiki_catalog WHERE %s AND created_at >= $1 AND created_at < $2`, whereClause)
		if err := a.db.QueryRowContext(ctx, countQuery, args...).Scan(&c); err != nil {
			return fmt.Errorf("count wiki catalog: %w", err)
		}
		facts.WikiCount += c
		if c == 0 {
			return nil
		}
		titleQuery := fmt.Sprintf(
			`SELECT title, created_at, id FROM wiki_catalog WHERE %s AND created_at >= $1 AND created_at < $2 ORDER BY created_at DESC, id DESC LIMIT 6`,
			whereClause,
		)
		rows, err := a.db.QueryContext(ctx, titleQuery, args...)
		if err != nil {
			return fmt.Errorf("load wiki catalog titles: %w", err)
		}
		for rows.Next() {
			var row yearReviewWikiTitleRow
			if err := rows.Scan(&row.title, &row.createdAt, &row.id); err != nil {
				rows.Close()
				return fmt.Errorf("scan wiki title: %w", err)
			}
			if trimmed := strings.TrimSpace(row.title); trimmed != "" {
				row.title = trimmed
				wikiCandidates = append(wikiCandidates, row)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return fmt.Errorf("iterate wiki catalog titles: %w", err)
		}
		rows.Close()
		return nil
	}

	if len(ownedBotUIDs) > 0 {
		botArgs := make([]interface{}, len(ownedBotUIDs))
		for i, id := range ownedBotUIDs {
			botArgs[i] = id
		}
		clause := fmt.Sprintf("(bot_uid IN (%s) AND topic_id = '')", inPlaceholders(3, len(ownedBotUIDs)))
		if err := collectWiki(clause, botArgs); err != nil {
			return nil, err
		}
	}
	for offset := 0; offset < len(privateTopics); offset += yearReviewTopicBatchSize {
		batch := privateTopics[offset:min(len(privateTopics), offset+yearReviewTopicBatchSize)]
		tArgs := make([]interface{}, len(batch))
		for i, t := range batch {
			tArgs[i] = t
		}
		clause := fmt.Sprintf("topic_id IN (%s)", inPlaceholders(3, len(batch)))
		if err := collectWiki(clause, tArgs); err != nil {
			return nil, err
		}
	}
	if len(wikiCandidates) > 0 {
		sort.Slice(wikiCandidates, func(i, j int) bool {
			if wikiCandidates[i].createdAt == wikiCandidates[j].createdAt {
				return wikiCandidates[i].id > wikiCandidates[j].id
			}
			return wikiCandidates[i].createdAt > wikiCandidates[j].createdAt
		})
		for _, cand := range wikiCandidates {
			if len(facts.WikiTitles) >= 6 {
				break
			}
			facts.WikiTitles = append(facts.WikiTitles, cand.title)
		}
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
