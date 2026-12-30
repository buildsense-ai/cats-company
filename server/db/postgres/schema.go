package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/openchat/openchat/server/db/artifactreview"
)

const (
	// schemaMigrationTimeout bounds one full idempotent schema pass. Individual
	// DDL statements keep the short 1s lock_timeout below so a blocked ALTER
	// never queues every later query on the table behind it; instead they are
	// retried until the transient blocker goes away or the per-statement budget
	// runs out.
	schemaMigrationTimeout         = 180 * time.Second
	defaultSchemaLockRetryBudget   = 45 * time.Second
	defaultSchemaLockRetryInterval = 1500 * time.Millisecond
)

// CreateSchema creates all required database tables and idempotent indexes.
func (a *Adapter) CreateSchema() error {
	// A separate pool keeps migration settings out of request connections.
	ctx, cancel := context.WithTimeout(context.Background(), schemaMigrationTimeout)
	defer cancel()
	db, err := sql.Open("pgx", a.dsn)
	if err != nil {
		return fmt.Errorf("open postgres schema connection: %w", err)
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire postgres schema connection: %w", err)
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, `SET lock_timeout = '1s'`); err != nil {
		return fmt.Errorf("set postgres schema lock timeout: %w", err)
	}
	return a.createSchema(ctx, conn)
}

func (a *Adapter) createSchema(ctx context.Context, conn *sql.Conn) error {
	statements := []string{
		createUpdatedAtFunction,
		createUsersTable,
		createAnnualReports,
		createPushSubscriptionsTable,
		createFriendsTable,
		createTopicsTable,
		createProjectsTable,
		createProjectTopicsTable,
		createConversationTitlesTable,
		createConversationNotificationMutesTable,
		createConversationDeviceSelectionsTable,
		createGroupDeviceShares,
		upgradeConversationDeviceSelectionOwner,
		createMessagesTable,
		createFileUploadsTable,
		createFileMessageBindingsTable,
		createFileMediaSessionsTable,
		createFileVersionBindingsTable,
		createMessageSearchDocument,
		createMessageSearchGrams,
		createArtifactAppMetadataTable,
		createArtifactAnnotationGrantsTable,
		createPersonalWorkbenchAppsTable,
		artifactreview.Table,
		artifactreview.PolicyTable,
		// 000100：列在这里补，回填和索引要等它读的表和列就绪，排在 bot_config 之后。
		migrateArtifactAppMetadataAddOwnerUID,
		createConversationTaskStatusesTable,
		createConversationTaskStatusSourcesTable,
		createConversationTaskRunsTable,
		createAgentArtifactTagsTable,
		createImageUpscaleTasksTable,
		createArtifactRuntimeStatesTable,
		createArtifactRuntimeRunsTable,
		migrateArtifactRuntimeRunsAddDeliveryClaimedAt,
		createArtifactRuntimeAdmissionLockTable,
		seedArtifactRuntimeAdmissionLock,
		createArtifactRuntimeEventSequencesTable,
		createArtifactRuntimeEventsTable,
		migrateArtifactRuntimeEventsV2,
		createBotConnectionGenerationsTable,
		createBotConfigTable,
		createSkillHubPublicationEntriesTable,
		createSkillHubPublicationOutboxTable,
		createSkillHubPublicationAdmissionTable,
		migrateSkillHubPublicationDelivery,
		migrateSkillHubPublicationCancellation,
		createSkillHubPublicationUploadGrantsTable,
		createSkillHubPublicationCloudReceiptsTable,
		createSkillHubPublicationCancellationIntentsTable,
		createSkillHubPublicationCancellationDeliveriesTable,
		createSkillHubPublicationCommitTables,
		createSkillHubPublicationCommitDeliveriesTable,
		createSkillHubPublicationCapturesTable,
		createSkillHubPublicationCaptureDeliveriesTable,
		createSkillHubPublicationUploadDeliveriesTable,
		createSkillHubPublicationRepairTables,
		createSkillHubPublicationRepairModelCallsTable,
		createSkillHubPublicationDescriptionTables,
		createSkillHubPublicationDescriptionApplicationTable,
		createSkillHubPublicationDescriptionAcceptanceTable,
		createSkillHubPublicationDescriptionReleaseIntentTable,
		createSkillHubPublicationDescriptionReleasePermitTable,
		createSkillHubPublicationDescriptionReleaseTerminalTable,
		createSkillHubPublicationDescriptionReconcilesTable,
		createBotInviteCodesTable,
		createBotSkillMutationsTable,
		migrateBotSkillMutationsAddActivationFacts,
		createBotSkillMutationsActiveIndex,
		createRateLimitTable,
		createGroupsTable,
		createGroupMembersTable,
		createGroupAgentTurnsTable,
		createWikiCatalog,
		createWikiInjections,
		createGroupInviteRequestsTable,
		createFeedbackReportsTable,
		createRecruitingApplicationsTable,
		createRecruitingSubmittedIndex,
		createRecruitingAttachmentsTable,
		createAuthServicesTable,
		createCommercialPlansTable,
		migrateCommercialPlansAddSaleFields,
		migrateCommercialPlansAddRealCost,
		migrateCommercialPlansAddInternalQuota,
		createCommercialInviteCodesTable,
		migrateCommercialInviteWorkerCredits,
		createCommercialEntitlementsTable,
		createCommercialQuotaGrantsTable,
		createCommercialPlanTokenQuotasTable,
		createCommercialQuotaLedgerTable,
		createCommercialOrdersTable,
		createCommercialOrderRequestIDsTable,
		createCommercialPaymentEventsTable,
		createCloudWorkerCreditsTable,
		migrateCloudWorkerCreditsEntitlement,
		createCloudWorkerLifecyclesTable,
		migrateCloudWorkerECS,
		migrateCloudWorkerReminders,
		createCloudWorkerBindingsTable,
		migrateCloudWorkerDeploymentProfiles,
		// Shared-container workers are issued from the same invite/credit
		// paths as dedicated ones, so the profile CHECK constraints must
		// accept packed_shared.
		activateCloudWorkerPackedSharedProfile,
		// Earlier builds copied the ECS machine parameters into shared-container
		// deployment snapshots; a packed worker has none of them.
		stripPackedSharedMachineSettings,
		// A paid credit must be able to wait for capacity instead of failing
		// the purchase when a tier pool is momentarily full.
		allowCloudWorkerCreditQueuedState,
		createCommercialManagedRelayBudgetsTable,
		createCommercialOperatorEventsTable,
		migrateCommercialRefundColumns,
		migrateCommercialPlanManagement,
		// Per-plan policy for whether the startup reconcile may add newly
		// onboarded relay models to a plan.
		migrateCommercialPlansAutoUpdateModels,
		// The upgrade ladder used to be a slug allow-list in Go. It is a column
		// now, so a package that replaces an old one joins the ladder by setting
		// a number instead of by editing the control plane.
		migrateCommercialPlansAddTier,
		// The model-set migrations used to run here. Each one re-applied a
		// literal model list on every startup, so a plan an operator edited was
		// silently reverted on the next restart, and onboarding a model on the
		// relay needed a control-plane change. The relay catalog plus
		// ReconcileCommercialPlanModels (wired in cmd/server.go) maintain the
		// paid plans now, so these are no longer executed.
		//
		// Their constants stay defined and stay byte-identical to the numbered
		// .sql files, which remain the documented history of each change and keep
		// their up/down symmetry. Test*StartupMigrationMatchesFile still compares
		// the two, and the migration integration tests still exercise the SQL
		// against a real database.
		migrateCommercialAutoRenew,
		createCommercialOpsActions,
		createChannelAgentEntriesTable,
		createChannelAgentAccessRequestsTable,
		createChannelAgentBindingsTable,
		createChannelRouteSelectionLocksTable,
		createChannelAgentRoutesTable,
		createChannelIdentityMobileLinksTable,
		createChannelGroupMobileLinksTable,
		createChannelGroupBindingsTable,
		createChannelNativeGroupsTable,
		createWeixinClawBotTokensTable,
		migrateChannelNativeGroupsAddLastEventID,
		migrateChannelNativeGroupsAddLastEventTime,
		migrateChannelNativeGroupsAddLastEventClaimedAt,
		migrateGroupsAddKind,
		migrateGroupsBackfillChannelManagedKind,
		migrateUsersAddBotDisclose,
		migrateMessagesAddReplyTo,
		migrateBotConfigAddAPIKey,
		migrateBotConfigAddOwnerID,
		// 000100 的数据部分：回填读 bot_config.owner_id，必须排在上面的建表和加列
		// 之后，否则空库执行到这条会因为关系不存在而中断整个建表流程；索引最后建，
		// 和编号迁移一样是 表 -> 列 -> 回填 -> 索引。
		migrateArtifactAppMetadataBackfillOwnerUID,
		migrateArtifactAppMetadataOwnerIndex,
		migrateBotConfigAddVisibility,
		migrateBotConfigAddSkillsVisibility,
		migrateBotConfigAddTenantName,
		migratePackedKeep,
		migrateBotConfigAddBodyID,
		migrateBotConfigAddCloudOfficialBodyID,
		migrateBotConfigAddRole,
		migrateBotConfigAddDescription,
		migrateBotConfigAddArtifactUploadPolicy,
		migrateBotConfigAddConversationModels,
		migrateBotConfigAddSkillMutationMode,
		migrateChannelAgentEntriesAddAppID,
		migrateChannelAgentEntriesAddAccessMode,
		migrateChannelAgentEntriesDefaultAccessMode,
		migrateChannelAgentBindingsAddActorUID,
		migrateChannelAgentBindingsAddCanonicalUID,
		migrateChannelAgentBindingsAddDeviceAccessEnabled,
		migrateChannelAgentBindingsEnableCanonicalDeviceAccess,
		migrateChannelGroupBindingsAddSelectedAt,
		migrateChannelGroupBindingsBackfillSelectedAt,
		migrateChannelGroupBindingsSelectedAtDefault,
		migrateChannelGroupBindingsSelectedAtNotNull,
		migrateMessagesAddCodeMode,
		migrateMessagesAddClientMsgID,
		migrateMessagesAddMetadata,
		migrateGroupsAddCreatedAtColumn,
		migrateGroupsBackfillCreatedAt,
		migrateGroupsCreatedAtDefault,
		migrateGroupsCreatedAtNotNull,
		migrateGroupsAddAnnouncement,
		migrateGroupMembersAddMuted,
		migrateConversationTaskStatusSourcesAddEventUpdatedAt,
		createServiceAgentsTable,
		createServiceAgentVersionsTable,
		migrateServiceAgentVersionsAddPackageJson,
		createServiceAgentVersionsAssetsHashIndex,
		migrateServiceAgentsAddOwnership,
		createServiceAgentsOwnerIndex,
		createServiceSessionsTable,
		createServiceRunsTable,
		migrateServiceRunsClientTokenNullable,
		createServiceRunEventsTable,
		createServiceSessionCheckpointsTable,
		createServiceInstancesTable,
		migrateServiceInstancesAddOwnerUID,
		migrateServiceAgentsAddSelfIntro,
		createServiceWorkerTokensTable,
		createServiceRunsCreatedAtIndex,
		createServiceRunReceiptsTable,
		createServiceRunReceiptsPendingIndex,
		createServiceRunLedgerTable,
		// 000047：已存在的 service_run_ledger 不会被 CREATE TABLE IF NOT EXISTS
		// 补列，必须显式 ALTER，否则下面的部分索引引用 billing_state 会让整个
		// schema 初始化 fatal（2026-10-21 生产部署因此崩溃回滚）。
		migrateServiceRunLedgerAddBillingState,
		createServiceRunLedgerIndexes,
		createServiceAgentSubscriptionsTable,
		// Credit ledger foundation (migration 000068). PostgreSQL only, not wired
		// to any route, product, payment or relay path yet.
		createModelCreditLedgerTables,
		// Independent credit product (migration 000069): the plan sells paid
		// model credit, the order snapshots the amount, and the ledger guards
		// accept the single negative refund row. It runs after the ledger
		// tables above because it alters their constraints.
		migrateCommercialModelCreditUnits,
		// 月额度自然月周期（migration 000070）：订阅的日锚点、邀请自己的赠送额度、
		// 以及账本的 expire 事件。它必须排在 069 之后，因为它重建了 069 的
		// event_type / request_id 约束。
		migrateModelCreditMonthlyPeriods,
		// 原始任务门禁 + 单任务保留（migration 000071）：root 任务表、账户上的透支
		// 名额、以及预留的 root/unfunded 列。它必须排在 068 之后，因为它改了
		// model_credit_reservations 的合计约束。
		migrateModelCreditTasks,
		// 点数充值与云机器升配（migration 000074）：commercial_orders 增加
		// kind 并允许充值订单没有 plan_id，另建升配的报价/操作/权益三张表。
		// 放在 commercial_orders 与 model credit 两边都就绪之后。
		migrateCreditTopupAndMachineUpgrade,
		createCommercialRefundHolds,
		createMachineUpgradeReviewAuditTable,
		// 邀请兑换的期限点数快照（migration 000077）：commercial_entitlements 增加一列
		// 可空的 invite_monthly_units（写入值恒 > 0，无回填）。放在商业权益表与
		// model credit 基础结构都就绪之后，只加列和 CHECK，不改任何既有行。
		migrateCommercialEntitlementInviteMonthlyUnits,
		migrateModelCreditMonthlyRollover,
		createCommercialInviteMonthlyRepairs,
		migrateModelCreditPostpaid,
		// Cats 算力任务（migration 000083）：不可变的 JSONB 报价快照 + 任务生命周期
		// 行。钱走 model credit 账本（用 quote_id 作幂等键），所以必须排在 068 之后；
		// 两张表都只引用 users，与云机器升配互不相干。
		createComputeTaskTables,
		// 000086：已有 compute_tasks 表补齐数据库容量预留字段。
		migrateComputeTaskAdmission,
		// 000087：作业结束即结算、回收在后台继续所需的三列。
		migrateComputeTaskSettle,
		createUserReferralCodesTable,
		addCommercialOrderTierSnapshot,
		createBetaOpsSchema,
		// Cats 算力任务终态回执收件箱（migration 000085）：quote_id 唯一引用
		// compute_tasks，一个任务至多一份回执。必须排在 083 之后（外键指向
		// compute_tasks）；与 service_run_receipts 是两条独立链路。
		createComputeTaskReceiptsTable,
		// 000088：回执要投给「发起报价的 bot」，而不是只投给调用者账号。
		// 必须排在 083/085 之后（三张表都已存在）。
		migrateComputeTaskNotifyBot,
		// 000109：一个任务允许 settled 与 final 两阶段回执。
		migrateComputeTaskReceiptEvents,
		// 000111：历史终态任务回填 settled_*，并禁止终态行再次缺少结算事实。
		migrateComputeTaskSettledBackfill,
		createECSRentalTables,
		createECSJobs,
		createComputeTransfers,
		createUsersIndexes,
		createFriendsIndexes,
		createTopicsIndexes,
		createProjectIndexes,
		createMessagesIndexes,
		createConversationTaskStatusIndexes,
		createBotConfigIndexes,
		createGroupMembersIndexes,
		createFeedbackIndexes,
		createAuthServicesIndexes,
		createCommercialIndexes,
		createChannelAgentIndexes,
		createUpdatedAtTriggers,
		createConversationTaskAggregateClock,
		backfillConversationTaskRuns,
		createSchemaMigrationsTable,
		createSchemaMigrationsBaseline,
	}
	groupsColumnMigrations := map[string]string{
		migrateGroupsAddKind:            "group_kind",
		migrateGroupsAddCreatedAtColumn: "created_at",
		migrateGroupsAddAnnouncement:    "announcement",
	}
	for _, statement := range statements {
		if statement == migrateUsersAddBotDisclose {
			// IF NOT EXISTS on ALTER still requests ACCESS EXCLUSIVE.
			var exists bool
			if err := conn.QueryRowContext(ctx, `SELECT EXISTS (
				SELECT 1 FROM pg_catalog.pg_attribute
				WHERE attrelid = 'users'::regclass AND attname = 'bot_disclose'
				  AND attnum > 0 AND NOT attisdropped)`).Scan(&exists); err != nil {
				return fmt.Errorf("inspect users.bot_disclose: %w", err)
			}
			if exists {
				continue
			}
		}
		if statement == migrateArtifactAppMetadataAddOwnerUID {
			// Same reason as bot_disclose: an ALTER takes ACCESS EXCLUSIVE even
			// when it changes nothing, and this one runs on every boot.
			var exists bool
			if err := conn.QueryRowContext(ctx, `SELECT EXISTS (
				SELECT 1 FROM pg_catalog.pg_attribute
				WHERE attrelid = 'artifact_app_metadata'::regclass AND attname = 'owner_uid'
				  AND attnum > 0 AND NOT attisdropped)`).Scan(&exists); err != nil {
				return fmt.Errorf("inspect artifact_app_metadata.owner_uid: %w", err)
			}
			if exists {
				continue
			}
		}
		if column, ok := groupsColumnMigrations[statement]; ok {
			// "groups" is a hot table: skip ADD COLUMN IF NOT EXISTS once the
			// column exists instead of taking ACCESS EXCLUSIVE on every boot.
			exists, err := schemaColumnExists(ctx, conn, "groups", column)
			if err != nil {
				return fmt.Errorf("inspect groups.%s: %w", column, err)
			}
			if exists {
				continue
			}
		}
		if err := a.execSchemaStatement(ctx, conn, statement); err != nil {
			return err
		}
	}
	if err := ensureChannelAgentBindingUniqueIncludesAgent(ctx, conn); err != nil {
		return err
	}
	if err := a.execSchemaStatement(ctx, conn, migrateSessionForks); err != nil {
		return fmt.Errorf("session fork schema: %w", err)
	}
	// Concurrent index builds can wait for old snapshots, even when those
	// readers never touched messages. Keep that wait under the overall schema
	// deadline, not the short lock budget used for blocking DDL above.
	if _, err := conn.ExecContext(ctx, `SET lock_timeout = 0`); err != nil {
		return fmt.Errorf("set postgres concurrent index lock timeout: %w", err)
	}
	for _, statement := range []string{createComputeOpsIndex, createComputeLedgerIndex} {
		if _, err := conn.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("compute operations index: %w", err)
		}
	}
	if err := a.ensureMessageSearchIndexOnConn(ctx, conn); err != nil {
		return fmt.Errorf("message search index: %w", err)
	}
	return nil
}

