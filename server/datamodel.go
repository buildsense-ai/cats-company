// Package server defines the wire protocol data model for Cats Company.
package server

import (
	"encoding/json"

	"github.com/openchat/openchat/server/store/types"
)

// ClientMessage is the top-level client-to-server message envelope.
type ClientMessage struct {
	Hi                 *MsgClientHi           `json:"hi,omitempty"`
	Acc                *MsgClientAcc          `json:"acc,omitempty"`
	Login              *MsgClientLogin        `json:"login,omitempty"`
	Sub                *MsgClientSub          `json:"sub,omitempty"`
	Pub                *MsgClientPub          `json:"pub,omitempty"`
	Get                *MsgClientGet          `json:"get,omitempty"`
	Set                *MsgClientSet          `json:"set,omitempty"`
	Del                *MsgClientDel          `json:"del,omitempty"`
	Note               *MsgClientNote         `json:"note,omitempty"`
	Friend             *MsgClientFriend       `json:"friend,omitempty"`
	DeviceRPC          *MsgDeviceRPC          `json:"device_rpc,omitempty"`
	ThinToolRPC        *MsgThinToolRPC        `json:"thin_tool_rpc,omitempty"`
	DeviceGrantRenewal *MsgDeviceGrantRenewal `json:"device_grant_renewal,omitempty"`
	// ArtifactResult accepts only a receipt from a connected human preview.
	// Result submission itself uses the authenticated Bot HTTP endpoint.
	ArtifactResult *MsgArtifactResult `json:"artifact_result,omitempty"`
	// ArtifactWebMcp carries bidirectional WebMCP tool discovery and RPC frames
	// between an authenticated human Artifact host (bound via open_ref) and the
	// owning Bot runtime.
	ArtifactWebMcp *MsgArtifactWebMcp `json:"artifact_webmcp,omitempty"`
	// SkillMutationGrant is accepted only from the current authenticated Bot
	// runtime connection. It issues authorization; it never mutates a Skill.
	SkillMutationGrant *MsgSkillMutationGrant `json:"skill_mutation_grant,omitempty"`
}

// ServerMessage is the top-level server-to-client message envelope.
type ServerMessage struct {
	SessionFork        *types.SessionForkControl     `json:"session_fork,omitempty"`
	Ctrl               *MsgServerCtrl                `json:"ctrl,omitempty"`
	Data               *MsgServerData                `json:"data,omitempty"`
	TaskStatusSource   *types.ConversationTaskStatus `json:"task_status_source,omitempty"`
	TaskStatusEventID  int64                         `json:"task_status_event_id,omitempty"`
	TaskStatus         *types.ConversationTaskStatus `json:"task_status,omitempty"`
	Pres               *MsgServerPres                `json:"pres,omitempty"`
	Meta               *MsgServerMeta                `json:"meta,omitempty"`
	Info               *MsgServerInfo                `json:"info,omitempty"`
	Friend             *MsgServerFriend              `json:"friend,omitempty"`
	Notification       *MsgServerNotification        `json:"notification,omitempty"`
	DeviceRPC          *MsgDeviceRPC                 `json:"device_rpc,omitempty"`
	ThinToolRPC        *MsgThinToolRPC               `json:"thin_tool_rpc,omitempty"`
	DeviceGrantRenewal *MsgDeviceGrantRenewal        `json:"device_grant_renewal,omitempty"`
	ArtifactResult     *MsgArtifactResult            `json:"artifact_result,omitempty"`
	ArtifactWebMcp     *MsgArtifactWebMcp            `json:"artifact_webmcp,omitempty"`
	SkillMutationGrant *MsgSkillMutationGrant        `json:"skill_mutation_grant,omitempty"`
	// ServiceRunReceipt 是定制应用 run 的生命周期回注回执（完成/失败/待补充输入；
	// 设计 §3.3-2 回流通道）。跟账号投递：在线即推、离线留存补投。
	ServiceRunReceipt *MsgServiceRunReceipt `json:"service_run_receipt,omitempty"`
	// ComputeTaskReceipt 是 Cats 算力任务（/api/compute/tasks/...）的终态回执：
	// 客户端按 quote_id 唤醒发起任务的 Agent，按 receipt_id 去重。跟账号投递：
	// 在线即推、离线留存补投。与 ServiceRunReceipt 是两条独立链路。
	ComputeTaskReceipt *MsgComputeTaskReceipt `json:"compute_task_receipt,omitempty"`

	// suppressPushNotification is server-only provenance. It must never be
	// serialized to a web client or be set from client-provided metadata.
	suppressPushNotification bool
	// artifactContextRef is an in-memory, recipient-scoped delivery capability.
	// It is never serialized directly and never persisted with a message.
	artifactContextRef *artifactContextDeliveryRef
	// artifactTaskRef follows the same recipient-scoped, non-durable transport.
	artifactTaskRef *artifactTaskDeliveryRef
}

