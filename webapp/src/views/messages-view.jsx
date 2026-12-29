import { withTideStyle } from '../utils/tide-conversation';
import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, useId, useMemo, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { openWithoutSavedAccounts } from '../utils/account-sessions';
import { ArrowLeft, Bookmark, BookOpen, Check, CheckCircle2, CheckSquare, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleDot, ImageDown, LoaderCircle, Pencil, Trash2, Users } from 'lucide-react';
import { Download, RefreshCw, X } from '../widgets/desktop-icons';
import { api, resolveMediaURL, wsSendMessage, wsSendTaskControl, wsSendTyping, wsSendRead, wsSendArtifactResultReceipt, onWSMessage, updateTopicSeq, isWSConnected } from '../api';
import t from '../i18n';
import ChatMessage, { createCloudArtifactPreviewFile, downloadableMediaURL, FilePreviewPanel, FileVersionAction, hasWorkingSources, workingWikiInjections } from '../widgets/chat-message';
import { comparisonSource, restoreAttachment } from '../widgets/file-version-sources';
import { TableReadingContext } from '../widgets/chat-markdown';
import { MessageDayProvider } from '../widgets/message-time';
import { animateFirstTurn } from '../widgets/first-turn';
import { clearMarkdownRenderCache } from '../widgets/markdown-utils';
import { revealReplyExcerpt } from '../widgets/reply-excerpt';
import WikiInjectionPanel from '../widgets/wiki-injection-panel';
import Avatar from '../widgets/avatar';
import CloudArtifactsPanel from '../widgets/cloud-artifacts-panel';
import WikiMemoryPanel from '../widgets/wiki-memory-panel';
import { isCloudWorkerPending } from '../cloud-worker-pending';
import { attachmentFromContentBlock, attachmentIdentity, clearChatAttachmentDrag, hasChatAttachmentDrag, readChatAttachmentDrag } from '../chat-attachment-drag';
import ChatComposer, { ComposerAttachmentMenu } from '../widgets/chat-composer';
import PhoneUploadDialog from '../widgets/phone-upload-dialog';
import WorkbenchAttachmentButton from '../widgets/workbench-attachment-button';
import AnnotationDraftCards from '../widgets/annotation-draft-cards';
import PreviewComposerToolbar from '../widgets/preview-composer-toolbar';
import ComposerQueue, { ComposerRecovery, createComposerQueueStore } from '../widgets/composer-queue';
import HistoryLoadingState from '../widgets/history-loading-state';
import { ConversationForkNotice } from '../widgets/conversation-fork';
import { canForkConversation, forkAnchorMessageId, forkComposerNotice, forkMidTurnChecker } from '../utils/conversation-fork';
import PublicationRepairPanel from '../widgets/skillhub-publication-repair-panel';
import { useConversationFork } from '../utils/use-conversation-fork';
import CommandPalette, { commandMatchesDraft } from '../widgets/command-palette';
import PwaDownloadLink from '../widgets/pwa-download-link';
import {
  OFFICE_SAVE_NOTICE,
  countChangedOps,
} from '../office/save.js';
import {
  localVersionStorageKey, officeVersionSource, performExplicitOfficeSync, performQuietOfficeSave, resolveLatestOfficeVersion,
  OFFICE_SYNC_NOTICE, OFFICE_VERSION_UNSUPPORTED_CODE,
} from '../office/version-binding.js';
import { boundOfficeAlternative } from '../office/latest-attachment.js';
import ConfirmDialog from '../office/ui/ConfirmDialog.jsx';
import {
  listPendingVersionDocuments, markVersionsSynced, pendingVersionAttachments,
} from '../office/pending-versions.js';
import ImageViewport from '../widgets/image-viewport';
import useGalleryMotion from '../widgets/use-gallery-motion';
import { useFeedback } from '../components/feedback-system';
import { chooseReplyPreference, readPersona, replyPreferences, writePersona } from '../utils/agent-persona';
import { MAX_SYSTEM_PROMPT_BYTES, normalizePromptDefinition, promptByteLength } from '../utils/system-prompt';
import { insertTranscriptAtSelection } from '../utils/composer-transcript';
import {
  invalidateComposerDraftRevision,
  isComposerDraftRevisionCurrent,
  markComposerPhoneUploadIgnoredFileKey,
  persistComposerDraftStore as persistComposerDraftStoreValue,
  readComposerAttachmentDraft,
  readComposerDraftMutationRevision,
  readComposerDraftRevision,
  readComposerInputDraft,
  readComposerReplyDraft,
  readComposerMentionDraft,
  readComposerPhoneUploadIgnoredFileKeys,
  readComposerPhoneUploadSession,
  subscribeComposerDraftStore,
  writeComposerAttachmentDraft,
  writeComposerInputDraft,
  writeComposerReplyDraft,
  writeComposerMentionDraft,
  writeComposerPhoneUploadSession,
} from '../utils/composer-draft-storage';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';
import { shouldPollArtifactRegistry } from '../utils/artifact-registry-poll';
import useFirstUseTip from '../utils/use-first-use-tip';
import { AnchoredGuideLoupe } from '../widgets/guide-loupe';
import { GripHorizontal } from 'lucide-react';
import {
  emptyArtifactPanelEntry,
  forgetArtifactPanel,
  loadArtifactPanelStore,
  mountedArtifactTopics,
  normalizeArtifactPanelEntry,
  readArtifactPanel,
  rememberArtifactPanel,
  saveArtifactPanelStore,
} from '../utils/artifact-panel-state';
import {
  appOpenCommandForMessage,
  appOpenMessageKey,
  applicationMentionedInText,
  findAppOpenTarget,
} from '../utils/app-open-command';
import { useDetachSessionConfirm } from '../widgets/detach-session-confirm';
import { getAuthRevision, getToken } from '../auth-session';
import {
  buildGatewayAnnotationsMetadata,
  readGatewayAnnotationDrafts,
  sameGatewayAnnotationVersion,
  writeGatewayAnnotationDrafts,
} from '../utils/gateway-annotation-drafts';
import {
  GATEWAY_HOST_MODE_TYPE,
  createGatewayAnnotationHost,
  normalizeArtifactOpenBinding,
  artifactOpenBindingUsable,
} from '../gateway-annotations';
import { createGatewayWebMcpHost } from '../gateway-webmcp';
import { createArtifactV2UiBridgeHost } from '../utils/artifact-v2-ui-bridge';
import { useSidebarAnnotationDrafts } from './use-sidebar-annotation-drafts';
import { useShowThinkingPreference } from '../utils/show-thinking-preference';
import { CONVERSATION_ACTIVITY_TIMEOUT, EXECUTION_LABELS, isConversationProcessMessage, isLiquidLight, mergeConversationTaskStatus, useLiquidConversation } from '../utils/liquid-conversation';
import { MAX_ATTACHMENT_SIZE, MAX_ATTACHMENT_SIZE_MB, formatUploadErrorMessage, inferAttachmentType, validateImageUpload } from '../utils/upload-rules';
import { describeResourceLoadError, REQUEST_ERROR_CODE } from '../utils/request-error';
import {
  artifactContextRefFromSnapshot,
  artifactRefFromPreviewFile,
  artifactURLForVersion,
  normalizeArtifactResultDelivery,
  requestArtifactPageContext,
  requestArtifactResultApply,
  withArtifactContextRef,
} from '../artifact-context';
import { createArtifactTaskHost } from '../artifact-task-host';
import { createArtifactRuntimeHost } from '../artifact-runtime-host';
import {
  artifactPreviewCoordinationID,
  createArtifactPreviewChatCoordinator,
  createArtifactPreviewLeaseStore,
  createArtifactViewerURL,
  sameArtifactPreviewIdentity,
} from '../artifact-preview-coordinator';
import {
  conversationShareMessageKey,
  conversationShareText,
  downloadConversationShareImage,
  downloadConversationShareImages,
  isMobileConversationShareBrowser,
  openConversationShareImageForManualSave,
  renderConversationShareImage,
} from '../utils/conversation-share-image';

const PAGE_SIZE = 50;
const HISTORY_CACHE_MAX_TOPICS = 6;
const HISTORY_CACHE_MAX_MESSAGES = 80;
const INITIAL_HISTORY_ROWS = 12;
const GROUP_PROFILE_CACHE_MAX = 32;
const LIVE_MESSAGES_MAX = 400;
const LIVE_MESSAGES_TRIM_TARGET = 300;
const CONVERSATION_STOPS_MAX = 50;
const CONVERSATION_TASKS_MAX = 50;
const IDLE_MEMORY_RECLAIM_MS = 120_000;
const ARTIFACT_OBSERVED_MAX = 200;
const GATEWAY_CLOSED_OPENS_MAX = 100;
const QUESTION_HISTORY_PAGE_SIZE = 500;
const QUESTION_INDEX_MAX_SCANNED_PER_LOAD = 2000;
const QUESTION_INDEX_MAX_ITEMS = 250;
const STRUCTURED_MENTION_ALL = 'all';
const TYPING_TIMEOUT_MS = 10000;
// How long to wait before opening an application the user named, so a message
// that mentions two applications settles on one instead of flicking between them.
const MENTION_OPEN_SETTLE_MS = 260;
const PREVIEW_COMPOSER_TEXT_DRAG_HOLD_MS = 140;
const PREVIEW_DOCK_COLUMNS = ['left', 'center', 'right'];
const PREVIEW_DOCK_MARGIN = 20;
const PREVIEW_DOCK_SNAP_DISTANCE = 18;
const DEFAULT_PREVIEW_DOCK_PLACEMENT = { x: 'right', y: 'bottom' };
const WORKING_MESSAGE_TYPES = new Set(['thinking', 'tool_use', 'tool_result', 'memory_branch', 'wiki_injection']);
const WORKING_TEXT_PREFIX = 'AI文本:';
const MAX_DROPPED_FILES = 200;
const LONG_PASTE_CHAR_THRESHOLD = 4000;
const LONG_PASTE_LINE_THRESHOLD = 60;
const LONG_PASTE_MULTILINE_CHAR_THRESHOLD = 2000;
const HISTORY_AUTO_LOAD_THRESHOLD = 120;
const HISTORY_REQUEST_TIMEOUT_MS = 15000;
const HISTORY_AUTO_FILL_MAX_PAGES = 6;
const TIMELINE_BOTTOM_EPSILON = 1;
const QUESTION_JUMP_RELEASE_DELAY = 240;
const ASSISTANT_REPLY_MERGE_WINDOW_MS = 90 * 1000;
const GROUP_MEMBER_REFRESH_EVENTS = new Set([
  'members_invited',
  'member_left',
  'member_kicked',
  'role_updated',
  'group_updated',
]);
const PREVIEW_WIDTH_STORAGE_KEY = 'cc_file_preview_width_v1';
const PREVIEW_WIDTH_MIN = 360;
const PREVIEW_WIDTH_DEFAULT = 640;
const PREVIEW_WIDTH_MAX = 980;
const CLOUD_ARTIFACTS_CHANGED_EVENT = 'cc:cloud-artifacts-changed';
const GATEWAY_ANNOTATION_UNAVAILABLE = '这个网页暂时无法批注，可刷新应用后再试。';
const ARTIFACT_REGISTRY_POLL_MS = 5000;
const ARTIFACT_SNAPSHOT_TIMEOUT_MS = 2200;
const DELIVERY_ARTIFACT_TYPES = new Set(['file', 'image', 'audio', 'voice']);

function snapPreviewDockAxis(position, start, end, startEdge, endEdge) {
  if (position <= (start + end) / 2) {
    return position <= start + PREVIEW_DOCK_SNAP_DISTANCE ? startEdge : position;
  }
  return position >= end - PREVIEW_DOCK_SNAP_DISTANCE ? endEdge : position;
}

// A cloud-worker list can briefly be served without release metadata while
// the provider snapshot refreshes. Preserve a known update in that case;
// an explicit latest release still replaces it and can clear the notice.
export function mergeCloudWorkerSnapshots(previous, next) {
  const previousByUID = new Map(
    (Array.isArray(previous) ? previous : [])
      .map((worker) => [parseUid(worker?.uid), worker])
      .filter(([uid]) => uid > 0),
  );
  return (Array.isArray(next) ? next : []).map((worker) => {
    const prior = previousByUID.get(parseUid(worker?.uid));
    if (prior?.update_available && !worker?.latest_release) {
      return {
        ...worker,
        latest_release: prior.latest_release,
        update_available: true,
      };
    }
    return worker;
  });
}

function artifactRefreshFileKey(file) {
  if (!file?.artifact_id || !file?.url) return '';
  return [
    Number(file.artifact_agent_uid || 0),
    String(file.artifact_id),
    Number(file.publish_version || 0),
    String(file.url),
  ].join('|');
}

function artifactMessageFocusFromPreviewFile(file, topic, topicGeneration = 0) {
  const agentUid = Number(file?.artifact_agent_uid || 0);
  const artifactRef = artifactRefFromPreviewFile(file, agentUid);
  const previewKey = artifactRefreshFileKey(file);
  if (!topic || agentUid <= 0 || !artifactRef || !previewKey) return null;
  return {
    topic,
    topicGeneration,
    agentUid,
    artifactId: artifactRef.id,
    displayedVersion: Number(artifactRef.displayed_version || 0),
    url: String(file.url),
    previewKey,
    artifactRef,
  };
}

function artifactBindingMatchesFocus(binding, focus) {
  return Boolean(binding
    && focus
    && binding.artifactId === focus.artifactId
    && Number(binding.agentUid || 0) === focus.agentUid
    && String(binding.url || '') === focus.url);
}

const GATEWAY_ANNOTATION_KINDS = { element: '元素', text: '文本', region: '区域' };

function gatewayAnnotationTargetText(target, kind) {
  if (kind === 'region' && target?.rect) {
    const percent = (value) => `${Math.round(Number(value) * 100)}%`;
    return `区域 ${percent(target.x || 0)},${percent(target.y || 0)}`;
  }
  if (target?.element_id) return `#${target.element_id}`;
  if (target?.selector) return String(target.selector);
  if (target?.text) {
    const text = String(target.text);
    return text.length > 24 ? `${text.slice(0, 24)}…` : text;
  }
  return '';
}

// Inline editor for one captured target. Rejects empty bodies and disables
// beyond the frozen 2000-character bound (server mirrors this). Escape
// cancels and returns control without consuming the capture.
function GatewayAnnotationCaptureEditor({ capture, existingCount, onConfirm, onCancel }) {
  const [label, setLabel] = useState('');
  const [body, setBody] = useState('');
  const bodyRef = useRef(null);
  useEffect(() => {
    bodyRef.current?.focus();
  }, []);
  const trimmed = body.trim();
  const tooLong = body.length > 2000;
  const handleKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (trimmed && !tooLong) onConfirm(trimmed, label.trim());
    }
  };
  return (
    <div className="v3-gateway-annotation-editor" role="form" aria-label="添加应用标注">
      <div className="v3-gateway-annotation-editor-head">
        <span className="v3-gateway-annotation-kind-label">
          {GATEWAY_ANNOTATION_KINDS[capture.kind] || capture.kind}标注
        </span>
        <span className="v3-gateway-annotation-editor-target" title={capture.kind === 'text' ? String(capture.target?.text || '') : ''}>
          {gatewayAnnotationTargetText(capture.target, capture.kind)}
        </span>
        <span className="v3-gateway-annotation-count">已有 {existingCount} 条</span>
      </div>
      <input
        className="v3-gateway-annotation-input"
        type="text"
        value={label}
        placeholder="标签（可选）"
        aria-label="标注标签"
        maxLength={256}
        onChange={(event) => setLabel(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
      <textarea
        ref={bodyRef}
        className={`v3-gateway-annotation-input is-body${tooLong ? ' is-invalid' : ''}`}
        value={body}
        placeholder="输入要传达给 Agent 的批注内容（必填）"
        aria-label="标注内容"
        onChange={(event) => setBody(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="v3-gateway-annotation-editor-actions">
        <button
          type="button"
          className="v3-gateway-annotation-cancel"
          onClick={onCancel}
        >
          取消
        </button>
        <button
          type="button"
          className="v3-gateway-annotation-confirm"
          disabled={!trimmed || tooLong}
          onClick={() => onConfirm(trimmed, label.trim())}
        >
          添加标注
        </button>
      </div>
    </div>
  );
}

// Composer-attached draft bar: replaces nothing (sits beside the reply bar),
// never auto-sends, and survives a closed viewer because drafts persist in
// per-topic/agent/app session storage.
function GatewayAnnotationDraftBar({ context, drafts, page, capture, disabled, onEditBody, onRemove, onClear, onCaptureConfirm, onCaptureCancel }) {
  if (capture) {
    return (
      <GatewayAnnotationCaptureEditor
        capture={capture}
        existingCount={drafts.length}
        onConfirm={onCaptureConfirm}
        onCancel={onCaptureCancel}
      />
    );
  }
  if (!drafts.length && !context) return null;
  return (
    <div className="v3-gateway-annotation-bar" role="group" aria-label="待发送应用标注">
      <div className="v3-gateway-annotation-bar-head">
        <Bookmark size={14} aria-hidden="true" />
        <strong>{context?.appTitle || context?.appId || '应用'}</strong>
        {page?.path && <span className="v3-gateway-annotation-bar-page">{page.path}</span>}
        <span className="v3-gateway-annotation-bar-count">{drafts.length} 条标注</span>
        {drafts.length > 0 && (
          <button type="button" className="v3-gateway-annotation-bar-clear" onClick={onClear}>
            全部清除
          </button>
        )}
      </div>
      {drafts.length > 0 && (
        <ul className="v3-gateway-annotation-bar-list">
          {drafts.map((draft, index) => (
            <GatewayAnnotationDraftRow
              key={draft.id}
              draft={draft}
              index={index}
              disabled={disabled}
              onEditBody={onEditBody}
              onRemove={onRemove}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function GatewayAnnotationDraftRow({ draft, index, disabled, onEditBody, onRemove }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(draft.body);
  const commit = () => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== draft.body && onEditBody(draft.id, trimmed) === false) return;
    setEditing(false);
  };
  return (
    <li className="v3-gateway-annotation-bar-item">
      <span className={`v3-gateway-annotation-kind is-${draft.kind}`}>
        {GATEWAY_ANNOTATION_KINDS[draft.kind] || draft.kind}
      </span>
      {editing ? (
        <input
          className="v3-gateway-annotation-bar-edit"
          aria-label={`编辑标注 ${index + 1} 内容`}
          value={value}
          maxLength={2000}
          autoFocus
          onChange={(event) => setValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') { event.preventDefault(); commit(); }
            if (event.key === 'Escape') { event.preventDefault(); setValue(draft.body); setEditing(false); }
          }}
          onBlur={commit}
        />
      ) : (
        <button
          type="button"
          className="v3-gateway-annotation-bar-body"
          title="点击编辑内容"
          disabled={disabled}
          onClick={() => { setValue(draft.body); setEditing(true); }}
        >
          {draft.label ? <strong>{draft.label}</strong> : null}
          <span>{draft.body}</span>
        </button>
      )}
      <button
        type="button"
        className="v3-gateway-annotation-bar-remove"
        aria-label={`移除标注 ${index + 1}`}
        disabled={disabled}
        onClick={() => onRemove(index)}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </li>
  );
}
const MAX_CONVERSATION_SHARE_MESSAGES = 50;

function questionNavigationKey(message, index) {
  return String(message?.id ?? message?.seq_id ?? `question-${index}`);
}

function questionNavigationLabel(message) {
  const content = message?.content;
  const rawText = typeof content === 'string'
    ? content
    : (content && typeof content === 'object' && typeof content.text === 'string' ? content.text : '');
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  return normalized ? normalized.slice(0, 60) : '附件指令';
}

function questionNavigationItem(message, index, userUID) {
  const type = message?.type || message?.msg_type || '';
  if (
    type !== 'text'
    || !sameUID(message?.from_uid, userUID)
    || isWorkingMessage(message)
  ) {
    return null;
  }
  return {
    key: questionNavigationKey(message, index),
    id: historyMessageID(message),
    label: questionNavigationLabel(message),
  };
}

function collectQuestionNavigationItems(messages, userUID) {
  return (messages || [])
    .map((message, index) => questionNavigationItem(message, index, userUID))
    .filter(Boolean);
}

function mergeQuestionNavigationItems(...collections) {
  const byKey = new Map();
  collections.flat().forEach((item) => {
    if (item?.key) byKey.set(item.key, item);
  });
  return Array.from(byKey.values())
    .sort((left, right) => {
      if (left.id > 0 && right.id > 0) return left.id - right.id;
      return left.key.localeCompare(right.key);
    })
    .slice(-QUESTION_INDEX_MAX_ITEMS);
}

function cacheQuestionIndex(cache, key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > HISTORY_CACHE_MAX_TOPICS) {
    cache.delete(cache.keys().next().value);
  }
}

function clampPreviewWidth(width) {
  const viewport = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const viewportMax = Number.isFinite(viewport)
    ? Math.max(PREVIEW_WIDTH_MIN, viewport - 520)
    : PREVIEW_WIDTH_MAX;
  const maxWidth = Math.min(PREVIEW_WIDTH_MAX, viewportMax);
  const numericWidth = Number(width);
  if (!Number.isFinite(numericWidth)) return PREVIEW_WIDTH_DEFAULT;
  return Math.min(Math.max(numericWidth, PREVIEW_WIDTH_MIN), maxWidth);
}

function loadPreviewWidth() {
  return clampPreviewWidth(Number(readStorageValue(PREVIEW_WIDTH_STORAGE_KEY)) || PREVIEW_WIDTH_DEFAULT);
}

function savePreviewWidth(width) {
  writeStorageValue(PREVIEW_WIDTH_STORAGE_KEY, String(Math.round(width)));
}

function imageGalleryItemId(message, blockIndex, payload) {
  const src = payload?.url || payload?.thumbnail || '';
  if (!src) return '';
  return `${message?.id || message?.seq_id || 'message'}:${blockIndex}:${src}`;
}

function imageGalleryItems(messages, topic) {
  const items = [];
  (messages || []).forEach((message) => {
    const blocks = contentBlocksFromMessage(message);
    const structured = blocks.length === 0 ? parseStructuredMessageContent(message?.content) : null;
    const imageBlocks = structured?.type === 'image' ? [structured] : blocks;
    let attachmentIndex = -1;
    imageBlocks.forEach((block, blockIndex) => {
      if (block?.payload && ['file', 'image'].includes(block.type)) attachmentIndex++;
      if (block?.type !== 'image' || !block.payload) return;
      const id = imageGalleryItemId(message, blockIndex, block.payload);
      if (id) items.push({ id, payload: block.payload, attachmentIndex, source: comparisonSource(message, topic) });
    });
  });
  return items;
}

function sameImageGalleryItems(previous, next) {
  if (previous === next) return true;
  if (!Array.isArray(previous) || previous.length !== next.length) return false;
  return next.every((item, index) => {
    const before = previous[index];
    return before.id === item.id && before.attachmentIndex === item.attachmentIndex
      && shallowEqualObjects(before.source, item.source) && shallowEqualObjects(before.payload, item.payload);
  });
}

function shallowEqualObjects(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && left[key] === right[key]);
}

// Persisted and streaming messages have identities independent of their list position.
// The object fallback is only for unsaved messages with no transport identity.
const anonymousTimelineKeys = new WeakMap();
let nextAnonymousTimelineKey = 0;
export function timelineMessageKey(message) {
  const identity = message?.id ?? message?.seq_id ?? message?.seq ?? message?.client_msg_id ?? message?._stream_id;
  if (identity != null) return String(identity);
  if (message?.created_at) return `${messageSenderIdentity(message)}:${message.created_at}:${message.type || message.msg_type || ''}`;
  if (!message || typeof message !== 'object') return 'empty';
  if (!anonymousTimelineKeys.has(message)) anonymousTimelineKeys.set(message, `local-${++nextAnonymousTimelineKey}`);
  return anonymousTimelineKeys.get(message);
}

function retainTimelineGroupKeys(groups, previousGroups) {
  const previousKeyByMessage = new Map();
  const previousByRenderKey = new Map(previousGroups.map(group => [group.renderKey, group]));
  const previousPendingBySender = new Map(previousGroups.filter(group => group.type === 'pending')
    .map(group => [messageSenderIdentity(group.message), group]));
  const currentPendingSenders = new Set(groups.filter(group => group.type === 'pending').map(group => messageSenderIdentity(group.message)));
  const memberKeys = (group) => (group.type === 'working' ? group.messages : group.sourceMessages || [group.message])
    .flatMap((message) => {
      const streamId = getStreamId(message);
      const key = `${group.type}:${timelineMessageKey(message)}`;
      return streamId ? [key, `${group.type}:${messageSenderIdentity(message)}:stream:${streamId}`] : [key];
    });
  previousGroups.forEach((group) => memberKeys(group).forEach((key) => previousKeyByMessage.set(key, group.renderKey)));
  const used = new Set();
  return groups.map((group) => {
    const keys = memberKeys(group);
    const retained = keys.map((key) => previousKeyByMessage.get(key)).find((key) => key && !used.has(key));
    const sender = messageSenderIdentity(group.messages?.[0] || group.message);
    const previousPending = previousPendingBySender.get(sender);
    const pending = !retained && group.type !== 'pending' && !currentPendingSenders.has(sender)
      && previousPending && !used.has(previousPending.renderKey) ? previousPending : null;
    const renderKey = retained || pending?.renderKey || keys.find((key) => !used.has(key));
    used.add(renderKey);
    const keepsReplyIdentity = Boolean(pending || previousByRenderKey.get(renderKey)?.keepsReplyIdentity);
    return keepsReplyIdentity
      ? { ...group, renderKey, keepsReplyIdentity, isConsecutive: false, isConsecutiveWithoutWorking: false }
      : { ...group, renderKey };
  });
}

// Grouping rebuilds every group (and derived display messages such as merged
// replies) whenever `messages` changes, e.g. on each streamed chunk. Rows are
// memoized by identity, so hand back the previous objects wherever the rebuilt
// value is equivalent; only the groups that actually changed re-render.
const TIMELINE_REUSE_MAX_DEPTH = 4;

function equivalentTimelineValue(left, right, depth = 0) {
  if (Object.is(left, right)) return true;
  if (depth > TIMELINE_REUSE_MAX_DEPTH) return false;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    return left.length === right.length
      && left.every((value, index) => equivalentTimelineValue(value, right[index], depth + 1));
  }
  const leftProto = Object.getPrototypeOf(left);
  if ((leftProto !== Object.prototype && leftProto !== null) || leftProto !== Object.getPrototypeOf(right)) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key)
    && equivalentTimelineValue(left[key], right[key], depth + 1));
}

function reuseTimelineValue(previous, next) {
  if (equivalentTimelineValue(previous, next)) return previous;
  if (Array.isArray(previous) && Array.isArray(next)) {
    // A working group that gained a step still keeps its earlier step objects.
    return next.map((value, index) => (
      index < previous.length && equivalentTimelineValue(previous[index], value) ? previous[index] : value
    ));
  }
  return next;
}

export function reuseUnchangedTimelineGroups(groups, previousGroups = []) {
  if (!previousGroups.length) return groups;
  const previousByKey = new Map(previousGroups.map((group) => [group.renderKey, group]));
  return groups.map((group) => {
    const previous = previousByKey.get(group.renderKey);
    if (!previous || previous.type !== group.type) return group;
    if (equivalentTimelineValue(previous, group)) return previous;
    const reused = {};
    Object.keys(group).forEach((key) => {
      reused[key] = Object.prototype.hasOwnProperty.call(previous, key)
        ? reuseTimelineValue(previous[key], group[key])
        : group[key];
    });
    return reused;
  });
}

function structuredMentionToken(selection) {
  const target = typeof selection?.target === 'string' ? selection.target : '';
  if (target === STRUCTURED_MENTION_ALL) return '@所有人';
  const label = typeof selection?.label === 'string' && selection.label.trim()
    ? selection.label.trim()
    : target;
  return `@${label}`;
}

function isStructuredMentionSelectionIntact(text, selection) {
  const start = Number.isInteger(selection?.start) ? selection.start : -1;
  const end = Number.isInteger(selection?.end) ? selection.end : -1;
  const token = structuredMentionToken(selection);
  if (start < 0 || end <= start || end > text.length || text.slice(start, end) !== token) return false;
  const trailingCharacter = text.slice(end, end + 1);
  return !trailingCharacter || !/[\p{L}\p{N}_]/u.test(trailingCharacter);
}

export function reconcileStructuredMentionSelections(previousText, nextText, selections = []) {
  const previous = typeof previousText === 'string' ? previousText : '';
  const next = typeof nextText === 'string' ? nextText : '';
  if (!Array.isArray(selections) || selections.length === 0) return [];

  let prefixLength = 0;
  while (prefixLength < previous.length
    && prefixLength < next.length
    && previous[prefixLength] === next[prefixLength]) {
    prefixLength += 1;
  }

  let previousSuffixStart = previous.length;
  let nextSuffixStart = next.length;
  while (previousSuffixStart > prefixLength
    && nextSuffixStart > prefixLength
    && previous[previousSuffixStart - 1] === next[nextSuffixStart - 1]) {
    previousSuffixStart -= 1;
    nextSuffixStart -= 1;
  }

  const delta = next.length - previous.length;
  const nextChangedText = next.slice(prefixLength, nextSuffixStart);
  return selections.flatMap((selection) => {
    const target = typeof selection?.target === 'string' ? selection.target : '';
    const label = typeof selection?.label === 'string' && selection.label.trim()
      ? selection.label.trim()
      : target;
    let start = Number.isInteger(selection?.start) ? selection.start : -1;
    let end = Number.isInteger(selection?.end) ? selection.end : -1;
    if (target !== STRUCTURED_MENTION_ALL && !/^usr\d+$/u.test(target)) return [];
    if (start < 0 || end <= start) return [];

    const touchesRightBoundary = prefixLength === end
      && /[\p{L}\p{N}_]/u.test(nextChangedText.slice(0, 1));
    const touchesLeftBoundary = previousSuffixStart === start
      && /[\p{L}\p{N}_]/u.test(nextChangedText.slice(-1));
    if (touchesRightBoundary || touchesLeftBoundary) return [];

    if (end <= prefixLength) {
      // The selected token is before the edit and remains unchanged.
    } else if (start >= previousSuffixStart) {
      start += delta;
      end += delta;
    } else {
      return [];
    }

    const nextSelection = {
      target,
      ...(selection?.label ? { label: target === STRUCTURED_MENTION_ALL ? '所有人' : label } : {}),
      start,
      end,
    };
    return isStructuredMentionSelectionIntact(next, nextSelection) ? [nextSelection] : [];
  });
}

export function collectStructuredMentionTargets(text, selections = []) {
  const value = typeof text === 'string' ? text : '';
  if (!Array.isArray(selections)) return [];
  return [...new Set(selections.flatMap((selection) => {
    const target = typeof selection?.target === 'string' ? selection.target : '';
    const start = Number.isInteger(selection?.start) ? selection.start : -1;
    const end = Number.isInteger(selection?.end) ? selection.end : -1;
    if (target !== STRUCTURED_MENTION_ALL && !/^usr\d+$/u.test(target)) return [];
    if (start < 0 || end <= start) return [];
    return isStructuredMentionSelectionIntact(value, selection) ? [target] : [];
  }))];
}

export function canonicalizeStructuredMentionText(text, selections = []) {
  const value = typeof text === 'string' ? text : '';
  if (!Array.isArray(selections) || selections.length === 0) return value;

  return selections
    .filter((selection) => {
      const target = typeof selection?.target === 'string' ? selection.target : '';
      return (target === STRUCTURED_MENTION_ALL || /^usr\d+$/u.test(target))
        && isStructuredMentionSelectionIntact(value, selection);
    })
    .sort((left, right) => right.start - left.start)
    .reduce((result, selection) => {
      const canonicalToken = selection.target === STRUCTURED_MENTION_ALL
        ? '@所有人'
        : `@${selection.target}`;
      return `${result.slice(0, selection.start)}${canonicalToken}${result.slice(selection.end)}`;
    }, value);
}

const SHORTEN_REPLY_REQUEST = '请把引用的这条回复写得简短一点，保留结论、关键依据和必要条件。';

export function replayDraft(message) {
  const blocks = contentBlocksFromMessage(message) || [];
  const media = blocks.filter(block => ['image', 'file', 'audio', 'voice'].includes(block.type));
  const attachments = media.map(attachmentFromContentBlock);
  if (attachments.some(item => !item)) throw new Error('原消息的附件已不可用，请检查附件后再发送。');
  const blockText = blocks.filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n\n');
  // An acknowledged local echo can still have display names in content.
  const content = message?._canonical_content ?? message?.content;
  const legacy = typeof content === 'string' ? content : '';
  const text = blockText || (legacy === summarizeAttachments(attachments) ? '' : legacy);
  const selections = [];
  // Only targets recorded on the original message are eligible. Typing a
  // literal @usr123 in a draft must not cause a new mention.
  const targets = new Set([message.mentions, message.metadata?.mentions,
    ...blocks.map(block => block.payload?.mentions)].filter(Array.isArray).flat());
  for (const target of targets) {
    if (target !== STRUCTURED_MENTION_ALL && !/^usr\d+$/u.test(target)) continue;
    const token = structuredMentionToken({ target });
    for (let start = text.indexOf(token); start !== -1; start = text.indexOf(token, start + token.length)) {
      const selection = { target, start, end: start + token.length };
      if (isStructuredMentionSelectionIntact(text, selection)) selections.push(selection);
    }
  }
  return { text, attachments, selections };
}

function editableReplayDraft(message, displayNames) {
  const draft = replayDraft(message);
  if (!displayNames || !draft.selections.length) return draft;

  // Work from the recorded offsets. A typed @usr… without a mention must
  // remain ordinary text, even if that user is a member of this group.
  let text = '';
  let offset = 0;
  let caret;
  const bodyEnd = draft.text.trimEnd().length;
  const selections = draft.selections.sort((a, b) => a.start - b.start).map(selection => {
    const { target, start, end } = selection;
    const label = displayNames[parseUid(target)]?.trim();
    // Textareas normalize Windows line endings before reporting offsets.
    text += draft.text.slice(offset, start).replace(/\r\n?/g, '\n');
    // Older messages can put a trailing mention in a separate paragraph.
    // Keep the cursor on the instruction so further typing won't edit the name.
    if (end === bodyEnd && /\n[ \t]*\n[ \t]*$/.test(text)) {
      text = text.trimEnd();
      caret = text.length;
      if (text) text += ' ';
    }
    const tokenStart = text.length;
    text += structuredMentionToken({ target, label });
    offset = end;
    return { target, ...(label ? { label } : {}), start: tokenStart, end: text.length };
  });
  if (caret === undefined) text += draft.text.slice(offset).replace(/\r\n?/g, '\n');
  return { ...draft, text, selections, caret };
}

const stopResultMessages = {
  cancelled: '任务已停止。',
  completed: '该轮任务已完成。',
  failed: '该轮任务已失败。',
};

function resolveComposerStatus(status, connection, task) {
  if (status?.source === 'queue' && status.after && task && task.run_id !== status.after
    && !['running', 'waiting'].includes(task.state)) return null;
  if (status?.source !== 'stop') return status;
  if (task && (status.runId !== task.run_id || !sameUID(status.uid, task.source_uid))) return null;
  const result = status.result || task?.state;
  if (stopResultMessages[result]) {
    return { tone: result === 'failed' ? 'error' : 'info', message: stopResultMessages[result] };
  }
  if (status.interrupted && connection !== 'disconnected') {
    const canRetry = task && ['running', 'waiting'].includes(task.state)
      && !(Date.parse(task.expires_at) <= Date.now());
    return { tone: 'info', message: canRetry ? '尚未确认停止结果，可再次点击停止。' : '尚未确认停止结果。' };
  }
  return status;
}

function historyMessageID(message) {
  const id = Number(message?.seq_id || message?.id || 0);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

function oldestHistoryMessageID(messages) {
  for (const message of messages || []) {
    const id = historyMessageID(message);
    if (id > 0) return id;
  }
  return 0;
}

// Only retain reading positions for as long as the signed-in workspace.
const readingByDraftStore = new WeakMap();

function historyCacheKey(userID, topic) {
  return `${userID || 'anonymous'}:${topic}`;
}

function artifactURLsInMessage(message) {
  if (message?._streaming) return [];
  const textBlocks = Array.isArray(message?.content_blocks)
    ? message.content_blocks.filter((block) => block?.type === 'text').map((block) => block.text || '')
    : [];
  const text = [typeof message?.content === 'string' ? message.content : '', ...textBlocks].join('\n');
  return (text.match(/https?:\/\/[^\s<>"'`]+/gi) || [])
    .map((url) => url.replace(/[)\]}>.,;:!?，。；：！？]+$/g, ''))
    .filter(Boolean)
    .sort();
}

function artifactNotificationURL(value) {
  try {
    const parsed = new URL(String(value || ''));
    parsed.hash = '';
    parsed.search = '';
    parsed.pathname = parsed.pathname.replace(/\/+$/, '/') || '/';
    return parsed.toString();
  } catch {
    return '';
  }
}

function artifactPublishURLsInMessage(message) {
  const textBlocks = Array.isArray(message?.content_blocks)
    ? message.content_blocks.filter((block) => block?.type === 'text').map((block) => block.text || '')
    : [];
  const text = [typeof message?.content === 'string' ? message.content : '', ...textBlocks].join('\n');
  if (!/(发布|共享到云端|上传到云端)/u.test(text)) return [];
  return artifactURLsInMessage(message);
}

function artifactPublishCandidates(messages) {
  return (messages || []).flatMap((message, index) => {
    const messageKey = String(message?.id || message?.seq_id || message?.created_at || index);
    return artifactPublishURLsInMessage(message).map((url) => ({
      key: `${messageKey}|${artifactNotificationURL(url)}`,
      url: artifactNotificationURL(url),
    })).filter((candidate) => candidate.url);
  });
}

// Gateway applications come from a different system than the cloud-artifact
// registry the cards were built around, so they carry a different shape: no
// `kind`, no `publish_version`, no creator fields. The card only needs a URL to
// match and a title to show, so map them into the registry shape here instead of
// teaching every card consumer about a second source. `kind: 'mini_app'` is what
// the subtitle branches on to say 小应用 rather than 网页; a gateway application
// is a running service, not a static page.
//
// The agent on the card is the one the viewer opens the application under. An
// application is owned by a person, not by the bot that first published it, so
// the catalogue can return one that another of the owner's bots published. The
// open binding follows the conversation's agent (§9.4), which the caller passes
// in `conversationAgentUid`; without that, the first publisher would be used and
// the sidebar would reject its own fresh binding as a mismatch.
export function gatewayAppsAsArtifacts(apps, conversationAgentUid = 0) {
  const scopedAgentUid = Number(conversationAgentUid);
  return (Array.isArray(apps) ? apps : []).flatMap((app) => {
    const url = String(app?.url || '').trim();
    const id = String(app?.id || '').trim();
    if (!url || !id) return [];
    const appAgentUid = Number(app?.agent ?? app?.agent_uid ?? 0);
    const agentUid = Number.isSafeInteger(scopedAgentUid) && scopedAgentUid > 0
      ? scopedAgentUid
      : appAgentUid;
    const urls = (Array.isArray(app?.urls) ? app.urls : [])
      .map((value) => String(value || '').trim())
      .filter(Boolean);
    return [{
      id,
      title: String(app?.title || '').trim() || id,
      kind: 'mini_app',
      url,
      ...(urls.length > 0 ? { urls } : {}),
      ...(Number.isSafeInteger(agentUid) && agentUid > 0 ? { agent_uid: agentUid } : {}),
      // The card's share action points at this address, so it has to know
      // whether a recipient can actually open it. Only the gateway can answer:
      // `private` means the owner alone, and the copied link then works for
      // nobody else.
      ...(app?.visibility === 'private' || app?.visibility === 'public' ? { visibility: app.visibility } : {}),
      updated_at: app?.updated_at ?? null,
    }];
  });
}

// A card is rendered by matching a URL written in the message text against this
// list, and each entry carries exactly one URL. So the unit of identity here is
// the URL, not the application id: when the registry and the gateway describe the
// same application under different addresses — which is the normal case for
// anything published to both, e.g. promo-content-studio — dropping one of them
// silently removes that address's card. Keep both; deduplicate only on the
// normalized URL so an entry that both sources spell the same way is not doubled.
export function mergeArtifactSources(registryArtifacts, gatewayArtifacts) {
  const merged = [];
  const byKey = new Map();
  const registry = Array.isArray(registryArtifacts) ? registryArtifacts : [];
  const gateway = Array.isArray(gatewayArtifacts) ? gatewayArtifacts : [];
  for (const artifact of [...registry, ...gateway]) {
    const key = artifactNotificationURL(artifact?.url) || String(artifact?.id || '');
    if (!key) continue;
    const existing = byKey.get(key);
    if (existing) {
      // The two sources describe the same address from different angles. The
      // registry owns the version and creator fields, the gateway owns the
      // visibility it enforces, so a registry entry that wins the dedupe still
      // has to inherit the one field only the gateway can answer. Copy on write:
      // a card that needs no filling in keeps its identity.
      if (existing.visibility === undefined && artifact.visibility !== undefined) {
        const index = merged.indexOf(existing);
        const filled = { ...existing, visibility: artifact.visibility };
        merged[index] = filled;
        byKey.set(key, filled);
      }
      continue;
    }
    byKey.set(key, artifact);
    merged.push(artifact);
  }
  return merged;
}

function cacheHistoryPage(cache, key, entry) {
  let nextEntry = entry;
  if (entry && Array.isArray(entry.messages) && entry.messages.length > HISTORY_CACHE_MAX_MESSAGES) {
    const trimmed = entry.messages.slice(-HISTORY_CACHE_MAX_MESSAGES);
    const oldestID = oldestHistoryMessageID(trimmed);
    nextEntry = {
      ...entry,
      messages: trimmed,
      hasMore: true,
      offset: trimmed.length,
      ...(oldestID > 0 ? { nextBeforeID: oldestID } : {}),
    };
  }
  cache.delete(key);
  cache.set(key, nextEntry);
  while (cache.size > HISTORY_CACHE_MAX_TOPICS) {
    cache.delete(cache.keys().next().value);
  }
}

function cacheGroupProfile(cache, key, value) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > GROUP_PROFILE_CACHE_MAX) {
    cache.delete(cache.keys().next().value);
  }
}

function pruneConversationTasks(tasks) {
  const keys = Object.keys(tasks);
  if (keys.length <= CONVERSATION_TASKS_MAX) return tasks;
  const entries = keys.map((key) => ({
    key,
    task: tasks[key],
    active: tasks[key]?.state === 'running' || tasks[key]?.state === 'waiting',
    updatedAt: Date.parse(tasks[key]?.updated_at || '') || 0,
  }));
  entries.sort((left, right) => {
    if (left.active !== right.active) return left.active ? -1 : 1;
    return right.updatedAt - left.updatedAt;
  });
  const next = {};
  for (let i = 0; i < Math.min(entries.length, CONVERSATION_TASKS_MAX); i += 1) {
    next[entries[i].key] = entries[i].task;
  }
  return next;
}

const DISABLED_ARTIFACT_V2_STATE = Object.freeze({ enabled: false, appDomain: '', apps: [] });
const artifactV2ProbeCache = new Map();
const artifactV2ProbeInflight = new Map();

export function resetArtifactV2ProbeCache() {
  artifactV2ProbeCache.clear();
  artifactV2ProbeInflight.clear();
}

function probeArtifactV2ForSession(uid, authRevision) {
  const key = `${uid}:${authRevision}`;
  if (artifactV2ProbeCache.has(key)) {
    return Promise.resolve(artifactV2ProbeCache.get(key));
  }
  if (artifactV2ProbeInflight.has(key)) {
    return artifactV2ProbeInflight.get(key);
  }
  const promise = Promise.resolve(api.listArtifactV2Apps())
    .then((result) => {
      const next = result && Array.isArray(result.apps)
        ? {
          enabled: true,
          appDomain: String(result.app_domain || '').trim(),
          apps: result.apps,
        }
        : DISABLED_ARTIFACT_V2_STATE;
      artifactV2ProbeCache.set(key, next);
      return next;
    })
    .catch(() => {
      // 404 / unconfigured backend keeps Artifact V2 hidden with zero UI noise
      // and avoids repeating probes across MessagesView remounts in the same session.
      artifactV2ProbeCache.set(key, DISABLED_ARTIFACT_V2_STATE);
      return DISABLED_ARTIFACT_V2_STATE;
    })
    .finally(() => {
      artifactV2ProbeInflight.delete(key);
    });
  artifactV2ProbeInflight.set(key, promise);
  return promise;
}

const TideResults = React.lazy(() => import('../widgets/tide-results'));

export default function MessagesView({
  tide = false,
  topBar = null,
  renderTopBar,
  wikiMemoryEnabled = false,
  topic,
  topicName,
  user,
  isGroup,
  groupId,
  topicAvatarUrl,
  onResolveAgentTopic,
  onActivateTopic,
  takeInitialAgentReply,
  onAgentModelChange,
  onActiveAgentChange,
  onDeviceGroupLoaded,
  cloudArtifactsRequest,
  onCloudArtifactsRequestConsumed,
  messageLocationRequest,
  onBackToSearch,
  composerDraftStore,
  composerQueueStore,
  modelInfo = null,
}) {
  const feedback = useFeedback();
  const fromPersonalHome = messageLocationRequest?.origin === 'personal-home';
  const messageLocationClass = fromPersonalHome ? 'cc-message-workbench-hit' : 'cc-message-search-hit';
  const conversationFork = useConversationFork({ topic, userId: user.uid, onActivateTopic });
  // The right-hand application panel belongs to the conversation that opened
  // it. Its state is kept per topic, so switching conversations neither closes
  // the panel nor hands one conversation's application to another; the last few
  // conversations are also written to storage so a reload brings the panel back.
  const artifactPanelStoreRef = useRef(null);
  if (artifactPanelStoreRef.current === null) {
    let storage = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    artifactPanelStoreRef.current = loadArtifactPanelStore(storage, user.uid);
  }
  const initialArtifactPanelRef = useRef(null);
  if (initialArtifactPanelRef.current === null) {
    initialArtifactPanelRef.current = readArtifactPanel(artifactPanelStoreRef.current, topic);
  }
  const [artifactPanelVersion, setArtifactPanelVersion] = useState(0);
  const { requestDetach, dialog: detachDialog } = useDetachSessionConfirm();
  // The panel's live values, readable from callbacks and effects that must not
  // depend on them (a topic switch has to save the values as they were, not as
  // the next render will produce them).
  const activeArtifactPanelRef = useRef(initialArtifactPanelRef.current);
  // Which conversation the live mirror above describes. Without this, writing
  // one conversation's record would move the mirror, and the next switch would
  // then save that state under the conversation that is leaving.
  const artifactPanelMirrorTopicRef = useRef(topic);
  // The applications this Agent publishes, refreshed on every render. A ref
  // rather than state so the composer can consult the catalogue the instant the
  // user sends, without re-registering its handler.
  const knownArtifactsRef = useRef([]);
  const previousPanelTopicRef = useRef(topic);
  const persistArtifactPanels = useCallback((store) => {
    let storage = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    saveArtifactPanelStore(storage, user.uid, store);
  }, [user.uid]);
  const writeArtifactPanelEntry = useCallback((topicId, entry, { silent = false } = {}) => {
    const key = String(topicId || '');
    if (!key) return;
    artifactPanelStoreRef.current = rememberArtifactPanel(artifactPanelStoreRef.current, key, entry);
    // The live mirror only ever describes the conversation on screen. Writing
    // another conversation's record (an application opening in the background,
    // a request addressed elsewhere) must not replace it, or the next switch
    // would save that other state into whichever conversation is leaving.
    if (key === String(artifactPanelMirrorTopicRef.current || '')) {
      activeArtifactPanelRef.current = readArtifactPanel(artifactPanelStoreRef.current, key);
    }
    persistArtifactPanels(artifactPanelStoreRef.current);
    // `silent` records a fact that is already true on screen — the panel just
    // opened this very application. Re-rendering for it would rebuild the panel
    // mid-handshake and drop the frame's session.
    if (!silent) setArtifactPanelVersion((current) => current + 1);
  }, [persistArtifactPanels]);
  const forgetArtifactPanelEntry = useCallback((topicId) => {
    const key = String(topicId || '');
    if (!key) return;
    artifactPanelStoreRef.current = forgetArtifactPanel(artifactPanelStoreRef.current, key);
    // Forget the live mirror too, otherwise saving it back on the next topic
    // switch would resurrect the panel the user just closed.
    if (key === String(artifactPanelMirrorTopicRef.current || '')) {
      activeArtifactPanelRef.current = emptyArtifactPanelEntry();
    }
    persistArtifactPanels(artifactPanelStoreRef.current);
    setArtifactPanelVersion((current) => current + 1);
  }, [persistArtifactPanels]);

  const [input, setInput] = useState('');
  const [messages, setMessages] = useState([]);
  const [messagesTopic, setMessagesTopic] = useState(topic);
  const liveTrimBlockedRef = useRef(false);
  const olderHistoryPinnedRef = useRef(false);
  useEffect(() => {
    if (
      messages.length <= LIVE_MESSAGES_MAX
      || !stickToBottomRef.current
      || liveTrimBlockedRef.current
      || loadingOlderRef.current
    ) {
      return;
    }
    const trimmed = messages.slice(-LIVE_MESSAGES_TRIM_TARGET);
    const oldestID = oldestHistoryMessageID(trimmed);
    if (oldestID > 0) {
      historyBeforeIDRef.current = oldestID;
      historyOffsetRef.current = trimmed.length;
      if (!hasMoreHistoryRef.current) {
        hasMoreHistoryRef.current = true;
        setHasMoreHistory(true);
      }
    }
    setMessages(trimmed);
  }, [messages, topic]);
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    let idleTimer = null;
    const clearIdleTimer = () => {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
        idleTimer = null;
      }
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearIdleTimer();
        idleTimer = window.setTimeout(() => {
          idleTimer = null;
          if (!document.hidden) return;
          clearMarkdownRenderCache();
          const activeCacheKey = historyCacheKey(user.uid, activeTopicRef.current);
          for (const key of Array.from(historyCacheRef.current.keys())) {
            if (key !== activeCacheKey) historyCacheRef.current.delete(key);
          }
          for (const key of Array.from(questionIndexCacheRef.current.keys())) {
            if (key !== activeCacheKey) questionIndexCacheRef.current.delete(key);
          }
          const activeGroupKey = groupId ? String(groupId) : '';
          for (const key of Array.from(groupProfileCacheRef.current.keys())) {
            if (key !== activeGroupKey) groupProfileCacheRef.current.delete(key);
          }
        }, IDLE_MEMORY_RECLAIM_MS);
      } else {
        clearIdleTimer();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearIdleTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [groupId, user.uid]);
  // Event handlers handed to every timeline row read the committed history
  // through this ref. Depending on `messages` directly gave them a new identity
  // on every streamed chunk, which defeated ChatMessage memoization.
  const latestMessagesRef = useRef(messages);
  useLayoutEffect(() => {
    latestMessagesRef.current = messages;
  }, [messages]);
  const [pendingAttachments, setPendingAttachments] = useState([]);
  const [isDragActive, setIsDragActive] = useState(false);
  const [typingPeerUid, setTypingPeerUid] = useState(null);
  const peerTyping = typingPeerUid !== null;
  const [runtimePlan, setRuntimePlan] = useState(null);
  const [members, setMembers] = useState([]);
  const [groupInfo, setGroupInfo] = useState(null);
  const [peerProfile, setPeerProfile] = useState(null);
  const [showMentionPicker, setShowMentionPicker] = useState(false);
  const [mentionFilter, setMentionFilter] = useState('');
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [commandActiveIndex, setCommandActiveIndex] = useState(0);
  const [replyTo, setReplyTo] = useState(null);
  const [previewFile, setPreviewFile] = useState(null);
  // Keep only the attachment coordinates, never launch URLs, modal state or
  // annotation requests. Reopen only if the original message is still loaded.
  const previewBookmarks = useRef(new Map());
  useLayoutEffect(() => {
    if (!topic || messagesTopic !== topic) return;
    const source = previewFile?.annotation_source;
    const bookmarks = previewBookmarks.current;
    bookmarks.delete(topic);
    if (source?.topic_id !== topic || previewFile.artifact_agent_uid) return;
    bookmarks.set(topic, { messageId: source.message_id, index: source.attachment_index });
    if (bookmarks.size > 30) bookmarks.delete(bookmarks.keys().next().value);
  }, [messagesTopic, topic, previewFile]);
  const [fileAnnotationDraftSummary, setFileAnnotationDraftSummary] = useState(null);
  const fileAnnotationDraftSummaryRef = useRef(null);
  const fileAnnotationLeaveRef = useRef(null);
  const previewResolveTokenRef = useRef(0);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [previewContextOpen, setPreviewContextOpen] = useState(false);
  const [previewComposerMinimized, setPreviewComposerMinimized] = useState(false);
  const [previewComposerActive, setPreviewComposerActive] = useState(false);
  const [dockTipAvailable, dismissDockTip] = useFirstUseTip('app-dock', user?.uid);
  const [dockGuideTarget, setDockGuideTarget] = useState(null);
  const [previewContextPlacement, setPreviewContextPlacement] = useState('above');
  const [previewDockPoint, setPreviewDockPoint] = useState(null);
  const [previewDockPlacement, setPreviewDockPlacement] = useState(DEFAULT_PREVIEW_DOCK_PLACEMENT);
  const dockX = typeof previewDockPlacement.x === 'number' ? 'free' : previewDockPlacement.x;
  const dockY = typeof previewDockPlacement.y === 'number' ? 'free' : previewDockPlacement.y;
  const [previewDockDragging, setPreviewDockDragging] = useState(false);
  const previewContextId = useId();
  const previewContextCloseRef = useRef(null);
  const previewScrollBeforeExpandRef = useRef(null);
  const previewWasExpandedRef = useRef(false);
  const previewDockDragRef = useRef(null);
  const previewDockSuppressClickRef = useRef(0);
  const previewDockSnapRef = useRef(null);
  const previewDockAnimationRef = useRef(null);
  const [previewImageId, setPreviewImageId] = useState('');
  const [previewGroups, setPreviewGroups] = useState(null);
  const [olderGalleryItems, setOlderGalleryItems] = useState([]);
  const [galleryHasMore, setGalleryHasMore] = useState(false);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [galleryStatus, setGalleryStatus] = useState('');
  const [cloudArtifactsAgentUID, setCloudArtifactsAgentUID] = useState(() => initialArtifactPanelRef.current.agentUid);
  // Gateway annotation drafts are stored per topic × agent × app in session
  // storage (see utils/gateway-annotation-drafts.js) and mirrored into state
  // for the composer bar. The context outlives the artifact sidebar, so an
  // annotation captured in the panel is still visible in the composer after
  // the viewer is closed.
  const [gatewayAnnotationContext, setGatewayAnnotationContext] = useState(null);
  const [gatewayAnnotationDrafts, setGatewayAnnotationDrafts] = useState([]);
  const [gatewayAnnotationBinding, setGatewayAnnotationBinding] = useState(null);
  const [gatewayAnnotationReady, setGatewayAnnotationReady] = useState(null);
  const [gatewayAnnotationMode, setGatewayAnnotationMode] = useState('off');
  const [gatewayAnnotationCapture, setGatewayAnnotationCapture] = useState(null);
  const [gatewayAnnotationDraftPage, setGatewayAnnotationDraftPage] = useState(null);
  const [gatewayAnnotationCapabilityNote, setGatewayAnnotationCapabilityNote] = useState('');
  const [composerAnnotationBar, setComposerAnnotationBar] = useState(null);
  const gatewayAnnotationPageChangedRef = useRef(false);
  const gatewaySidebarOpenSampler = useRef(null);
  const artifactV2SidebarSampler = useRef(null);
  const [artifactV2State, setArtifactV2State] = useState(DISABLED_ARTIFACT_V2_STATE);
  const [activeArtifactV2App, setActiveArtifactV2App] = useState(null);
  useEffect(() => {
    const uid = Number(user?.uid || 0);
    if (!uid || user?.artifact_v2_enabled !== true || typeof api.listArtifactV2Apps !== 'function') {
      setArtifactV2State((current) => (current.enabled ? DISABLED_ARTIFACT_V2_STATE : current));
      return undefined;
    }
    let cancelled = false;
    probeArtifactV2ForSession(uid, getAuthRevision()).then((next) => {
      if (cancelled) return;
      setArtifactV2State(next);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.uid, user?.artifact_v2_enabled]);
  const gatewayAnnotationBindingRef = useRef(null);
  const pendingGatewayAnnotationStartRef = useRef(null);
  const gatewayAnnotationContextRef = useRef(null);
  const gatewayAnnotationDraftsRef = useRef([]);
  const gatewayAnnotationPageRef = useRef(null);
  const gatewayAnnotationRecoveryRef = useRef(new Map());
  const gatewayAnnotationClientIDsRef = useRef(new Map());
  const inlineAnnotationCaptureRef = useRef(null);
  const inlineAnnotationInFlightRef = useRef(new Set());
  // Parent mount/auth capability map, never serialized by the draft store.
  const gatewayAnnotationDraftCapabilitiesRef = useRef(new Map());
  const gatewayAnnotationClosedOpensRef = useRef(new Set());
  const gatewayAnnotationWatchedSignalsRef = useRef(new WeakSet());
  const detachAnnotationOpen = (openRef) => {
    if (!openRef) return;
    sidebarAnnotations.forget(openRef);
    gatewayAnnotationClosedOpensRef.current.add(openRef);
    while (gatewayAnnotationClosedOpensRef.current.size > GATEWAY_CLOSED_OPENS_MAX) {
      gatewayAnnotationClosedOpensRef.current.delete(gatewayAnnotationClosedOpensRef.current.values().next().value);
    }
    for (const entries of gatewayAnnotationDraftCapabilitiesRef.current.values()) {
      for (const [key, binding] of entries) {
        if (binding.open_ref === openRef) entries.delete(key);
      }
    }
  };
  const readBoundAnnotationDrafts = (...args) => readGatewayAnnotationDrafts(
    ...args, undefined, gatewayAnnotationDraftCapabilitiesRef.current,
  );
  const writeBoundAnnotationDrafts = (uid, topicID, agent, app, rows, storage, options = {}) => (
    writeGatewayAnnotationDrafts(uid, topicID, agent, app,
      rows.map(row => {
        if (!gatewayAnnotationClosedOpensRef.current.has(row.open_binding?.open_ref)) return row;
        const { open_binding, ...evidence } = row;
        return evidence;
      }), storage, { ...options, capabilities: gatewayAnnotationDraftCapabilitiesRef.current })
  );
  // Monotonic binding generation: only the latest frame load may flip the
  // ready-timeout UI, so an overwritten handshake timer can never fire into
  // the newer binding.
  const gatewayAnnotationBindingGenerationRef = useRef(0);
  const gatewayAnnotationMountedRef = useRef(true);
  useEffect(() => {
    gatewayAnnotationMountedRef.current = true;
    return () => {
      gatewayAnnotationMountedRef.current = false;
      gatewayAnnotationDraftCapabilitiesRef.current.clear();
      gatewayAnnotationClosedOpensRef.current.clear();
    };
  }, []);
  // A send must own its annotation inputs: cloned at the first synchronous
  // step of handleSend (before any await), then re-checked against the auth
  // session after every await boundary. Later ref values (a topic switch, a
  // logout, a relogin) can never leak into an older request.
  const freezeGatewayAnnotationSendSnapshot = useCallback(() => ({
    authRevision: getAuthRevision(),
    token: getToken(),
    pageChanged: gatewayAnnotationPageChangedRef.current,
    binding: gatewayAnnotationBindingRef.current,
    context: gatewayAnnotationContextRef.current
      ? { ...gatewayAnnotationContextRef.current,
        openBinding: gatewayAnnotationContextRef.current.openBinding
          ? { ...gatewayAnnotationContextRef.current.openBinding } : null }
      : null,
    drafts: JSON.parse(JSON.stringify(gatewayAnnotationDraftsRef.current || [])),
    page: gatewayAnnotationPageRef.current
      ? { ...gatewayAnnotationPageRef.current }
      : null,
  }), []);
  const annotationSessionStillValid = (snapshot) => Boolean(
    snapshot
    && gatewayAnnotationMountedRef.current
    && getAuthRevision() === snapshot.authRevision
    && getToken() === snapshot.token,
  );
  // Handshake retry schedule, in ms after the first connect.
  //
  // A frame document installs its message listener asynchronously, so a
  // connect that arrives too early is dropped with no error anywhere.
  // Re-posting the same handshake is cheap and idempotent; giving up after a
  // single attempt is what made the channel look intermittent.
  const GATEWAY_ANNOTATION_HANDSHAKE_STEPS = [400, 1200, 2500, 4000];
  const clearGatewayAnnotationReadyTimer = () => {
    if (gatewayAnnotationReadyTimerRef.current) {
      window.clearTimeout(gatewayAnnotationReadyTimerRef.current);
      gatewayAnnotationReadyTimerRef.current = 0;
    }
  };
  const gatewayAnnotationHostRef = useRef(null);
  const gatewayWebMcpHostRef = useRef(null);
  const artifactV2UiBridgeHostRef = useRef(null);
  const [artifactV2UiBridgeHost, setArtifactV2UiBridgeHost] = useState(null);
  const gatewayAnnotationPanelStateRef = useRef(null);
  const gatewayAnnotationReadyTimerRef = useRef(0);
  const [cloudArtifactsListOpen, setCloudArtifactsListOpen] = useState(() => initialArtifactPanelRef.current.open);
  const [cloudArtifactsReturnOpen, setCloudArtifactsReturnOpen] = useState(() => initialArtifactPanelRef.current.returnOpen);
  const [cloudArtifactsTab, setCloudArtifactsTab] = useState(() => initialArtifactPanelRef.current.tab);
  const [cloudArtifactsInitialApp, setCloudArtifactsInitialApp] = useState(() => initialArtifactPanelRef.current.app);
  // A message can carry a request to open one of the conversation Agent's
  // applications. It is parked here and acted on by an effect that knows which
  // Agent this conversation belongs to; the key set stops a message that is
  // replayed (or fanned out twice) from opening the panel twice.
  const [pendingAppOpenMessage, setPendingAppOpenMessage] = useState(null);
  const appOpenHandledKeysRef = useRef(new Set());
  const appOpenInFlightRef = useRef(new Map());
  // An Agent that cannot emit the structured open command still answers with a
  // card for the application it is talking about. That card is the request: the
  // user asked for an application and the reply points at exactly one. Parking
  // it here lets one effect decide, so a replayed message opens the panel once.
  const appCardHandledKeysRef = useRef(new Set());
  // The application the user actually asked for, in the current conversation.
  // A reply that happens to name an application must not open one on its own;
  // it may only confirm a request the user already made.
  const requestedApplicationRef = useRef('');
  // One open at a time, and only after the send settles.
  const mentionOpenTimerRef = useRef(null);
  const mentionOpenInFlightRef = useRef(false);
  const [artifactRegistryState, setArtifactRegistryState] = useState({ agentUID: 0, artifacts: [] });
  const [artifactRegistryRefreshEpoch, setArtifactRegistryRefreshEpoch] = useState(0);
  const [artifactRegistryRevision, setArtifactRegistryRevision] = useState(0);
  const [pendingArtifactRefresh, setPendingArtifactRefresh] = useState(null);
  const [verifiedArtifactRefresh, setVerifiedArtifactRefresh] = useState(null);
  const [previewWidth, setPreviewWidth] = useState(() => loadPreviewWidth());
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [newerHistoryCursor, setNewerHistoryCursor] = useState(0);
  const historyHasNewer = newerHistoryCursor > 0;
  const [newerHistoryNotice, setNewerHistoryNotice] = useState('');
  const [historySourceNotice, setHistorySourceNotice] = useState('');
  const historyAroundRef = useRef(0);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const { anchors: readingAnchors, tables, wideTables } = useMemo(() => {
    const existing = readingByDraftStore.get(composerDraftStore);
    if (existing) return existing;
    const positions = { anchors: new Map(), tables: new Map(), wideTables: new Set() };
    if (composerDraftStore) readingByDraftStore.set(composerDraftStore, positions);
    return positions;
  }, [composerDraftStore]);
  const tableReading = useMemo(() => ({
    positions: tables, wideTables, key: historyCacheKey(user.uid, messagesTopic),
  }), [tables, wideTables, user.uid, messagesTopic]);
  // Paint the newest rows of a cached conversation first. A saved reading
  // position or an explicit jump needs its anchor in the very first render.
  const deferredTopic = React.useDeferredValue(messagesTopic);
  const [openingRows, setOpeningRows] = useState(INITIAL_HISTORY_ROWS);
  const openingAtBottom = deferredTopic !== messagesTopic && messagesTopic === topic
    && messages.length > 24 && !messageLocationRequest && !readingAnchors.has(historyCacheKey(user.uid, topic));
  const restoringReading = useRef(null);
  const readingSnapshot = useRef(null);
  const readingFrame = useRef(null);
  const cancelReadingFrame = useCallback(() => {
    if (readingFrame.current != null) cancelAnimationFrame(readingFrame.current);
    readingFrame.current = null;
  }, []);
  const waitingTurn = useRef(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState(0);
  const [refreshingHistory, setRefreshingHistory] = useState(false);
  const failedHistoryRef = useRef(null);
  const [historyError, setHistoryError] = useState('');
  const [olderHistoryError, setOlderHistoryError] = useState('');
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [autoHistoryLimitReached, setAutoHistoryLimitReached] = useState(false);
  const [isStopRequested, setIsStopRequested] = useState(false);
  const stopRequestRef = useRef(null);
  useEffect(() => () => {
    stopRequestRef.current?.abort();
    stopRequestRef.current = null;
  }, [topic]);
  const [liveWorkingKey, setLiveWorkingKey] = useState('');
  const [composerStatus, setAttachmentStatus] = useState(null);
  const [phoneUploadDialogOpen, setPhoneUploadDialogOpen] = useState(false);
  const [phoneUploadSession, setPhoneUploadSession] = useState(null);
  const [phoneUploadError, setPhoneUploadError] = useState('');
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [availableAgents, setAvailableAgents] = useState([]);
  const [cloudWorkers, setCloudWorkers] = useState([]);
  const [cloudWorkerUpdateVisible, setCloudWorkerUpdateVisible] = useState(false);
  const sendingTopics = useRef(new Set());
  const [, redrawSendState] = useState(0);
  const isSendingMessage = sendingTopics.current.has(topic);
  const setIsSendingMessage = useCallback(sending => {
    if (sending) sendingTopics.current.add(topic);
    else sendingTopics.current.delete(topic);
    redrawSendState(value => value + 1);
  }, [topic]);
  const deliveries = useRef(new Map());
  const [awaitingAgentUid, setAwaitingAgentUid] = useState(0);
  const firstTurnMotionRef = useRef(null);
  const [firstResponder, setFirstResponder] = useState(null);
  const [localQueueStore] = useState(createComposerQueueStore);
  const queueStore = composerQueueStore || localQueueStore;
  const readQueue = useCallback(() => queueStore.read(topic), [queueStore, topic]);
  const composerQueue = useSyncExternalStore(queueStore.subscribe, readQueue);
  const failedSends = useSyncExternalStore(queueStore.subscribe, queueStore.failures);
  const failedSend = failedSends.find(row => row.topic === topic);
  const hasQueuedMessages = composerQueue.items.length > 0;
  const sendingQueuedMessage = composerQueue.items.some(item => item.status === 'sending');
  const [activeQuestionKey, setActiveQuestionKey] = useState('');
  const [questionIndexItems, setQuestionIndexItems] = useState([]);
  const [questionIndexLoading, setQuestionIndexLoading] = useState(false);
  const [questionIndexHasMore, setQuestionIndexHasMore] = useState(false);
  const [questionIndexLimitReached, setQuestionIndexLimitReached] = useState(false);
  const showThinking = useShowThinkingPreference();
  const liquidConversation = useLiquidConversation();
  const [conversationConnection, setConversationConnection] = useState(() => isWSConnected() ? 'connected' : 'disconnected');
  const connectionRevision = useRef(0);
  const [conversationActivity, setConversationActivity] = useState({});
  const [conversationStops, setConversationStops] = useState([]);
  const [conversationTasks, setConversationTasks] = useState({});
  const conversationTaskBindingsRef = useRef({ topic, bindings: new Map(), owners: new Map() });
  const [conversationTaskRevision, setConversationTaskRevision] = useState(0);
  // Expiry does not generate a server event. Render again at the next active
  // receipt's deadline, including when no further messages arrive.
  useEffect(() => {
    const now = Date.now();
    const expiries = Object.values(conversationTasks)
      .filter(task => task.topic_id === topic && ['running', 'waiting'].includes(task.state))
      .map(task => Date.parse(task.expires_at))
      .filter(expiry => Number.isFinite(expiry) && expiry > now);
    if (!expiries.length) return undefined;
    const timer = setTimeout(() => setConversationTaskRevision(revision => revision + 1),
      Math.min(Math.min(...expiries) - now, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [conversationTasks, conversationTaskRevision, topic]);
  const [conversationNotice, setConversationNotice] = useState('');
  // Pending "send these edited documents along?" question. Holds the names plus the promise
  // resolver, so the send path can await a real answer without branching into callbacks.
  const [attachApproval, setAttachApproval] = useState(null);
  // Refresh once per socket open or receipt expiry, not again when replay finishes.
  useEffect(() => {
    if (!topic) return undefined;
    let cancelled = false;
    Promise.resolve().then(() => api.getConversations()).then(result => {
      if (cancelled) return;
      const summary = result?.conversations?.find(item => (item.id || item.topic_id) === topic);
      if (summary?.task_status) setConversationTasks(current => pruneConversationTasks(mergeConversationTaskStatus(current, summary.task_status, topic)));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [topic, conversationTaskRevision]);
  const conversationActivityTimers = useRef(new Map());
  const markConversationActivity = useCallback((uid, runId = '') => {
    const key = `${parseUid(uid)}${runId ? `:${runId}` : ''}`;
    // Called for every streamed delta: keep the state object when the key is
    // already active so the call does not schedule a render of its own.
    setConversationActivity(current => (current[key] === true ? current : { ...current, [key]: true }));
    clearTimeout(conversationActivityTimers.current.get(key));
    conversationActivityTimers.current.set(key, setTimeout(() => {
      setConversationActivity((current) => {
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
      conversationActivityTimers.current.delete(key);
    }, CONVERSATION_ACTIVITY_TIMEOUT));
  }, []);
  useEffect(() => () => {
    conversationActivityTimers.current.forEach(clearTimeout);
    conversationActivityTimers.current.clear();
  }, [topic]);
  const [conversationShareMode, setConversationShareMode] = useState(false);
  liveTrimBlockedRef.current = Boolean(
    conversationShareMode
    || highlightedMessageId > 0
    || (messageLocationRequest?.topicId === topic && Number(messageLocationRequest?.messageId) > 0)
    || olderHistoryPinnedRef.current,
  );
  const [conversationShareSelectedKeys, setConversationShareSelectedKeys] = useState([]);
  const [conversationSharePreviewOpen, setConversationSharePreviewOpen] = useState(false);
  const [conversationShareImages, setConversationShareImages] = useState([]);
  const [conversationSharePreviewPage, setConversationSharePreviewPage] = useState(0);
  const [conversationShareGenerating, setConversationShareGenerating] = useState(false);
  const [conversationShareDownloading, setConversationShareDownloading] = useState(false);
  const [conversationShareError, setConversationShareError] = useState('');
  const [conversationShareManualSaveAvailable, setConversationShareManualSaveAvailable] = useState(false);
  const conversationSharePreviewImage = conversationShareImages[conversationSharePreviewPage] || null;
  // Every message row receives the gallery, so keep its identity while the
  // images it lists are unchanged (for example while a text reply streams).
  const imageGalleryRef = useRef([]);
  const imageGallery = useMemo(() => {
    const next = Array.from(new Map([...olderGalleryItems, ...imageGalleryItems(messages, topic)]
      .map((item) => [item.id, item])).values());
    return sameImageGalleryItems(imageGalleryRef.current, next) ? imageGalleryRef.current : next;
  }, [messages, olderGalleryItems, topic]);
  useLayoutEffect(() => {
    imageGalleryRef.current = imageGallery;
  }, [imageGallery]);
  const sidePanelOpen = Boolean(previewFile || cloudArtifactsListOpen);
  const [wikiMemoryTopic, setWikiMemoryTopic] = useState('');
  const [wikiInjection, setWikiInjection] = useState(null);
  const injectionTrigger = useRef(null);
  const injectionOpen = wikiMemoryEnabled && wikiInjection?.open && wikiInjection.topic === topic && wikiInjection.viewer === user.uid;
  const wikiMemoryOpen = wikiMemoryEnabled && Boolean(topic) && (wikiMemoryTopic === topic || injectionOpen);
  useEffect(() => {
    setWikiMemoryTopic('');
    setWikiInjection(null);
  }, [topic, user.uid]);
  useEffect(() => {
    const clearWiki = () => {
      setWikiMemoryTopic('');
      setWikiInjection(null);
    };
    window.addEventListener('cc:auth-changed', clearWiki);
    return () => window.removeEventListener('cc:auth-changed', clearWiki);
  }, []);
  useEffect(() => {
    setWikiMemoryTopic('');
    setWikiInjection(null);
  }, [previewFile, cloudArtifactsListOpen]);
  const closeInjection = () => {
    setWikiInjection(current => current && { ...current, open: false });
    injectionTrigger.current?.focus({ preventScroll: true });
  };
  // What this conversation's panel shows comes from that conversation's own
  // record, never from the panel state of whichever conversation was on screen a
  // moment ago.
  //
  // The visible state (which tab, which application, whether it is open) used to
  // be shared globals. Opening application 1 in conversation 1 left those globals
  // holding application 1; switching to conversation 2 then rendered its panel
  // from them and showed application 1 there as well — exactly the report
  // "conversation 2 shows application 1". A record per conversation removes the
  // possibility instead of trying to keep two copies in sync.
  //
  // A pending request can open a new panel immediately. Keep an existing
  // panel on its own tab until the replacement has been approved.
  const pendingPanelRequest = Boolean(cloudArtifactsRequest?.requestId)
    && (!cloudArtifactsRequest.topicId || cloudArtifactsRequest.topicId === topic);
  const ownPanelRecord = readArtifactPanel(artifactPanelStoreRef.current, topic);
  // A file preview takes the panel's place; the record still remembers which
  // application was open so it comes back when the preview is dismissed. A
  // request that is opening this panel counts as open from the first render,
  // before its record has been written.
  const activePanelOpen = !previewFile
    && (cloudArtifactsListOpen || Boolean(ownPanelRecord.open) || pendingPanelRequest);
  const activePanelTab = ownPanelRecord.open
    ? ownPanelRecord.tab
    : cloudArtifactsTab;
  // Navigation records intentionally exclude commands. Merge only the live
  // request for this exact conversation/application; never write it to the store.
  const activePanelApp = useMemo(() => {
    const app = ownPanelRecord.open
      ? ownPanelRecord.app
      : cloudArtifactsInitialApp;
    const request = cloudArtifactsInitialApp?.handoff;
    return request?.topic_id === topic
      && String(app?.id) === String(cloudArtifactsInitialApp?.id)
      && app?.url === cloudArtifactsInitialApp?.url
      ? { ...app, handoff: request }
      : app;
  }, [ownPanelRecord.open, ownPanelRecord.app?.id,
    ownPanelRecord.app?.url, cloudArtifactsInitialApp, topic]);
  // Panels of other conversations stay mounted while the user works elsewhere:
  // an application's own process only survives if its iframe is never torn down.
  //
  // The conversation on screen is added even when its record has not been
  // written yet: a panel request is still being consumed at that point, so the
  // store does not know this conversation has a panel open. Without the
  // fallback the request rendered nothing at all — the panel never appeared, and
  // every follow-up step (list, application, annotation) silently did nothing.
  const mountedArtifactPanelTopics = useMemo(() => {
    const mounted = mountedArtifactTopics(artifactPanelStoreRef.current, topic);
    if (!topic || mounted.includes(topic)) return mounted;
    const current = readArtifactPanel(artifactPanelStoreRef.current, topic);
    return current.open || pendingPanelRequest ? [topic, ...mounted] : mounted;
  }, [artifactPanelVersion, pendingPanelRequest, topic]);
  // Identities must stay stable across unrelated re-renders: the panel re-opens
  // an application whenever its initialApp object changes, so recreating these
  // objects every render would relaunch the iframe in a loop.
  const artifactPanelEntries = useMemo(() => {
    const entries = {};
    for (const panelTopic of mountedArtifactPanelTopics) {
      entries[panelTopic] = readArtifactPanel(artifactPanelStoreRef.current, panelTopic);
    }
    return entries;
  }, [mountedArtifactPanelTopics, artifactPanelVersion]);
  // A stable rendering order, independent of which conversation is on screen.
  //
  // `mountedArtifactPanelTopics` ranks the active conversation first because that
  // is how slots are handed out under the ceiling. Rendering in that order made
  // the sibling panels swap places on every switch, and re-ordering an iframe in
  // the DOM reloads it — which is one of the ways a running application lost its
  // work. Sorting by topic id keeps each frame in the same position forever.
  const artifactPanelRenderOrder = useMemo(
    () => [...mountedArtifactPanelTopics].sort(),
    [mountedArtifactPanelTopics],
  );
  const previewImageTriggerRef = useRef(null);
  const chatColumnRef = useRef(null);
  const lastTypingSent = useRef(0);
  const peerTypingTimer = useRef(null);
  const liveWorkingTimer = useRef(null);
  const timelineRef = useRef(null);
  const pendingQuestionJumpRef = useRef('');
  const questionJumpReleaseTimerRef = useRef(null);
  const visibleQuestionAnchorsRef = useRef(new Map());
  const messageHighlightTimerRef = useRef(null);
  const clearReplyHighlight = useRef(null);
  const previousScrollRef = useRef(null);
  const pendingOlderHistoryAnchorRef = useRef(null);
  const stickToBottomRef = useRef(true);
  const readingStepsId = useRef(null);
  const lastTimelineScrollTopRef = useRef(0);
  const textareaRef = useRef(null);
  const mentionRangeRef = useRef(null);
  const dragDepthRef = useRef(0);
  const runtimePlanRef = useRef(null);
  const runtimePlanClearTimer = useRef(null);
  const activeArtifactFrameRef = useRef(null);
  const activeArtifactFocusRef = useRef(null);
  const activeArtifactSnapshotRef = useRef(null);
  const artifactTaskHostRef = useRef(null);
  const artifactRuntimeHostRef = useRef(null);
  const artifactTaskFeedbackRef = useRef(feedback);
  const artifactPreviewCoordinatorRef = useRef(null);
  const artifactViewerHandoffRef = useRef(null);
  const historyOffsetRef = useRef(0);
  const historyBeforeIDRef = useRef(0);
  const historyRequestRef = useRef(0);
  const historyLoadingRef = useRef(false);
  const historyAbortControllerRef = useRef(null);
  const olderHistoryAbortControllerRef = useRef(null);
  const newerHistoryAbortControllerRef = useRef(null);
  const newerAutoFillCountRef = useRef(0);
  const galleryAbortControllerRef = useRef(null);
  const galleryCursorRef = useRef({ offset: 0, beforeId: 0, hasMore: false });
  const autoHistoryPageCountRef = useRef(0);
  const groupMembersRequestRef = useRef(0);
  const peerProfileRequestRef = useRef(0);
  const artifactRegistryRequestRef = useRef(0);
  const activeArtifactAgentUIDRef = useRef(0);
  const artifactShareNotificationRef = useRef({
    topic: '',
    initialized: false,
    observed: new Set(),
    pending: new Map(),
  });
  const historyCacheRef = useRef(new Map());
  const committedTimelineGroupsRef = useRef({ topic: '', groups: [] });
  const groupProfileCacheRef = useRef(new Map());
  const hasMoreHistoryRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const activeTopicRef = useRef(topic);
  const artifactTopicRef = useRef(topic);
  const artifactTopicGenerationRef = useRef(0);
  const questionIndexCacheRef = useRef(new Map());
  const questionIndexRequestRef = useRef(0);
  const questionIndexLoadingRef = useRef(false);
  const questionIndexAbortControllerRef = useRef(null);
  const questionJumpAbortControllerRef = useRef(null);
  const normalDraftStore = useRef(null);
  // Edit-resend uses a separate memory-backed store. The active conversation's
  // normal draft remains durable even through a reload or cancelled edit.
  const [editStores, setEditStores] = useState(() => new Map());
  const editStore = editStores.get(topic);
  const composerDraftStoreRef = editStore || normalDraftStore;
  const recoveryStore = editStore?.recovery || queueStore;
  const readRecovery = useCallback(() => recoveryStore.readRecovery(topic), [recoveryStore, topic]);
  const recovery = useSyncExternalStore(recoveryStore.subscribe, readRecovery);
  const isUploadingAttachment = Boolean(recovery.upload);
  const closeDraftSuggestions = useCallback(() => {
    setShowMentionPicker(false);
    mentionRangeRef.current = null;
    setShowCommandPalette(false);
  }, []);
  const closeEdit = useCallback(() => {
    setEditStores(current => {
      if (!current.has(topic)) return current;
      const next = new Map(current);
      next.delete(topic);
      return next;
    });
    if (activeTopicRef.current === topic) {
      closeDraftSuggestions();
      setAttachmentStatus(null);
    }
  }, [topic, closeDraftSuggestions]);
  const pendingAttachmentsRef = useRef([]);
  const previewWidthRef = useRef(previewWidth);
  const phoneUploadFileKeysRef = useRef(new Set());
  const phoneUploadSessionRef = useRef(null);
  artifactTaskFeedbackRef.current = feedback;
  const phoneUploadTopicRef = useRef('');
  const phoneUploadSyncRef = useRef(null);
  // Assigned during render so the long-lived bridge effect (empty deps) always
  // calls the current implementation instead of a stale closure.
  const artifactComposeInjectRef = useRef(null);

  // Gateway application -> conversation injection. The application hands over a
  // free-form string and nothing else; this decides where it goes.
  //
  // In place when the application was opened in the conversation on screen, and
  // otherwise into the owning bot's own conversation. The open binding already
  // answers this: it records the conversation the application was opened in, and
  // the platform only issues one after checking that this bot is reachable from
  // that conversation (for a group, that it is a current member). The annotation
  // channel sends through the same binding, so both channels agree on the target.
  artifactComposeInjectRef.current = async (text, binding) => {
    if (conversationFork.blocked) return { ok: false, reason: 'send_failed' };
    const ownerAgentUid = Number(binding?.agentUid || 0);
    const appId = String(binding?.appId || '');
    if (!ownerAgentUid) return { ok: false, reason: 'open_failed' };

    const currentTopic = String(activeTopicRef.current || '');
    const currentAgent = availableAgents.find((agent) => agent.topic_id === currentTopic) || null;

    let topicId = composeInjectionTopic({
      bindingTopic: binding?.openBinding?.topic_id,
      currentTopic,
    });
    let switched = false;
    let agentName = currentAgent?.display_name || currentAgent?.name || '';

    if (!topicId) {
      let opened = null;
      try {
        opened = await api.openAgent(ownerAgentUid);
      } catch (error) {
        const status = Number(error?.status || 0);
        if (status === 401) return { ok: false, reason: 'not_logged_in' };
        if (status === 403) return { ok: false, reason: 'agent_forbidden' };
        return { ok: false, reason: 'open_failed' };
      }
      const openedAgent = opened?.agent || null;
      topicId = String(openedAgent?.topic_id || opened?.topic || '');
      if (!topicId) return { ok: false, reason: 'open_failed' };
      agentName = openedAgent?.display_name || openedAgent?.name || agentName;
      onActivateTopic?.({
        topicId,
        name: agentName || undefined,
        isGroup: false,
        avatar_url: openedAgent?.avatar_url,
        friendId: openedAgent?.uid || ownerAgentUid,
        isBot: true,
      });
      switched = true;
    }

    try {
      await api.sendMessage(topicId, {
        type: 'text',
        content: text,
        metadata: { app_id: appId, agent_uid: ownerAgentUid },
      });
    } catch {
      return { ok: false, reason: 'send_failed' };
    }

    const label = agentName || `bot ${ownerAgentUid}`;
    feedback.notify({
      tone: 'success',
      // In place the text went to the conversation on screen, which is a group
      // as often as not, so naming the bot there would be wrong.
      message: switched
        ? `已切换到与 ${label} 的会话并注入`
        : '已注入到当前会话',
    });
    return { ok: true };
  };
  const conversationShareGenerateButtonRef = useRef(null);
  const conversationSharePreviewRef = useRef(null);
  const conversationSharePreviewCloseRef = useRef(null);

  if (normalDraftStore.current === null) {
    normalDraftStore.current = composerDraftStore || {
      inputDrafts: new Map(),
      structuredMentionDrafts: new Map(),
      attachmentDrafts: new Map(),
      phoneUploadSessions: new Map(),
    };
  }

  useLayoutEffect(() => {
    const syncDraftFromStore = ({ key } = {}) => {
      if (key !== undefined && key !== topic) return;
      if (activeTopicRef.current !== topic) return;
      const nextInput = readComposerInputDraft(composerDraftStoreRef.current, topic);
      const nextAttachments = readComposerAttachmentDraft(composerDraftStoreRef.current, topic);
      const nextPhoneUploadSession = readComposerPhoneUploadSession(
        composerDraftStoreRef.current,
        topic,
      );
      if (phoneUploadSessionRef.current?.session_id !== nextPhoneUploadSession?.session_id) {
        phoneUploadFileKeysRef.current = new Set();
      }
      setInput(nextInput);
      setReplyTo(readComposerReplyDraft(composerDraftStoreRef.current, topic));
      pendingAttachmentsRef.current = nextAttachments;
      setPendingAttachments(nextAttachments);
      phoneUploadSessionRef.current = nextPhoneUploadSession;
      phoneUploadTopicRef.current = nextPhoneUploadSession ? topic : '';
      setPhoneUploadSession(nextPhoneUploadSession);
    };

    syncDraftFromStore();
    return subscribeComposerDraftStore(composerDraftStoreRef.current, syncDraftFromStore);
  }, [composerDraftStore, composerDraftStoreRef, topic]);

  if (artifactTopicRef.current !== topic) {
    artifactTopicRef.current = topic;
    artifactTopicGenerationRef.current += 1;
    activeArtifactFocusRef.current = null;
    activeArtifactFrameRef.current = null;
  }

  useEffect(() => {
    const leaseStore = createArtifactPreviewLeaseStore();
    const coordinator = createArtifactPreviewChatCoordinator({
      recoveryLease: leaseStore.read(),
      onViewerLeaseChange: (lease) => {
        if (lease) leaseStore.write(lease);
        else leaseStore.clear();
      },
    });
    artifactPreviewCoordinatorRef.current = coordinator;
    return () => {
      const pending = artifactViewerHandoffRef.current;
      artifactViewerHandoffRef.current = null;
      pending?.control?.cancel();
      coordinator?.close();
      if (artifactPreviewCoordinatorRef.current === coordinator) {
        artifactPreviewCoordinatorRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadAgents = async () => {
      try {
        const response = await api.getAgents();
        if (cancelled) return;
        const agents = response.agents || [];
        setAvailableAgents(agents);
      } catch (error) {
        if (!cancelled) setAvailableAgents([]);
      }
    };
    loadAgents();
    const refresh = () => loadAgents();
    window.addEventListener('cc:data-changed', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('cc:data-changed', refresh);
    };
  }, [topic]);

  // Cloud-worker release state is owner-scoped. Filter it again by the active
  // conversation bot before rendering a notice so other bots stay untouched.
  useEffect(() => {
    let cancelled = false;
    let timer = null;
    const schedule = (delay) => {
      if (timer) window.clearTimeout(timer);
      timer = null;
      if (!cancelled && delay > 0) {
        timer = window.setTimeout(loadCloudWorkers, delay);
      }
    };
    const loadCloudWorkers = async () => {
      if (!api.getCloudWorkers) return;
      try {
        const response = await api.getCloudWorkers({ timeoutMs: 15_000 });
        if (cancelled) return;
        if (Array.isArray(response?.workers)) {
          setCloudWorkers((previous) => mergeCloudWorkerSnapshots(previous, response?.workers));
        }
        // While a fresh worker is still provisioning, keep polling so the
        // pending notice clears on its own once the runtime connects.
        const pendingWorker = (response?.workers || []).some((worker) => isCloudWorkerPending(worker));
        schedule(pendingWorker ? 10_000 : 0);
      } catch {
        // Keep the last successful snapshot so a transient refresh failure
        // cannot make the active conversation's update notice disappear.
      }
    };
    loadCloudWorkers();
    const refresh = () => loadCloudWorkers();
    window.addEventListener('cc:data-changed', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('cc:data-changed', refresh);
      if (timer) window.clearTimeout(timer);
    };
  }, [topic]);

  const persistComposerDraftStore = useCallback(() => {
    persistComposerDraftStoreValue(composerDraftStoreRef.current);
  }, [composerDraftStoreRef]);

  const updateReplyDraft = useCallback((draftTopic, value) => {
    writeComposerReplyDraft(composerDraftStoreRef.current, draftTopic, value);
    if (activeTopicRef.current === draftTopic) setReplyTo(value);
    persistComposerDraftStore();
  }, [persistComposerDraftStore]);

  const updateComposerDraft = useCallback((draftTopic, value) => {
    if (!draftTopic) return;
    writeComposerInputDraft(composerDraftStoreRef.current, draftTopic, value);
    persistComposerDraftStore();
  }, [persistComposerDraftStore]);

  const updateStructuredMentionDraft = useCallback((draftTopic, selections) => {
    if (!draftTopic) return;
    writeComposerMentionDraft(composerDraftStoreRef.current, draftTopic, selections);
    persistComposerDraftStore();
  }, [persistComposerDraftStore]);

  const updateAttachmentDraft = useCallback((draftTopic, nextValue, expectedRevision) => {
    if (!draftTopic) return [];
    if (!isComposerDraftRevisionCurrent(
      composerDraftStoreRef.current,
      draftTopic,
      expectedRevision,
    )) return null;
    const current = readComposerAttachmentDraft(composerDraftStoreRef.current, draftTopic);
    const next = typeof nextValue === 'function' ? nextValue(current) : nextValue;
    const normalized = Array.isArray(next) ? next : [];
    writeComposerAttachmentDraft(composerDraftStoreRef.current, draftTopic, normalized);
    if (activeTopicRef.current === draftTopic) {
      pendingAttachmentsRef.current = normalized;
      setPendingAttachments(normalized);
    }
    persistComposerDraftStore();
    return normalized;
  }, [persistComposerDraftStore]);

  useEffect(() => {
    previewWidthRef.current = previewWidth;
  }, [previewWidth]);

  const updatePreviewWidth = useCallback((nextWidth) => {
    const clamped = clampPreviewWidth(nextWidth);
    previewWidthRef.current = clamped;
    setPreviewWidth(clamped);
    savePreviewWidth(clamped);
  }, []);

  const previewResizeCleanupRef = useRef(null);

  useEffect(() => () => {
    previewResizeCleanupRef.current?.();
    previewResizeCleanupRef.current = null;
  }, []);

  const handlePreviewResizePointerDown = useCallback((event) => {
    if ((!sidePanelOpen && !wikiMemoryOpen) || event.button !== 0) return;
    event.preventDefault();
    previewResizeCleanupRef.current?.();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const startWidth = previewWidthRef.current;
    const pointerId = event.pointerId;

    const handlePointerMove = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const nextWidth = startWidth + (startX - moveEvent.clientX);
      updatePreviewWidth(nextWidth);
    };
    const cleanupListeners = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      if (previewResizeCleanupRef.current === cleanupListeners) {
        previewResizeCleanupRef.current = null;
      }
    };
    const handlePointerUp = (endEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      cleanupListeners();
    };

    previewResizeCleanupRef.current = cleanupListeners;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
  }, [sidePanelOpen, wikiMemoryOpen, updatePreviewWidth]);

  const handlePreviewResizeKeyDown = useCallback((event) => {
    if (!sidePanelOpen && !wikiMemoryOpen) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      updatePreviewWidth(previewWidthRef.current + 40);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      updatePreviewWidth(previewWidthRef.current - 40);
    } else if (event.key === 'Home') {
      event.preventDefault();
      updatePreviewWidth(PREVIEW_WIDTH_MIN);
    } else if (event.key === 'End') {
      event.preventDefault();
      updatePreviewWidth(PREVIEW_WIDTH_MAX);
    }
  }, [sidePanelOpen, wikiMemoryOpen, updatePreviewWidth]);

  const invalidateArtifactSnapshot = useCallback((snapshot = activeArtifactSnapshotRef.current) => {
    const contextRef = String(snapshot?.contextRef || '');
    if (!contextRef) return;
    if (activeArtifactSnapshotRef.current?.contextRef === contextRef) {
      activeArtifactSnapshotRef.current = null;
    }
    api.invalidateArtifactContextSnapshot(contextRef, { timeoutMs: ARTIFACT_SNAPSHOT_TIMEOUT_MS })
      .catch(() => {});
  }, []);

  const clearActiveArtifactFocus = useCallback(() => {
    invalidateArtifactSnapshot();
    activeArtifactFocusRef.current = null;
    activeArtifactFrameRef.current = null;
    artifactTaskHostRef.current?.deactivate();
    artifactRuntimeHostRef.current?.deactivate();
  }, [invalidateArtifactSnapshot]);

  const cancelArtifactViewerHandoff = useCallback(({ closeWindow = true } = {}) => {
    const pending = artifactViewerHandoffRef.current;
    if (!pending) return;
    artifactViewerHandoffRef.current = null;
    pending.control?.cancel({ release: true });
    if (closeWindow) {
      try {
        if (pending.openedWindow && !pending.openedWindow.closed) pending.openedWindow.close();
      } catch {
        // The browser may have detached the opened tab before cancellation.
      }
    }
  }, []);

  const claimArtifactSidebarControl = useCallback(() => {
    cancelArtifactViewerHandoff();
    artifactPreviewCoordinatorRef.current?.claimSidebar();
  }, [cancelArtifactViewerHandoff]);

  const applyPreviewFileWithFocus = useCallback((file) => {
    if (artifactRefFromPreviewFile(file, Number(file?.artifact_agent_uid || 0))) {
      claimArtifactSidebarControl();
    }
    invalidateArtifactSnapshot();
    artifactTaskHostRef.current?.deactivate();
    artifactRuntimeHostRef.current?.deactivate();
    activeArtifactFocusRef.current = artifactMessageFocusFromPreviewFile(
      file,
      artifactTopicRef.current,
      artifactTopicGenerationRef.current,
    );
    activeArtifactFrameRef.current = null;
    setPreviewFile(file);
  }, [claimArtifactSidebarControl, invalidateArtifactSnapshot]);

  const setPreviewFileWithFocus = useCallback((file) => {
    previewResolveTokenRef.current += 1;
    applyPreviewFileWithFocus(file);
  }, [applyPreviewFileWithFocus]);

  const handleRemoteArtifactFrameChange = useCallback((binding) => {
    const activeBinding = artifactBindingMatchesFocus(
      binding,
      activeArtifactFocusRef.current,
    ) ? binding : null;
    activeArtifactFrameRef.current = activeBinding;
    if (!activeBinding) {
      artifactTaskHostRef.current?.deactivate();
      artifactRuntimeHostRef.current?.deactivate();
      return;
    }
    artifactRuntimeHostRef.current?.resume();
    artifactTaskHostRef.current?.connect(activeBinding);
  }, []);

  // Compare the frame's current page with the page the draft bucket was
  // captured against. Used by both onReady (fresh handshake) and page.v1
  // (in-app navigation); the capture page always wins for metadata, a drift
  // only blocks and warns.
  const gatewayAnnotationApplyFramePage = (page) => {
    if (!page) return;
    const storedDrafts = gatewayAnnotationDraftsRef.current;
    if (!Array.isArray(storedDrafts) || storedDrafts.length === 0) {
      // No drafts: the currently loaded document is simply the annotation
      // context. Follow it and clear any stale drift marker.
      if (gatewayAnnotationPageChangedRef.current) {
        gatewayAnnotationPageChangedRef.current = false;
        setGatewayAnnotationCapabilityNote('');
      }
      gatewayAnnotationPageRef.current = page;
      setGatewayAnnotationDraftPage(page);
      return;
    }
    // Drafts exist: keep their capture page as the metadata page. A frame
    // page that differs (reopen, reload landing on a different document,
    // live SPA navigation) only raises the drift guard — the draft never
    // silently re-anchors onto the new page.
    const capturedPage = storedDrafts[0].page
      || gatewayAnnotationPageRef.current
      || null;
    const drifted = Boolean(
      capturedPage
      && (capturedPage.path !== page.path
        || (capturedPage.revision || '') !== (page.revision || '')),
    );
    if (drifted) {
      gatewayAnnotationPageChangedRef.current = true;
      setGatewayAnnotationCapabilityNote(
        `页面已切换到 ${page.path}${page.revision ? `（${page.revision}）` : ''}，已有标注基于 ${capturedPage.path}，发送前请清理或重新标注`,
      );
    }
    // Keep the capture page authoritative for send; never overwrite it with
    // the freshly observed document page.
    setGatewayAnnotationDraftPage((previous) => previous || page);
  };

  // ---------------------------------------------------------------------
  // Gateway annotations. The annotation bridge owns only what the user
  // explicitly captures; nothing here attaches app context to ordinary
  // composer sends.
  const resetGatewayAnnotationBinding = useCallback(() => {
    setGatewayAnnotationBinding(null);
    setGatewayAnnotationReady(null);
    setGatewayAnnotationMode('off');
  }, []);

  const handleGatewayAnnotationFrameChange = useCallback((change) => {
    inlineAnnotationCaptureRef.current = null;
    if (change === null) {
      const previous = gatewayAnnotationBindingRef.current;
      if (previous?.signal?.aborted) detachAnnotationOpen(previous.openBinding?.open_ref);
      gatewayAnnotationBindingRef.current = null;
      gatewayAnnotationBindingGenerationRef.current += 1;
      clearGatewayAnnotationReadyTimer();
      gatewayWebMcpHostRef.current?.deactivate('frame_closed');
      setGatewayAnnotationCapture(null);
      resetGatewayAnnotationBinding();
      return;
    }
    const openBinding = normalizeArtifactOpenBinding(change?.openBinding);
    const appId = String(change?.annotationApp?.appId || '').trim();
    const agentUid = Number(openBinding?.agent_uid || 0);
    if (!artifactOpenBindingUsable(openBinding) || openBinding.app_id !== appId
      || openBinding.topic_id !== String(topic || '') || change?.signal?.aborted) {
      gatewayAnnotationBindingRef.current = null;
      gatewayAnnotationHostRef.current?.deactivate();
      gatewayWebMcpHostRef.current?.deactivate('binding_invalid');
      resetGatewayAnnotationBinding();
      setGatewayAnnotationCapabilityNote('会话绑定无效或已过期，请在原会话重新打开应用');
      return;
    }
    const url = String(change?.url || '').trim();
    if (!appId || agentUid <= 0 || !url) return;
    // An annotation session only extends across the conversation it belongs
    // to; switching topics while the viewer is open must not mix pages or
    // comment targets into the new conversation's composer.
    if (topic && activeTopicRef.current !== topic) return;
    const binding = {
      frame: change.frame,
      url,
      appId,
      appTitle: String(change?.annotationApp?.title || appId),
      agentUid,
      openBinding,
      signal: change.signal || null,
    };
    if (binding.signal && !gatewayAnnotationWatchedSignalsRef.current.has(binding.signal)) {
      gatewayAnnotationWatchedSignalsRef.current.add(binding.signal);
      binding.signal.addEventListener('abort', () => {
        detachAnnotationOpen(openBinding.open_ref);
        if (!gatewayAnnotationMountedRef.current) return;
        if (gatewayAnnotationContextRef.current?.openBinding?.open_ref === openBinding.open_ref) {
          setGatewayAnnotationCapabilityNote('应用已关闭，原标注发送能力已撤销；评论保留，请重新打开并重新捕获');
        }
      }, { once: true });
    }
    gatewayAnnotationBindingRef.current = binding;
    setGatewayAnnotationBinding(binding);
    // A new document load invalidates a pending capture editor: its target
    // was captured against the previous document/session.
    setGatewayAnnotationCapture(null);
    const context = { appId, appTitle: binding.appTitle, agentUid,
      topicId: openBinding.topic_id, openBinding, signal: binding.signal };
    setGatewayAnnotationContext(context);
    gatewayAnnotationContextRef.current = context;
    // A frame reload (navigation or SDK reconnect) invalidates the previous
    // session: revoke it (also covers the same-frame rebind, which would
    // otherwise keep the old token alive) and handshake into a fresh session.
    clearGatewayAnnotationReadyTimer();
    const generation = ++gatewayAnnotationBindingGenerationRef.current;
    const host = gatewayAnnotationHostRef.current;
    host?.deactivate?.();
    setGatewayAnnotationReady(null);
    gatewayWebMcpHostRef.current?.activate({
      frame: binding.frame,
      openBinding: binding.openBinding,
      signal: binding.signal,
    });

    const isStale = () => gatewayAnnotationBindingGenerationRef.current !== generation
      || gatewayAnnotationBindingRef.current !== binding;

    const giveUp = () => {
      if (isStale()) return;
      // A ready that raced the last step means the channel works; reporting a
      // failure here would retract a working session the user can already use.
      if (host?.readyCapabilities?.().length) return;
      setGatewayAnnotationReady('unavailable');
      setGatewayAnnotationCapabilityNote(GATEWAY_ANNOTATION_UNAVAILABLE);
    };

    // A connect posted before the frame document installs its listener is
    // dropped silently: nothing throws, nothing logs, and the channel stays
    // shut until the panel is reopened. Re-post the SAME handshake on a short
    // schedule — the SDK treats an unchanged session/request pair as one
    // handshake and answers ready again — and report failure only after the
    // last step. A second connect() would mint a new token and revoke the live
    // session, so retries go through retransmit().
    const scheduleStep = (index) => {
      const elapsed = index === 0 ? 0 : GATEWAY_ANNOTATION_HANDSHAKE_STEPS[index - 1];
      const atMs = GATEWAY_ANNOTATION_HANDSHAKE_STEPS[index];
      gatewayAnnotationReadyTimerRef.current = window.setTimeout(() => {
        if (isStale()) return;
        // Ready ends the handshake: never re-arm past a completed session.
        if (host?.readyCapabilities?.().length) return;
        if (index === GATEWAY_ANNOTATION_HANDSHAKE_STEPS.length - 1) {
          giveUp();
          return;
        }
        host?.retransmit?.();
        // A fast runtime answers the re-posted connect synchronously, so the
        // readiness check above can already be true on the next line.
        if (host?.readyCapabilities?.().length) return;
        scheduleStep(index + 1);
      }, atMs - elapsed);
    };

    // A failed first post (no target origin, no postMessage) cannot be fixed
    // by re-posting, so report it instead of pretending it is in flight.
    if (host?.connect?.(binding) === false) {
      giveUp();
      return;
    }
    const editor = sidebarAnnotations.resumeEditor(binding);
    if (editor) {
      inlineAnnotationCaptureRef.current = editor;
      setGatewayAnnotationCapture(editor);
      if (!editor.savedEvidence && host.setMode('select')) {
        setGatewayAnnotationMode('select');
        gatewayAnnotationPanelStateRef.current?.setMode('select');
      }
    }
    scheduleStep(0);
  }, [cloudArtifactsAgentUID, resetGatewayAnnotationBinding, topic]);

  // Context resets: a new topic, a different agent viewer, or logout drop the
  // annotation session and the composer bar. Stored drafts stay in storage —
  // they are keyed per topic/agent/app, so nothing can bleed across.
  useEffect(() => {
    setGatewayAnnotationContext(null);
    setGatewayAnnotationDrafts([]);
    setGatewayAnnotationCapture(null);
    setGatewayAnnotationDraftPage(null);
    setGatewayAnnotationCapabilityNote('');
    gatewayAnnotationPageChangedRef.current = false;
    gatewayAnnotationBindingRef.current = null;
    gatewayAnnotationBindingGenerationRef.current += 1;
    clearGatewayAnnotationReadyTimer();
    resetGatewayAnnotationBinding();
  }, [topic, resetGatewayAnnotationBinding]);

  useEffect(() => {
    if (pendingGatewayAnnotationStartRef.current?.topicId !== topic) pendingGatewayAnnotationStartRef.current = null;
  }, [topic]);

  useEffect(() => {
    const invalidate = () => {
      for (const operation of appOpenInFlightRef.current.values()) operation.cancelled = true;
      appOpenInFlightRef.current.clear();
      setPendingAppOpenMessage(null);
      setCloudArtifactsInitialApp(current => current?.handoff
        ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== 'handoff'))
        : current);
      pendingGatewayAnnotationStartRef.current = null;
      gatewayAnnotationBindingRef.current = null;
      gatewayAnnotationContextRef.current = null;
      gatewayAnnotationDraftsRef.current = [];
      gatewayAnnotationRecoveryRef.current.clear();
      gatewayAnnotationClientIDsRef.current.clear();
      sidebarAnnotations.forget();
      inlineAnnotationCaptureRef.current = null;
      gatewayAnnotationDraftCapabilitiesRef.current.clear();
      gatewayAnnotationClosedOpensRef.current.clear();
      historyCacheRef.current.clear();
      questionIndexCacheRef.current.clear();
      groupProfileCacheRef.current.clear();
      gatewayAnnotationHostRef.current?.deactivate();
      clearGatewayAnnotationReadyTimer();
      setGatewayAnnotationContext(null);
      setGatewayAnnotationDrafts([]);
      setGatewayAnnotationCapture(null);
      setGatewayAnnotationDraftPage(null);
      resetGatewayAnnotationBinding();
      setGatewayAnnotationCapabilityNote('登录状态已变化，请重新打开应用');
    };
    window.addEventListener('cc:auth-changed', invalidate);
    return () => window.removeEventListener('cc:auth-changed', invalidate);
  }, [resetGatewayAnnotationBinding]);

  // Load the composer draft from storage whenever a context becomes active.
  useEffect(() => {
    if (!topic || !user?.uid || !gatewayAnnotationContext
      || Number(gatewayAnnotationContext?.agentUid) <= 0) {
      setGatewayAnnotationDrafts([]);
      return;
    }
    const recoveryKey = `${user.uid}|${topic}|${gatewayAnnotationContext.agentUid}|${gatewayAnnotationContext.appId}`;
    const recovery = gatewayAnnotationRecoveryRef.current.get(recoveryKey);
    if (recovery && !annotationSessionStillValid(recovery.session)) {
      gatewayAnnotationRecoveryRef.current.delete(recoveryKey);
    }
    const drafts = recovery && annotationSessionStillValid(recovery.session)
      ? recovery.rows
      : readBoundAnnotationDrafts(user.uid, topic,
        Number(gatewayAnnotationContext.agentUid), String(gatewayAnnotationContext.appId || ''));
    setGatewayAnnotationDrafts(drafts);
    if (drafts.length && drafts.some(row => !row.open_binding
      || row.open_binding.open_ref !== gatewayAnnotationContext.openBinding?.open_ref)) {
      setGatewayAnnotationCapabilityNote('草稿评论已恢复，但原打开能力不可用，请重新打开并重新捕获（旧草稿属于另一次打开）');
    }
    // The annotation page state is not reset here: onReady (SDK handshake)
    // and capture confirm own it, and wiping it on a context identity change
    // would erase the evidence needed when the message is sent.
  }, [topic, user?.uid, gatewayAnnotationContext]);

  // Storage mirrors for the asynchronous send path: handleSend reads these
  // instead of state so a mid-send draft write cannot escape the snapshot.
  useEffect(() => {
    gatewayAnnotationContextRef.current = gatewayAnnotationContext;
  }, [gatewayAnnotationContext]);
  useEffect(() => {
    gatewayAnnotationDraftsRef.current = gatewayAnnotationDrafts;
  }, [gatewayAnnotationDrafts]);
  useEffect(() => {
    gatewayAnnotationPageRef.current = gatewayAnnotationDraftPage;
  }, [gatewayAnnotationDraftPage]);

  const handleGatewayAnnotationMode = useCallback((mode) => {
    if (!GATEWAY_HOST_MODE_TYPE) return;
    if (!['off', 'select', 'element', 'text', 'region'].includes(mode)) return;
    if (mode === 'off') {
      pendingGatewayAnnotationStartRef.current = null;
      // The header toggle is an explicit user cancel: drop the pending comment
      // target (the textarea is only closed with the popover, so nothing is
      // silently lost from a stale document).
      inlineAnnotationCaptureRef.current = null;
      setGatewayAnnotationCapture(null);
    }
    if (mode !== 'off' && !gatewayAnnotationBindingRef.current) {
      setGatewayAnnotationCapabilityNote('应用未打开，无法标注');
      return;
    }
    if (mode !== 'off') {
      const binding = gatewayAnnotationBindingRef.current;
      if (!artifactOpenBindingUsable(binding?.openBinding) || binding?.signal?.aborted
        || binding.openBinding.topic_id !== String(activeTopicRef.current || '')) {
        setGatewayAnnotationCapabilityNote('会话绑定已失效，请回原会话重新打开应用');
        return;
      }
      if (gatewayAnnotationReady === 'unavailable') {
        gatewayAnnotationPanelStateRef.current?.setCapabilityNote(GATEWAY_ANNOTATION_UNAVAILABLE);
        return;
      }
      if (mode !== 'select' && gatewayAnnotationDrafts.some(row => row.open_binding?.open_ref !== binding.openBinding.open_ref)) {
        setGatewayAnnotationCapabilityNote('旧标注属于另一次打开，请清理后重新标注');
        return;
      }
      if (mode !== 'select' && gatewayAnnotationPageChangedRef.current && gatewayAnnotationDrafts.length > 0) {
        setGatewayAnnotationCapabilityNote('页面已切换，请先清理已有标注再开始新标注');
        return;
      }
      if (mode !== 'select' && gatewayAnnotationDrafts.length >= 20) {
        setGatewayAnnotationCapabilityNote('本条消息最多 20 条标注');
        return;
      }
    }
    if (mode === 'select' && inlineAnnotationInFlightRef.current.has(gatewayAnnotationBindingRef.current?.openBinding?.open_ref)) {
      setGatewayAnnotationCapabilityNote('批注正在发送，请稍候');
      return;
    }
    if (mode !== 'off' && !gatewayAnnotationHostRef.current?.readyCapabilities?.().length) {
      gatewayAnnotationPanelStateRef.current?.setCapabilityNote('正在连接网页批注，请稍后再试。');
      return;
    }
    if (mode === 'select' && inlineAnnotationCaptureRef.current) {
      setGatewayAnnotationCapabilityNote('请先完成或取消当前批注');
      return;
    }
    const accepted = gatewayAnnotationHostRef.current?.setMode?.(mode) || false;
    if (!accepted) {
      setGatewayAnnotationCapabilityNote(GATEWAY_ANNOTATION_UNAVAILABLE);
      return;
    }
    if (mode === 'select') { inlineAnnotationCaptureRef.current = null; setGatewayAnnotationCapture(null); }
    setGatewayAnnotationMode(mode);
    setGatewayAnnotationCapabilityNote('');
    gatewayAnnotationPanelStateRef.current?.setMode(mode);
  }, [gatewayAnnotationDrafts, gatewayAnnotationReady]);

  const cancelInlineAnnotation = useCallback(() => {
    inlineAnnotationCaptureRef.current = null;
    setGatewayAnnotationCapture(null);
    gatewayAnnotationHostRef.current?.setMode('off');
    setGatewayAnnotationMode('off');
    gatewayAnnotationPanelStateRef.current?.setMode('off');
  }, []);

  const assertInlineAnnotationCurrent = useCallback((capture) => {
    const current = gatewayAnnotationBindingRef.current;
    const page = gatewayAnnotationHostRef.current?.page;
    const open = capture.openBinding;
    if (inlineAnnotationCaptureRef.current !== capture || !gatewayAnnotationMountedRef.current
      || capture.authRevision !== getAuthRevision() || capture.token !== getToken()
      || capture.invalidated || capture.signal?.aborted || !artifactOpenBindingUsable(open)
      || gatewayAnnotationClosedOpensRef.current.has(open?.open_ref)
      || current?.openBinding?.open_ref !== open.open_ref
      || current.frame !== capture.frame || !capture.frame?.isConnected
      || activeTopicRef.current !== open.topic_id
      || capture.identity.sessionToken !== gatewayAnnotationHostRef.current?.sessionToken
      || capture.identity.topic !== open.topic_id || capture.identity.appId !== open.app_id
      || capture.identity.agentUid !== open.agent_uid
      || page?.path !== capture.page?.path || (page?.revision || '') !== (capture.page?.revision || '')) {
      throw new Error('选区或会话绑定已失效，请在原会话重新打开并选择目标');
    }
    return open;
  }, []);

  const requestInlineScreenshot = useCallback(async (capture, signal) => {
    assertInlineAnnotationCurrent(capture);
    const host = gatewayAnnotationHostRef.current;
    if (typeof host?.captureScreenshot !== 'function') throw new Error('应用截图组件尚未就绪，请重试或明确选择仅发送评论');
    let result;
    try {
      result = await host.captureScreenshot({ selectionId: capture.id, page: { ...capture.page }, signal });
    } catch (error) {
      const messages = {
        'stale-document': '应用页面已变化，截图已丢弃，请重新选择目标',
        'stale-selection': '选区已失效，请重新选择目标后再截图',
        'screenshot-unavailable': '该应用不支持截图，请明确选择仅发送评论和定位',
        'canceled': '截图已取消',
        'superseded': '已有新的截图请求',
        'capture-timeout': '截图超时，请重新捕获',
        'renderer-unavailable': '截图渲染器未加载，请重试或明确选择仅发送评论',
        'page-too-large': '页面超过截图渲染限制，请仅发送评论和定位',
        'bad-screenshot': '截图数据无效，请重新捕获',
        'image-too-large': '截图超过大小限制，请重新捕获或仅发送评论',
        'encode-failed': '截图编码失败，请重试',
        'canvas-unavailable': '无法读取应用画布，请重试或仅发送评论',
        'unsupported-style': '截图暂不支持该页面的部分样式，请仅发送评论和定位',
        'capture-failed': '截图失败，请重试或仅发送评论和定位',
      };
      if (messages[error?.code]) error.message = messages[error.code];
      throw error;
    }
    assertInlineAnnotationCurrent(capture);
    if (!Array.isArray(result?.screenshots) || result.screenshots.length !== 2
      || result.screenshots[0].role !== 'full' || result.screenshots[1].role !== 'crop') {
      throw new Error('应用未返回完整的视口和选区截图，请重试');
    }
    // The host already validated both JPEGs. Build Files only on upload.
    return { screenshots: result.screenshots, warnings: result.warnings };
  }, [assertInlineAnnotationCurrent]);

  const sidebarAnnotations = useSidebarAnnotationDrafts({
    topic, activeTopicRef, mountedRef: gatewayAnnotationMountedRef,
    binding: gatewayAnnotationBinding, bindingRef: gatewayAnnotationBindingRef,
    capture: gatewayAnnotationCapture, captureRef: inlineAnnotationCaptureRef,
    inFlightRef: inlineAnnotationInFlightRef, assertSelection: assertInlineAnnotationCurrent,
    feedback, cancelSelection: cancelInlineAnnotation,
    finishSelection(keepSelecting) {
      inlineAnnotationCaptureRef.current = null;
      setGatewayAnnotationCapture(null);
      // Reset the outline after staging. Leave the next drag available.
      if (keepSelecting) gatewayAnnotationHostRef.current?.setMode('select');
      setPreviewComposerMinimized(false);
    },
    editSelection(item) {
      cancelInlineAnnotation();
      inlineAnnotationCaptureRef.current = item;
      setGatewayAnnotationCapture(item);
    },
  });

  const gatewayAnnotationPanelStateSetter = useCallback((state) => {
    if (state === null) {
      gatewayAnnotationPanelStateRef.current = null;
      return;
    }
    if (!state || typeof state !== 'object') return;
    gatewayAnnotationPanelStateRef.current = state;
  }, []);

  useEffect(() => {
    gatewayAnnotationPanelStateRef.current?.setCapabilityNote(gatewayAnnotationCapabilityNote);
  }, [gatewayAnnotationCapabilityNote]);

  const handleGatewayAnnotationCaptureConfirm = useCallback((body, label) => {
    const capture = gatewayAnnotationCapture;
    const trimmedBody = String(body || '').trim();
    if (!capture || !trimmedBody) return false;
    // The editor must confirm against the binding it was captured in: a
    // topic/app/frame-session change between capture and confirm would
    // otherwise attach a stale target to the new context.
    const binding = gatewayAnnotationBindingRef.current;
    const currentSession = String(gatewayAnnotationHostRef.current?.sessionToken || '');
    const currentHostPage = gatewayAnnotationHostRef.current?.page || null;
    const identity = capture.identity || null;
    const identityMatches = Boolean(
      identity
      && identity.topic === String(activeTopicRef.current || '')
      && identity.openRef === binding?.openBinding?.open_ref
      && artifactOpenBindingUsable(binding?.openBinding)
      && !binding?.signal?.aborted
      && Number(identity.agentUid) === Number(binding?.agentUid || 0)
      && identity.appId === String(binding?.appId || '')
      && identity.sessionToken === currentSession
      && Boolean(currentSession),
    );
    // The capture page must still be the host's current document page: a
    // reload or navigation between capture and confirm invalidates the
    // target even when no drafts exist (the drift flag alone would miss it).
    const capturePage = capture.page || null;
    const pageMatches = Boolean(
      capturePage
      && currentHostPage
      && capturePage.path === currentHostPage.path
      && (capturePage.revision || '') === (currentHostPage.revision || ''),
    );
    if (!identityMatches || !pageMatches) {
      setGatewayAnnotationCapture(null);
      setGatewayAnnotationCapabilityNote('标注目标已失效，请在应用中重新选择');
      return false;
    }
    if (!topic || !user?.uid) return false;
    const agentUid = Number(gatewayAnnotationContext?.agentUid
      || gatewayAnnotationBindingRef.current?.agentUid || 0);
    const appId = String(gatewayAnnotationContext?.appId
      || gatewayAnnotationBindingRef.current?.appId || '');
    if (agentUid <= 0 || !appId) return false;
    if (gatewayAnnotationDrafts.length >= 20) return false;
    const existingIds = new Set(gatewayAnnotationDrafts.map((item) => item.id));
    if (existingIds.has(capture.id)) return false;
    // The capture page/revision is part of each draft row: the send path
    // reads its page from the draft (not the current viewer page), so a
    // reload or SPA navigation before sending can never re-anchor the
    // comment to a different document.
    const rowCapturePage = capture.page || gatewayAnnotationDraftPage || null;
    const nextDrafts = [...gatewayAnnotationDrafts, {
      id: capture.id,
      kind: capture.kind,
      label: String(label || '').trim(),
      body: trimmedBody,
      target: capture.target,
      page: rowCapturePage ? { ...rowCapturePage } : undefined,
      open_binding: { ...binding.openBinding },
    }];
    // The canonical envelope (contract + certificates + rows) must fit the
    // server bound before state flips: the writer's boolean decides whether
    // this capture succeeded. A refusal keeps the editor exactly as it was
    // (drafts/context/page untouched, capture still pending) and tells the
    // user why — a silent loss on reopen is unacceptable.
    if (nextDrafts.some(row => row.open_binding?.open_ref !== binding.openBinding.open_ref || !row.page
      || row.page.path !== rowCapturePage?.path
      || (row.page.revision || '') !== (rowCapturePage?.revision || ''))) {
      setGatewayAnnotationCapabilityNote('已有标注缺少页面证书或来自其他页面，请清理后重新标注');
      return false;
    }
    const previewMetadata = buildGatewayAnnotationsMetadata(
      { appId, appTitle: gatewayAnnotationBindingRef.current?.appTitle || appId, agentUid },
      nextDrafts,
      rowCapturePage,
    );
    const persisted = previewMetadata
      && writeBoundAnnotationDrafts(user.uid, topic, agentUid, appId, nextDrafts);
    if (!persisted) {
      setGatewayAnnotationCapabilityNote(previewMetadata
        ? '标注总大小超出上限，无法保存，请缩短评论后重试'
        : '标注内容超出限制或页面信息不完整，无法保存，请缩短评论');
      return false;
    }
    gatewayAnnotationRecoveryRef.current.delete(`${user.uid}|${topic}|${agentUid}|${appId}`);
    setGatewayAnnotationContext({
      appId,
      appTitle: gatewayAnnotationBindingRef.current?.appTitle || appId,
      agentUid,
      topicId: binding.openBinding.topic_id, openBinding: { ...binding.openBinding }, signal: binding.signal,
    });
    setGatewayAnnotationDrafts(readBoundAnnotationDrafts(user.uid, topic, agentUid, appId));
    if (rowCapturePage) setGatewayAnnotationDraftPage(rowCapturePage);
    setGatewayAnnotationCapture(null);
    setGatewayAnnotationCapabilityNote('');
    gatewayAnnotationPageChangedRef.current = false;
    return true;
  }, [gatewayAnnotationCapture, gatewayAnnotationContext, gatewayAnnotationDraftPage, gatewayAnnotationDrafts, topic, user?.uid]);

  const handleGatewayAnnotationDraftRemove = useCallback((idOrIndex) => {
    if (!topic || !user?.uid || !gatewayAnnotationContext) return;
    const agentUid = Number(gatewayAnnotationContext.agentUid);
    const appId = String(gatewayAnnotationContext.appId || '');
    if (agentUid <= 0 || !appId) return;
    const next = typeof idOrIndex === 'number'
      ? gatewayAnnotationDrafts.filter((_, index) => index !== idOrIndex)
      : gatewayAnnotationDrafts.filter((item) => item.id !== String(idOrIndex));
    if (!writeBoundAnnotationDrafts(user.uid, topic, agentUid, appId, next, undefined, { recovery: true })) {
      setGatewayAnnotationCapabilityNote('无法保存删除操作，标注仍保留，请重试');
      return;
    }
    gatewayAnnotationRecoveryRef.current.delete(`${user.uid}|${topic}|${agentUid}|${appId}`);
    setGatewayAnnotationDrafts(readBoundAnnotationDrafts(user.uid, topic, agentUid, appId));
    setGatewayAnnotationCapabilityNote('');
    if (next.length === 0) {
      gatewayAnnotationPageChangedRef.current = false;
      setGatewayAnnotationDraftPage(null);
    }
  }, [gatewayAnnotationContext, gatewayAnnotationDrafts, topic, user?.uid]);

  const handleGatewayAnnotationDraftBody = useCallback((id, body) => {
    if (!topic || !user?.uid || !gatewayAnnotationContext) return false;
    const agentUid = Number(gatewayAnnotationContext.agentUid);
    const appId = String(gatewayAnnotationContext.appId || '');
    if (agentUid <= 0 || !appId) return false;
    const trimmed = String(body || '').trim();
    if (!trimmed) return false;
    const next = gatewayAnnotationDrafts.map((item) => (item.id === id ? { ...item, body: trimmed } : item));
    // Refusal keeps the visible row (and its editable state) untouched and
    // tells the user; the row's old body stays authoritative for sends.
    const currentSendable = buildGatewayAnnotationsMetadata(gatewayAnnotationContext, gatewayAnnotationDrafts, gatewayAnnotationPageRef.current);
    const nextSendable = buildGatewayAnnotationsMetadata(gatewayAnnotationContext, next, gatewayAnnotationPageRef.current);
    const previous = gatewayAnnotationDrafts.find(row => row.id === id);
    // An oversized recovery can be reduced incrementally. Each changed body
    // remains bounded; recovery capacity governs intermediate persistence,
    // while the strict send envelope is checked when actually sending.
    const reducingRecovery = !currentSendable && previous
      && Array.from(trimmed).length <= 2000
      && new TextEncoder().encode(trimmed).length < new TextEncoder().encode(previous.body).length;
    const persisted = (nextSendable || reducingRecovery)
      && writeBoundAnnotationDrafts(user.uid, topic, agentUid, appId, next,
        undefined, { recovery: Boolean(reducingRecovery) });
    if (!persisted) {
      setGatewayAnnotationCapabilityNote('标注总大小超出上限或无法保存，请缩短评论后重试');
      return false;
    }
    gatewayAnnotationRecoveryRef.current.delete(`${user.uid}|${topic}|${agentUid}|${appId}`);
    setGatewayAnnotationDrafts(readBoundAnnotationDrafts(user.uid, topic, agentUid, appId));
    setGatewayAnnotationCapabilityNote(nextSendable ? '' : '已保存缩短的评论，标注仍超过单次发送限制，请继续缩短或分批处理');
    return true;
  }, [gatewayAnnotationContext, gatewayAnnotationDrafts, gatewayAnnotationPageRef, topic, user?.uid]);

  const clearGatewayAnnotationDrafts = useCallback(() => {
    if (!topic || !user?.uid || !gatewayAnnotationContext) return;
    if (!writeBoundAnnotationDrafts(
      user.uid,
      topic,
      Number(gatewayAnnotationContext.agentUid),
      String(gatewayAnnotationContext.appId || ''),
      [],
    )) {
      setGatewayAnnotationCapabilityNote('无法保存清空操作，标注仍保留，请重试');
      return;
    }
    gatewayAnnotationRecoveryRef.current.delete(`${user.uid}|${topic}|${gatewayAnnotationContext.agentUid}|${gatewayAnnotationContext.appId}`);
    setGatewayAnnotationCapabilityNote('');
    setGatewayAnnotationDrafts([]);
    setGatewayAnnotationDraftPage(null);
    gatewayAnnotationPageChangedRef.current = false;
  }, [gatewayAnnotationContext, topic, user?.uid]);

  const handleGatewayArtifactFrameChange = useCallback((change) => {
    // Annotation bridge bindings and the legacy task-host path are wired to
    // the same frame contentWindow. They stay separate: gateway-only apps
    // (no registry artifact) get no task-host binding, and annotation
    // bindings are computed only from caller-supplied panel state.
    if (change === null || change?.annotationApp) {
      handleGatewayAnnotationFrameChange(change);
    }
    const currentBinding = activeArtifactFrameRef.current;
    if (!change?.frame || !change?.artifact) {
      if (!currentBinding?.gateway) return;
      invalidateArtifactSnapshot();
      activeArtifactFocusRef.current = null;
      activeArtifactFrameRef.current = null;
      artifactTaskHostRef.current?.deactivate();
      artifactRuntimeHostRef.current?.deactivate();
      return;
    }

    const artifact = change.artifact;
    const agentUid = Number(artifact.agent_uid || artifact.agentUid || cloudArtifactsAgentUID || 0);
    const artifactId = String(artifact.id || artifact.artifact_id || '').trim();
    const displayedVersion = Number(artifact.publish_version || 0);
    const url = String(change.url || '').trim();
    if (!artifactId || agentUid <= 0 || displayedVersion <= 0 || !url) {
      console.warn('[CatsCo] gateway artifact binding skipped: incomplete metadata', {
        artifactId,
        agentUid,
        displayedVersion,
        url,
      });
      return;
    }

    const previewFile = {
      name: artifact.title || artifactId,
      url,
      mime_type: 'text/html',
      artifact_id: artifactId,
      publish_version: displayedVersion,
      artifact_agent_uid: agentUid,
    };
    const focus = artifactMessageFocusFromPreviewFile(
      previewFile,
      artifactTopicRef.current,
      artifactTopicGenerationRef.current,
    );
    // Gateway apps use their own launch capability. The legacy artifact flag
    // may be absent/disabled, so also accept the bot explicitly selected by
    // this panel. An already-resolved active Artifact bot takes precedence;
    // shared conversations without one rely on server-side topic validation.
    const sessionAgentUid = Number(activeArtifactAgentUIDRef.current || cloudArtifactsAgentUID || 0);
    if (!focus || sessionAgentUid !== agentUid) {
      console.warn('[CatsCo] gateway artifact binding skipped: session mismatch', {
        artifactId,
        agentUid,
        sessionAgentUid,
        topic: artifactTopicRef.current,
      });
      return;
    }

    const sameBinding = Boolean(
      currentBinding?.gateway
      && currentBinding.frame === change.frame
      && currentBinding.artifactId === artifactId
      && currentBinding.agentUid === agentUid
      && currentBinding.url === url
      && currentBinding.displayedVersion === displayedVersion,
    );

    const binding = {
      frame: change.frame,
      artifactId,
      agentUid,
      url,
      displayedVersion,
      gateway: true,
      signal: change.signal,
    };
    if (!sameBinding) {
      invalidateArtifactSnapshot();
      artifactTaskHostRef.current?.deactivate();
      artifactRuntimeHostRef.current?.deactivate();
    }
    // A Gateway frame remains a legacy task host, not a legacy message focus.
    // Composer context samples the sidebar's authenticated open separately.
    activeArtifactFocusRef.current = null;
    activeArtifactFrameRef.current = sameBinding ? currentBinding : binding;
    artifactRuntimeHostRef.current?.resume();
    artifactTaskHostRef.current?.connect(
      sameBinding ? currentBinding : binding,
      { force: sameBinding },
    );
  }, [cloudArtifactsAgentUID, handleGatewayAnnotationFrameChange, invalidateArtifactSnapshot]);

  useEffect(() => {
    const getCurrentSession = () => {
      const focus = activeArtifactFocusRef.current;
      const binding = activeArtifactFrameRef.current;
      // A gateway app is not attached to a chat message. Keep its loaded
      // frame as the task-host session so application task requests still
      // route to this conversation while ordinary composer messages do not
      // inherit the gateway binding.
      const gatewayFocus = !focus && binding?.gateway && binding.frame
        ? (() => {
          const previewFile = {
            artifact_id: binding.artifactId,
            artifact_agent_uid: binding.agentUid,
            publish_version: binding.displayedVersion,
            mime_type: 'text/html',
            url: binding.url,
          };
          const artifactRef = artifactRefFromPreviewFile(previewFile, binding.agentUid);
          return artifactRef && activeTopicRef.current
            ? {
              topic: activeTopicRef.current,
              topicGeneration: artifactTopicGenerationRef.current,
              agentUid: binding.agentUid,
              artifactId: binding.artifactId,
              displayedVersion: binding.displayedVersion,
              url: binding.url,
              previewKey: [binding.agentUid, binding.artifactId, binding.displayedVersion, binding.url].join('|'),
              artifactRef,
            }
            : null;
        })()
        : null;
      const sessionFocus = focus || gatewayFocus;
      if (!focus || !binding || activeTopicRef.current !== focus.topic
        || artifactTopicGenerationRef.current !== focus.topicGeneration
        || activeArtifactAgentUIDRef.current !== focus.agentUid
        || !artifactBindingMatchesFocus(binding, focus)) {
        if (!gatewayFocus || !binding || activeTopicRef.current !== gatewayFocus.topic
          || artifactTopicGenerationRef.current !== gatewayFocus.topicGeneration
          || !artifactBindingMatchesFocus(binding, gatewayFocus)) return null;
      }
      return {
        token: focus || binding,
        identityKey: sessionFocus.previewKey,
        topicId: sessionFocus.topic,
        topicGeneration: sessionFocus.topicGeneration,
        agentUid: sessionFocus.agentUid,
        artifactId: sessionFocus.artifactId,
        displayedVersion: sessionFocus.displayedVersion,
        artifactRef: sessionFocus.artifactRef,
        binding,
      };
    };
    const host = createArtifactTaskHost({
      getCurrentSession,
      confirmTask: () => artifactTaskFeedbackRef.current.confirm({
        title: '发送给虚拟员工？',
        message: '该应用希望把你刚才的操作作为一条新消息交给当前虚拟员工处理。',
        confirmLabel: '确认发送',
        cancelLabel: '取消',
      }),
    });
    const runtimeHost = createArtifactRuntimeHost({ getCurrentSession });
    artifactTaskHostRef.current = host;
    artifactRuntimeHostRef.current = runtimeHost;
    host.connect(activeArtifactFrameRef.current);
    window.addEventListener('message', host.handleWindowMessage);
    window.addEventListener('message', runtimeHost.handleWindowMessage);
    return () => {
      window.removeEventListener('message', host.handleWindowMessage);
      window.removeEventListener('message', runtimeHost.handleWindowMessage);
      host.dispose();
      runtimeHost.dispose();
      if (artifactTaskHostRef.current === host) artifactTaskHostRef.current = null;
      if (artifactRuntimeHostRef.current === runtimeHost) artifactRuntimeHostRef.current = null;
    };
  }, []);

  // Gateway annotation bridge: one host instance per mount, messages routed
  // through the shared handleWindowMessage so exact origin/source checks stay
  // in the frozen shared module. The binding (frame/app identity) comes only
  // from messages-view state; the cross-origin frame cannot set its own app
  // or agent identity.
  useEffect(() => {
    const clearReadyTimer = () => {
      if (gatewayAnnotationReadyTimerRef.current) {
        window.clearTimeout(gatewayAnnotationReadyTimerRef.current);
        gatewayAnnotationReadyTimerRef.current = 0;
      }
    };
    const host = createGatewayAnnotationHost({
      getBinding: () => {
        const binding = gatewayAnnotationBindingRef.current;
        if (!binding || !binding.frame?.isConnected || binding.signal?.aborted
          || !artifactOpenBindingUsable(binding.openBinding)
          || binding.openBinding.topic_id !== String(activeTopicRef.current || '')) return null;
        return binding;
      },
      onReady: ({ capabilities, page }) => {
        clearReadyTimer();
        setGatewayAnnotationReady(capabilities.slice());
        gatewayAnnotationApplyFramePage(page);
        gatewayAnnotationPanelStateRef.current?.setCapabilityNote('');
        const pending = pendingGatewayAnnotationStartRef.current;
        const binding = gatewayAnnotationBindingRef.current;
        if (pending && pending.topicId === activeTopicRef.current
          && pending.appId === binding?.appId && pending.agentUid === binding?.agentUid
          && pending.authRevision === getAuthRevision() && pending.token === getToken()) {
          pendingGatewayAnnotationStartRef.current = null;
          if (host.setMode('select')) {
            setGatewayAnnotationMode('select');
            gatewayAnnotationPanelStateRef.current?.setMode('select');
          }
        }
      },
      onSelection: (selection, page) => {
        const binding = gatewayAnnotationBindingRef.current;
        if (!binding || binding.signal?.aborted || !artifactOpenBindingUsable(binding.openBinding)) return;
        const previous = inlineAnnotationCaptureRef.current;
        const carryBody = previous?.identity?.sessionToken === String(host.sessionToken || '')
          || (previous?.restored && previous.openBinding.open_ref === binding.openBinding.open_ref);
        const capture = {
          captureKey: globalThis.crypto.randomUUID(),
          frame: binding.frame,
          signal: binding.signal,
          authRevision: getAuthRevision(), token: getToken(),
          openBinding: { ...binding.openBinding },
          ...selection,
          body: carryBody ? previous.body || '' : '',
          target: JSON.parse(JSON.stringify(selection.target)),
          page: page ? { ...page } : null,
          // Identity certificate: the capture is only confirmable while the
          // same conversation, agent, app, frame session, and page are still
          // current. Anything else is stale state from a previous binding.
          identity: {
            topic: String(binding?.openBinding?.topic_id || ''),
            openRef: binding?.openBinding?.open_ref,
            agentUid: Number(binding?.agentUid || 0),
            appId: String(binding?.appId || ''),
            sessionToken: String(host.sessionToken || ''),
          },
        };
        inlineAnnotationCaptureRef.current = capture;
        setGatewayAnnotationCapture(capture);
        // Stay in select while the popover is open: the SDK keeps the live
        // selection (and its highlight) as the screenshot certificate.
        // Staging clears that highlight without leaving selection mode.
        setGatewayAnnotationMode('select');
        gatewayAnnotationPanelStateRef.current?.setMode('select');
      },
      onModeChange: (mode) => {
        if (mode === 'off') {
          inlineAnnotationCaptureRef.current = null;
          setGatewayAnnotationCapture(null);
          setGatewayAnnotationMode('off');
          gatewayAnnotationPanelStateRef.current?.setMode('off');
        }
      },
      onPageChange: (page) => {
        const capture = inlineAnnotationCaptureRef.current;
        if (capture?.savedEvidence || capture?.restored) {
          gatewayAnnotationApplyFramePage(page);
          return;
        }
        if (capture && capture.page?.path === page.path
          && (capture.page?.revision || '') === (page.revision || '')) {
          // Scroll/resize void geometry and screenshots, but not the user's
          // writing. Keep the editor until they select a fresh target.
          const invalidated = { ...capture, invalidated: true };
          inlineAnnotationCaptureRef.current = invalidated;
          setGatewayAnnotationCapture(invalidated);
        } else {
          inlineAnnotationCaptureRef.current = null;
          setGatewayAnnotationCapture(null);
        }
        gatewayAnnotationApplyFramePage(page);
      },
      onUnavailable: (binding, reason) => {
        inlineAnnotationCaptureRef.current = null;
        setGatewayAnnotationCapture(null);
        clearReadyTimer();
        setGatewayAnnotationReady(null);
        setGatewayAnnotationMode('off');
        gatewayAnnotationPanelStateRef.current?.reset();
        if (reason === 'bad-page' || reason === 'bad-selection') return;
        if (reason === 'bad-capabilities') {
          setGatewayAnnotationCapabilityNote('该应用未声明可支持的标注能力，暂无法标注');
          return;
        }
        if (reason !== 'binding-gone' && reason !== 'binding-changed'
          && reason !== 'rebind' && reason !== 'deactivate' && reason !== 'dispose') {
          setGatewayAnnotationCapabilityNote('标注桥不可用，标注已停止');
        }
      },
      // An application asked to inject text into its owning bot's conversation.
      // Routed through a ref because this effect has empty deps by design.
      onCompose: (text, binding) => {
        const inject = artifactComposeInjectRef.current;
        if (typeof inject !== 'function') return { ok: false, reason: 'send_failed' };
        return inject(text, binding);
      },
      // Agent point-backs that fail to resolve in the app DOM are expected
      // whenever the page changed since the annotation was captured; keep a
      // debug trace so silent drops stay diagnosable.
      onReplyAck: ({ resolved, reason }) => {
        if (!resolved) console.debug('[CatsCo] gateway annotation reply unresolved:', reason);
      },
    });
    gatewayAnnotationHostRef.current = host;
    const webmcpHost = createGatewayWebMcpHost({
      sendWS: api.wsSendArtifactWebMcp,
    });
    gatewayWebMcpHostRef.current = webmcpHost;
    const v2UiBridgeHost = createArtifactV2UiBridgeHost({
      sendWS: api.wsSendArtifactWebMcp,
    });
    artifactV2UiBridgeHostRef.current = v2UiBridgeHost;
    setArtifactV2UiBridgeHost(v2UiBridgeHost);
    window.addEventListener('message', host.handleWindowMessage);
    return () => {
      clearReadyTimer();
      window.removeEventListener('message', host.handleWindowMessage);
      host.dispose();
      if (gatewayAnnotationHostRef.current === host) gatewayAnnotationHostRef.current = null;
      webmcpHost.dispose();
      if (gatewayWebMcpHostRef.current === webmcpHost) gatewayWebMcpHostRef.current = null;
      v2UiBridgeHost.dispose();
      if (artifactV2UiBridgeHostRef.current === v2UiBridgeHost) artifactV2UiBridgeHostRef.current = null;
      setArtifactV2UiBridgeHost((current) => (current === v2UiBridgeHost ? null : current));
    };
  }, []);

  /**
   * Persist an Office edit quietly: upload, then store a durable source→latest pointer. No
   * message is appended, so search, 小八's context and the conversation stay unchanged until
   * the user explicitly asks to sync.
   */
  const handleOfficeSave = useCallback(async (saved) => {
    if (!saved?.bytes) return null;
    const topic = String(activeTopicRef.current || '');
    if (!topic) return null;

    try {
      const originalName = saved.fileName || previewFile?.name || 'presentation.pptx';
      const family = /\.docx$/i.test(originalName) ? 'docx' : 'pptx';
      const auth = getAuthRevision();
      const previewToken = previewResolveTokenRef.current;
      const result = await performQuietOfficeSave({
        uid: user.uid,
        isCurrent: () => auth === getAuthRevision(),
        file: previewFile,
        bytes: saved.bytes,
        fileName: originalName,
        family,
        topicId: topic,
        uploadFile: api.uploadFile,
        upsertBinding: api.upsertFileVersionBinding,
        sendMessage: api.sendMessage,
        requirement: saved.requirement || '',
        slideCount: saved.slideCount,
        changedParts: countChangedOps(saved.changes),
      });

      const nextFile = {
        ...(previewFile || {}),
        ...(result.nextFile || {}),
        annotation_source: undefined,
        office_version_unsynced: Boolean(result.source && !result.messageSent),
      };
      if (auth !== getAuthRevision()) return null;
      if (activeTopicRef.current === topic && previewResolveTokenRef.current === previewToken) {
        setPreviewFileWithFocus(nextFile);
      }
      feedback.notify({ tone: 'success', message: result.notice || OFFICE_SAVE_NOTICE });
      window.dispatchEvent(new Event('cc:data-changed'));
      return {
        ...result.latest,
        localOnly: result.localOnly,
        notice: result.notice || OFFICE_SAVE_NOTICE,
      };
    } catch (err) {
      // A falsy result keeps drafts and pending bytes retryable. A backend that lacks the
      // version route is reported separately, because asking the user to retry would be
      // asking them to repeat something that cannot succeed until that route ships.
      if (err?.code === OFFICE_VERSION_UNSUPPORTED_CODE) return { unsupported: true };
      return null;
    }
  }, [feedback, previewFile, setPreviewFileWithFocus, user.uid]);

  const handleOfficeSync = useCallback(async (request = {}) => {
    const topic = String(activeTopicRef.current || '');
    const latestVersion = request.latestVersion || previewFile?.office_latest;
    if (!topic || !latestVersion) return null;
    const originalName = request.fileName || previewFile?.name || latestVersion.name || 'presentation.pptx';
    const family = /\.docx$/i.test(originalName) || /\.docx$/i.test(latestVersion.name || '')
      ? 'docx' : 'pptx';
    try {
      const auth = getAuthRevision();
      const previewToken = previewResolveTokenRef.current;
      const sourceKey = localVersionStorageKey(officeVersionSource(previewFile), user.uid);
      const pending = listPendingVersionDocuments(topic, 'localStorage', user.uid).latest
        .filter(entry => entry.key === sourceKey && entry.latest.url === latestVersion.url);
      const { message, result } = await performExplicitOfficeSync({
        file: previewFile,
        latestVersion,
        family,
        topicId: topic,
        sendMessage: api.sendMessage,
        slideCount: request.slideCount,
        changes: request.changes || [],
      });
      const messageID = historyMessageID(result);
      if (!messageID || auth !== getAuthRevision()) return null;
      markVersionsSynced(pending);
      const { visibleMessages } = normalizeHistoryMessages([{
        ...result,
        created_at: result.created_at || new Date().toISOString(),
      }]);
      if (visibleMessages.length) {
        const cacheKey = historyCacheKey(user.uid, topic);
        const cached = historyCacheRef.current.get(cacheKey);
        if (cached) {
          cacheHistoryPage(historyCacheRef.current, cacheKey, {
            ...cached, messages: mergeMessages(cached.messages, visibleMessages),
          });
        }
        if (activeTopicRef.current === topic) {
          setMessages(current => mergeMessages(current, visibleMessages));
        }
      }
      if (activeTopicRef.current !== topic || previewResolveTokenRef.current !== previewToken) {
        return { ...message.payload, messageId: messageID };
      }
      setPreviewFileWithFocus({
        ...(previewFile || {}),
        office_revision: undefined,
        name: message.payload.name,
        url: message.payload.url,
        file_key: message.payload.file_key,
        size: message.payload.size,
        mime_type: message.payload.mime_type,
        annotation_source: { topic_id: topic, message_id: messageID, attachment_index: 0 },
        office_latest: undefined,
        office_version_source: undefined,
        office_version_unsynced: false,
      });
      feedback.notify({ tone: 'success', message: OFFICE_SYNC_NOTICE });
      window.dispatchEvent(new Event('cc:data-changed'));
      return { ...message.payload, messageId: messageID };
    } catch {
      return null;
    }
  }, [feedback, previewFile, setPreviewFileWithFocus, user.uid]);

  const handleFileAnnotationSent = useCallback((result, sourceTopic, batchComplete) => {
    if (!result || !historyMessageID(result) || result.topic_id !== sourceTopic
      || !sameUID(result.from_uid, user.uid)) return;
    const { visibleMessages } = normalizeHistoryMessages([{ ...result,
      created_at: result.created_at || new Date().toISOString() }]);
    if (!visibleMessages.length) return;
    const cacheKey = historyCacheKey(user.uid, sourceTopic);
    const cached = historyCacheRef.current.get(cacheKey);
    if (cached) cacheHistoryPage(historyCacheRef.current, cacheKey, {
      ...cached, messages: mergeMessages(cached.messages, visibleMessages),
    });
    if (activeTopicRef.current === sourceTopic) {
      setMessages(current => mergeMessages(current, visibleMessages));
      if (batchComplete) feedback.notify({ tone: 'success', message: '文件批注已发送至原会话' });
    }
  }, [feedback, user.uid]);

  const updateFileAnnotationDraftSummary = useCallback(summary => {
    fileAnnotationDraftSummaryRef.current = summary;
    setFileAnnotationDraftSummary(summary);
  }, []);

  const confirmLeaveFileAnnotations = useCallback(() => {
    const summary = fileAnnotationDraftSummaryRef.current;
    if (!summary) return true;
    if (summary.sending) {
      feedback.notify({ message: '正在发送批注，请等发送完成。' });
      return false;
    }
    if (fileAnnotationLeaveRef.current) return false;
    const requestTopic = activeTopicRef.current;
    const previewToken = previewResolveTokenRef.current;
    const approval = feedback.confirm({
      title: '放弃未发送的批注？',
      message: '离开文件预览会清除这次的批注草稿。',
      confirmLabel: '放弃批注',
      cancelLabel: '继续批注',
      tone: 'danger',
    });
    fileAnnotationLeaveRef.current = approval;
    return approval.then(confirmed => confirmed && activeTopicRef.current === requestTopic
      && previewResolveTokenRef.current === previewToken).finally(() => {
      if (fileAnnotationLeaveRef.current === approval) fileAnnotationLeaveRef.current = null;
    });
  }, [feedback]);

  const { canLeaveApp } = sidebarAnnotations;
  const canReplaceApp = useCallback((panelTopic, app, agentUid) => {
    const panel = readArtifactPanel(artifactPanelStoreRef.current, panelTopic);
    if (app && panel.app && panel.agentUid === agentUid && panel.app.id === String(app.id)
      && panel.app.url === app.url) return true;
    return canLeaveApp(panelTopic);
  }, [canLeaveApp]);

  const openFilePreview = useCallback(async (file) => {
    const allowed = canLeaveApp();
    if (allowed !== true && !await allowed) return;
    const previousSource = fileAnnotationDraftSummaryRef.current?.source;
    const nextSource = file?.annotation_source;
    const sameSource = previousSource && nextSource && previousSource.topic_id === nextSource.topic_id
      && previousSource.message_id === nextSource.message_id && previousSource.attachment_index === nextSource.attachment_index;
    if (previousSource && !sameSource && !(await confirmLeaveFileAnnotations())) return;
    setCloudArtifactsAgentUID(0);
    setCloudArtifactsListOpen(false);
    setCloudArtifactsReturnOpen(false);
    setPendingArtifactRefresh(null);
    const token = previewResolveTokenRef.current + 1;
    previewResolveTokenRef.current = token;
    if (!file) {
      applyPreviewFileWithFocus(file);
      return;
    }

    // Always open the immutable bytes the user selected. A saved revision is
    // an explicit alternative only when bound to this exact source.
    const opened = file.start_annotation ? { ...file, annotation_request: token } : file;
    applyPreviewFileWithFocus(opened);
    if (file.start_annotation || sameSource) return;
    const resolved = await resolveLatestOfficeVersion(opened, api.getFileVersionBinding, 'localStorage', user.uid);
    if (previewResolveTokenRef.current !== token) return;
    const revision = boundOfficeAlternative(opened, resolved);
    if (revision) applyPreviewFileWithFocus({ ...opened, office_revision: revision });
  }, [applyPreviewFileWithFocus, canLeaveApp, confirmLeaveFileAnnotations, user.uid]);

  const closeSidePanel = useCallback(() => {
    previewResolveTokenRef.current += 1;
    pendingGatewayAnnotationStartRef.current = null;
    cancelArtifactViewerHandoff();
    setPendingArtifactRefresh(null);
    clearActiveArtifactFocus();
    setPreviewFile(null);
    setActiveArtifactV2App(null);
    setCloudArtifactsAgentUID(0);
    setCloudArtifactsListOpen(false);
    setCloudArtifactsReturnOpen(false);
    setCloudArtifactsTab('files');
    // Closing is an explicit decision: the conversation must not re-open the
    // application the next time it is visited.
    forgetArtifactPanelEntry(topic);
  }, [cancelArtifactViewerHandoff, clearActiveArtifactFocus, forgetArtifactPanelEntry, topic]);

  // Remember an application the panel opened by itself.
  //
  // Both ways of opening an application — a card in the conversation, or the
  // list inside the panel — must leave the same record. Only the card path used
  // to write one, which is why applications opened from the panel's list were
  // not restored when the user came back to the conversation, while an
  // application opened from a card was.
  const recordPanelApplication = useCallback((app) => {
    const appId = String(app?.id || '').trim();
    const appUrl = String(app?.url || '').trim();
    if (!topic || !appId || !appUrl) return;
    writeArtifactPanelEntry(topic, {
      open: true,
      // Keep the panel's agent identity even when the chat profile is
      // unavailable. Reopening as the peer would revoke its draft binding.
      agentUid: Number(app.agentUid || 0),
      app: { id: appId, url: appUrl, title: String(app?.title || '') },
      tab: 'gateway',
      returnOpen: false,
    }, { silent: true });
  }, [topic, writeArtifactPanelEntry]);

  const recordPanelApplicationClosed = useCallback(() => {
    setCloudArtifactsInitialApp(null);
    if (!topic) return;
    const current = activeArtifactPanelRef.current || emptyArtifactPanelEntry();
    if (current.app) writeArtifactPanelEntry(topic, { ...current, app: null });
  }, [topic, writeArtifactPanelEntry]);

  const changeArtifactPanelTab = useCallback((nextTab) => {
    setCloudArtifactsTab(nextTab);
    if (!topic) return;
    const current = activeArtifactPanelRef.current || emptyArtifactPanelEntry();
    writeArtifactPanelEntry(topic, { ...current, tab: nextTab });
  }, [topic, writeArtifactPanelEntry]);

  const openRemoteArtifactFullscreen = useCallback(async (file) => {
    const focus = artifactMessageFocusFromPreviewFile(
      file,
      artifactTopicRef.current,
      artifactTopicGenerationRef.current,
    );
    const coordinator = artifactPreviewCoordinatorRef.current;
    if (!focus || !coordinator) {
      feedback.notify({ tone: 'warning', message: '当前浏览器暂时无法打开应用新标签页。' });
      return;
    }
    cancelArtifactViewerHandoff();
    const identity = {
      topicId: focus.topic,
      agentUid: focus.agentUid,
      artifactId: focus.artifactId,
      displayedVersion: focus.displayedVersion,
    };
    const handoffId = artifactPreviewCoordinationID('handoff');
    const viewerURL = createArtifactViewerURL(identity, { handoffId });
    const control = coordinator.beginHandoff(identity, handoffId);
    if (!viewerURL || !control) {
      control?.cancel();
      feedback.notify({ tone: 'warning', message: '当前应用无法建立新标签页连接。' });
      return;
    }

    let openedWindow = null;
    try {
      openedWindow = openWithoutSavedAccounts(viewerURL);
    } catch {
      openedWindow = null;
    }
    if (!openedWindow) {
      control.cancel();
      feedback.notify({ tone: 'warning', message: '新标签页被浏览器拦截，右侧应用仍可继续使用。' });
      return;
    }
    try {
      openedWindow.focus?.();
    } catch {
      // The handoff uses BroadcastChannel and does not depend on window.opener.
    }

    const pending = { control, focus, identity, openedWindow };
    artifactViewerHandoffRef.current = pending;
    const viewer = await control.promise;
    if (artifactViewerHandoffRef.current !== pending) return;
    artifactViewerHandoffRef.current = null;

    const currentFocus = activeArtifactFocusRef.current;
    const stillOwnsSidebar = Boolean(currentFocus
      && currentFocus.topic === identity.topicId
      && currentFocus.topic === artifactTopicRef.current
      && currentFocus.topicGeneration === artifactTopicGenerationRef.current
      && currentFocus.agentUid === identity.agentUid
      && currentFocus.artifactId === identity.artifactId
      && currentFocus.displayedVersion === identity.displayedVersion);
    if (!viewer || !stillOwnsSidebar || !sameArtifactPreviewIdentity(viewer, identity)) {
      coordinator.claimSidebar();
      try {
        if (!openedWindow.closed) openedWindow.close();
      } catch {
        // A detached tab will stop heartbeating and expire naturally.
      }
      if (stillOwnsSidebar) {
        feedback.notify({ tone: 'warning', message: '新标签页未能接管应用，右侧应用仍可继续使用。' });
      }
      return;
    }

    setPendingArtifactRefresh(null);
    clearActiveArtifactFocus();
    setPreviewFile(null);
    setActiveArtifactV2App(null);
    setCloudArtifactsAgentUID(0);
    setCloudArtifactsListOpen(false);
    setCloudArtifactsReturnOpen(false);
    setCloudArtifactsTab('files');
  }, [cancelArtifactViewerHandoff, clearActiveArtifactFocus, feedback]);

  const previewCloudArtifact = useCallback((artifact) => {
    setPendingArtifactRefresh(null);
    setPreviewFileWithFocus(createCloudArtifactPreviewFile({
      ...artifact,
      agent_uid: artifact?.agent_uid || cloudArtifactsAgentUID,
    }));
    setCloudArtifactsListOpen(false);
    setCloudArtifactsReturnOpen(true);
  }, [cloudArtifactsAgentUID, setPreviewFileWithFocus]);

  // A card for a gateway application opens the same viewer the sidebar's
  // application list uses, so the conversation and the visitor's identity travel
  // with it. The generic file preview would show the entry point as a stored
  // page and could not hand off to a new tab. "Open in a new page" stays where it
  // already is — in that viewer, which knows the conversation to carry.
  const openArtifactApp = useCallback(async (artifact, { newPage = false, topicId = topic } = {}) => {
    const agentUid = Number(artifact?.agent_uid || artifact?.agentUid || 0);
    const appId = String(artifact?.id || artifact?.artifact_id || '').trim();
    const panelTopic = String(topicId || '');
    if (agentUid <= 0 || !appId || !panelTopic) return;
    // A new tab opens the application's own address: that is the address to show,
    // to bookmark, and to hand to anyone else. Identity arrives on its own, since
    // the platform signs a domain cookie the browser also sends to the gateway
    // host, so no one-shot launch code is needed on this path.
    if (newPage) {
      const destination = String(artifact?.url || '').trim();
      if (!destination) {
        feedback.notify({ tone: 'warning', message: '这个应用暂时没有可打开的地址。' });
        return;
      }
      // The new tab is an ordinary page: it does not carry this conversation's
      // binding, so say so before opening it.
      requestDetach(artifact, () => window.open(destination, '_blank', 'noopener,noreferrer'));
      return;
    }
    const allowed = canReplaceApp(panelTopic, artifact, agentUid);
    if (allowed !== true && !await allowed) return;
    // The record always goes to the conversation the application belongs to.
    // Requests can arrive late (an answer to a message sent before the user
    // switched away), and writing them against whatever conversation is on
    // screen is what made one conversation show another's application.
    writeArtifactPanelEntry(panelTopic, {
      open: true,
      agentUid,
      app: Object.fromEntries(Object.entries(artifact).filter(([key]) => key !== 'handoff')),
      tab: 'gateway',
      returnOpen: false,
    });
    // Only the conversation on screen owns the visible state; for any other one
    // the record above is enough, and it is restored when the user goes there.
    if (panelTopic !== String(topic || '')) return;
    setPendingArtifactRefresh(null);
    setPreviewFile(null);
    clearActiveArtifactFocus();
    setCloudArtifactsAgentUID(agentUid);
    setCloudArtifactsTab('gateway');
    // A fresh object every time: the panel remembers which initialApp it already
    // consumed by identity, so reusing the same reference would silently ignore a
    // second click on the same card after the sidebar was closed.
    setCloudArtifactsInitialApp({ ...artifact });
    setCloudArtifactsReturnOpen(false);
    setCloudArtifactsListOpen(true);
  }, [canReplaceApp, clearActiveArtifactFocus, feedback, requestDetach, topic, writeArtifactPanelEntry]);

  const openArtifactV2InSidebar = useCallback((artifact) => {
    const targetURL = String(artifact?.url || '').trim();
    const panelTopic = String(topic || '');
    if (!artifactV2State.enabled || !targetURL || !panelTopic) return;
    const agentUid = Number(activeArtifactAgentUIDRef.current || cloudArtifactsAgentUID || 0);
    writeArtifactPanelEntry(panelTopic, {
      open: true,
      agentUid,
      app: null,
      tab: 'artifact_v2',
      returnOpen: false,
    });
    setPendingArtifactRefresh(null);
    setPreviewFile(null);
    clearActiveArtifactFocus();
    setCloudArtifactsAgentUID(agentUid);
    setCloudArtifactsTab('artifact_v2');
    setCloudArtifactsInitialApp(null);
    setActiveArtifactV2App({
      topicId: panelTopic,
      id: String(artifact?.id || artifact?.slug || '').trim(),
      slug: String(artifact?.slug || '').trim(),
      title: String(artifact?.title || artifact?.slug || artifact?.id || '').trim(),
      url: targetURL,
      openKey: Date.now(),
    });
    setCloudArtifactsReturnOpen(false);
    setCloudArtifactsListOpen(true);
  }, [artifactV2State.enabled, clearActiveArtifactFocus, cloudArtifactsAgentUID, topic, writeArtifactPanelEntry]);

  const artifactV2Config = useMemo(() => (
    artifactV2State.enabled
      ? {
        enabled: true,
        appDomain: artifactV2State.appDomain,
        apps: artifactV2State.apps,
        onOpen: openArtifactV2InSidebar,
      }
      : null
  ), [artifactV2State.appDomain, artifactV2State.apps, artifactV2State.enabled, openArtifactV2InSidebar]);

  // Open the application the user just named, right away.
  //
  // Waiting for the Agent to answer and then for it to choose a tool makes a
  // one-second intention take a full round trip. The catalogue is already here,
  // so the name in the message is enough: match it locally and open the panel
  // while the reply is still being written.
  //
  // Three guards keep it from feeling jumpy: an application already on screen is
  // not opened again, only one open is in flight at a time, and the open waits a
  // short settle window so a sentence naming two applications lands on one.
  const openMentionedApplication = useCallback(async (text, targetTopic) => {
    const agentUid = Number(activeArtifactAgentUIDRef.current || 0);
    if (!targetTopic || agentUid <= 0) return;

    const alreadyShowing = (appId) => {
      const current = readArtifactPanel(artifactPanelStoreRef.current, targetTopic);
      return Boolean(current.open) && String(current.app?.id || '') === String(appId || '');
    };

    let match = applicationMentionedInText(text, knownArtifactsRef.current);
    if (!match) {
      // A gateway-only application is not in the registry list, so ask the
      // catalogue. This is one request, not a model round trip. The window is
      // this conversation's Agent: a message in somebody else's conversation may
      // name their application, and for the caller's own bots the window is the
      // caller's whole catalogue anyway.
      let apps = [];
      try {
        const response = await api.listArtifactApps(agentUid, { agentWindow: true });
        apps = Array.isArray(response?.apps) ? response.apps : [];
      } catch {
        return;
      }
      match = applicationMentionedInText(text, apps);
    }
    if (!match) return;

    const appId = String(match.id);
    const appEntry = { ...match, agent_uid: agentUid };
    requestedApplicationRef.current = appId;
    // Only one match can ever reach this point, so there is nothing to settle
    // between: waiting first only made the panel arrive later than a click.
    if (alreadyShowing(appId)) return;
    if (mentionOpenInFlightRef.current) return;
    mentionOpenInFlightRef.current = true;
    Promise.resolve(openArtifactApp(appEntry, { topicId: targetTopic }))
      .catch(() => undefined)
      .then(() => { mentionOpenInFlightRef.current = false; });
  }, [openArtifactApp]);

  const captureArtifactMessageContext = useCallback(async () => {    const focus = activeArtifactFocusRef.current;
    const topicGeneration = artifactTopicGenerationRef.current;
    const empty = { contextRef: '' };
    const localFocusValid = Boolean(focus
      && focus.topic === topic
      && focus.topicGeneration === topicGeneration
      && artifactTopicRef.current === topic
      && activeTopicRef.current === topic
      && focus.agentUid === activeArtifactAgentUIDRef.current);

    if (localFocusValid) {
      const binding = activeArtifactFrameRef.current;
      const hasMatchingBinding = artifactBindingMatchesFocus(binding, focus);
      let pageContext = null;
      if (hasMatchingBinding) {
        pageContext = await requestArtifactPageContext(binding, focus.artifactRef);
      }

      if (activeArtifactFocusRef.current !== focus
        || (hasMatchingBinding && activeArtifactFrameRef.current !== binding)
        || artifactTopicRef.current !== topic
        || artifactTopicGenerationRef.current !== topicGeneration
        || activeTopicRef.current !== topic
        || activeArtifactAgentUIDRef.current !== focus.agentUid) return empty;

      let response;
      try {
        response = await api.createArtifactContextSnapshot({
          topic_id: topic,
          artifact_ref: focus.artifactRef,
          ...(pageContext ? { page_context: pageContext } : {}),
        }, { timeoutMs: ARTIFACT_SNAPSHOT_TIMEOUT_MS });
      } catch {
        return empty;
      }
      const contextRef = artifactContextRefFromSnapshot(response);
      if (!contextRef) return empty;
      const snapshot = {
        contextRef,
        topic,
        topicGeneration,
        agentUid: focus.agentUid,
        artifactId: focus.artifactId,
      };
      if (activeArtifactFocusRef.current !== focus
        || artifactTopicRef.current !== topic
        || artifactTopicGenerationRef.current !== topicGeneration
        || activeTopicRef.current !== topic
        || activeArtifactAgentUIDRef.current !== focus.agentUid) {
        invalidateArtifactSnapshot(snapshot);
        return empty;
      }
      activeArtifactSnapshotRef.current = snapshot;
      return { contextRef };
    }

    const coordinator = artifactPreviewCoordinatorRef.current;
    const viewer = coordinator?.getActiveViewer();
    if (!viewer
      || viewer.topicId !== topic
      || viewer.agentUid !== activeArtifactAgentUIDRef.current
      || artifactTopicRef.current !== topic
      || activeTopicRef.current !== topic) return empty;
    const contextRef = await coordinator.requestContext(viewer);
    if (!contextRef) return empty;
    const currentViewer = coordinator.getActiveViewer(viewer);
    if (!currentViewer
      || currentViewer.viewerId !== viewer.viewerId
      || !sameArtifactPreviewIdentity(currentViewer, viewer)
      || artifactTopicRef.current !== topic
      || artifactTopicGenerationRef.current !== topicGeneration
      || activeTopicRef.current !== topic
      || activeArtifactAgentUIDRef.current !== viewer.agentUid) {
      invalidateArtifactSnapshot({ contextRef });
      return empty;
    }
    return { contextRef };
  }, [invalidateArtifactSnapshot, topic]);

  const previewAgentFile = useCallback((file) => {
    setPendingArtifactRefresh(null);
    setPreviewFileWithFocus({
      type: file.type,
      name: file.name,
      url: file.url,
      file_key: file.file_key,
      thumbnail: file.thumbnail,
      width: file.width,
      height: file.height,
      mime_type: file.mime_type,
      size: file.size,
      annotation_source: {
        topic_id: file.topic_id,
        message_id: file.message_id,
        attachment_index: file.block_index,
      },
    });
    setCloudArtifactsListOpen(false);
    setCloudArtifactsReturnOpen(true);
  }, [setPreviewFileWithFocus]);

  const returnToCloudArtifacts = useCallback(() => {
    setPendingArtifactRefresh(null);
    clearActiveArtifactFocus();
    setPreviewFile(null);
    setCloudArtifactsListOpen(true);
    setCloudArtifactsReturnOpen(false);
  }, [clearActiveArtifactFocus]);

  const clearRuntimePlan = useCallback(() => {
    if (runtimePlanClearTimer.current) {
      clearTimeout(runtimePlanClearTimer.current);
      runtimePlanClearTimer.current = null;
    }
    runtimePlanRef.current = null;
    setRuntimePlan(null);
  }, []);

  const applyRuntimePlan = useCallback((plan) => {
    if (runtimePlanClearTimer.current) {
      clearTimeout(runtimePlanClearTimer.current);
      runtimePlanClearTimer.current = null;
    }
    if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
      runtimePlanRef.current = null;
      setRuntimePlan(null);
      return;
    }
    runtimePlanRef.current = plan;
    setRuntimePlan(plan);
  }, []);

  const clearCompletedRuntimePlanSoon = useCallback(() => {
    if (!isRuntimePlanComplete(runtimePlanRef.current)) return;
    if (runtimePlanClearTimer.current) {
      clearTimeout(runtimePlanClearTimer.current);
    }
    runtimePlanClearTimer.current = setTimeout(() => {
      runtimePlanRef.current = null;
      runtimePlanClearTimer.current = null;
      setRuntimePlan(null);
    }, 1800);
  }, []);

  useEffect(() => () => {
    invalidateArtifactSnapshot();
    questionIndexRequestRef.current += 1;
    questionIndexAbortControllerRef.current?.abort();
    questionJumpAbortControllerRef.current?.abort();
    if (runtimePlanClearTimer.current) {
      clearTimeout(runtimePlanClearTimer.current);
    }
    if (liveWorkingTimer.current) {
      clearTimeout(liveWorkingTimer.current);
    }
    if (peerTypingTimer.current) {
      clearTimeout(peerTypingTimer.current);
      peerTypingTimer.current = null;
    }
  }, [invalidateArtifactSnapshot]);

  // Reset all conversation state before the next title can paint.
  useLayoutEffect(() => {
    if (!topic) return;
    clearChatAttachmentDrag();
    setShowCommandPalette(false);
    historyAbortControllerRef.current?.abort();
    olderHistoryAbortControllerRef.current?.abort();
    galleryAbortControllerRef.current?.abort();
    galleryAbortControllerRef.current = null;
    setPreviewImageId('');
    setPreviewGroups(null);
    setOlderGalleryItems([]);
    setGalleryHasMore(false);
    setGalleryLoading(false);
    setGalleryStatus('');
    questionIndexAbortControllerRef.current?.abort();
    questionJumpAbortControllerRef.current?.abort();
    groupMembersRequestRef.current += 1;
    peerProfileRequestRef.current += 1;
    invalidateArtifactSnapshot();
    activeTopicRef.current = topic;
    previewResolveTokenRef.current += 1;
    setPendingAppOpenMessage(null);
    activeArtifactFocusRef.current = null;
    activeArtifactFrameRef.current = null;
    setInput(readComposerInputDraft(composerDraftStoreRef.current, topic));
    const cacheKey = historyCacheKey(user.uid, topic);
    const cachedHistory = historyCacheRef.current.get(cacheKey);
    const cachedQuestionIndex = questionIndexCacheRef.current.get(cacheKey);
    const tail = cachedHistory?.tail;
    setOpeningRows(tail && tail.width === window.innerWidth && tail.height === window.innerHeight
      && tail.last === cachedHistory.messages.at(-1) ? tail.count : INITIAL_HISTORY_ROWS);
    const initialReply = takeInitialAgentReply?.(topic);
    const sent = initialReply?.message;
    const targetMessageId = messageLocationRequest?.topicId === topic
      ? Number(messageLocationRequest.messageId) || 0
      : 0;
    const firstMessage = sent?.topic_id === topic && sameUID(sent.from_uid, user.uid)
      && !cachedHistory && !targetMessageId ? sent : null;
    firstTurnMotionRef.current = firstMessage ? initialReply.motion : null;
    // The selected Agent is known even when the first send has no local preview.
    // Its typing event can arrive before either roster request completes.
    const firstAgentUid = parseUid(initialReply?.agentUid);
    setFirstResponder(firstAgentUid ? {
      ...initialReply.agent, uid: firstAgentUid, hasPreview: Boolean(firstMessage),
    } : null);
    setMessagesTopic(topic);
    setMessages(cachedHistory?.messages || (firstMessage ? [firstMessage] : []));
    setQuestionIndexItems(cachedQuestionIndex?.items || []);
    setQuestionIndexHasMore(Boolean(cachedQuestionIndex?.hasMore));
    setQuestionIndexLimitReached(Boolean(cachedQuestionIndex?.limitReached));
    setQuestionIndexLoading(false);
    questionIndexLoadingRef.current = false;
    const attachmentDraft = readComposerAttachmentDraft(composerDraftStoreRef.current, topic);
    pendingAttachmentsRef.current = attachmentDraft;
    setPendingAttachments(attachmentDraft);
    setIsDragActive(false);
    dragDepthRef.current = 0;
    if (peerTypingTimer.current) {
      clearTimeout(peerTypingTimer.current);
      peerTypingTimer.current = null;
    }
    setTypingPeerUid(null);
    setShowMentionPicker(false);
    setMentionFilter('');
    setMentionActiveIndex(0);
    mentionRangeRef.current = null;
    clearRuntimePlan();
    setReplyTo(readComposerReplyDraft(composerDraftStoreRef.current, topic));
    // The application panel belongs to the conversation that opened it: park the
    // outgoing conversation's panel state and bring back the incoming one's,
    // instead of closing it as if the user had asked to close it.
    {
      const previousTopic = previousPanelTopicRef.current;
      if (previousTopic && previousTopic !== topic) {
        writeArtifactPanelEntry(previousTopic, activeArtifactPanelRef.current);
      }
      previousPanelTopicRef.current = topic;
      artifactPanelMirrorTopicRef.current = topic;
      const restored = readArtifactPanel(artifactPanelStoreRef.current, topic);
      const returning = previousTopic !== topic && !restored.open && !pendingPanelRequest
        && messageLocationRequest?.topicId !== topic;
      setPreviewFile(returning
        ? restoreAttachment(previewBookmarks.current.get(topic), topic, cachedHistory?.messages)
        : null);
      activeArtifactPanelRef.current = restored;
      setCloudArtifactsAgentUID(restored.agentUid);
      setCloudArtifactsListOpen(restored.open);
      setCloudArtifactsReturnOpen(restored.returnOpen);
      setCloudArtifactsTab(restored.tab);
      setCloudArtifactsInitialApp(restored.app);
      setArtifactPanelVersion((current) => current + 1);
    }
    const cachedGroupProfile = isGroup && groupId
      ? groupProfileCacheRef.current.get(String(groupId))
      : null;
    setMembers(cachedGroupProfile?.members || []);
    setGroupInfo(cachedGroupProfile?.group || null);
    setPeerProfile(null);
    setHistoryLoaded(Boolean(cachedHistory || firstMessage));
    setHistoryError('');
    setOlderHistoryError('');
    setAutoHistoryLimitReached(false);
    autoHistoryPageCountRef.current = 0;
    historyOffsetRef.current = cachedHistory?.offset || 0;
    historyBeforeIDRef.current = cachedHistory?.nextBeforeID || 0;
    hasMoreHistoryRef.current = Boolean(cachedHistory?.hasMore);
    previousScrollRef.current = null;
    pendingOlderHistoryAnchorRef.current = null;
    loadingOlderRef.current = false;
    olderHistoryPinnedRef.current = false;
    questionIndexRequestRef.current += 1;
    const explicitTarget = messageLocationRequest?.topicId === topic && Number(messageLocationRequest.messageId) > 0;
    const reading = !explicitTarget && readingAnchors.get(cacheKey);
    restoringReading.current = reading || null;
    readingStepsId.current = null;
    stickToBottomRef.current = !reading;
    lastTimelineScrollTopRef.current = 0;
    setHasMoreHistory(Boolean(cachedHistory?.hasMore));
    setLoadingOlder(false);
    setIsStopRequested(false);
    setLiveWorkingKey('');
    waitingTurn.current = null;
    setAwaitingAgentUid(initialReply && !historyIncludesAgentReply(cachedHistory?.messages, initialReply)
      ? firstAgentUid : 0);
    setConversationActivity({});
    setConversationStops([]);
    setConversationTasks({});
    setConversationNotice('');
    if (liveWorkingTimer.current) {
      clearTimeout(liveWorkingTimer.current);
      liveWorkingTimer.current = null;
    }
    setAttachmentStatus(null);
    setAttachmentMenuOpen(false);
    setPhoneUploadDialogOpen(false);
    const restoredPhoneUploadSession = readComposerPhoneUploadSession(
      composerDraftStoreRef.current,
      topic,
    );
    setPhoneUploadSession(restoredPhoneUploadSession);
    setPhoneUploadError('');
    phoneUploadSessionRef.current = restoredPhoneUploadSession;
    phoneUploadTopicRef.current = restoredPhoneUploadSession ? topic : '';
    phoneUploadSyncRef.current = null;
    phoneUploadFileKeysRef.current = new Set();
    setHighlightedMessageId(targetMessageId);
    const readingId = reading && !cachedHistory?.messages?.some(row => String(historyMessageID(row)) === reading.messageID)
      ? Number(reading.messageID) || 0 : 0;
    loadHistory(topic, targetMessageId || readingId, { workbenchSource: fromPersonalHome || Boolean(readingId),
      initialReply, firstMessage });
    if (isGroup && groupId) {
      loadGroupMembers();
    } else {
      // Keep profile IO behind the roster load while the visible state is
      // reset in this layout pass.
      queueMicrotask(() => { if (activeTopicRef.current === topic) loadPeerProfile(); });
    }
    // Read on navigation intent, after skipped rows have taken their real
    // heights and before React replaces the outgoing conversation's DOM.
    const snapshotReading = event => {
      if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
      const timeline = timelineRef.current;
      if (!timeline || stickToBottomRef.current || timeline.contains(event.target)) return;
      readingSnapshot.current = captureTimelineReadingAnchor(timeline);
    };
    document.addEventListener('pointerdown', snapshotReading, true);
    document.addEventListener('keydown', snapshotReading, true);
    return () => {
      document.removeEventListener('pointerdown', snapshotReading, true);
      document.removeEventListener('keydown', snapshotReading, true);
      cancelReadingFrame();
      const timeline = timelineRef.current;
      const saved = readingSnapshot.current;
      readingSnapshot.current = null;
      readingAnchors.delete(cacheKey);
      if (timeline && !stickToBottomRef.current) {
        // Descendants may have been replaced before the parent cleanup runs.
        readingAnchors.set(cacheKey, saved || captureTimelineReadingAnchor(timeline));
        if (readingAnchors.size > 40) readingAnchors.delete(readingAnchors.keys().next().value);
      }
      historyAbortControllerRef.current?.abort();
      olderHistoryAbortControllerRef.current?.abort();
      newerHistoryAbortControllerRef.current?.abort();
      galleryAbortControllerRef.current?.abort();
      questionIndexAbortControllerRef.current?.abort();
      questionJumpAbortControllerRef.current?.abort();
    };
  }, [groupId, invalidateArtifactSnapshot, isGroup, topic, user.uid, messageLocationRequest?.requestId, takeInitialAgentReply, readingAnchors, cancelReadingFrame]);

  const openPanelRequest = useCallback((cloudArtifactsRequest, agentUID) => {
    clearActiveArtifactFocus();
    setPreviewFile(null);
    setCloudArtifactsAgentUID(agentUID);
    setCloudArtifactsTab(cloudArtifactsRequest.initialTab || 'files');
    setPreviewExpanded(false);
    setCloudArtifactsInitialApp(cloudArtifactsRequest.app || null);
    pendingGatewayAnnotationStartRef.current = cloudArtifactsRequest.startAnnotation && cloudArtifactsRequest.app?.id
      ? { topicId: topic, appId: String(cloudArtifactsRequest.app.id), agentUid: agentUID,
        authRevision: getAuthRevision(), token: getToken() }
      : null;
    if (cloudArtifactsRequest.file) {
      previewAgentFile(cloudArtifactsRequest.file);
    } else {
      setCloudArtifactsListOpen(true);
      setCloudArtifactsReturnOpen(false);
      // A request can arrive right after the conversation switched; record it
      // against the conversation it was addressed to, not whatever is on screen.
      writeArtifactPanelEntry(topic, {
        open: true,
        agentUid: agentUID,
        app: cloudArtifactsRequest.app || null,
        tab: cloudArtifactsRequest.initialTab || 'files',
        returnOpen: false,
      });
    }
  }, [clearActiveArtifactFocus, previewAgentFile, topic, writeArtifactPanelEntry]);

  useEffect(() => {
    if (!cloudArtifactsRequest?.requestId) return;
    if (cloudArtifactsRequest.topicId && cloudArtifactsRequest.topicId !== topic) return;
    const agentUID = Number(cloudArtifactsRequest.agentUid || 0);
    const allowed = canReplaceApp(topic, cloudArtifactsRequest.app, agentUID);
    onCloudArtifactsRequestConsumed?.(cloudArtifactsRequest.requestId);
    if (allowed === true) openPanelRequest(cloudArtifactsRequest, agentUID);
    else if (allowed) void allowed.then(confirmed => {
      if (confirmed) openPanelRequest(cloudArtifactsRequest, agentUID);
    });
  }, [canReplaceApp, cloudArtifactsRequest, onCloudArtifactsRequestConsumed, openPanelRequest, topic]);

  useEffect(() => {
    const preventBrowserFileOpen = (event) => {
      if (hasFileDrag(event.dataTransfer)) {        event.preventDefault();
      }
      if (event.type === 'drop') clearChatAttachmentDrag();
    };
    const resetDragState = () => {
      clearChatAttachmentDrag();
      dragDepthRef.current = 0;
      setIsDragActive(false);
    };

    window.addEventListener('dragover', preventBrowserFileOpen);
    window.addEventListener('drop', preventBrowserFileOpen);
    window.addEventListener('dragend', resetDragState);
    window.addEventListener('blur', resetDragState);
    return () => {
      window.removeEventListener('dragover', preventBrowserFileOpen);
      window.removeEventListener('drop', preventBrowserFileOpen);
      window.removeEventListener('dragend', resetDragState);
      window.removeEventListener('blur', resetDragState);
    };
  }, []);

  const loadGroupMembers = async () => {
    const requestID = ++groupMembersRequestRef.current;
    const requestTopic = topic;
    const requestGroupID = groupId;
    try {
      const res = await api.getGroupInfo(requestGroupID);
      if (requestID !== groupMembersRequestRef.current || activeTopicRef.current !== requestTopic) return;
      const cachedProfile = groupProfileCacheRef.current.get(String(requestGroupID));
      const nextMembers = Array.isArray(res.members)
        ? res.members
        : (cachedProfile?.members || []);
      const nextGroup = res.group || cachedProfile?.group || null;
      cacheGroupProfile(groupProfileCacheRef.current, String(requestGroupID), {
        members: nextMembers,
        group: nextGroup,
      });
      setMembers(nextMembers);
      setGroupInfo(nextGroup);
      if (nextGroup) onDeviceGroupLoaded?.(requestTopic, nextGroup, nextMembers);
    } catch (e) {
      // Cached members, the Agent roster, and message metadata keep sender identity
      // stable while group details are temporarily unavailable.
    }
  };

  const loadPeerProfile = async () => {
    const requestID = ++peerProfileRequestRef.current;
    const requestTopic = topic;
    try {
      const [left, right] = requestTopic.replace('p2p_', '').split('_').map((n) => parseInt(n, 10));
      const peerId = left === parseUid(user.uid) ? right : left;
      const [friendsRes, agentsRes] = await Promise.all([
        api.getFriends().catch(() => ({})),
        api.getAgents ? api.getAgents().catch(() => ({})) : Promise.resolve({}),
      ]);
      const friends = friendsRes.friends || [];
      const agents = agentsRes.agents || [];
      const friendPeer = friends.find((friend) => sameUID(friend.id, peerId));
      const agentPeer = agents.find((agent) => sameUID(agent.uid || agent.id, peerId));
      const peer = agentPeer ? { ...friendPeer, ...agentPeer } : friendPeer;
      if (requestID !== peerProfileRequestRef.current || activeTopicRef.current !== requestTopic) return;
      if (peer) setPeerProfile(peer);
    } catch (e) {
    }
  };

  const markLiveWorking = useCallback((message) => {
    const key = workingMessageKey(message);
    setLiveWorkingKey(key);
    if (liveWorkingTimer.current) clearTimeout(liveWorkingTimer.current);
    liveWorkingTimer.current = setTimeout(() => {
      liveWorkingTimer.current = null;
      setLiveWorkingKey('');
    }, TYPING_TIMEOUT_MS);
  }, []);

  const clearLiveWorking = useCallback(() => {
    if (liveWorkingTimer.current) clearTimeout(liveWorkingTimer.current);
    liveWorkingTimer.current = null;
    setLiveWorkingKey('');
  }, []);

  const handleArtifactResultRequest = useCallback(async (value) => {
    const delivery = normalizeArtifactResultDelivery(value);
    if (!delivery) return;
    if (delivery.taskId) {
      // Gateway apps deliberately have no composer focus/context snapshot.
      // Result-sink deliveries must carry task_id; persistent task outputs use
      // the Runtime host/state path. Context-only deliveries remain preview-only.
      await artifactTaskHostRef.current?.handleResultDelivery(value);
      return;
    }

    const snapshot = activeArtifactSnapshotRef.current;
    const focus = activeArtifactFocusRef.current;
    const binding = activeArtifactFrameRef.current;
    if (!snapshot || snapshot.contextRef !== delivery.contextRef
      || snapshot.topic !== delivery.topicId
      || snapshot.topicGeneration !== artifactTopicGenerationRef.current
      || snapshot.agentUid !== delivery.agentUid
      || snapshot.artifactId !== delivery.artifactId
      || !focus || focus.topic !== delivery.topicId
      || focus.topicGeneration !== artifactTopicGenerationRef.current
      || focus.agentUid !== delivery.agentUid
      || focus.artifactId !== delivery.artifactId
      || focus.displayedVersion !== delivery.displayedVersion
      || activeTopicRef.current !== delivery.topicId
      || activeArtifactAgentUIDRef.current !== delivery.agentUid
      || !artifactBindingMatchesFocus(binding, focus)) return;

    const receipt = await requestArtifactResultApply(binding, delivery);
    if (!receipt) return;
    if (activeArtifactSnapshotRef.current !== snapshot
      || activeArtifactFocusRef.current !== focus
      || activeArtifactFrameRef.current !== binding
      || artifactTopicGenerationRef.current !== snapshot.topicGeneration
      || activeTopicRef.current !== delivery.topicId
      || activeArtifactAgentUIDRef.current !== delivery.agentUid
      || !artifactBindingMatchesFocus(activeArtifactFrameRef.current, focus)) return;
    wsSendArtifactResultReceipt({
      type: 'receipt',
      origin_node_id: delivery.originNodeId,
      ...(delivery.contextRef ? { context_ref: delivery.contextRef } : {}),
      ...(delivery.taskId ? { task_id: delivery.taskId } : {}),
      writeback_ref: delivery.writebackRef,
      topic_id: delivery.topicId,
      agent_uid: String(delivery.agentUid),
      artifact_id: delivery.artifactId,
      displayed_version: delivery.displayedVersion,
      result_id: delivery.resultId,
      receipt,
    });
  }, []);

  // Agents may stream one delta per token and the server forwards each one, so
  // applying every delta re-rendered and regrouped the whole timeline many
  // times per frame. The first delta after a quiet frame is applied at once;
  // further deltas wait for the next animation frame and are applied together.
  // Any other message for the conversation flushes the buffer first, so the
  // order of updates is unchanged. Deltas are dropped if their topic closed.
  const streamDeltaBufferRef = useRef({ topic: '', deltas: [], frame: 0, timer: 0 });
  const cancelStreamDeltaFrame = useCallback(() => {
    const buffer = streamDeltaBufferRef.current;
    if (buffer.frame) cancelAnimationFrame(buffer.frame);
    if (buffer.timer) clearTimeout(buffer.timer);
    buffer.frame = 0;
    buffer.timer = 0;
  }, []);
  const flushStreamDeltas = useCallback(() => {
    const buffer = streamDeltaBufferRef.current;
    cancelStreamDeltaFrame();
    if (buffer.deltas.length === 0) return false;
    const deltas = buffer.deltas;
    buffer.deltas = [];
    if (buffer.topic !== activeTopicRef.current) return false;
    setMessages((prev) => deltas.reduce((current, delta) => upsertStreamingMessage(current, delta), prev));
    return true;
  }, [cancelStreamDeltaFrame]);
  const scheduleStreamDeltaFrame = useCallback(() => {
    const buffer = streamDeltaBufferRef.current;
    const onFrame = () => {
      buffer.frame = 0;
      buffer.timer = 0;
      // Keep the window open while deltas keep arriving.
      if (flushStreamDeltas()) scheduleStreamDeltaFrame();
    };
    // Hidden tabs do not run animation frames.
    if (typeof requestAnimationFrame === 'function' && document.visibilityState !== 'hidden') {
      buffer.frame = requestAnimationFrame(onFrame);
    } else {
      buffer.timer = setTimeout(onFrame, 100);
    }
  }, [flushStreamDeltas]);
  const queueStreamDelta = useCallback((delta) => {
    const buffer = streamDeltaBufferRef.current;
    if (buffer.topic !== delta.topic) {
      cancelStreamDeltaFrame();
      buffer.deltas = [];
      buffer.topic = delta.topic;
    }
    if (buffer.frame || buffer.timer) {
      buffer.deltas.push(delta);
      return;
    }
    setMessages((prev) => upsertStreamingMessage(prev, delta));
    scheduleStreamDeltaFrame();
  }, [cancelStreamDeltaFrame, scheduleStreamDeltaFrame]);
  useEffect(() => () => {
    cancelStreamDeltaFrame();
    streamDeltaBufferRef.current.deltas = [];
  }, [cancelStreamDeltaFrame]);

  // Listen for incoming WebSocket messages
  useEffect(() => {
    const unsub = onWSMessage((msg) => {
      if (msg.data?.topic && sameUID(msg.data.from, user.uid)) {
        const delivery = deliveries.current.get(msg.data.topic);
        const seq = Number(msg.data.seq_id || msg.data.seq);
        const clientId = msg.data.client_msg_id || msg.data.metadata?.client_msg_id;
        if (delivery && seq > 0 && (clientId
          ? delivery.clientId === clientId
          : seq > delivery.after && delivery.content === getComparableContent(msg.data.content)
            && delivery.reply === Number(msg.data.reply_to || 0))) {
          delivery.ack = { seq_id: seq };
        }
      }
      const taskStatus = msg.task_status || msg.ctrl?.params?.task_status;
      if (taskStatus?.topic_id === topic && taskStatus.source_uid && taskStatus.run_id
        && ['running', 'waiting', 'completed', 'failed', 'cancelled', 'stale', 'idle'].includes(taskStatus.state)) {
        setConversationConnection(current => current === 'reconnecting' ? 'connected' : current);
        setConversationTasks(current => pruneConversationTasks(mergeConversationTaskStatus(current, taskStatus, topic)));
        if (['running', 'waiting'].includes(taskStatus.state)) markConversationActivity(taskStatus.source_uid, taskStatus.run_id);
        else if (taskStatus.state !== 'idle' && Number.isFinite(Date.parse(taskStatus.updated_at))
          && !(waitingTurn.current && sameUID(waitingTurn.current.uid, taskStatus.source_uid)
            && (waitingTurn.current.previousRuns.has(taskStatus.run_id)
              || Date.parse(taskStatus.updated_at) < waitingTurn.current.startedAt))) {
          setAwaitingAgentUid(uid => sameUID(uid, taskStatus.source_uid) ? 0 : uid);
          setTypingPeerUid(uid => sameUID(uid, taskStatus.source_uid) ? null : uid);
        }
      }
      if (msg._type === 'ws_close' || msg._type === 'ws_auth_expired') {
        connectionRevision.current += 1;
        setConversationConnection('disconnected');
        setConversationActivity({});
      } else if (msg._type === 'ws_open') {
        const revision = ++connectionRevision.current;
        setConversationTaskRevision(current => current + 1);
        if (!historyAroundRef.current && activeTopicRef.current === topic) {
          setConversationConnection(current => current === 'connected' ? current : 'reconnecting');
          const generation = historyRequestRef.current;
          api.getMessages(topic, PAGE_SIZE, 0, true, 0, { timeoutMs: HISTORY_REQUEST_TIMEOUT_MS })
            .then(res => {
              if (connectionRevision.current !== revision || generation !== historyRequestRef.current
                || activeTopicRef.current !== topic || historyAroundRef.current) return;
              const { visibleMessages } = normalizeHistoryMessages(res.messages || []);
              if (!visibleMessages.length) return;
              const previous = latestMessagesRef.current;
              const latestId = previous.reduce((id, row) => row._pending ? id : Math.max(id, historyMessageID(row)), 0);
              const newer = visibleMessages.filter(row => historyMessageID(row) > latestId);
              if (!newer.length) return;
              updateTopicSeq(topic, Math.max(...newer.map(historyMessageID)));
              setMessages(current => mergeMessages(newer, current));
              setAwaitingAgentUid(uid => newer.some(row => sameUID(row.from_uid, uid) && isDeliveredAgentReply(row)) ? 0 : uid);
            }).catch(() => {}) // WS history replay remains available.
            .finally(() => {
              // The socket is already open even when REST has no new rows or fails.
              // A later disconnect or reconnect owns the connection state.
              if (connectionRevision.current === revision) setConversationConnection('connected');
            });
        } else {
          setConversationConnection('connected');
        }
        gatewayWebMcpHostRef.current?.handleWSOpen();
        artifactV2UiBridgeHostRef.current?.handleWSOpen();
      }
      if (msg.data?.metadata?.stream_event === 'task_control') return;
      if (msg.artifact_result) {
        void handleArtifactResultRequest(msg.artifact_result);
      }
      if (msg.artifact_webmcp) {
        const v2Bridge = artifactV2UiBridgeHostRef.current;
        const legacyBridge = gatewayWebMcpHostRef.current;
        if (v2Bridge?.matchesServerMessage(msg.artifact_webmcp)) {
          v2Bridge.handleServerMessage(msg.artifact_webmcp);
        } else if (legacyBridge?.active) {
          legacyBridge.handleServerMessage(msg.artifact_webmcp);
        } else if (v2Bridge?.active) {
          v2Bridge.handleServerMessage(msg.artifact_webmcp);
        } else {
          legacyBridge?.handleServerMessage(msg.artifact_webmcp);
        }
      }
      if (
        isGroup
        && groupId
        && msg.pres?.topic === topic
        && GROUP_MEMBER_REFRESH_EVENTS.has(msg.pres.what)
      ) {
        loadGroupMembers();
      }

      // New message from server
      if (msg.data && msg.data.topic === topic) {
        if (!isStreamDelta(msg.data)) flushStreamDeltas();
        if (isStreamCancel(msg.data)) {
          if (msg.data.metadata?.control === 'reply_preview') {
            const streamId = getStreamId(msg.data);
            const sender = parseUid(msg.data.from);
            if (streamId) {
              setMessages(previous => previous.filter(message => !message._streaming
                || message._stream_id !== streamId || !sameUID(message.from_uid, sender)));
            }
            return;
          }
          // A cancel control (including server fanout) is not a terminal runtime receipt.
          setConversationStops((current) => {
            const next = [...current, {
              uid: parseUid(msg.data.metadata?.target_bot_uid || msg.data.from),
              state: 'interrupted', streamId: getStreamId(msg.data),
            }];
            return next.length > CONVERSATION_STOPS_MAX ? next.slice(-CONVERSATION_STOPS_MAX) : next;
          });
          const streamId = getStreamId(msg.data);
          if (streamId) {
            setMessages((prev) => prev.filter((message) => message._stream_id !== streamId));
          }
          clearRuntimePlan();
          clearLiveWorking();
          clearTimeout(peerTypingTimer.current);
          setTypingPeerUid(null);
          setAwaitingAgentUid(0);
          return;
        }

        const incomingRuntimePlan = runtimePlanFromMessage(msg.data);
        if (incomingRuntimePlan) {
          markConversationActivity(msg.data.from, assistantReplyTurnKey(msg.data));
          setConversationConnection('connected');
          applyRuntimePlan(incomingRuntimePlan);
          if (isRuntimePlanComplete(incomingRuntimePlan)) {
            clearCompletedRuntimePlanSoon();
          }
          return;
        }

        if (isStreamDelta(msg.data)) {
          const fromUid = parseUid(msg.data.from);
          const streamId = getStreamId(msg.data);
          const delta = streamDeltaText(msg.data.content);
          if (streamId && delta) {
            if (!sameUID(fromUid, user.uid)) {
              markConversationActivity(fromUid, assistantReplyTurnKey(msg.data));
              setConversationConnection('connected');
            }
            queueStreamDelta({
              streamId,
              topic,
              fromUid,
              content: delta,
              metadata: msg.data.metadata || null,
            });
          }
          return;
        }

        const fromUid = parseUid(msg.data.from);
        const serverMsg = normalizeIncomingMessage({
          id: msg.data.seq_id || msg.data.seq,
          seq_id: msg.data.seq_id || msg.data.seq,
          topic_id: msg.data.topic,
          from_uid: fromUid,
          from_name: msg.data.from,
          content: msg.data.content,
          content_blocks: msg.data.content_blocks,
          mode: msg.data.mode,
          _liveDelivery: true,
          client_msg_id: msg.data.client_msg_id || msg.data.metadata?.client_msg_id,
          mentions: msg.data.mentions,
          role: msg.data.role,
          type: msg.data.type,
          metadata: msg.data.metadata || null,
          msg_type: msg.data.msg_type || msg.data.type || 'text',
          reply_to: msg.data.reply_to || 0,
          created_at: msg.data.created_at || msg.data.ts || new Date().toISOString(),
          ...(liquidConversation && !sameUID(fromUid, user.uid) ? { _replyArrival: {} } : {}),
        });
        if (serverMsg.type !== 'wiki_injection') {
          if (isWorkingMessage(serverMsg)) markLiveWorking(serverMsg);
          if (!sameUID(fromUid, user.uid)) {
            markConversationActivity(fromUid, assistantReplyTurnKey(serverMsg));
            setConversationConnection('connected');
          }
        }

        setMessages((prev) => {
          const streamId = getStreamId(serverMsg);
          if (streamId) {
            const streamIdx = prev.findIndex((m) => m._stream_id === streamId && sameUID(m.from_uid, fromUid));
            if (streamIdx !== -1) {
              const next = [...prev];
              next[streamIdx] = { ...serverMsg, _replyArrival: prev[streamIdx]._replyArrival || serverMsg._replyArrival };
              return mergeMessages([], next);
            }
          }
          // Deduplicate by seq ID
          const existing = prev.find((m) => m.id === serverMsg.id);
          if (existing) {
            if (!liquidConversation) return prev;
            // Replayed snapshots update the same record; retain its timeline timestamp.
            return mergeMessages(prev, [{ ...serverMsg, _replyArrival: existing._replyArrival, created_at: existing.created_at }]);
          }
          // If this is our own message echoed back, replace the optimistic entry
          if (sameUID(fromUid, user.uid)) {
            const mergedEcho = mergeOwnServerEcho(prev, serverMsg, user.uid);
            if (mergedEcho) return mergedEcho;
          }
          return mergeMessages(prev, [serverMsg]);
        });
        const waiting = waitingTurn.current;
        if (waiting && sameUID(fromUid, waiting.uid)
          && (historyMessageID(serverMsg) <= waiting.after || waiting.previousRuns.has(assistantReplyTurnKey(serverMsg)))) return;
        if (sameUID(fromUid, user.uid) && isFinalTextMessage(serverMsg)) {
          clearRuntimePlan();
        } else if (!sameUID(fromUid, user.uid) && isFinalTextMessage(serverMsg)) {
          clearRuntimePlan();
          clearLiveWorking();
        }
        if (!sameUID(fromUid, user.uid) && isDeliveredAgentReply(serverMsg)) {
          if (waiting && sameUID(fromUid, waiting.uid)) waitingTurn.current = null;
          setTypingPeerUid(uid => sameUID(uid, fromUid) ? null : uid);
          setAwaitingAgentUid(uid => sameUID(uid, fromUid) ? 0 : uid);
        }
        updateTopicSeq(topic, serverMsg.id);

        // An Agent pointing back at an element inside one of its gateway
        // applications arrives as ordinary message metadata
        // (catsco.gateway-annotation-reply.v1). It is forwarded to the live
        // annotation bridge only while that exact app is still bound and its
        // handshake is ready; a reply arriving before the frame is up is a
        // stale visual hint and is dropped rather than replayed later.
        if (!sameUID(fromUid, user.uid) && serverMsg.metadata?.gateway_annotation_reply) {
          // The bridge only honours point-backs authored by the agent the
          // bound app belongs to; any other sender's key is ignored here.
          gatewayAnnotationHostRef.current?.reply?.(serverMsg.metadata.gateway_annotation_reply, fromUid);
        }

        // An Agent asking the viewer to open one of its applications arrives as
        // one ordinary message. It is only parked here: whether the request is
        // allowed depends on which Agent owns this conversation, which the
        // consuming effect resolves against the Agent roster.
        if (!sameUID(fromUid, user.uid) && serverMsg.metadata?.app_open) {
          setPendingAppOpenMessage({ message: serverMsg, topic });
        } else if (!sameUID(fromUid, user.uid) && isFinalTextMessage(serverMsg)) {
          // An Agent that cannot send the structured command still answers with
          // the application's own address in its reply — that is what the card in
          // the message is built from. If it names the application the user asked
          // for, the panel opens now.
          //
          // Decided here, once, with no state. Parking the reply and letting an
          // effect act on it re-rendered the whole conversation twice per
          // delivery, and a replayed reply parked it again: that is what made
          // both the cards and the message text flicker three or four times.
          const cardKey = appOpenMessageKey(serverMsg);
          const cardText = String(serverMsg.content || '');
          if (cardKey && /https?:\/\//i.test(cardText) && !appCardHandledKeysRef.current.has(cardKey)) {
            appCardHandledKeysRef.current.add(cardKey);
            const wantedId = String(requestedApplicationRef.current || '');
            if (wantedId) {
              const app = (knownArtifactsRef.current || [])
                .find((item) => String(item?.id || item?.artifact_id || '') === wantedId);
              const appUrl = String(app?.url || '').replace(/\/+$/, '');
              if (app && appUrl && cardText.includes(appUrl)) {
                const current = readArtifactPanel(artifactPanelStoreRef.current, topic);
                const alreadyOpen = current.open && String(current.app?.id || '') === wantedId;
                if (!alreadyOpen) {
                  openArtifactApp(
                    { ...app, agent_uid: Number(activeArtifactAgentUIDRef.current) || 0 },
                    { topicId: topic },
                  );
                }
              }
            }
          }
        }

        // Send read receipt if message is from peer
        if (!sameUID(fromUid, user.uid)) {
          wsSendRead(topic, serverMsg.id);
        }
      }

      // Typing indicator from peer
      if (msg.info && msg.info.topic === topic && msg.info.what === 'kp') {
        const fromUid = parseUid(msg.info.from);
        if (!sameUID(fromUid, user.uid)) {
          markConversationActivity(fromUid);
          setConversationConnection('connected');
          setTypingPeerUid(fromUid);
          clearTimeout(peerTypingTimer.current);
          peerTypingTimer.current = setTimeout(() => setTypingPeerUid(null), TYPING_TIMEOUT_MS);
        }
      }

      // Read receipt from peer
      if (msg.info && msg.info.topic === topic && msg.info.what === 'read') {
        // Could update message status here in the future
      }
    });

    return () => unsub();
  }, [clearLiveWorking, flushStreamDeltas, groupId, handleArtifactResultRequest, isGroup, liquidConversation, markConversationActivity, markLiveWorking, queueStreamDelta, topic, user.uid]);

  // The bounded cache follows committed deliveries as well as REST pages.
  // Skip the transition render, which still holds the former conversation.
  const committedTopic = useRef(topic);
  useLayoutEffect(() => {
    const sameTopic = committedTopic.current === topic;
    committedTopic.current = topic;
    if (!sameTopic || !topic || historyAroundRef.current || !messages.length) return;
    const key = historyCacheKey(user.uid, topic);
    const cached = historyCacheRef.current.get(key);
    const confirmed = messages.filter(row => !row._pending && !row._streaming);
    if (!confirmed.length) return;
    cacheHistoryPage(historyCacheRef.current, key, {
      ...cached, messages: confirmed, hasMore: hasMoreHistoryRef.current,
      nextBeforeID: historyBeforeIDRef.current || oldestHistoryMessageID(confirmed),
      offset: Math.max(historyOffsetRef.current, confirmed.length),
    });
  }, [messages, topic, user.uid]);

  // Opening steps at the bottom adds height below the avatar without firing
  // a scroll event. Don't mistake that height for a new reply to follow.
  const followReplyGrowth = useCallback(() => {
    const timeline = timelineRef.current;
    if (!timeline || !stickToBottomRef.current) return;
    if (readingStepsId.current && document.getElementById(readingStepsId.current)) return;
    readingStepsId.current = null;
    timeline.scrollTop = timeline.scrollHeight;
    lastTimelineScrollTopRef.current = timeline.scrollTop;
  }, []);

  // Restore an older-history anchor, or follow updates while the reader
  // remains at the latest position.
  React.useLayoutEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return;

    if (restoringReading.current && messages.length && !stickToBottomRef.current) {
      const anchor = restoringReading.current;
      if (historyLoadingRef.current && !refreshingHistory) return;
      if (messages.some(row => String(historyMessageID(row)) === anchor.messageID) || !refreshingHistory) {
        // The loading header can still change the offset on the REST commit.
        if (!refreshingHistory) restoringReading.current = null;
        cancelReadingFrame();
        // Off-screen rows use estimated heights. Re-align the same message
        // as the browser lays out its neighbours after the initial scroll.
        let remaining = 12;
        const align = () => {
          readingFrame.current = null;
          if (stickToBottomRef.current || timelineRef.current !== timeline) return;
          restoreTimelineReadingAnchor(timeline, anchor);
          lastTimelineScrollTopRef.current = timeline.scrollTop;
          if (remaining-- > 0 && typeof requestAnimationFrame === 'function') {
            readingFrame.current = requestAnimationFrame(align);
          }
        };
        align();
      }
    } else if (previousScrollRef.current) {
      restoreTimelineReadingAnchor(timeline, previousScrollRef.current);
      previousScrollRef.current = null;
      lastTimelineScrollTopRef.current = timeline.scrollTop;
    } else {
      followReplyGrowth();
    }
  }, [messages, openingAtBottom, runtimePlan, typingPeerUid, awaitingAgentUid, conversationActivity, conversationConnection, conversationNotice, conversationStops, conversationTasks, refreshingHistory, loadingOlder, followReplyGrowth]);

  // Reuse the size of the last visible page, plus two rows of overscan. A
  // tall table may fill the viewport by itself. Never truncate the cache or
  // defer a requested reading anchor, and don't measure while switching.
  useEffect(() => {
    if (typeof requestAnimationFrame !== 'function' || openingAtBottom || refreshingHistory || messagesTopic !== topic || messages.length <= 24
      || !stickToBottomRef.current || messages.at(-1)?._streaming) return;
    const cached = historyCacheRef.current.get(historyCacheKey(user.uid, topic));
    if (!cached?.messages.length) return;
    const frame = requestAnimationFrame(() => {
      const timeline = timelineRef.current;
      if (!timeline || !stickToBottomRef.current || !isTimelineAtBottom(timeline)) return;
      const top = timeline.getBoundingClientRect().top;
      let row = timeline.querySelector('.v3-timeline-inner > .cc-message-anchor:last-child');
      for (let count = 1; row && count < INITIAL_HISTORY_ROWS - 2; count++, row = row.previousElementSibling) {
        if (!row.dataset.searchMessageId) break;
        if (row.getBoundingClientRect().top <= top) {
          cached.tail = { count: count + 2, width: window.innerWidth, height: window.innerHeight, last: cached.messages.at(-1) };
          break;
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, messagesTopic, openingAtBottom, refreshingHistory, topic, user.uid]);

  useEffect(() => {
    if (!liquidConversation) return undefined;
    const timeline = timelineRef.current;
    timeline?.addEventListener('cc:reply-layout', followReplyGrowth);
    return () => timeline?.removeEventListener('cc:reply-layout', followReplyGrowth);
  }, [liquidConversation, topic, followReplyGrowth]);

  const loadQuestionNavigationHistory = useCallback(async ({ continueOlder = false } = {}) => {
    const targetTopic = topic;
    const cacheKey = historyCacheKey(user.uid, targetTopic);
    const cached = questionIndexCacheRef.current.get(cacheKey);
    if (
      !targetTopic
      || questionIndexLoadingRef.current
      || !cached?.hasMore
      || cached.limitReached
      || (cached.requested && !continueOlder)
    ) {
      return;
    }

    const requestId = ++questionIndexRequestRef.current;
    questionIndexAbortControllerRef.current?.abort();
    const controller = new AbortController();
    questionIndexAbortControllerRef.current = controller;
    let entry = { ...cached, requested: true };
    let scannedThisLoad = 0;
    questionIndexLoadingRef.current = true;
    setQuestionIndexLoading(true);
    cacheQuestionIndex(questionIndexCacheRef.current, cacheKey, entry);

    try {
      while (
        entry.hasMore
        && !entry.limitReached
        && scannedThisLoad < QUESTION_INDEX_MAX_SCANNED_PER_LOAD
      ) {
        const res = await api.getMessages(
          targetTopic,
          QUESTION_HISTORY_PAGE_SIZE,
          entry.offset,
          true,
          entry.beforeId,
          { signal: controller.signal, timeoutMs: HISTORY_REQUEST_TIMEOUT_MS },
        );
        if (
          activeTopicRef.current !== targetTopic
          || questionIndexRequestRef.current !== requestId
        ) {
          return;
        }

        const rawBatch = Array.isArray(res.messages) ? res.messages : [];
        const { visibleMessages } = normalizeHistoryMessages(rawBatch);
        const batchItems = collectQuestionNavigationItems(visibleMessages, user.uid);
        const mergedItems = mergeQuestionNavigationItems(entry.items, batchItems);
        const hasMore = rawBatch.length > 0 && (
          typeof res.has_more === 'boolean'
            ? res.has_more
            : rawBatch.length === QUESTION_HISTORY_PAGE_SIZE
        );
        const limitReached = mergedItems.length >= QUESTION_INDEX_MAX_ITEMS && hasMore;
        entry = {
          ...entry,
          items: mergedItems,
          offset: entry.offset + rawBatch.length,
          beforeId: Number(res.next_before_id) || oldestHistoryMessageID(rawBatch),
          hasMore,
          limitReached,
        };
        scannedThisLoad += rawBatch.length;
        cacheQuestionIndex(questionIndexCacheRef.current, cacheKey, entry);
        setQuestionIndexItems(mergedItems);
        setQuestionIndexHasMore(hasMore);
        setQuestionIndexLimitReached(limitReached);
        if (rawBatch.length === 0) break;
      }
    } catch (e) {
      // Keep the lightweight anchors already collected; normal scroll history is unaffected.
    } finally {
      if (questionIndexAbortControllerRef.current === controller) {
        questionIndexAbortControllerRef.current = null;
      }
      if (
        activeTopicRef.current === targetTopic
        && questionIndexRequestRef.current === requestId
      ) {
        questionIndexLoadingRef.current = false;
        setQuestionIndexLoading(false);
      }
    }
  }, [topic, user.uid]);

  const loadHistory = async (targetTopic = topic, aroundId = 0, { workbenchSource = false, toLatest = false, initialReply, firstMessage } = {}) => {
    failedHistoryRef.current = null;
    const requestID = ++historyRequestRef.current;
    historyAbortControllerRef.current?.abort();
    olderHistoryAbortControllerRef.current?.abort();
    newerHistoryAbortControllerRef.current?.abort();
    newerHistoryAbortControllerRef.current = null;
    newerAutoFillCountRef.current = 0;
    setNewerHistoryNotice('');
    const controller = new AbortController();
    historyAbortControllerRef.current = controller;
    olderHistoryAbortControllerRef.current = null;
    const cacheKey = historyCacheKey(user.uid, targetTopic);
    const cachedHistory = !aroundId ? historyCacheRef.current.get(cacheKey) : null;
    const hasCachedHistory = Boolean(cachedHistory);
    historyLoadingRef.current = true;
    previousScrollRef.current = null;
    pendingOlderHistoryAnchorRef.current = null;
    setRefreshingHistory(true);
    setHistoryError('');
    setHistorySourceNotice('');
    // The visible window is still anchored until the latest request succeeds.
    if (!toLatest) {
      historyAroundRef.current = 0;
      setNewerHistoryCursor(0);
    }
    setOlderHistoryError('');
    loadingOlderRef.current = false;
    olderHistoryPinnedRef.current = false;
    setLoadingOlder(false);
    autoHistoryPageCountRef.current = 0;
    setAutoHistoryLimitReached(false);
    if (!hasCachedHistory && !toLatest && !firstMessage) {
      setHistoryLoaded(false);
    }
    try {
      const readHistory = anchorId => api.getMessages(
        targetTopic,
        PAGE_SIZE,
        0,
        !anchorId,
        0,
        { signal: controller.signal, timeoutMs: HISTORY_REQUEST_TIMEOUT_MS, aroundId: anchorId },
      );
      let anchorId = aroundId;
      let res;
      try {
        res = await readHistory(anchorId);
      } catch (error) {
        if (!workbenchSource || !anchorId || error.status !== 404 || controller.signal.aborted) throw error;
        anchorId = 0;
        res = await readHistory(anchorId);
      }
      if (activeTopicRef.current !== targetTopic || historyRequestRef.current !== requestID) return;
      const sourceMissing = Boolean(aroundId && !anchorId);
      historyAroundRef.current = anchorId;
      if (sourceMissing) setHistorySourceNotice('原消息已无法定位，已显示最新聊天记录。');
      if (sourceMissing || toLatest) {
        readingStepsId.current = null;
        stickToBottomRef.current = true;
        restoringReading.current = null;
        setHighlightedMessageId(0);
      }
      const rawMessages = res.messages || [];
      const { visibleMessages } = normalizeHistoryMessages(rawMessages);
      if (initialReply && !waitingTurn.current && historyIncludesAgentReply(visibleMessages, initialReply)) {
        setTypingPeerUid(uid => sameUID(uid, initialReply.agentUid) ? null : uid);
        setAwaitingAgentUid(uid => sameUID(uid, initialReply.agentUid) ? 0 : uid);
      }
      const hasMore = typeof res.has_more === 'boolean'
        ? res.has_more
        : rawMessages.length === PAGE_SIZE;
      const nextBeforeID = Number(res.next_before_id) || oldestHistoryMessageID(rawMessages);
      const newestHistoryID = rawMessages.reduce(
        (latestID, message) => Math.max(latestID, historyMessageID(message)),
        0,
      );
      // Track the REST window separately from live replies. Its bottom may
      // still be in the middle of a turn when restoring a reading position.
      const hasNewer = anchorId > 0 && res.has_newer === true;
      setNewerHistoryCursor(hasNewer ? newestHistoryID || anchorId : 0);
      if (hasNewer) stickToBottomRef.current = false;
      if (!anchorId && newestHistoryID > 0) updateTopicSeq(targetTopic, newestHistoryID);
      const replaceWindow = Boolean(aroundId || toLatest);
      const reachesLatest = !anchorId || res.has_newer === false;
      const cachedLatest = historyCacheRef.current.get(cacheKey)?.messages || [];
      const delivered = new Set(visibleMessages.map(row => row.client_msg_id || row.metadata?.client_msg_id).filter(Boolean));
      const streams = new Set(visibleMessages.map(getStreamId).filter(Boolean));
      setMessages(current => {
        // A location jump replaces the old page. A declared gap keeps live
        // deliveries out of that page until the reader returns to latest.
        const candidates = replaceWindow && reachesLatest ? [...cachedLatest, ...current] : current;
        const retained = candidates.filter(row => {
          if (row === firstMessage && (delivered.has(row.client_msg_id) || visibleMessages.some(remote =>
            sameUID(remote.from_uid, row.from_uid) && historyMessageID(remote) === historyMessageID(row)))) return false;
          if (row._pending) return !delivered.has(row.client_msg_id);
          if (row._streaming) return !streams.has(getStreamId(row));
          if (!replaceWindow) return true;
          return reachesLatest && row._liveDelivery && historyMessageID(row) > newestHistoryID;
        });
        return mergeMessages(retained, visibleMessages);
      });
      historyOffsetRef.current = rawMessages.length;
      historyBeforeIDRef.current = nextBeforeID;
      hasMoreHistoryRef.current = hasMore;
      setHasMoreHistory(hasMore);
      if (!anchorId || res.has_newer === false) {
        cacheHistoryPage(historyCacheRef.current, cacheKey, {
          messages: visibleMessages,
          offset: rawMessages.length,
          nextBeforeID,
          hasMore,
          loadedAt: Date.now(),
        });
      }
      const cachedQuestionIndex = questionIndexCacheRef.current.get(cacheKey);
      if (!cachedQuestionIndex && res.has_newer !== true) {
        const nextQuestionIndex = {
          items: [],
          offset: rawMessages.length,
          beforeId: nextBeforeID,
          hasMore,
          requested: false,
          limitReached: false,
        };
        cacheQuestionIndex(questionIndexCacheRef.current, cacheKey, nextQuestionIndex);
        setQuestionIndexHasMore(hasMore);
      }
    } catch (e) {
      if (activeTopicRef.current === targetTopic && historyRequestRef.current === requestID) {
        if (e?.code !== REQUEST_ERROR_CODE.ABORTED) {
          failedHistoryRef.current = { cacheKey, aroundId, options: { workbenchSource, toLatest, initialReply, firstMessage } };
          setHistoryError(describeResourceLoadError(e, '聊天记录', {
            hasPreviousResult: Boolean(cachedHistory),
            loadedAt: cachedHistory?.loadedAt,
          }));
        }
      }
    } finally {
      if (historyAbortControllerRef.current === controller) {
        historyAbortControllerRef.current = null;
      }
      if (activeTopicRef.current === targetTopic && historyRequestRef.current === requestID) {
        historyLoadingRef.current = false;
        setRefreshingHistory(false);
        setHistoryLoaded(true);
      }
    }
  };

  const retryHistory = () => {
    const failed = failedHistoryRef.current;
    if (failed?.cacheKey === historyCacheKey(user.uid, topic)) {
      void loadHistory(topic, failed.aroundId, failed.options);
    } else void loadHistory(topic);
  };

  const loadNewerHistory = useCallback(async () => {
    if (!newerHistoryCursor || historyLoadingRef.current || newerHistoryAbortControllerRef.current) return;
    const controller = new AbortController();
    newerHistoryAbortControllerRef.current = controller;
    const requestID = historyRequestRef.current;
    const currentRequest = () => !controller.signal.aborted
      && activeTopicRef.current === topic && historyRequestRef.current === requestID;
    setNewerHistoryNotice('');
    try {
      // An around_id page puts half its rows after the anchor. Keep the
      // existing DOM and prepend cursor, appending only that newer half.
      const res = await api.getMessages(topic, PAGE_SIZE * 2, 0, false, 0, {
        aroundId: newerHistoryCursor, signal: controller.signal, timeoutMs: HISTORY_REQUEST_TIMEOUT_MS,
      });
      if (!currentRequest()) return;
      const rows = (res.messages || []).filter(row => historyMessageID(row) > newerHistoryCursor);
      const nextID = rows.reduce((id, row) => Math.max(id, historyMessageID(row)), newerHistoryCursor);
      if (res.has_newer !== false && !rows.length) {
        setNewerHistoryNotice('后续消息未加载。');
        return;
      }
      const { visibleMessages } = normalizeHistoryMessages(rows);
      const reachedLatest = res.has_newer === false;
      const cached = reachedLatest ? historyCacheRef.current.get(historyCacheKey(user.uid, topic)) : null;
      const live = cached?.messages.filter(row => row._liveDelivery && historyMessageID(row) > nextID) || [];
      const streams = new Set(visibleMessages.map(getStreamId).filter(Boolean));
      const delivered = new Set(visibleMessages.map(row => row.client_msg_id || row.metadata?.client_msg_id).filter(Boolean));
      setMessages(current => mergeMessages([...visibleMessages, ...live], current.filter(row =>
        !(row._streaming && streams.has(getStreamId(row))) && !(row._pending && delivered.has(row.client_msg_id))
      )));
      historyOffsetRef.current += rows.length;
      setNewerHistoryCursor(reachedLatest ? 0 : nextID);
      if (reachedLatest) {
        historyAroundRef.current = 0;
        updateTopicSeq(topic, nextID);
      }
    } catch {
      if (currentRequest()) setNewerHistoryNotice('后续消息加载失败。');
    } finally {
      if (newerHistoryAbortControllerRef.current === controller) newerHistoryAbortControllerRef.current = null;
    }
  }, [newerHistoryCursor, topic, user.uid]);

  // A collapsed last page can leave the reader at the real end without
  // another scroll event. Only then resume following incoming replies.
  useLayoutEffect(() => {
    if (!historyHasNewer && !historyLoadingRef.current && isTimelineAtBottom(timelineRef.current)) {
      stickToBottomRef.current = true;
    }
  }, [historyHasNewer]);

  // Tool calls often collapse to one row. A short page may never produce a
  // scroll event, so keep filling until the reader has room to scroll.
  useEffect(() => {
    if (!historyHasNewer || !historyLoaded || refreshingHistory || newerHistoryNotice || historyError
      || (previewExpanded && !previewContextOpen) || conversationShareMode) return;
    const timeline = timelineRef.current;
    if (!timeline?.clientHeight) return;
    if (timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop > HISTORY_AUTO_LOAD_THRESHOLD) {
      newerAutoFillCountRef.current = 0;
      return;
    }
    if (newerHistoryAbortControllerRef.current) return;
    if (newerAutoFillCountRef.current >= HISTORY_AUTO_FILL_MAX_PAGES) {
      setNewerHistoryNotice('后续消息较多。');
      return;
    }
    newerAutoFillCountRef.current += 1;
    void loadNewerHistory();
  }, [historyHasNewer, historyLoaded, refreshingHistory, newerHistoryNotice, historyError,
    previewExpanded, previewContextOpen, conversationShareMode, loadNewerHistory]);

  const loadOlderHistory = useCallback(async ({ automatic = false } = {}) => {
    if (historyLoadingRef.current || loadingOlderRef.current || !hasMoreHistoryRef.current) return;
    if (automatic && autoHistoryPageCountRef.current >= HISTORY_AUTO_FILL_MAX_PAGES) {
      setAutoHistoryLimitReached(true);
      return;
    }
    if (!automatic) {
      autoHistoryPageCountRef.current = 0;
      olderHistoryPinnedRef.current = true;
      setAutoHistoryLimitReached(false);
    }
    const targetTopic = topic;
    const requestID = historyRequestRef.current;
    const cacheKey = historyCacheKey(user.uid, targetTopic);
    const cachedHistory = historyCacheRef.current.get(cacheKey);
    const controller = new AbortController();
    olderHistoryAbortControllerRef.current = controller;
    pendingOlderHistoryAnchorRef.current = captureTimelineReadingAnchor(timelineRef.current);
    if (!stickToBottomRef.current) previousScrollRef.current = pendingOlderHistoryAnchorRef.current;

    loadingOlderRef.current = true;
    setLoadingOlder(true);
    setOlderHistoryError('');
    try {
      const res = await api.getMessages(
        targetTopic,
        PAGE_SIZE,
        historyOffsetRef.current,
        true,
        historyBeforeIDRef.current,
        { signal: controller.signal, timeoutMs: HISTORY_REQUEST_TIMEOUT_MS },
      );
      if (activeTopicRef.current !== targetTopic || historyRequestRef.current !== requestID) return;
      const rawMessages = res.messages || [];
      const { visibleMessages } = normalizeHistoryMessages(rawMessages);
      previousScrollRef.current = stickToBottomRef.current
        ? null
        : pendingOlderHistoryAnchorRef.current;
      pendingOlderHistoryAnchorRef.current = null;
      setMessages((prev) => mergeMessages(visibleMessages, prev));
      historyOffsetRef.current += rawMessages.length;
      historyBeforeIDRef.current = Number(res.next_before_id) || oldestHistoryMessageID(rawMessages);
      const hasMore = typeof res.has_more === 'boolean'
        ? res.has_more
        : rawMessages.length === PAGE_SIZE;
      hasMoreHistoryRef.current = hasMore;
      setHasMoreHistory(hasMore);
      const cachedQuestionIndex = questionIndexCacheRef.current.get(cacheKey);
      if (cachedQuestionIndex) {
        const ordinaryReachedFurther = historyOffsetRef.current >= cachedQuestionIndex.offset
          || (
            historyBeforeIDRef.current > 0
            && cachedQuestionIndex.beforeId > 0
            && historyBeforeIDRef.current < cachedQuestionIndex.beforeId
          );
        const nextQuestionItems = mergeQuestionNavigationItems(
          cachedQuestionIndex.items,
          collectQuestionNavigationItems(visibleMessages, user.uid),
        );
        const nextQuestionIndex = {
          ...cachedQuestionIndex,
          items: nextQuestionItems,
          offset: Math.max(cachedQuestionIndex.offset, historyOffsetRef.current),
          beforeId: ordinaryReachedFurther
            ? historyBeforeIDRef.current
            : cachedQuestionIndex.beforeId,
          hasMore: ordinaryReachedFurther ? hasMore : cachedQuestionIndex.hasMore,
          limitReached: nextQuestionItems.length >= QUESTION_INDEX_MAX_ITEMS
            && (ordinaryReachedFurther ? hasMore : cachedQuestionIndex.hasMore),
        };
        cacheQuestionIndex(questionIndexCacheRef.current, cacheKey, nextQuestionIndex);
        setQuestionIndexItems(nextQuestionItems);
        setQuestionIndexHasMore(nextQuestionIndex.hasMore);
        setQuestionIndexLimitReached(nextQuestionIndex.limitReached);
      }
      if (automatic) {
        autoHistoryPageCountRef.current += 1;
        setAutoHistoryLimitReached(
          hasMore && autoHistoryPageCountRef.current >= HISTORY_AUTO_FILL_MAX_PAGES,
        );
      }
    } catch (e) {
      if (activeTopicRef.current === targetTopic && historyRequestRef.current === requestID) {
        previousScrollRef.current = null;
        if (e?.code !== REQUEST_ERROR_CODE.ABORTED) {
          setOlderHistoryError(describeResourceLoadError(e, '更早的聊天记录', {
            hasPreviousResult: true,
            loadedAt: cachedHistory?.loadedAt,
          }));
        }
        pendingOlderHistoryAnchorRef.current = null;
      }
    } finally {
      if (olderHistoryAbortControllerRef.current === controller) {
        olderHistoryAbortControllerRef.current = null;
      }
      if (activeTopicRef.current === targetTopic && historyRequestRef.current === requestID) {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
      }
    }
  }, [topic, user.uid]);

  const loadOlderGalleryPage = useCallback(async () => {
    const cursor = galleryCursorRef.current;
    if (galleryAbortControllerRef.current || !cursor.hasMore) return;
    const targetTopic = topic;
    const controller = new AbortController();
    galleryAbortControllerRef.current = controller;
    const requestedImageId = previewImageId;
    setGalleryLoading(true);
    setGalleryStatus('正在查找更早的图片…');
    try {
      // One page per explicit boundary-navigation action. Keep only image metadata
      // in the gallery; opening an image must not hydrate the main timeline.
      const res = await api.getMessages(targetTopic, PAGE_SIZE, cursor.offset, true, cursor.beforeId,
        { signal: controller.signal, timeoutMs: HISTORY_REQUEST_TIMEOUT_MS });
      if (controller.signal.aborted || activeTopicRef.current !== targetTopic) return;
      const raw = res.messages || [];
      const nextBeforeId = Number(res.next_before_id) || oldestHistoryMessageID(raw);
      const hasMore = (typeof res.has_more === 'boolean' ? res.has_more : raw.length === PAGE_SIZE)
        && raw.length > 0 && nextBeforeId !== cursor.beforeId;
      galleryCursorRef.current = { offset: cursor.offset + raw.length, beforeId: nextBeforeId, hasMore };
      const items = imageGalleryItems(normalizeHistoryMessages(raw).visibleMessages, targetTopic);
      setOlderGalleryItems((previous) => Array.from(new Map([...items, ...previous]
        .map((item) => [item.id, item])).values()));
      setGalleryHasMore(hasMore);
      if (items.length) setPreviewImageId((current) => current === requestedImageId ? items[items.length - 1].id : current);
      setGalleryStatus(items.length ? '' : hasMore
        ? '这一页没有更早的图片，可再次点击上一张继续查找。' : '没有更早的图片了。');
    } catch (error) {
      if (!controller.signal.aborted && activeTopicRef.current === targetTopic) {
        setGalleryStatus('更早的图片加载失败，请点击上一张重试。');
      }
    } finally {
      if (galleryAbortControllerRef.current === controller) {
        galleryAbortControllerRef.current = null;
        setGalleryLoading(false);
      }
    }
  }, [topic, previewImageId]);

  useEffect(() => {
    const el = timelineRef.current;
    if (previewExpanded && !previewContextOpen) return;
    if (!el || refreshingHistory || !hasMoreHistory || loadingOlder || historyError
      || olderHistoryError || autoHistoryLimitReached) return;
    const needsConversationContent = !hasOrdinaryChatMessage(messages);
    const needsViewportFill = el.scrollTop <= HISTORY_AUTO_LOAD_THRESHOLD
      || el.scrollHeight <= el.clientHeight + HISTORY_AUTO_LOAD_THRESHOLD;
    if (needsConversationContent || needsViewportFill) {
      loadOlderHistory({ automatic: true });
    }
  }, [
    previewExpanded,
    previewContextOpen,
    messages,
    refreshingHistory,
    hasMoreHistory,
    loadingOlder,
    historyError,
    olderHistoryError,
    autoHistoryLimitReached,
    loadOlderHistory,
  ]);

  const workingState = useMemo(() => {
    let lastWorkingIndex = -1;
    let lastBotTextIndex = -1;
    const groupBotUIDs = new Set([
      ...members
        .filter((member) => member?.is_bot || member?.account_type === 'bot')
        .map((member) => parseUid(member.user_id)),
      ...availableAgents
        .map((agent) => parseUid(agent.uid || agent.id)),
    ].filter((uid) => uid > 0));
    const currentUserUID = parseUid(user.uid);
    const groupMemberUIDs = new Set(
      members
        .map((member) => parseUid(member?.user_id))
        .filter((uid) => uid > 0),
    );
    const exclusiveToCurrentUser = isGroup
      && Number.isFinite(currentUserUID)
      && currentUserUID > 0
      && groupMemberUIDs.size === 2
      && groupMemberUIDs.has(currentUserUID)
      && Array.from(groupMemberUIDs).some(
        (uid) => uid !== currentUserUID && groupBotUIDs.has(uid),
      );
    const hasOtherHumanMember = isGroup
      && Array.from(groupMemberUIDs).some(
        (uid) => uid !== currentUserUID && !groupBotUIDs.has(uid),
      );

    messages.forEach((message, index) => {
      if (sameUID(message.from_uid, user.uid)) return;
      if (message.type === 'wiki_injection') return;
      if (isWorkingMessage(message)) {
        lastWorkingIndex = index;
        return;
      }
      const type = message.type || message.msg_type || '';
      if (type === 'text' && typeof message.content === 'string' && message.content.trim()) {
        lastBotTextIndex = index;
      }
    });

    const active = lastWorkingIndex > lastBotTextIndex;
    return {
      active,
      key: active ? workingMessageKey(messages[lastWorkingIndex], lastWorkingIndex) : '',
      initiatorUid: active && isGroup
        ? resolveWorkingInitiatorUid(messages, lastWorkingIndex, groupBotUIDs)
        : parseUid(user.uid),
      responderUid: active ? parseUid(messages[lastWorkingIndex]?.from_uid) : 0,
      runId: active ? messages[lastWorkingIndex]?.metadata?.run_id : undefined,
      exclusiveToCurrentUser,
      hasOtherHumanMember,
    };
  }, [availableAgents, isGroup, liquidConversation, members, messages, user.uid]);
  const responderTyping = peerTyping && typingPeerUid === workingState.responderUid;
  const activeBotWorking = workingState.active
    && (responderTyping || workingState.key === liveWorkingKey);
  const topicAgent = availableAgents.find((agent) => agent.topic_id === topic) || null;
  const groupAgent = isGroup
    ? availableAgents.find((agent) => members.some((member) => sameUID(member.user_id, agent.uid || agent.id))) || null
    : null;
  const selectedAgent = isGroup
    ? groupAgent
    : topicAgent;
  const peerUID = useMemo(() => {
    if (isGroup || !topic || !String(topic).startsWith('p2p_')) return 0;
    const [left, right] = String(topic).replace('p2p_', '').split('_').map((n) => parseInt(n, 10));
    if (!Number.isFinite(left) || !Number.isFinite(right)) return 0;
    return left === parseUid(user.uid) ? right : left;
  }, [isGroup, topic, user.uid]);
  const rosterPeer = availableAgents.find((agent) => sameUID(agent.uid || agent.id, peerUID));
  // Keep the resolved profile stable while typing so chat rows can be reused.
  const resolvedPeerProfile = useMemo(
    () => (rosterPeer ? { ...peerProfile, ...rosterPeer } : peerProfile),
    [peerProfile, rosterPeer],
  );
  const peerIsBot = Boolean(rosterPeer)
    || resolvedPeerProfile?.bot === true
    || resolvedPeerProfile?.is_bot === true
    || resolvedPeerProfile?.account_type === 'bot';
  const isAgentTask = isGroup && Boolean(
    groupInfo?.is_agent_task || groupInfo?.kind === 'agent_task',
  );
  const personalTide = tide && (isGroup ? isAgentTask && members.length === 2 : peerIsBot);
  const replyAgentUidFor = useCallback((mentions) => {
    if (!isGroup) return parseUid(topicAgent?.uid || topicAgent?.id) || (peerIsBot ? peerUID : 0);
    const candidate = members.find(member => {
      if (member.muted) return false;
      if (!(member.is_bot || member.account_type === 'bot'
        || availableAgents.some(agent => sameUID(agent.uid || agent.id, member.user_id)))) return false;
      return workingState.exclusiveToCurrentUser || mentions.includes(STRUCTURED_MENTION_ALL)
        || mentions.some(uid => sameUID(uid, member.user_id));
    });
    return parseUid(candidate?.user_id);
  }, [availableAgents, isGroup, members, peerIsBot, peerUID, topicAgent, workingState.exclusiveToCurrentUser]);

  const taskTargetUid = workingState.responderUid || parseUid(selectedAgent?.uid || selectedAgent?.id);
  const newestTask = Object.values(conversationTasks).reduce((latest, task) => {
    if (task.topic_id !== topic || (taskTargetUid && !sameUID(task.source_uid, taskTargetUid))) return latest;
    return !latest || Date.parse(task.updated_at) > Date.parse(latest.updated_at) ? task : latest;
  }, null);
  const activeConversationTask = newestTask && ['running', 'waiting'].includes(newestTask.state)
    && !(Date.parse(newestTask.expires_at) <= Date.now()) ? newestTask : null;
  const taskControlTarget = activeConversationTask && (!isGroup || workingState.exclusiveToCurrentUser
    || (workingState.active && workingState.initiatorUid === parseUid(user.uid)
      && (!workingState.runId || workingState.runId === activeConversationTask.run_id)))
    ? activeConversationTask : null;
  const canStopActiveBotWorking = Boolean(taskControlTarget) || isStopRequested;
  // A stop receipt belongs to one run. A status replay on reconnect may
  // settle it after the original WebSocket request has already failed.
  const attachmentStatus = resolveComposerStatus(composerStatus, conversationConnection, newestTask);
  const workingForOtherMember = isGroup
    && !workingState.exclusiveToCurrentUser
    && workingState.initiatorUid !== parseUid(user.uid)
    && (workingState.initiatorUid > 0 || workingState.hasOtherHumanMember);
  const retryingDraft = recovery.retry && recovery.retry.revision === readComposerDraftMutationRevision(composerDraftStoreRef.current, topic);
  const canQueueComposerDraft = Boolean(!editStore && !retryingDraft && taskControlTarget && input.trim() && !replyTo
    && !input.trimStart().startsWith('/') && !showMentionPicker
    && !readComposerMentionDraft(composerDraftStoreRef.current, topic).length
    && !pendingAttachments.length && !gatewayAnnotationDrafts.length
    && !readComposerPhoneUploadSession(composerDraftStoreRef.current, topic)?.session_id
    && !listPendingVersionDocuments(topic, 'localStorage', user.uid).latest.length);
  const isConversationBusy = activeBotWorking || Boolean(activeConversationTask);
  // Consume an Agent's request to open one of its applications.
  //
  // Three things are checked before anything opens, and each one fails closed:
  // the command must name this conversation's Agent, the application must come
  // back in that Agent's owner's catalogue, and each message may act only once.
  // The catalogue is the authority on the address, so nothing inside the message
  // can steer the viewer at a different origin.
  // Only identity/lifecycle changes cancel catalogue work. Clearing pending state
  // must not cancel its own operation; transport duplicates share an in-flight key.
  useEffect(() => () => {
    for (const operation of appOpenInFlightRef.current.values()) operation.cancelled = true;
    appOpenInFlightRef.current.clear();
  }, [selectedAgent?.id, selectedAgent?.uid, topic]);

  useEffect(() => {
    if (!pendingAppOpenMessage) return;
    const { message: commandMessage, topic: commandTopic } = pendingAppOpenMessage;
    if (!commandMessage || commandTopic !== topic) return;

    const agentUid = Number(selectedAgent?.uid || selectedAgent?.id || 0);
    const command = appOpenCommandForMessage({
      message: commandMessage,
      topic,
      topicAgentUid: agentUid,
      seenKeys: appOpenHandledKeysRef.current,
    });
    if (!command) return;
    if (appOpenInFlightRef.current.has(command.key)) return;
    const operation = { cancelled: false, authRevision: getAuthRevision(), token: getToken() };
    appOpenInFlightRef.current.set(command.key, operation);
    // This effect does not own cancellation: clearing the pending slot is safe.
    setPendingAppOpenMessage(null);
    (async () => {
      try {
        // The app_open names an application the conversation's Agent is asking
        // to open, so the lookup asks that Agent's window; for the caller's own
        // bots the window is the caller's whole catalogue, and in a friend's
        // conversation it is the friend's visible one.
        const response = await api.listArtifactApps(agentUid, { agentWindow: true });
        if (operation.cancelled || activeTopicRef.current !== topic
          || operation.authRevision !== getAuthRevision() || operation.token !== getToken()) return;
        const apps = Array.isArray(response?.apps) ? response.apps : [];
        const target = findAppOpenTarget(apps, command.appId);
        if (!target) return;
        if (command.handoff && command.handoff.expires_at <= Date.now()) {
          feedback.notify({ tone: 'error', message: '交接请求已过期，未发送参数。' });
          return;
        }
        await openArtifactApp({ ...target, agent_uid: agentUid, ...(command.handoff ? { handoff: command.handoff } : {}) });
        appOpenHandledKeysRef.current.add(command.key);
      } catch (error) {
        if (!operation.cancelled && activeTopicRef.current === topic) {
          feedback.notify({ tone: 'error', message: error?.message || '应用目录读取失败，请重试。' });
        }
      } finally {
        if (appOpenInFlightRef.current.get(command.key) === operation) {
          appOpenInFlightRef.current.delete(command.key);
        }
      }
    })();
  }, [feedback, openArtifactApp, pendingAppOpenMessage, selectedAgent?.id, selectedAgent?.uid, topic]);


  const syncPhoneUploads = useCallback(async ({ final = false } = {}) => {
    const sessionId = phoneUploadSessionRef.current?.session_id;
    const sessionTopic = phoneUploadTopicRef.current;
    if (!sessionId || !sessionTopic || activeTopicRef.current !== sessionTopic) return [];

    if (final && phoneUploadSyncRef.current) {
      const inFlightOperation = phoneUploadSyncRef.current;
      try {
        await inFlightOperation;
      } catch {
        // The fresh final read below gets one more chance to collect the latest files.
      }
      if (phoneUploadSyncRef.current === inFlightOperation) {
        phoneUploadSyncRef.current = null;
      }
    }

    let operation = phoneUploadSyncRef.current;
    if (!operation) {
      const draftRevision = readComposerDraftRevision(composerDraftStoreRef.current, sessionTopic);
      operation = (async () => {
        const data = await api.getMobileUploadSession(sessionId);
        if (
          phoneUploadSessionRef.current?.session_id !== sessionId
          || phoneUploadTopicRef.current !== sessionTopic
          || activeTopicRef.current !== sessionTopic
        ) {
          return [];
        }
        if (!isComposerDraftRevisionCurrent(
          composerDraftStoreRef.current,
          sessionTopic,
          draftRevision,
        )) return [];
        if (data?.topic && data.topic !== sessionTopic) {
          throw new Error('手机上传会话与当前对话不匹配，请重新打开二维码。');
        }

        const nextAttachments = [];
        const ignoredFileKeys = new Set(
          readComposerPhoneUploadIgnoredFileKeys(composerDraftStoreRef.current, sessionTopic),
        );
        const existingAttachmentKeys = new Set(
          readComposerAttachmentDraft(composerDraftStoreRef.current, sessionTopic)
            .map(attachmentFileKey)
            .filter(Boolean),
        );
        const nextAttachmentKeys = [];
        for (const file of Array.isArray(data?.files) ? data.files : []) {
          const fileKey = file.file_key || file.url || file.name;
          if (
            !fileKey
            || ignoredFileKeys.has(fileKey)
            || phoneUploadFileKeysRef.current.has(fileKey)
            || existingAttachmentKeys.has(fileKey)
          ) continue;
          existingAttachmentKeys.add(fileKey);
          nextAttachmentKeys.push(fileKey);
          const type = file.type === 'image' ? 'image' : 'file';
          const payload = {
            file_key: file.file_key,
            url: file.url,
            name: file.name,
            size: file.size,
            mime_type: file.mime_type || '',
          };
          if (type === 'image') payload.thumbnail = file.url;
          nextAttachments.push({
            type,
            name: file.name,
            size: file.size,
            content: { type, payload },
          });
        }

        if (nextAttachments.length > 0) {
          const updated = updateAttachmentDraft(
            sessionTopic,
            (current) => [...current, ...nextAttachments],
            draftRevision,
          );
          if (updated && activeTopicRef.current === sessionTopic) {
            setAttachmentStatus({ tone: 'success', source: 'attachment', message: `手机已上传 ${updated.length} 个附件，发送后对方可见。` });
          }
          if (!updated) return [];
          nextAttachmentKeys.forEach((fileKey) => phoneUploadFileKeysRef.current.add(fileKey));
        }
        if (activeTopicRef.current === sessionTopic) setPhoneUploadError('');
        return nextAttachments;
      })();
      phoneUploadSyncRef.current = operation;
    }

    try {
      return await operation;
    } catch (error) {
      if (
        activeTopicRef.current === sessionTopic
        && phoneUploadSessionRef.current?.session_id === sessionId
      ) {
        setPhoneUploadError(error?.message || '读取手机上传结果失败');
      }
      if (
        /session not found|not found|expired/i.test(String(error?.message || ''))
        && phoneUploadSessionRef.current?.session_id === sessionId
      ) {
        writeComposerPhoneUploadSession(composerDraftStoreRef.current, sessionTopic, null);
        persistComposerDraftStore();
        if (
          activeTopicRef.current === sessionTopic
          && phoneUploadSessionRef.current?.session_id === sessionId
        ) {
          phoneUploadSessionRef.current = null;
          phoneUploadTopicRef.current = '';
          setPhoneUploadSession(null);
        }
      }
      if (final) throw error;
      return [];
    } finally {
      if (phoneUploadSyncRef.current === operation) phoneUploadSyncRef.current = null;
    }
  }, [persistComposerDraftStore, updateAttachmentDraft]);

  const finalizeOptimisticMessage = useCallback((tempId, result) => {
    if (!result || (!result.seq_id && !result.id)) return;
    setMessages((prev) => {
      const idx = prev.findIndex((message) => message.id === tempId);
      if (idx === -1) return prev;
      const confirmedId = result.seq_id || result.id;
      if (prev.some(row => !row._pending && row.id === confirmedId)) return prev.filter(row => row.id !== tempId);
      const next = [...prev];
      next[idx] = {
        ...next[idx],
        id: result.seq_id || result.id,
        seq_id: result.seq_id || result.id,
        _pending: false,
        _liveDelivery: true,
      };
      return next.sort((a, b) => (a.seq_id || a.id) - (b.seq_id || b.id));
    });
  }, []);

  const removeOptimisticMessage = useCallback((tempId) => {
    setMessages((prev) => prev.filter((message) => message.id !== tempId));
  }, []);

  const approvalRef = useRef(null);
  const approvalOpener = useRef(null);
  const askAttachApproval = useCallback((names, selected) => new Promise((resolve) => {
    approvalRef.current = resolve;
    setAttachApproval({ names, selected });
  }), []);
  const settleAttachApproval = useCallback((approved) => {
    approvalRef.current?.(approved);
    approvalRef.current = null;
    setAttachApproval(null);
  }, []);
  useLayoutEffect(() => () => settleAttachApproval(null), [topic, settleAttachApproval]);

  // A late echo or history replay can confirm an HTTP request that timed out.
  // Never match on text or consume a newer draft, even if it looks identical.
  useEffect(() => {
    const retry = recovery.retry;
    if (!retry || editStore || isSendingMessage || activeTopicRef.current !== topic) return;
    if (!messages.some(row => !row._pending && historyMessageID(row) > 0 && sameUID(row.from_uid, user.uid)
      && (!row.topic_id || row.topic_id === topic)
      && (row.client_msg_id || row.metadata?.client_msg_id) === retry.clientId)) return;
    recoveryStore.updateRecovery(topic, { retry: null });
    if (retry.revision !== readComposerDraftMutationRevision(composerDraftStoreRef.current, topic)) return;
    updateComposerDraft(topic, '');
    updateReplyDraft(topic, null);
    updateStructuredMentionDraft(topic, []);
    updateAttachmentDraft(topic, []);
    setInput('');
    setAttachmentStatus({ tone: 'info', message: '已确认上一条消息发送成功。' });
  }, [messages, topic, recovery.retry, recoveryStore, composerDraftStoreRef, editStore, isSendingMessage,
    updateComposerDraft, updateReplyDraft, updateStructuredMentionDraft, updateAttachmentDraft, user.uid]);

  const handleSend = useCallback(async () => {
    if (conversationFork.blocked || activeTopicRef.current !== topic) return;
    const originalInput = input;
    const initialText = originalInput.trim();
    const storedAttachments = readComposerAttachmentDraft(composerDraftStoreRef.current, topic);
    const initialAttachments = storedAttachments.length > 0
      ? storedAttachments
      : pendingAttachmentsRef.current;
    const storedPhoneUploadSession = readComposerPhoneUploadSession(
      composerDraftStoreRef.current,
      topic,
    );
    if (
      !initialText
      && initialAttachments.length === 0
      && !storedPhoneUploadSession?.session_id
      && !phoneUploadSessionRef.current?.session_id
    ) return;
    const { upload, failedFiles } = readRecovery();
    if (upload || failedFiles.length || sendingTopics.current.has(topic)) return;

    approvalOpener.current = document.activeElement;
    setIsSendingMessage(true);
    setConversationNotice('');
    setAttachmentMenuOpen(false);

    let sendTopic = topic;
    let topicToActivate = null;
    let switchesTopic = false;
    let stateCleared = false;
    // Annotation snapshot restore state: filled when a successful-send clear
    // consumed the draft, read by the catch path if the send then failed.
    let annotationConsumed = false;
    let consumedContext = null;
    let consumedDrafts = [];
    let sendClearMutationRevision = null;
    let messageSent = false;
    let optimisticMessageAdded = false;
    let attachmentsToSend = [...initialAttachments];
    let attachmentsBeforeOffice = attachmentsToSend;
    const text = initialText;
    const originalReplyTo = replyTo;
    const originalStructuredMentions = readComposerMentionDraft(composerDraftStoreRef.current, topic);
    const originalPhoneUploadSession = storedPhoneUploadSession;
    const protocolText = isGroup
      ? canonicalizeStructuredMentionText(originalInput, originalStructuredMentions).trim()
      : text;
    const mentions = isGroup
      ? collectStructuredMentionTargets(input, originalStructuredMentions)
      : [];
    const replyAgentUid = replyAgentUidFor(mentions);
    const tempId = Date.now();
    // Clone the annotation inputs for this send before any await: the frozen
    // snapshot is the only source this request reads annotations from.
    const annotationSendSnapshot = freezeGatewayAnnotationSendSnapshot();
    if (editStore) {
      annotationSendSnapshot.drafts = [];
      annotationSendSnapshot.context = null;
    }
    let delivery;
    let retryEnvelope = null;
    let retryEnvelopeKey = '';

    try {
      if (annotationSendSnapshot.drafts.length > 0) {
        const open = annotationSendSnapshot.context?.openBinding;
        if (!artifactOpenBindingUsable(open) || annotationSendSnapshot.context?.signal?.aborted
          || open.topic_id !== String(topic || '')
          || annotationSendSnapshot.drafts.some(row => row.open_binding?.open_ref !== open.open_ref)) {
          throw new Error('标注的原始会话绑定已失效或属于另一次打开，请清理后在原会话重新打开并标注');
        }
        sendTopic = open.topic_id;
      }
      if (!annotationSendSnapshot.drafts.length && !isGroup && selectedAgent && selectedAgent.topic_id !== topic && onResolveAgentTopic) {
        topicToActivate = await onResolveAgentTopic(selectedAgent);
        sendTopic = topicToActivate?.topicId || topicToActivate?.topic_id || sendTopic;
      }
      switchesTopic = sendTopic !== topic;

      // "I want to use the research app" is answered here, before the Agent has
      // replied, so the panel opens in the time it takes to render. It runs
      // after sendTopic is resolved on purpose: a message sent to a *new*
      // conversation used to open the application against the conversation that
      // was on screen, which is how one conversation ended up showing another
      // one's application.
      void openMentionedApplication(text, sendTopic);

      // Keep collecting actual uploads after the QR overlay closes. An empty
      // abandoned session must not make ordinary text depend on another poll.
      try {
        await syncPhoneUploads({ final: true });
      } catch (error) {
        if (phoneUploadDialogOpen || !initialText || initialAttachments.length || annotationSendSnapshot.drafts.length
          || readComposerAttachmentDraft(composerDraftStoreRef.current, topic).length) throw error;
      }
      if (getAuthRevision() !== annotationSendSnapshot.authRevision) return;
      attachmentsToSend = [...readComposerAttachmentDraft(composerDraftStoreRef.current, topic)];
      attachmentsBeforeOffice = attachmentsToSend;
      if (!text && attachmentsToSend.length === 0) {
        return;
      }
      const snapshotMutationRevision = readComposerDraftMutationRevision(
        composerDraftStoreRef.current,
        topic,
      );

      // Phone polling above is part of message preparation. Invalidate the
      // callback generation only after its final read so a file that arrived
      // while Send was starting is still included in this message.
      invalidateComposerDraftRevision(composerDraftStoreRef.current, topic);

      const currentReplyTo = switchesTopic ? null : originalReplyTo;
      // Saving an Office file posts nothing on its own, so without this the agent keeps
      // reading the attachment from before the edit and every later instruction is applied
      // to stale bytes. Two rules keep that from turning into an avalanche of files: only
      // the newest save of each document is carried, and the user is asked before anything
      // is attached. A message that silently grows four attachments reads as a bug.
      const pendingDocuments = editStore || annotationSendSnapshot.drafts.length
        ? { latest: [], superseded: [] }
        : listPendingVersionDocuments(topic, 'localStorage', user.uid);
      const pendingVersions = pendingDocuments.latest;
      if (pendingVersions.length > 0) {
        const carry = pendingVersionAttachments(topic, attachmentsToSend, 'localStorage', user.uid);
        if (carry.length > 0) {
          // Asking inside the page rather than with window.confirm: the browser dialog looks
          // like a warning, cannot be styled, and is silently auto-accepted in some webviews,
          // which is how unattended attachments happened in the first place.
          if (activeTopicRef.current !== topic) return;
          const approved = await askAttachApproval(carry.map(item => item.name || '未命名文档'),
            attachmentsToSend.map(item => item.name || item.content?.payload?.name || '未命名附件'));
          if (approved === null || activeTopicRef.current !== topic) return;
          if (approved) attachmentsToSend = [...attachmentsToSend, ...carry];
        }
      }
      const contentBlocks = buildAtomicContentBlocks(protocolText, attachmentsToSend);
      const displayContent = text || summarizeAttachments(attachmentsToSend);
      const payload = attachmentsToSend.length > 0
        ? {
            type: 'text',
            content: protocolText || summarizeAttachments(attachmentsToSend),
            content_blocks: contentBlocks,
          }
        : protocolText;
      const artifactContext = switchesTopic ? { contextRef: '' } : await captureArtifactMessageContext();
      // All annotation inputs come from the frozen snapshot taken before the
      // first await — never from the live refs, which a topic switch, app
      // switch, or relogin may have already moved to another conversation.
      const annotationContextSnapshot = switchesTopic
        ? null
        : annotationSendSnapshot.context;
      const annotationDraftsSnapshotted = switchesTopic
        ? []
        : annotationSendSnapshot.drafts;
      const annotationUIStillMatches = () => (
        annotationSessionStillValid(annotationSendSnapshot)
        && activeTopicRef.current === topic
        && (!gatewayAnnotationContextRef.current
          || (String(gatewayAnnotationContextRef.current.appId) === String(annotationContextSnapshot?.appId)
            && Number(gatewayAnnotationContextRef.current.agentUid) === Number(annotationContextSnapshot?.agentUid)
            && gatewayAnnotationContextRef.current.openBinding?.open_ref === annotationContextSnapshot?.openBinding?.open_ref))
      );
      // Auth/mount re-check across the awaits above: a snapshot from a
      // logged-out or unmounted session must not ride on this request.
      if (annotationDraftsSnapshotted.length > 0
        && !annotationSessionStillValid(annotationSendSnapshot)) {
        throw new Error('登录状态已变化，请重新验证后发送标注');
      }
      // Every row must carry the same capture page certificate, and every
      // row must carry one at all: legacy rows without a certificate cannot
      // inherit the currently-open document's page, and rows captured on
      // different pages must never be stamped with a single page value.
      const certificatePages = new Set(annotationDraftsSnapshotted.map((row) => (
        row.page
          ? `${row.page.path || ''}|${row.page.revision || ''}`
          : ''
      )));
      if (annotationDraftsSnapshotted.length > 0) {
        if (certificatePages.has('') && certificatePages.size > 1) {
          throw new Error('批注缺少页面信息，请清理后重新标注');
        }
        if (certificatePages.has('')) {
          throw new Error('存在缺少页面信息的旧批注，请清理后重新标注');
        }
        const currentBinding = gatewayAnnotationBindingRef.current;
        const sameCaptureBucket = activeTopicRef.current === topic
          && currentBinding?.appId === annotationContextSnapshot?.appId
          && Number(currentBinding?.agentUid) === Number(annotationContextSnapshot?.agentUid)
          && currentBinding?.openBinding?.open_ref === annotationContextSnapshot?.openBinding?.open_ref;
        const currentPage = sameCaptureBucket ? gatewayAnnotationHostRef.current?.page : null;
        const capturePage = annotationDraftsSnapshotted[0]?.page;
        const originalPageDrift = annotationSendSnapshot.pageChanged
          || (sameCaptureBucket && gatewayAnnotationPageChangedRef.current)
          || (currentPage && capturePage && (currentPage.path !== capturePage.path
            || (currentPage.revision || '') !== (capturePage.revision || '')));
        if (certificatePages.size > 1 || originalPageDrift) {
          throw new Error('批注来自不同页面，请清理后重新标注');
        }
      }
      const annotationCapturePage = annotationDraftsSnapshotted[0]?.page || null;
      const annotationsMetadata = buildGatewayAnnotationsMetadata(
        annotationContextSnapshot,
        annotationDraftsSnapshotted,
        annotationCapturePage,
      );
      if (annotationDraftsSnapshotted.length > 0 && !annotationsMetadata) {
        // A stale or non-canonical draft must never be silently dropped onto
        // a message: refuse the send and keep the draft for the user.
        throw new Error('应用标注数据无效或与当前应用不匹配，请清除标注后重试');
      }
      const payloadWithAnnotations = annotationsMetadata
        ? (() => {
          // Annotations ride on the ordinary text message; a string payload
          // is lifted into the object form so metadata can be attached.
          if (typeof payload === 'string') {
            return { type: 'text', content: payload, metadata: { gateway_annotations: annotationsMetadata } };
          }
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return null;
          }
          return {
            ...payload,
            metadata: {
              ...(payload.metadata || {}),
              gateway_annotations: annotationsMetadata,
            },
          };
        })()
        : null;
      if (annotationDraftsSnapshotted.length > 0 && !payloadWithAnnotations) {
        throw new Error('应用标注需要与文本消息一起发送');
      }
      // Sample after asynchronous preparation. A loaded sidebar app wins
      // over the legacy message context for this send only.
      const sendSidebarOpenRef = !switchesTopic && activeTopicRef.current === sendTopic
        ? gatewaySidebarOpenSampler.current?.()
        : null;
      const sendArtifactV2ID = !sendSidebarOpenRef && !switchesTopic && activeTopicRef.current === sendTopic
        ? artifactV2SidebarSampler.current?.()
        : null;
      const contextPayload = withArtifactContextRef(payloadWithAnnotations || payload,
        (sendSidebarOpenRef || sendArtifactV2ID) ? '' : artifactContext.contextRef);
      const sendPayload = withTideStyle(
        typeof contextPayload === 'string' ? { content: contextPayload } : { ...contextPayload },
        personalTide || (tide && sendTopic !== topic),
      );
      if (sendSidebarOpenRef) {
        sendPayload.type = 'text';
        sendPayload.metadata = { ...sendPayload.metadata, artifact_sidebar_open_ref: sendSidebarOpenRef };
      } else if (sendArtifactV2ID) {
        if (!sendPayload.type) sendPayload.type = 'text';
        sendPayload.metadata = { ...sendPayload.metadata, artifact_v2_id: sendArtifactV2ID };
      }
      const quote = currentReplyTo?.source;
      if (quote?.match && !annotationsMetadata) {
        sendPayload.metadata = { ...sendPayload.metadata, reply_excerpt: quote };
      }
      const fingerprint = JSON.stringify([sendTopic, protocolText, mentions, attachmentsToSend, currentReplyTo]);
      const retry = readRecovery().retry || editStore?.failedSend;
      const clientId = retry?.fingerprint === fingerprint && retry?.revision === snapshotMutationRevision
        ? retry.clientId : globalThis.crypto.randomUUID();
      sendPayload.client_msg_id = clientId;

      if (getAuthRevision() !== annotationSendSnapshot.authRevision) return;
      // If a newer composer wrote text/mentions while this send was being
      // prepared, leave that draft alone. Attachment polling above is part of
      // the message preparation, so its writes are represented by the
      // snapshot revision and do not count as a newer draft here.
      const currentInputDraft = readComposerInputDraft(composerDraftStoreRef.current, topic);
      const currentMentionDraft = readComposerMentionDraft(composerDraftStoreRef.current, topic);
      const draftChangedBeforeClear = (
        currentInputDraft !== originalInput
        || readComposerReplyDraft(composerDraftStoreRef.current, topic) !== originalReplyTo
        || JSON.stringify(currentMentionDraft) !== JSON.stringify(originalStructuredMentions)
        || readComposerDraftMutationRevision(composerDraftStoreRef.current, topic)
          !== snapshotMutationRevision
      );
      if (!draftChangedBeforeClear) {
        // Close the generation again immediately before clearing. This also
        // rejects callbacks that started after the send began but still belong
        // to the draft being consumed.
        invalidateComposerDraftRevision(composerDraftStoreRef.current, topic);
        updateComposerDraft(topic, '');
        updateReplyDraft(topic, null);
        updateStructuredMentionDraft(topic, []);
        updateAttachmentDraft(topic, []);
        writeComposerPhoneUploadSession(composerDraftStoreRef.current, topic, null);
        persistComposerDraftStore();
        if (annotationContextSnapshot && annotationsMetadata
          && !annotationConsumed) {
          // The annotation draft is consumed atomically with the message it
          // rides on; the storage wipe happens before the request so a later
          // composer write cannot resurrect consumed rows into this draft.
          consumedContext = annotationContextSnapshot;
          const recoveryKey = `${user.uid}|${topic}|${annotationContextSnapshot.agentUid}|${annotationContextSnapshot.appId}`;
          const recovered = gatewayAnnotationRecoveryRef.current.get(recoveryKey);
          const pending = recovered && annotationSessionStillValid(recovered.session)
            ? recovered.rows
            : readBoundAnnotationDrafts(user.uid, topic,
              Number(annotationContextSnapshot.agentUid), String(annotationContextSnapshot.appId));
          const removed = pending.filter(row => annotationDraftsSnapshotted.some(sent => sameGatewayAnnotationVersion(row, sent)));
          const remaining = pending.filter(row => !removed.includes(row));
          // Restore only rows this request actually removed, never a frozen
          // row the user already deleted while preparation was waiting.
          consumedDrafts = removed;
          const consumed = writeBoundAnnotationDrafts(user.uid, topic,
            Number(annotationContextSnapshot.agentUid), String(annotationContextSnapshot.appId), remaining,
            undefined, { recovery: true });
          if (consumed) gatewayAnnotationRecoveryRef.current.delete(recoveryKey);
          if (consumed && annotationUIStillMatches()) {
            setGatewayAnnotationDrafts(remaining);
            if (!remaining.length) setGatewayAnnotationContext(null);
          }
          annotationConsumed = consumed;
        }
        sendClearMutationRevision = readComposerDraftMutationRevision(
          composerDraftStoreRef.current,
          topic,
        );
        stateCleared = true;
      }
      if (activeTopicRef.current === topic) {
        if (stateCleared) {
          clearRuntimePlan();
          setAttachmentStatus(null);
          setInput('');
          phoneUploadSessionRef.current = null;
          phoneUploadTopicRef.current = '';
          setPhoneUploadSession(null);
        }
      }

      if (!switchesTopic && activeTopicRef.current === topic) {
        readingStepsId.current = null;
        stickToBottomRef.current = true;
        optimisticMessageAdded = true;
        if (replyAgentUid) {
          waitingTurn.current = {
            uid: replyAgentUid,
            startedAt: tempId,
            after: latestMessagesRef.current.reduce((seq, row) => row._pending ? seq : Math.max(seq, historyMessageID(row)), 0),
            previousRuns: new Set([...Object.values(conversationTasks).map(task => task.run_id),
              ...latestMessagesRef.current.map(assistantReplyTurnKey)].filter(Boolean)),
          };
          setAwaitingAgentUid(replyAgentUid);
        }
        setMessages((prev) => mergeMessages(prev, [{
          id: tempId,
          seq_id: tempId,
          topic_id: sendTopic,
          from_uid: user.uid,
          content: displayContent,
          metadata: sendPayload.metadata,
          client_msg_id: clientId,
          mentions,
          content_blocks: attachmentsToSend.length > 0 ? contentBlocks : undefined,
          type: 'text',
          msg_type: 'text',
          reply_to: currentReplyTo ? currentReplyTo.id : 0,
          created_at: new Date().toISOString(),
          _pending: true,
          _canonical_content: protocolText,
        }]));
      }

      // Snapshot the payload mutation counter after preparation and before the
      // request. Finish consuming the same payload after success only when
      // nothing touched the draft in flight; the counter treats an identical
      // re-typed draft as newer and keeps it intact.
      const sendStartMutationRevision = readComposerDraftMutationRevision(
        composerDraftStoreRef.current,
        topic,
      );
      // Bound annotations never take ordinary routing (WS/REST) as fallback.
      // Re-check after every preparation await, immediately before HTTP send.
      // An annotation send belongs to the conversation it was prepared in. The
      // open binding alone is no longer proof of that: panels stay mounted across
      // a conversation switch, so the binding of the conversation the user left is
      // still alive and usable. Without this check a preparation parked on an
      // await could carry one conversation's annotations out after the user had
      // already moved to another one — a data leak, not a stale UI.
      if (annotationsMetadata && (!annotationSessionStillValid(annotationSendSnapshot)
        || !artifactOpenBindingUsable(annotationContextSnapshot?.openBinding)
        || annotationContextSnapshot?.signal?.aborted
        || activeTopicRef.current !== topic)) {
        throw new Error('会话绑定或登录状态已失效，请重新打开应用');
      }
      const boundPayload = annotationsMetadata ? {
        open_ref: annotationContextSnapshot.openBinding.open_ref,
        content: sendPayload.content,
        ...(currentReplyTo ? { reply_to: currentReplyTo.id } : {}),
        ...(attachmentsToSend.length ? { content_blocks: contentBlocks } : {}),
        gateway_annotations: annotationsMetadata,
      } : null;
      // A network failure may occur after persistence. Retry the exact frozen
      // versions/envelope with the same id, while edits create a new request.
      const retryKey = boundPayload ? JSON.stringify({ payload: boundPayload,
        revisions: annotationDraftsSnapshotted.map(row => row.draft_revision || 0),
        auth: annotationSendSnapshot.authRevision }) : '';
      retryEnvelope = boundPayload;
      retryEnvelopeKey = retryKey;
      const clientIDs = gatewayAnnotationClientIDsRef.current;
      if (boundPayload && !clientIDs.has(retryKey)) {
        if (clientIDs.size >= 100) clientIDs.delete(clientIDs.keys().next().value);
        clientIDs.set(retryKey, `ga_${globalThis.crypto.randomUUID()}`);
      }
      if (!boundPayload) {
        delivery = {
          clientId, fingerprint, content: getComparableContent(sendPayload.content),
          reply: Number(currentReplyTo?.id || 0),
          after: latestMessagesRef.current.reduce((seq, row) => row._pending ? seq : Math.max(seq, historyMessageID(row)), 0),
        };
        deliveries.current.set(sendTopic, delivery);
      }
      const result = boundPayload
        ? await api.sendArtifactAnnotations({
          ...boundPayload,
          client_msg_id: clientIDs.get(retryKey),
          ...(sendSidebarOpenRef ? { artifact_sidebar_open_ref: sendSidebarOpenRef } : {}),
        })
        : await (mentions.length > 0
          ? api.sendMessage(sendTopic, sendPayload, currentReplyTo?.id, mentions)
          : api.sendMessage(sendTopic, sendPayload, currentReplyTo?.id))
          .catch(error => {
            if (delivery.ack) return delivery.ack;
            throw error;
          });
      messageSent = true;
      if (getAuthRevision() !== annotationSendSnapshot.authRevision) return;
      if (readRecovery().retry) recoveryStore.updateRecovery(topic, { retry: null });
      if (editStore && stateCleared) {
        if (editStore.failedSend) queueStore.dismissFailure(editStore.failedSend.clientId);
        closeEdit();
      }
      if (historyMessageID(result)) updateTopicSeq(sendTopic, historyMessageID(result));
      const sentURLs = new Set(attachmentsToSend.map(item => item.content?.payload?.url).filter(Boolean));
      markVersionsSynced(pendingVersions.filter(entry => sentURLs.has(entry.latest.url)));
      if (liquidConversation && activeTopicRef.current === topic && replyAgentUid) {
        markConversationActivity(replyAgentUid, 'waiting');
      }
      if (isConversationBusy && !switchesTopic && activeTopicRef.current === topic) {
        setConversationNotice('消息已排队，等待 Agent 处理。');
      }
      const inputStillMatches = readComposerInputDraft(
        composerDraftStoreRef.current,
        topic,
      ) === originalInput;
      const attachmentsStillMatch = JSON.stringify(readComposerAttachmentDraft(
        composerDraftStoreRef.current,
        topic,
      )) === JSON.stringify(attachmentsToSend);
      if (
        !stateCleared
        && inputStillMatches
        && readComposerReplyDraft(composerDraftStoreRef.current, topic) === originalReplyTo
        && attachmentsStillMatch
        // The payload counter also moves on mention-draft writes, which the
        // checks above do not compare. Mid-send mention writes only happen
        // alongside an input-draft rewrite (such as edit-resend),
        // where skipping this clear is correct anyway, so an unchanged
        // counter reliably means "same payload, no newer draft".
        && readComposerDraftMutationRevision(composerDraftStoreRef.current, topic)
          === sendStartMutationRevision
      ) {
        invalidateComposerDraftRevision(composerDraftStoreRef.current, topic);
        updateComposerDraft(topic, '');
        updateReplyDraft(topic, null);
        updateStructuredMentionDraft(topic, []);
        updateAttachmentDraft(topic, []);
        writeComposerPhoneUploadSession(composerDraftStoreRef.current, topic, null);
        persistComposerDraftStore();
        if (annotationContextSnapshot && annotationsMetadata
          && !annotationConsumed) {
          consumedContext = annotationContextSnapshot;
          consumedDrafts = annotationDraftsSnapshotted;
          // Ordinary composer cleanup must not clear annotation versions.
          // Annotation consumption below compares the actual sent versions.
        }
        stateCleared = true;
        if (activeTopicRef.current === topic) {
          setInput('');
          setPendingAttachments([]);
          phoneUploadSessionRef.current = null;
          phoneUploadTopicRef.current = '';
          setPhoneUploadSession(null);
        }
      }
      // Success consumption is also independent of the ordinary composer
      // gate: when the pre-clear was skipped (a newer draft existed), only
      // the snapshot's rows are removed so annotations captured while the
      // request was in flight survive for the next message. The frozen
      // session guards this too: a late success after logout cannot delete
      // a bucket a relogin of the same account has already rewritten.
      if (messageSent && annotationsMetadata && annotationContextSnapshot
        && annotationSessionStillValid(annotationSendSnapshot)
        && !annotationConsumed) {
        const successAgent = Number(annotationContextSnapshot.agentUid);
        const successApp = String(annotationContextSnapshot.appId);
        const recoveryKey = `${user.uid}|${topic}|${successAgent}|${successApp}`;
        const recovered = gatewayAnnotationRecoveryRef.current.get(recoveryKey);
        const pendingRows = recovered && annotationSessionStillValid(recovered.session)
          ? recovered.rows
          : readBoundAnnotationDrafts(user.uid, topic, successAgent, successApp);
        const remaining = pendingRows.filter(row => !annotationDraftsSnapshotted.some(sent => sameGatewayAnnotationVersion(row, sent)));
        const persisted = writeBoundAnnotationDrafts(user.uid, topic, successAgent, successApp, remaining,
          undefined, { recovery: true });
        if (persisted) gatewayAnnotationRecoveryRef.current.delete(recoveryKey);
        if (!persisted && annotationUIStillMatches()) {
          setGatewayAnnotationCapabilityNote('消息已发送，但无法保存标注清理，草稿仍保留，请重试清理');
        }
        if (persisted && activeTopicRef.current === topic
          && gatewayAnnotationContextRef.current
          && String(gatewayAnnotationContextRef.current.appId) === successApp
          && Number(gatewayAnnotationContextRef.current.agentUid) === successAgent
          && gatewayAnnotationContextRef.current.openBinding?.open_ref === annotationContextSnapshot?.openBinding?.open_ref) {
          setGatewayAnnotationDrafts(remaining);
          if (remaining.length === 0) {
            setGatewayAnnotationContext(null);
            setGatewayAnnotationDraftPage(null);
            gatewayAnnotationPageChangedRef.current = false;
          }
        }
        annotationConsumed = true;
      }
      if (switchesTopic) {
        if (activeTopicRef.current === topic) {
          await onActivateTopic?.(topicToActivate, { agentUid: replyAgentUid, messageId: result?.seq_id });
        }
        window.dispatchEvent(new Event('cc:data-changed'));
      } else if (activeTopicRef.current === sendTopic) {
        finalizeOptimisticMessage(tempId, result);
      } else if (annotationsMetadata) {
        // A pending A submit may complete while B is visible. Never append it
        // to B; let normal history/fanout refresh the original conversation.
        window.dispatchEvent(new Event('cc:data-changed'));
      }
    } catch (err) {
      if (messageSent) {
        if (activeTopicRef.current === topic) {
          setAttachmentStatus({
            tone: 'error',
            message: '消息已发送，但暂时无法打开目标会话。请从会话列表中重新进入。',
          });
        }
        return;
      }

      if (getAuthRevision() !== annotationSendSnapshot.authRevision) return;
      if (replyAgentUid && optimisticMessageAdded && activeTopicRef.current === topic) {
        waitingTurn.current = null;
        setAwaitingAgentUid(uid => sameUID(uid, replyAgentUid) ? 0 : uid);
      }

      if (optimisticMessageAdded && activeTopicRef.current === topic) removeOptimisticMessage(tempId);
      const draftHasChangesAfterClear = (
        readComposerInputDraft(composerDraftStoreRef.current, topic) !== ''
        || Boolean(readComposerReplyDraft(composerDraftStoreRef.current, topic))
        || readComposerMentionDraft(composerDraftStoreRef.current, topic).length > 0
        || readComposerAttachmentDraft(composerDraftStoreRef.current, topic).length > 0
      );
      // An empty composer can also be the result of editing and clearing a newer draft.
      const canRestore = stateCleared
        && !draftHasChangesAfterClear
        && readComposerDraftMutationRevision(composerDraftStoreRef.current, topic)
          === sendClearMutationRevision;
      if (canRestore) {
        updateComposerDraft(topic, originalInput);
        updateReplyDraft(topic, originalReplyTo);
        updateStructuredMentionDraft(topic, originalStructuredMentions);
        updateAttachmentDraft(topic, attachmentsBeforeOffice);
        writeComposerPhoneUploadSession(
          composerDraftStoreRef.current,
          topic,
          originalPhoneUploadSession,
        );
        persistComposerDraftStore();
      }
      if (delivery && stateCleared && !canRestore) {
        if (readRecovery().retry) recoveryStore.updateRecovery(topic, { retry: null });
        queueStore.retainFailure({
          topic, clientId: delivery.clientId, fingerprint: delivery.fingerprint, revision: 0,
          input: originalInput, attachments: attachmentsBeforeOffice,
          mentions: originalStructuredMentions, reply: originalReplyTo,
        });
      }
      if (delivery && canRestore) {
        recoveryStore.updateRecovery(topic, { retry: {
          fingerprint: delivery.fingerprint, clientId: delivery.clientId,
          revision: readComposerDraftMutationRevision(composerDraftStoreRef.current, topic),
          message: '发送未确认，已恢复草稿。',
          reason: err?.message,
        } });
      }
      // Annotation draft restoration is independent of the ordinary composer
      // mutation gate: a user typing a new body while the request hangs must
      // not cost them their captured annotations. Merge semantics: the
      // snapshot rows come back first, rows written into the same bucket
      // while the send was pending are preserved, and a topic switch during
      // the send only restores the original storage bucket without touching
      // the now-active conversation's state.
      if (annotationConsumed) {
        if (!annotationSessionStillValid(annotationSendSnapshot)) {
          // Logout/unmount happened while the request was in flight and the
          // cleanup already ran; a late failure must not resurrect the old
          // login's drafts. Just drop the consumed marker, leaving storage
          // exactly as the cleanup left it.
          annotationConsumed = false;
        }
      }
      if (annotationConsumed) {
        const restoreContext = consumedContext;
        const restoreDrafts = Array.isArray(consumedDrafts)
          ? consumedDrafts
          : [];
        if (restoreContext && String(restoreContext.appId)
          && Number(restoreContext.agentUid) > 0) {
          const bucketAgent = Number(restoreContext.agentUid);
          const bucketApp = String(restoreContext.appId);
          const pendingRows = readBoundAnnotationDrafts(user.uid, topic, bucketAgent, bucketApp);
          const pendingByID = new Map(pendingRows.map(row => [row.id, row]));
          // Current saved versions win over the failed snapshot, including
          // edits to an application-defined stable annotation ID.
          const merged = [
            ...restoreDrafts.map(row => pendingByID.get(row.id) || row),
            ...pendingRows.filter(row => !restoreDrafts.some(old => old.id === row.id)),
          ];
          const restored = writeBoundAnnotationDrafts(user.uid, topic, bucketAgent, bucketApp, merged,
            undefined, { recovery: true });
          const recoveryKey = `${user.uid}|${topic}|${bucketAgent}|${bucketApp}`;
          if (restored) {
            gatewayAnnotationRecoveryRef.current.delete(recoveryKey);
          } else {
            gatewayAnnotationRecoveryRef.current.delete(recoveryKey);
            gatewayAnnotationRecoveryRef.current.set(recoveryKey, { rows: merged, session: annotationSendSnapshot });
            while (gatewayAnnotationRecoveryRef.current.size > 16) {
              gatewayAnnotationRecoveryRef.current.delete(gatewayAnnotationRecoveryRef.current.keys().next().value);
            }
          }
          // Recovery writes intentionally refresh row revisions (existing ABA
          // guards). Alias only this exact recovered envelope to its original
          // client id; user edits/recreations still get a different retry key.
          const actualRows = restored
            ? readBoundAnnotationDrafts(user.uid, topic, bucketAgent, bucketApp) : merged;
          const versionContent = row => JSON.stringify({ id: row.id, kind: row.kind,
            body: row.body, label: row.label || '', target: row.target, page: row.page,
            open_binding: row.open_binding });
          const recoveredSnapshot = annotationSendSnapshot.drafts.map(old => actualRows.find(row => row.id === old.id));
          const originalID = gatewayAnnotationClientIDsRef.current.get(retryEnvelopeKey);
          if (retryEnvelope && originalID && recoveredSnapshot.every((row, index) => row
            && versionContent(row) === versionContent(annotationSendSnapshot.drafts[index]))) {
            gatewayAnnotationClientIDsRef.current.set(JSON.stringify({ payload: retryEnvelope,
              revisions: recoveredSnapshot.map(row => row.draft_revision || 0),
              auth: annotationSendSnapshot.authRevision }), originalID);
          }
          // Restore the visible composer state whenever the user is still on
          // the conversation the snapshot belongs to and no newer context
          // took over (context null — e.g. the pre-clear wiped it — or the
          // same bucket). This makes an immediate retry send the restored
          // annotations again; a different app/topic only gets the storage
          // write, never this conversation's state.
          if (activeTopicRef.current === topic
            && (!gatewayAnnotationContextRef.current
              || (String(gatewayAnnotationContextRef.current.appId) === bucketApp
                && Number(gatewayAnnotationContextRef.current.agentUid) === bucketAgent
                && gatewayAnnotationContextRef.current.openBinding?.open_ref === restoreContext.openBinding?.open_ref))) {
            setGatewayAnnotationContext(restoreContext);
            setGatewayAnnotationDrafts(merged);
            if (!restored) {
              setGatewayAnnotationCapabilityNote('恢复的标注无法保存，已保留在当前编辑器，请勿关闭页面并复制评论备份');
            } else if (!buildGatewayAnnotationsMetadata(restoreContext, merged, merged[0]?.page)) {
              setGatewayAnnotationCapabilityNote('已恢复全部标注，总大小超过单次发送限制，请分批移除或缩短后发送');
            }
            // The capture page certificate stays authoritative.
            const restoredPage = merged[0]?.page || null;
            gatewayAnnotationDraftsRef.current = merged;
            gatewayAnnotationPageRef.current = restoredPage;
            setGatewayAnnotationDraftPage(restoredPage);
            const binding = gatewayAnnotationBindingRef.current;
            if (binding?.appId === bucketApp && Number(binding?.agentUid) === bucketAgent) {
              gatewayAnnotationApplyFramePage(gatewayAnnotationHostRef.current?.page);
            }
          }
        }
        annotationConsumed = false;
      }
      if (activeTopicRef.current === topic) {
        if (stateCleared) {
          // A newer body typed while the request hung wins over the snapshot:
          // the composer draft store already holds it, so only restore the
          // original text when nothing newer was written.
          const pendingInput = readComposerInputDraft(composerDraftStoreRef.current, topic);
          setInput(pendingInput);
        }
        if (!delivery || !canRestore) setAttachmentStatus({
          tone: 'error',
          message: err?.message ? `发送失败：${err.message}` : '连接失败，请检查本地模型和网络后重试。',
        });
      }
    } finally {
      if (delivery && deliveries.current.get(sendTopic) === delivery) deliveries.current.delete(sendTopic);
      setIsSendingMessage(false);
    }
  }, [personalTide, tide, queueStore, recoveryStore, readRecovery, closeEdit, editStore, phoneUploadDialogOpen, conversationTasks, conversationFork.blocked, isConversationBusy, liquidConversation, markConversationActivity, askAttachApproval, captureArtifactMessageContext, clearRuntimePlan, finalizeOptimisticMessage, input, isGroup, onActivateTopic, onResolveAgentTopic, persistComposerDraftStore, removeOptimisticMessage, replyAgentUidFor, replyTo, selectedAgent, syncPhoneUploads, topic, updateReplyDraft, updateAttachmentDraft, updateComposerDraft, updateStructuredMentionDraft, user.uid]);

  const handleStopGeneration = useCallback(async () => {
    if (!taskControlTarget || activeTopicRef.current !== topic || stopRequestRef.current) return;
    if (Date.parse(taskControlTarget.expires_at) <= Date.now()) {
      setAttachmentStatus({ tone: 'error', message: '该轮任务已结束或已切换。' });
      return;
    }
    const request = new AbortController();
    const target = { source: 'stop', runId: taskControlTarget.run_id, uid: taskControlTarget.source_uid };
    stopRequestRef.current = request;
    setIsStopRequested(true);
    setAttachmentStatus(null);
    try {
      const result = await wsSendTaskControl({ ...taskControlTarget, topic }, 'stop_task', { signal: request.signal });
      if (activeTopicRef.current !== topic || request.signal.aborted) return;
      if (stopResultMessages[result]) {
        setAwaitingAgentUid(uid => sameUID(uid, taskControlTarget.source_uid) ? 0 : uid);
        setTypingPeerUid(uid => sameUID(uid, taskControlTarget.source_uid) ? null : uid);
        setAttachmentStatus({ ...target, result });
      }
    } catch (error) {
      if (activeTopicRef.current === topic && !request.signal.aborted) {
        setAttachmentStatus({ ...target, tone: 'error', message: error?.message || '停止请求失败。',
          interrupted: !isWSConnected() || error?.message?.includes('实时连接已断开') });
      }
    } finally {
      if (stopRequestRef.current === request) {
        stopRequestRef.current = null;
        setIsStopRequested(false);
      }
    }
  }, [taskControlTarget, topic]);
  const fileDrafts = fileAnnotationDraftSummary?.entries.length && !cloudArtifactsListOpen && !wikiMemoryOpen
    && fileAnnotationDraftSummary?.source === previewFile?.annotation_source
    ? fileAnnotationDraftSummary
    : activePanelOpen && activePanelTab === 'gateway' && !wikiMemoryOpen ? sidebarAnnotations.summary : null;
  const composerBlocked = conversationFork.blocked || isSendingMessage || isUploadingAttachment;
  const composerSendDisabled = composerBlocked || recovery.failedFiles.length > 0 || (!input.trim() && pendingAttachments.length === 0);
  const fileAnnotationSendDisabled = composerBlocked || !fileDrafts?.canSend;
  const handleComposerSend = () => {
    if (fileDrafts) {
      if (!fileAnnotationSendDisabled && !sendingTopics.current.has(topic) && activeTopicRef.current === topic) {
        return fileDrafts.onSend();
      }
      return;
    }
    return canQueueComposerDraft ? enqueueComposerDraft() : handleSend();
  };

  const handleRepeatMessage = useCallback(async (message, textToResend) => {
    if (conversationFork.blocked) throw new Error('新会话尚未就绪');
    if (sendingTopics.current.has(topic)) {
      throw new Error('当前有消息正在发送');
    }

    const resend = typeof textToResend === 'string';
    let taskText = textToResend;
    let replay;
    if (resend) {
      try {
        replay = replayDraft(message);
        taskText = replay.text || summarizeAttachments(replay.attachments);
      } catch (error) {
        setAttachmentStatus({ tone: 'error', message: error.message });
        throw error;
      }
    }
    if (resend) {
      if (!sameUID(message.from_uid, user.uid) || !taskText.trim() || message._pending) throw new Error('消息尚不可重发');
    } else {
      const messages = latestMessagesRef.current;
      const messageIndex = messages.findIndex((item) => item.id === message?.id);
      const previousTask = (messageIndex < 0 ? messages : messages.slice(0, messageIndex))
        .slice()
        .reverse()
        .find((item) => sameUID(item.from_uid, user.uid) && isFinalTextMessage(item));
      taskText = typeof previousTask?.content === 'string' ? previousTask.content.trim() : '';
      if (!taskText) throw new Error('没有找到可以重新发送的上一条任务');
    }

    setIsSendingMessage(true);
    const mentions = resend && isGroup ? collectStructuredMentionTargets(replay.text, replay.selections) : [];
    const replyId = resend ? message.reply_to || undefined : undefined;
    const blocks = replay?.attachments.length ? buildAtomicContentBlocks(replay.text, replay.attachments) : undefined;
    const metadata = replyId && message.metadata?.reply_excerpt ? { reply_excerpt: message.metadata.reply_excerpt } : undefined;
    const replyAgentUid = (!resend && parseUid(message.from_uid)) || replyAgentUidFor(mentions);
    if (replyAgentUid) {
      setAwaitingAgentUid(replyAgentUid);
      clearRuntimePlan();
    }
    const tempId = Date.now();
    readingStepsId.current = null;
    stickToBottomRef.current = true;
    setMessages((current) => mergeMessages(current, [{
      id: tempId,
      seq_id: tempId,
      topic_id: topic,
      from_uid: user.uid,
      content: taskText,
      content_blocks: blocks, reply_to: replyId, metadata,
      ...(mentions.length ? { mentions } : {}),
      type: 'text',
      msg_type: 'text',
      created_at: new Date().toISOString(),
      _pending: true,
    }]));

    try {
      let sendPayload = blocks || metadata
        ? { type: 'text', content: taskText, ...(blocks ? { content_blocks: blocks } : {}), ...(metadata ? { metadata } : {}) }
        : taskText;
      if (!resend) {
        const artifactContext = await captureArtifactMessageContext();
        sendPayload = withArtifactContextRef(taskText, artifactContext.contextRef);
      }
      sendPayload = withTideStyle(sendPayload, personalTide);
      const result = mentions.length
        ? await api.sendMessage(topic, sendPayload, replyId, mentions)
        : await api.sendMessage(topic, sendPayload, replyId);
      if (activeTopicRef.current !== topic) return;
      finalizeOptimisticMessage(tempId, result);
    } catch (error) {
      if (activeTopicRef.current !== topic) throw error;
      removeOptimisticMessage(tempId);
      if (replyAgentUid) setAwaitingAgentUid(uid => sameUID(uid, replyAgentUid) ? 0 : uid);
      setAttachmentStatus({
        tone: 'error',
        message: `${resend ? '重新发送失败' : '重新生成失败'}：${error?.message || '请稍后重试'}`,
      });
      throw error;
    } finally {
      setIsSendingMessage(false);
    }
  }, [personalTide, conversationFork.blocked, captureArtifactMessageContext, clearRuntimePlan, finalizeOptimisticMessage, isGroup, removeOptimisticMessage, replyAgentUidFor, topic, user.uid]);

  const updateQueue = useCallback(change => queueStore.update(topic, change), [queueStore, topic]);
  const changeQueueItem = useCallback((id, change) => updateQueue(queue => ({
    ...queue,
    items: queue.items.map(item => item.id === id ? change(item) : item),
  })), [updateQueue]);
  const enqueueComposerDraft = () => {
    if (!canQueueComposerDraft || composerSendDisabled || activeTopicRef.current !== topic
      || readComposerInputDraft(composerDraftStoreRef.current, topic) !== input) return;
    if (readRecovery().retry) recoveryStore.updateRecovery(topic, { retry: null });
    const id = globalThis.crypto.randomUUID();
    updateQueue(queue => ({
      items: [...queue.items, { id, clientId: id, text: input.trim() }],
      waitFor: queue.waitFor || { task: taskControlTarget, nextRun: false },
    }));
    setInput('');
    updateComposerDraft(topic, '');
    textareaRef.current?.focus();
  };

  const queuedTask = composerQueue.waitFor && Object.values(conversationTasks).reduce((latest, task) => {
    if (task.topic_id !== topic || !sameUID(task.source_uid, composerQueue.waitFor.task.source_uid)) return latest;
    return !latest || Date.parse(task.updated_at) > Date.parse(latest.updated_at) ? task : latest;
  }, null);
  const queueSendDisabled = conversationFork.blocked || isSendingMessage || isUploadingAttachment
    || conversationConnection === 'disconnected';
  const sendQueuedMessage = useCallback(async id => {
    const queue = readQueue();
    const item = queue.items.find(row => row.id === id);
    if (!item || item.editText !== undefined || queueSendDisabled || sendingTopics.current.has(topic)
      || queue.items.some(row => row.status === 'sending')
      || activeTopicRef.current !== topic || !isWSConnected()) return;

    const authRevision = getAuthRevision();
    const previousTask = queuedTask || queue.waitFor.task;
    // A failed request may already have reached the server. Keep its original
    // task boundary as well as the message ID when retrying that request.
    const waitFor = { task: previousTask, nextRun: true };
    const sentAfter = item.sentAfter || waitFor;
    const stopped = previousTask.state === 'cancelled';
    if (stopped) {
      setAttachmentStatus({ source: 'queue', tone: 'info', message: '上一条已停止，正在发送下一条。' });
    }
    setIsSendingMessage(true);
    changeQueueItem(id, row => ({ ...row, status: 'sending', sentAfter }));
    try {
      const followupTarget = taskControlTarget && !(Date.parse(taskControlTarget.expires_at) <= Date.now())
        ? taskControlTarget : null;
      let followupConsumed = false;
      if (followupTarget) {
        try {
          const result = await wsSendTaskControl(
            { ...followupTarget, topic },
            'followup_task',
            { text: item.text },
          );
          followupConsumed = result === 'consumed';
          if (!followupConsumed) {
            const error = new Error('尚未确认 Agent 已消费补充，草稿已保留。');
            error.code = 'task_control_unconfirmed';
            throw error;
          }
        } catch (error) {
          // A definite refusal/expiry/unsupported Agent did not consume the
          // text; fall back to the ordinary message path so it is not lost.
          if (!error?.taskControlFallback) throw error;
        }
      }
      if (followupConsumed) {
        updateQueue(current => ({
          ...current,
          items: current.items.filter(row => row.id !== id),
        }));
        if (activeTopicRef.current !== topic || getAuthRevision() !== authRevision) return;
        const tempId = Date.now();
        setMessages(current => mergeMessages(current, [{
          id: tempId, seq_id: tempId, topic_id: topic, from_uid: user.uid, _liveDelivery: true,
          content: item.text, type: 'text', msg_type: 'text', created_at: new Date().toISOString(),
        }]));
        setAttachmentStatus({
          source: 'queue', tone: 'info', message: '已插入当前任务。', after: followupTarget.run_id,
        });
        if (liquidConversation) markConversationActivity(previousTask.source_uid, 'waiting');
        return;
      }
      const openRef = gatewaySidebarOpenSampler.current?.();
      const artifactV2ID = !openRef ? artifactV2SidebarSampler.current?.() : null;
      const sendMetadata = openRef
        ? { artifact_sidebar_open_ref: openRef }
        : (artifactV2ID ? { artifact_v2_id: artifactV2ID } : undefined);
      const result = await api.sendMessage(topic, withTideStyle({
        content: item.text, client_msg_id: item.clientId,
        ...(sendMetadata ? { metadata: sendMetadata } : {}),
      }, personalTide));
      updateQueue(current => ({
        items: current.items.filter(row => row.id !== id),
        waitFor: result?.duplicate ? sentAfter : waitFor,
      }));
      if (activeTopicRef.current !== topic || getAuthRevision() !== authRevision) return;
      if (stopped) setAttachmentStatus(current => current?.source === 'queue'
        ? { ...current, message: '上一条已停止，正在处理下一条。', after: previousTask.run_id } : current);
      const seq = result?.seq_id || result?.id;
      if (seq) {
        setMessages(current => current.some(message => message.id === seq) ? current : mergeMessages(current, [{
          id: seq, seq_id: seq, topic_id: topic, from_uid: user.uid, _liveDelivery: true,
          content: item.text, type: 'text', msg_type: 'text', created_at: new Date().toISOString(),
        }]));
      }
      if (liquidConversation) markConversationActivity(previousTask.source_uid, 'waiting');
    } catch (error) {
      changeQueueItem(id, row => ({ ...row, status: 'failed' }));
      if (activeTopicRef.current === topic) {
        setAttachmentStatus(current => current?.source === 'queue'
          ? { ...current, tone: 'error', message: error?.message || '发送失败，请重试。' }
          : { source: 'queue', tone: 'error', message: error?.message || '发送失败，请重试。' });
      }
    } finally {
      setIsSendingMessage(false);
    }
  }, [personalTide, changeQueueItem, liquidConversation, markConversationActivity, queueSendDisabled, queuedTask, readQueue, taskControlTarget, topic, updateQueue, user.uid]);

  useEffect(() => {
    if (composerStatus?.source !== 'queue' || !composerStatus.after) return;
    const timer = setTimeout(() => setAttachmentStatus(current => current === composerStatus ? null : current), 5000);
    return () => clearTimeout(timer);
  }, [composerStatus]);

  const head = composerQueue.items[0];
  const waitFor = composerQueue.waitFor;
  const queuedTaskFinished = waitFor && queuedTask
    && ['completed', 'failed', 'cancelled', 'stale', 'idle'].includes(queuedTask.state)
    && (queuedTask.run_id === waitFor.task.run_id
      ? !waitFor.nextRun
      : Date.parse(queuedTask.updated_at) > Date.parse(waitFor.task.updated_at));
  useEffect(() => {
    if (head && !head.status && head.editText === undefined && queuedTaskFinished
      && !activeConversationTask && !isStopRequested) {
      void sendQueuedMessage(head.id);
    }
  }, [activeConversationTask, head, isStopRequested, queuedTaskFinished, sendQueuedMessage]);

  const moveQueueItem = (id, direction) => updateQueue(queue => {
    const index = queue.items.findIndex(item => item.id === id);
    const destination = index + direction;
    if (index < 0 || destination < 0 || destination >= queue.items.length
      || queue.items.some(item => item.status === 'sending')) return queue;
    const items = [...queue.items];
    [items[index], items[destination]] = [items[destination], items[index]];
    return { ...queue, items };
  });
  const saveQueueEdit = id => changeQueueItem(id, item => {
    const text = item.editText?.trim();
    if (!text) return item;
    if (text === item.text) return { ...item, editText: undefined };
    return { id, text, clientId: globalThis.crypto.randomUUID(), status: item.status };
  });

  const selectCommand = (command) => {
    if (!command?.name) return;
    const text = command.name;
    setInput(text);
    updateComposerDraft(topic, text);
    updateStructuredMentionDraft(topic, []);
    setShowCommandPalette(false);
    setCommandActiveIndex(0);
    setTimeout(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(text.length, text.length);
    }, 0);
  };

  const handleKeyDown = (e) => {
    if (
      e.isComposing
      || e.nativeEvent?.isComposing
      || e.keyCode === 229
      || e.nativeEvent?.keyCode === 229
    ) return;
    if (fileDrafts) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleComposerSend();
      }
      return;
    }
    if (showMentionPicker && mentionableBots.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionActiveIndex((current) => (current + 1) % mentionableBots.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionActiveIndex((current) => (current - 1 + mentionableBots.length) % mentionableBots.length);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        insertMention(mentionableBots[Math.min(mentionActiveIndex, mentionableBots.length - 1)]);
        return;
      }
    }
    if (commandPaletteVisible) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setCommandActiveIndex((current) => (current + 1) % commandOptions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setCommandActiveIndex((current) => (current - 1 + commandOptions.length) % commandOptions.length);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowCommandPalette(false);
        setCommandActiveIndex(0);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        selectCommand(commandOptions[Math.min(commandActiveIndex, commandOptions.length - 1)]);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        const selected = commandOptions[Math.min(commandActiveIndex, commandOptions.length - 1)];
        if (selected.name !== input.trim()) {
          e.preventDefault();
          selectCommand(selected);
          return;
        }
        setShowCommandPalette(false);
      }
    }
    if (e.key === 'Escape' && showMentionPicker) {
      e.preventDefault();
      setShowMentionPicker(false);
      setMentionFilter('');
      setMentionActiveIndex(0);
      mentionRangeRef.current = null;
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleComposerSend();
    }
  };

  const handleInputChange = (e) => {
    const val = e.target.value;
    const nextStructuredMentions = reconcileStructuredMentionSelections(
      input,
      val,
      readComposerMentionDraft(composerDraftStoreRef.current, topic),
    );
    setInput(val);
    updateComposerDraft(topic, val);
    updateStructuredMentionDraft(topic, nextStructuredMentions);
    const nextCommandDraft = commandMatchesDraft(val);
    setShowCommandPalette(Boolean(nextCommandDraft?.commands.length));
    setCommandActiveIndex(0);
    // Detect @mention trigger
    if (isGroup) {
      const cursorPos = e.target.selectionStart;
      const textBeforeCursor = val.slice(0, cursorPos);
      const atMatch = textBeforeCursor.match(/@([^@\s]*)$/u);
      // Deleting text after an existing @token must not open the picker and
      // turn the next Enter into a new recipient selection.
      const existingToken = atMatch && (
        nextStructuredMentions.some(selection => selection.end === cursorPos)
        || (val.length < input.length && input.startsWith(textBeforeCursor) && /\s/u.test(input.charAt(cursorPos)))
      );
      if (atMatch && !existingToken) {
        setShowMentionPicker(true);
        setMentionFilter(atMatch[1].toLowerCase());
        setMentionActiveIndex(0);
        mentionRangeRef.current = {
          start: cursorPos - atMatch[0].length,
          end: cursorPos,
        };
      } else {
        setShowMentionPicker(false);
        setMentionFilter('');
        setMentionActiveIndex(0);
        mentionRangeRef.current = null;
      }
    }

    // Send typing indicator (throttled to once per 2s)
    const now = Date.now();
    if (now - lastTypingSent.current > 2000) {
      lastTypingSent.current = now;
      wsSendTyping(topic);
    }
  };

  const handleVoiceFinal = (transcript, insertion) => {
    const textarea = textareaRef.current;
    const result = insertTranscriptAtSelection(transcript, insertion, textarea, input);
    if (!result) return;
    const nextStructuredMentions = reconcileStructuredMentionSelections(
      result.baseValue,
      result.value,
      readComposerMentionDraft(composerDraftStoreRef.current, topic),
    );
    setInput(result.value);
    updateComposerDraft(topic, result.value);
    updateStructuredMentionDraft(topic, nextStructuredMentions);
    setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(result.caret, result.caret);
    }, 0);
  };

  const insertMention = (member) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const range = mentionRangeRef.current;
    if (!range || range.start < 0 || range.end < range.start || range.end > input.length) return;
    const target = member.mention_target || `usr${member.user_id}`;
    const label = target === STRUCTURED_MENTION_ALL
      ? '所有人'
      : (member.display_name || member.username || target);
    const mention = `@${label} `;
    const newText = input.slice(0, range.start) + mention + input.slice(range.end);
    const reconciledSelections = reconcileStructuredMentionSelections(
      input,
      newText,
      readComposerMentionDraft(composerDraftStoreRef.current, topic),
    );
    updateStructuredMentionDraft(topic, [
      ...reconciledSelections,
      { target, label, start: range.start, end: range.start + mention.length - 1 },
    ]);
    setInput(newText);
    updateComposerDraft(topic, newText);
    setShowMentionPicker(false);
    setMentionFilter('');
    setMentionActiveIndex(0);
    mentionRangeRef.current = null;
    // Focus back on textarea
    setTimeout(() => {
      textarea.focus();
      const newPos = range.start + mention.length;
      textarea.setSelectionRange(newPos, newPos);
    }, 0);
  };

  const openMentionPicker = () => {
    const textarea = textareaRef.current;
    if (!isGroup || !textarea) return;
    const cursorPos = textarea.selectionStart;
    const nextInput = input.slice(0, cursorPos) + '@' + input.slice(cursorPos);
    const nextStructuredMentions = reconcileStructuredMentionSelections(
      input,
      nextInput,
      readComposerMentionDraft(composerDraftStoreRef.current, topic),
    );
    setInput(nextInput);
    updateComposerDraft(topic, nextInput);
    updateStructuredMentionDraft(topic, nextStructuredMentions);
    setShowMentionPicker(true);
    setMentionFilter('');
    setMentionActiveIndex(0);
    mentionRangeRef.current = { start: cursorPos, end: cursorPos + 1 };
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(cursorPos + 1, cursorPos + 1);
    }, 0);
  };

  const uploadAttachmentFile = async (
    file,
    requestedType,
    uploadTopic = activeTopicRef.current,
    uploadRevision = readComposerDraftRevision(composerDraftStoreRef.current, uploadTopic),
    onFailure,
  ) => {
    if (!isComposerDraftRevisionCurrent(
      composerDraftStoreRef.current,
      uploadTopic,
      uploadRevision,
    )) return null;
    const type = inferAttachmentType(file, requestedType);
    const validationError = validateAttachmentBeforeUpload(file, type);
    if (validationError) {
      onFailure(validationError, false);
      return null;
    }

    try {
      recoveryStore.updateRecovery(uploadTopic, { upload: `正在上传 ${file.name || '附件'}...` });
      const data = await api.uploadFile(file, type);

      const content = {
        type,
        payload: {
          file_key: data.file_key,
          url: data.url,
          name: data.name,
          size: data.size,
          mime_type: data.mime_type || file.type || '',
        },
      };
      if (type === 'image') {
        content.payload.thumbnail = data.url;
      }

      const attachment = {
        type,
        name: data.name,
        size: data.size,
        content,
      };
      const updated = updateAttachmentDraft(
        uploadTopic,
        (current) => [...current, attachment],
        uploadRevision,
      );
      if (!updated) return null;
      if (activeTopicRef.current === uploadTopic) {
        setAttachmentStatus({ tone: 'success', source: 'attachment', message: `已添加${type === 'image' ? '图片' : '文件'}：${data.name}` });
        setTimeout(() => {
          if (activeTopicRef.current === uploadTopic) textareaRef.current?.focus();
        }, 0);
      }
      return attachment;
    } catch (err) {
      onFailure(formatUploadError(err), true);
      return null;
    }
  };

  const uploadAttachmentFiles = async (files, expectedRevision, retrying = false) => {
    const fileList = Array.from(files || []).filter(Boolean);
    if (fileList.length === 0 || sendingTopics.current.has(topic) || readRecovery().upload
      || activeTopicRef.current !== topic) return;
    const uploadTopic = topic;
    const uploadRevision = expectedRevision ?? readComposerDraftRevision(
      composerDraftStoreRef.current,
      uploadTopic,
    );
    if (!isComposerDraftRevisionCurrent(
      composerDraftStoreRef.current,
      uploadTopic,
      uploadRevision,
    )) return;
    let uploadedCount = 0;
    const batch = fileList.slice(0, MAX_DROPPED_FILES);
    const previousFailures = readRecovery().failedFiles.filter(row => !retrying || !batch.includes(row));
    const failures = [];
    setAttachmentStatus(null);
    try {
      for (const entry of batch) {
        const file = retrying ? entry.file : entry;
        const type = retrying ? entry.requestedType : undefined;
        const uploaded = await uploadAttachmentFile(file, type, uploadTopic, uploadRevision,
          (reason, retryable) => failures.push({
            name: file.name || '附件', reason, requestedType: type, file: retryable ? file : null,
          }));
        if (!isComposerDraftRevisionCurrent(composerDraftStoreRef.current, uploadTopic, uploadRevision)) return;
        if (uploaded) {
          uploadedCount += 1;
          // A reselected file after a reload replaces its name-only warning.
          const replaced = previousFailures.findIndex(row => !row.file && row.name === file.name);
          if (replaced !== -1) previousFailures.splice(replaced, 1);
        }
      }
      if (!retrying && fileList.length > MAX_DROPPED_FILES) {
        failures.push({ name: `另有 ${fileList.length - MAX_DROPPED_FILES} 个文件`, reason: '超过单次上传数量限制，请分批上传' });
      }
      recoveryStore.updateRecovery(uploadTopic, { failedFiles: [...previousFailures, ...failures] });
    } finally {
      recoveryStore.updateRecovery(uploadTopic, { upload: '' });
    }

    if (uploadedCount > 1 && activeTopicRef.current === uploadTopic) {
      setAttachmentStatus({ tone: 'success', source: 'attachment', message: `已添加 ${uploadedCount} 个附件，发送后对方可见。` });
    }
  };

  const openPhoneUploadDialog = async () => {
    if (!topic || phoneUploadDialogOpen || sendingTopics.current.has(topic)) return;
    setAttachmentMenuOpen(false);
    setShowCommandPalette(false);
    const sessionTopic = topic;
    setPhoneUploadDialogOpen(true);
    setPhoneUploadError('');
    const existingSession = readComposerPhoneUploadSession(
      composerDraftStoreRef.current,
      sessionTopic,
    );
    if (existingSession?.session_id) {
      phoneUploadSessionRef.current = existingSession;
      phoneUploadTopicRef.current = sessionTopic;
      setPhoneUploadSession(existingSession);
      return;
    }
    const draftRevision = readComposerDraftRevision(composerDraftStoreRef.current, sessionTopic);
    try {
      const session = await api.createMobileUploadSession(sessionTopic);
      if (
        !isComposerDraftRevisionCurrent(
          composerDraftStoreRef.current,
          sessionTopic,
          draftRevision,
        )
      ) return;
      writeComposerPhoneUploadSession(composerDraftStoreRef.current, sessionTopic, session);
      persistComposerDraftStore();
      if (activeTopicRef.current === sessionTopic) {
        phoneUploadSessionRef.current = session;
        phoneUploadTopicRef.current = sessionTopic;
        setPhoneUploadSession(session);
      }
    } catch (err) {
      if (activeTopicRef.current === sessionTopic) {
        setPhoneUploadError(err.message || '手机上传入口创建失败');
      }
    }
  };

  useEffect(() => {
    if (!phoneUploadSession?.session_id) return undefined;
    if (phoneUploadTopicRef.current !== topic) return undefined;
    syncPhoneUploads();
    const timer = setInterval(() => syncPhoneUploads(), 2000);
    return () => clearInterval(timer);
  }, [phoneUploadSession?.session_id, syncPhoneUploads, topic]);

  const hasSupportedAttachmentDrag = (dataTransfer) => (
    hasFileDrag(dataTransfer) || hasChatAttachmentDrag(dataTransfer)
  );

  const handleDragEnter = (e) => {
    if (!hasSupportedAttachmentDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragActive(true);
  };

  const handleDragOver = (e) => {
    if (!hasSupportedAttachmentDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setIsDragActive(true);
  };

  const handleDragLeave = (e) => {
    if (!hasSupportedAttachmentDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragActive(false);
    }
  };

  const handleDrop = async (e) => {
    if (conversationFork.blocked) { e.preventDefault(); return; }
    if (!hasSupportedAttachmentDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragActive(false);

    if (isUploadingAttachment) {
      setAttachmentStatus({ tone: 'info', message: '附件仍在上传中，请稍后再拖入新的文件。' });
      return;
    }

    const chatAttachment = readChatAttachmentDrag(e.dataTransfer);
    if (chatAttachment) {
      const droppedIdentity = attachmentIdentity(chatAttachment);
      let added = false;
      updateAttachmentDraft(topic, (current) => {
        const alreadyAdded = current.some((item) => attachmentIdentity(item) === droppedIdentity);
        added = !alreadyAdded;
        return alreadyAdded ? current : [...current, chatAttachment];
      });
      setAttachmentStatus(added
        ? { tone: 'success', source: 'attachment', message: `已添加${chatAttachment.type === 'image' ? '图片' : '文件'}：${chatAttachment.name}` }
        : { tone: 'info', message: `${chatAttachment.name} 已在待发送附件中。` });
      return;
    }

    const dropTopic = activeTopicRef.current;
    const dropRevision = readComposerDraftRevision(composerDraftStoreRef.current, dropTopic);
    const files = await collectDroppedFiles(e.dataTransfer);
    if (
      activeTopicRef.current !== dropTopic
      || !isComposerDraftRevisionCurrent(
        composerDraftStoreRef.current,
        dropTopic,
        dropRevision,
      )
    ) return;
    if (files.length === 0) {
      setAttachmentStatus({ tone: 'error', message: '这次拖入没有识别到可上传的文件。' });
      return;
    }

    await uploadAttachmentFiles(files, dropRevision);
  };

  const handlePaste = async (e) => {
    if (conversationFork.blocked) { e.preventDefault(); return; }
    const files = collectClipboardFiles(e.clipboardData);
    if (files.length > 0) {
      e.preventDefault();
      e.stopPropagation();

      if (isUploadingAttachment) {
        setAttachmentStatus({ tone: 'info', message: '附件仍在上传中，请稍后再粘贴新的文件。' });
        return;
      }
      await uploadAttachmentFiles(files);
      return;
    }

    const pastedText = e.clipboardData?.getData?.('text/plain') || '';
    if (!shouldConvertPastedTextToDocument(pastedText)) return;
    if (isUploadingAttachment || sendingTopics.current.has(topic)) {
      setAttachmentStatus({ tone: 'info', message: '附件仍在处理中，长文本已保留在输入框中。' });
      return;
    }

    const pasteTopic = activeTopicRef.current;
    const pasteRevision = readComposerDraftRevision(composerDraftStoreRef.current, pasteTopic);
    const pasteMutationRevision = readComposerDraftMutationRevision(
      composerDraftStoreRef.current,
      pasteTopic,
    );
    const textarea = e.currentTarget;
    const selectionStart = Number.isInteger(textarea?.selectionStart) ? textarea.selectionStart : input.length;
    const selectionEnd = Number.isInteger(textarea?.selectionEnd) ? textarea.selectionEnd : selectionStart;
    const documentFile = createPastedTextDocument(pastedText);

    e.preventDefault();
    e.stopPropagation();
    let uploaded = null;
    let uploadError = '';
    try {
      uploaded = await uploadAttachmentFile(documentFile, 'file', pasteTopic, pasteRevision,
        reason => { uploadError = reason; });
    } finally {
      recoveryStore.updateRecovery(pasteTopic, { upload: '' });
    }

    if (uploaded) {
      if (activeTopicRef.current === pasteTopic) {
        setAttachmentStatus({
          tone: 'success',
          message: `长文本已整理为文档：${uploaded.name}。发送前可以移除。`,
        });
      }
      return;
    }

    // A failed upload and an intentionally ignored stale upload both return
    // null. Do not restore the old clipboard text after a newer draft has
    // already been sent or replaced.
    if (!isComposerDraftRevisionCurrent(
      composerDraftStoreRef.current,
      pasteTopic,
      pasteRevision,
    ) || readComposerDraftMutationRevision(
      composerDraftStoreRef.current,
      pasteTopic,
    ) !== pasteMutationRevision) return;

    const currentText = pasteTopic === activeTopicRef.current
      ? (textareaRef.current?.value ?? input)
      : readComposerInputDraft(composerDraftStoreRef.current, pasteTopic);
    const start = Math.min(Math.max(selectionStart, 0), currentText.length);
    const end = Math.min(Math.max(selectionEnd, start), currentText.length);
    const restoredText = `${currentText.slice(0, start)}${pastedText}${currentText.slice(end)}`;
    const restoredMentions = reconcileStructuredMentionSelections(
      currentText,
      restoredText,
      readComposerMentionDraft(composerDraftStoreRef.current, pasteTopic),
    );
    updateComposerDraft(pasteTopic, restoredText);
    updateStructuredMentionDraft(pasteTopic, restoredMentions);
    if (activeTopicRef.current === pasteTopic) {
      setInput(restoredText);
      setAttachmentStatus({
        tone: 'error',
        message: `${uploadError || '长文本文档上传失败。'} 原文已恢复到输入框，可直接发送或稍后重试。`,
      });
      setTimeout(() => {
        const activeTextarea = textareaRef.current;
        if (!activeTextarea) return;
        const nextCursor = start + pastedText.length;
        activeTextarea.focus();
        activeTextarea.setSelectionRange(nextCursor, nextCursor);
      }, 0);
    }
  };

  // Find the display name for a uid in group context
  const getMemberName = (fromUid) => {
    if (!isGroup || !members.length) return null;
    const normalizedUID = parseUid(fromUid);
    const m = members.find((mem) => sameUID(mem.user_id, normalizedUID));
    return m ? (m.display_name || m.username) : `usr${normalizedUID || fromUid}`;
  };


  const groupBots = members.filter((m) => {
    if (sameUID(m.user_id, user.uid) || m.muted) return false;
    return m.is_bot === true || m.account_type === 'bot';
  });
  const mentionDisplayNames = useMemo(() => {
    if (!isGroup) return {};
    return members.reduce((names, member) => {
      const uid = parseUid(member?.user_id);
      if (!uid) return names;
      const agent = availableAgents.find((candidate) => sameUID(candidate?.uid || candidate?.id, uid));
      const displayName = member?.display_name
        || agent?.display_name
        || agent?.name
        || member?.username;
      if (displayName && displayName !== `usr${uid}`) {
        names[String(uid)] = displayName;
      }
      return names;
    }, {});
  }, [availableAgents, isGroup, members]);
  const normalizedMentionFilter = mentionFilter.toLowerCase();
  const mentionAllAliases = ['所有人', '所有机器人', '全部机器人', 'all'];
  const mentionAllMatches = groupBots.length > 0 && (
    !normalizedMentionFilter
    || mentionAllAliases.some((alias) => alias.includes(normalizedMentionFilter))
  );
  const mentionableBots = [
    ...(mentionAllMatches ? [{
      user_id: STRUCTURED_MENTION_ALL,
      mention_target: STRUCTURED_MENTION_ALL,
      display_name: '所有人',
      username: '全部机器人',
      is_all: true,
    }] : []),
    ...groupBots.filter((m) => {
      if (!mentionFilter) return true;
      const searchable = [m.display_name, m.username, `usr${m.user_id}`]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return searchable.includes(mentionFilter);
    }),
  ];
  const commandDraft = commandMatchesDraft(input);
  const commandOptions = commandDraft?.commands || [];
  const commandPaletteVisible = showCommandPalette
    && !showMentionPicker
    && !isSendingMessage
    && commandOptions.length > 0;

  const peerIsOwnedBot = Boolean(
    rosterPeer?.is_owner === true
    || rosterPeer?.relation === 'owner'
    || resolvedPeerProfile?.is_owner === true
    || resolvedPeerProfile?.relation === 'owner'
  );
  const availableAgentByUID = useMemo(() => new Map(
    availableAgents
      .map((agent) => [parseUid(agent.uid || agent.id), agent])
      .filter(([uid]) => uid > 0),
  ), [availableAgents]);
  const availableAgentUIDs = useMemo(
    () => new Set(availableAgentByUID.keys()),
    [availableAgentByUID],
  );
  const wikiMemoryAgents = useMemo(() => {
    if (!isGroup) {
      return peerIsBot && peerUID > 0 ? [{ uid: String(peerUID), name: resolvedPeerProfile?.display_name || resolvedPeerProfile?.username || '助手' }] : [];
    }
    return members.flatMap(member => {
      const uid = parseUid(member?.user_id);
      const agent = availableAgentByUID.get(uid);
      return uid > 0 && (member?.is_bot || agent)
        ? [{ uid: String(uid), name: member.display_name || agent?.display_name || member.username || '助手' }]
        : [];
    });
  }, [availableAgentByUID, isGroup, members, peerIsBot, peerUID, resolvedPeerProfile]);
  const taskBotUIDs = useMemo(() => {
    if (!isAgentTask) return [];
    return members
      .filter((member) => member?.is_bot || availableAgentUIDs.has(parseUid(member?.user_id)))
      .map((member) => parseUid(member.user_id))
      .filter((uid) => uid > 0);
  }, [availableAgentUIDs, isAgentTask, members]);
  const taskBotUID = taskBotUIDs.length === 1 ? taskBotUIDs[0] : 0;
  const conversationBotUID = isGroup ? taskBotUID : peerUID;
  const artifactV2BotDisplayName = useMemo(() => {
    if (!isGroup) {
      if (!peerIsBot && !topicAgent) return '';
      return String(
        resolvedPeerProfile?.display_name
        || resolvedPeerProfile?.username
        || topicAgent?.display_name
        || topicAgent?.name
        || '',
      ).trim();
    }
    const groupBotMembers = members.filter((member) => {
      const uid = parseUid(member?.user_id);
      return uid > 0 && (member?.is_bot || member?.account_type === 'bot' || availableAgentUIDs.has(uid));
    });
    if (groupBotMembers.length === 1) {
      const member = groupBotMembers[0];
      const agent = availableAgentByUID.get(parseUid(member?.user_id));
      return String(
        agent?.display_name
        || agent?.name
        || member?.display_name
        || member?.username
        || '',
      ).trim();
    }
    if (groupBotMembers.length === 0 && groupAgent) {
      return String(groupAgent?.display_name || groupAgent?.name || '').trim();
    }
    return '';
  }, [availableAgentByUID, availableAgentUIDs, groupAgent, isGroup, members, peerIsBot, resolvedPeerProfile, topicAgent]);
  const cloudWorkerUpdate = useMemo(() => {
    if (!conversationBotUID) return null;
    const worker = cloudWorkers.find((candidate) => sameUID(candidate?.uid, conversationBotUID));
    if (!worker || !worker.update_available || !worker.latest_release) return null;
    return worker;
  }, [cloudWorkers, conversationBotUID]);
  const cloudWorkerUpdateKey = cloudWorkerUpdate
    ? `${cloudWorkerUpdate.uid}:${cloudWorkerUpdate.latest_release}`
    : '';
  useEffect(() => {
    if (!cloudWorkerUpdateKey) {
      setCloudWorkerUpdateVisible(false);
      return undefined;
    }
    setCloudWorkerUpdateVisible(true);
    const timer = window.setTimeout(() => setCloudWorkerUpdateVisible(false), 8000);
    return () => window.clearTimeout(timer);
  }, [cloudWorkerUpdateKey]);
  // A cloud worker that has not connected yet (still provisioning right after
  // a purchase, or offline) cannot answer messages. Keep a persistent notice
  // in the conversation until the roster reports it connected. Group task
  // conversations already resolve their single bot through conversationBotUID.
  const activeCloudWorker = useMemo(() => {
    if (!conversationBotUID) return null;
    return cloudWorkers.find((candidate) => sameUID(candidate?.uid, conversationBotUID)) || null;
  }, [cloudWorkers, conversationBotUID]);
  const cloudWorkerPending = isCloudWorkerPending(activeCloudWorker);
  const isTwoPersonGroupWithCurrentUser = useMemo(() => {
    if (!isGroup) return false;
    const memberUIDs = new Set(
      members
        .map((member) => parseUid(member?.user_id))
        .filter((uid) => uid > 0),
    );
    return memberUIDs.size === 2 && memberUIDs.has(parseUid(user.uid));
  }, [isGroup, members, user.uid]);
  const isOneUserOneAgentGroup = useMemo(() => {
    if (!isTwoPersonGroupWithCurrentUser) return false;
    const peerMember = members.find((member) => !sameUID(member?.user_id, user.uid));
    if (!peerMember) return false;
    return Boolean(
      peerMember.is_bot
      || peerMember.account_type === 'bot'
      || availableAgentUIDs.has(parseUid(peerMember.user_id)),
    );
  }, [availableAgentUIDs, isTwoPersonGroupWithCurrentUser, members, user.uid]);
  const groupHasBot = isGroup && (
    isAgentTask || groupInfo?.has_bot || members.some(member => member?.is_bot)
  );
  // A failed copy stays fenced server-side even after its banner is dismissed,
  // so the composer has to keep saying why it cannot send. Without this the
  // banner disappears and the disabled input looks broken for no reason.
  //
  // Only a confirmed fork state changes the wording; see forkComposerNotice.
  const forkCopyNotice = forkComposerNotice(conversationFork.provenance?.state);
  const composerPlaceholder = forkCopyNotice
    || (personalTide && (!isGroup || isOneUserOneAgentGroup) && '接着聊聊…')
    || (isGroup
      ? (
        isOneUserOneAgentGroup
          ? '输入指令，我帮您完成'
          : (groupHasBot ? '输入消息，@机器人即可回复' : '输入消息')
      )
      : (peerIsBot ? '输入指令，我帮您完成' : '输入消息'));
  const displayName = isGroup ? (groupInfo?.name || topicName || topic) : (resolvedPeerProfile?.display_name || resolvedPeerProfile?.username || topicName || topic);
  const displayAvatarUrl = isGroup ? (groupInfo?.avatar_url || topicAvatarUrl) : (resolvedPeerProfile?.avatar_url || topicAvatarUrl);
  const canRegenerateAssistantMessages = !isGroup || isAgentTask;
  const ownedPreferenceUID = isGroup
    ? (isAgentTask && (groupAgent?.is_owner === true || groupAgent?.relation === 'owner') ? parseUid(groupAgent.uid || groupAgent.id) : 0)
    : (peerIsOwnedBot ? peerUID : 0);
  const savingBriefPreference = useRef(false);
  const rememberBriefReplies = useCallback(async (source) => {
    const uid = parseUid(source?.from_uid);
    if (!uid || uid !== ownedPreferenceUID || savingBriefPreference.current) return;
    savingBriefPreference.current = true;
    const authRevision = getAuthRevision();
    const stillCurrent = () => activeTopicRef.current === topic && getAuthRevision() === authRevision;
    try {
      const remote = await api.getBotDefinitionPrompt(String(uid));
      if (!stillCurrent()) return;
      if (!remote?.configured) throw new Error('请先启动这个助手，再设置回复偏好。');
      const saved = normalizePromptDefinition(remote);
      const form = readPersona(saved.customSystemPrompt);
      const brief = replyPreferences.find(item => item.value === '尽量简短');
      const description = chooseReplyPreference(form.description.split(/(\r\n|\n|\r)/), brief);
      if (saved.selected === 'custom' && description === form.description) {
        feedback.notify({ message: '这个助手已设为简短回复' });
        return;
      }
      const prompt = writePersona({ ...form, description });
      if (promptByteLength(prompt) > MAX_SYSTEM_PROMPT_BYTES) throw new Error('设定过长，请在助手设定中精简文字后再保存。');
      const enablingDraft = saved.selected === 'default' && saved.customSystemPrompt.trim();
      const confirmed = await feedback.confirm({
        title: '将这个助手设为简短回复？',
        message: (enablingDraft ? '这也会启用此前保存的自定义设定。' : '') + '这项修改会用于所有使用该助手的新会话。',
        confirmLabel: '保存偏好',
      });
      if (!confirmed || !stillCurrent()) return;
      await api.updateBotDefinitionPrompt(String(uid), remote.revision, { selected: 'custom', customSystemPrompt: prompt });
      if (stillCurrent()) feedback.notify({ tone: 'success', message: '已保存到助手设定' });
    } catch (error) {
      if (stillCurrent()) feedback.notify({ tone: 'error', message: error?.status === 409 ? '设定刚刚有更新，请重新操作以使用最新版本。' : error?.message || '暂时无法保存回复偏好' });
    } finally {
      savingBriefPreference.current = false;
    }
  }, [feedback, ownedPreferenceUID, topic]);
  const forkEligible = !conversationFork.blocked && canForkConversation({
    topic, userId: user.uid, agents: availableAgents,
    group: String(groupInfo?.id) === String(groupId) ? groupInfo : null, members,
  });
  const createConversationFork = useCallback((untilMessageId = 0) => {
    void conversationFork.create({ newRequest: true, untilMessageId });
  }, [conversationFork.create]);
  const groupAgentUID = parseUid(groupAgent?.uid || groupAgent?.id);
  const forkAnchorMidTurn = useMemo(() => forkMidTurnChecker(messages), [messages]);
  const groupSupportsArtifacts = groupAgent?.cloud_artifacts_enabled === true
    && ((isAgentTask && taskBotUID > 0 && groupAgentUID === taskBotUID)
      || (isTwoPersonGroupWithCurrentUser && groupAgentUID > 0));
  const activeArtifactAgentUID = isGroup
    ? (groupSupportsArtifacts ? groupAgentUID : 0)
    : (peerIsBot && peerUID > 0 && resolvedPeerProfile?.cloud_artifacts_enabled === true ? peerUID : 0);
  activeArtifactAgentUIDRef.current = activeArtifactAgentUID;
  // A stable reference matters here: every message receives this list, and a new
  // array on each render defeats their memoisation and re-renders the whole
  // conversation — which is what made the text and the cards visibly flicker on
  // every registry refresh.
  const knownArtifacts = useMemo(() => (
    artifactRegistryState.agentUID === activeArtifactAgentUID
      ? (Array.isArray(artifactRegistryState.artifacts) ? artifactRegistryState.artifacts : [])
      : []
  ), [artifactRegistryState, activeArtifactAgentUID]);
  knownArtifactsRef.current = knownArtifacts;
  // The "shared to the cloud" notice answers "did the thing I just published
  // appear in the registry?" A gateway application is already published the
  // moment it exists there, so counting it would announce a share that never
  // happened. Keep the registry-only view for that check.
  const registryArtifacts = artifactRegistryState.agentUID === activeArtifactAgentUID
    ? artifactRegistryState.registryArtifacts || []
    : [];

  useEffect(() => {
    if (!historyLoaded || activeArtifactAgentUID <= 0) return;

    let state = artifactShareNotificationRef.current;
    if (state.topic !== topic) {
      state = {
        topic,
        initialized: false,
        observed: new Set(),
        pending: new Map(),
      };
      artifactShareNotificationRef.current = state;
    }

    const candidates = artifactPublishCandidates(messages);
    if (!state.initialized) {
      state.observed = new Set(candidates.map((candidate) => candidate.key));
      state.initialized = true;
      return;
    }

    candidates.forEach((candidate) => {
      if (state.observed.has(candidate.key)) return;
      state.observed.add(candidate.key);
      state.pending.set(candidate.key, {
        url: candidate.url,
        registryRevision: artifactRegistryRevision,
      });
    });
    while (state.observed.size > ARTIFACT_OBSERVED_MAX) {
      state.observed.delete(state.observed.values().next().value);
    }
    while (state.pending.size > 32) {
      state.pending.delete(state.pending.keys().next().value);
    }

    const confirmedURLs = new Set(
      registryArtifacts.map((artifact) => artifactNotificationURL(artifact?.url)).filter(Boolean),
    );
    let shared = false;
    state.pending.forEach((pending, key) => {
      if (artifactRegistryRevision <= pending.registryRevision || !confirmedURLs.has(pending.url)) return;
      state.pending.delete(key);
      shared = true;
    });
    if (shared) feedback.notify({ tone: 'success', message: '已共享内容到云端' });
  }, [activeArtifactAgentUID, artifactRegistryRevision, feedback, historyLoaded, registryArtifacts, messages, topic]);

  const activePreviewArtifactRef = artifactRefFromPreviewFile(previewFile, activeArtifactAgentUID);
  const activePreviewArtifactId = activePreviewArtifactRef?.id || '';
  const activePreviewArtifactVersion = Number(activePreviewArtifactRef?.displayed_version || 0);
  const latestActivePreviewArtifact = activePreviewArtifactId
    ? knownArtifacts.find((artifact) => String(artifact?.id || artifact?.artifact_id || '') === activePreviewArtifactId)
    : null;
  const latestActivePreviewVersion = Number(latestActivePreviewArtifact?.publish_version || 0);
  const latestActivePreviewURL = String(latestActivePreviewArtifact?.url || '');
  const latestActivePreviewTitle = String(latestActivePreviewArtifact?.title || '');
  const latestActivePreviewKind = String(latestActivePreviewArtifact?.kind || 'html');
  const artifactRegistryRefreshKey = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      const urls = artifactURLsInMessage(message);
      if (urls.length > 0) {
        return `${String(message.id || message.seq_id || message.created_at || index)}|${urls.join('|')}`;
      }
    }
    return '';
  }, [messages]);

  useEffect(() => {
    const handleArtifactsChanged = (event) => {
      const changedAgentUID = Number(event?.detail?.agentUid || 0);
      if (changedAgentUID > 0 && changedAgentUID !== activeArtifactAgentUID) return;
      setArtifactRegistryRefreshEpoch((current) => current + 1);
    };
    window.addEventListener(CLOUD_ARTIFACTS_CHANGED_EVENT, handleArtifactsChanged);
    return () => window.removeEventListener(CLOUD_ARTIFACTS_CHANGED_EVENT, handleArtifactsChanged);
  }, [activeArtifactAgentUID]);

  useEffect(() => {
    let cancelled = false;
    let requestTimer = null;
    const requestID = ++artifactRegistryRequestRef.current;
    if (activeArtifactAgentUID <= 0) return () => {
      cancelled = true;
    };

    const requestAgentUID = activeArtifactAgentUID;
    const controller = new AbortController();
    const retryDelays = artifactRegistryRefreshKey ? [750, 1750] : [];
    const shouldPollActivePreview = Boolean(activePreviewArtifactId);
    const isCurrentRequest = () => (
      !cancelled && requestID === artifactRegistryRequestRef.current
    );
    const publishSource = (source, artifacts) => {
      setArtifactRegistryState((current) => {
        const sameAgent = current.agentUID === requestAgentUID;
        const previous = sameAgent ? current : { agentUID: requestAgentUID };
        if (sameAgent && !previous[source]?.length && artifacts.length === 0) return current;
        const next = { ...previous, [source]: artifacts };
        next.artifacts = mergeArtifactSources(next.registryArtifacts, [
          ...(next.ownerArtifacts || []),
          ...(next.publisherArtifacts || []),
        ]);
        return next;
      });
    };
    const successfulSources = new Set();
    const loadSource = async (source, fetchArtifacts, finalAttempt) => {
      try {
        const artifacts = await fetchArtifacts();
        if (!isCurrentRequest()) return;
        successfulSources.add(source);
        publishSource(source, artifacts);
        if (source === 'registryArtifacts') setArtifactRegistryRevision((current) => current + 1);
      } catch {
        if (isCurrentRequest() && finalAttempt && !successfulSources.has(source)) {
          publishSource(source, []);
        }
      }
    };
    const loadArtifacts = async (attempt = 0, polling = false) => {
      // A hidden tab has no visible preview to keep in sync; polling there only
      // re-renders a conversation nobody is watching.
      if (polling && !shouldPollArtifactRegistry({
        previewOpen: shouldPollActivePreview,
        visibilityState: globalThis.document?.visibilityState,
      })) {
        requestTimer = window.setTimeout(() => {
          requestTimer = null;
          loadArtifacts(0, true);
        }, ARTIFACT_REGISTRY_POLL_MS);
        return;
      }
      const finalAttempt = polling || attempt >= retryDelays.length;
      // Each authorized catalog can render its cards as soon as it answers.
      // The owner window and the sidebar publisher catalog are distinct scopes.
      const requests = [
        loadSource('registryArtifacts', async () => {
          const result = await api.getCloudArtifacts(requestAgentUID, 'active', { signal: controller.signal });
          return Array.isArray(result?.artifacts) ? result.artifacts : [];
        }, finalAttempt),
        loadSource('ownerArtifacts', async () => {
          const result = await api.listArtifactApps(requestAgentUID, { agentWindow: true, signal: controller.signal });
          return gatewayAppsAsArtifacts(result?.apps, requestAgentUID);
        }, finalAttempt),
      ];
      if (artifactRegistryRefreshKey) {
        requests.push(loadSource('publisherArtifacts', async () => {
          const result = await api.listArtifactApps(requestAgentUID, { agentCatalog: true, signal: controller.signal });
          return gatewayAppsAsArtifacts(result?.apps, requestAgentUID);
        }, finalAttempt));
      } else if (!polling) {
        publishSource('publisherArtifacts', []);
      }
      // Only scheduling waits for all sources, not rendering.
      await Promise.all(requests);

      if (!isCurrentRequest()) return;
      if (!polling && attempt < retryDelays.length) {
        requestTimer = window.setTimeout(() => {
          requestTimer = null;
          loadArtifacts(attempt + 1, false);
        }, retryDelays[attempt]);
        return;
      }
      if (shouldPollActivePreview) {
        requestTimer = window.setTimeout(() => {
          requestTimer = null;
          loadArtifacts(0, true);
        }, ARTIFACT_REGISTRY_POLL_MS);
      }
    };

    loadArtifacts();
    return () => {
      cancelled = true;
      controller.abort();
      if (requestTimer) window.clearTimeout(requestTimer);
    };
  }, [
    activeArtifactAgentUID,
    activePreviewArtifactId,
    artifactRegistryRefreshEpoch,
    artifactRegistryRefreshKey,
  ]);

  useEffect(() => {
    if (!activePreviewArtifactId
      || latestActivePreviewVersion <= activePreviewArtifactVersion
      || !latestActivePreviewURL) {
      setPendingArtifactRefresh(null);
      setVerifiedArtifactRefresh(null);
      return;
    }
    const refreshURL = artifactURLForVersion(latestActivePreviewURL, latestActivePreviewVersion);
    if (!refreshURL) {
      setPendingArtifactRefresh(null);
      setVerifiedArtifactRefresh(null);
      return;
    }

    const candidate = createCloudArtifactPreviewFile({
      id: activePreviewArtifactId,
      title: latestActivePreviewTitle || previewFile?.name || activePreviewArtifactId,
      kind: latestActivePreviewKind,
      url: refreshURL,
      publish_version: latestActivePreviewVersion,
      agent_uid: activeArtifactAgentUID,
    });
    const candidateKey = artifactRefreshFileKey(candidate);
    setVerifiedArtifactRefresh((current) => (
      artifactRefreshFileKey(current) === candidateKey ? current : null
    ));
    setPendingArtifactRefresh((current) => (
      artifactRefreshFileKey(current) === candidateKey ? current : candidate
    ));
  }, [
    activeArtifactAgentUID,
    activePreviewArtifactId,
    activePreviewArtifactVersion,
    artifactRegistryRevision,
    latestActivePreviewKind,
    latestActivePreviewTitle,
    latestActivePreviewURL,
    latestActivePreviewVersion,
    previewFile?.name,
  ]);

  const handleArtifactRefreshReady = useCallback((candidate) => {
    const candidateKey = artifactRefreshFileKey(candidate);
    if (!candidateKey || artifactRefreshFileKey(pendingArtifactRefresh) !== candidateKey) return;
    setVerifiedArtifactRefresh((current) => (
      artifactRefreshFileKey(current) === candidateKey ? current : candidate
    ));
  }, [pendingArtifactRefresh]);

  useEffect(() => {
    const candidate = verifiedArtifactRefresh;
    const candidateKey = artifactRefreshFileKey(candidate);
    if (!candidateKey || artifactRefreshFileKey(pendingArtifactRefresh) !== candidateKey) return undefined;

    let cancelled = false;
    const candidateAgentUID = Number(candidate?.artifact_agent_uid || 0);
    const candidateArtifactID = String(candidate?.artifact_id || '');
    const candidateVersion = Number(candidate?.publish_version || 0);
    const clearCandidate = () => {
      if (cancelled) return;
      setPendingArtifactRefresh((current) => (
        artifactRefreshFileKey(current) === candidateKey ? null : current
      ));
      setVerifiedArtifactRefresh((current) => (
        artifactRefreshFileKey(current) === candidateKey ? null : current
      ));
    };
    const applyWhenCurrentPageAllows = async () => {
      const currentFocus = activeArtifactFocusRef.current;
      const candidateFocus = artifactMessageFocusFromPreviewFile(
        candidate,
        topic,
        artifactTopicGenerationRef.current,
      );
      if (!currentFocus
        || !candidateFocus
        || activeTopicRef.current !== topic
        || activeArtifactAgentUIDRef.current !== candidateAgentUID
        || currentFocus.topic !== topic
        || currentFocus.topicGeneration !== artifactTopicGenerationRef.current
        || candidateFocus.topicGeneration !== artifactTopicGenerationRef.current
        || currentFocus.agentUid !== candidateAgentUID
        || currentFocus.artifactId !== candidateArtifactID
        || candidateVersion <= currentFocus.displayedVersion) {
        clearCandidate();
        return;
      }

      const currentBinding = activeArtifactFrameRef.current;
      const hasCurrentBinding = artifactBindingMatchesFocus(currentBinding, currentFocus);
      let currentPageContext = null;
      if (hasCurrentBinding) {
        currentPageContext = await requestArtifactPageContext(
          currentBinding,
          currentFocus.artifactRef,
        );
      }
      if (cancelled) return;
      const latestFocus = activeArtifactFocusRef.current;
      if (!latestFocus
        || latestFocus !== currentFocus
        || (hasCurrentBinding && activeArtifactFrameRef.current !== currentBinding)
        || activeTopicRef.current !== topic
        || artifactTopicGenerationRef.current !== currentFocus.topicGeneration
        || activeArtifactAgentUIDRef.current !== candidateAgentUID) {
        clearCandidate();
        return;
      }
      if (hasCurrentBinding && currentPageContext === null) return;
      if (currentPageContext?.dirty === true) return;

      setPreviewFileWithFocus(candidate);
      setPendingArtifactRefresh((current) => (
        artifactRefreshFileKey(current) === candidateKey ? null : current
      ));
      setVerifiedArtifactRefresh((current) => (
        artifactRefreshFileKey(current) === candidateKey ? null : current
      ));
    };

    void applyWhenCurrentPageAllows();
    return () => {
      cancelled = true;
    };
  }, [
    artifactRegistryRevision,
    pendingArtifactRefresh,
    setPreviewFileWithFocus,
    topic,
    verifiedArtifactRefresh,
  ]);

  const handleArtifactRefreshFailed = useCallback((candidate) => {
    const candidateKey = artifactRefreshFileKey(candidate);
    setPendingArtifactRefresh((current) => (
      artifactRefreshFileKey(current) === candidateKey ? null : current
    ));
    setVerifiedArtifactRefresh((current) => (
      artifactRefreshFileKey(current) === candidateKey ? null : current
    ));
  }, []);

  useEffect(() => {
    if (isGroup) {
      const isSingleAgentTask = isAgentTask && taskBotUID > 0 && groupAgentUID === taskBotUID;
      const isTwoPersonArtifactGroup = isTwoPersonGroupWithCurrentUser
        && groupAgentUID > 0
        && groupAgent?.cloud_artifacts_enabled === true;
      if (!isSingleAgentTask && !isTwoPersonArtifactGroup) {
        onActiveAgentChange?.(null);
        return;
      }
      const groupAgentIsOwner = groupAgent?.is_owner === true || groupAgent?.relation === 'owner';
      onActiveAgentChange?.({
        uid: groupAgentUID,
        relation: groupAgentIsOwner ? 'owner' : (groupAgent?.relation || 'friend'),
        isOwner: groupAgentIsOwner,
        cloud_artifacts_enabled: groupAgent?.cloud_artifacts_enabled === true,
      });
      return;
    }
    if (!peerIsBot || peerUID <= 0) {
      onActiveAgentChange?.(null);
      return;
    }
    onActiveAgentChange?.({
      uid: peerUID,
      relation: peerIsOwnedBot ? 'owner' : (resolvedPeerProfile?.relation || 'friend'),
      isOwner: peerIsOwnedBot,
      cloud_artifacts_enabled: resolvedPeerProfile?.cloud_artifacts_enabled === true,
    });
  }, [
    groupAgent?.cloud_artifacts_enabled,
    groupAgent?.id,
    groupAgent?.is_owner,
    groupAgent?.relation,
    groupAgent?.uid,
    isAgentTask,
    isGroup,
    isTwoPersonGroupWithCurrentUser,
    onActiveAgentChange,
    peerIsBot,
    peerIsOwnedBot,
    peerUID,
    resolvedPeerProfile?.cloud_artifacts_enabled,
    resolvedPeerProfile?.relation,
    taskBotUID,
  ]);

  useEffect(() => {
    if (isGroup && taskBotUID <= 0) {
      onAgentModelChange?.({ isBot: false, state: 'hidden', summary: null });
      return undefined;
    }
    if (!isGroup && (!peerIsBot || peerUID <= 0)) {
      onAgentModelChange?.({ isBot: false, state: 'hidden', summary: null });
      return undefined;
    }

    const quotaUID = isGroup ? taskBotUID : peerUID;
    let cancelled = false;
    onAgentModelChange?.({ isBot: true, state: 'loading', summary: null });
    const loadQuota = () => {
      api.getAgentQuota(quotaUID)
        .then((response) => {
          if (!cancelled) {
            const summary = response?.summary || null;
            onAgentModelChange?.({
              isBot: true,
              state: summary ? 'ready' : 'unavailable',
              summary,
            });
          }
        })
        .catch(() => {
          if (!cancelled) {
            onAgentModelChange?.({ isBot: true, state: 'unavailable', summary: null });
          }
        });
    };
    loadQuota();
    const interval = window.setInterval(loadQuota, 60000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [isGroup, onAgentModelChange, peerIsBot, peerUID, taskBotUID]);

  const memberMap = useMemo(() => {
    const map = new Map();
    members.forEach((member) => {
      const uid = parseUid(member?.user_id);
      if (uid > 0) map.set(uid, member);
    });
    return map;
  }, [members]);
  const inferredAgentUIDs = useMemo(() => {
    const uids = new Set(availableAgentUIDs);
    if (firstResponder?.uid) uids.add(firstResponder.uid);
    members.forEach((member) => {
      if (member?.is_bot || member?.account_type === 'bot') {
        const uid = parseUid(member.user_id);
        if (uid > 0) uids.add(uid);
      }
    });
    messages.forEach((message) => {
      if (isWorkingMessage(message) || isAssistantAuthoredMessage(message)) {
        const uid = parseUid(message?.from_uid);
        if (uid > 0) uids.add(uid);
      }
    });
    return uids;
  }, [availableAgentUIDs, firstResponder, members, messages]);
  const agentTyping = peerTyping && (inferredAgentUIDs.has(typingPeerUid) || (!isGroup && peerIsBot));
  const waitingAgentUid = (agentTyping ? typingPeerUid : 0) || awaitingAgentUid;
  const pendingReplyStatus = conversationConnection === 'connected' ? 'waiting' : conversationConnection;

  const messageById = useMemo(() => {
    const map = new Map();
    messages.forEach((message) => {
      if (message.id != null) map.set(String(message.id), message);
      else if (message.seq_id != null) map.set(String(message.seq_id), message);
    });
    return map;
  }, [messages]);

  const getSender = (msg) => {
    if (sameUID(msg.from_uid, user.uid)) {
      return {
        name: user.display_name || user.username,
        avatarUrl: user.avatar_url,
        isBot: user.account_type === 'bot',
      };
    }
    if (isGroup) {
      const senderUID = parseUid(msg.from_uid);
      const member = memberMap.get(senderUID);
      const rosterAgent = availableAgentByUID.get(senderUID);
      const senderProfile = member || rosterAgent || (sameUID(senderUID, firstResponder?.uid) ? firstResponder : null);
      return {
        name: senderProfile?.display_name
          || senderProfile?.username
          || msg.from_name
          || `usr${senderUID || msg.from_uid}`,
        avatarUrl: senderProfile?.avatar_url,
        isBot: Boolean(
          member?.is_bot
          || member?.account_type === 'bot'
          || rosterAgent
          || inferredAgentUIDs.has(senderUID)
          || isAssistantAuthoredMessage(msg),
        ),
      };
    }
    return {
      name: resolvedPeerProfile?.display_name || resolvedPeerProfile?.username || topicName || topic,
      avatarUrl: displayAvatarUrl,
      isBot: peerIsBot,
    };
  };

  // Group messages into working areas and text messages with consecutive checking
  const groupedMessages = useMemo(() => {
    // Topic props change before the layout effect swaps in the next history.
    // Never re-render outgoing rows with the next topic's actions and sender.
    if (messagesTopic !== topic) return [];
    const groups = [];
    const workingByExplicitTurn = new Map();
    const workingByFallbackTurn = new Map();
    let currentWorking = null;
    let latestHumanPromptKey = '';
    let latestHumanMessage = null;
    let prevSenderUid = null;
    let prevTime = 0;
    let prevVisibleSenderUid = null;
    let prevVisibleTime = 0;

    const registerWorkingGroup = (group) => {
      if (group.explicitTurnKey) {
        workingByExplicitTurn.set(group.explicitTurnKey, group);
      }
      if (group.fallbackTurnKey) {
        workingByFallbackTurn.set(group.fallbackTurnKey, group);
      }
    };

    const flushCurrentWorking = () => {
      if (!currentWorking) return;
      groups.push(currentWorking);
      registerWorkingGroup(currentWorking);
      currentWorking = null;
    };

    const findWorkingGroup = ({ explicitTurnKey, fallbackTurnKey }) => {
      if (explicitTurnKey) {
        const explicitMatch = workingByExplicitTurn.get(explicitTurnKey);
        if (explicitMatch) return explicitMatch;
        const fallbackMatch = fallbackTurnKey
          ? workingByFallbackTurn.get(fallbackTurnKey)
          : null;
        return fallbackMatch && !fallbackMatch.explicitTurnKey ? fallbackMatch : null;
      }
      return fallbackTurnKey ? workingByFallbackTurn.get(fallbackTurnKey) : null;
    };

    const belongsToCurrentWorking = ({ explicitTurnKey, fallbackTurnKey }) => {
      if (!currentWorking) return false;
      if (
        currentWorking.explicitTurnKey
        && explicitTurnKey
        && currentWorking.explicitTurnKey !== explicitTurnKey
      ) {
        return false;
      }
      if (currentWorking.fallbackTurnKey && fallbackTurnKey) {
        return currentWorking.fallbackTurnKey === fallbackTurnKey;
      }
      return true;
    };

    const timelineMessages = placeWikiInjections(messages, message => !isAssistantAuthoredMessage(message, getSender(message).isBot));
    timelineMessages.forEach((msg, index) => {
      const msgTime = new Date(msg.created_at || Date.now()).getTime();
      const senderUid = parseUid(msg.from_uid) || String(msg.from_uid || '');
      const isConsecutive = (prevSenderUid === senderUid && (msgTime - prevTime < 5 * 60 * 1000));
      const sender = getSender(msg);
      const assistantAuthored = isAssistantAuthoredMessage(msg, sender.isBot);

      if (isFinalTextMessage(msg) && !assistantAuthored) {
        latestHumanPromptKey = messageTurnIdentity(msg, index);
        latestHumanMessage = msg;
      }

      const turn = assistantWorkTurn(msg, sender.isBot, latestHumanPromptKey);

      if (isWorkingMessage(msg)) {
        let leadingNarrativeMessages = [];
        let leadingNarrativeIsConsecutive = null;
        if (messageHasActionTool(msg)) {
          const previousGroup = groups[groups.length - 1];
          const previousMessage = previousGroup?.message;
          const sameSender = messageSenderIdentity(previousMessage) === messageSenderIdentity(msg);
          const explicitTurnConflict = Boolean(
            previousGroup?.explicitTurnKey
            && turn.explicitTurnKey
            && previousGroup.explicitTurnKey !== turn.explicitTurnKey
          );
          const fallbackTurnConflict = Boolean(
            previousGroup?.fallbackTurnKey
            && turn.fallbackTurnKey
            && previousGroup.fallbackTurnKey !== turn.fallbackTurnKey
          );
          if (
            previousGroup?.type === 'text'
            && previousGroup.assistantAuthored
            && sameSender
            && !explicitTurnConflict
            && !fallbackTurnConflict
            && !displayGroupHasDeliveryArtifact(previousGroup)
          ) {
            const sourceMessages = previousGroup.sourceMessages || [previousGroup.message];
            leadingNarrativeMessages = sourceMessages.map(assistantProcessMessage);
            leadingNarrativeIsConsecutive = previousGroup.isConsecutive;
            groups.pop();
          }
        }

        if (currentWorking && !belongsToCurrentWorking(turn)) {
          flushCurrentWorking();
        }

        if (currentWorking) {
          currentWorking.messages.push(...leadingNarrativeMessages, msg);
          if (!currentWorking.explicitTurnKey && turn.explicitTurnKey) {
            currentWorking.explicitTurnKey = turn.explicitTurnKey;
          }
          if (!currentWorking.fallbackTurnKey && turn.fallbackTurnKey) {
            currentWorking.fallbackTurnKey = turn.fallbackTurnKey;
          }
        } else {
          const existingWorking = findWorkingGroup(turn);
          if (existingWorking) {
            existingWorking.messages.push(...leadingNarrativeMessages, msg);
            if (!existingWorking.explicitTurnKey && turn.explicitTurnKey) {
              existingWorking.explicitTurnKey = turn.explicitTurnKey;
            }
            if (!existingWorking.fallbackTurnKey && turn.fallbackTurnKey) {
              existingWorking.fallbackTurnKey = turn.fallbackTurnKey;
            }
            registerWorkingGroup(existingWorking);
          } else {
            currentWorking = {
              type: 'working',
              messages: [...leadingNarrativeMessages, msg],
              sender,
              isConsecutive: leadingNarrativeIsConsecutive ?? isConsecutive,
              explicitTurnKey: turn.explicitTurnKey,
              fallbackTurnKey: turn.fallbackTurnKey,
            };
          }
        }
        prevSenderUid = senderUid;
        prevTime = msgTime;
      } else {
        flushCurrentWorking();
        const displayMessage = msg;
        // Recalculate isConsecutive in case a working block just processed
        const textIsConsecutive = (prevSenderUid === senderUid && (msgTime - prevTime < 5 * 60 * 1000));
        const previousGroup = groups[groups.length - 1];
        const previousSourceMessages = previousGroup?.type === 'text'
          ? (previousGroup.sourceMessages || [previousGroup.message])
          : [];
        const previousMessage = previousSourceMessages[previousSourceMessages.length - 1];

        if (shouldMergeAssistantReply(previousMessage, displayMessage, previousGroup?.sender, sender, user.uid)) {
          const sourceMessages = [...previousSourceMessages, displayMessage];
          groups[groups.length - 1] = {
            ...previousGroup,
            message: mergeAssistantDisplayMessages(sourceMessages),
            sourceMessages,
            explicitTurnKey: previousGroup.explicitTurnKey || turn.explicitTurnKey,
            fallbackTurnKey: previousGroup.fallbackTurnKey || turn.fallbackTurnKey,
          };
          prevSenderUid = senderUid;
          prevTime = msgTime;
          prevVisibleSenderUid = senderUid;
          prevVisibleTime = msgTime;
          return;
        }

        const textIsConsecutiveWithoutWorking = (
          prevVisibleSenderUid === senderUid
          && (msgTime - prevVisibleTime < 5 * 60 * 1000)
        );

        const replyMessage = displayMessage.reply_to ? messageById.get(String(displayMessage.reply_to)) : null;
        const request = displayMessage.reply_to ? replyMessage : latestHumanMessage;
        groups.push({
          type: 'text',
          message: displayMessage,
          sourceMessages: [displayMessage],
          sender,
          replyMessage: replyMessage || null,
          followsShortenRequest: assistantAuthored && request?.content === SHORTEN_REPLY_REQUEST
            && request.reply_to > 0 && sameUID(request.from_uid, user.uid),
          isConsecutive: textIsConsecutive,
          isConsecutiveWithoutWorking: textIsConsecutiveWithoutWorking,
          assistantAuthored,
          explicitTurnKey: turn.explicitTurnKey,
          fallbackTurnKey: turn.fallbackTurnKey,
        });
        prevSenderUid = senderUid;
        prevTime = msgTime;
        prevVisibleSenderUid = senderUid;
        prevVisibleTime = msgTime;
      }
    });

    flushCurrentWorking();

    const hasVisibleExecution = workingState.active && sameUID(workingState.responderUid, waitingAgentUid)
      && groups.some(group => group.type === 'working' && sameUID(group.messages[0].from_uid, waitingAgentUid)
        && (showThinking || liquidConversation || hasWorkingSources(group.messages)));
    if (waitingAgentUid && !runtimePlan && !hasVisibleExecution
      && !messages.some(message => message._streaming && sameUID(message.from_uid, waitingAgentUid))) {
      const message = { id: `waiting:${topic}:${waitingAgentUid}`, from_uid: waitingAgentUid, content: '' };
      groups.push({ type: 'pending', message, sender: getSender(message), assistantAuthored: true });
    }

    const previousGroups = committedTimelineGroupsRef.current.topic === topic
      ? committedTimelineGroupsRef.current.groups
      : [];
    return reuseUnchangedTimelineGroups(retainTimelineGroupKeys(
      reconcileRenderedGroupConsecutiveness([
        ...reorderAssistantTurnGroups(groups.filter(group => group.type !== 'pending'), liquidConversation),
        ...groups.filter(group => group.type === 'pending'),
      ]),
      previousGroups,
    ), previousGroups);
  }, [
    availableAgentByUID,
    inferredAgentUIDs,
    isGroup,
    memberMap,
    messageById,
    messages,
    messagesTopic,
    liquidConversation,
    waitingAgentUid,
    firstResponder,
    workingState.active,
    workingState.responderUid,
    runtimePlan,
    showThinking,
    peerIsBot,
    resolvedPeerProfile,
    displayAvatarUrl,
    topic,
    topicAvatarUrl,
    topicName,
    user.uid,
  ]);

  useLayoutEffect(() => {
    if (historyLoaded && firstTurnMotionRef.current && messagesTopic === topic) {
      const cancel = animateFirstTurn(chatColumnRef.current, firstTurnMotionRef.current);
      firstTurnMotionRef.current = null;
      return cancel;
    }
  }, [historyLoaded, messagesTopic, topic]);

  useLayoutEffect(() => {
    committedTimelineGroupsRef.current = { topic, groups: groupedMessages };
  }, [topic, groupedMessages]);

  const latestConversationWorking = new Map();
  const conversationReplies = new Map();
  // Rebuilt on every keystroke otherwise: the composer lives in this component,
  // so a long conversation pays for this index on each character typed.
  const conversationMessageOrder = useMemo(
    () => new Map(messages.map((message, index) => [message.id, index])),
    [messages],
  );
  groupedMessages.forEach(group => {
    if (group.type === 'working') latestConversationWorking.set(messageSenderIdentity(group.messages[0]), group);
    else if (group.assistantAuthored && !group.message?._streaming) {
      const last = (group.sourceMessages || [group.message]).at(-1);
      for (const key of [group.explicitTurnKey, group.fallbackTurnKey].filter(Boolean)) {
        conversationReplies.set(key, conversationMessageOrder.get(last.id) ?? -1);
      }
    }
  });
  // Only the current turn can revise an inferred receipt association. Keep
  // historical bindings and run ownership when later turns start.
  const conversationTaskBindings = new Map(conversationTaskBindingsRef.current.topic === topic
    ? conversationTaskBindingsRef.current.bindings : []);
  const conversationTaskOwners = new Map(conversationTaskBindingsRef.current.topic === topic
    ? conversationTaskBindingsRef.current.owners : []);
  const latestHumanGroup = useMemo(() => [...groupedMessages].reverse().find(group => group.type === 'text' && !group.assistantAuthored
    && isFinalTextMessage(group.message)), [groupedMessages]);
  const latestHumanMessage = latestHumanGroup?.sourceMessages?.at(-1) || latestHumanGroup?.message;
  const latestHumanPromptKey = latestHumanMessage ? messageTurnIdentity(latestHumanMessage) : '';
  // Cached history may omit a newer turn. Only infer ownership after a
  // successful refresh; keep existing associations while loading or on error.
  const canInferConversationTasks = historyLoaded && !refreshingHistory && !historyError;
  for (const [uid, group] of latestConversationWorking) {
    if (!canInferConversationTasks
      || group.messages.some(message => message.metadata?.run_id || assistantReplyTurnKey(message))) continue;
    // A receipt arriving before the new turn's first working message must not
    // attach to the previous prompt's group.
    if (latestHumanPromptKey && group.fallbackTurnKey !== `${uid}:prompt:${latestHumanPromptKey}`) continue;
    let newestKey = null;
    for (const [key, task] of Object.entries(conversationTasks)) {
      if (task.topic_id !== topic || !key.startsWith(`${uid}:`)) continue;
      if (!newestKey || Date.parse(task.updated_at) > Date.parse(conversationTasks[newestKey].updated_at)) newestKey = key;
    }
    if (!newestKey) continue;
    const owner = conversationTaskOwners.get(newestKey);
    if (owner && owner !== group.renderKey) continue;
    if (Date.parse(conversationTasks[newestKey].updated_at) < Date.parse(latestHumanMessage?.created_at)) continue;
    conversationTaskBindings.set(group.renderKey, newestKey);
    // A corrected inference must not free the previous run for another group.
    conversationTaskOwners.set(newestKey, group.renderKey);
  }
  useLayoutEffect(() => {
    conversationTaskBindingsRef.current = { topic, bindings: conversationTaskBindings, owners: conversationTaskOwners };
  });
  const unexpiredConversationTask = (key) => {
    const task = conversationTasks[key];
    return task && ['running', 'waiting'].includes(task.state) && Date.parse(task.expires_at) <= Date.now()
      ? null : task;
  };
  const conversationExecutionState = (group) => {
    const uid = messageSenderIdentity(group.messages[0]);
    const task = conversationTaskForGroup(group);
    if (task && ['completed', 'failed', 'cancelled', 'stale'].includes(task.state)) return task.state;
    const lastWorkingOrder = Math.max(...group.messages.map(message => conversationMessageOrder.get(message.id) ?? -1));
    const replyOrder = conversationReplies.get(group.explicitTurnKey || group.fallbackTurnKey) ?? -1;
    const hasFinalReply = replyOrder > lastWorkingOrder || group.conversationReplied;
    // The runtime sends the visible reply before its asynchronous terminal
    // task_status. Do not keep showing an active task after that reply arrives.
    if (hasFinalReply && (!task || ['running', 'waiting'].includes(task.state))) return 'replied';
    const latest = latestConversationWorking.get(uid) === group;
    const runActive = group.messages.some(message => (
      conversationActivity[`${uid}:${assistantReplyTurnKey(message)}`]
    ));
    const stop = [...conversationStops].reverse().find(entry => (
      entry.messageId != null
        ? group.messages.some(message => message.id === entry.messageId)
        : latest && String(entry.uid) === uid
          && (!entry.streamId || group.messages.some(message => getStreamId(message) === entry.streamId))
    ));
    if (stop) return stop.state;
    if (!latest && !runActive) return 'idle';
    if (conversationConnection !== 'connected') return conversationConnection;
    if (task?.state === 'idle') return 'idle';
    if (task?.state === 'waiting') return 'waiting';
    // Publisher-backed task_status outranks the 30s conversation-activity
    // guess: agents can stay silent between progress events far longer.
    if (task?.state === 'running') return 'running';
    return runActive || (latest && conversationActivity[uid]) ? 'running' : 'idle';
  };
  function conversationTaskForGroup(group) {
    const uid = messageSenderIdentity(group.messages[0]);
    let hasRunKey = false;
    for (const message of [...group.messages].reverse()) {
      const run = message.metadata?.run_id || assistantReplyTurnKey(message);
      if (!run) continue;
      hasRunKey = true;
      if (conversationTasks[`${uid}:${run}`]) return unexpiredConversationTask(`${uid}:${run}`);
    }
    // Explicit run/turn keys never fall back to a different run. Unkeyed
    // groups only consume the receipt already associated with their turn.
    return hasRunKey ? null : unexpiredConversationTask(conversationTaskBindings.get(group.renderKey));
  }

  const conversationShareCandidates = useMemo(() => (
    groupedMessages
      .filter((group) => group.type === 'text' && Boolean(conversationShareText(group.message)))
      .map((group, index) => ({
        key: conversationShareMessageKey(group.message, index),
        message: group.message,
        senderName: group.sender?.name || group.message?.from_name || 'CatsCo',
        isSelf: sameUID(group.message?.from_uid, user.uid),
      }))
  ), [groupedMessages, user.uid]);
  const conversationShareCandidateByMessage = useMemo(() => new Map(
    conversationShareCandidates.map((candidate) => [candidate.message, candidate]),
  ), [conversationShareCandidates]);
  const conversationShareCandidateByKey = useMemo(() => new Map(
    conversationShareCandidates.map((candidate) => [candidate.key, candidate]),
  ), [conversationShareCandidates]);
  const selectedConversationShareItems = useMemo(() => (
    conversationShareCandidates.filter((candidate) => conversationShareSelectedKeys.includes(candidate.key))
  ), [conversationShareCandidates, conversationShareSelectedKeys]);
  const canOpenConversationShare = historyLoaded && (messages.length > 0 || !historyError);

  const resetConversationSharePreview = useCallback(() => {
    setConversationSharePreviewOpen(false);
    setConversationShareImages([]);
    setConversationSharePreviewPage(0);
    setConversationShareDownloading(false);
    setConversationShareManualSaveAvailable(false);
  }, []);

  const transitionConversationShare = useCallback(({ mode, selectedKeys = [] }) => {
    setConversationShareMode(mode);
    setConversationShareSelectedKeys(selectedKeys);
    resetConversationSharePreview();
    setConversationShareError('');
  }, [resetConversationSharePreview]);

  const closeConversationShare = useCallback(() => {
    transitionConversationShare({ mode: false });
  }, [transitionConversationShare]);

  const startConversationShareFromMessage = useCallback((candidate) => {
    if (!candidate?.key) return;
    transitionConversationShare({
      mode: true,
      selectedKeys: [candidate.key],
    });
  }, [transitionConversationShare]);

  useEffect(() => {
    closeConversationShare();
  }, [closeConversationShare, topic]);

  const toggleConversationShareMessage = useCallback((candidate) => {
    if (!candidate?.key) return;
    setConversationShareSelectedKeys((current) => {
      if (current.includes(candidate.key)) {
        setConversationShareError('');
        return current.filter((key) => key !== candidate.key);
      }
      if (current.length >= MAX_CONVERSATION_SHARE_MESSAGES) {
        setConversationShareError(`一次最多选择 ${MAX_CONVERSATION_SHARE_MESSAGES} 条消息。`);
        return current;
      }
      setConversationShareError('');
      return [...current, candidate.key];
    });
  }, []);

  const generateConversationShareImage = useCallback(async () => {
    if (selectedConversationShareItems.length === 0) {
      setConversationShareError('请先选择至少一条有内容的消息。');
      return;
    }
    setConversationShareGenerating(true);
    setConversationShareError('');
    setConversationShareManualSaveAvailable(false);
    try {
      const root = typeof document === 'undefined' ? null : document.documentElement;
      const theme = root?.dataset.theme === 'liquid' && root.dataset.liquidVariant === 'green'
        ? 'liquid-green'
        : (root?.dataset.theme || 'light');
      const result = await renderConversationShareImage({
        items: selectedConversationShareItems,
        topicName: displayName || topicName || topic || '对话',
        theme,
      });
      const pages = Array.isArray(result.pages) && result.pages.length > 0
        ? result.pages
        : [result];
      if (!pages.every((page) => page?.dataUrl)) {
        throw new Error('生成分享图失败，请重试。');
      }
      setConversationShareImages(pages);
      setConversationSharePreviewPage(0);
      setConversationSharePreviewOpen(true);
    } catch (error) {
      setConversationShareError(error?.message || '生成分享图失败，请重试。');
    } finally {
      setConversationShareGenerating(false);
    }
  }, [displayName, selectedConversationShareItems, topic, topicName]);

  const saveConversationShareImages = useCallback(async ({ all = false } = {}) => {
    if (conversationShareDownloading || !conversationSharePreviewImage) return;
    setConversationShareDownloading(true);
    setConversationShareError('');
    setConversationShareManualSaveAvailable(false);
    try {
      let saved;
      if (all && conversationShareImages.length > 1) {
        saved = await downloadConversationShareImages(conversationShareImages.map((image) => image.dataUrl));
      } else if (conversationShareImages.length > 1) {
        saved = await downloadConversationShareImage(
          conversationSharePreviewImage.dataUrl,
          `catsco-conversation-share-${String(conversationSharePreviewPage + 1).padStart(2, '0')}.png`,
        );
      } else {
        saved = await downloadConversationShareImage(conversationSharePreviewImage.dataUrl);
      }
      if (!saved) {
        const canOpenCurrentImage = !all || conversationShareImages.length <= 1;
        setConversationShareManualSaveAvailable(canOpenCurrentImage);
        setConversationShareError(
          all && conversationShareImages.length > 1
            ? '无法一次保存全部图片。请使用“下载当前 PNG”逐张保存，或在系统分享菜单中选择保存。'
            : '无法启动图片保存。请在新标签页中打开图片后，使用浏览器的保存功能。',
        );
      }
    } catch {
      setConversationShareError('无法启动图片保存。请检查浏览器的下载或弹窗权限后重试。');
    } finally {
      setConversationShareDownloading(false);
    }
  }, [
    conversationShareDownloading,
    conversationShareImages,
    conversationSharePreviewImage,
    conversationSharePreviewPage,
  ]);

  const openConversationShareImageManually = useCallback(() => {
    if (conversationShareDownloading || !conversationSharePreviewImage) return;
    setConversationShareError('');
    if (openConversationShareImageForManualSave(conversationSharePreviewImage.dataUrl)) {
      setConversationShareManualSaveAvailable(false);
      return;
    }
    setConversationShareError('无法在新标签页中打开图片。请检查浏览器的弹窗权限后重试。');
  }, [conversationShareDownloading, conversationSharePreviewImage]);

  useEffect(() => {
    if (!conversationShareMode) return;
    setConversationShareSelectedKeys((current) => current.filter(
      (key) => conversationShareCandidateByKey.has(key),
    ));
  }, [conversationShareCandidateByKey, conversationShareMode]);

  useEffect(() => {
    if (!conversationSharePreviewOpen) return undefined;
    const previousActiveElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const focusableSelector = [
      'a[href]',
      'button:not([disabled])',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setConversationSharePreviewOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(
        conversationSharePreviewRef.current?.querySelectorAll(focusableSelector) || [],
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!focusable.includes(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    conversationSharePreviewCloseRef.current?.focus();
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (previousActiveElement?.isConnected) previousActiveElement.focus();
    };
  }, [conversationSharePreviewOpen]);

  const hasPersistedRuntimePlan = useMemo(() => {
    if (!runtimePlan) return false;

    let latestHumanPromptIndex = -1;
    messages.forEach((message, index) => {
      const senderIsBot = sameUID(message.from_uid, user.uid)
        ? user.account_type === 'bot'
        : isGroup
          ? inferredAgentUIDs.has(parseUid(message.from_uid))
          : peerIsBot;
      if (isFinalTextMessage(message) && !isAssistantAuthoredMessage(message, senderIsBot)) {
        latestHumanPromptIndex = index;
      }
    });

    const currentTurnMessages = runtimePlan.turnKey
      ? messages
      : messages.slice(latestHumanPromptIndex + 1);
    const latestPersistedPlan = [...currentTurnMessages].reverse().find((message) => (
      messageContainsUpdatePlan(message)
      && runtimePlanSourceMatches(message, runtimePlan)
    ));
    return Boolean(
      latestPersistedPlan
      && workingPlanMatchesRuntimePlan(latestPersistedPlan, runtimePlan)
    );
  }, [
    isGroup,
    inferredAgentUIDs,
    messages,
    peerIsBot,
    runtimePlan,
    user.account_type,
    user.uid,
  ]);

  // Editing and failed-send recovery share a temporary buffer per topic.
  // Both paths must leave the original draft available on cancel or send.

  const pendingEditFocus = useRef(null);
  useLayoutEffect(() => {
    const pending = pendingEditFocus.current;
    if (!pending) return;
    if (pending.buffer !== editStore) {
      pendingEditFocus.current = null;
      return;
    }
    // The draft store syncs the textarea in a separate render.
    if (pending.input !== input) return;
    pendingEditFocus.current = null;
    textareaRef.current?.focus({ preventScroll: true });
    textareaRef.current?.setSelectionRange(pending.caret, pending.caret);
  }, [editStore, input]);

  const openEdit = useCallback(({ input, attachments, mentions, reply, failedSend, caret = input.length }) => {
    const buffer = { failedSend, recovery: createComposerQueueStore(), current: {
      inputDrafts: new Map([[topic, input]]),
      structuredMentionDrafts: new Map([[topic, mentions]]),
      attachmentDrafts: new Map([[topic, attachments]]),
      replyDrafts: new Map([[topic, reply]]),
      phoneUploadSessions: new Map(),
    } };
    pendingEditFocus.current = { buffer, input, caret };
    closeDraftSuggestions();
    setEditStores(current => new Map(current).set(topic, buffer));
  }, [topic, closeDraftSuggestions]);
  const handleEditMessage = useCallback((message, originalReply = null) => {
    if (sendingTopics.current.has(topic) || isUploadingAttachment) return;
    let replay;
    try {
      replay = editableReplayDraft(message, isGroup ? mentionDisplayNames : null);
    } catch (error) {
      setAttachmentStatus({ tone: 'error', message: error.message });
      return;
    }
    const { text: originalText, attachments: restoredAttachments, selections } = replay;
    if (!originalText.trim() && restoredAttachments.length === 0) return;
    openEdit({ input: originalText, attachments: restoredAttachments, mentions: selections, reply: originalReply, caret: replay.caret });
    setAttachmentStatus(null);
  }, [topic, isUploadingAttachment, openEdit, isGroup, mentionDisplayNames]);

  const questionNavigationItems = useMemo(
    () => mergeQuestionNavigationItems(
      questionIndexItems,
      collectQuestionNavigationItems(messages, user.uid),
    ),
    [messages, questionIndexItems, user.uid],
  );

  const clearPendingQuestionJump = useCallback(() => {
    pendingQuestionJumpRef.current = '';
    if (questionJumpReleaseTimerRef.current) {
      window.clearTimeout(questionJumpReleaseTimerRef.current);
      questionJumpReleaseTimerRef.current = null;
    }
  }, []);

  const scheduleQuestionJumpRelease = useCallback(() => {
    if (questionJumpReleaseTimerRef.current) {
      window.clearTimeout(questionJumpReleaseTimerRef.current);
    }
    questionJumpReleaseTimerRef.current = window.setTimeout(() => {
      pendingQuestionJumpRef.current = '';
      questionJumpReleaseTimerRef.current = null;
    }, QUESTION_JUMP_RELEASE_DELAY);
  }, []);

  useEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return undefined;
    const anchors = Array.from(timeline.querySelectorAll('[data-conversation-question]'));
    visibleQuestionAnchorsRef.current = new Map();
    if (anchors.length === 0) {
      setActiveQuestionKey('');
      return undefined;
    }

    if (typeof window.IntersectionObserver !== 'function') {
      const fallbackKey = anchors[0].dataset.conversationQuestion || '';
      setActiveQuestionKey((current) => current || fallbackKey);
      return undefined;
    }

    const observer = new window.IntersectionObserver((entries) => {
      if (pendingQuestionJumpRef.current) return;
      const visibleAnchors = visibleQuestionAnchorsRef.current;
      entries.forEach((entry) => {
        const key = entry.target.dataset.conversationQuestion || '';
        if (!key) return;
        if (entry.isIntersecting) {
          visibleAnchors.set(key, entry.boundingClientRect.top);
        } else {
          visibleAnchors.delete(key);
        }
      });
      const nextEntry = Array.from(visibleAnchors.entries())
        .sort((left, right) => left[1] - right[1])[0];
      if (!nextEntry) return;
      setActiveQuestionKey((current) => current === nextEntry[0] ? current : nextEntry[0]);
    }, {
      root: timeline,
      rootMargin: '-18% 0px -68% 0px',
      threshold: 0,
    });

    anchors.forEach((anchor) => observer.observe(anchor));
    return () => {
      observer.disconnect();
      visibleQuestionAnchorsRef.current = new Map();
    };
  }, [questionNavigationItems]);

  useEffect(() => () => {
    if (questionJumpReleaseTimerRef.current) {
      window.clearTimeout(questionJumpReleaseTimerRef.current);
    }
  }, []);

  const jumpToQuestion = useCallback(async (questionKey) => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    questionJumpAbortControllerRef.current?.abort();
    const target = Array.from(timeline.querySelectorAll('[data-conversation-question]'))
      .find((anchor) => anchor.dataset.conversationQuestion === questionKey);
    clearPendingQuestionJump();
    pendingQuestionJumpRef.current = questionKey;
    setActiveQuestionKey(questionKey);
    if (target) {
      scheduleQuestionJumpRelease();
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    const archivedQuestion = questionNavigationItems.find((item) => item.key === questionKey);
    if (!archivedQuestion?.id) {
      clearPendingQuestionJump();
      return;
    }

    stickToBottomRef.current = false;
    previousScrollRef.current = null;
    pendingOlderHistoryAnchorRef.current = null;
    const targetTopic = topic;
    const controller = new AbortController();
    questionJumpAbortControllerRef.current = controller;
    try {
      const res = await api.getMessages(
        targetTopic,
        PAGE_SIZE,
        0,
        true,
        archivedQuestion.id + 1,
        { signal: controller.signal, timeoutMs: HISTORY_REQUEST_TIMEOUT_MS },
      );
      if (activeTopicRef.current !== targetTopic) {
        clearPendingQuestionJump();
        return;
      }
      const { visibleMessages } = normalizeHistoryMessages(res.messages || []);
      if (!visibleMessages.some(
        (message, index) => questionNavigationKey(message, index) === questionKey,
      )) {
        clearPendingQuestionJump();
        return;
      }
      setMessages((prev) => mergeMessages(visibleMessages, prev));
    } catch (error) {
      clearPendingQuestionJump();
    } finally {
      if (questionJumpAbortControllerRef.current === controller) {
        questionJumpAbortControllerRef.current = null;
      }
    }
  }, [clearPendingQuestionJump, questionNavigationItems, scheduleQuestionJumpRelease, topic]);

  React.useLayoutEffect(() => {
    const questionKey = pendingQuestionJumpRef.current;
    const timeline = timelineRef.current;
    if (!questionKey || !timeline) return;
    const target = Array.from(timeline.querySelectorAll('[data-conversation-question]'))
      .find((anchor) => anchor.dataset.conversationQuestion === questionKey);
    if (!target) return;
    scheduleQuestionJumpRelease();
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [messages, scheduleQuestionJumpRelease]);

  const revealTimelineMessage = useCallback((targetMessageId) => {
    const target = timelineRef.current?.querySelector(
      `[data-search-message-id="${targetMessageId}"], [data-merged-message-ids~="${targetMessageId}"]`,
    );
    if (!target) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    setHighlightedMessageId(targetMessageId);
    if (messageHighlightTimerRef.current) window.clearTimeout(messageHighlightTimerRef.current);
    messageHighlightTimerRef.current = window.setTimeout(() => setHighlightedMessageId(0), 3000);
  }, []);

  const pendingQuoteJump = useRef(null);
  const quoteJumpRequest = useRef(null);
  useEffect(() => () => {
    quoteJumpRequest.current?.abort();
    pendingQuoteJump.current = null;
    clearReplyHighlight.current?.();
  }, [topic, user.uid, replyTo]);

  const jumpToQuote = useCallback(async (id, source = null, messageId = id) => {
    const anchorId = Number(id);
    if (!anchorId || activeTopicRef.current !== topic) return;
    setAttachmentStatus(current => current?.source === 'quote-jump' ? null : current);
    quoteJumpRequest.current?.abort();
    pendingQuoteJump.current = null;
    clearReplyHighlight.current?.();
    const timeline = timelineRef.current;
    const target = timeline?.querySelector(`[data-search-message-id="${anchorId}"]`);
    if (target) {
      clearReplyHighlight.current = revealReplyExcerpt(timeline, target, source);
      return;
    }
    const controller = new AbortController();
    quoteJumpRequest.current = controller;
    try {
      const result = await api.getMessages(topic, PAGE_SIZE, 0, false, 0,
        { aroundId: anchorId, signal: controller.signal, timeoutMs: HISTORY_REQUEST_TIMEOUT_MS });
      if (controller.signal.aborted || activeTopicRef.current !== topic) return;
      const { visibleMessages } = normalizeHistoryMessages(result.messages || []);
      const original = visibleMessages.find(item => Number(item.id) === Number(messageId))
        || visibleMessages.find(item => historyMessageID(item) === anchorId);
      if (!original) {
        setAttachmentStatus({ tone: 'info', source: 'quote-jump', message: '当前聊天记录中找不到这条原消息。' });
        return;
      }
      pendingQuoteJump.current = { anchorId: historyMessageID(original), source };
      stickToBottomRef.current = false;
      setMessages(current => mergeMessages(visibleMessages, current));
    } catch {
      if (!controller.signal.aborted && activeTopicRef.current === topic) {
        setAttachmentStatus({ tone: 'error', source: 'quote-jump', message: '原消息加载失败，点击引用可以重试。' });
      }
    }
  }, [topic]);
  React.useLayoutEffect(() => {
    const pending = pendingQuoteJump.current;
    if (!pending) return;
    pendingQuoteJump.current = null;
    const timeline = timelineRef.current;
    const target = timeline?.querySelector(`[data-search-message-id="${pending.anchorId}"]`);
    if (target) clearReplyHighlight.current = revealReplyExcerpt(timeline, target, pending.source);
    else setAttachmentStatus({ tone: 'info', source: 'quote-jump', message: '当前聊天记录中找不到这条原消息。' });
  }, [messages]);

  useEffect(() => {
    const targetMessageId = messageLocationRequest?.topicId === topic
      ? Number(messageLocationRequest.messageId) || 0
      : 0;
    if (targetMessageId && historyAroundRef.current === targetMessageId && historyLoaded && !refreshingHistory) {
      revealTimelineMessage(targetMessageId);
    }
    return () => {
      if (messageHighlightTimerRef.current) window.clearTimeout(messageHighlightTimerRef.current);
    };
  }, [historyLoaded, messageLocationRequest?.requestId, refreshingHistory, topic, revealTimelineMessage]);

  const handleTimelineInteraction = () => {
    cancelReadingFrame();
    restoringReading.current = null;
    clearPendingQuestionJump();
  };

  const handleTimelineScroll = (e) => {
    if (previewExpanded && !previewContextOpen) return;
    const el = e.target;
    const currentScrollTop = el.scrollTop;
    const previousScrollTop = lastTimelineScrollTopRef.current;
    const movedUp = currentScrollTop < previousScrollTop;
    const scrollPositionChanged = currentScrollTop !== previousScrollTop;
    lastTimelineScrollTopRef.current = currentScrollTop;
    if (movedUp && !isTimelineAtBottom(el)) {
      stickToBottomRef.current = false;
    } else if (isTimelineAtBottom(el) && !historyHasNewer) {
      readingStepsId.current = null;
      stickToBottomRef.current = true;
    }
    if (historyHasNewer && !newerHistoryNotice && !conversationShareMode && currentScrollTop > previousScrollTop
      && el.scrollHeight - currentScrollTop - el.clientHeight <= HISTORY_AUTO_LOAD_THRESHOLD) {
      newerAutoFillCountRef.current = 0;
      void loadNewerHistory();
    }
    if (scrollPositionChanged) readingSnapshot.current = null;
    if (scrollPositionChanged
      && loadingOlderRef.current
      && pendingOlderHistoryAnchorRef.current) {
      pendingOlderHistoryAnchorRef.current = captureTimelineReadingAnchor(el);
    }
    const pendingQuestionKey = pendingQuestionJumpRef.current;
    if (pendingQuestionKey) {
      setActiveQuestionKey((current) => current === pendingQuestionKey ? current : pendingQuestionKey);
      scheduleQuestionJumpRelease();
    } else if (stickToBottomRef.current && questionNavigationItems.length > 0) {
      const latestQuestionKey = questionNavigationItems[questionNavigationItems.length - 1].key;
      setActiveQuestionKey((current) => current === latestQuestionKey ? current : latestQuestionKey);
    }
    if (el.scrollTop <= HISTORY_AUTO_LOAD_THRESHOLD) {
      if (movedUp) olderHistoryPinnedRef.current = true;
      loadOlderHistory({ automatic: true });
    }
  };

  const openImagePreview = useCallback((imageId, trigger, payload = null, groups = null) => {
    const resolvedItem = imageGallery.find((item) => item.id === imageId)
      || imageGallery.find((item) => (
        payload?.url && item?.payload?.url === payload.url
      ))
      || imageGallery.find((item) => (
        payload?.thumbnail && item?.payload?.thumbnail === payload.thumbnail
      ));
    if (!resolvedItem) return;
    previewImageTriggerRef.current = trigger || null;
    galleryCursorRef.current = {
      offset: historyOffsetRef.current,
      beforeId: historyBeforeIDRef.current,
      hasMore: hasMoreHistoryRef.current,
    };
    setGalleryHasMore(hasMoreHistoryRef.current);
    setGalleryStatus('');
    setPreviewGroups(groups);
    setPreviewImageId(resolvedItem.id);
  }, [imageGallery]);

  const closeImagePreview = useCallback(() => {
    galleryAbortControllerRef.current?.abort();
    galleryAbortControllerRef.current = null;
    setGalleryLoading(false);
    setOlderGalleryItems([]);
    setGalleryStatus('');
    setPreviewImageId('');
    setPreviewGroups(null);
  }, []);

  const previewItems = useMemo(() => {
    if (!previewGroups) return imageGallery;
    const byId = new Map(imageGallery.map(item => [item.id, item]));
    return previewGroups.flatMap((ids, position) => ids.map(id => byId.get(id)).filter(Boolean).map(item => {
      const full = item.payload.screenshot_role === 'full' || item.payload.name === 'file-full.jpg';
      return { ...item, position: position + 1, total: previewGroups.length, view: full ? '全图' : '选区' };
    }));
  }, [imageGallery, previewGroups]);
  const previewImageIndex = previewItems.findIndex(item => item.id === previewImageId);
  const previewImage = previewItems[previewImageIndex];

  const addComparisonDraft = composerBlocked || fileDrafts ? undefined : (attachment, sourceTopic) => {
    const id = attachmentIdentity(attachment);
    if (!id || sourceTopic !== topic || activeTopicRef.current !== topic || sendingTopics.current.has(topic)) {
      return '当前无法添加，请稍后再试。';
    }
    if (pendingAttachmentsRef.current.some(item => attachmentIdentity(item) === id)) return '原版已在草稿中。';
    updateAttachmentDraft(topic, current => [...current, attachment]);
    return '原版已加入草稿，尚未发送。';
  };

  const restorePreviewWorkspace = useCallback(() => {
    setPreviewExpanded(false);
    setPreviewContextOpen(false);
    setPreviewComposerMinimized(false);
    setPreviewComposerActive(false);
    requestAnimationFrame(() => {
      chatColumnRef.current?.parentElement?.querySelector('.cc-workspace-fullscreen-action')?.focus({ preventScroll: true });
    });
  }, []);

  // Rows are memoized; a closure created per row on every render made every row
  // re-render on every keystroke and streamed chunk. Each row instead gets one
  // stable function per (action, group) that runs the latest implementation.
  const timelineGroupActionImplRef = useRef({});
  const timelineGroupActionCacheRef = useRef(new Map());
  const timelineGroupAction = (kind, renderKey) => {
    const cacheKey = `${kind}\u0000${renderKey}`;
    let action = timelineGroupActionCacheRef.current.get(cacheKey);
    if (!action) {
      action = (...args) => timelineGroupActionImplRef.current[kind]?.(renderKey, ...args);
      timelineGroupActionCacheRef.current.set(cacheKey, action);
    }
    return action;
  };
  useLayoutEffect(() => {
    const groupByKey = (renderKey) => groupedMessages.find((group) => group.renderKey === renderKey);
    timelineGroupActionImplRef.current = {
      share: (renderKey) => {
        const group = groupByKey(renderKey);
        const candidate = group ? conversationShareCandidateByMessage.get(group.message) : null;
        if (candidate) startConversationShareFromMessage(candidate);
      },
      wiki: (renderKey, eventId, trigger) => {
        const group = groupByKey(renderKey);
        if (!group || group.type !== 'working') return;
        if (!eventId && injectionOpen && wikiInjection.turn === group.renderKey) {
          closeInjection();
          return;
        }
        const batches = workingWikiInjections(group.messages);
        const previous = wikiInjection?.turn === group.renderKey ? wikiInjection.selected : null;
        const selected = eventId ?? previous ?? batches[0]?.event_id;
        if (!selected) return;
        injectionTrigger.current = trigger;
        if (previewExpanded) restorePreviewWorkspace();
        setWikiMemoryTopic('');
        const botUid = parseUid(group.messages[0].from_uid);
        setWikiInjection(current => ({
          topic, viewer: user.uid, turn: group.renderKey, agentUid: botUid, selected, open: true,
          opening: (current?.opening ?? 0) + 1,
        }));
      },
    };
  });
  useLayoutEffect(() => {
    // Drop actions for groups that left the timeline (topic switch, history reset).
    const liveKeys = new Set(groupedMessages.map((group) => group.renderKey));
    timelineGroupActionCacheRef.current.forEach((_, cacheKey) => {
      if (!liveKeys.has(cacheKey.slice(cacheKey.indexOf('\u0000') + 1))) {
        timelineGroupActionCacheRef.current.delete(cacheKey);
      }
    });
  }, [groupedMessages]);
  const togglePreviewWorkspace = useCallback(() => {
    if (previewExpanded) {
      restorePreviewWorkspace();
    } else if (window.innerWidth > 1024) {
      previewScrollBeforeExpandRef.current = timelineRef.current?.scrollTop ?? 0;
      setPreviewExpanded(true);
    }
  }, [previewExpanded, restorePreviewWorkspace]);
  const handleWorkspacePreviewChange = useCallback(active => {
    if (!active) {
      setPreviewExpanded(false);
      setPreviewContextOpen(false);
    }
  }, []);
  useEffect(() => {
    setPreviewExpanded(false);
    setPreviewContextOpen(false);
    setPreviewComposerMinimized(false);
    setPreviewComposerActive(false);
    setPreviewDockPoint(null);
    setPreviewDockPlacement(DEFAULT_PREVIEW_DOCK_PLACEMENT);
    previewScrollBeforeExpandRef.current = null;
  }, [topic]);
  useEffect(() => {
    if (!sidePanelOpen) {
      setPreviewExpanded(false);
      setPreviewContextOpen(false);
      setPreviewComposerMinimized(false);
    }
  }, [sidePanelOpen, cloudArtifactsListOpen, cloudArtifactsTab]);
  useLayoutEffect(() => {
    if (previewExpanded && previewContextOpen && timelineRef.current) {
      timelineRef.current.scrollTop = timelineRef.current.scrollHeight;
    } else if (!previewExpanded && previewWasExpandedRef.current && previewScrollBeforeExpandRef.current !== null) {
      if (timelineRef.current) timelineRef.current.scrollTop = previewScrollBeforeExpandRef.current;
      previewScrollBeforeExpandRef.current = null;
    }
    previewWasExpandedRef.current = previewExpanded;
  }, [previewExpanded, previewContextOpen]);
  const updatePreviewContextPlacement = useCallback((workspace, roomAbove, roomBelow) => {
    const showBelow = roomAbove < 360 && roomBelow > roomAbove;
    setPreviewContextPlacement(showBelow ? 'below' : 'above');
    const available = Math.max(0, Math.min(340, Math.floor((showBelow ? roomBelow : roomAbove) - 20)));
    workspace.style.setProperty('--cc-app-context-max-height', `${available}px`);
  }, []);
  useEffect(() => {
    if (!previewExpanded) {
      previewDockDragRef.current = null;
      previewDockSuppressClickRef.current = 0;
      previewDockSnapRef.current = null;
      previewDockAnimationRef.current?.cancel();
      setPreviewComposerActive(false);
      setPreviewDockDragging(false);
      setPreviewDockPoint(null);
    }
  }, [previewExpanded]);
  const openPreviewContext = useCallback(() => {
    const dock = chatColumnRef.current;
    const workspace = dock?.parentElement;
    if (workspace) {
      const bounds = workspace.getBoundingClientRect();
      const rect = dock.getBoundingClientRect();
      updatePreviewContextPlacement(workspace, rect.top - bounds.top, bounds.bottom - rect.bottom);
    }
    setPreviewContextOpen(true);
  }, [updatePreviewContextPlacement]);
  // Re-clamp after restoring, resizing, or adding attachments/lines. Observe the
  // dock rather than the timeline, which is an overlay and must not affect sizing.
  useLayoutEffect(() => {
    if (!previewExpanded) return undefined;
    const dock = chatColumnRef.current;
    const workspace = dock?.parentElement;
    if (!workspace) return undefined;
    const updateGeometry = () => {
      const bounds = workspace.getBoundingClientRect();
      const size = dock.getBoundingClientRect();
      const surface = workspace.querySelector('.cloud-artifacts-gateway-frame, .v3-file-preview-body');
      const surfaceTop = surface ? surface.getBoundingClientRect().top - bounds.top + PREVIEW_DOCK_MARGIN : PREVIEW_DOCK_MARGIN;
      const bottomAnchor = Math.max(PREVIEW_DOCK_MARGIN, bounds.height - size.height - PREVIEW_DOCK_MARGIN);
      const topAnchor = Math.max(PREVIEW_DOCK_MARGIN, Math.min(surfaceTop, bottomAnchor));
      const rightAnchor = Math.max(PREVIEW_DOCK_MARGIN, bounds.width - size.width - PREVIEW_DOCK_MARGIN);
      const verticalPlacement = previewDockPoint?.top ?? previewDockPlacement.y;
      const dockTop = typeof verticalPlacement === 'number'
        ? Math.max(topAnchor, Math.min(bottomAnchor, verticalPlacement))
        : verticalPlacement === 'top' ? topAnchor : bottomAnchor;

      // Use the calculated position to avoid a forced layout after setting the CSS anchors.
      workspace.style.setProperty('--cc-app-dock-top', `${topAnchor}px`);
      workspace.style.setProperty('--cc-app-dock-bottom-top', `${bottomAnchor}px`);
      workspace.style.setProperty('--cc-app-dock-right-left', `${rightAnchor}px`);
      if (previewDockPoint) {
        const left = Math.max(PREVIEW_DOCK_MARGIN, Math.min(rightAnchor, previewDockPoint.left));
        if (left !== previewDockPoint.left || dockTop !== previewDockPoint.top) {
          setPreviewDockPoint({ left, top: dockTop });
        }
      }
      updatePreviewContextPlacement(workspace, dockTop, bounds.height - dockTop - size.height);
    };
    let geometryFrame = null;
    const scheduleGeometry = () => {
      if (geometryFrame !== null) return;
      geometryFrame = requestAnimationFrame(() => {
        geometryFrame = null;
        updateGeometry();
      });
    };
    updateGeometry();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleGeometry) : null;
    observer?.observe(workspace);
    observer?.observe(dock);
    window.addEventListener('resize', scheduleGeometry);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', scheduleGeometry);
      if (geometryFrame !== null) cancelAnimationFrame(geometryFrame);
    };
  }, [previewExpanded, previewDockPoint, previewDockPlacement, previewComposerMinimized, previewContextOpen, updatePreviewContextPlacement]);
  useLayoutEffect(() => {
    if (!previewExpanded || previewDockDragging || previewDockPoint) return;
    const from = previewDockSnapRef.current;
    const dock = chatColumnRef.current;
    previewDockSnapRef.current = null;
    if (!from || !dock?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const to = dock.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.hypot(dx, dy) < 1) return;
    // Animate only the release, using an independent translate so the center
    // anchor's existing transform and the mounted composer stay intact.
    previewDockAnimationRef.current?.cancel();
    previewDockAnimationRef.current = dock.animate([
      { translate: `${dx}px ${dy}px` }, { translate: '0px 0px' },
    ], { duration: 180, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  }, [previewExpanded, previewDockDragging, previewDockPoint, previewDockPlacement]);
  useEffect(() => () => previewDockAnimationRef.current?.cancel(), []);
  const startPreviewDockDrag = useCallback(event => {
    previewDockSuppressClickRef.current = 0;
    if (!previewExpanded || event.button !== 0 || event.isPrimary === false) return;
    if (event.pointerType && event.pointerType !== 'mouse' && !event.target.closest('.cc-app-composer-toolbar')) return;
    if (event.target.closest('[role="listbox"], .v3-attachment-menu, .v3-agent-picker-menu, [role="dialog"]')) return;
    const workspace = chatColumnRef.current?.parentElement;
    const dock = chatColumnRef.current;
    if (!workspace || !dock) return;
    previewDockAnimationRef.current?.cancel();
    previewDockSnapRef.current = null;
    const workspaceRect = workspace.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    const initial = previewDockPoint || {
      left: dockRect.left - workspaceRect.left,
      top: dockRect.top - workspaceRect.top,
    };
    const control = event.target.closest('button, input, textarea');
    const initialCaptureTarget = control || event.currentTarget;
    previewDockDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: initial.left,
      top: initial.top,
      right: workspaceRect.width - dockRect.width - PREVIEW_DOCK_MARGIN,
      bottom: workspaceRect.height - dockRect.height - PREVIEW_DOCK_MARGIN,
      upper: parseFloat(workspace.style.getPropertyValue('--cc-app-dock-top')) || PREVIEW_DOCK_MARGIN,
      moved: false,
      startedAt: performance.now(),
      // Only populated text fields need a short selection grace period.
      // Buttons, the minimized launcher, and empty input drag immediately.
      textSelection: Boolean(event.target.closest('input, textarea, [contenteditable]')
        && (event.target.value || event.target.textContent)),
      captureTarget: event.currentTarget,
      initialCaptureTarget,
    };
    initialCaptureTarget.setPointerCapture?.(event.pointerId);
  }, [previewDockPoint, previewExpanded]);
  const movePreviewDock = useCallback(event => {
    const drag = previewDockDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < 5) return;
      // Quick movements over text keep native selection. A brief hold enables
      // dragging without making ordinary clicks on buttons wait for a timer.
      if (drag.textSelection && performance.now() - drag.startedAt < PREVIEW_COMPOSER_TEXT_DRAG_HOLD_MS) {
        previewDockDragRef.current = null;
        if (drag.initialCaptureTarget.hasPointerCapture?.(event.pointerId)) {
          drag.initialCaptureTarget.releasePointerCapture(event.pointerId);
        }
        return;
      }
      drag.captureTarget.setPointerCapture?.(event.pointerId);
      previewDockSuppressClickRef.current = Infinity;
      window.getSelection()?.removeAllRanges();
      setPreviewDockPoint({ left: drag.left, top: drag.top });
      setPreviewDockDragging(true);
      setPreviewContextOpen(false);
    }
    if (event.cancelable) event.preventDefault();
    drag.moved = true;
    drag.point = {
      left: Math.max(PREVIEW_DOCK_MARGIN, Math.min(drag.right, drag.left + event.clientX - drag.startX)),
      top: Math.max(drag.upper, Math.min(drag.bottom, drag.top + event.clientY - drag.startY)),
    };
    // Follow the pointer with a transform; avoid re-rendering the conversation
    // and re-measuring its layout on every mouse move.
    const dock = chatColumnRef.current;
    dock?.style.setProperty('--cc-app-dock-offset-x', `${drag.point.left - drag.left}px`);
    dock?.style.setProperty('--cc-app-dock-offset-y', `${drag.point.top - drag.top}px`);
  }, []);
  const finishPreviewDockDrag = useCallback(event => {
    const drag = previewDockDragRef.current;
    if (drag?.pointerId === event.pointerId) {
      previewDockDragRef.current = null;
      previewDockSuppressClickRef.current = 0;
      setPreviewDockDragging(false);
      if (drag.moved) {
        previewDockSuppressClickRef.current = performance.now() + 300;
        const dock = chatColumnRef.current;
        const bounds = dock?.parentElement?.getBoundingClientRect();
        if (bounds && event.type !== 'pointercancel') {
          dismissDockTip();
          const rect = dock.getBoundingClientRect();
          previewDockSnapRef.current = { left: rect.left, top: rect.top };
          const left = drag.point?.left ?? rect.left - bounds.left;
          const top = drag.point?.top ?? rect.top - bounds.top;
          const bottom = Math.max(PREVIEW_DOCK_MARGIN, bounds.height - rect.height - PREVIEW_DOCK_MARGIN);
          const right = Math.max(PREVIEW_DOCK_MARGIN, bounds.width - rect.width - PREVIEW_DOCK_MARGIN);
          const upper = parseFloat(dock.parentElement.style.getPropertyValue('--cc-app-dock-top')) || PREVIEW_DOCK_MARGIN;
          setPreviewDockPlacement({
            x: snapPreviewDockAxis(left, PREVIEW_DOCK_MARGIN, right, 'left', 'right'),
            y: snapPreviewDockAxis(top, upper, bottom, 'top', 'bottom'),
          });
        }
        setPreviewDockPoint(null);
      }
    }
  }, [dismissDockTip]);
  useEffect(() => {
    if (!previewExpanded) return undefined;
    document.addEventListener('pointermove', movePreviewDock, { capture: true, passive: false });
    document.addEventListener('pointerup', finishPreviewDockDrag, true);
    document.addEventListener('pointercancel', finishPreviewDockDrag, true);
    return () => {
      document.removeEventListener('pointermove', movePreviewDock, true);
      document.removeEventListener('pointerup', finishPreviewDockDrag, true);
      document.removeEventListener('pointercancel', finishPreviewDockDrag, true);
    };
  }, [previewExpanded, movePreviewDock, finishPreviewDockDrag]);
  const movePreviewDockWithKeyboard = useCallback(event => {
    const { key } = event;
    if (event.target.closest('button') || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return;
    event.preventDefault();
    dismissDockTip();
    setPreviewDockPlacement(current => {
      if (key === 'ArrowUp') return { ...current, y: 'top' };
      if (key === 'ArrowDown') return { ...current, y: 'bottom' };
      if (typeof current.x === 'number') return { ...current, x: key === 'ArrowLeft' ? 'left' : 'right' };
      const delta = key === 'ArrowLeft' ? -1 : 1;
      const nextColumn = PREVIEW_DOCK_COLUMNS[PREVIEW_DOCK_COLUMNS.indexOf(current.x) + delta];
      return nextColumn ? { ...current, x: nextColumn } : current;
    });
    setPreviewDockPoint(null);
    setPreviewContextOpen(false);
  }, [dismissDockTip]);
  const minimizePreviewComposer = useCallback(() => {
    setPreviewComposerMinimized(true);
    setPreviewContextOpen(false);
    setAttachmentMenuOpen(false);
    setShowMentionPicker(false);
    setShowCommandPalette(false);
  }, []);
  const restorePreviewComposer = useCallback(() => {
    setPreviewComposerMinimized(false);
    setPreviewComposerActive(true);
    requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
  }, []);
  useEffect(() => {
    if (!previewExpanded) return undefined;
    const closeContext = () => setPreviewContextOpen(false);
    const onBlur = () => {
      closeContext();
      setPreviewComposerActive(false);
      previewDockDragRef.current = null;
      previewDockSuppressClickRef.current = 0;
      setPreviewDockDragging(false);
      setPreviewDockPoint(null);
    };
    const onPointerDown = event => {
      if (!chatColumnRef.current?.contains(event.target)) {
        closeContext();
        setPreviewComposerActive(false);
      }
    };
    const onEscape = event => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented
        || gatewayAnnotationCapture || gatewayAnnotationMode !== 'off'
        || phoneUploadDialogOpen || previewImageId || conversationSharePreviewOpen) return;
      if (event.target instanceof Element && event.target.closest('.cloud-artifact-confirm, .cc-workbench-picker, .cc-version-dialog')) return;
      if (chatColumnRef.current?.parentElement?.querySelector(
        '.file-annotation-editor:not([data-mode="off"]), .cloud-artifacts-overflow[open]',
      )) return;
      event.preventDefault();
      event.stopPropagation();
      if (attachmentMenuOpen || showMentionPicker || commandPaletteVisible) {
        setAttachmentMenuOpen(false); setShowMentionPicker(false); setShowCommandPalette(false);
      } else if (previewContextOpen) {
        closeContext(); textareaRef.current?.focus({ preventScroll: true });
      } else if (previewComposerMinimized) {
        restorePreviewComposer();
      } else restorePreviewWorkspace();
    };
    const onResize = () => {
      if (window.innerWidth <= 1024) restorePreviewWorkspace();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onEscape, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onEscape, true);
      window.removeEventListener('resize', onResize);
    };
  }, [previewExpanded, previewContextOpen, restorePreviewWorkspace, gatewayAnnotationCapture,
    gatewayAnnotationMode, phoneUploadDialogOpen, previewImageId, conversationSharePreviewOpen,
    attachmentMenuOpen, showMentionPicker, commandPaletteVisible, previewComposerMinimized,
    restorePreviewComposer]);

  return (
    <>
      {attachApproval ? (
        <ConfirmDialog
          title={`要追加 ${attachApproval.names.length} 个文档修订版吗？`}
          lines={[
            ...attachApproval.selected.map(name => `已选附件 · ${name}`),
            ...attachApproval.names.map(name => `可选修订版 · ${name}`),
          ]}
          hint={attachApproval.selected.length
            ? '跳过修订版仍会发送已选附件。未发送的修订版会保留到下次。'
            : '选择只发文字会保留修订版，下次发送仍会提示。'}
          confirmLabel={attachApproval.selected.length
            ? `一起发送（${attachApproval.selected.length + attachApproval.names.length} 个附件）` : '一起发送'}
          cancelLabel={attachApproval.selected.length ? '跳过修订版' : '只发文字'}
          dismissLabel="返回编辑"
          onDismiss={() => {
            const opener = approvalOpener.current;
            settleAttachApproval(null);
            requestAnimationFrame(() => {
              if (activeTopicRef.current !== topic) return;
              const target = opener?.isConnected && opener !== document.body && !opener.disabled ? opener : textareaRef.current;
              target?.focus({ preventScroll: true });
            });
          }}
          onConfirm={() => settleAttachApproval(true)}
          onCancel={() => settleAttachApproval(false)}
        />
      ) : null}
      <div
        className={`v3-message-workspace${sidePanelOpen || wikiMemoryOpen ? ' has-preview' : ''}${previewExpanded ? ' cc-app-focus' : ''}${previewExpanded && previewContextOpen ? ' cc-app-context-open' : ''}${previewContextPlacement === 'below' ? ' cc-app-context-below' : ''}${previewComposerMinimized ? ' cc-app-composer-minimized' : ''}${previewComposerActive ? ' cc-app-composer-active' : ''}${previewDockDragging ? ' cc-app-dock-dragging' : ''}`}
        style={sidePanelOpen || wikiMemoryOpen ? { '--v3-file-preview-width': `${previewWidth}px` } : undefined}
      >
        <div ref={chatColumnRef} className="v3-chat-column" data-composer-position={`${dockY}-${dockX}`} style={previewExpanded ? {
          '--cc-app-dock-free-left': dockX === 'free' ? `${previewDockPlacement.x}px` : undefined,
          '--cc-app-dock-free-top': dockY === 'free' ? `${previewDockPlacement.y}px` : undefined,
          ...(previewDockPoint && {
            left: `${previewDockPoint.left}px`, right: 'auto', top: `${previewDockPoint.top}px`, bottom: 'auto', transform: 'none',
          }),
        } : undefined}>
          {renderTopBar ? renderTopBar(tide ? (
            !conversationShareMode && !openingAtBottom && historyLoaded && <React.Suspense fallback={null}>
              <TideResults key={topic} groups={groupedMessages} uid={user.uid} topic={topic}
                known={knownArtifacts} onLocate={revealTimelineMessage} onPreview={openFilePreview} onApp={openArtifactApp}/>
            </React.Suspense>
          ) : wikiMemoryEnabled && wikiMemoryAgents.length > 0 && (
            <button type="button" className="v3-action-btn" aria-label="记忆" title="记忆" aria-expanded={wikiMemoryOpen}
              onClick={() => {
                if (!wikiMemoryOpen && previewExpanded) restorePreviewWorkspace();
                setWikiMemoryTopic(wikiMemoryOpen && !injectionOpen ? '' : topic);
                setWikiInjection(null);
              }}>
              <BookOpen size={17} aria-hidden="true" />
            </button>
          )) : topBar}
          {/* A newly created task already accepted a message. Keep the fork
              guard and errors, but don't insert a transient status above it. */}
          <ConversationForkNotice fork={conversationFork} canCreate={forkEligible}
            historyLoading={!historyLoaded || firstResponder?.hasPreview} />
          <PublicationRepairPanel key={`${user.uid}:${topic}`} userUid={user.uid} topic={topic} isGroup={isGroup} groupId={groupId} />
          {cloudWorkerPending && activeCloudWorker && !cloudWorkerUpdateVisible && (
            <section className="cc-cloud-worker-pending-notice" role="status" aria-live="polite">
              <span>
                云员工「{activeCloudWorker.display_name || activeCloudWorker.username || '当前机器人'}」尚未上线（正在创建中或当前离线），暂时无法回复消息；上线后即可对话。
              </span>
            </section>
          )}
          {cloudWorkerUpdate && cloudWorkerUpdateVisible && (
            <section className="cc-cloud-worker-update-notice" role="status" aria-live="polite">
              <span>云员工「{cloudWorkerUpdate.display_name || cloudWorkerUpdate.username || '当前机器人'}」有新版本 {cloudWorkerUpdate.latest_release}，可在云托管管理中更新。</span>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('cc:open-cloud-worker-manager', {
                  detail: { workerUid: cloudWorkerUpdate.uid, tenantName: cloudWorkerUpdate.tenant_name },
                }))}
              >
                去更新
              </button>
            </section>
          )}
          {messageLocationRequest?.topicId === topic && !fromPersonalHome && onBackToSearch && (
            <button type="button" className="cc-search-return" onClick={onBackToSearch}>
              <ArrowLeft size={16} />
              返回搜索结果
            </button>
          )}
          <div
            data-loading-region=""
            className={`v3-timeline${!historyLoaded ? ' is-history-loading' : ''}${isDragActive ? ' is-drag-active' : ''}${conversationShareMode ? ' is-conversation-share-mode' : ''}`}
            id={previewContextId}
            role={previewExpanded && previewContextOpen ? 'region' : undefined}
            aria-label={previewExpanded && previewContextOpen ? '对话上下文' : undefined}
            ref={timelineRef}
            onScroll={handleTimelineScroll}
            onClickCapture={event => {
              // Nested tool results can also expand after scrolling back to the end.
              const button = event.target.closest('button[aria-expanded="false"]');
              const detailsId = button?.closest('.cc-execution-disclosure')
                ?.querySelector('.v3-working-toggle[aria-controls]')?.getAttribute('aria-controls');
              if (detailsId) readingStepsId.current = detailsId;
            }}
            onWheel={handleTimelineInteraction}
            onTouchStart={handleTimelineInteraction}
            onPointerDown={handleTimelineInteraction}
            onKeyDown={handleTimelineInteraction}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {previewExpanded && previewContextOpen && (
              <header className="cc-app-context-header">
                <div><strong>上下文</strong><span>{selectedAgent?.display_name || selectedAgent?.username || peerProfile?.display_name || '当前对话'}</span></div>
                <button ref={previewContextCloseRef} type="button" aria-label="收起上下文"
                  onClick={() => { setPreviewContextOpen(false); textareaRef.current?.focus({ preventScroll: true }); }}>
                  <X size={16} />
                </button>
              </header>
            )}
            {!historyLoaded && <HistoryLoadingState />}
            <div className="v3-timeline-inner" data-loading-content="">
              {conversationShareMode && (
                <section className="cc-conversation-share-toolbar" aria-label="对话分享图选择">
                  <div className="cc-conversation-share-toolbar-copy">
                    <span className="cc-conversation-share-toolbar-icon" aria-hidden="true"><CheckSquare size={18} /></span>
                    <div>
                      <strong>选择要展示的消息</strong>
                      <span aria-live="polite">{conversationShareCandidates.length > 0 ? `已选 ${selectedConversationShareItems.length} 条，最多 ${MAX_CONVERSATION_SHARE_MESSAGES} 条，按原顺序生成分享图` : '没有可展示的消息'}</span>
                    </div>
                  </div>
                  <div className="cc-conversation-share-toolbar-actions">
                    <button type="button" className="cc-conversation-share-secondary" onClick={closeConversationShare}>
                      取消
                    </button>
                    <button
                      ref={conversationShareGenerateButtonRef}
                      type="button"
                      className="cc-conversation-share-primary"
                      disabled={!canOpenConversationShare || conversationShareGenerating || selectedConversationShareItems.length === 0}
                      onClick={() => void generateConversationShareImage()}
                    >
                      {conversationShareGenerating ? <LoaderCircle className="is-spinning" size={16} aria-hidden="true" /> : <ImageDown size={16} aria-hidden="true" />}
                      {conversationShareGenerating ? '正在生成' : '生成分享图'}
                    </button>
                  </div>
                  {conversationShareError && (
                    <p className="cc-conversation-share-toolbar-error" role="alert">{conversationShareError}</p>
                  )}
                  {!canOpenConversationShare && !conversationShareError && (
                    <p className="cc-conversation-share-toolbar-error" role="status">聊天记录加载失败，暂不能生成分享图。</p>
                  )}
                </section>
              )}
              {historyLoaded && messages.length > 0 && <div className="v3-date-divider">
                <span>聊天记录</span>
              </div>}
              {historySourceNotice && <div className="cc-conversation-notice" role="status">{historySourceNotice}</div>}

        {historyLoaded && historyError && messages.length === 0 && (
          <div className="v3-history-state" role="alert">
            <span>{historyError}</span>
            <button type="button" className="v3-history-retry" onClick={retryHistory}>
              <RefreshCw size={15} aria-hidden="true" />
              重新加载
            </button>
          </div>
        )}

        {historyLoaded && historyError && messages.length > 0 && (
          <div className="v3-history-state is-compact" role="status">
            <span>{historyError}</span>
            <button type="button" className="v3-history-retry" onClick={retryHistory}>
              <RefreshCw size={14} aria-hidden="true" />
              重试
            </button>
          </div>
        )}

        {olderHistoryError && (
          <div className="v3-history-state is-compact" role="status">
            <span>{olderHistoryError}</span>
            <button type="button" className="v3-history-retry" onClick={() => loadOlderHistory()}>
              <RefreshCw size={14} aria-hidden="true" />
              重试
            </button>
          </div>
        )}

        {autoHistoryLimitReached && !olderHistoryError && (
          <div className="v3-history-state is-compact" role="status">
            <span>较早记录较多，已暂停自动加载。</span>
            <button type="button" className="v3-history-retry" onClick={() => loadOlderHistory()}>
              继续加载
            </button>
          </div>
        )}

        {loadingOlder && (
          <div className="v3-history-state is-compact oc-history-load" role="status">
            <LoaderCircle className="is-spinning" size={15} aria-hidden="true" />
            <span>{t('loading')}</span>
          </div>
        )}

        <MessageDayProvider>
        <TableReadingContext.Provider value={tableReading}>
        {groupedMessages.map((group, i) => {
          if (openingAtBottom && i < groupedMessages.length - openingRows) return null;
          if (group.type === 'pending') return historyLoaded && (
            <div key={group.renderKey} className="cc-message-anchor cc-conversation-waiting">
              <ChatMessage tide={tide} personalTide={personalTide} key="message" message={group.message} isSelf={false} senderIsBot
                senderName={group.sender.name} senderAvatarUrl={group.sender.avatarUrl}
                isConsecutive={group.isConsecutive} replyPending={pendingReplyStatus} />
            </div>
          );
          if (group.type === 'working') {
            if (!showThinking && !liquidConversation && !hasWorkingSources(group.messages)) return null;
            const processState = conversationExecutionState(group);
            const botUid = parseUid(group.messages[0].from_uid);
            return (
              <div
                key={group.renderKey}
                className={`oc-working-group cc-message-anchor${!conversationShareMode && highlightedMessageId > 0 && group.messages.some((message) => historyMessageID(message) === highlightedMessageId) ? ` ${messageLocationClass}` : ''}`}
              >
                {group.messages.map((message, messageIndex) => (
                  <span
                    key={`search-anchor-${historyMessageID(message)}-${messageIndex}`}
                    className="cc-message-search-anchor"
                    data-search-message-id={historyMessageID(message) || undefined}
                    aria-hidden="true"
                  />
                ))}
                <ChatMessage tide={tide} personalTide={personalTide}
                  key="message"
                  message={group.messages[0]}
                  workingMessages={group.messages}
                  isSelf={sameUID(group.messages[0].from_uid, user.uid)}
                  isGroup={isGroup}
                  senderName={group.sender.name}
                  senderAvatarUrl={group.sender.avatarUrl}
                  senderIsBot={group.sender.isBot}
                  mentionDisplayNames={mentionDisplayNames}
                  workingOnly
                  workingComplete={group.workingComplete}
                  computeDeliverablesMessage={group.computeDeliverablesMessage}
                  replyArriving={group.keepsReplyIdentity && !group.workingComplete && processState === 'running'}
                  replyStreaming={liquidConversation && group.conversationStreaming}
                  memoryBranchActive={processState === 'running' && !group.conversationStreaming}
                  onWikiInjection={wikiMemoryEnabled && botUid > 0 ? timelineGroupAction('wiki', group.renderKey) : undefined}
                  activeInjection={injectionOpen ? wikiInjection.selected : undefined}
                  executionState={liquidConversation || !['idle', 'running', 'replied'].includes(processState) ? processState : undefined}
                  executionNote={processState === 'failed' && conversationTaskForGroup(group)?.state === 'failed'
                    ? String(conversationTaskForGroup(group).error || conversationTaskForGroup(group).summary || '') : undefined}
                  showThinking={showThinking}
                  isConsecutive={group.isConsecutive}
                  onPreviewFile={openFilePreview}
                  annotationTopicId={topic}
                  activePreviewFile={previewFile}
                  knownArtifacts={knownArtifacts}
                  imageGallery={imageGallery}
                  onOpenImage={openImagePreview}
                  onOpenArtifactApp={openArtifactApp}
                  artifactV2={artifactV2Config}
                />
              </div>
            );
          }
          const candidate = conversationShareCandidateByMessage.get(group.message);
          const selectable = conversationShareMode && Boolean(candidate);
          const selected = selectable && conversationShareSelectedKeys.includes(candidate.key);
          // A copy stops at a turn's end. When the reply this row belongs to is
          // still producing, the menu says so up front instead of letting the
          // click reach the server and come back refused.
          const forkAnchorId = forkAnchorMessageId(group);
          const forkMidTurn = forkAnchorId ? forkAnchorMidTurn(forkAnchorId, groupAgentUID) : false;
          const messageId = historyMessageID(group.message);
          const mergedMessageIds = group.sourceMessages?.length > 1
            ? group.sourceMessages.map(historyMessageID).filter(id => id && id !== messageId)
            : [];
          const highlighted = highlightedMessageId > 0
            && (messageId === highlightedMessageId || mergedMessageIds.includes(highlightedMessageId));
          return (
            <div
              key={group.renderKey}
              className={`cc-message-anchor${!conversationShareMode && highlighted ? ` ${messageLocationClass}` : ''}${selectable ? ' is-conversation-share-selectable' : ''}${selected ? ' is-conversation-share-selected' : ''}`}
              data-search-message-id={messageId || undefined}
              data-merged-message-ids={mergedMessageIds.length ? mergedMessageIds.join(' ') : undefined}
            >
              {selectable && (
                <button
                  type="button"
                  className={`cc-conversation-share-message-toggle${selected ? ' is-selected' : ''}`}
                  aria-label={`${selected ? '取消选择' : '选择'}消息：${conversationShareText(group.message).slice(0, 36) || '消息'}`}
                  aria-pressed={selected}
                  title={selected ? '取消选择此消息' : '选择此消息'}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleConversationShareMessage(candidate);
                  }}
                >
                  <span className="cc-conversation-share-message-toggle-indicator" aria-hidden="true">
                    {selected && <Check size={14} strokeWidth={2.5} />}
                  </span>
                </button>
              )}
              <ChatMessage tide={tide} personalTide={personalTide}
                key="message"
                message={group.message}
                isSelf={sameUID(group.message.from_uid, user.uid)}
                isGroup={isGroup}
                senderName={group.sender.name}
                senderAvatarUrl={group.sender.avatarUrl}
                senderIsBot={group.sender.isBot}
                replyArriving={group.keepsReplyIdentity}
                executionState={group.assistantAuthored && activeConversationTask
                  && sameUID(group.message.from_uid, activeConversationTask.source_uid)
                  && (group.message.metadata?.run_id || group.message.metadata?.turn_id
                    ? assistantReplyTurnKey(group.message) === activeConversationTask.run_id
                    : conversationMessageOrder.get(group.message.id) > conversationMessageOrder.get(latestHumanMessage?.id))
                  && isDeliveredAgentReply(group.message) ? 'finishing' : undefined}
                mentionDisplayNames={mentionDisplayNames}
                replyMessage={group.replyMessage}
                onLocateReply={jumpToQuote}
                questionAnchorKey={sameUID(group.message.from_uid, user.uid)
                  ? questionNavigationKey(group.message, i)
                  : undefined}
                onReply={(excerpt, author, source) => {
                  updateReplyDraft(topic, {
                    id: group.message.id ?? historyMessageID(group.message),
                    anchorId: historyMessageID(group.message),
                    author: author || group.sender.name,
                    excerpt: excerpt || '附件',
                    source: source?.match ? { start: source.start, end: source.end, match: source.match } : null,
                  });
                  textareaRef.current?.focus({ preventScroll: true });
                }}
                onEdit={sameUID(group.message.from_uid, user.uid) ? handleEditMessage : undefined}
                onResend={!conversationFork.blocked && !conversationShareMode && sameUID(group.message.from_uid, user.uid)
                  ? handleRepeatMessage : undefined}
                onRememberBriefReplies={!conversationShareMode && !activeBotWorking && !isSendingMessage && historyMessageID(group.message) > 0
                  && group.followsShortenRequest && ownedPreferenceUID > 0 && sameUID(group.message.from_uid, ownedPreferenceUID)
                  ? rememberBriefReplies : undefined}
                onRegenerate={!conversationFork.blocked && canRegenerateAssistantMessages
                  && !sameUID(group.message.from_uid, user.uid)
                  && isAssistantAuthoredMessage(group.message, group.sender.isBot)
                  ? handleRepeatMessage
                  : undefined}
                onCreateConversationShare={candidate && !conversationShareMode
                  ? timelineGroupAction('share', group.renderKey)
                  : undefined}
                onCreateConversationFork={forkEligible && !conversationShareMode ? createConversationFork : undefined}
                conversationForkDisabled={conversationFork.busy || conversationFork.operation?.state === 'pending'}
                conversationForkAnchorId={forkAnchorId}
                conversationForkMidTurn={forkMidTurn}
                showThinking={showThinking}
                isConsecutive={showThinking || liquidConversation
                  ? group.isConsecutive
                  : (group.isConsecutiveWithoutWorking ?? group.isConsecutive)}
                artifactsFirst={group.artifactsFirst}
                suppressDeliveryArtifacts={group.suppressDeliveryArtifacts}
                onPreviewFile={openFilePreview}
                annotationTopicId={topic}
                activePreviewFile={previewFile}
                knownArtifacts={knownArtifacts}
                imageGallery={imageGallery}
                onOpenImage={openImagePreview}
                onOpenArtifactApp={openArtifactApp}
                artifactV2={artifactV2Config}
              />
            </div>
          );
        })}
        </TableReadingContext.Provider>
        </MessageDayProvider>
          {historyHasNewer && newerHistoryNotice && !conversationShareMode && (
            <div className="v3-history-state is-compact" role="status">
              <span>{newerHistoryNotice}</span>
              <button type="button" className="v3-history-retry" onClick={() => {
                newerAutoFillCountRef.current = 0;
                void loadNewerHistory();
              }}>继续加载</button>
            </div>
          )}
          {runtimePlan && !hasPersistedRuntimePlan && <RuntimePlanCard plan={runtimePlan} />}
          {conversationNotice && (
            <div className="cc-conversation-notice" role="status">{conversationNotice}</div>
          )}
          {!liquidConversation && peerTyping && !agentTyping && !(activeBotWorking && responderTyping) && (
            <div className="v3-peer-typing" role="status">
              <span className="v3-peer-typing-label">{t('typing')}</span>
            </div>
          )}
        </div>
      </div>

      {(questionNavigationItems.length >= 2 || questionIndexHasMore) && (
        <nav
          className="cc-question-navigator"
          aria-label="对话问题导航"
          onMouseEnter={() => void loadQuestionNavigationHistory()}
          onFocusCapture={() => void loadQuestionNavigationHistory()}
        >
          <div className="cc-question-navigator-dots">
            {questionNavigationItems.length === 0 && questionIndexHasMore && (
              <button
                type="button"
                className="cc-question-navigator-item"
                aria-label="加载问题导航"
                title="加载问题导航"
                onClick={() => void loadQuestionNavigationHistory()}
              />
            )}
            {questionNavigationItems.map((item, index) => {
              const isActive = activeQuestionKey === item.key;
              const title = `问题 ${index + 1}：${item.label}`;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`cc-question-navigator-item${isActive ? ' is-active' : ''}`}
                  aria-label={`跳转到${title}`}
                  aria-current={isActive ? 'true' : undefined}
                  title={title}
                  onClick={() => jumpToQuestion(item.key)}
                />
              );
            })}
          </div>

          <div className="cc-question-navigator-panel" aria-label="问题列表">
            <div className="cc-question-navigator-list">
              {questionNavigationItems.map((item, index) => {
                const isActive = activeQuestionKey === item.key;
                const title = `问题 ${index + 1}：${item.label}`;
                return (
                  <button
                    key={`question-list-${item.key}`}
                    type="button"
                    className={`cc-question-list-item${isActive ? ' is-active' : ''}`}
                    aria-label={`跳转到${title}`}
                    aria-current={isActive ? 'true' : undefined}
                    title={title}
                    onClick={() => jumpToQuestion(item.key)}
                  >
                    <span className="cc-question-list-label">{item.label}</span>
                  </button>
                );
              })}
            </div>
            {(questionIndexLoading || questionIndexLimitReached || questionIndexHasMore) && (
              <div className="cc-question-index-status">
                {questionIndexLoading && <span>正在索引更早问题…</span>}
                {!questionIndexLoading && questionIndexLimitReached && (
                  <span>仅显示最近 {QUESTION_INDEX_MAX_ITEMS} 个问题</span>
                )}
                {!questionIndexLoading && !questionIndexLimitReached && questionIndexHasMore && (
                  <button
                    type="button"
                    className="cc-question-index-action"
                    onClick={() => void loadQuestionNavigationHistory({ continueOlder: true })}
                  >
                    加载更早问题
                  </button>
                )}
              </div>
            )}
          </div>
        </nav>
      )}

      {historyLoaded && historyHasNewer && !conversationShareMode && !previewExpanded && (
        <div className="cc-workbench-history-latest">
          <button type="button" className="v3-history-retry" disabled={refreshingHistory}
            onClick={() => loadHistory(topic, 0, { toLatest: true })}>
            {refreshingHistory ? '正在加载…' : '查看最新消息'}
          </button>
        </div>
      )}
      <ChatComposer
        tideContextKey={tide ? topic : undefined}
        className={isDragActive ? 'is-drag-active' : ''}
        rootProps={{
          onPointerDownCapture: startPreviewDockDrag,
          onLostPointerCapture: event => {
            if (event.target === event.currentTarget) finishPreviewDockDrag(event);
          },
          onClickCapture: event => {
            if (event.detail !== 0 && performance.now() < previewDockSuppressClickRef.current) {
              event.preventDefault(); event.stopPropagation();
              previewDockSuppressClickRef.current = 0;
            } else if (previewExpanded) {
              if (previewComposerMinimized && !event.target.closest('button')) restorePreviewComposer();
              else setPreviewComposerActive(true);
            }
          },
          onFocusCapture: () => {
            if (previewExpanded && !previewDockDragRef.current) setPreviewComposerActive(true);
          },
          onDoubleClick: event => {
            if (previewExpanded && !event.target.closest('button, a')) {
              if (previewContextOpen) setPreviewContextOpen(false);
              else openPreviewContext();
            }
          },
          onDragEnter: handleDragEnter,
          onDragOver: handleDragOver,
          onDragLeave: handleDragLeave,
          onDrop: handleDrop,
        }}
        textareaRef={textareaRef}
        value={fileDrafts ? (fileDrafts.supplement || '') : input}
        placeholder={fileDrafts ? '本批批注的补充说明（可选）' : composerPlaceholder}
        disabled={conversationFork.blocked || fileDrafts?.sending || (isSendingMessage && !sendingQueuedMessage)}
        onChange={fileDrafts ? event => fileDrafts.setSupplement(event.target.value) : handleInputChange}
        onKeyDown={event => {
          if (previewExpanded && event.altKey && event.key === 'ArrowUp') {
            event.preventDefault(); openPreviewContext();
            requestAnimationFrame(() => previewContextCloseRef.current?.focus({ preventScroll: true }));
          } else handleKeyDown(event);
        }}
        onPaste={fileDrafts ? undefined : handlePaste}
        onVoiceFinal={handleVoiceFinal}
        voiceInputDisabled={Boolean(fileDrafts) || conversationFork.blocked || isSendingMessage || isUploadingAttachment}
        voiceSessionKey={topic}
        textareaProps={{
          title: previewExpanded ? '双击查看上下文 · Alt+↑ 打开上下文' : undefined,
          'aria-details': previewExpanded && previewContextOpen ? previewContextId : undefined,
          'aria-controls': showMentionPicker
            ? 'mention-picker'
            : commandPaletteVisible
              ? 'command-palette'
              : undefined,
          'aria-expanded': showMentionPicker || commandPaletteVisible,
          'aria-haspopup': showMentionPicker || commandPaletteVisible ? 'listbox' : undefined,
          'aria-activedescendant': showMentionPicker && mentionableBots.length > 0
            ? `mention-option-${mentionableBots[Math.min(mentionActiveIndex, mentionableBots.length - 1)].user_id}`
            : commandPaletteVisible && commandOptions.length > 0
              ? `command-option-${commandOptions[Math.min(commandActiveIndex, commandOptions.length - 1)].name.slice(1)}`
              : undefined,
        }}
        attachmentOpen={attachmentMenuOpen}
        attachmentDisabled={Boolean(fileDrafts) || composerBlocked}
        onAttachmentToggle={() => {
          setAttachmentMenuOpen((open) => !open);
        }}
        attachmentMenu={(
          <ComposerAttachmentMenu
            open={attachmentMenuOpen}
            disabled={Boolean(fileDrafts) || composerBlocked}
            onBrowse={() => { setAttachmentMenuOpen(false); setAttachmentStatus(null); setShowCommandPalette(false); }}
            onFiles={uploadAttachmentFiles}
            onPhoneUpload={modelInfo?.control ? undefined : openPhoneUploadDialog}
            onMention={isGroup ? () => { setAttachmentMenuOpen(false); openMentionPicker(); } : undefined}
          >
            {browse => !fileDrafts && !composerBlocked && <WorkbenchAttachmentButton
              onBrowse={browse}
              key={JSON.stringify(['workbench', user.uid, topic])}
              userId={user.uid} draftKey={topic} draftStore={composerDraftStoreRef.current}
              attachments={pendingAttachments} returnFocusRef={textareaRef}
              onOpen={() => { setAttachmentMenuOpen(false); setShowCommandPalette(false); }}
              onAdd={(items, revision) => {
                if (activeTopicRef.current !== topic || sendingTopics.current.has(topic)
                  || !updateAttachmentDraft(topic, current => [...current, ...items], revision)) return false;
                setAttachmentStatus(null);
                return true;
              }}
            />}
          </ComposerAttachmentMenu>
        )}
        onSend={handleComposerSend}
        sendLabel={!fileDrafts && canQueueComposerDraft ? '排队发送' : undefined}
        sendAriaLabel={fileDrafts ? (fileDrafts.sending ? '正在发送批注'
          : !fileDrafts.canSend ? '完成当前批注后发送' : fileDrafts.sendLabel || `发送 ${fileDrafts.entries.length} 条批注`) : undefined}
        sendPending={Boolean(fileDrafts?.sending)}
        hasPendingContext={Boolean(fileDrafts)}
        queue={hasQueuedMessages && (
          <ComposerQueue
            items={composerQueue.items}
            allowImmediate={Boolean(activeConversationTask || !waitFor?.nextRun || !queuedTask)}
            sendDisabled={queueSendDisabled}
            onSend={sendQueuedMessage}
            onMove={moveQueueItem}
            onEdit={(id, editText) => changeQueueItem(id, item => ({ ...item, editText }))}
            onSave={saveQueueEdit}
            onRemove={id => updateQueue(queue => ({
              ...queue, items: queue.items.filter(item => item.id !== id || item.status === 'sending'),
            }))}
          />
        )}
        agentReplyActive={Boolean(selectedAgent) && (
          isSendingMessage || awaitingAgentUid > 0 || peerTyping || activeBotWorking
        )}
        sendDisabled={fileDrafts ? fileAnnotationSendDisabled : composerSendDisabled}
        stop={canStopActiveBotWorking && !fileDrafts && !input.trim() && pendingAttachments.length === 0}
        separateStop={canStopActiveBotWorking && Boolean(fileDrafts || input.trim() || pendingAttachments.length)}
        stopDisabled={isStopRequested || conversationConnection === 'disconnected'}
        stopPending={isStopRequested}
        onStop={handleStopGeneration}
        onCloseMenus={() => {
          setAttachmentMenuOpen(false);
          setShowCommandPalette(false);
        }}
        context={(() => {
          const hasAnnotationBar = Boolean(
            !editStore && !fileDrafts && gatewayAnnotationDrafts.length > 0,
          );
          if (!hasAnnotationBar && !replyTo && !fileDrafts && !editStore && !failedSend) return null;
          const hasSavedDraft = editStore && (
            readComposerInputDraft(normalDraftStore.current, topic).trim()
            || readComposerAttachmentDraft(normalDraftStore.current, topic).length
            || readComposerReplyDraft(normalDraftStore.current, topic)
          );
          return (
          <>
            {failedSend && !editStore && !fileDrafts && (
              <div className="v3-composer-queue-row" role="status">
                <span className="v3-composer-queue-text" title={failedSend.input}>发送未确认（{failedSend.attachments.length} 个附件）{failedSend.input}</span>
                <button type="button" className="v3-composer-queue-action" disabled={isSendingMessage || isUploadingAttachment}
                  onClick={() => openEdit({ ...failedSend, failedSend })}>找回内容</button>
                <button type="button" className="v3-composer-queue-action" onClick={() => queueStore.dismissFailure(failedSend.clientId)}>移除</button>
              </div>
            )}
            {editStore && !fileDrafts && (
              <div className="v3-composer-edit">
                <Pencil size={14} aria-hidden="true" />
                <span role="status">
                  {editStore.failedSend ? '正在编辑未发送消息' : '正在编辑消息'}
                  {hasSavedDraft ? ' · 原草稿已保留' : ''}
                </span>
                <button type="button" className="v3-composer-queue-action" disabled={isSendingMessage || isUploadingAttachment}
                  onClick={() => { closeEdit(); textareaRef.current?.focus({ preventScroll: true }); }}>取消编辑</button>
              </div>
            )}
            {fileDrafts?.error && <p className="v3-file-annotation-send-error" role="alert">{fileDrafts.error}</p>}
            {fileDrafts && <>
              <AnnotationDraftCards {...fileDrafts} />
              <div className="v3-gateway-annotation-notice" role="status">
                {fileDrafts.sending ? fileDrafts.progress : fileDrafts.retryPrefix
                  ? '上次发送结果未确认。请先重试，新增批注会保留。'
                  : fileDrafts.entries.length > 1
                  ? `${fileDrafts.entries.length} 条批注将合并为一条消息发送，可在下方补充共同要求。`
                  : '本次仅发送批注，可在下方补充共同要求。'}
                {(input || replyTo || pendingAttachments.length > 0) && '原聊天草稿已保留。'}
              </div>
            </>}
            {!fileDrafts && !editStore && gatewayAnnotationCapabilityNote && (
              <div
                className="v3-gateway-annotation-notice"
                role={gatewayAnnotationCapture ? 'alert' : (gatewayAnnotationDrafts.length > 0 ? 'group' : 'status')}
              >
                {gatewayAnnotationCapabilityNote}
              </div>
            )}
            {hasAnnotationBar && !gatewayAnnotationCapture && (
              <div className="v3-gateway-annotation-notice" role="group">
                {null}
              </div>
            )}
            <GatewayAnnotationDraftBar
              context={hasAnnotationBar ? gatewayAnnotationContext : null}
              drafts={hasAnnotationBar ? gatewayAnnotationDrafts : []}
              page={gatewayAnnotationDraftPage}
              capture={null}
              disabled={isSendingMessage}
              onEditBody={handleGatewayAnnotationDraftBody}
              onRemove={handleGatewayAnnotationDraftRemove}
              onClear={clearGatewayAnnotationDrafts}
              onCaptureConfirm={handleGatewayAnnotationCaptureConfirm}
              onCaptureCancel={() => setGatewayAnnotationCapture(null)}
            />
            {!fileDrafts && replyTo && (
              <div className="oc-reply-bar">
                <button type="button" className="oc-reply-bar-content" aria-label={replyTo.author ? `定位到${replyTo.author}的原消息` : '定位到引用的原消息'}
                  onClick={() => {
                    const locateReply = () => jumpToQuote(replyTo.anchorId, replyTo.source, replyTo.id);
                    if (previewExpanded && !previewContextOpen) {
                      openPreviewContext();
                      requestAnimationFrame(locateReply);
                    } else locateReply();
                  }}>
                  <span className="oc-reply-bar-label">{t('chat_reply')} {replyTo.author}</span>
                  <span className="oc-reply-bar-text">{replyTo.excerpt}</span>
                </button>
                <button
                  type="button"
                  className="oc-reply-bar-close"
                  aria-label="取消回复"
                  onClick={() => {
                    updateReplyDraft(topic, null);
                    textareaRef.current?.focus({ preventScroll: true });
                  }}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            )}
          </>
          );
        })()}
        attachments={fileDrafts ? [] : pendingAttachments}
        attachmentRemovalDisabled={isUploadingAttachment || isSendingMessage}
        onRemoveAttachment={(index) => {
          const current = readComposerAttachmentDraft(composerDraftStoreRef.current, topic);
          markComposerPhoneUploadIgnoredFileKey(
            composerDraftStoreRef.current,
            topic,
            attachmentFileKey(current[index]),
          );
          updateAttachmentDraft(topic, (items) => items.filter((_, attachmentIndex) => attachmentIndex !== index));
          setAttachmentStatus(null);
        }}
        overlay={(
          <>
            {previewExpanded && (
              <PreviewComposerToolbar ref={setDockGuideTarget} minimized={previewComposerMinimized}
                onMinimize={minimizePreviewComposer} onRestore={restorePreviewComposer}
                title="按住拖动 · 方向键切换停靠位置 · 双击查看上下文"
                onKeyDown={movePreviewDockWithKeyboard} onDoubleClick={event => {
                  if (!event.target.closest('button')) {
                    event.stopPropagation();
                    if (previewContextOpen) setPreviewContextOpen(false);
                    else openPreviewContext();
                  }
                }}>
                  {dockTipAvailable && !previewContextOpen ? <>
                    {!previewDockDragging && <AnchoredGuideLoupe target={dockGuideTarget} selector=".cc-app-dock-tip > svg" step="app-dock"
                      description="按住这里，可以拖动输入框。" onDismiss={dismissDockTip} />}
                    <span className="cc-app-composer-title cc-app-dock-tip"><GripHorizontal size={15} aria-hidden="true" />移动输入框</span>
                  </> : <span className="cc-app-composer-title" title={topicName || peerProfile?.display_name || '当前对话'}>
                    {topicName || peerProfile?.display_name || '当前对话'}
                  </span>}
              </PreviewComposerToolbar>
            )}
            {commandPaletteVisible && (
              <CommandPalette
                commands={commandOptions}
                activeIndex={commandActiveIndex}
                onSelect={selectCommand}
                onHighlight={setCommandActiveIndex}
              />
            )}
            {showMentionPicker && isGroup && (
              <div id="mention-picker" className="oc-mention-picker v3-composer-mention-picker" role="listbox" aria-label="可提及的机器人">
                {mentionableBots.map((m, index) => (
                  <button
                    key={m.user_id}
                    id={`mention-option-${m.user_id}`}
                    className={`oc-mention-item${index === mentionActiveIndex ? ' is-active' : ''}`}
                    type="button"
                    role="option"
                    aria-selected={index === mentionActiveIndex}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      insertMention(m);
                    }}
                    onMouseEnter={() => setMentionActiveIndex(index)}
                  >
                    {m.is_all
                      ? <span className="oc-mention-all-icon" aria-hidden="true"><Users size={15} /></span>
                      : <Avatar name={m.display_name || m.username} src={m.avatar_url} size={24} isBot />}
                    <span className="oc-mention-item-copy">
                      <span className="oc-mention-item-name">{m.display_name || m.username || `usr${m.user_id}`}</span>
                      <span className="oc-mention-item-handle">{m.is_all ? '全部机器人' : `@usr${m.user_id}`}</span>
                    </span>
                  </button>
                ))}
                {mentionableBots.length === 0 && (
                  <div className="oc-mention-empty">没有匹配的机器人</div>
                )}
              </div>
            )}
          </>
        )}
        boxOverlay={isDragActive && (
          <div className="v3-drop-overlay" aria-hidden="true">
            <div className="v3-drop-title">拖放图片或文件到这里</div>
            <div className="v3-drop-subtitle">松开后添加到输入栏，确认后再发送。</div>
          </div>
        )}
        notices={(
          <>
            {canStopActiveBotWorking && hasQueuedMessages && !sendingQueuedMessage && (
              <div className="v3-live-input-status" role="status">停止只影响当前工作，排队的消息会继续发送。</div>
            )}
            {activeBotWorking && !(canStopActiveBotWorking && hasQueuedMessages) && (
              <div className={`v3-live-input-status${!workingForOtherMember && !isStopRequested && (showThinking || liquidConversation) ? ' oc-visually-hidden' : ''}`} role="status">
                {canStopActiveBotWorking
                  ? (isStopRequested ? '已请求 CatsCo 停止当前工作。' : 'CatsCo 正在处理，可点击红色按钮停止。')
                  : (workingForOtherMember ? 'CatsCo 正在回复其他成员。' : 'CatsCo 正在处理。')}
              </div>
            )}
            {!fileDrafts && !isUploadingAttachment && !isSendingMessage && (
              <ComposerRecovery
                recovery={recovery}
                attachmentCount={pendingAttachments.length}
                onRetryFiles={files => uploadAttachmentFiles(files, undefined, true)}
                onRemoveFiles={() => recoveryStore.updateRecovery(topic, { failedFiles: [] })}
                onRetrySend={!retryingDraft || composerSendDisabled ? null : handleComposerSend}
                onDismiss={() => recoveryStore.updateRecovery(topic, { retry: { ...recovery.retry, message: '' } })}
              />
            )}
            {(attachmentStatus?.message || isUploadingAttachment || pendingAttachments.length > 0) && (
              <div
                className={!isUploadingAttachment && pendingAttachments.length > 0
                  && (!attachmentStatus?.message || (attachmentStatus.tone === 'success' && attachmentStatus.source === 'attachment'))
                  ? 'oc-visually-hidden'
                  : `v3-live-input-status v3-attachment-notice v3-live-input-status-${attachmentStatus?.tone || 'info'}`}
                role="status"
              >
                <span>
                  {recovery.upload || attachmentStatus?.message
                    || (pendingAttachments.length > 0
                      ? `${pendingAttachments.length} 个附件待发送${pendingAttachments.length === 1 ? `：${pendingAttachments[0].name}` : ''}`
                      : '')}
                </span>
              </div>
            )}
          </>
        )}
        tideAgents={tide ? { agents: availableAgents, selected: selectedAgent, choose: modelInfo?.startTask, newTask: true } : undefined}
        modelInfo={modelInfo}
      />
      {phoneUploadDialogOpen && (
        <PhoneUploadDialog
          session={phoneUploadSession}
          error={phoneUploadError}
          subtitle="用手机打开后可多选图片或文件上传到当前会话。"
          onClose={() => setPhoneUploadDialogOpen(false)}
        />
      )}
      </div>
        {artifactPanelRenderOrder.map((panelTopic) => {
          const entry = artifactPanelEntries[panelTopic];
          if (!entry?.open) return null;
          const isActive = panelTopic === topic;
          // Keep a file list mounted behind its preview so returning restores
          // the same pages and scroll position. Other tabs keep their existing
          // preview lifecycle, including retiring an active application.
          const fileListHidden = isActive && !activePanelOpen && previewFile
            && cloudArtifactsReturnOpen && activePanelTab === 'files';
          if (isActive && !activePanelOpen && !fileListHidden) return null;
          const isVisible = isActive && !fileListHidden && !wikiMemoryOpen;
          return (
            <div
              key={`artifact-panel-${panelTopic}`}
              className="v3-file-preview-shell"
              // A frame whose intersection with the viewport is empty is throttled by
              // the browser to about one timer per second, and its animation frames
              // stop entirely. That is why a running application lost its work when
              // the user looked at another conversation.
              //
              // Moving the panel off-screen does NOT avoid it: measured in Chrome,
              // an off-screen frame and a display:none frame both fell to ~1 tick/s
              // while the visible one kept ~18 tick/s. Throttling follows the
              // intersection rectangle, not `display`.
              //
              // So a parked panel keeps a 2x2 px corner of itself inside the
              // viewport. The intersection stays non-empty, so the frame keeps
              // running. The panel and its iframe keep their real 900x700 size and
              // are only translated outwards, so the application inside does not
              // reflow to a tiny viewport; the sliver is unpaintable, unclickable
              // and out of the accessibility tree.
              style={isActive && !wikiMemoryOpen ? (fileListHidden ? { display: 'none' } : undefined) : {
                position: 'fixed',
                top: 0,
                left: 0,
                width: '900px',
                height: '700px',
                transform: 'translate(calc(100vw - 2px), calc(100vh - 2px))',
                pointerEvents: 'none',
                opacity: 0.01,
                zIndex: -1,
              }}
              aria-hidden={isVisible ? undefined : 'true'}
              inert={isVisible ? undefined : ''}
              data-panel-parked={isActive ? undefined : 'true'}
            >
              {isVisible && (
                <div
                  className="v3-preview-resize-handle"
                  role="separator"
                  aria-label="调整预览宽度"
                  aria-orientation="vertical"
                  tabIndex={0}
                  onPointerDown={handlePreviewResizePointerDown}
                  onKeyDown={handlePreviewResizeKeyDown}
                  title="拖动调整预览宽度"
                />
              )}
              <CloudArtifactsPanel
                workspaceFullscreen={isVisible ? previewExpanded : false}
                onToggleWorkspaceFullscreen={isVisible ? togglePreviewWorkspace : undefined}
                onWorkspacePreviewChange={isVisible ? handleWorkspacePreviewChange : undefined}
                agentUid={entry.agentUid}
                topicId={panelTopic}
                tab={isActive ? activePanelTab : entry.tab}
                initialApp={isActive ? activePanelApp : entry.app}
                isActive={isVisible}
                onTabChange={isActive ? changeArtifactPanelTab : undefined}
                onClose={isActive ? closeSidePanel : () => forgetArtifactPanelEntry(panelTopic)}
                onPreviewArtifact={isActive ? previewCloudArtifact : undefined}
                onPreviewFile={isActive ? previewAgentFile : undefined}
                // A panel parked in another conversation must not drive this
                // conversation's annotation session or composer.
                gatewaySidebarOpenSampler={isVisible ? gatewaySidebarOpenSampler : undefined}
                artifactV2Enabled={artifactV2State.enabled}
                artifactV2AppDomain={artifactV2State.appDomain}
                artifactV2SidebarSampler={isVisible ? artifactV2SidebarSampler : undefined}
                artifactV2UiBridgeHost={isVisible ? artifactV2UiBridgeHost : null}
                botDisplayName={isVisible ? artifactV2BotDisplayName : ''}
                initialArtifactV2={isActive && activeArtifactV2App?.topicId === panelTopic ? activeArtifactV2App : null}
                onArtifactV2Closed={isActive ? () => setActiveArtifactV2App((current) => (current?.topicId === panelTopic ? null : current)) : undefined}
                onGatewayFrameChange={isActive ? handleGatewayArtifactFrameChange : undefined}
                annotationCapture={isActive && gatewayAnnotationCapture?.openBinding?.topic_id === panelTopic
                  ? gatewayAnnotationCapture : null}
                canLeaveApp={isActive ? canLeaveApp : undefined}
                onAnnotationScreenshot={isActive ? requestInlineScreenshot : undefined}
                onAnnotationSubmit={isActive ? sidebarAnnotations.stage : undefined}
                onAnnotationCancel={isActive ? cancelInlineAnnotation : undefined}
                onGatewayAnnotationMode={isActive ? handleGatewayAnnotationMode : undefined}
                onGatewayAnnotationState={isActive ? gatewayAnnotationPanelStateSetter : undefined}
                // An application opened from inside the panel is opened by the
                // panel itself; this reports it so the conversation remembers it
                // exactly like one opened from a chat card.
                onApplicationOpened={isActive ? recordPanelApplication : undefined}
                onApplicationClosed={isActive ? recordPanelApplicationClosed : undefined}
              />
            </div>
          );
        })}
        {wikiMemoryOpen && (injectionOpen || wikiMemoryAgents.length > 0) && (
          <div className="v3-file-preview-shell cc-wiki-shell">
            <div
              className="v3-preview-resize-handle"
              role="separator"
              aria-label="调整记忆侧栏宽度"
              aria-orientation="vertical"
              aria-valuenow={Math.round(previewWidth)}
              tabIndex={0}
              onPointerDown={handlePreviewResizePointerDown}
              onKeyDown={handlePreviewResizeKeyDown}
              title="拖动调整记忆侧栏宽度"
            />
            {injectionOpen ? <WikiInjectionPanel
              key={wikiInjection.opening}
              agentUid={wikiInjection.agentUid}
              batches={workingWikiInjections(groupedMessages.find(group => group.renderKey === wikiInjection.turn)?.messages)}
              selected={wikiInjection.selected}
              onSelect={selected => setWikiInjection({ ...wikiInjection, selected })}
              onClose={closeInjection}
            /> : <WikiMemoryPanel viewerUid={user.uid} topicId={topic} agents={wikiMemoryAgents} onClose={() => setWikiMemoryTopic('')} />}
          </div>
        )}
        {sidePanelOpen && !cloudArtifactsListOpen && (
          <div className="v3-file-preview-shell" hidden={wikiMemoryOpen} style={wikiMemoryOpen ? { display: 'none' } : undefined}>
            <div
              className="v3-preview-resize-handle"
              role="separator"
              aria-label="调整预览宽度"
              aria-orientation="vertical"
              tabIndex={0}
              onPointerDown={handlePreviewResizePointerDown}
              onKeyDown={handlePreviewResizeKeyDown}
              title="拖动调整预览宽度"
            />
            <FilePreviewPanel
              comparisonMessages={messages}
              comparisonTopic={fileDrafts ? undefined : topic}
              onAddComparisonDraft={addComparisonDraft}
              workspaceFullscreen={previewExpanded}
              onToggleWorkspaceFullscreen={togglePreviewWorkspace}
              file={previewFile}
              pendingRemoteArtifactFile={pendingArtifactRefresh}
              onBack={cloudArtifactsReturnOpen ? returnToCloudArtifacts : undefined}
              onClose={closeSidePanel}
              backgroundRef={chatColumnRef}
              onRemoteArtifactRefreshReady={handleArtifactRefreshReady}
              onRemoteArtifactRefreshFailed={handleArtifactRefreshFailed}
              onRemoteArtifactFrameChange={handleRemoteArtifactFrameChange}
              onOpenRemoteArtifactFullscreen={openRemoteArtifactFullscreen}
              allowWorkspaceFullscreen
              annotationApi={api}
              onFileAnnotationSent={handleFileAnnotationSent}
              onFileAnnotationDraftSummaryChange={updateFileAnnotationDraftSummary}
              fileAnnotationSendInChat={!previewExpanded || !previewComposerMinimized}
              onBeforeLeave={confirmLeaveFileAnnotations}
              onOpenOfficeRevision={async revision => {
                if (await confirmLeaveFileAnnotations()) setPreviewFileWithFocus(revision);
              }}
              onOfficeSave={handleOfficeSave}
              onOfficeSync={handleOfficeSync}
            />
          </div>
        )}
      </div>
      {previewImage && typeof document !== 'undefined' && (
        <ImageGalleryPreview
          comparisonTopic={topic}
          onAddComparisonDraft={addComparisonDraft}
          item={previewImage}
          index={previewImageIndex}
          items={previewItems}
          hasOlder={!previewGroups && galleryHasMore}
          loadingOlder={galleryLoading}
          status={galleryStatus}
          onLoadOlder={loadOlderGalleryPage}
          onClose={closeImagePreview}
          onChange={(nextIndex) => {
            const next = previewItems[nextIndex];
            if (!next) return;
            setPreviewImageId(next.id);
          }}
          triggerRef={previewImageTriggerRef}
        />
      )}
      {detachDialog}
      {conversationSharePreviewOpen && conversationSharePreviewImage && typeof document !== 'undefined' && createPortal(
        <div
          className="cc-conversation-share-preview-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setConversationSharePreviewOpen(false);
          }}
        >
          <section
            ref={conversationSharePreviewRef}
            className="cc-conversation-share-preview"
            role="dialog"
            aria-modal="true"
            aria-labelledby="conversation-share-preview-title"
            aria-describedby="conversation-share-preview-description"
            tabIndex={-1}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="cc-conversation-share-preview-header">
              <div>
                <span className="catsco-brand-mark" aria-hidden="true" />
                <div>
                  <strong id="conversation-share-preview-title">对话分享图已生成</strong>
                  <span id="conversation-share-preview-description">
                    已保留 {selectedConversationShareItems.length} 条选中消息
                    {conversationShareImages.length > 1 ? `，共 ${conversationShareImages.length} 张` : ''}
                  </span>
                </div>
              </div>
              <button ref={conversationSharePreviewCloseRef} type="button" className="v3-tool" aria-label="关闭分享图预览" onClick={() => setConversationSharePreviewOpen(false)}>
                <X size={17} aria-hidden="true" />
              </button>
            </header>
            {conversationShareImages.length > 1 && (
              <div className="cc-conversation-share-preview-page-nav" aria-label="分享图分页">
                <button
                  type="button"
                  className="v3-tool"
                  aria-label="查看上一张分享图"
                  disabled={conversationSharePreviewPage === 0}
                  onClick={() => setConversationSharePreviewPage((current) => Math.max(0, current - 1))}
                >
                  <ChevronLeft size={17} aria-hidden="true" />
                </button>
                <span aria-live="polite">第 {conversationSharePreviewPage + 1} / {conversationShareImages.length} 张</span>
                <button
                  type="button"
                  className="v3-tool"
                  aria-label="查看下一张分享图"
                  disabled={conversationSharePreviewPage >= conversationShareImages.length - 1}
                  onClick={() => setConversationSharePreviewPage((current) => Math.min(conversationShareImages.length - 1, current + 1))}
                >
                  <ChevronRight size={17} aria-hidden="true" />
                </button>
              </div>
            )}
            <div className="cc-conversation-share-preview-canvas">
              <img
                src={conversationSharePreviewImage.dataUrl}
                alt={`${displayName || topicName || '对话'}的 CatsCo 分享图，第 ${conversationSharePreviewPage + 1} 张，共 ${conversationShareImages.length} 张`}
              />
            </div>
            {conversationShareDownloading && (
              <p className="cc-conversation-share-preview-status" role="status">正在打开图片保存…</p>
            )}
            {conversationShareError && (
              <p className="cc-conversation-share-preview-status is-error" role="alert">{conversationShareError}</p>
            )}
            <footer className="cc-conversation-share-preview-actions">
              <button type="button" className="cc-conversation-share-secondary" onClick={() => setConversationSharePreviewOpen(false)}>
                返回选择
              </button>
              {conversationShareImages.length > 1 && (
                <button
                  type="button"
                  className="cc-conversation-share-secondary"
                  disabled={conversationShareDownloading}
                  onClick={() => void saveConversationShareImages()}
                >
                  {conversationShareDownloading ? '正在打开…' : '下载当前 PNG'}
                </button>
              )}
              {conversationShareManualSaveAvailable && (
                <button
                  type="button"
                  className="cc-conversation-share-secondary"
                  disabled={conversationShareDownloading}
                  onClick={openConversationShareImageManually}
                >
                  在新标签页打开图片
                </button>
              )}
              <button
                type="button"
                className="cc-conversation-share-primary"
                disabled={conversationShareDownloading}
                onClick={() => void saveConversationShareImages({ all: conversationShareImages.length > 1 })}
              >
                <Download size={16} aria-hidden="true" />
                {conversationShareDownloading
                  ? '正在打开…'
                  : (conversationShareImages.length > 1
                    ? (isMobileConversationShareBrowser() ? '系统分享全部图片' : '下载全部图片（ZIP）')
                    : '下载 PNG')}
              </button>
            </footer>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
}

function hasFileDrag(dataTransfer) {
  if (!dataTransfer?.types) return false;
  return Array.from(dataTransfer.types).includes('Files');
}

function attachmentFileKey(attachment) {
  return attachment?.content?.payload?.file_key
    || attachment?.content?.payload?.url
    || attachment?.file_key
    || attachment?.url
    || attachment?.name
    || '';
}


function validateAttachmentBeforeUpload(file, type) {
  if (!file) return '未找到可上传的文件。';
  if (file.size > MAX_ATTACHMENT_SIZE) {
    return `文件过大：${(file.size / 1024 / 1024).toFixed(1)}MB。当前最多支持 ${MAX_ATTACHMENT_SIZE_MB}MB。`;
  }
  if (type !== 'image') return '';

  return validateImageUpload(file);
}

function formatUploadError(err) {
  // Shared mapping lives in utils/upload-rules; keep this name for call sites.
  return formatUploadErrorMessage(err);
}

function buildAtomicContentBlocks(text, attachments) {
  const blocks = [];
  if (text) {
    blocks.push({ type: 'text', text });
  }
  for (const attachment of attachments || []) {
    const payload = attachment?.content?.payload;
    if (!payload) continue;
    blocks.push({
      type: attachment.type === 'image' ? 'image' : 'file',
      payload,
    });
  }
  return blocks;
}

function summarizeAttachments(attachments) {
  const list = attachments || [];
  if (list.length === 0) return '';
  if (list.length === 1) {
    const item = list[0];
    return `[${item.type === 'image' ? '图片' : '文件'}] ${item.name || 'attachment'}`;
  }
  return `[附件] ${list.map((item) => item.name || 'attachment').join(', ')}`;
}

async function collectDroppedFiles(dataTransfer) {
  const files = [];
  const addFile = (file) => {
    if (file && files.length < MAX_DROPPED_FILES) {
      files.push(file);
    }
  };

  const items = Array.from(dataTransfer?.items || []);
  if (items.length > 0) {
    for (const item of items) {
      if (files.length >= MAX_DROPPED_FILES) break;
      if (item.kind !== 'file') continue;

      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      if (entry) {
        const entryFiles = await readEntryFiles(entry, MAX_DROPPED_FILES - files.length);
        entryFiles.forEach(addFile);
      } else if (typeof item.getAsFile === 'function') {
        addFile(item.getAsFile());
      }
    }
  }

  if (files.length === 0) {
    Array.from(dataTransfer?.files || []).forEach(addFile);
  }

  return files;
}

function collectClipboardFiles(clipboardData) {
  const files = [];
  const addFile = (file) => {
    if (file && files.length < MAX_DROPPED_FILES) {
      files.push(file);
    }
  };

  const items = Array.from(clipboardData?.items || []);
  if (items.length > 0) {
    for (const item of items) {
      if (files.length >= MAX_DROPPED_FILES) break;
      if (item.kind !== 'file') continue;
      if (typeof item.getAsFile === 'function') {
        addFile(item.getAsFile());
      }
    }
  }

  if (files.length === 0) {
    Array.from(clipboardData?.files || []).forEach(addFile);
  }

  return files;
}

export function shouldConvertPastedTextToDocument(text) {
  const value = typeof text === 'string' ? text : '';
  if (!value.trim()) return false;
  if (value.length >= LONG_PASTE_CHAR_THRESHOLD) return true;
  if (value.length < LONG_PASTE_MULTILINE_CHAR_THRESHOLD) return false;
  return value.split(/\r\n?|\n/u).length >= LONG_PASTE_LINE_THRESHOLD;
}

function createPastedTextDocument(text, now = new Date()) {
  const normalizedText = String(text || '').replace(/\r\n?/gu, '\n');
  const timestampParts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const timestamp = Object.fromEntries(timestampParts.map(({ type, value }) => [type, value]));
  const filename = `粘贴内容-${timestamp.year}${timestamp.month}${timestamp.day}-${timestamp.hour}${timestamp.minute}${timestamp.second}.md`;
  return new File([normalizedText], filename, {
    type: 'text/markdown;charset=utf-8',
    lastModified: now.getTime(),
  });
}

async function readEntryFiles(entry, limit) {
  if (!entry || limit <= 0) return [];
  if (entry.isFile) {
    return new Promise((resolve) => {
      entry.file(
        (file) => resolve(file ? [file] : []),
        () => resolve([]),
      );
    });
  }

  if (!entry.isDirectory) return [];

  const reader = entry.createReader();
  const entries = await readDirectoryEntries(reader);
  const files = [];
  for (const child of entries) {
    if (files.length >= limit) break;
    const childFiles = await readEntryFiles(child, limit - files.length);
    files.push(...childFiles);
  }
  return files;
}

function readDirectoryEntries(reader) {
  return new Promise((resolve) => {
    const entries = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (!batch.length) {
            resolve(entries);
            return;
          }
          entries.push(...batch);
          readBatch();
        },
        () => resolve(entries),
      );
    };
    readBatch();
  });
}

function contentBlocksFromMessage(message) {
  const direct = parseContentBlocks(message?.content_blocks);
  if (direct.length > 0) return direct;

  const content = parseStructuredMessageContent(message?.content);
  return parseContentBlocks(content?.content_blocks || content?.contentBlocks);
}

function parseContentBlocks(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Most message bodies are plain text or markdown. JSON.parse throws on them,
// and building that exception for every message on every render (each
// streamed chunk regroups the whole history) dominated the main thread. Only a
// body whose first JSON token opens an object can parse into one, so callers
// that only care about objects skip the parser otherwise; results are unchanged.
const JSON_OBJECT_START = /^[\t\n\r ]*\{/;
function mayBeJSONObject(text) {
  return typeof text === 'string' && JSON_OBJECT_START.test(text);
}

function parseStructuredMessageContent(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  if (!mayBeJSONObject(value)) return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    return null;
  } catch {
    return null;
  }
}

function normalizeIncomingMessage(message) {
  const normalized = { ...message };
  normalized.content_blocks = contentBlocksFromMessage(message);
  normalized.metadata = message?.metadata || null;
  normalized.msg_type = message?.msg_type || 'text';

  const runtimePlan = normalizeRuntimePlan(message?.content);
  let inferredType = runtimePlan ? 'runtime_plan' : message?.type;
  if (!inferredType) {
    inferredType = inferWorkingTypeFromBlocks(normalized.content_blocks);
  }
  if (!inferredType && message?.content && typeof message.content === 'object' && message.content.type) {
    inferredType = message.content.type;
  }
  if (!inferredType && mayBeJSONObject(message?.content)) {
    try {
      const parsed = JSON.parse(message.content);
      if (parsed && typeof parsed === 'object' && parsed.type) {
        inferredType = parsed.type;
      }
    } catch (err) {
      // plain text payload
    }
  }
  if (!inferredType) {
    inferredType = normalized.msg_type || 'text';
  }

  normalized.type = inferredType;
  return normalized;
}

function isStreamDelta(data) {
  return data?.type === 'stream_delta' || data?.metadata?.stream_event === 'delta';
}

function isStreamCancel(data) {
  return data?.type === 'stream_cancel' || data?.metadata?.stream_event === 'cancel';
}

function runtimePlanFromMessage(data) {
  if (!data) return null;
  const explicitPlan = data.type === 'runtime_plan' || data.msg_type === 'runtime_plan';
  const plan = normalizeRuntimePlan(data.content);
  const normalizedPlan = plan || (
    explicitPlan ? normalizeRuntimePlan(data.payload || data.metadata?.plan || data) : null
  );
  if (!normalizedPlan) return null;
  return {
    ...normalizedPlan,
    senderKey: messageSenderIdentity(data),
    turnKey: assistantReplyTurnKey(data),
  };
}

function normalizeRuntimePlan(content) {
  let value = content;
  if (typeof value === 'string') {
    if (!mayBeJSONObject(value)) return null;
    try {
      value = JSON.parse(value);
    } catch (err) {
      return null;
    }
  }
  if (value && typeof value === 'object') {
    if (value.type === 'runtime_plan') {
      value = value.payload || value.plan || value.content || value;
    } else if (!Array.isArray(value.steps) && value.payload && Array.isArray(value.payload.steps)) {
      value = value.payload;
    } else if (!Array.isArray(value.steps) && value.plan && Array.isArray(value.plan.steps)) {
      value = value.plan;
    }
  }
  if (!value || typeof value !== 'object' || !Array.isArray(value.steps)) {
    return null;
  }
  const steps = value.steps
    .map((step) => ({
      text: String(step?.text || '').trim(),
      status: normalizePlanStatus(step?.status),
    }))
    .filter((step) => step.text);
  return {
    revision: Number(value.revision || 0),
    updatedAt: Number(value.updatedAt || value.updated_at || Date.now()),
    steps,
  };
}

function normalizePlanStatus(status) {
  if (status === 'completed' || status === 'in_progress' || status === 'pending') {
    return status;
  }
  return 'pending';
}

function isRuntimePlanComplete(plan) {
  return Boolean(
    plan &&
    Array.isArray(plan.steps) &&
    plan.steps.length > 0 &&
    plan.steps.every((step) => step.status === 'completed'),
  );
}

function messageContainsUpdatePlan(message) {
  const storedBlocks = Array.isArray(message?.content_blocks) ? message.content_blocks : [];
  return storedBlocks.some((block) => (
    block?.type === 'tool_use'
    && String(block?.name || block?.content || '').trim() === 'update_plan'
  )) || (
    message?.type === 'tool_use'
    && String(message?.content || '').trim() === 'update_plan'
  );
}

function runtimePlanSourceMatches(message, runtimePlan) {
  const runtimeSenderKey = String(runtimePlan?.senderKey || '');
  const messageSenderKey = messageSenderIdentity(message);
  if (runtimeSenderKey && messageSenderKey && runtimeSenderKey !== messageSenderKey) {
    return false;
  }

  const runtimeTurnKey = String(runtimePlan?.turnKey || '');
  const messageTurnKey = assistantReplyTurnKey(message);
  if (runtimeTurnKey && messageTurnKey && runtimeTurnKey !== messageTurnKey) {
    return false;
  }
  return true;
}

function workingPlanMatchesRuntimePlan(message, runtimePlan) {
  if (!messageContainsUpdatePlan(message) || !runtimePlanSourceMatches(message, runtimePlan)) {
    return false;
  }
  const runtimeSteps = normalizedPlanSteps(runtimePlan?.steps);
  if (runtimeSteps.length === 0) return false;

  const storedBlocks = Array.isArray(message?.content_blocks) ? message.content_blocks : [];
  const planBlock = [...storedBlocks].reverse().find((block) => (
    block?.type === 'tool_use'
    && String(block?.name || block?.content || '').trim() === 'update_plan'
  ));
  const isDirectPlanMessage = message?.type === 'tool_use'
    && String(message?.content || '').trim() === 'update_plan';
  if (!planBlock && !isDirectPlanMessage) return false;

  const input = planBlock?.input
    || planBlock?.metadata?.input
    || message?.metadata?.input;
  const persistedSteps = normalizedPlanSteps(input?.steps || input?.plan);
  return persistedSteps.length === runtimeSteps.length
    && persistedSteps.every((step, index) => (
      step.text === runtimeSteps[index].text
      && step.status === runtimeSteps[index].status
    ));
}

function normalizedPlanSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps
    .map((step) => ({
      text: String(
        typeof step === 'string'
          ? step
          : (step?.text || step?.step || step?.title || step?.name || ''),
      ).trim(),
      status: normalizePlanStatus(typeof step === 'string' ? 'pending' : step?.status),
    }))
    .filter((step) => step.text);
}

function normalizeHistoryMessages(rawMessages) {
  const visibleMessages = [];
  for (const raw of rawMessages || []) {
    const normalized = normalizeIncomingMessage(raw);
    if (runtimePlanFromMessage(normalized)) {
      continue;
    }
    visibleMessages.push(normalized);
  }
  return { visibleMessages };
}

function isFinalTextMessage(message) {
  const type = message?.type || message?.msg_type || '';
  if (type !== 'text') return false;
  if (isWorkingTextMessage(message)) return false;
  return typeof message?.content === 'string' && message.content.trim().length > 0;
}

function isDeliveredAgentReply(message) {
  return !message._streaming && !isConversationProcessMessage(message)
    && (isFinalTextMessage(message) || (Array.isArray(message.content_blocks)
      && message.content_blocks.some(block => attachmentFromContentBlock(block))));
}

function historyIncludesAgentReply(messages, request) {
  return messages?.some(message => sameUID(message.from_uid, request.agentUid)
    && historyMessageID(message) > Number(request.messageId)
    && isDeliveredAgentReply(message));
}

function isAssistantAuthoredMessage(message, senderIsBot = false) {
  return Boolean(
    senderIsBot
    || message?.role === 'assistant'
    || message?.metadata?.role === 'assistant'
    || message?.metadata?.sender_type === 'agent',
  );
}

function assistantReplyTurnKey(message) {
  const metadata = message?.metadata || {};
  const value = metadata.turn_id
    ?? metadata.turnId
    ?? metadata.response_id
    ?? metadata.responseId
    ?? metadata.run_id
    ?? metadata.runId
    ?? metadata.stream_id
    ?? message?._stream_id;
  return value == null ? '' : String(value).trim();
}

function messageSenderIdentity(message) {
  const rawSender = message?.from_uid ?? message?.from ?? '';
  const parsedSender = parseUid(rawSender);
  return parsedSender ? String(parsedSender) : String(rawSender).trim();
}

function renderedGroupBoundaryMessage(group, edge = 'first') {
  const sourceMessages = group?.type === 'working'
    ? (group.messages || [])
    : (group?.sourceMessages || (group?.message ? [group.message] : []));
  return edge === 'last'
    ? sourceMessages[sourceMessages.length - 1]
    : sourceMessages[0];
}

function renderedGroupSenderIdentity(group, edge = 'first') {
  const messageIdentity = messageSenderIdentity(renderedGroupBoundaryMessage(group, edge));
  const senderRole = group?.sender?.isBot ? 'agent' : 'member';
  return `${messageIdentity}:${senderRole}`;
}

export function reconcileRenderedGroupConsecutiveness(groups = []) {
  return groups.map((group, index) => {
    if (index === 0 || !group?.isConsecutive) return group;

    const previousGroup = groups[index - 1];
    const previousSender = renderedGroupSenderIdentity(previousGroup, 'last');
    const currentSender = renderedGroupSenderIdentity(group, 'first');
    if (previousSender === currentSender) return group;

    return {
      ...group,
      isConsecutive: false,
    };
  });
}

function messageTurnIdentity(message, index) {
  const value = message?.id
    ?? message?.seq_id
    ?? message?.seq
    ?? message?.client_msg_id
    ?? message?.created_at
    ?? index;
  return String(value);
}

function placeWikiInjections(messages, isHumanMessage) {
  const byPrompt = new Map();
  const loadedIDs = new Set();
  const anchoredInjections = new Set();
  for (const message of messages) loadedIDs.add(historyMessageID(message));
  for (const message of messages) {
    if (message.type !== 'wiki_injection' || !(message.reply_to > 0)) continue;
    const promptId = Number(message.reply_to);
    if (!loadedIDs.has(promptId)) continue;
    anchoredInjections.add(message);
    const bySender = byPrompt.get(promptId) ?? new Map();
    const sender = messageSenderIdentity(message);
    const injections = bySender.get(sender) ?? [];
    injections.push(message);
    bySender.set(sender, injections);
    byPrompt.set(promptId, bySender);
  }
  if (byPrompt.size === 0) return messages;

  const ordered = [];
  let pending;
  for (const message of messages) {
    if (anchoredInjections.has(message)) continue;
    const anchored = byPrompt.get(historyMessageID(message));
    if (anchored || (pending?.size && !isWorkingMessage(message) && isHumanMessage(message))) {
      // Attach an injection even when the target turn has only a text reply.
      for (const items of pending?.values() ?? []) ordered.push(...items);
      pending = anchored;
    } else if (pending?.size) {
      const sender = messageSenderIdentity(message);
      const items = pending.get(sender);
      if (items) {
        ordered.push(...items);
        pending.delete(sender);
      }
    }
    ordered.push(message);
  }
  for (const items of pending?.values() ?? []) ordered.push(...items);
  return ordered;
}

function assistantWorkTurn(message, senderIsBot, latestHumanPromptKey) {
  if (!isWorkingMessage(message) && !isAssistantAuthoredMessage(message, senderIsBot)) {
    return { explicitTurnKey: '', fallbackTurnKey: '' };
  }

  const senderKey = messageSenderIdentity(message) || 'agent';
  const explicitTurn = assistantReplyTurnKey(message);
  return {
    explicitTurnKey: explicitTurn ? `${senderKey}:turn:${explicitTurn}` : '',
    fallbackTurnKey: (message?.type === 'wiki_injection' && message.reply_to > 0)
      ? `${senderKey}:prompt:${message.reply_to}`
      : latestHumanPromptKey ? `${senderKey}:prompt:${latestHumanPromptKey}` : '',
  };
}

function assistantProcessMessage(message) {
  const content = assistantOutputText(message);
  return {
    ...message,
    type: 'text',
    content,
    content_blocks: [],
    _display_text_role: 'process',
  };
}

function isDeliveryArtifactType(type) {
  return DELIVERY_ARTIFACT_TYPES.has(type);
}

function messageHasDeliveryArtifact(message) {
  if (Array.isArray(message?.content_blocks)) {
    if (message.content_blocks.some((block) => isDeliveryArtifactType(block?.type))) {
      return true;
    }
  }

  let content = message?.content;
  if (typeof content === 'string') {
    if (!mayBeJSONObject(content)) return false;
    try {
      content = JSON.parse(content);
    } catch (error) {
      return false;
    }
  }
  return isDeliveryArtifactType(content?.type);
}

function displayGroupHasDeliveryArtifact(group) {
  const sourceMessages = group?.sourceMessages || (group?.message ? [group.message] : []);
  return sourceMessages.some(messageHasDeliveryArtifact);
}

function deliveryArtifactBlocks(message) {
  if (Array.isArray(message?.content_blocks)) {
    const storedBlocks = message.content_blocks.filter(
      (block) => isDeliveryArtifactType(block?.type),
    );
    if (storedBlocks.length > 0) return storedBlocks;
  }

  let content = message?.content;
  if (typeof content === 'string') {
    if (!mayBeJSONObject(content)) return [];
    try {
      content = JSON.parse(content);
    } catch (error) {
      return [];
    }
  }
  return isDeliveryArtifactType(content?.type) ? [content] : [];
}

function jsonObjectInput(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

function isEcsComputeToolUse(block) {
  if (block?.type !== 'tool_use') return false;
  if (String(block.name || block.content || '').trim() !== 'catsco_compute') return false;
  return jsonObjectInput(block.input)?.mode === 'ecs';
}

function messageHasEcsCompute(message) {
  if (!message) return false;
  const type = String(message.type || message.msg_type || '').toLowerCase();
  if (type === 'tool_use' && String(message.content || '').trim() === 'catsco_compute') {
    if (jsonObjectInput(message.metadata?.input)?.mode === 'ecs') return true;
  }
  return Array.isArray(message.content_blocks) && message.content_blocks.some(isEcsComputeToolUse);
}

function parseToolResultObject(content) {
  if (typeof content !== 'string' || content.length > 32768) return null;
  const candidates = [content.trim(), ...content.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('{'))];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch (error) {
      // Not JSON; keep looking at explicit JSON lines.
    }
  }
  return null;
}

function collectEcsArtifactDeliveries(messages) {
  const deliveryCallIds = new Set();
  for (const message of messages || []) {
    const type = String(message?.type || message?.msg_type || '').toLowerCase();
    if (type === 'tool_use' && String(message.content || '').trim() === 'catsco_compute') {
      const id = typeof message.metadata?.id === 'string' ? message.metadata.id : '';
      const input = jsonObjectInput(message.metadata?.input);
      if (id && input?.action === 'get_artifact' && input.deliver_to_chat === true) deliveryCallIds.add(id);
    }
    if (!Array.isArray(message?.content_blocks)) continue;
    for (const block of message.content_blocks) {
      if (block?.type !== 'tool_use') continue;
      if (String(block.name || block.content || '').trim() !== 'catsco_compute') continue;
      const id = typeof block.id === 'string' ? block.id : '';
      const input = jsonObjectInput(block.input);
      if (id && input?.action === 'get_artifact' && input.deliver_to_chat === true) deliveryCallIds.add(id);
    }
  }
  if (!deliveryCallIds.size) return [];
  const expected = [];
  const validSha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : '';
  const addExpected = (value) => {
    if (!value || typeof value.name !== 'string' || !value.name) return;
    if (!Number.isSafeInteger(value.size) || value.size < 0) return;
    const sha256 = validSha(value.sha256);
    expected.push({ name: value.name, size: value.size, ...(sha256 ? { sha256 } : {}) });
  };
  for (const message of messages || []) {
    const results = [];
    const type = String(message?.type || message?.msg_type || '').toLowerCase();
    if (type === 'tool_result' && deliveryCallIds.has(message.metadata?.tool_use_id)) {
      results.push({ content: message.content, isError: message.metadata?.is_error === true });
    }
    if (Array.isArray(message?.content_blocks)) {
      for (const block of message.content_blocks) {
        if (block?.type !== 'tool_result' || !deliveryCallIds.has(block.tool_use_id)) continue;
        results.push({ content: block.content ?? block.text, isError: block.is_error === true });
      }
    }
    for (const item of results) {
      if (item.isError) continue;
      const data = parseToolResultObject(item.content);
      if (data?.delivered !== true) continue;
      if (data.attachment && typeof data.attachment === 'object') addExpected(data.attachment);
      else addExpected(data);
    }
  }
  return expected;
}

function artifactMatchesDelivery(block, deliveries) {
  const payload = block?.payload;
  if (!payload || typeof payload.name !== 'string' || !Number.isSafeInteger(payload.size)) return false;
  const payloadSha = typeof payload.sha256 === 'string' && /^[a-f0-9]{64}$/.test(payload.sha256)
    ? payload.sha256 : '';
  return deliveries.some(item => {
    if (item.name !== payload.name || item.size !== payload.size) return false;
    // Both sides carry SHA-256: require exact bytes. Older clients/servers that
    // omit it keep the historical name+size fallback until they upgrade.
    if (item.sha256 && payloadSha) return item.sha256 === payloadSha;
    return true;
  });
}

function hasAssistantBlockFormatting(value) {
  const text = String(value || '');
  return /(?:^|\n)[\t ]*(?:#{1,6}[\t ]+|[-*+][\t ]+|\d+[.)][\t ]+|>[\t ]+|```|~~~|\|.+\|[\t ]*$)/m.test(text);
}

function assistantTextFragmentBoundary(previous, next) {
  if (
    previous.includes('\n')
    || next.includes('\n')
    || hasAssistantBlockFormatting(previous)
    || hasAssistantBlockFormatting(next)
  ) {
    return '\n\n';
  }

  const previousCharacter = previous.at(-1) || '';
  const nextCharacter = next.charAt(0);
  const cjkCharacterOrPunctuation = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/u;
  if (
    cjkCharacterOrPunctuation.test(previousCharacter)
    || cjkCharacterOrPunctuation.test(nextCharacter)
  ) {
    return '';
  }
  if (
    /[\s([{'"“‘]$/u.test(previous)
    || /^[\s,.;:!?)}\]'"”’]/u.test(next)
  ) {
    return '';
  }
  return ' ';
}

function mergeAssistantTextFragments(fragments) {
  const normalized = fragments
    .map((fragment) => String(fragment || '').trim())
    .filter(Boolean);
  let merged = '';
  let previous = '';
  for (const next of normalized) {
    if (!merged) {
      merged = next;
    } else {
      merged += `${assistantTextFragmentBoundary(previous, next)}${next}`;
    }
    previous = next;
  }
  return merged;
}

function assistantOutputText(message) {
  const textBlocks = Array.isArray(message?.content_blocks)
    ? message.content_blocks
      .filter((block) => block?.type === 'text')
      .map((block) => String(block.text || block.content || '').trim())
      .filter(Boolean)
    : [];
  if (textBlocks.length > 0) return textBlocks.join('\n\n');

  const content = typeof message?.content === 'string' ? message.content.trim() : '';
  if (mayBeJSONObject(content)) {
    try {
      const parsed = JSON.parse(content);
      if (isDeliveryArtifactType(parsed?.type)) return '';
    } catch (error) {
      // Plain assistant text.
    }
  }
  if (/^\[(?:文件|图片|语音)\]\s*[^\n]*$/u.test(content)) return '';
  return content;
}

function mergeAssistantOutputGroups(groups) {
  if (groups.length === 0) return null;

  const sourceMessages = groups.flatMap((group) => (
    group.sourceMessages || (group.message ? [group.message] : [])
  ));
  const artifactBlocks = sourceMessages.flatMap(deliveryArtifactBlocks);
  const hasArtifacts = artifactBlocks.length > 0;
  const textByRole = new Map();

  sourceMessages.forEach((message) => {
    const text = assistantOutputText(message);
    if (!text) return;

    let role = message?._display_text_role || 'body';
    if (role === 'body' && hasArtifacts) {
      role = 'result';
    }
    const fragments = textByRole.get(role) || [];
    fragments.push(text);
    textByRole.set(role, fragments);
  });

  const textRoles = hasArtifacts
    ? ['result', 'body', 'process']
    : ['body', 'process', 'result'];
  const textBlocks = textRoles
    .map((role) => {
      const text = mergeAssistantTextFragments(textByRole.get(role) || []);
      return text ? { type: 'text', text, presentation_role: role } : null;
    })
    .filter(Boolean);
  const content = textBlocks.map((block) => block.text).join('\n\n');
  const contentBlocks = [
    ...artifactBlocks,
    ...textBlocks,
  ];
  const lastGroup = groups[groups.length - 1];

  return {
    ...lastGroup,
    message: {
      ...lastGroup.message,
      content,
      content_blocks: contentBlocks,
      _display_source_messages: sourceMessages,
    },
    sourceMessages,
    sender: groups[0].sender || lastGroup.sender,
    replyMessage: lastGroup.replyMessage || null,
    explicitTurnKey: lastGroup.explicitTurnKey || groups.find((group) => group.explicitTurnKey)?.explicitTurnKey || '',
    fallbackTurnKey: lastGroup.fallbackTurnKey || groups.find((group) => group.fallbackTurnKey)?.fallbackTurnKey || '',
    artifactsFirst: artifactBlocks.length > 0,
  };
}

function messageHasActionTool(message) {
  const messageTypes = [message?.type, message?.msg_type].filter(Boolean);
  if (messageTypes.includes('tool_use')) {
    return String(message?.content || '').trim() !== 'update_plan';
  }
  return Array.isArray(message?.content_blocks) && message.content_blocks.some((block) => (
    block?.type === 'tool_use'
    && String(block.name || block.content || '').trim() !== 'update_plan'
  ));
}

function displayGroupHasExplicitProcessText(group) {
  if (displayGroupHasDeliveryArtifact(group)) return false;
  const sourceMessages = group?.sourceMessages || (group?.message ? [group.message] : []);
  return sourceMessages.some((message) => (
    message?._display_text_role === 'process'
    || isWorkingTextMessage(message)
    || message?.content_blocks?.some((block) => (
      block?.type === 'text' && block.presentation_role === 'process'
    ))
  ));
}

function reorderAssistantTurnBundle(groups) {
  if (!groups.some((group) => group.type === 'working')) {
    return groups;
  }

  const firstIsConsecutive = Boolean(groups[0]?.isConsecutive);
  const sourceWorkingGroups = groups.filter((group) => group.type === 'working');
  const hasEcsWorking = sourceWorkingGroups.some((group) => (
    (group.messages || []).some(messageHasEcsCompute)
  ));
  const processGroupIndexes = new Set();
  groups.forEach((group, index) => {
    if (group.type !== 'text' || displayGroupHasDeliveryArtifact(group)) return;
    if (displayGroupHasExplicitProcessText(group)) {
      processGroupIndexes.add(index);
    }
  });
  const executionMessages = groups.flatMap((group, index) => {
    if (group.type === 'working') return group.messages || [];
    if (!processGroupIndexes.has(index)) return [];
    const sourceMessages = group.sourceMessages || (group.message ? [group.message] : []);
    return sourceMessages.map(assistantProcessMessage);
  });
  const outputGroups = groups.filter((group, index) => (
    group.type !== 'working' && !processGroupIndexes.has(index)
  ));
  const mergedOutput = mergeAssistantOutputGroups(outputGroups);
  const expectedDeliveries = hasEcsWorking
    ? collectEcsArtifactDeliveries(sourceWorkingGroups.flatMap((group) => group.messages || []))
    : [];
  const outputArtifacts = mergedOutput ? deliveryArtifactBlocks(mergedOutput.message) : [];
  const movedArtifacts = expectedDeliveries.length
    ? outputArtifacts.filter((block) => artifactMatchesDelivery(block, expectedDeliveries))
    : [];
  const moveDeliverables = movedArtifacts.length > 0;
  let deliverablesMessage = null;
  let outputGroup = mergedOutput;
  if (moveDeliverables) {
    const moved = new Set(movedArtifacts);
    const blocks = (mergedOutput.message?.content_blocks || []).map((block) => (
      moved.has(block) ? { ...block, _compute_deliverable: true } : block
    ));
    deliverablesMessage = { ...mergedOutput.message, content_blocks: blocks.filter((block) => block._compute_deliverable) };
    outputGroup = {
      ...mergedOutput,
      message: { ...mergedOutput.message, content_blocks: blocks },
      suppressDeliveryArtifacts: true,
    };
  }
  const remainingOutputBlocks = (outputGroup?.message?.content_blocks || [])
    .filter((block) => !block?._compute_deliverable);
  const keepOutputGroup = Boolean(outputGroup) && (!moveDeliverables
    || Boolean(String(outputGroup.message?.content || '').trim())
    || remainingOutputBlocks.length > 0);
  const workingGroups = sourceWorkingGroups.length > 0
    ? [{
      ...sourceWorkingGroups[0],
      messages: executionMessages,
      workingComplete: Boolean(mergedOutput),
      conversationReplied: Boolean(mergedOutput && !mergedOutput.message?._streaming),
      conversationStreaming: Boolean(mergedOutput?.message?._streaming),
      explicitTurnKey: [...sourceWorkingGroups].reverse().find((group) => group.explicitTurnKey)?.explicitTurnKey || '',
      fallbackTurnKey: [...sourceWorkingGroups].reverse().find((group) => group.fallbackTurnKey)?.fallbackTurnKey || '',
      ...(moveDeliverables ? { computeDeliverablesMessage: deliverablesMessage } : {}),
    }]
    : [];
  const ordered = [...workingGroups, ...(keepOutputGroup ? [outputGroup] : [])];
  let firstOutputFound = false;

  return ordered.map((group, index) => {
    const next = {
      ...group,
      isConsecutive: index === 0 ? firstIsConsecutive : true,
    };
    if (group.type !== 'working') {
      if (!firstOutputFound) {
        next.isConsecutiveWithoutWorking = firstIsConsecutive;
        firstOutputFound = true;
      }
      if (displayGroupHasDeliveryArtifact(group)) {
        next.artifactsFirst = true;
      }
    }
    return next;
  });
}

function reorderAssistantSegment(groups, liquidConversation) {
  const entries = [];

  for (const group of groups) {
    const senderKey = messageSenderIdentity(
      group?.messages?.[0] || group?.message,
    ) || String(group?.sender?.name || '');
    const turnKey = group?.fallbackTurnKey || group?.explicitTurnKey || '';
    let bundle = entries[entries.length - 1];
    const conflictsWithCurrentTurn = liquidConversation && bundle?.explicitTurnKey && group?.explicitTurnKey
      ? bundle.explicitTurnKey !== group.explicitTurnKey
      : Boolean(
      bundle?.turnKey
      && turnKey
      && bundle.turnKey !== turnKey
    );
    if (!bundle || bundle.senderKey !== senderKey || conflictsWithCurrentTurn) {
      bundle = { type: 'bundle', senderKey, turnKey, explicitTurnKey: group?.explicitTurnKey, groups: [] };
      entries.push(bundle);
    } else if (!bundle.turnKey && turnKey) {
      bundle.turnKey = turnKey;
    }
    if (!bundle.explicitTurnKey && group?.explicitTurnKey) bundle.explicitTurnKey = group.explicitTurnKey;
    bundle.groups.push(group);
  }

  return entries.flatMap((entry) => reorderAssistantTurnBundle(entry.groups));
}

function reorderAssistantTurnGroups(groups, liquidConversation) {
  const ordered = [];
  let assistantSegment = [];

  const flushAssistantSegment = () => {
    if (assistantSegment.length === 0) return;
    ordered.push(...reorderAssistantSegment(assistantSegment, liquidConversation));
    assistantSegment = [];
  };

  for (const group of groups) {
    if (group.type === 'working' || group.assistantAuthored) {
      assistantSegment.push(group);
      continue;
    }
    flushAssistantSegment();
    ordered.push(group);
  }
  flushAssistantSegment();
  return ordered;
}

function messageCreatedAtMs(message) {
  const timestamp = new Date(message?.created_at || '').getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function hasRichMessageBlocks(message) {
  return Array.isArray(message?.content_blocks) && message.content_blocks.length > 0;
}

function shouldMergeAssistantReply(previous, current, previousSender, currentSender, currentUserUid) {
  if (!previous || !current) return false;
  if (!sameUID(previous.from_uid, current.from_uid) || sameUID(current.from_uid, currentUserUid)) return false;
  if (previous.topic_id && current.topic_id && previous.topic_id !== current.topic_id) return false;
  if (!isFinalTextMessage(previous) || !isFinalTextMessage(current)) return false;
  if (!isAssistantAuthoredMessage(previous, previousSender?.isBot)) return false;
  if (!isAssistantAuthoredMessage(current, currentSender?.isBot)) return false;
  if (previous.reply_to || current.reply_to) return false;
  if (previous._streaming || current._streaming) return false;
  if (hasRichMessageBlocks(previous) || hasRichMessageBlocks(current)) return false;

  const previousTurnKey = assistantReplyTurnKey(previous);
  const currentTurnKey = assistantReplyTurnKey(current);
  if (previousTurnKey || currentTurnKey) {
    return Boolean(previousTurnKey && currentTurnKey && previousTurnKey === currentTurnKey);
  }

  const previousTime = messageCreatedAtMs(previous);
  const currentTime = messageCreatedAtMs(current);
  if (previousTime == null || currentTime == null) return false;
  const gap = currentTime - previousTime;
  return gap >= 0 && gap <= ASSISTANT_REPLY_MERGE_WINDOW_MS;
}

function mergeAssistantDisplayMessages(sourceMessages) {
  const lastMessage = sourceMessages[sourceMessages.length - 1];
  return {
    ...lastMessage,
    content: mergeAssistantTextFragments(
      sourceMessages.map((message) => String(message.content || '')),
    ),
    content_blocks: [],
    _display_source_messages: sourceMessages,
  };
}

function RuntimePlanCard({ plan }) {
  const [open, setOpen] = useState(false);
  const stepsID = `runtime-plan-steps-${useId().replace(/:/g, '')}`;
  if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) return null;

  const completed = plan.steps.filter((step) => step.status === 'completed').length;
  const current = plan.steps.find((step) => step.status === 'in_progress') || plan.steps.find((step) => step.status === 'pending');

  return (
    <div className="v3-runtime-plan-card" role="status">
      <button
        className="v3-runtime-plan-toggle"
        type="button"
        aria-expanded={open}
        aria-controls={stepsID}
        onClick={() => setOpen(!open)}
      >
        {open
          ? <ChevronDown size={14} aria-hidden="true" />
          : <ChevronRight size={14} aria-hidden="true" />}
        <span className="v3-runtime-plan-title">计划</span>
        <span className="v3-runtime-plan-count">{completed}/{plan.steps.length}</span>
        {!open && current && <span className="v3-runtime-plan-current">{current.text}</span>}
      </button>
      {open && (
        <div
          id={stepsID}
          className="v3-runtime-plan-steps"
          role="region"
          aria-label="实时计划步骤"
        >
          {plan.steps.map((step, index) => (
            <div className={`v3-runtime-plan-step ${step.status}`} key={`${index}-${step.text}`}>
              {step.status === 'completed'
                ? <CheckCircle2 size={14} />
                : step.status === 'in_progress'
                  ? <CircleDot size={14} />
                  : <Circle size={14} />}
              <span className="v3-runtime-plan-step-text">{step.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function getStreamId(message) {
  const id = message?.metadata?.stream_id || message?._stream_id;
  return typeof id === 'string' && id.trim() ? id.trim() : '';
}

function isTimelineAtBottom(el) {
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight <= TIMELINE_BOTTOM_EPSILON;
}

function captureTimelineReadingAnchor(timeline) {
  if (!timeline) return null;
  const timelineRect = timeline.getBoundingClientRect();
  const anchors = Array.from(timeline.querySelectorAll('[data-search-message-id]'));
  const anchor = anchors.find((element) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > timelineRect.top && rect.top < timelineRect.bottom;
  }) || anchors[0];
  return {
    scrollHeight: timeline.scrollHeight,
    scrollTop: timeline.scrollTop,
    messageID: anchor?.dataset.searchMessageId || '',
    offsetTop: anchor ? anchor.getBoundingClientRect().top - timelineRect.top : null,
  };
}

function restoreTimelineReadingAnchor(timeline, anchor) {
  if (anchor.messageID && Number.isFinite(anchor.offsetTop)) {
    const target = Array.from(timeline.querySelectorAll('[data-search-message-id]'))
      .find((element) => element.dataset.searchMessageId === anchor.messageID);
    if (target) {
      const offsetTop = target.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
      timeline.scrollTop += offsetTop - anchor.offsetTop;
      return;
    }
  }
  timeline.scrollTop = anchor.scrollTop + (timeline.scrollHeight - anchor.scrollHeight);
}

function streamDeltaText(content) {
  if (typeof content === 'string') return content;
  if (content == null) return '';
  if (typeof content === 'object' && typeof content.text === 'string') return content.text;
  return String(content);
}

function upsertStreamingMessage(messages, { streamId, topic, fromUid, content, metadata }) {
  if (messages.some(message => !message._streaming
    && sameUID(message.from_uid, fromUid) && getStreamId(message) === streamId)) return messages;
  const existingIdx = messages.findIndex((message) => message._stream_id === streamId && sameUID(message.from_uid, fromUid));
  if (existingIdx !== -1) {
    const next = [...messages];
    const existing = next[existingIdx];
    next[existingIdx] = {
      ...existing,
      content: `${streamDeltaText(existing.content)}${content}`,
      metadata: {
        ...(existing.metadata || {}),
        ...(metadata || {}),
        stream_id: streamId,
      },
      _streaming: true,
      _stream_id: streamId,
    };
    return next;
  }

  const now = Date.now();
  return [
    ...messages,
    normalizeIncomingMessage({
      id: `stream:${streamId}`,
      seq_id: now,
      topic_id: topic,
      from_uid: fromUid,
      content,
      type: 'text',
      msg_type: 'text',
      metadata: {
        ...(metadata || {}),
        stream_id: streamId,
      },
      created_at: new Date(now).toISOString(),
      _streaming: true,
      _stream_id: streamId,
    }),
  ];
}

function inferWorkingTypeFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  const workingBlock = blocks.find((block) => WORKING_MESSAGE_TYPES.has(block?.type));
  return workingBlock?.type || '';
}

function isWorkingMessage(message) {
  if (WORKING_MESSAGE_TYPES.has(message?.type)) return true;
  if (isWorkingTextMessage(message)) return true;
  return Boolean(inferWorkingTypeFromBlocks(message?.content_blocks));
}

function resolveWorkingInitiatorUid(messages, workingIndex, botUIDs) {
  const workingMessage = messages[workingIndex];
  const replyTo = Number(workingMessage?.reply_to || 0);
  if (replyTo > 0) {
    const repliedMessage = messages.find((message) => Number(message?.id || message?.seq_id) === replyTo);
    const repliedUID = parseUid(repliedMessage?.from_uid);
    if (
      repliedMessage
      && isFinalTextMessage(repliedMessage)
      && Number.isFinite(repliedUID)
      && repliedUID > 0
      && !botUIDs.has(repliedUID)
      && !isAssistantAuthoredMessage(repliedMessage)
    ) {
      return repliedUID;
    }
  }

  const metadata = workingMessage?.metadata || {};
  const metadataUID = parseUid(
    metadata.initiator_uid
    ?? metadata.requester_uid
    ?? metadata.trigger_uid,
  );
  if (metadataUID > 0 && !botUIDs.has(metadataUID)) {
    return metadataUID;
  }

  for (let index = workingIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isFinalTextMessage(message)) continue;
    const senderUID = parseUid(message?.from_uid);
    if (senderUID <= 0) continue;
    if (botUIDs.has(senderUID) || isAssistantAuthoredMessage(message)) continue;
    return senderUID;
  }
  return 0;
}

function hasOrdinaryChatMessage(messages) {
  return (messages || []).some((message) => {
    if (!message || isWorkingMessage(message) || runtimePlanFromMessage(message)) return false;
    if (isFinalTextMessage(message)) return true;
    if (['file', 'image', 'attachment'].includes(message.type || message.msg_type || '')) return true;
    return Array.isArray(message.content_blocks) && message.content_blocks.some((block) => (
      ['text', 'file', 'image'].includes(block?.type)
      && (block.type !== 'text' || String(block.text || '').trim())
    ));
  });
}

function workingMessageKey(message) {
  return [
    message?.id ?? message?.seq_id ?? message?.seq ?? message?._stream_id ?? '',
    message?.type || message?.msg_type || '',
    message?.created_at || '',
    getComparableContent(message?.content),
  ].join(':');
}

function isWorkingTextMessage(message) {
  const type = message?.type || message?.msg_type || '';
  if (type !== 'text') return false;
  const content = typeof message?.content === 'string' ? message.content.trim() : '';
  return content.startsWith(WORKING_TEXT_PREFIX)
    || (isLiquidLight() && isConversationProcessMessage(message));
}

// Parse "usr123" -> 123
function parseUid(uidStr) {
  if (!uidStr) return 0;
  const normalized = String(uidStr);
  if (normalized.startsWith('usr')) {
    return parseInt(normalized.slice(3), 10) || 0;
  }
  return parseInt(normalized, 10) || 0;
}

// Where a gateway application's injected text lands: in place when the
// application was opened in the conversation now on screen, otherwise in the
// owning bot's own conversation. Returns '' to mean "fall back".
//
// The open binding is the same source the annotation channel sends through, so
// both channels agree. It records the conversation the application was opened
// in, and the platform only issues one after checking the bot is reachable from
// that conversation — for a group, that it is a current member — so an in-place
// send can never reach a bot the conversation does not contain.
export function composeInjectionTopic({ bindingTopic, currentTopic }) {
  const bound = String(bindingTopic || '').trim();
  const current = String(currentTopic || '').trim();
  if (bound && bound === current) return bound;
  return '';
}

function sameUID(left, right) {
  if (left === right) return true;
  const leftUID = parseUid(left);
  const rightUID = parseUid(right);
  return leftUID > 0 && leftUID === rightUID;
}

function mergeMessages(primary, secondary) {
  const byId = new Map();
  [...primary, ...secondary].forEach((message) => {
    byId.set(message.id, message);
  });
  // Sort by seq_id (now unified for all messages)
  return Array.from(byId.values()).sort((a, b) => {
    const aSeq = a.seq_id || a.id;
    const bSeq = b.seq_id || b.id;
    return aSeq - bSeq;
  });
}

export function mergeOwnServerEcho(messages, serverMessage, ownUID) {
  if (!sameUID(serverMessage?.from_uid, ownUID)) return null;
  const serverContentKey = getComparableContent(serverMessage?.content);
  const pendingIdx = messages.findIndex((message) => (
    message._pending && (serverMessage.client_msg_id && message.client_msg_id
      ? serverMessage.client_msg_id === message.client_msg_id
      : getComparableContent(message.content) === serverContentKey
      || getComparableContent(message._canonical_content) === serverContentKey
    )
  ));
  if (pendingIdx === -1) return null;

  const next = [...messages];
  next[pendingIdx] = serverMessage;
  return next;
}

// Each annotation is one step. Stay on the same view when the next note has it.
function adjacentImage(items, index, step) {
  const current = items[index];
  if (!current.position) return index + step;
  let next = index + step;
  while (items[next]?.position === current.position) next += step;
  if (!items[next]) return next;
  const matching = items.findIndex(image => image.position === items[next].position && image.view === current.view);
  return matching >= 0 ? matching : next;
}

export function ImageGalleryPreview({ item, index, items, onClose, onChange, triggerRef,
  comparisonTopic, onAddComparisonDraft,
  hasOlder = false, loadingOlder = false, status = '', onLoadOlder }) {
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const stateRef = useRef(null);
  const motion = useGalleryMotion(dialogRef, triggerRef, item.id, onClose);
  const returnFocus = motion.returnFocus;
  const previous = adjacentImage(items, index, -1);
  const next = adjacentImage(items, index, 1);
  const paired = item.position && items.some(entry => entry.position === item.position && entry.view !== item.view);
  const hasPrevious = previous >= 0 || (hasOlder && !loadingOlder);
  const hasNext = next < items.length;
  const goPrevious = () => previous >= 0 ? onChange(previous) : onLoadOlder?.();
  const goNext = () => onChange(next);
  stateRef.current = { onClose: motion.close, triggerRef, hasPrevious, hasNext, goPrevious, goNext };
  const imageURL = resolveMediaURL(item.payload?.url || item.payload?.thumbnail);
  const downloadURL = downloadableMediaURL(imageURL);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
    const handleKeyDown = (event) => {
      const state = stateRef.current;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        state.onClose();
        return;
      }
      if (event.key === 'ArrowLeft' && state.hasPrevious) {
        event.preventDefault();
        state.goPrevious();
        return;
      }
      if (event.key === 'ArrowRight' && state.hasNext) {
        event.preventDefault();
        state.goNext();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(dialogRef.current?.querySelectorAll(
        'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ) || []);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const focusIsOutsideDialog = !dialogRef.current?.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === first || focusIsOutsideDialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || focusIsOutsideDialog)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      const previousTrigger = returnFocus.current?.isConnected ? returnFocus.current : stateRef.current.triggerRef?.current;
      if (previousTrigger?.isConnected) previousTrigger.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      className="oc-modal-overlay oc-rich-image-preview oc-rich-image-gallery-preview"
      role="dialog"
      aria-modal="true"
      aria-label={`图片预览 ${item.payload?.name || ''}`.trim()}
      ref={dialogRef}
      onClick={(event) => {
        if (event.target === event.currentTarget) motion.close();
      }}
    >
      {item.position ? (
        <div className="cc-gallery-annotation" role="group" aria-label="批注截图">
          <span aria-live="polite">第 {item.position} / {item.total} 处{!paired && ` · ${item.view}`}</span>
          {paired && items.map((entry, i) => entry.position === item.position && (
            <button type="button" key={entry.id} aria-pressed={index === i}
              onClick={() => onChange(i)}>{entry.view}</button>
          ))}
        </div>
      ) : item.payload?.name && <span className="oc-rich-image-gallery-name" title={item.payload.name}>{item.payload.name}</span>}
      {comparisonTopic && <FileVersionAction item={item} items={items} topic={comparisonTopic}
        onAddDraft={onAddComparisonDraft} />}
      <button
        type="button"
        className="oc-rich-image-gallery-nav is-previous"
        aria-label={item.position ? '上一处批注' : '上一张图片'}
        disabled={!hasPrevious}
        aria-busy={loadingOlder || undefined}
        onClick={goPrevious}
      >
        {loadingOlder ? <LoaderCircle size={22} className="is-spinning" aria-hidden="true" />
          : <ChevronLeft size={30} strokeWidth={1.7} aria-hidden="true" />}
      </button>
      {status && <div className="oc-rich-image-gallery-status" role="status">{status}</div>}
      <button
        ref={closeRef}
        type="button"
        aria-label="关闭图片预览"
        title="关闭（Esc）"
        className="oc-rich-media-preview-close oc-rich-image-preview-close"
        onClick={motion.close}
      >
        <X size={21} aria-hidden="true" />
      </button>
      <PwaDownloadLink
        aria-label={`下载图片 ${item.payload?.name || ''}`.trim()}
        className="oc-rich-media-preview-download"
        download={item.payload?.name || true}
        href={downloadURL || undefined}
        onClick={(event) => event.stopPropagation()}
        rel="noopener noreferrer"
        target="_blank"
        title="下载图片"
      >
        <Download size={19} aria-hidden="true" />
      </PwaDownloadLink>
      <ImageViewport
        src={imageURL}
        alt={item.payload?.name ? `${item.payload.name} preview` : 'image preview'}
        gallery
        onGalleryReady={motion.ready}
        wheelZoom
        imageClassName="oc-rich-image-preview-media"
      />
      <button
        type="button"
        className="oc-rich-image-gallery-nav is-next"
        aria-label={item.position ? '下一处批注' : '下一张图片'}
        disabled={!hasNext}
        onClick={goNext}
      >
        <ChevronRight size={30} strokeWidth={1.7} aria-hidden="true" />
      </button>
    </div>,
    document.body,
  );
}

function getComparableContent(content) {
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (!trimmed) return '';
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return JSON.stringify(parsed);
      }
    } catch (err) {
      return trimmed;
    }
    return trimmed;
  }
  if (content && typeof content === 'object') {
    return JSON.stringify(content);
  }
  return String(content ?? '');
}