func schemaColumnExists(ctx context.Context, conn *sql.Conn, table, column string) (bool, error) {
	var exists bool
	err := conn.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM pg_catalog.pg_attribute
		WHERE attrelid = to_regclass($1)::oid AND attname = $2
		  AND attnum > 0 AND NOT attisdropped)`, table, column).Scan(&exists)
	return exists, err
}

func (a *Adapter) execSchemaStatement(ctx context.Context, conn *sql.Conn, statement string) error {
	budget := a.schemaLockRetryBudget
	if budget <= 0 {
		budget = defaultSchemaLockRetryBudget
	}
	interval := a.schemaLockRetryInterval
	if interval <= 0 {
		interval = defaultSchemaLockRetryInterval
	}
	attempts, err := retrySchemaLockTimeout(ctx, func(ctx context.Context) error {
		_, err := conn.ExecContext(ctx, statement)
		return err
	}, budget, interval)
	if err == nil {
		return nil
	}
	if !isSchemaLockTimeout(err) {
		return fmt.Errorf("postgres schema statement %.80q failed: %w", strings.TrimSpace(statement), err)
	}
	return fmt.Errorf("postgres schema statement %.80q failed (attempts=%d): %w (lock blockers: %s)",
		strings.TrimSpace(statement), attempts, err, describeSchemaLockBlockers(conn))
}

func isSchemaLockTimeout(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "55P03"
}

func retrySchemaLockTimeout(ctx context.Context, exec func(context.Context) error, budget, interval time.Duration) (int, error) {
	if interval <= 0 {
		interval = defaultSchemaLockRetryInterval
	}
	started := time.Now()
	attempts := 0
	for {
		attempts++
		err := exec(ctx)
		if err == nil {
			return attempts, nil
		}
		if !isSchemaLockTimeout(err) {
			return attempts, err
		}
		if time.Since(started) >= budget {
			return attempts, err
		}
		if attempts == 1 || attempts%5 == 0 {
			log.Printf("postgres schema lock timeout (attempt %d, waited %s); retrying in %s",
				attempts, time.Since(started).Round(time.Millisecond), interval)
		}
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return attempts, fmt.Errorf("%w (context: %w)", err, ctx.Err())
		case <-timer.C:
		}
	}
}

func describeSchemaLockBlockers(conn *sql.Conn) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	rows, err := conn.QueryContext(ctx, `SELECT pid, COALESCE(usename, ''), COALESCE(application_name, ''),
		COALESCE(state, ''), COALESCE(wait_event_type, ''), COALESCE(wait_event, ''),
		COALESCE(GREATEST(0, EXTRACT(EPOCH FROM (now() - xact_start))::bigint), 0),
		COALESCE(GREATEST(0, EXTRACT(EPOCH FROM (now() - query_start))::bigint), 0),
		COALESCE(left(query, 120), '')
		FROM pg_stat_activity
		WHERE datname = current_database() AND pid <> pg_backend_pid()
		  AND (state LIKE 'idle in transaction%'
		       OR (state = 'active' AND wait_event_type = 'Lock')
		       OR (xact_start IS NOT NULL AND now() - xact_start > interval '3 seconds')
		       OR (query_start IS NOT NULL AND now() - query_start > interval '3 seconds'))
		ORDER BY xact_start NULLS LAST
		LIMIT 5`)
	if err != nil {
		return fmt.Sprintf("diagnostics unavailable: %v", err)
	}
	defer rows.Close()
	var entries []string
	for rows.Next() {
		var pid int
		var user, app, state, waitType, waitEvent, query string
		var xactAge, queryAge int64
		if err := rows.Scan(&pid, &user, &app, &state, &waitType, &waitEvent, &xactAge, &queryAge, &query); err != nil {
			return fmt.Sprintf("diagnostics scan failed: %v", err)
		}
		query = strings.Join(strings.Fields(query), " ")
		if len(query) > 120 {
			query = query[:120] + "..."
		}
		entries = append(entries, fmt.Sprintf("pid=%d user=%s app=%s state=%s wait=%s/%s xact_age=%ds query_age=%ds query=%q",
			pid, user, app, state, waitType, waitEvent, xactAge, queryAge, query))
	}
	if err := rows.Err(); err != nil {
		return fmt.Sprintf("diagnostics read failed: %v", err)
	}
	if len(entries) == 0 {
		return "none (no idle-in-transaction or >3s sessions in current database)"
	}
	return strings.Join(entries, " | ")
}

func ensureChannelAgentBindingUniqueIncludesAgent(ctx context.Context, conn *sql.Conn) error {
	row := conn.QueryRowContext(ctx,
		`SELECT COALESCE(string_agg(att.attname, ',' ORDER BY cols.ord), '')
		 FROM pg_constraint con
		 JOIN unnest(con.conkey) WITH ORDINALITY AS cols(attnum, ord) ON true
		 JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = cols.attnum
		 WHERE con.conrelid = 'channel_agent_bindings'::regclass
		   AND con.conname = 'uk_channel_agent_binding_identity'`,
	)
	var columns string
	if err := row.Scan(&columns); err != nil {
		return fmt.Errorf("inspect channel agent binding unique constraint: %w", err)
	}
	expected := "channel,channel_app_id,channel_user_id,channel_conversation_id,agent_uid"
	if strings.TrimSpace(columns) == expected {
		return nil
	}
	if _, err := conn.ExecContext(ctx, migrateChannelAgentBindingsUniqueIncludesAgent); err != nil {
		return fmt.Errorf("migrate channel agent binding unique constraint: %w", err)
	}
	return nil
}

const createUpdatedAtFunction = `
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
`

const createUsersTable = `
CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    username VARCHAR(64) NOT NULL UNIQUE,
    email VARCHAR(255) DEFAULT NULL,
    phone VARCHAR(32) DEFAULT NULL,
    display_name VARCHAR(128) NOT NULL DEFAULT '',
    avatar_url VARCHAR(512) DEFAULT NULL,
    account_type VARCHAR(16) NOT NULL DEFAULT 'human' CHECK (account_type IN ('human','bot','service')),
    pass_hash BYTEA NOT NULL,
    state SMALLINT NOT NULL DEFAULT 0,
    bot_disclose BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createPushSubscriptionsTable = `
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    uid BIGINT NOT NULL,
    endpoint VARCHAR(512) NOT NULL UNIQUE,
    p256dh VARCHAR(256) NOT NULL,
    auth VARCHAR(128) NOT NULL,
    registration_id VARCHAR(64) NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_push_subscriptions_uid FOREIGN KEY (uid) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_uid ON push_subscriptions (uid);
`

const createFriendsTable = `
CREATE TABLE IF NOT EXISTS friends (
    id BIGSERIAL PRIMARY KEY,
    from_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','blocked')),
    message VARCHAR(255) DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_friend_pair UNIQUE (from_user_id, to_user_id)
);
`

const createTopicsTable = `
CREATE TABLE IF NOT EXISTS topics (
    id VARCHAR(64) PRIMARY KEY,
    type VARCHAR(16) NOT NULL DEFAULT 'p2p' CHECK (type IN ('p2p','group')),
    name VARCHAR(128) DEFAULT '',
    owner_id BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createProjectsTable = `