// --- Client messages ---

type MsgClientHi struct {
	ID                 string `json:"id,omitempty"`
	UserAgent          string `json:"ua,omitempty"`
	Version            string `json:"ver,omitempty"`
	Lang               string `json:"lang,omitempty"`
	Visibility         string `json:"visibility,omitempty"`
	PushSubscriptionID string `json:"push_subscription_id,omitempty"`
	ActiveTopic        string `json:"active_topic,omitempty"`
	Focused            bool   `json:"focused,omitempty"`
	// RuntimeCapabilities are voluntarily declared by the authenticated
	// WebSocket peer. They are connection-local, never stored in message
	// metadata, and only enable an additive protocol after the server rollout
	// gate has also opted the Bot in.
	RuntimeCapabilities []string           `json:"runtime_capabilities,omitempty"`
	Device              *MsgClientHiDevice `json:"device,omitempty"`
}

type MsgClientHiDevice struct {
	DeviceID       string             `json:"device_id"`
	DisplayName    string             `json:"display_name,omitempty"`
	BodyID         string             `json:"body_id,omitempty"`
	InstallationID string             `json:"installation_id,omitempty"`
	RuntimeRole    string             `json:"runtime_role,omitempty"`
	OS             string             `json:"os,omitempty"`
	Status         string             `json:"status,omitempty"`
	Capabilities   []string           `json:"capabilities,omitempty"`
	ModelStatus    *DeviceModelStatus `json:"model_status,omitempty"`
}

type MsgClientAcc struct {
	ID     string            `json:"id,omitempty"`
	User   string            `json:"user,omitempty"`
	Scheme string            `json:"scheme,omitempty"`
	Secret string            `json:"secret,omitempty"`
	Desc   map[string]string `json:"desc,omitempty"`
}

type MsgClientLogin struct {
	ID     string `json:"id,omitempty"`
	Scheme string `json:"scheme,omitempty"`
	Secret string `json:"secret,omitempty"`
}

type MsgClientSub struct {
	ID    string `json:"id,omitempty"`
	Topic string `json:"topic"`
}

type MsgClientPub struct {
	ID            string                 `json:"id,omitempty"`
	Topic         string                 `json:"topic"`
	ClientMsgID   string                 `json:"client_msg_id,omitempty"`
	Content       json.RawMessage        `json:"content,omitempty"`
	ContentBlocks []types.ContentBlock   `json:"content_blocks,omitempty"`
	Metadata      map[string]interface{} `json:"metadata,omitempty"`
	MsgType       string                 `json:"msg_type,omitempty"`
	Type          string                 `json:"type,omitempty"`
	Mode          string                 `json:"mode,omitempty"`
	Role          string                 `json:"role,omitempty"`
	ReplyTo       int                    `json:"reply_to,omitempty"`
	Mentions      []string               `json:"mentions,omitempty"`
}

type MsgClientGet struct {
	ID       string `json:"id,omitempty"`
	Topic    string `json:"topic"`
	What     string `json:"what,omitempty"`
	SeqID    int    `json:"seq,omitempty"`       // For history requests: fetch messages after this seq
	BeforeID int64  `json:"before_id,omitempty"` // Stable run cursor for get.what=task_statuses.
}

type MsgClientSet struct {
	ID    string      `json:"id,omitempty"`
	Topic string      `json:"topic"`
	Desc  interface{} `json:"desc,omitempty"`
}

type MsgClientDel struct {
	ID    string `json:"id,omitempty"`
	Topic string `json:"topic,omitempty"`
	What  string `json:"what,omitempty"`
}

type MsgClientNote struct {
	Topic              string `json:"topic"`
	What               string `json:"what"` // "read", "recv", "kp" (key press / typing), "attention"
	SeqID              int    `json:"seq,omitempty"`
	Visibility         string `json:"visibility,omitempty"`
	PushSubscriptionID string `json:"push_subscription_id,omitempty"`
	ActiveTopic        string `json:"active_topic,omitempty"`
	Focused            bool   `json:"focused,omitempty"`
}

// MsgClientFriend is the new friend protocol message.
type MsgClientFriend struct {
	ID     string `json:"id,omitempty"`
	Action string `json:"action"` // "request", "accept", "reject", "block", "remove"
	UserID int64  `json:"user_id"`
	Msg    string `json:"msg,omitempty"`
}

// MsgDeviceRPC carries a backend-routed request/result between an agent body and
// a selected user device. It is intentionally outside regular chat data so RPC
// traffic is not persisted or replayed as conversation history.
type MsgDeviceRPC struct {
	ShareID              string                 `json:"share_id,omitempty"`
	ShareRevision        int64                  `json:"share_revision,omitempty"`
	TargetScope          string                 `json:"target_scope,omitempty"`
	ID                   string                 `json:"id,omitempty"`
	Type                 string                 `json:"type"` // "request" or "result"
	RequestID            string                 `json:"request_id"`
	GrantID              string                 `json:"grant_id,omitempty"`
	SessionKey           string                 `json:"session_key,omitempty"`
	TopicID              string                 `json:"topic_id,omitempty"`
	TopicType            string                 `json:"topic_type,omitempty"`
	ActorUserID          string                 `json:"actor_user_id,omitempty"`
	OwnerUserID          string                 `json:"owner_user_id,omitempty"`
	IdentitySource       string                 `json:"identity_source,omitempty"`
	AgentID              string                 `json:"agent_id,omitempty"`
	AgentBodyID          string                 `json:"agent_body_id,omitempty"`
	DeviceID             string                 `json:"device_id,omitempty"`
	DeviceBodyID         string                 `json:"device_body_id,omitempty"`
	DeviceInstallationID string                 `json:"device_installation_id,omitempty"`
	Operation            string                 `json:"operation,omitempty"`
	ToolName             string                 `json:"tool_name,omitempty"`
	Payload              map[string]interface{} `json:"payload,omitempty"`
	Result               interface{}            `json:"result,omitempty"`
	Error                *MsgDeviceRPCError     `json:"error,omitempty"`
	CreatedAt            int64                  `json:"created_at,omitempty"`
	ExpiresAt            int64                  `json:"expires_at,omitempty"`
}

type MsgDeviceRPCError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// MsgSkillMutationGrant is the candidate-bound authorization exchange between
// one active Bot runtime and CatsCo. Actor, Bot, and runtime identities in the
// result are server-attributed and cannot be supplied by the request.
type MsgSkillMutationGrant struct {
	ID                         string             `json:"id,omitempty"`
	Type                       string             `json:"type"` // "request" or "result"
	RequestID                  string             `json:"request_id"`
	ClientRequestID            string             `json:"client_request_id,omitempty"`
	SourceTopicID              string             `json:"source_topic_id,omitempty"`
	SourceMessageID            int64              `json:"source_message_id,omitempty"`
	LocalSkillID               string             `json:"local_skill_id,omitempty"`
	Operation                  string             `json:"operation,omitempty"`
	CandidateContentHash       string             `json:"candidate_content_hash,omitempty"`
	CandidateSizeBytes         int64              `json:"candidate_size_bytes,omitempty"`
	ExpectedDefinitionRevision int64              `json:"expected_definition_revision,omitempty"`
	ExpectedPreviousHash       string             `json:"expected_previous_content_hash,omitempty"`
	BeforeReference            *types.BotSkillRef `json:"before_reference,omitempty"`
	Grant                      string             `json:"grant,omitempty"`
	ExpiresAt                  int64              `json:"expires_at,omitempty"`
	ActorUserID                string             `json:"actor_user_id,omitempty"`
	AgentID                    string             `json:"agent_id,omitempty"`
	RuntimeBodyID              string             `json:"runtime_body_id,omitempty"`
	Error                      *MsgDeviceRPCError `json:"error,omitempty"`
}