CREATE TABLE IF NOT EXISTS projects (
    id BIGSERIAL PRIMARY KEY,
    owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_projects_owner_name UNIQUE (owner_uid, name)
);
`

const createProjectTopicsTable = `
CREATE TABLE IF NOT EXISTS project_topics (
    owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_id VARCHAR(64) NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (owner_uid, topic_id)
);
`

const createConversationTitlesTable = `
CREATE TABLE IF NOT EXISTS conversation_titles (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_id VARCHAR(64) NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    title VARCHAR(80) NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, topic_id)
);
`

const createConversationNotificationMutesTable = `
CREATE TABLE IF NOT EXISTS conversation_notification_mutes (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- A P2P topic is created on its first message, while a user may mute the
    -- visible conversation before then.
    topic_id VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, topic_id)
);
`

const createMessagesTable = `
CREATE TABLE IF NOT EXISTS messages (
    id BIGSERIAL PRIMARY KEY,
    topic_id VARCHAR(64) NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    from_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    msg_type VARCHAR(16) NOT NULL DEFAULT 'text' CHECK (msg_type IN ('text','image','voice','file')),
    content_blocks JSONB DEFAULT NULL,
    mode VARCHAR(20) DEFAULT 'normal',
    role VARCHAR(20) DEFAULT NULL,
    reply_to BIGINT DEFAULT NULL,
    client_msg_id VARCHAR(128) DEFAULT NULL,
    metadata JSONB DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createFileVersionBindingsTable = `
CREATE TABLE IF NOT EXISTS file_version_bindings (
    id BIGSERIAL PRIMARY KEY,
    topic_id VARCHAR(64) NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    source_message_id BIGINT NOT NULL,
    source_attachment_index INTEGER NOT NULL,
    source_file_key VARCHAR(255) NOT NULL,
    latest_file_key VARCHAR(255) NOT NULL,
    latest_url VARCHAR(1024) NOT NULL,
    latest_name VARCHAR(255) NOT NULL,
    latest_size BIGINT NOT NULL DEFAULT 0,
    latest_mime_type VARCHAR(255) NOT NULL,
    updated_by_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_file_version_bindings_source UNIQUE (topic_id, source_message_id, source_attachment_index)
);
CREATE INDEX IF NOT EXISTS idx_file_version_bindings_topic_updated
    ON file_version_bindings (topic_id, updated_at);
`

const createConversationTaskStatusesTable = `
CREATE TABLE IF NOT EXISTS conversation_task_statuses (
    topic_id VARCHAR(64) PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
    run_id VARCHAR(128) DEFAULT '',
    state VARCHAR(20) NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','running','completed','failed','cancelled','stale','waiting')),
    summary TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    source_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    expires_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createConversationTaskStatusSourcesTable = `
CREATE TABLE IF NOT EXISTS conversation_task_status_sources (
    topic_id VARCHAR(64) NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    source_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    run_id VARCHAR(128) DEFAULT '',
    state VARCHAR(20) NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','running','completed','failed','cancelled','stale','waiting')),
    summary TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    expires_at TIMESTAMPTZ DEFAULT NULL,
    event_updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (topic_id, source_uid)
);
`

const createAgentArtifactTagsTable = `
CREATE TABLE IF NOT EXISTS agent_artifact_tags (
    agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artifact_id VARCHAR(200) NOT NULL,
    tag VARCHAR(128) NOT NULL,
    created_by BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_uid, artifact_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_agent_artifact_tags_agent_tag
    ON agent_artifact_tags (agent_uid, tag);
`

const createImageUpscaleTasksTable = `
CREATE TABLE IF NOT EXISTS image_upscale_tasks (
    process_id VARCHAR(128) PRIMARY KEY,
    owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_image_upscale_tasks_expires_at ON image_upscale_tasks (expires_at);
`

const createArtifactRuntimeStatesTable = `
CREATE TABLE IF NOT EXISTS artifact_runtime_states (
    agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artifact_id VARCHAR(64) NOT NULL,
    namespace VARCHAR(64) NOT NULL,
    document_key VARCHAR(128) NOT NULL,
    value_json JSONB NOT NULL,
    revision BIGINT NOT NULL CHECK (revision > 0),
    updated_by_uid BIGINT NOT NULL,
    updated_by_type VARCHAR(16) NOT NULL CHECK (updated_by_type IN ('viewer','agent')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_uid, artifact_id, namespace, document_key)
);
`

const createArtifactRuntimeRunsTable = `
CREATE TABLE IF NOT EXISTS artifact_runtime_runs (
    task_id VARCHAR(64) PRIMARY KEY,
    task_ref_hash CHAR(64) NOT NULL UNIQUE,
    run_id VARCHAR(64) NOT NULL UNIQUE,
    actor_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_id VARCHAR(128) NOT NULL,
    agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artifact_id VARCHAR(64) NOT NULL,
    artifact_title VARCHAR(256) NOT NULL DEFAULT '',
    artifact_kind VARCHAR(64) NOT NULL DEFAULT '',
    artifact_url TEXT NOT NULL,
    publish_version INTEGER NOT NULL DEFAULT 0,
    displayed_version BIGINT NOT NULL CHECK (displayed_version > 0),
    preview_node_id VARCHAR(128) NOT NULL DEFAULT '',
    preview_connection_id VARCHAR(128) NOT NULL DEFAULT '',
    action_id VARCHAR(128) NOT NULL,
    action_title VARCHAR(256) NOT NULL,
    action_description VARCHAR(500) NOT NULL,
    input_schema JSONB NOT NULL,
    payload_json JSONB NOT NULL,
    page_context_json JSONB NOT NULL,
    completion_mode VARCHAR(32) NOT NULL CHECK (completion_mode = 'runtime_state'),
    status VARCHAR(16) NOT NULL CHECK (status IN ('submitted','running','completed','failed')),
    code VARCHAR(64) NOT NULL DEFAULT '',
    message VARCHAR(500) NOT NULL DEFAULT '',
    delivery_claimed BOOLEAN NOT NULL DEFAULT FALSE,
    delivery_client_id VARCHAR(128) NOT NULL DEFAULT '',
    delivery_claimed_at TIMESTAMPTZ,
    delivered BOOLEAN NOT NULL DEFAULT FALSE,
    executor_run_id VARCHAR(128) NOT NULL DEFAULT '',
    executor_state VARCHAR(32) NOT NULL DEFAULT '',
    executor_finished_at TIMESTAMPTZ,
    result_id VARCHAR(64) NOT NULL DEFAULT '',
    applied_event_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_artifact_runtime_runs_artifact
    ON artifact_runtime_runs (agent_uid, artifact_id, actor_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifact_runtime_runs_expires
    ON artifact_runtime_runs (status, expires_at);
`

const migrateArtifactRuntimeRunsAddDeliveryClaimedAt = `
ALTER TABLE artifact_runtime_runs
    ADD COLUMN IF NOT EXISTS delivery_claimed_at TIMESTAMPTZ;
UPDATE artifact_runtime_runs
SET delivery_claimed_at = updated_at
WHERE delivery_claimed = TRUE AND delivery_claimed_at IS NULL;
`

const createArtifactRuntimeAdmissionLockTable = `
CREATE TABLE IF NOT EXISTS artifact_runtime_admission_lock (
    lock_id SMALLINT PRIMARY KEY CHECK (lock_id = 1)
);
`

const seedArtifactRuntimeAdmissionLock = `
INSERT INTO artifact_runtime_admission_lock (lock_id)
VALUES (1)
ON CONFLICT (lock_id) DO NOTHING;
`

// ---- service agents（计划① Task 2；设计 §3.3/§4）----

const createServiceAgentsTable = `
CREATE TABLE IF NOT EXISTS service_agents (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    slug VARCHAR(64) NOT NULL UNIQUE,
    name VARCHAR(128) NOT NULL,
    state VARCHAR(16) NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);`

const createServiceAgentVersionsTable = `
CREATE TABLE IF NOT EXISTS service_agent_versions (
    agent_id BIGINT NOT NULL REFERENCES service_agents(id) ON DELETE CASCADE,
    version BIGINT NOT NULL,
    definition_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    assets_hash VARCHAR(64) NOT NULL DEFAULT '',
    package_json JSONB DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_id, version)
);`

// 云端包分发（000029 编号迁移镜像）：老库补列 + 内容寻址按 hash 查包索引。
const migrateServiceAgentVersionsAddPackageJson = `
ALTER TABLE service_agent_versions
    ADD COLUMN IF NOT EXISTS package_json JSONB DEFAULT NULL;`

const createServiceAgentVersionsAssetsHashIndex = `
CREATE INDEX IF NOT EXISTS idx_service_agent_versions_assets_hash
    ON service_agent_versions (assets_hash);`

// 归属与可见性（设计 §4.3 P2）：internal=平台/运维发布，user=用户自助上架。
const migrateServiceAgentsAddOwnership = `
ALTER TABLE service_agents
    ADD COLUMN IF NOT EXISTS owner_kind VARCHAR(16) NOT NULL DEFAULT 'internal',
    ADD COLUMN IF NOT EXISTS owner_uid BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS visibility VARCHAR(16) NOT NULL DEFAULT 'public';`

const createServiceAgentsOwnerIndex = `
CREATE INDEX IF NOT EXISTS idx_service_agents_owner
    ON service_agents (owner_uid);`

const createServiceSessionsTable = `
CREATE TABLE IF NOT EXISTS service_sessions (
    session_id VARCHAR(64) PRIMARY KEY,
    agent_id BIGINT NOT NULL REFERENCES service_agents(id),
    definition_rev BIGINT NOT NULL,
    assets_hash VARCHAR(64) NOT NULL DEFAULT '',
    caller_uid BIGINT NOT NULL,
    caller_bot_uid BIGINT NOT NULL DEFAULT 0,
    state VARCHAR(16) NOT NULL DEFAULT 'active',
    last_event_seq BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_service_sessions_caller
    ON service_sessions (agent_id, caller_uid, caller_bot_uid);`

const createServiceRunsTable = `
CREATE TABLE IF NOT EXISTS service_runs (
    run_id VARCHAR(64) PRIMARY KEY,
    session_id VARCHAR(64) NOT NULL REFERENCES service_sessions(session_id) ON DELETE CASCADE,
    state VARCHAR(16) NOT NULL DEFAULT 'submitted',
    client_token VARCHAR(128) DEFAULT NULL,
    input_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    instance_id VARCHAR(64) NOT NULL DEFAULT '',
    lease_epoch BIGINT NOT NULL DEFAULT 0,
    lease_expires_at TIMESTAMPTZ,
    attempts INT NOT NULL DEFAULT 0,
    result_id VARCHAR(64) NOT NULL DEFAULT '',
    usage_json JSONB,
    result_json JSONB,
    checkpoint_ref VARCHAR(128) NOT NULL DEFAULT '',
    error_text TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (session_id, client_token)
);`

// 000031 镜像：幂等键可选 → NULL 语义（多 NULL 不违反 UNIQUE；此前空串使同会话
// 第二次不带 client_token 的调用永久撞唯一约束）。
const migrateServiceRunsClientTokenNullable = `
ALTER TABLE service_runs
    ALTER COLUMN client_token DROP NOT NULL;`

const createServiceRunEventsTable = `
CREATE TABLE IF NOT EXISTS service_run_events (
    run_id VARCHAR(64) NOT NULL REFERENCES service_runs(run_id) ON DELETE CASCADE,
    seq BIGINT NOT NULL,
    type VARCHAR(48) NOT NULL,
    payload_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (run_id, seq)
);`

const createServiceSessionCheckpointsTable = `
CREATE TABLE IF NOT EXISTS service_session_checkpoints (
    session_id VARCHAR(64) NOT NULL REFERENCES service_sessions(session_id) ON DELETE CASCADE,
    revision BIGINT NOT NULL,
    snapshot_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (session_id, revision)
);`

// 实例心跳注册（000032 编号迁移镜像；设计 §7.1“实例在线数”数据源）。
// owner_uid：这条 worker 属于哪个账号（心跳鉴权解出；0=平台内部 worker）。
// 没有它就无法按账号预检「你这边有没有 worker」——claim 是 per-user 的，
// 别人的 worker 对本应用毫无意义。
const createServiceInstancesTable = `
CREATE TABLE IF NOT EXISTS service_instances (
    instance_id VARCHAR(64) PRIMARY KEY,
    owner_uid BIGINT NOT NULL DEFAULT 0,
    active_runs INT NOT NULL DEFAULT 0,
    metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);`

// 已存在的 service_instances 不会被 CREATE TABLE IF NOT EXISTS 补列，必须显式 ALTER。
// 历史行默认 0（平台内部），它们的 worker 下次心跳就会写入真实 owner。
const migrateServiceInstancesAddOwnerUID = `
ALTER TABLE service_instances
ADD COLUMN IF NOT EXISTS owner_uid BIGINT NOT NULL DEFAULT 0;`

// 自述（self_intro）：应用在跑完之后「建议」的自我描述，等人确认才写进 definition。
// 单独存一列而不是直接改良 definition —— 因为写描述的是模型，不是人：
// 它能建议，但不能替人决定对外文案。
const migrateServiceAgentsAddSelfIntro = `
ALTER TABLE service_agents
    ADD COLUMN IF NOT EXISTS self_intro_description TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS self_intro_input_schema TEXT NOT NULL DEFAULT '';`

// 用户自己的 worker 凭据（per-user）：worker 用它只能认领「自己拥有的应用」的 run，
// 不再依赖全局实例 token（拿到就能领别人的 run）。库里只存 sha256，明文仅创建时返回。
const createServiceWorkerTokensTable = `
CREATE TABLE IF NOT EXISTS service_worker_tokens (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    uid BIGINT NOT NULL,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    token_prefix VARCHAR(16) NOT NULL DEFAULT '',
    label VARCHAR(64) NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_service_worker_tokens_uid
    ON service_worker_tokens (uid);`

const createServiceRunsCreatedAtIndex = `
CREATE INDEX IF NOT EXISTS idx_service_runs_created_at
    ON service_runs (created_at DESC);`

// 生命周期回注收件箱（000033 编号迁移镜像；设计 §3.3-2/§4.8-2）。
const createServiceRunReceiptsTable = `
CREATE TABLE IF NOT EXISTS service_run_receipts (
    receipt_id VARCHAR(64) PRIMARY KEY,
    run_id VARCHAR(64) NOT NULL REFERENCES service_runs(run_id) ON DELETE CASCADE,
    session_id VARCHAR(64) NOT NULL,
    caller_uid BIGINT NOT NULL,
    status VARCHAR(32) NOT NULL,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    delivery_attempts INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    delivered_at TIMESTAMPTZ
);`

const createServiceRunReceiptsPendingIndex = `
CREATE INDEX IF NOT EXISTS idx_service_run_receipts_pending
    ON service_run_receipts (created_at) WHERE delivered_at IS NULL;`

// run 级账本（000046 / 设计 §4.5）：谁调用谁付费、按量计费。
const createServiceRunLedgerTable = `
CREATE TABLE IF NOT EXISTS service_run_ledger (
    run_id            VARCHAR(64) PRIMARY KEY,
    session_id        VARCHAR(64) NOT NULL,
    agent_id          BIGINT NOT NULL,
    agent_slug        VARCHAR(64) NOT NULL,
    owner_kind        VARCHAR(16) NOT NULL DEFAULT 'internal',
    owner_uid         BIGINT NOT NULL DEFAULT 0,
    caller_uid        BIGINT NOT NULL,
    caller_bot_uid    BIGINT NOT NULL DEFAULT 0,
    runner_type       VARCHAR(16) NOT NULL DEFAULT 'codex',
    status            VARCHAR(16) NOT NULL,
    prompt_tokens     BIGINT NOT NULL DEFAULT 0,
    completion_tokens BIGINT NOT NULL DEFAULT 0,
    duration_ms       BIGINT NOT NULL DEFAULT 0,
    pricing_json      JSONB,
    currency          VARCHAR(8) NOT NULL DEFAULT 'CNY',
    gross_micros      BIGINT NOT NULL DEFAULT 0,
    fee_micros        BIGINT NOT NULL DEFAULT 0,
    net_micros        BIGINT NOT NULL DEFAULT 0,
    payer_uid         BIGINT NOT NULL DEFAULT 0,
    payee_uid         BIGINT NOT NULL DEFAULT 0,
    billing_state     VARCHAR(24) NOT NULL DEFAULT 'free',
    finished_at       TIMESTAMPTZ NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);`

// 结算状态（000047）：free / settled_platform / pending_credit / charged / charge_failed。
// charged 与 charge_failed 只是 billing_state 的新取值，不需要加列。
const migrateServiceRunLedgerAddBillingState = `
ALTER TABLE service_run_ledger
    ADD COLUMN IF NOT EXISTS billing_state VARCHAR(24) NOT NULL DEFAULT 'free';

CREATE INDEX IF NOT EXISTS idx_service_run_ledger_pending
    ON service_run_ledger (payer_uid) WHERE billing_state = 'pending_credit';`

const createServiceRunLedgerIndexes = `
CREATE INDEX IF NOT EXISTS idx_service_run_ledger_payer
    ON service_run_ledger (payer_uid, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_run_ledger_payee
    ON service_run_ledger (payee_uid, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_run_ledger_agent
    ON service_run_ledger (agent_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_run_ledger_pending
    ON service_run_ledger (payer_uid) WHERE billing_state = 'pending_credit';
-- 结算器按 finished_at 扫待扣行（代扣扫描，不回看 payer）。
CREATE INDEX IF NOT EXISTS idx_service_run_ledger_settle
    ON service_run_ledger (finished_at) WHERE billing_state = 'pending_credit';`

const createServiceAgentSubscriptionsTable = `
CREATE TABLE IF NOT EXISTS service_agent_subscriptions (
    uid BIGINT NOT NULL,
    agent_id BIGINT NOT NULL REFERENCES service_agents(id) ON DELETE CASCADE,
    hidden BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (uid, agent_id)
);`

const createArtifactRuntimeEventSequencesTable = `
CREATE TABLE IF NOT EXISTS artifact_runtime_event_sequences (
    agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artifact_id VARCHAR(64) NOT NULL,
    last_event_id BIGINT NOT NULL CHECK (last_event_id > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_uid, artifact_id)
);
`

const createArtifactRuntimeEventsTable = `
CREATE TABLE IF NOT EXISTS artifact_runtime_events (
    id BIGSERIAL PRIMARY KEY,
    artifact_event_id BIGINT NOT NULL CHECK (artifact_event_id > 0),
    event_type VARCHAR(64) NOT NULL CHECK (event_type IN ('state.updated','run.started','result.applied','run.finished','run.error')),
    agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    artifact_id VARCHAR(64) NOT NULL,
    namespace VARCHAR(64) NOT NULL,
    document_key VARCHAR(128) NOT NULL,
    revision BIGINT NOT NULL CHECK (revision > 0),
    updated_by_uid BIGINT NOT NULL,
    updated_by_type VARCHAR(16) NOT NULL CHECK (updated_by_type IN ('viewer','agent')),
    task_id VARCHAR(64),
    run_id VARCHAR(64),
    executor_run_id VARCHAR(128),
    result_id VARCHAR(64),
    event_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (agent_uid, artifact_id, artifact_event_id)
);
`

const migrateArtifactRuntimeEventsV2 = `
ALTER TABLE artifact_runtime_events
    ADD COLUMN IF NOT EXISTS task_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS run_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS executor_run_id VARCHAR(128),
    ADD COLUMN IF NOT EXISTS result_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS event_data JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE artifact_runtime_events
    DROP CONSTRAINT IF EXISTS artifact_runtime_events_event_type_check;
ALTER TABLE artifact_runtime_events
    ADD CONSTRAINT artifact_runtime_events_event_type_check
    CHECK (event_type IN ('state.updated','run.started','result.applied','run.finished','run.error'));
CREATE INDEX IF NOT EXISTS idx_artifact_runtime_events_run
    ON artifact_runtime_events (agent_uid, artifact_id, run_id, artifact_event_id);
`

const migrateConversationTaskStatusSourcesAddEventUpdatedAt = `
ALTER TABLE conversation_task_status_sources
ADD COLUMN IF NOT EXISTS event_updated_at TIMESTAMPTZ;
UPDATE conversation_task_status_sources
SET event_updated_at = updated_at
WHERE event_updated_at IS NULL;
ALTER TABLE conversation_task_status_sources
ALTER COLUMN event_updated_at SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE conversation_task_status_sources
ALTER COLUMN event_updated_at SET NOT NULL;
`

const createBotConnectionGenerationsTable = `
CREATE TABLE IF NOT EXISTS bot_connection_generations (
    bot_uid BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    generation BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createBotConfigTable = `
CREATE TABLE IF NOT EXISTS bot_config (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    owner_id BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    api_endpoint VARCHAR(512) DEFAULT '',
    model VARCHAR(128) DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    config JSONB DEFAULT NULL,
    api_key VARCHAR(128) DEFAULT NULL,
    visibility VARCHAR(16) NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
	 skills_visibility VARCHAR(16) NOT NULL DEFAULT 'owner' CHECK (skills_visibility IN ('owner','authorized','public')),
    tenant_name VARCHAR(128) DEFAULT NULL,
    body_id VARCHAR(128) DEFAULT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'general',
    description TEXT NOT NULL DEFAULT '',
    artifact_upload_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    conversation_models JSONB NOT NULL DEFAULT '{}'::jsonb,
    skill_mutation_mode VARCHAR(16) NOT NULL DEFAULT 'owner_only'
        CONSTRAINT bot_config_skill_mutation_mode_check CHECK (skill_mutation_mode IN ('owner_only','shared_live')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

// Publication entry persistence is inert until the later delegated routes and
// dispatcher are implemented. Keep these definitions mirrored in migration
// 000028_skillhub_publication_entries (see docs/DB_MIGRATIONS.md).
const createSkillHubPublicationEntriesTable = `
CREATE TABLE IF NOT EXISTS skillhub_publication_entries (
    entry_id VARCHAR(41) PRIMARY KEY CHECK (entry_id ~ '^pubentry_[a-f0-9]{32}$'),
    request_id VARCHAR(128) NOT NULL CHECK (request_id ~ '^[A-Za-z0-9_-]{8,128}$'),
    actor_uid BIGINT NOT NULL CHECK (actor_uid > 0),
    bot_uid BIGINT NOT NULL CHECK (bot_uid > 0),
    entrypoint TEXT NOT NULL CHECK (entrypoint = 'workspace'),
    device_id VARCHAR(128) NOT NULL CHECK (device_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
    body_id VARCHAR(128) NOT NULL CHECK (body_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
    installation_id VARCHAR(128) NOT NULL CHECK (installation_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
    route_generation BIGINT NOT NULL CHECK (route_generation > 0),
    workspace_generation VARCHAR(128) NOT NULL CHECK (workspace_generation ~ '^[A-Za-z0-9._:-]{1,128}$'),
    local_skill_id VARCHAR(128) NOT NULL CHECK (local_skill_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
    identity_hash CHAR(64) NOT NULL CHECK (identity_hash ~ '^[a-f0-9]{64}$'),
    state TEXT NOT NULL DEFAULT 'waiting_runtime' CHECK (state = 'waiting_runtime'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (actor_uid, request_id),
    CHECK (actor_uid <> bot_uid)
);
CREATE INDEX IF NOT EXISTS idx_skillhub_publication_actor_created ON skillhub_publication_entries(actor_uid, created_at);
`

const createSkillHubPublicationOutboxTable = `
CREATE TABLE IF NOT EXISTS skillhub_publication_outbox (
    entry_id VARCHAR(41) PRIMARY KEY REFERENCES skillhub_publication_entries(entry_id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK (kind = 'capture_candidate'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
`

const createSkillHubPublicationAdmissionTable = `
CREATE TABLE IF NOT EXISTS skillhub_publication_admission (
    lock_id SMALLINT PRIMARY KEY CHECK (lock_id = 1)
);
INSERT INTO skillhub_publication_admission (lock_id) VALUES (1) ON CONFLICT DO NOTHING;
`

const createBotInviteCodesTable = `
CREATE TABLE IF NOT EXISTS bot_invite_codes (
    bot_uid BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code VARCHAR(32) NOT NULL UNIQUE,
    used_count BIGINT NOT NULL DEFAULT 0,
    revoked_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bot_invite_codes_code_active ON bot_invite_codes (code, revoked_at);
`

const createBotSkillMutationsTable = `
CREATE TABLE IF NOT EXISTS bot_skill_mutations (
    id BIGSERIAL PRIMARY KEY,
    bot_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    local_skill_id VARCHAR(128) NOT NULL,
    actor_user_uid BIGINT NOT NULL,
    source_topic_id VARCHAR(255) NOT NULL,
    source_message_id BIGINT NOT NULL,
    runtime_body_id VARCHAR(128) NOT NULL,
    client_request_id VARCHAR(128) NOT NULL,
    request_fingerprint CHAR(64) NOT NULL,
    operation VARCHAR(16) NOT NULL CHECK (operation IN ('create','replace','rollback')),
    candidate_content_hash CHAR(64) NOT NULL,
    expected_definition_revision BIGINT NOT NULL,
    expected_previous_content_hash CHAR(64) DEFAULT NULL,
    before_reference JSONB DEFAULT NULL,
    after_reference JSONB DEFAULT NULL,
    git_commit_sha VARCHAR(64) DEFAULT NULL,
    definition_revision BIGINT DEFAULT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'validating'
        CHECK (status IN ('validating','version_ready','definition_committed','activation_pending','active','rejected','compensation_pending','rolled_back')),
    error_code VARCHAR(64) DEFAULT NULL,
    error_summary VARCHAR(512) DEFAULT NULL,
    rollback_of BIGINT DEFAULT NULL REFERENCES bot_skill_mutations(id) ON DELETE SET NULL,
    lease_generation BIGINT NOT NULL DEFAULT 1,
    lease_expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    activated_at TIMESTAMPTZ DEFAULT NULL,
    CONSTRAINT uk_bot_skill_mutations_request UNIQUE (actor_user_uid, bot_uid, client_request_id)
);
CREATE INDEX IF NOT EXISTS idx_bot_skill_mutations_audit
    ON bot_skill_mutations (bot_uid, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_bot_skill_mutations_source
    ON bot_skill_mutations (source_topic_id, source_message_id);
`

const createBotSkillMutationsActiveIndex = `
CREATE UNIQUE INDEX IF NOT EXISTS uk_bot_skill_mutations_active
    ON bot_skill_mutations (bot_uid)
    WHERE status IN ('validating','version_ready','definition_committed','activation_pending','compensation_pending');
`

const migrateBotSkillMutationsAddActivationFacts = `
ALTER TABLE bot_skill_mutations
    ADD COLUMN IF NOT EXISTS activation_definition_revision BIGINT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS activation_skill_set_hash CHAR(64) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS activation_runtime_body_id VARCHAR(128) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS activation_installation_id VARCHAR(128) DEFAULT NULL;
`

const createRateLimitTable = `
CREATE TABLE IF NOT EXISTS rate_limits (
    account_type VARCHAR(16) PRIMARY KEY CHECK (account_type IN ('human','bot','service')),
    max_per_second INT NOT NULL DEFAULT 10,
    max_per_minute INT NOT NULL DEFAULT 120,
    burst_size INT NOT NULL DEFAULT 20
);
`

const createGroupsTable = `
CREATE TABLE IF NOT EXISTS "groups" (
    id BIGSERIAL PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_kind VARCHAR(32) NOT NULL DEFAULT 'standard',
    avatar_url VARCHAR(512) DEFAULT NULL,
    announcement TEXT DEFAULT NULL,
    max_members INT NOT NULL DEFAULT 200,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const migrateGroupsAddKind = `ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS group_kind VARCHAR(32) NOT NULL DEFAULT 'standard';`

const migrateGroupsBackfillChannelManagedKind = `
UPDATE "groups" g
SET group_kind = 'channel_managed'
FROM channel_native_groups cng
WHERE cng.group_id = g.id AND g.group_kind <> 'channel_managed';
`

const migrateChannelNativeGroupsAddLastEventID = `ALTER TABLE channel_native_groups ADD COLUMN IF NOT EXISTS last_event_id VARCHAR(128) NOT NULL DEFAULT '';`

const migrateChannelNativeGroupsAddLastEventTime = `ALTER TABLE channel_native_groups ADD COLUMN IF NOT EXISTS last_event_time BIGINT NOT NULL DEFAULT 0;`

const migrateChannelNativeGroupsAddLastEventClaimedAt = `ALTER TABLE channel_native_groups ADD COLUMN IF NOT EXISTS last_event_claimed_at BIGINT NOT NULL DEFAULT 0;`

const createGroupMembersTable = `
CREATE TABLE IF NOT EXISTS group_members (
    id BIGSERIAL PRIMARY KEY,
    group_id BIGINT NOT NULL REFERENCES "groups"(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(16) NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
    muted BOOLEAN NOT NULL DEFAULT FALSE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_group_user UNIQUE (group_id, user_id)
);
`

const createGroupAgentTurnsTable = `
CREATE TABLE IF NOT EXISTS group_agent_turns (
    group_id BIGINT NOT NULL REFERENCES "groups"(id) ON DELETE CASCADE,
    bot_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    initiator_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_seq_id BIGINT NOT NULL DEFAULT 0,
    run_id VARCHAR(128) NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, bot_uid)
);
CREATE INDEX IF NOT EXISTS idx_group_agent_turns_updated_at ON group_agent_turns (updated_at);
`

const createGroupInviteRequestsTable = `
CREATE TABLE IF NOT EXISTS group_invite_requests (
    id BIGSERIAL PRIMARY KEY,
    group_id BIGINT NOT NULL REFERENCES "groups"(id) ON DELETE CASCADE,
    inviter_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invitee_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    resolver_id BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_group_invite_request UNIQUE (group_id, invitee_id)
);
CREATE INDEX IF NOT EXISTS idx_group_invite_requests_pending
    ON group_invite_requests (group_id, status, created_at);
`

const createFeedbackReportsTable = `
CREATE TABLE IF NOT EXISTS feedback_reports (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category VARCHAR(16) NOT NULL DEFAULT 'bug' CHECK (category IN ('bug','suggestion','other')),
    title VARCHAR(160) DEFAULT '',
    description TEXT NOT NULL,
    page_url VARCHAR(1024) DEFAULT '',
    user_agent VARCHAR(512) DEFAULT '',
    status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','closed')),
    attachments JSONB DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createAuthServicesTable = `
CREATE TABLE IF NOT EXISTS auth_services (
    id BIGSERIAL PRIMARY KEY,
    slug VARCHAR(64) NOT NULL UNIQUE,
    name VARCHAR(128) NOT NULL,
    token_prefix VARCHAR(32) NOT NULL,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
    state SMALLINT NOT NULL DEFAULT 0,
    last_used_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createCommercialPlansTable = `
CREATE TABLE IF NOT EXISTS commercial_plans (
    id BIGSERIAL PRIMARY KEY,
    slug VARCHAR(64) NOT NULL UNIQUE,
    name VARCHAR(128) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
	price_fen BIGINT NOT NULL DEFAULT 0,
	currency VARCHAR(8) NOT NULL DEFAULT 'CNY',
	sale_state VARCHAR(16) NOT NULL DEFAULT 'hidden',
	purchase_limit INT NOT NULL DEFAULT 0,
    monthly_budget_cny NUMERIC(14,6) NOT NULL DEFAULT 0,
    real_cost_cny NUMERIC(14,6) NOT NULL DEFAULT 0,
    model_budgets JSONB NOT NULL DEFAULT '{}'::jsonb,
    internal_quota_tokens BIGINT NOT NULL DEFAULT 0,
    duration_days INT NOT NULL DEFAULT 30,
    state SMALLINT NOT NULL DEFAULT 0,
    sort_order INT NOT NULL DEFAULT 100,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_commercial_plans_state CHECK (state IN (0, 1)),
	CONSTRAINT chk_commercial_plans_price CHECK (price_fen >= 0),
	CONSTRAINT chk_commercial_plans_sale_state CHECK (sale_state IN ('hidden','test','public')),
	CONSTRAINT chk_commercial_plans_purchase_limit CHECK (purchase_limit >= 0),
    CONSTRAINT chk_commercial_plans_internal_quota_tokens CHECK (internal_quota_tokens >= 0),
    CONSTRAINT chk_commercial_plans_duration CHECK (duration_days > 0),
    CONSTRAINT chk_commercial_plans_budget CHECK (monthly_budget_cny >= 0),
    CONSTRAINT chk_commercial_plans_real_cost CHECK (real_cost_cny >= 0)
);
`

const migrateCommercialPlansAddSaleFields = `
ALTER TABLE commercial_plans ADD COLUMN IF NOT EXISTS price_fen BIGINT NOT NULL DEFAULT 0;
ALTER TABLE commercial_plans ADD COLUMN IF NOT EXISTS currency VARCHAR(8) NOT NULL DEFAULT 'CNY';
ALTER TABLE commercial_plans ADD COLUMN IF NOT EXISTS sale_state VARCHAR(16) NOT NULL DEFAULT 'hidden';
ALTER TABLE commercial_plans ADD COLUMN IF NOT EXISTS purchase_limit INT NOT NULL DEFAULT 0;
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_commercial_plans_price') THEN
		ALTER TABLE commercial_plans ADD CONSTRAINT chk_commercial_plans_price CHECK (price_fen >= 0);
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_commercial_plans_sale_state') THEN
		ALTER TABLE commercial_plans ADD CONSTRAINT chk_commercial_plans_sale_state CHECK (sale_state IN ('hidden','test','public'));
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_commercial_plans_purchase_limit') THEN
		ALTER TABLE commercial_plans ADD CONSTRAINT chk_commercial_plans_purchase_limit CHECK (purchase_limit >= 0);
	END IF;
END $$;
`

const migrateCommercialPlansAddRealCost = `
ALTER TABLE commercial_plans ADD COLUMN IF NOT EXISTS real_cost_cny NUMERIC(14,6) NOT NULL DEFAULT 0;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_commercial_plans_real_cost') THEN
        ALTER TABLE commercial_plans ADD CONSTRAINT chk_commercial_plans_real_cost CHECK (real_cost_cny >= 0);
    END IF;
END $$;
`

const migrateCommercialPlansAddInternalQuota = `
ALTER TABLE commercial_plans ADD COLUMN IF NOT EXISTS internal_quota_tokens BIGINT NOT NULL DEFAULT 0;
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_commercial_plans_internal_quota_tokens') THEN
		ALTER TABLE commercial_plans ADD CONSTRAINT chk_commercial_plans_internal_quota_tokens CHECK (internal_quota_tokens >= 0);
	END IF;
END $$;
`

const migrateCommercialInviteWorkerCredits = `
ALTER TABLE commercial_invite_codes ADD COLUMN IF NOT EXISTS cloud_worker_credits INT NOT NULL DEFAULT 0;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_commercial_invites_worker_credits') THEN
        ALTER TABLE commercial_invite_codes ADD CONSTRAINT chk_commercial_invites_worker_credits CHECK (cloud_worker_credits >= 0);
    END IF;
END $$;
`

const migrateCloudWorkerCreditsEntitlement = `
ALTER TABLE cloud_worker_credits ADD COLUMN IF NOT EXISTS entitlement_id BIGINT REFERENCES commercial_entitlements(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_cloud_worker_credits_entitlement ON cloud_worker_credits(entitlement_id) WHERE entitlement_id IS NOT NULL;
`

const createCommercialInviteCodesTable = `
CREATE TABLE IF NOT EXISTS commercial_invite_codes (
    id BIGSERIAL PRIMARY KEY,
    code VARCHAR(64) NOT NULL UNIQUE,
    plan_id BIGINT NOT NULL REFERENCES commercial_plans(id) ON DELETE RESTRICT,
    max_redemptions INT NOT NULL DEFAULT 1,
    redeemed_count INT NOT NULL DEFAULT 0,
    cloud_worker_credits INT NOT NULL DEFAULT 0,
    state SMALLINT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ DEFAULT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_by_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_commercial_invites_state CHECK (state IN (0, 1)),
    CONSTRAINT chk_commercial_invites_redemptions CHECK (max_redemptions > 0 AND redeemed_count >= 0 AND redeemed_count <= max_redemptions),
    CONSTRAINT chk_commercial_invites_worker_credits CHECK (cloud_worker_credits >= 0)
);
`

const createCommercialEntitlementsTable = `
CREATE TABLE IF NOT EXISTS commercial_entitlements (
    id BIGSERIAL PRIMARY KEY,
    uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id BIGINT NOT NULL REFERENCES commercial_plans(id) ON DELETE RESTRICT,
    source VARCHAR(32) NOT NULL DEFAULT 'manual',
    source_ref VARCHAR(128) NOT NULL DEFAULT '',
    state VARCHAR(16) NOT NULL DEFAULT 'active',
    starts_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_commercial_entitlements_state CHECK (state IN ('active','expired','revoked'))
);
`

const createCommercialQuotaGrantsTable = `
CREATE TABLE IF NOT EXISTS commercial_quota_grants (
    id BIGSERIAL PRIMARY KEY,
    uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id BIGINT DEFAULT NULL REFERENCES commercial_plans(id) ON DELETE SET NULL,
    invite_code_id BIGINT DEFAULT NULL REFERENCES commercial_invite_codes(id) ON DELETE SET NULL,
    grant_type VARCHAR(32) NOT NULL DEFAULT 'manual',
    model VARCHAR(128) NOT NULL DEFAULT '*',
    amount_cny NUMERIC(14,6) NOT NULL,
	reset_duration VARCHAR(16) NOT NULL DEFAULT '1M',
	effective_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	expires_at TIMESTAMPTZ DEFAULT NULL,
	source_ref VARCHAR(128) NOT NULL DEFAULT '',
	revoked_at TIMESTAMPTZ DEFAULT NULL,
	note TEXT NOT NULL DEFAULT '',
    operator_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_commercial_quota_grants_amount CHECK (amount_cny > 0)
);
`

const createCommercialPlanTokenQuotasTable = `
CREATE TABLE IF NOT EXISTS commercial_plan_token_quotas (
    plan_id BIGINT PRIMARY KEY REFERENCES commercial_plans(id) ON DELETE CASCADE,
    token_quota BIGINT NOT NULL DEFAULT 0,
    reset_duration VARCHAR(16) NOT NULL DEFAULT '1M',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_commercial_plan_token_quotas_quota CHECK (token_quota >= 0),
    CONSTRAINT chk_commercial_plan_token_quotas_duration CHECK (reset_duration IN ('1w', '1M'))
);
`

const createCommercialQuotaLedgerTable = `
CREATE TABLE IF NOT EXISTS commercial_quota_ledger (
    id BIGSERIAL PRIMARY KEY,
    uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    model VARCHAR(128) NOT NULL DEFAULT '*',
    amount_cny NUMERIC(14,6) NOT NULL,
    entry_type VARCHAR(32) NOT NULL,
    source_type VARCHAR(32) NOT NULL,
    source_id BIGINT DEFAULT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

// Keep the application-managed schema path compatible with databases created
// before refund support. SQL migration files are not executed by CreateSchema.
const migrateCommercialRefundColumns = `
ALTER TABLE commercial_orders
	ADD COLUMN IF NOT EXISTS refund_request_no VARCHAR(64) NOT NULL DEFAULT '',
	ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE commercial_quota_grants
	ADD COLUMN IF NOT EXISTS source_ref VARCHAR(128) NOT NULL DEFAULT '',
	ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ DEFAULT NULL;

UPDATE commercial_quota_grants
SET source_ref = substring(note FROM 7)
WHERE grant_type = 'order' AND source_ref = '' AND note LIKE 'order %';

UPDATE commercial_quota_grants
SET source_ref = substring(note FROM 8)
WHERE grant_type = 'invite' AND source_ref = '' AND note LIKE 'invite %';
`

// Paid plans use one shared Relay pool.  This migration keeps the pool size
// unchanged while making every public catalog model selectable, including for
// already-active order/invite/operator grants.  The exact two-model shape in
// the HAVING clause makes it safe to run on every application startup.
const migrateCommercialPaidPlansAllModels = `
UPDATE commercial_plans
SET model_budgets = CASE slug
    WHEN 'catsco-personal' THEN '{"MiniMax-M2.7":1750,"MiniMax-M3":1750,"deepseek-v4-flash":1750,"gpt-5.6-terra":1750,"gpt-5.6-sol":1750,"gpt-5.6-luna":1750}'::jsonb
    WHEN 'catsco-pro' THEN '{"MiniMax-M2.7":5250,"MiniMax-M3":5250,"deepseek-v4-flash":5250,"gpt-5.6-terra":5250,"gpt-5.6-sol":5250,"gpt-5.6-luna":5250}'::jsonb
    ELSE model_budgets
END
WHERE slug IN ('catsco-personal', 'catsco-pro');

UPDATE commercial_orders
SET plan_model_budgets = CASE plan_slug
    WHEN 'catsco-personal' THEN '{"MiniMax-M2.7":1750,"MiniMax-M3":1750,"deepseek-v4-flash":1750,"gpt-5.6-terra":1750,"gpt-5.6-sol":1750,"gpt-5.6-luna":1750}'::jsonb
    WHEN 'catsco-pro' THEN '{"MiniMax-M2.7":5250,"MiniMax-M3":5250,"deepseek-v4-flash":5250,"gpt-5.6-terra":5250,"gpt-5.6-sol":5250,"gpt-5.6-luna":5250}'::jsonb
    ELSE plan_model_budgets
END
WHERE plan_slug IN ('catsco-personal', 'catsco-pro')
  AND status IN ('created', 'pending', 'paid');

DO $$
DECLARE
    package RECORD;
    grant_row RECORD;
    paid_model TEXT;
    paid_amount NUMERIC(14,6);
    new_grant_id BIGINT;
BEGIN
    FOR package IN
        SELECT g.uid, g.plan_id, g.grant_type, g.source_ref,
               MIN(g.effective_at) AS effective_at,
               MAX(g.expires_at) AS expires_at,
               MAX(g.invite_code_id) AS invite_code_id,
               MAX(g.operator_uid) AS operator_uid,
               p.slug AS plan_slug, p.name AS plan_name
        FROM commercial_quota_grants g
        JOIN commercial_plans p ON p.id = g.plan_id
        WHERE p.slug IN ('catsco-personal', 'catsco-pro')
          AND g.grant_type IN ('order', 'invite', 'operator_plan')
          AND g.revoked_at IS NULL
          AND g.effective_at <= CURRENT_TIMESTAMP
          AND (g.expires_at IS NULL OR g.expires_at > CURRENT_TIMESTAMP)
          AND EXISTS (
              SELECT 1 FROM commercial_entitlements e
              WHERE e.uid = g.uid AND e.plan_id = g.plan_id
                AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
                AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
                AND e.source_ref = g.source_ref
                AND ((g.grant_type = 'operator_plan' AND e.source = 'operator')
                     OR (g.grant_type <> 'operator_plan' AND e.source = g.grant_type))
          )
        GROUP BY g.uid, g.plan_id, g.grant_type, g.source_ref, p.slug, p.name
        HAVING COUNT(*) = 2
           AND COUNT(DISTINCT g.model) = 2
           AND COUNT(*) FILTER (WHERE g.model IN ('gpt-5.6-terra', 'gpt-5.6-sol')) = 2
           AND COALESCE(SUM(g.amount_cny), 0) = CASE p.slug
               WHEN 'catsco-personal' THEN 10500
               WHEN 'catsco-pro' THEN 31500
           END
    LOOP
        FOR grant_row IN
            SELECT id, model, amount_cny
            FROM commercial_quota_grants
            WHERE uid = package.uid AND plan_id = package.plan_id
              AND grant_type = package.grant_type AND source_ref = package.source_ref
              AND revoked_at IS NULL
        LOOP
            INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
            VALUES (package.uid, grant_row.model, -grant_row.amount_cny, 'revoke',
                    'plan_model_migration', grant_row.id,
                    'replace paid plan two-model grant with all-model grant');
        END LOOP;

        UPDATE commercial_quota_grants
        SET revoked_at = CURRENT_TIMESTAMP,
            expires_at = LEAST(COALESCE(expires_at, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP)
        WHERE uid = package.uid AND plan_id = package.plan_id
          AND grant_type = package.grant_type AND source_ref = package.source_ref
          AND revoked_at IS NULL;

        paid_amount := CASE package.plan_slug WHEN 'catsco-personal' THEN 1750 WHEN 'catsco-pro' THEN 5250 END;
        FOREACH paid_model IN ARRAY ARRAY[
            'MiniMax-M2.7', 'MiniMax-M3', 'deepseek-v4-flash',
            'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna'
        ]
        LOOP
            INSERT INTO commercial_quota_grants(
                uid, plan_id, invite_code_id, grant_type, model, amount_cny,
                reset_duration, effective_at, expires_at, source_ref, note, operator_uid
            ) VALUES (
                package.uid, package.plan_id, package.invite_code_id, package.grant_type,
                paid_model, paid_amount, '1M', package.effective_at, package.expires_at,
                package.source_ref, 'paid plan all-model migration', package.operator_uid
            ) RETURNING id INTO new_grant_id;
            INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
            VALUES (package.uid, paid_model, paid_amount, 'grant', 'plan_model_migration', new_grant_id, package.plan_name);
        END LOOP;
    END LOOP;
END $$;
`

// Add GLM-5.3-Flash to every public plan without increasing the paid shared
// pool. The exact six-model predicate keeps startup migration idempotent and
// leaves manual and legacy quota untouched.
const migrateCommercialPlansGLM53Flash = `
UPDATE commercial_plans
SET model_budgets = CASE slug
    WHEN 'catsco-personal' THEN '{"MiniMax-M2.7":1500,"MiniMax-M3":1500,"deepseek-v4-flash":1500,"glm-5.3-flash":1500,"gpt-5.6-terra":1500,"gpt-5.6-sol":1500,"gpt-5.6-luna":1500}'::jsonb
    WHEN 'catsco-pro' THEN '{"MiniMax-M2.7":4500,"MiniMax-M3":4500,"deepseek-v4-flash":4500,"glm-5.3-flash":4500,"gpt-5.6-terra":4500,"gpt-5.6-sol":4500,"gpt-5.6-luna":4500}'::jsonb
    ELSE model_budgets
END
WHERE slug IN ('catsco-personal', 'catsco-pro');

-- Only unfulfilled orders use this snapshot to create future grants. Keep
-- fulfilled/refunding/refunded history immutable; their active grants are
-- migrated separately below.
UPDATE commercial_orders
SET plan_model_budgets = CASE plan_slug
    WHEN 'catsco-personal' THEN '{"MiniMax-M2.7":1500,"MiniMax-M3":1500,"deepseek-v4-flash":1500,"glm-5.3-flash":1500,"gpt-5.6-terra":1500,"gpt-5.6-sol":1500,"gpt-5.6-luna":1500}'::jsonb
    WHEN 'catsco-pro' THEN '{"MiniMax-M2.7":4500,"MiniMax-M3":4500,"deepseek-v4-flash":4500,"glm-5.3-flash":4500,"gpt-5.6-terra":4500,"gpt-5.6-sol":4500,"gpt-5.6-luna":4500}'::jsonb
    ELSE plan_model_budgets
END
WHERE plan_slug IN ('catsco-personal', 'catsco-pro')
  AND status IN ('created', 'pending', 'paid');

DO $$
DECLARE
    package RECORD;
    grant_row RECORD;
    paid_model TEXT;
    paid_amount NUMERIC(14,6);
    new_grant_id BIGINT;
BEGIN
    FOR package IN
        SELECT g.uid, g.plan_id, g.grant_type, g.source_ref,
               MIN(g.effective_at) AS effective_at,
               MAX(g.expires_at) AS expires_at,
               MAX(g.invite_code_id) AS invite_code_id,
               MAX(g.operator_uid) AS operator_uid,
               p.slug AS plan_slug, p.name AS plan_name
        FROM commercial_quota_grants g
        JOIN commercial_plans p ON p.id = g.plan_id
        WHERE p.slug IN ('catsco-personal', 'catsco-pro')
          AND g.grant_type IN ('order', 'invite', 'operator_plan')
          AND g.revoked_at IS NULL
          AND g.effective_at <= CURRENT_TIMESTAMP
          AND (g.expires_at IS NULL OR g.expires_at > CURRENT_TIMESTAMP)
          AND EXISTS (
              SELECT 1 FROM commercial_entitlements e
              WHERE e.uid = g.uid AND e.plan_id = g.plan_id
                AND e.state = 'active' AND e.starts_at <= CURRENT_TIMESTAMP
                AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
                AND e.source_ref = g.source_ref
                AND ((g.grant_type = 'operator_plan' AND e.source = 'operator')
                     OR (g.grant_type <> 'operator_plan' AND e.source = g.grant_type))
          )
        GROUP BY g.uid, g.plan_id, g.grant_type, g.source_ref, p.slug, p.name
        HAVING COUNT(*) = 6
           AND COUNT(DISTINCT g.model) = 6
           AND COUNT(*) FILTER (WHERE g.model IN (
               'MiniMax-M2.7', 'MiniMax-M3', 'deepseek-v4-flash',
               'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna'
           )) = 6
           AND COALESCE(SUM(g.amount_cny), 0) = CASE p.slug
               WHEN 'catsco-personal' THEN 10500
               WHEN 'catsco-pro' THEN 31500
           END
    LOOP
        FOR grant_row IN
            SELECT id, model, amount_cny
            FROM commercial_quota_grants
            WHERE uid = package.uid AND plan_id = package.plan_id
              AND grant_type = package.grant_type AND source_ref = package.source_ref
              AND revoked_at IS NULL
        LOOP
            INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
            VALUES (package.uid, grant_row.model, -grant_row.amount_cny, 'revoke',
                    'plan_model_migration', grant_row.id,
                    'replace paid plan six-model grant with GLM-5.3-Flash grant set');
        END LOOP;

        UPDATE commercial_quota_grants
        SET revoked_at = CURRENT_TIMESTAMP,
            expires_at = LEAST(COALESCE(expires_at, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP)
        WHERE uid = package.uid AND plan_id = package.plan_id
          AND grant_type = package.grant_type AND source_ref = package.source_ref
          AND revoked_at IS NULL;

        paid_amount := CASE package.plan_slug WHEN 'catsco-personal' THEN 1500 WHEN 'catsco-pro' THEN 4500 END;
        FOREACH paid_model IN ARRAY ARRAY[
            'MiniMax-M2.7', 'MiniMax-M3', 'deepseek-v4-flash', 'glm-5.3-flash',
            'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna'
        ]
        LOOP
            INSERT INTO commercial_quota_grants(
                uid, plan_id, invite_code_id, grant_type, model, amount_cny,
                reset_duration, effective_at, expires_at, source_ref, note, operator_uid
            ) VALUES (
                package.uid, package.plan_id, package.invite_code_id, package.grant_type,
                paid_model, paid_amount, '1M', package.effective_at, package.expires_at,
                package.source_ref, 'paid plan GLM-5.3-Flash migration', package.operator_uid
            ) RETURNING id INTO new_grant_id;
            INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
            VALUES (package.uid, paid_model, paid_amount, 'grant',
                    'plan_model_migration', new_grant_id, package.plan_name);
        END LOOP;
    END LOOP;
END $$;

UPDATE commercial_plans
SET model_budgets = '{"MiniMax-M2.7":1000,"MiniMax-M3":500,"deepseek-v4-flash":100,"glm-5.3-flash":100}'::jsonb
WHERE slug = 'catsco-free';

WITH inserted AS (
    INSERT INTO commercial_quota_grants(
        uid, plan_id, grant_type, model, amount_cny, reset_duration,
        effective_at, expires_at, source_ref, note
    )
    SELECT e.uid, e.plan_id, 'free', 'glm-5.3-flash', 100, '1M',
           e.starts_at, e.expires_at, e.source_ref, 'CatsCo free GLM-5.3-Flash migration'
    FROM commercial_entitlements e
    JOIN commercial_plans p ON p.id = e.plan_id
    WHERE p.slug = 'catsco-free'
      AND e.source = 'free'
      AND e.state = 'active'
      AND e.starts_at <= CURRENT_TIMESTAMP
      AND (e.expires_at IS NULL OR e.expires_at > CURRENT_TIMESTAMP)
      AND NOT EXISTS (
          SELECT 1 FROM commercial_quota_grants g
          WHERE g.uid = e.uid AND g.plan_id = e.plan_id
            AND g.grant_type = 'free' AND g.model = 'glm-5.3-flash'
            AND g.source_ref = e.source_ref AND g.revoked_at IS NULL
            AND g.effective_at <= CURRENT_TIMESTAMP
            AND (g.expires_at IS NULL OR g.expires_at > CURRENT_TIMESTAMP)
      )
    RETURNING id, uid, model, amount_cny
)
INSERT INTO commercial_quota_ledger(uid, model, amount_cny, entry_type, source_type, source_id, note)
SELECT uid, model, amount_cny, 'grant', 'free', id, 'Free GLM-5.3-Flash migration'
FROM inserted;
`

const addCommercialOrderTierSnapshot = `ALTER TABLE commercial_orders ADD COLUMN IF NOT EXISTS plan_tier_snapshot INTEGER;`

const createCommercialOrdersTable = `
CREATE TABLE IF NOT EXISTS commercial_orders (
	id BIGSERIAL PRIMARY KEY,
	order_no VARCHAR(40) NOT NULL UNIQUE,
	uid BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
	plan_id BIGINT REFERENCES commercial_plans(id) ON DELETE RESTRICT,
	kind VARCHAR(24) NOT NULL DEFAULT 'plan',
	plan_slug VARCHAR(64) NOT NULL,
	plan_name VARCHAR(128) NOT NULL,
	plan_description TEXT NOT NULL DEFAULT '',
	plan_duration_days INT NOT NULL,
	plan_monthly_budget_cny NUMERIC(14,6) NOT NULL DEFAULT 0,
	plan_model_budgets JSONB NOT NULL DEFAULT '{}'::jsonb,
	amount_fen BIGINT NOT NULL,
	currency VARCHAR(8) NOT NULL DEFAULT 'CNY',
	channel VARCHAR(32) NOT NULL,
	status VARCHAR(24) NOT NULL DEFAULT 'created',
	provider_trade_no VARCHAR(128) NOT NULL DEFAULT '',
	checkout_url TEXT NOT NULL DEFAULT '',
	client_request_id VARCHAR(64) NOT NULL,
	expires_at TIMESTAMPTZ DEFAULT NULL,
	paid_at TIMESTAMPTZ DEFAULT NULL,
	fulfilled_at TIMESTAMPTZ DEFAULT NULL,
	closed_at TIMESTAMPTZ DEFAULT NULL,
	refund_request_no VARCHAR(64) NOT NULL DEFAULT '',
	refunded_at TIMESTAMPTZ DEFAULT NULL,
	last_error TEXT NOT NULL DEFAULT '',
	created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT chk_commercial_orders_amount CHECK (amount_fen > 0),
	CONSTRAINT chk_commercial_orders_status CHECK (status IN ('created','pending','paid','fulfilled','closed','failed','refunding','refunded')),
	CONSTRAINT chk_commercial_orders_kind CHECK (kind IN ('plan','credit_topup')),
	CONSTRAINT chk_commercial_orders_kind_plan CHECK ((kind = 'credit_topup') = (plan_id IS NULL))
);
`

const createCommercialOrderRequestIDsTable = `
CREATE TABLE IF NOT EXISTS commercial_order_request_ids (
	uid BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
	client_request_id VARCHAR(64) NOT NULL,
	order_no VARCHAR(40) NOT NULL REFERENCES commercial_orders(order_no) ON DELETE CASCADE,
	created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY(uid, client_request_id)
);

INSERT INTO commercial_order_request_ids(uid, client_request_id, order_no)
SELECT uid, client_request_id, order_no
FROM commercial_orders
ON CONFLICT(uid, client_request_id) DO NOTHING;
`

const createCommercialPaymentEventsTable = `
CREATE TABLE IF NOT EXISTS commercial_payment_events (
	id BIGSERIAL PRIMARY KEY,
	channel VARCHAR(32) NOT NULL,
	event_id VARCHAR(160) NOT NULL,
	order_no VARCHAR(40) NOT NULL REFERENCES commercial_orders(order_no) ON DELETE RESTRICT,
	provider_trade_no VARCHAR(128) NOT NULL DEFAULT '',
	event_type VARCHAR(32) NOT NULL DEFAULT 'payment_success',
	payload_hash VARCHAR(64) NOT NULL DEFAULT '',
	status VARCHAR(16) NOT NULL DEFAULT 'processed',
	error_message TEXT NOT NULL DEFAULT '',
	created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT chk_commercial_payment_events_status CHECK (status IN ('processed','rejected','ignored')),
	UNIQUE(channel, event_id)
);
`

const createCloudWorkerCreditsTable = `
CREATE TABLE IF NOT EXISTS cloud_worker_credits (
    id BIGSERIAL PRIMARY KEY,
    uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entitlement_id BIGINT DEFAULT NULL REFERENCES commercial_entitlements(id) ON DELETE SET NULL,
    source_ref VARCHAR(128) NOT NULL,
    state VARCHAR(16) NOT NULL DEFAULT 'available',
    reservation_ref VARCHAR(128) NOT NULL DEFAULT '',
    worker_uid BIGINT DEFAULT NULL,
    expires_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reserved_at TIMESTAMPTZ DEFAULT NULL,
    -- A credit environment keeps its files and history after the paid window
    -- ends (approved credit rules 2026-11-09, P1-2). The flag is a stored,
    -- purchased fact — never re-derived from the current plan or term mode.
    retain_data BOOLEAN NOT NULL DEFAULT FALSE,
    consumed_at TIMESTAMPTZ DEFAULT NULL,
    CONSTRAINT chk_cloud_worker_credits_state CHECK (state IN ('available','reserved','consumed','revoked'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_cloud_worker_credits_source ON cloud_worker_credits(source_ref);
CREATE UNIQUE INDEX IF NOT EXISTS uk_cloud_worker_credits_reservation ON cloud_worker_credits(reservation_ref) WHERE reservation_ref <> '';
CREATE INDEX IF NOT EXISTS idx_cloud_worker_credits_uid_state ON cloud_worker_credits(uid, state, expires_at);
`

const createCloudWorkerLifecyclesTable = `
CREATE TABLE IF NOT EXISTS cloud_worker_lifecycles (
    id BIGSERIAL PRIMARY KEY,
    worker_uid BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_name VARCHAR(80) NOT NULL UNIQUE,
    package_expires_at TIMESTAMPTZ NOT NULL,
    -- NULL delete_after is a retained environment: expiry may pause the
    -- machine, but nothing may purge its data. Only an explicit user/admin
    -- deletion stamps a deadline (see retain_data).
    delete_after TIMESTAMPTZ,
    -- The durable credit-environment fact (approved credit rules 2026-11-09,
    -- P1-2). Set once from the purchased credit; renewals, re-terms and
    -- settlement never lose it, and no plan lookup can turn a legacy row into
    -- a retained one.
    retain_data BOOLEAN NOT NULL DEFAULT FALSE,
    state VARCHAR(24) NOT NULL DEFAULT 'active',
    archived_at TIMESTAMPTZ DEFAULT NULL,
    delete_started_at TIMESTAMPTZ DEFAULT NULL,
    deleted_at TIMESTAMPTZ DEFAULT NULL,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_cloud_worker_lifecycles_state CHECK (state IN ('active','delete_pending','delete_running','delete_failed','deleted'))
);
CREATE INDEX IF NOT EXISTS idx_cloud_worker_lifecycles_due ON cloud_worker_lifecycles(state, delete_after);
CREATE INDEX IF NOT EXISTS idx_cloud_worker_lifecycles_owner ON cloud_worker_lifecycles(owner_uid, state);
`

// Manually deployed workers are inventory records only. They deliberately do
// not reference cloud_worker_lifecycles, so expiry/reconcile jobs cannot act
// on them until an operator explicitly changes their management mode.
const createCloudWorkerBindingsTable = `
CREATE TABLE IF NOT EXISTS cloud_worker_bindings (
    id BIGSERIAL PRIMARY KEY,
    worker_uid BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
    owner_uid BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
    tenant_name VARCHAR(80) NOT NULL DEFAULT '',
    provider VARCHAR(32) NOT NULL DEFAULT 'ctyun',
    region_id VARCHAR(64) NOT NULL,
    project_id VARCHAR(128) NOT NULL DEFAULT '',
    az_name VARCHAR(128) NOT NULL DEFAULT '',
    instance_id VARCHAR(128) NOT NULL,
    instance_name VARCHAR(128) NOT NULL,
    public_ip VARCHAR(64) NOT NULL DEFAULT '',
    management_mode VARCHAR(32) NOT NULL DEFAULT 'manual_import',
    lifecycle_mode VARCHAR(32) NOT NULL DEFAULT 'external',
    source VARCHAR(32) NOT NULL DEFAULT 'manual',
    status VARCHAR(32) NOT NULL DEFAULT 'unverified',
    last_verified_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_cloud_worker_bindings_instance UNIQUE (provider, instance_id),
    CONSTRAINT chk_cloud_worker_bindings_management CHECK (management_mode IN ('manual_import','managed')),
    CONSTRAINT chk_cloud_worker_bindings_lifecycle CHECK (lifecycle_mode IN ('external','platform'))
);
CREATE INDEX IF NOT EXISTS idx_cloud_worker_bindings_owner ON cloud_worker_bindings(owner_uid);
CREATE INDEX IF NOT EXISTS idx_cloud_worker_bindings_region ON cloud_worker_bindings(region_id, status);
`

const createCommercialManagedRelayBudgetsTable = `
CREATE TABLE IF NOT EXISTS commercial_managed_relay_budgets (
	uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	model VARCHAR(128) NOT NULL,
	provider VARCHAR(128) NOT NULL,
	allowed_models JSONB NOT NULL DEFAULT '[]'::jsonb,
	max_limit NUMERIC(14,6) NOT NULL,
	reset_duration VARCHAR(16) NOT NULL DEFAULT '1M',
	updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY(uid, model, provider, allowed_models)
);
`

const createCommercialOperatorEventsTable = `
CREATE TABLE IF NOT EXISTS commercial_operator_events (
	id BIGSERIAL PRIMARY KEY,
	service VARCHAR(128) NOT NULL,
	action VARCHAR(128) NOT NULL,
	target_type VARCHAR(64) NOT NULL DEFAULT '',
	target_ref VARCHAR(160) NOT NULL DEFAULT '',
	status_code INT NOT NULL,
	created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createChannelAgentEntriesTable = `
CREATE TABLE IF NOT EXISTS channel_agent_entries (
    id BIGSERIAL PRIMARY KEY,
    scene_key VARCHAR(64) NOT NULL UNIQUE,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    access_mode VARCHAR(32) NOT NULL DEFAULT 'approval_required',
    owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    last_used_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createChannelAgentAccessRequestsTable = `
CREATE TABLE IF NOT EXISTS channel_agent_access_requests (
    id BIGSERIAL PRIMARY KEY,
    entry_id BIGINT NOT NULL REFERENCES channel_agent_entries(id) ON DELETE CASCADE,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_user_id VARCHAR(128) NOT NULL,
    channel_conversation_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_conversation_type VARCHAR(32) NOT NULL DEFAULT 'p2p',
    actor_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    reviewed_by_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ DEFAULT NULL,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_channel_agent_access_identity UNIQUE (entry_id, channel, channel_app_id, channel_user_id, channel_conversation_id)
);
`

const createChannelAgentBindingsTable = `
CREATE TABLE IF NOT EXISTS channel_agent_bindings (
    id BIGSERIAL PRIMARY KEY,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_user_id VARCHAR(128) NOT NULL,
	channel_conversation_id VARCHAR(128) NOT NULL DEFAULT '',
	channel_conversation_type VARCHAR(32) NOT NULL DEFAULT 'p2p',
	actor_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
	canonical_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
	device_access_enabled BOOLEAN NOT NULL DEFAULT FALSE,
	owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id BIGINT DEFAULT NULL REFERENCES channel_agent_entries(id) ON DELETE SET NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    bound_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMPTZ DEFAULT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_channel_agent_binding_identity UNIQUE (channel, channel_app_id, channel_user_id, channel_conversation_id, agent_uid)
);
`

const createChannelAgentRoutesTable = `
CREATE TABLE IF NOT EXISTS channel_agent_routes (
    id BIGSERIAL PRIMARY KEY,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_user_id VARCHAR(128) NOT NULL,
    channel_conversation_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_conversation_type VARCHAR(32) NOT NULL DEFAULT 'p2p',
    actor_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    agent_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source VARCHAR(32) NOT NULL DEFAULT '',
    selected_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMPTZ DEFAULT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_channel_agent_route_identity UNIQUE (channel, channel_app_id, channel_user_id, channel_conversation_id, channel_conversation_type)
);
`

const createChannelRouteSelectionLocksTable = `
CREATE TABLE IF NOT EXISTS channel_route_selection_locks (
    id BIGSERIAL PRIMARY KEY,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_user_id VARCHAR(128) NOT NULL,
    channel_conversation_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_conversation_type VARCHAR(32) NOT NULL DEFAULT 'p2p',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_channel_route_selection_lock UNIQUE (channel, channel_app_id, channel_user_id, channel_conversation_id, channel_conversation_type)
);
`

const createChannelIdentityMobileLinksTable = `
CREATE TABLE IF NOT EXISTS channel_identity_mobile_links (
    id BIGSERIAL PRIMARY KEY,
    scene_key VARCHAR(64) NOT NULL UNIQUE,
    entry_id BIGINT NOT NULL REFERENCES channel_agent_entries(id) ON DELETE CASCADE,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    canonical_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createChannelGroupMobileLinksTable = `
CREATE TABLE IF NOT EXISTS channel_group_mobile_links (
    id BIGSERIAL PRIMARY KEY,
    scene_key VARCHAR(64) NOT NULL UNIQUE,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    canonical_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id BIGINT NOT NULL REFERENCES "groups"(id) ON DELETE CASCADE,
    topic_id VARCHAR(128) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createChannelGroupBindingsTable = `
CREATE TABLE IF NOT EXISTS channel_group_bindings (
    id BIGSERIAL PRIMARY KEY,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_user_id VARCHAR(128) NOT NULL,
    channel_conversation_id VARCHAR(128) NOT NULL DEFAULT '',
    channel_conversation_type VARCHAR(32) NOT NULL DEFAULT 'p2p',
    actor_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    canonical_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id BIGINT NOT NULL REFERENCES "groups"(id) ON DELETE CASCADE,
	topic_id VARCHAR(128) NOT NULL,
	status VARCHAR(16) NOT NULL DEFAULT 'active',
	bound_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	selected_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	last_used_at TIMESTAMPTZ DEFAULT NULL,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT uk_channel_group_binding_identity UNIQUE (channel, channel_app_id, channel_user_id, channel_conversation_id, channel_conversation_type)
);
`

const createChannelNativeGroupsTable = `
CREATE TABLE IF NOT EXISTS channel_native_groups (
    id BIGSERIAL PRIMARY KEY,
    channel VARCHAR(32) NOT NULL,
    channel_app_id VARCHAR(128) NOT NULL DEFAULT '',
    tenant_key VARCHAR(128) NOT NULL DEFAULT '',
    conversation_id VARCHAR(256) NOT NULL,
    conversation_name VARCHAR(255) NOT NULL DEFAULT '',
    operator_channel_user_id VARCHAR(256) NOT NULL DEFAULT '',
    operator_actor_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    canonical_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    group_id BIGINT DEFAULT NULL REFERENCES "groups"(id) ON DELETE SET NULL,
    topic_id VARCHAR(128) NOT NULL DEFAULT '',
    source_kind VARCHAR(32) NOT NULL DEFAULT '',
    source_group_id BIGINT DEFAULT NULL REFERENCES "groups"(id) ON DELETE SET NULL,
    source_agent_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','disconnected')),
	last_event_id VARCHAR(128) NOT NULL DEFAULT '',
	last_event_time BIGINT NOT NULL DEFAULT 0,
	last_event_claimed_at BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_channel_native_group_identity UNIQUE (channel, channel_app_id, tenant_key, conversation_id)
);
`

const createWeixinClawBotTokensTable = `
CREATE TABLE IF NOT EXISTS weixin_clawbot_tokens (
    id BIGSERIAL PRIMARY KEY,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    bot_token TEXT NOT NULL,
    token_last4 VARCHAR(8) NOT NULL DEFAULT '',
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    owner_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ilink_bot_id VARCHAR(128) NOT NULL DEFAULT '',
    ilink_user_id VARCHAR(128) NOT NULL DEFAULT '',
    base_url TEXT NOT NULL DEFAULT '',
    source_scene_key VARCHAR(64) NOT NULL DEFAULT '',
    get_updates_buf TEXT NOT NULL DEFAULT '',
    context_tokens JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_poll_at TIMESTAMPTZ DEFAULT NULL,
    last_used_at TIMESTAMPTZ DEFAULT NULL,
    last_error_at TIMESTAMPTZ DEFAULT NULL,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

const createSchemaMigrationsTable = `
CREATE TABLE IF NOT EXISTS schema_migrations (
    version BIGINT NOT NULL PRIMARY KEY,
    dirty BOOLEAN NOT NULL
);
`

const createSchemaMigrationsBaseline = `
INSERT INTO schema_migrations (version, dirty)
SELECT 1, FALSE
WHERE NOT EXISTS (SELECT 1 FROM schema_migrations);
`

const migrateUsersAddBotDisclose = `ALTER TABLE users ADD COLUMN IF NOT EXISTS bot_disclose BOOLEAN NOT NULL DEFAULT FALSE;`
const migrateMessagesAddReplyTo = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to BIGINT DEFAULT NULL;`
const migrateBotConfigAddAPIKey = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS api_key VARCHAR(128) DEFAULT NULL;`
const migrateBotConfigAddOwnerID = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS owner_id BIGINT DEFAULT NULL;`
const migrateBotConfigAddVisibility = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS visibility VARCHAR(16) NOT NULL DEFAULT 'public';`
const migrateBotConfigAddSkillsVisibility = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS skills_visibility VARCHAR(16) NOT NULL DEFAULT 'owner';`
const migrateBotConfigAddTenantName = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS tenant_name VARCHAR(128) DEFAULT NULL;`
const migrateBotConfigAddBodyID = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS body_id VARCHAR(128) DEFAULT NULL;`

// cloud_official_body_id records the platform-minted runtime body for a
// cloud-managed worker. Non-empty means the bot may only ever run on that
// body; the WebSocket handler enforces it and repairs the binding.
const migrateBotConfigAddCloudOfficialBodyID = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS cloud_official_body_id VARCHAR(128) NOT NULL DEFAULT '';`
const migrateBotConfigAddRole = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS role VARCHAR(32) NOT NULL DEFAULT 'general';`
const migrateBotConfigAddDescription = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';`
const migrateBotConfigAddArtifactUploadPolicy = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS artifact_upload_enabled BOOLEAN NOT NULL DEFAULT TRUE;`
const migrateBotConfigAddConversationModels = `ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS conversation_models JSONB NOT NULL DEFAULT '{}'::jsonb;`
const migrateBotConfigAddSkillMutationMode = `
ALTER TABLE bot_config
    ADD COLUMN IF NOT EXISTS skill_mutation_mode VARCHAR(16) NOT NULL DEFAULT 'owner_only';
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'bot_config_skill_mutation_mode_check'
          AND conrelid = 'bot_config'::regclass
    ) THEN
        ALTER TABLE bot_config
            ADD CONSTRAINT bot_config_skill_mutation_mode_check
            CHECK (skill_mutation_mode IN ('owner_only','shared_live'));
    END IF;
END $$;
`
const migrateChannelAgentEntriesAddAppID = `ALTER TABLE channel_agent_entries ADD COLUMN IF NOT EXISTS channel_app_id VARCHAR(128) NOT NULL DEFAULT '';`
const migrateChannelAgentEntriesAddAccessMode = `ALTER TABLE channel_agent_entries ADD COLUMN IF NOT EXISTS access_mode VARCHAR(32) NOT NULL DEFAULT 'approval_required';`
const migrateChannelAgentEntriesDefaultAccessMode = `ALTER TABLE channel_agent_entries ALTER COLUMN access_mode SET DEFAULT 'approval_required';`
const migrateChannelAgentBindingsAddActorUID = `ALTER TABLE channel_agent_bindings ADD COLUMN IF NOT EXISTS actor_uid BIGINT DEFAULT NULL;`
const migrateChannelAgentBindingsAddCanonicalUID = `ALTER TABLE channel_agent_bindings ADD COLUMN IF NOT EXISTS canonical_uid BIGINT DEFAULT NULL REFERENCES users(id) ON DELETE SET NULL;`
const migrateChannelAgentBindingsAddDeviceAccessEnabled = `ALTER TABLE channel_agent_bindings ADD COLUMN IF NOT EXISTS device_access_enabled BOOLEAN NOT NULL DEFAULT FALSE;`

const migrateChannelAgentBindingsEnableCanonicalDeviceAccess = `
UPDATE channel_agent_bindings
SET device_access_enabled = TRUE, updated_at = CURRENT_TIMESTAMP
WHERE status = 'active' AND canonical_uid IS NOT NULL AND canonical_uid > 0 AND device_access_enabled = FALSE;
`
const migrateChannelGroupBindingsAddSelectedAt = `ALTER TABLE channel_group_bindings ADD COLUMN IF NOT EXISTS selected_at TIMESTAMPTZ DEFAULT NULL;`
const migrateChannelGroupBindingsBackfillSelectedAt = `UPDATE channel_group_bindings SET selected_at = COALESCE(bound_at, updated_at, CURRENT_TIMESTAMP) WHERE selected_at IS NULL;`
const migrateChannelGroupBindingsSelectedAtDefault = `ALTER TABLE channel_group_bindings ALTER COLUMN selected_at SET DEFAULT CURRENT_TIMESTAMP;`
const migrateChannelGroupBindingsSelectedAtNotNull = `ALTER TABLE channel_group_bindings ALTER COLUMN selected_at SET NOT NULL;`
const migrateChannelAgentBindingsUniqueIncludesAgent = `
ALTER TABLE channel_agent_bindings DROP CONSTRAINT IF EXISTS uk_channel_agent_binding_identity;
ALTER TABLE channel_agent_bindings ADD CONSTRAINT uk_channel_agent_binding_identity UNIQUE (channel, channel_app_id, channel_user_id, channel_conversation_id, agent_uid);
`
const migrateMessagesAddCodeMode = `
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS content_blocks JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS mode VARCHAR(20) DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS role VARCHAR(20) DEFAULT NULL;
`
const migrateMessagesAddClientMsgID = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_msg_id VARCHAR(128) DEFAULT NULL;`
const migrateMessagesAddMetadata = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT NULL;`
const migrateGroupsAddCreatedAtColumn = `ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NULL;`
const migrateGroupsBackfillCreatedAt = `
UPDATE "groups" g
SET created_at = COALESCE(
  g.created_at,
  (SELECT t.created_at FROM topics t WHERE t.id = 'grp_' || g.id::text),
  (SELECT MIN(gm.joined_at) FROM group_members gm WHERE gm.group_id = g.id),
  CURRENT_TIMESTAMP
)
WHERE g.created_at IS NULL;
`
const migrateGroupsCreatedAtDefault = `ALTER TABLE "groups" ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP;`
const migrateGroupsCreatedAtNotNull = `ALTER TABLE "groups" ALTER COLUMN created_at SET NOT NULL;`
const migrateGroupsAddAnnouncement = `ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS announcement TEXT DEFAULT NULL;`
const migrateGroupMembersAddMuted = `ALTER TABLE group_members ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT FALSE;`

const createUsersIndexes = `
CREATE UNIQUE INDEX IF NOT EXISTS uk_users_username_lower ON users (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS uk_users_email_lower ON users (lower(email)) WHERE email IS NOT NULL AND email <> '';
CREATE INDEX IF NOT EXISTS idx_users_account_type ON users (account_type);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users (phone);
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
`
const createFriendsIndexes = `
CREATE INDEX IF NOT EXISTS idx_friends_from_status ON friends (from_user_id, status);
CREATE INDEX IF NOT EXISTS idx_friends_to_user ON friends (to_user_id, status);
CREATE INDEX IF NOT EXISTS idx_friends_status ON friends (status);
`
const createTopicsIndexes = `CREATE INDEX IF NOT EXISTS idx_topics_type ON topics (type);`
const createProjectIndexes = `
CREATE INDEX IF NOT EXISTS idx_projects_owner_updated ON projects (owner_uid, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_project_topics_project ON project_topics (project_id, created_at DESC);
`
const createMessagesIndexes = `
CREATE INDEX IF NOT EXISTS idx_messages_topic ON messages (topic_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_topic_id ON messages (topic_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_reply_to ON messages (reply_to);
CREATE UNIQUE INDEX IF NOT EXISTS uk_messages_client_msg_id ON messages (topic_id, from_uid, client_msg_id) WHERE client_msg_id IS NOT NULL AND client_msg_id <> '';
`
const createConversationTaskStatusIndexes = `
CREATE INDEX IF NOT EXISTS idx_conversation_task_statuses_updated_at ON conversation_task_statuses (updated_at);
CREATE INDEX IF NOT EXISTS idx_conversation_task_statuses_state ON conversation_task_statuses (state);
CREATE INDEX IF NOT EXISTS idx_conversation_task_status_sources_updated_at ON conversation_task_status_sources (updated_at);
CREATE INDEX IF NOT EXISTS idx_conversation_task_status_sources_state ON conversation_task_status_sources (state);
`
const createBotConfigIndexes = `
CREATE UNIQUE INDEX IF NOT EXISTS uk_bot_config_api_key ON bot_config (api_key) WHERE api_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bot_config_owner ON bot_config (owner_id);
`
const createGroupMembersIndexes = `
CREATE INDEX IF NOT EXISTS idx_gm_user ON group_members (user_id);
CREATE INDEX IF NOT EXISTS idx_gm_group_joined ON group_members (group_id, joined_at);
`
const createFeedbackIndexes = `
CREATE INDEX IF NOT EXISTS idx_feedback_user_created ON feedback_reports (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_status_created ON feedback_reports (status, created_at);
`

const createAuthServicesIndexes = `
CREATE INDEX IF NOT EXISTS idx_auth_services_state ON auth_services (state);
CREATE INDEX IF NOT EXISTS idx_auth_services_slug ON auth_services (slug);
`

const createCommercialIndexes = `
CREATE INDEX IF NOT EXISTS idx_commercial_plans_state_sort ON commercial_plans (state, sort_order, id);
CREATE INDEX IF NOT EXISTS idx_commercial_invite_codes_plan ON commercial_invite_codes (plan_id, state);
CREATE INDEX IF NOT EXISTS idx_commercial_invite_codes_code_lower ON commercial_invite_codes (lower(code));
CREATE INDEX IF NOT EXISTS idx_commercial_entitlements_uid_state ON commercial_entitlements (uid, state, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS uk_commercial_entitlements_invite_once
    ON commercial_entitlements (uid, source, source_ref)
    WHERE source = 'invite';
CREATE INDEX IF NOT EXISTS idx_commercial_quota_grants_uid_model ON commercial_quota_grants (uid, model, effective_at);
CREATE INDEX IF NOT EXISTS idx_commercial_quota_grants_expires ON commercial_quota_grants (expires_at);
CREATE INDEX IF NOT EXISTS idx_commercial_quota_grants_source ON commercial_quota_grants (grant_type, source_ref);
CREATE INDEX IF NOT EXISTS idx_commercial_quota_ledger_uid_created ON commercial_quota_ledger (uid, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uk_commercial_refund_ledger_grant
	ON commercial_quota_ledger (source_type, source_id, entry_type)
	WHERE source_type = 'refund' AND entry_type = 'revoke';
CREATE UNIQUE INDEX IF NOT EXISTS uk_commercial_entitlements_order_once
	ON commercial_entitlements (uid, source, source_ref)
	WHERE source = 'order';
CREATE UNIQUE INDEX IF NOT EXISTS uk_commercial_entitlements_trial_once
	ON commercial_entitlements (uid, source)
	WHERE source = 'trial';
CREATE UNIQUE INDEX IF NOT EXISTS uk_commercial_orders_uid_request ON commercial_orders (uid, client_request_id);
CREATE INDEX IF NOT EXISTS idx_commercial_orders_uid_created ON commercial_orders (uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_commercial_orders_status_expires ON commercial_orders (status, expires_at);
-- The payment reconciler scans only a recent status slice every few minutes;
-- keep both OR branches indexable instead of repeatedly walking all orders.
CREATE INDEX IF NOT EXISTS idx_commercial_orders_reconcile_pending
    ON commercial_orders (created_at, updated_at, id)
    WHERE status IN ('created','pending');
CREATE INDEX IF NOT EXISTS idx_commercial_orders_reconcile_closed
    ON commercial_orders (closed_at, updated_at, id)
    WHERE status = 'closed';
CREATE INDEX IF NOT EXISTS idx_commercial_order_request_ids_order ON commercial_order_request_ids (order_no);
CREATE INDEX IF NOT EXISTS idx_commercial_payment_events_order ON commercial_payment_events (order_no, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_commercial_managed_relay_uid ON commercial_managed_relay_budgets (uid);
CREATE INDEX IF NOT EXISTS idx_commercial_operator_events_created ON commercial_operator_events (created_at DESC);
`

const createChannelAgentIndexes = `
CREATE INDEX IF NOT EXISTS idx_channel_agent_entries_owner_agent ON channel_agent_entries (owner_uid, agent_uid, channel, channel_app_id, status);
CREATE INDEX IF NOT EXISTS idx_channel_agent_bindings_lookup ON channel_agent_bindings (channel, channel_app_id, channel_user_id, status);
CREATE INDEX IF NOT EXISTS idx_channel_agent_bindings_agent ON channel_agent_bindings (owner_uid, agent_uid, status);
CREATE INDEX IF NOT EXISTS idx_channel_agent_bindings_actor_agent ON channel_agent_bindings (channel, channel_app_id, actor_uid, agent_uid, status);
CREATE INDEX IF NOT EXISTS idx_channel_agent_bindings_actor_any ON channel_agent_bindings (actor_uid, agent_uid, status);
CREATE INDEX IF NOT EXISTS idx_channel_agent_routes_lookup ON channel_agent_routes (channel, channel_app_id, channel_user_id, channel_conversation_id, channel_conversation_type);
CREATE INDEX IF NOT EXISTS idx_channel_agent_routes_actor ON channel_agent_routes (channel, channel_app_id, actor_uid, agent_uid);
CREATE INDEX IF NOT EXISTS idx_channel_agent_access_owner_agent ON channel_agent_access_requests (owner_uid, agent_uid, status);
CREATE INDEX IF NOT EXISTS idx_channel_agent_access_actor_agent ON channel_agent_access_requests (actor_uid, agent_uid, status);
CREATE INDEX IF NOT EXISTS idx_channel_agent_access_lookup ON channel_agent_access_requests (channel, channel_app_id, channel_user_id, status);
CREATE INDEX IF NOT EXISTS idx_channel_mobile_links_entry ON channel_identity_mobile_links (entry_id, status);
CREATE INDEX IF NOT EXISTS idx_channel_mobile_links_canonical ON channel_identity_mobile_links (canonical_uid, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_channel_group_mobile_links_group ON channel_group_mobile_links (group_id, canonical_uid, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_channel_group_bindings_topic ON channel_group_bindings (topic_id, status);
CREATE INDEX IF NOT EXISTS idx_channel_group_bindings_lookup ON channel_group_bindings (channel, channel_app_id, channel_user_id, channel_conversation_id, channel_conversation_type, status);
CREATE INDEX IF NOT EXISTS idx_channel_native_groups_topic ON channel_native_groups (topic_id, status);
CREATE INDEX IF NOT EXISTS idx_weixin_clawbot_tokens_active ON weixin_clawbot_tokens (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_weixin_clawbot_tokens_owner ON weixin_clawbot_tokens (owner_uid, status);
CREATE INDEX IF NOT EXISTS idx_weixin_clawbot_tokens_ilink ON weixin_clawbot_tokens (ilink_bot_id, ilink_user_id);
`

const createUpdatedAtTriggers = `
CREATE OR REPLACE TRIGGER trg_users_updated_at BEFORE UPDATE ON users
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_push_subscriptions_updated_at BEFORE UPDATE ON push_subscriptions
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_friends_updated_at BEFORE UPDATE ON friends
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_projects_updated_at BEFORE UPDATE ON projects
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_bot_config_updated_at BEFORE UPDATE ON bot_config
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_bot_skill_mutations_updated_at BEFORE UPDATE ON bot_skill_mutations
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_feedback_reports_updated_at BEFORE UPDATE ON feedback_reports
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_conversation_task_status_sources_updated_at BEFORE UPDATE ON conversation_task_status_sources
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_artifact_runtime_states_updated_at BEFORE UPDATE ON artifact_runtime_states
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_auth_services_updated_at BEFORE UPDATE ON auth_services
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_commercial_plans_updated_at BEFORE UPDATE ON commercial_plans
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_commercial_invite_codes_updated_at BEFORE UPDATE ON commercial_invite_codes
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_commercial_entitlements_updated_at BEFORE UPDATE ON commercial_entitlements
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_commercial_orders_updated_at BEFORE UPDATE ON commercial_orders
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_cloud_worker_bindings_updated_at BEFORE UPDATE ON cloud_worker_bindings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_commercial_managed_relay_budgets_updated_at BEFORE UPDATE ON commercial_managed_relay_budgets
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_channel_agent_entries_updated_at BEFORE UPDATE ON channel_agent_entries
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_channel_agent_bindings_updated_at BEFORE UPDATE ON channel_agent_bindings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_channel_agent_routes_updated_at BEFORE UPDATE ON channel_agent_routes
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_channel_agent_access_requests_updated_at BEFORE UPDATE ON channel_agent_access_requests
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_channel_identity_mobile_links_updated_at BEFORE UPDATE ON channel_identity_mobile_links
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_channel_group_mobile_links_updated_at BEFORE UPDATE ON channel_group_mobile_links
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_channel_group_bindings_updated_at BEFORE UPDATE ON channel_group_bindings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_channel_native_groups_updated_at BEFORE UPDATE ON channel_native_groups
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE OR REPLACE TRIGGER trg_weixin_clawbot_tokens_updated_at BEFORE UPDATE ON weixin_clawbot_tokens
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
`