// MsgThinToolRPC carries a direct tool request/result between two connected
// runtimes. Cats Company only routes this message; tool permissions, argument
// validity, and execution errors are returned by the target runtime as-is,
// except the reserved skillhub.publication.* protocol: CatsCo validates and
// projects those requests/results itself, never forwarding raw private reports.
type MsgThinToolRPC struct {
	TopicID           string                 `json:"topic_id,omitempty"`
	TopicType         string                 `json:"topic_type,omitempty"`
	AgentID           string                 `json:"agent_id,omitempty"`
	ShareID           string                 `json:"share_id,omitempty"`
	ShareRevision     int64                  `json:"share_revision,omitempty"`
	IdentitySource    string                 `json:"identity_source,omitempty"`
	TargetScope       string                 `json:"target_scope,omitempty"`
	ID                string                 `json:"id,omitempty"`
	Type              string                 `json:"type"` // "request" or "result"
	RequestID         string                 `json:"request_id"`
	GrantID           string                 `json:"grant_id,omitempty"`
	SessionKey        string                 `json:"session_key,omitempty"`
	ActorUserID       string                 `json:"actor_user_id,omitempty"`
	TargetOwnerUserID string                 `json:"target_owner_user_id,omitempty"`
	TargetDeviceID    string                 `json:"target_device_id,omitempty"`
	DeviceID          string                 `json:"device_id,omitempty"`
	ToolName          string                 `json:"tool_name,omitempty"`
	Payload           map[string]interface{} `json:"payload,omitempty"`
	Result            interface{}            `json:"result,omitempty"`
	Error             *MsgDeviceRPCError     `json:"error,omitempty"`
	CreatedAt         int64                  `json:"created_at,omitempty"`
	ExpiresAt         int64                  `json:"expires_at,omitempty"`
}

// MsgArtifactResult is the transient transport between CatsCo and the exact
// browser preview that created an Artifact context snapshot. It is never a
// chat message and is never persisted as application data.
type MsgArtifactResult struct {
	Type                  string          `json:"type"` // "request" or "receipt"
	OriginNodeID          string          `json:"origin_node_id,omitempty"`
	ActorUID              string          `json:"actor_uid,omitempty"`
	ContextRef            string          `json:"context_ref,omitempty"`
	TaskID                string          `json:"task_id,omitempty"`
	WritebackRef          string          `json:"writeback_ref,omitempty"`
	TopicID               string          `json:"topic_id,omitempty"`
	AgentUID              string          `json:"agent_uid,omitempty"`
	ArtifactID            string          `json:"artifact_id,omitempty"`
	DisplayedVersion      int64           `json:"displayed_version,omitempty"`
	SinkID                string          `json:"sink_id,omitempty"`
	ResultID              string          `json:"result_id"`
	ExpectedStateRevision string          `json:"expected_state_revision,omitempty"`
	Payload               json.RawMessage `json:"payload,omitempty"`
	Receipt               json.RawMessage `json:"receipt,omitempty"`
}

// MsgServiceRunReceipt 是定制应用 run 的生命周期回注回执（设计 §3.3-2 回流通道）。
// 字段与 store.BuildServiceRunReceiptPayload 完全同构；receipt_id 即幂等去重键。
type MsgServiceRunReceipt struct {
	ContractVersion string `json:"contract_version"`
	ReceiptID       string `json:"receipt_id"`
	RunID           string `json:"run_id"`
	SessionID       string `json:"session_id"`
	Status          string `json:"status"`
	Question        string `json:"question,omitempty"`
	Error           string `json:"error,omitempty"`
	CreatedAt       string `json:"created_at,omitempty"`
}

// MsgComputeTaskReceipt 是 Cats 算力任务的终态回执（= WS 消息体，
// contract catsco.compute-task-receipt.v1）。字段与 store.ComputeTaskReceiptPayload
// 同构；receipt_id 即幂等去重键，quote_id 是客户端唤醒原 Agent 的锚点。
type MsgComputeTaskReceipt struct {
	ContractVersion string          `json:"contract_version"`
	ReceiptID       string          `json:"receipt_id"`
	QuoteID         string          `json:"quote_id"`
	Status          string          `json:"status"`
	State           string          `json:"state"`
	Kind            string          `json:"kind,omitempty"`
	Event           string          `json:"event,omitempty"`
	MachineIndex    *int            `json:"machine_index,omitempty"`
	JobID           string          `json:"job_id,omitempty"`
	ChargedUnits    int64           `json:"charged_units"`
	Progress        json.RawMessage `json:"progress,omitempty"`
	CreatedAt       string          `json:"created_at,omitempty"`
}

// --- Server messages ---

type MsgServerCtrl struct {
	ID     string      `json:"id,omitempty"`
	Topic  string      `json:"topic,omitempty"`
	Code   int         `json:"code"`
	Text   string      `json:"text,omitempty"`
	Params interface{} `json:"params,omitempty"`
}

type MsgServerData struct {
	Topic         string                 `json:"topic"`
	From          string                 `json:"from,omitempty"`
	SeqID         int                    `json:"seq"`
	Content       interface{}            `json:"content"`
	Type          string                 `json:"type,omitempty"`
	MsgType       string                 `json:"msg_type,omitempty"`
	Metadata      map[string]interface{} `json:"metadata,omitempty"`
	ContentBlocks []types.ContentBlock   `json:"content_blocks,omitempty"`
	Mode          string                 `json:"mode,omitempty"`
	Role          string                 `json:"role,omitempty"`
	ReplyTo       int                    `json:"reply_to,omitempty"`
	Mentions      []string               `json:"mentions,omitempty"` // Structured @mention targets (for example ["usr123"] or ["all"]).
	MemberCount   int                    `json:"member_count,omitempty"`
	// BotCount is how many members of the group are agents. A client needs it
	// to tell a multi-agent room from a room that merely has several people:
	// member_count cannot, and a room with one agent plus three people needs no
	// coordination while a room with two agents does.
	//
	// Additive and optional, so a client that predates it keeps deciding from
	// member_count exactly as before.
	BotCount int `json:"bot_count,omitempty"`
	// Roster lists the group's members so a receiving Agent can tell who is
	// present and which of them are Agents. A message alone cannot answer that:
	// a name in the text says nothing about whether the speaker is a person or
	// an Agent, and member_count carries no names at all.
	//
	// Sent on group messages only, and optional, so clients that ignore it are
	// unaffected.
	Roster []GroupRosterMember `json:"roster,omitempty"`
	// Activated tells a bot whether this group message addresses it. Every
	// member receives the message so bots can read each other's work, so the
	// receiving bot needs the judgement spelled out instead of inferring it.
	// Absent on non-group messages and on messages to human members.
	Activated *bool `json:"activated,omitempty"`
}

// GroupRosterMember is one entry of the group roster sent with a group
// message. It carries the name the group shows and whether that member is an
// Agent, which is what lets a receiving Agent tell a person from a peer without
// guessing from a display name.
type GroupRosterMember struct {
	UID  string `json:"uid"`
	Name string `json:"name,omitempty"`
	// IsBot marks an Agent. Sent explicitly rather than inferred, so a person
	// and an Agent with similar names stay distinguishable.
	IsBot bool `json:"is_bot,omitempty"`
	// Muted marks a silenced member. It is included because a silenced member
	// cannot be addressed, so a peer that plans to hand work over needs to know
	// that naming it will reach nobody.
	Muted bool `json:"muted,omitempty"`
}

type MsgServerPres struct {
	Topic string `json:"topic"`
	What  string `json:"what"` // "on", "off", "msg", "upd"
	Src   string `json:"src,omitempty"`
	// UserID is the event-scoped user when an event concerns a specific
	// member, e.g. the kicked member in "member_kicked". Receivers can match
	// the value against their own uid to stop work bound to the group.
	UserID int64 `json:"user_id,omitempty"`
}

type MsgServerMeta struct {
	ID    string      `json:"id,omitempty"`
	Topic string      `json:"topic"`
	Desc  interface{} `json:"desc,omitempty"`
	Sub   interface{} `json:"sub,omitempty"`
}

type MsgServerInfo struct {
	Topic string `json:"topic"`
	From  string `json:"from"`
	What  string `json:"what"` // "read", "recv", "kp"
	SeqID int    `json:"seq,omitempty"`
}

// MsgServerFriend is the server-side friend notification.
type MsgServerFriend struct {
	Action string `json:"action"` // "request", "accepted", "rejected", "blocked", "removed"
	From   int64  `json:"from"`
	To     int64  `json:"to"`
	Msg    string `json:"msg,omitempty"`
}

// MsgServerNotification carries a privacy-minimized, non-chat notification.
// Keep this envelope free of artifact metadata; clients only need the event
// type and the already-approved user-visible message.
type MsgServerNotification struct {
	Type    string `json:"type"`
	Message string `json:"message"`
}
